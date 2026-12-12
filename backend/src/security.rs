use std::{
    collections::{HashMap, VecDeque},
    convert::Infallible,
    net::{IpAddr, SocketAddr},
    sync::Mutex,
    time::{Duration, Instant},
};

use axum::{
    extract::{ConnectInfo, FromRequestParts, Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, header, request::Parts},
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use url::Url;
use utoipa::ToSchema;

use crate::{auth::AppState, error::AppError};

pub const MIN_CONFIGURABLE_PASSWORD_LEN: i32 = 10;
pub const MAX_CONFIGURABLE_PASSWORD_LEN: i32 = 64;
pub const DEFAULT_PASSWORD_MIN_LEN: i32 = 12;
pub const MAX_PASSWORD_LEN_LIMIT: i32 = 128;

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema, PartialEq, Eq)]
pub struct PasswordPolicy {
    pub min_length: i32,
    pub max_length: i32,
    pub require_uppercase: bool,
    pub require_lowercase: bool,
    pub require_digit: bool,
    pub require_special: bool,
}

impl Default for PasswordPolicy {
    fn default() -> Self {
        Self {
            min_length: DEFAULT_PASSWORD_MIN_LEN,
            max_length: MAX_PASSWORD_LEN_LIMIT,
            require_uppercase: false,
            require_lowercase: false,
            require_digit: false,
            require_special: false,
        }
    }
}

impl PasswordPolicy {
    pub fn validate(&self, password: &str) -> Result<(), AppError> {
        if password.len() > self.max_length as usize {
            return Err(AppError::BadRequest(format!(
                "Password cannot exceed {} characters.",
                self.max_length
            )));
        }

        let mut missing: Vec<String> = Vec::new();
        if password.chars().count() < self.min_length as usize {
            missing.push(format!("at least {} characters", self.min_length));
        }
        if self.require_uppercase && !password.chars().any(|c| c.is_uppercase()) {
            missing.push("an uppercase letter".to_string());
        }
        if self.require_lowercase && !password.chars().any(|c| c.is_lowercase()) {
            missing.push("a lowercase letter".to_string());
        }
        if self.require_digit && !password.chars().any(|c| c.is_ascii_digit()) {
            missing.push("a number".to_string());
        }
        if self.require_special && !password.chars().any(|c| !c.is_alphanumeric()) {
            missing.push("a special character".to_string());
        }

        if !missing.is_empty() {
            return Err(AppError::BadRequest(format!(
                "Password must contain {}.",
                missing.join(", ")
            )));
        }
        Ok(())
    }
}

#[derive(sqlx::FromRow)]
struct PasswordPolicyRow {
    password_min_length: i32,
    password_require_uppercase: bool,
    password_require_lowercase: bool,
    password_require_digit: bool,
    password_require_special: bool,
}

pub async fn load_password_policy(pool: &sqlx::PgPool) -> PasswordPolicy {
    let row = sqlx::query_as::<_, PasswordPolicyRow>(
        r#"
        SELECT password_min_length, password_require_uppercase, password_require_lowercase,
               password_require_digit, password_require_special
        FROM instance_settings
        WHERE id = 1
        "#,
    )
    .fetch_optional(pool)
    .await;

    match row {
        Ok(Some(r)) => PasswordPolicy {
            min_length: r
                .password_min_length
                .clamp(MIN_CONFIGURABLE_PASSWORD_LEN, MAX_CONFIGURABLE_PASSWORD_LEN),
            max_length: MAX_PASSWORD_LEN_LIMIT,
            require_uppercase: r.password_require_uppercase,
            require_lowercase: r.password_require_lowercase,
            require_digit: r.password_require_digit,
            require_special: r.password_require_special,
        },
        Ok(None) => PasswordPolicy::default(),
        Err(err) => {
            tracing::warn!(error = %err, "Failed to load instance_settings password policy; falling back to default");
            PasswordPolicy::default()
        }
    }
}

const DEFAULT_WINDOW_SECS: u64 = 15 * 60;
const DEFAULT_MAX_LOGIN_PER_EMAIL: usize = 10;
const DEFAULT_MAX_LOGIN_PER_IP: usize = 20;
const DEFAULT_MAX_REGISTER_PER_IP: usize = 5;
const DEFAULT_MAX_EMAIL_ACTION_PER_EMAIL: usize = 3;
const DEFAULT_MAX_EMAIL_ACTION_PER_IP: usize = 5;
const DEFAULT_MAX_INVITE_LOOKUP_PER_IP: usize = 20;
const DEFAULT_MAX_REAUTH_PER_USER: usize = 10;
const MAX_TRACKED_BUCKETS: usize = 1024;

