use std::{
    collections::{HashMap, VecDeque},
    convert::Infallible,
    net::SocketAddr,
    sync::Mutex,
    time::{Duration, Instant},
};

use axum::{
    extract::{ConnectInfo, FromRequestParts, Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, header, request::Parts},
    middleware::Next,
    response::Response,
};

use crate::{auth::AppState, error::AppError};

const DEFAULT_WINDOW_SECS: u64 = 15 * 60;
const DEFAULT_MAX_LOGIN_PER_EMAIL: usize = 10;
const DEFAULT_MAX_LOGIN_PER_IP: usize = 20;
const DEFAULT_MAX_REGISTER_PER_IP: usize = 5;
const MAX_TRACKED_BUCKETS: usize = 1024;

/// Extracts the remote client IP from Axum `ConnectInfo<SocketAddr>`, falling back to `"unknown"`.
#[derive(Clone, Debug)]
pub struct ClientIp(pub String);

impl<S> FromRequestParts<S> for ClientIp
where
    S: Send + Sync,
{
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        let ip = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|ci| ci.0.ip().to_string())
            .unwrap_or_else(|| "unknown".to_string());
        Ok(Self(ip))
    }
}

/// Sliding-window in-memory rate limiter for authentication endpoints.
pub struct AuthRateLimiter {
    window: Duration,
    max_login_per_email: usize,
    max_login_per_ip: usize,
    max_register_per_ip: usize,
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
}

pub fn csp_for_path(path: &str) -> &'static str {
    if path.starts_with("/api/docs") {
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://validator.swagger.io; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    } else {
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    }
}

pub fn apply_security_headers(headers: &mut HeaderMap, path: &str, hsts: bool) {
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
        HeaderValue::from_static(csp_for_path(path)),
    );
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
    let mut response = next.run(req).await;
    apply_security_headers(response.headers_mut(), &path, hsts);
    response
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
    }

    #[test]
    fn security_headers_applied_to_app_and_swagger_routes() {
        let mut app_headers = HeaderMap::new();
        apply_security_headers(&mut app_headers, "/api/v1/transactions", false);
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
        assert!(!app_csp.contains("script-src 'self' 'unsafe-inline'"));
        assert!(app_headers.get(header::STRICT_TRANSPORT_SECURITY).is_none());

        let mut docs_headers = HeaderMap::new();
        apply_security_headers(&mut docs_headers, "/api/docs", true);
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
    }
}