/// Extracts the remote client IP, optionally honoring proxy headers when `TRUST_PROXY=true`.
///
/// With `TRUST_PROXY=true` the *rightmost* `X-Forwarded-For` entry is used: it is the address
/// the trusted reverse proxy appended itself, whereas earlier entries are client-controlled.
#[derive(Clone, Debug)]
pub struct ClientIp(pub String);

pub fn resolve_client_ip(
    headers: &HeaderMap,
    peer_ip: Option<IpAddr>,
    trust_proxy: bool,
) -> String {
    if trust_proxy {
        if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok())
            && let Some(last) = xff.rsplit(',').next().map(str::trim)
            && let Ok(ip) = last.parse::<IpAddr>()
        {
            return ip.to_string();
        }
        if let Some(real_ip) = headers.get("x-real-ip").and_then(|v| v.to_str().ok())
            && let Ok(ip) = real_ip.trim().parse::<IpAddr>()
        {
            return ip.to_string();
        }
    }
    peer_ip
        .map(|ip| ip.to_string())
        .unwrap_or_else(|| "unknown".to_string())
}

impl FromRequestParts<AppState> for ClientIp {
    type Rejection = Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let peer_ip = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|ci| ci.0.ip());
        Ok(Self(resolve_client_ip(
            &parts.headers,
            peer_ip,
            state.config.trust_proxy,
        )))
    }
}

/// Sliding-window in-memory rate limiter for authentication endpoints.
pub struct AuthRateLimiter {
    window: Duration,
    max_login_per_email: usize,
    max_login_per_ip: usize,
    max_register_per_ip: usize,
    max_email_action_per_email: usize,
    max_email_action_per_ip: usize,
    max_invite_lookup_per_ip: usize,
    buckets: Mutex<HashMap<String, VecDeque<Instant>>>,
}

impl Default for AuthRateLimiter {
    fn default() -> Self {
        Self::new(
            Duration::from_secs(DEFAULT_WINDOW_SECS),
            DEFAULT_MAX_LOGIN_PER_EMAIL,
            DEFAULT_MAX_LOGIN_PER_IP,
            DEFAULT_MAX_REGISTER_PER_IP,
        )
    }
}

impl AuthRateLimiter {
    pub fn new(
        window: Duration,
        max_login_per_email: usize,
        max_login_per_ip: usize,
        max_register_per_ip: usize,
    ) -> Self {
        Self {
            window,
            max_login_per_email,
            max_login_per_ip,
            max_register_per_ip,
            max_email_action_per_email: DEFAULT_MAX_EMAIL_ACTION_PER_EMAIL,
            max_email_action_per_ip: DEFAULT_MAX_EMAIL_ACTION_PER_IP,
            max_invite_lookup_per_ip: DEFAULT_MAX_INVITE_LOOKUP_PER_IP,
            buckets: Mutex::new(HashMap::new()),
        }
    }

    fn prune_queue(queue: &mut VecDeque<Instant>, cutoff: Instant) {
        while queue.front().is_some_and(|&ts| ts < cutoff) {
            queue.pop_front();
        }
    }

    fn prune_if_oversized(buckets: &mut HashMap<String, VecDeque<Instant>>, cutoff: Instant) {
        if buckets.len() <= MAX_TRACKED_BUCKETS {
            return;
        }
        buckets.retain(|_, queue| {
            Self::prune_queue(queue, cutoff);
            !queue.is_empty()
        });
    }

    pub fn check_login(&self, client_ip: &str, normalized_email: &str) -> Result<(), AppError> {
        let now = Instant::now();
        let cutoff = now.checked_sub(self.window).unwrap_or(now);
        let ip_key = format!("login:ip:{client_ip}");
        let email_key = format!("login:email:{normalized_email}");

        let mut buckets = self
            .buckets
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Self::prune_if_oversized(&mut buckets, cutoff);

        let ip_count = {
            let queue = buckets.entry(ip_key.clone()).or_default();
            Self::prune_queue(queue, cutoff);
            queue.len()
        };
        let email_count = {
            let queue = buckets.entry(email_key.clone()).or_default();
            Self::prune_queue(queue, cutoff);
            queue.len()
        };

        if ip_count >= self.max_login_per_ip || email_count >= self.max_login_per_email {
            return Err(AppError::TooManyRequests(
                "Too many login attempts. Please try again later.".to_string(),
            ));
        }

        buckets.entry(ip_key).or_default().push_back(now);
        buckets.entry(email_key).or_default().push_back(now);
        Ok(())
    }

    /// Caps current-password re-checks by signed-in users (password change, 2FA, email change,
    /// account deletion) so a stolen session cannot brute-force the password or burn Argon2 CPU.
    pub fn check_reauth(&self, user_id: &str) -> Result<(), AppError> {
        let now = Instant::now();
        let cutoff = now.checked_sub(self.window).unwrap_or(now);
        let mut buckets = self
            .buckets
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Self::prune_if_oversized(&mut buckets, cutoff);
        let queue = buckets.entry(format!("reauth:user:{user_id}")).or_default();
        Self::prune_queue(queue, cutoff);
        if queue.len() >= DEFAULT_MAX_REAUTH_PER_USER {
            return Err(AppError::TooManyRequests(
                "Too many password attempts. Please try again later.".to_string(),
            ));
        }
        queue.push_back(now);
        Ok(())
    }

    pub fn clear_login_email(&self, normalized_email: &str) {
        let email_key = format!("login:email:{normalized_email}");
        let mut buckets = self
            .buckets
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        buckets.remove(&email_key);
    }

    pub fn check_register(&self, client_ip: &str) -> Result<(), AppError> {
        let now = Instant::now();
        let cutoff = now.checked_sub(self.window).unwrap_or(now);
        let ip_key = format!("register:ip:{client_ip}");

        let mut buckets = self
            .buckets
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Self::prune_if_oversized(&mut buckets, cutoff);

        let queue = buckets.entry(ip_key).or_default();
        Self::prune_queue(queue, cutoff);
        if queue.len() >= self.max_register_per_ip {
            return Err(AppError::TooManyRequests(
                "Too many registration attempts. Please try again later.".to_string(),
            ));
        }
        queue.push_back(now);
        Ok(())
    }

    pub fn check_email_action(&self, client_ip: &str, normalized_email: &str) -> Result<(), AppError> {
        let now = Instant::now();
        let cutoff = now.checked_sub(self.window).unwrap_or(now);
        let ip_key = format!("email_action:ip:{client_ip}");
        let email_key = format!("email_action:email:{normalized_email}");

        let mut buckets = self
            .buckets
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Self::prune_if_oversized(&mut buckets, cutoff);

        let ip_count = {
            let queue = buckets.entry(ip_key.clone()).or_default();
            Self::prune_queue(queue, cutoff);
            queue.len()
        };
        let email_count = {
            let queue = buckets.entry(email_key.clone()).or_default();
            Self::prune_queue(queue, cutoff);
            queue.len()
        };

        if ip_count >= self.max_email_action_per_ip || email_count >= self.max_email_action_per_email {
            return Err(AppError::TooManyRequests(
                "Too many email requests. Please try again later.".to_string(),
            ));
        }

        buckets.entry(ip_key).or_default().push_back(now);
        buckets.entry(email_key).or_default().push_back(now);
        Ok(())
    }

    pub fn check_invite_lookup(&self, client_ip: &str) -> Result<(), AppError> {
        let now = Instant::now();
        let cutoff = now.checked_sub(self.window).unwrap_or(now);
        let ip_key = format!("invite_lookup:ip:{client_ip}");

        let mut buckets = self
            .buckets
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Self::prune_if_oversized(&mut buckets, cutoff);

        let queue = buckets.entry(ip_key).or_default();
        Self::prune_queue(queue, cutoff);
        if queue.len() >= self.max_invite_lookup_per_ip {
            return Err(AppError::TooManyRequests(
                "Too many invitation checks. Please try again later.".to_string(),
            ));
        }
        queue.push_back(now);
        Ok(())
    }
}

/// `teller` widens the app policy for Teller Connect only on servers where Teller is configured.
pub fn csp_for_path(path: &str, teller: bool) -> &'static str {
    if path.starts_with("/api/docs") {
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://validator.swagger.io; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    } else if teller {
        // Teller Connect loads its script from cdn.teller.io and renders in a teller.io iframe.
        "default-src 'self'; script-src 'self' https://cdn.teller.io; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.teller.io; font-src 'self' data:; connect-src 'self' https://*.teller.io; frame-src https://teller.io https://*.teller.io; worker-src 'self'; manifest-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    } else {
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    }
}

pub fn apply_security_headers(headers: &mut HeaderMap, path: &str, hsts: bool, teller: bool) {
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static("camera=(), microphone=(), geolocation=(), payment=()"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(csp_for_path(path, teller)),
    );
    // Financial API responses must not linger in browser or proxy caches (e.g. shared devices).
    // Routes that set their own Cache-Control (avatars, exports) keep it.
    if path.starts_with("/api/") || path.starts_with("/mcp") {
        headers
            .entry(header::CACHE_CONTROL)
            .or_insert(HeaderValue::from_static("no-store"));
    }
    if path == "/privacy" || path == "/terms" {
        headers.insert(
            HeaderName::from_static("x-robots-tag"),
            HeaderValue::from_static("noindex, nofollow"),
        );
    }
    if hsts {
        headers.insert(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=31536000; includeSubDomains"),
        );
    }
}

pub async fn security_headers_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    let path = req.uri().path().to_string();
    let hsts = state.config.cookie_secure;
    let teller = state.teller.is_some();
    let mut response = next.run(req).await;
    apply_security_headers(response.headers_mut(), &path, hsts, teller);
    response
}

fn is_allowed_origin(origin: &str, headers: &HeaderMap, allowed_origins: &[String]) -> bool {
    let normalized = origin.trim().trim_end_matches('/').to_ascii_lowercase();
    if normalized.is_empty() {
        return false;
    }
    if allowed_origins.iter().any(|o| o == &normalized) {
        return true;
    }

    let Some(host_header) = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return false;
    };

    let Ok(parsed) = Url::parse(&normalized) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let Some(origin_host) = parsed.host_str() else {
        return false;
    };
    let origin_authority = match parsed.port() {
        Some(port) => format!("{origin_host}:{port}"),
        None => origin_host.to_string(),
    };

    origin_authority.eq_ignore_ascii_case(host_header)
}

pub fn validate_origin_and_fetch_site(
    method: &Method,
    path: &str,
    headers: &HeaderMap,
    allowed_origins: &[String],
) -> Result<(), AppError> {
    if path == "/mcp" || path.starts_with("/mcp/") {
        if let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok())
            && !is_allowed_origin(origin, headers, allowed_origins)
        {
            return Err(AppError::Forbidden(
                "Cross-origin request to /mcp is not allowed.".to_string(),
            ));
        }
        return Ok(());
    }

    if path.starts_with("/api/")
        && matches!(
            *method,
            Method::POST | Method::PUT | Method::PATCH | Method::DELETE
        )
    {
        if let Some(auth_val) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok())
            && auth_val.starts_with("Bearer ")
        {
            return Ok(());
        }

        if let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
            if !is_allowed_origin(origin, headers, allowed_origins) {
                return Err(AppError::Forbidden(
                    "Cross-origin mutation request blocked by CSRF protection.".to_string(),
                ));
            }
        } else if let Some(fetch_site) = headers
            .get("sec-fetch-site")
            .and_then(|v| v.to_str().ok())
            && fetch_site.trim().eq_ignore_ascii_case("cross-site")
        {
            return Err(AppError::Forbidden(
                "Cross-site mutation request blocked by CSRF protection.".to_string(),
            ));
        }
    }

    Ok(())
}

pub async fn csrf_origin_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    let allowed = state.config.allowed_origins();
    if let Err(err) = validate_origin_and_fetch_site(
        req.method(),
        req.uri().path(),
        req.headers(),
        &allowed,
    ) {
        return err.into_response();
    }
    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_rate_limiter_enforces_login_and_register_limits_and_resets_email_on_success() {
        let limiter = AuthRateLimiter::new(Duration::from_secs(60), 3, 5, 2);

        // Per-email limit (3 allowed, 4th blocked)
        for _ in 0..3 {
            assert!(limiter.check_login("10.0.0.1", "alice@example.com").is_ok());
        }
        assert!(matches!(
            limiter.check_login("10.0.0.1", "alice@example.com"),
            Err(AppError::TooManyRequests(_))
        ));

        // Successful login resets email bucket so subsequent logins (within IP limit) succeed
        limiter.clear_login_email("alice@example.com");
        assert!(limiter.check_login("10.0.0.1", "alice@example.com").is_ok());

        // Per-IP login limit across different emails (4 already used on 10.0.0.1, 1 more allowed)
        assert!(limiter.check_login("10.0.0.1", "bob@example.com").is_ok());
        assert!(matches!(
            limiter.check_login("10.0.0.1", "carol@example.com"),
            Err(AppError::TooManyRequests(_))
        ));

        // Per-IP registration limit (2 allowed, 3rd blocked)
        assert!(limiter.check_register("10.0.0.2").is_ok());
        assert!(limiter.check_register("10.0.0.2").is_ok());
        assert!(matches!(
            limiter.check_register("10.0.0.2"),
            Err(AppError::TooManyRequests(_))
        ));

        // Email action limits (3 per email, 5 per IP)
        for _ in 0..3 {
            assert!(limiter.check_email_action("10.0.0.3", "alice@example.com").is_ok());
        }
        assert!(matches!(
            limiter.check_email_action("10.0.0.3", "alice@example.com"),
            Err(AppError::TooManyRequests(_))
        ));
        assert!(limiter.check_email_action("10.0.0.3", "bob@example.com").is_ok());
        assert!(limiter.check_email_action("10.0.0.3", "carol@example.com").is_ok());
        assert!(matches!(
            limiter.check_email_action("10.0.0.3", "dave@example.com"),
            Err(AppError::TooManyRequests(_))
        ));
    }

    #[test]
    fn security_headers_applied_to_app_and_swagger_routes() {
        let mut app_headers = HeaderMap::new();
        apply_security_headers(&mut app_headers, "/api/v1/transactions", false, false);
        assert_eq!(app_headers.get(header::X_CONTENT_TYPE_OPTIONS).unwrap(), "nosniff");
        assert_eq!(app_headers.get(header::X_FRAME_OPTIONS).unwrap(), "DENY");
        assert_eq!(app_headers.get(header::REFERRER_POLICY).unwrap(), "no-referrer");
        assert_eq!(
            app_headers.get("permissions-policy").unwrap(),
            "camera=(), microphone=(), geolocation=(), payment=()"
        );
        let app_csp = app_headers
            .get(header::CONTENT_SECURITY_POLICY)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(app_csp.contains("script-src 'self';"));
        assert!(!app_csp.contains("teller.io"));
        assert!(!app_csp.contains("script-src 'self' 'unsafe-inline'"));

        let mut teller_headers = HeaderMap::new();
        apply_security_headers(&mut teller_headers, "/api/v1/transactions", false, true);
        let teller_csp = teller_headers
            .get(header::CONTENT_SECURITY_POLICY)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(teller_csp.contains("script-src 'self' https://cdn.teller.io;"));
        assert!(!teller_csp.contains("script-src 'self' 'unsafe-inline'"));
        assert!(app_headers.get(header::STRICT_TRANSPORT_SECURITY).is_none());

        let mut docs_headers = HeaderMap::new();
        apply_security_headers(&mut docs_headers, "/api/docs", true, false);
        let docs_csp = docs_headers
            .get(header::CONTENT_SECURITY_POLICY)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(docs_csp.contains("script-src 'self' 'unsafe-inline'"));
        assert_eq!(
            docs_headers
                .get(header::STRICT_TRANSPORT_SECURITY)
                .unwrap(),
            "max-age=31536000; includeSubDomains"
        );
        assert!(app_headers.get("x-robots-tag").is_none());

        let mut privacy_headers = HeaderMap::new();
        apply_security_headers(&mut privacy_headers, "/privacy", false, false);
        assert_eq!(
            privacy_headers.get("x-robots-tag").unwrap(),
            "noindex, nofollow"
        );

        let mut terms_headers = HeaderMap::new();
        apply_security_headers(&mut terms_headers, "/terms", false, false);
        assert_eq!(
            terms_headers.get("x-robots-tag").unwrap(),
            "noindex, nofollow"
        );
    }

    #[test]
    fn reauth_limit_is_per_user() {
        let limiter = AuthRateLimiter::default();
        for _ in 0..DEFAULT_MAX_REAUTH_PER_USER {
            assert!(limiter.check_reauth("user-a").is_ok());
        }
        assert!(limiter.check_reauth("user-a").is_err());
        assert!(limiter.check_reauth("user-b").is_ok());
    }

    #[test]
    fn resolve_client_ip_respects_trust_proxy_flag() {
        let mut headers = HeaderMap::new();
        headers.insert("x-forwarded-for", HeaderValue::from_static("198.51.100.7, 10.0.0.1"));
        let peer: IpAddr = "127.0.0.1".parse().unwrap();

        assert_eq!(resolve_client_ip(&headers, Some(peer), false), "127.0.0.1");
        assert_eq!(resolve_client_ip(&headers, Some(peer), true), "10.0.0.1");

        // A client-supplied (spoofed) leading entry must not win over the proxy-appended one.
        headers.insert("x-forwarded-for", HeaderValue::from_static("1.2.3.4, 198.51.100.7"));
        assert_eq!(resolve_client_ip(&headers, Some(peer), true), "198.51.100.7");

        headers.insert("x-forwarded-for", HeaderValue::from_static("not-an-ip"));
        headers.insert("x-real-ip", HeaderValue::from_static("203.0.113.9"));
        assert_eq!(resolve_client_ip(&headers, Some(peer), true), "203.0.113.9");
    }

    #[test]
    fn validate_origin_blocks_csrf_and_mcp_dns_rebinding() {
        let allowed = vec!["https://openflow.example.com".to_string()];

        // Cross-origin logout blocked
        let mut evil_headers = HeaderMap::new();
        evil_headers.insert(header::HOST, HeaderValue::from_static("openflow.example.com"));
        evil_headers.insert(header::ORIGIN, HeaderValue::from_static("https://evil.example"));
        assert!(matches!(
            validate_origin_and_fetch_site(
                &Method::POST,
                "/api/v1/auth/logout",
                &evil_headers,
                &allowed
            ),
            Err(AppError::Forbidden(_))
        ));

        // Same-origin via Host header allowed
        let mut same_headers = HeaderMap::new();
        same_headers.insert(header::HOST, HeaderValue::from_static("localhost:8080"));
        same_headers.insert(header::ORIGIN, HeaderValue::from_static("http://localhost:8080"));
        assert!(
            validate_origin_and_fetch_site(
                &Method::POST,
                "/api/v1/auth/logout",
                &same_headers,
                &allowed
            )
            .is_ok()
        );

        // Bearer requests bypass CSRF Origin checks
        let mut bearer_headers = evil_headers.clone();
        bearer_headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer of_pat_123"),
        );
        assert!(
            validate_origin_and_fetch_site(
                &Method::POST,
                "/api/v1/transactions/1/categorize",
                &bearer_headers,
                &allowed
            )
            .is_ok()
        );

        // Sec-Fetch-Site: cross-site blocked when Origin omitted
        let mut fetch_site_headers = HeaderMap::new();
        fetch_site_headers.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
        assert!(matches!(
            validate_origin_and_fetch_site(
                &Method::DELETE,
                "/api/v1/tokens/1",
                &fetch_site_headers,
                &allowed
            ),
            Err(AppError::Forbidden(_))
        ));

        // /mcp blocks evil Origin (DNS rebinding) but allows no-Origin server clients
        assert!(matches!(
            validate_origin_and_fetch_site(&Method::POST, "/mcp", &evil_headers, &allowed),
            Err(AppError::Forbidden(_))
        ));
        assert!(
            validate_origin_and_fetch_site(&Method::POST, "/mcp", &HeaderMap::new(), &allowed)
                .is_ok()
        );
    }

    #[test]
    fn rate_limiter_enforces_invite_lookup_limit() {
        let limiter = AuthRateLimiter::default();
        for _ in 0..DEFAULT_MAX_INVITE_LOOKUP_PER_IP {
            assert!(limiter.check_invite_lookup("203.0.113.42").is_ok());
        }
        assert!(matches!(
            limiter.check_invite_lookup("203.0.113.42"),
            Err(AppError::TooManyRequests(_))
        ));
        assert!(limiter.check_invite_lookup("203.0.113.43").is_ok());
    }

    #[test]
    fn password_policy_validation_enforces_length_and_character_rules() {
        let default_policy = PasswordPolicy::default();
        assert!(default_policy.validate("short123456").is_err());
        assert!(default_policy.validate("correct horse").is_ok());
        assert!(default_policy.validate(&"a".repeat(129)).is_err());

        let strict_policy = PasswordPolicy {
            min_length: 14,
            max_length: 128,
            require_uppercase: true,
            require_lowercase: true,
            require_digit: true,
            require_special: true,
        };
        assert!(strict_policy.validate("alllowercase1!").is_err());
        assert!(strict_policy.validate("NoSpecialChar1").is_err());
        assert!(strict_policy.validate("NoNumberHere!!").is_err());
        assert!(strict_policy.validate("ValidPass123!@").is_ok());
    }
}
