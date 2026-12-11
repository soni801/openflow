use std::sync::LazyLock;

use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode, header},
};
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::{ActorType, AppState, AuthContext, SESSION_COOKIE_NAME, VALID_SCOPES, format_avatar_url},
    crypto::{SecretPurpose, decrypt_secret, generate_random_token, hash_password, sha256_hex, verify_password},
    error::AppError,
    security::{ClientIp, PasswordPolicy, load_password_policy},
    totp,
};

pub const MAX_PASSWORD_LEN: usize = 128;

static DUMMY_PASSWORD_HASH: LazyLock<String> = LazyLock::new(|| {
    hash_password("openflow-dummy-password-for-timing-equalization").expect("dummy hash")
});

#[derive(Debug, Deserialize, ToSchema)]
pub struct RegisterRequest {
    pub email: String,
    pub password: String,
    pub display_name: String,
    #[serde(default = "default_currency")]
    pub base_currency: String,
}

pub(crate) fn default_currency() -> String {
    "NOK".to_string()
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct LoginRequest {
    pub email: String,
    pub password: String,
    #[serde(default)]
    pub totp_code: Option<String>,
    #[serde(default)]
    pub recovery_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CurrencyMigrationSummary {
    pub from_currency: String,
    pub to_currency: String,
    pub fx_rate_used: Option<f64>,
    pub fx_fallback: bool,
    pub transactions_revalued: i64,
    pub budget_income_converted: bool,
    pub previous_expected_income_minor: Option<i64>,
    pub new_expected_income_minor: Option<i64>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct AuthUserResponse {
    pub id: Uuid,
    pub email: String,
    pub display_name: String,
    pub base_currency: String,
    pub auth_method: String,
    pub totp_enabled: bool,
    pub email_verified: bool,
    pub is_admin: bool,
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub verification_required: bool,
    pub scopes: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub currency_migration: Option<CurrencyMigrationSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending_email: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct AuthConfigResponse {
    pub allow_registration: bool,
    pub email_enabled: bool,
    pub require_email_verification: bool,
    pub privacy_operator_name: Option<String>,
    pub privacy_operator_address: Option<String>,
    pub privacy_operator_org_number: Option<String>,
    pub privacy_contact_email: Option<String>,
    pub privacy_operator_details_visibility: String,
    pub privacy_backup_retention_days: Option<u32>,
    pub audit_log_retention_days: u32,
    pub privacy_shutdown_notice_days: u32,
    pub privacy_processors: Vec<crate::config::PrivacyProcessorConfig>,
    pub privacy_third_country_transfers: Option<String>,
    pub enable_banking_gdpr_role: String,
    pub privacy_policy_version: String,
    pub privacy_policy_updated_at: Option<String>,
    pub privacy_policy_url: Option<String>,
    pub has_custom_privacy_policy: bool,
    pub terms_version: String,
    pub terms_updated_at: Option<String>,
    pub terms_url: Option<String>,
    pub has_custom_terms: bool,
    pub terms_termination_notice_days: u32,
    pub consent_valid_days: i64,
    pub enable_banking_configured: bool,
    pub password_policy: PasswordPolicy,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct LegalDocumentsResponse {
    pub privacy_markdown: Option<String>,
    pub privacy_url: Option<String>,
    pub terms_markdown: Option<String>,
    pub terms_url: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct VerifyEmailRequest {
    pub token: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct VerifyEmailResponse {
    pub email: String,
    pub verified: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ConfirmEmailChangeResponse {
    pub email: String,
    pub message: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct EmailActionRequest {
    pub email: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct MessageResponse {
    pub message: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ResetPasswordRequest {
    pub token: String,
    pub new_password: String,
}

#[derive(sqlx::FromRow)]
struct UserRow {
    id: Uuid,
    email: String,
    password_hash: String,
    display_name: String,
    base_currency: String,
    totp_enabled: bool,
    totp_secret_encrypted: Option<String>,
    totp_last_used_step: Option<i64>,
    email_verified_at: Option<chrono::DateTime<Utc>>,
    is_admin: bool,
    avatar_updated_at: Option<chrono::DateTime<Utc>>,
}

pub fn extract_user_agent(headers: &HeaderMap) -> Option<String> {
    headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(256).collect())
}

pub fn build_session_cookie(token: String, secure: bool) -> Cookie<'static> {
    Cookie::build((SESSION_COOKIE_NAME, token))
        .http_only(true)
        .same_site(SameSite::Lax)
        .path("/")
        .max_age(time::Duration::days(30))
        .secure(secure)
        .build()
}

pub fn build_clear_cookie(secure: bool) -> Cookie<'static> {
    Cookie::build((SESSION_COOKIE_NAME, ""))
        .http_only(true)
        .same_site(SameSite::Lax)
        .path("/")
        .max_age(time::Duration::ZERO)
        .secure(secure)
        .build()
}

pub(crate) fn validate_currency(code: &str) -> Result<String, AppError> {
    let trimmed = code.trim().to_ascii_uppercase();
    if trimmed.len() == 3 && trimmed.bytes().all(|b| b.is_ascii_uppercase()) {
        Ok(trimmed)
    } else {
        Err(AppError::BadRequest(
            "base_currency must be a 3-letter ISO 4217 currency code (e.g. NOK).".to_string(),
        ))
    }
}

pub(crate) async fn provision_new_user_defaults(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user_id: Uuid,
) -> Result<(), AppError> {
    // Seed default 50/30/20 budget buckets
    let needs_id: (Uuid,) = sqlx::query_as(
        r#"
        INSERT INTO budget_buckets (user_id, name, slug, target_percentage_bps, color, sort_order)
        VALUES ($1, 'Needs', 'needs', 5000, '#3b82f6', 1)
        RETURNING id
        "#,
    )
    .bind(user_id)
    .fetch_one(&mut **tx)
    .await?;

    let wants_id: (Uuid,) = sqlx::query_as(
        r#"
        INSERT INTO budget_buckets (user_id, name, slug, target_percentage_bps, color, sort_order)
        VALUES ($1, 'Wants', 'wants', 3000, '#8b5cf6', 2)
        RETURNING id
        "#,
    )
    .bind(user_id)
    .fetch_one(&mut **tx)
    .await?;

    let savings_id: (Uuid,) = sqlx::query_as(
        r#"
        INSERT INTO budget_buckets (user_id, name, slug, target_percentage_bps, color, sort_order)
        VALUES ($1, 'Savings', 'savings', 2000, '#10b981', 3)
        RETURNING id
        "#,
    )
    .bind(user_id)
    .fetch_one(&mut **tx)
    .await?;

    // Seed starter categories
    let starter_categories: &[(&str, Option<Uuid>, &str, &str)] = &[
        ("Housing & Utilities", Some(needs_id.0), "expense", "#3b82f6"),
        ("Groceries", Some(needs_id.0), "expense", "#2563eb"),
        ("Transportation", Some(needs_id.0), "expense", "#0284c7"),
        ("Dining & Entertainment", Some(wants_id.0), "expense", "#8b5cf6"),
        ("Shopping", Some(wants_id.0), "expense", "#a855f7"),
        ("Savings & Investments", Some(savings_id.0), "expense", "#10b981"),
        ("Salary & Income", None, "income", "#22c55e"),
        ("Internal Transfer", None, "transfer", "#64748b"),
    ];

    for (name, bucket_id, kind, color) in starter_categories {
        sqlx::query(
            r#"
            INSERT INTO categories (user_id, bucket_id, name, kind, color, is_system)
            VALUES ($1, $2, $3, $4, $5, true)
            "#,
        )
        .bind(user_id)
        .bind(*bucket_id)
        .bind(*name)
        .bind(*kind)
        .bind(*color)
        .execute(&mut **tx)
        .await?;
    }

    // Seed default active 50/30/20 budget plan
    sqlx::query(
        r#"
        INSERT INTO budget_plans (user_id, name, is_active, cycle_start_day, income_basis, expected_monthly_income_minor)
        VALUES ($1, 'Default 50/30/20 Plan', true, 1, 'fixed', 0)
        "#,
    )
    .bind(user_id)
    .execute(&mut **tx)
    .await?;

    Ok(())
}

async fn issue_email_action_token(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user_id: Uuid,
    purpose: &str,
    prefix: &str,
    ttl: Duration,
) -> Result<String, AppError> {
    sqlx::query("DELETE FROM email_action_tokens WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL")
        .bind(user_id)
        .bind(purpose)
        .execute(&mut **tx)
        .await?;

    let (raw_token, _, token_hash) = generate_random_token(prefix);
    let expires_at = Utc::now() + ttl;
    sqlx::query(
        r#"
        INSERT INTO email_action_tokens (user_id, purpose, token_hash, expires_at)
        VALUES ($1, $2, $3, $4)
        "#,
    )
    .bind(user_id)
    .bind(purpose)
    .bind(&token_hash)
    .bind(expires_at)
    .execute(&mut **tx)
    .await?;

    Ok(raw_token)
}

pub(crate) fn build_auth_config_response(
    config: &crate::config::Config,
    email_enabled: bool,
    is_authenticated: bool,
    password_policy: PasswordPolicy,
) -> AuthConfigResponse {
    let reveal_operator_details =
        config.privacy_operator_details_visibility != "authenticated" || is_authenticated;

    AuthConfigResponse {
        allow_registration: config.allow_registration,
        email_enabled,
        require_email_verification: config.require_email_verification,
        privacy_operator_name: if reveal_operator_details {
            config.privacy_operator_name.clone()
        } else {
            None
        },
        privacy_operator_address: if reveal_operator_details {
            config.privacy_operator_address.clone()
        } else {
            None
        },
        privacy_operator_org_number: if reveal_operator_details {
            config.privacy_operator_org_number.clone()
        } else {
            None
        },
        privacy_contact_email: config.privacy_contact_email.clone(),
        privacy_operator_details_visibility: config.privacy_operator_details_visibility.clone(),
        privacy_backup_retention_days: config.privacy_backup_retention_days,
        audit_log_retention_days: config.audit_log_retention_days,
        privacy_shutdown_notice_days: config.privacy_shutdown_notice_days,
        privacy_processors: config.privacy_processors.clone(),
        privacy_third_country_transfers: config.privacy_third_country_transfers.clone(),
        enable_banking_gdpr_role: config.enable_banking_gdpr_role.clone(),
        privacy_policy_version: config.privacy_policy_version.clone(),
        privacy_policy_updated_at: config.privacy_policy_updated_at.clone(),
        privacy_policy_url: config.privacy_policy_url.clone(),
        has_custom_privacy_policy: config.has_custom_privacy_policy(),
        terms_version: config.terms_version.clone(),
        terms_updated_at: config.terms_updated_at.clone(),
        terms_url: config.terms_url.clone(),
        has_custom_terms: config.terms_markdown.is_some() || config.terms_url.is_some(),
        terms_termination_notice_days: config.terms_termination_notice_days,
        consent_valid_days: config.consent_valid_days,
        enable_banking_configured: config.enable_banking_app_id.is_some()
            && config.enable_banking_private_key_path.is_some(),
        password_policy,
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/auth/config",
    tag = "Auth",
    responses(
        (status = 200, description = "Public auth configuration", body = AuthConfigResponse)
    )
)]
pub async fn auth_config(
    State(state): State<AppState>,
    jar: CookieJar,
) -> Json<AuthConfigResponse> {
    let is_authenticated = if state.config.privacy_operator_details_visibility == "authenticated" {
        if let Some(cookie) = jar.get(SESSION_COOKIE_NAME) {
            let token_hash = sha256_hex(cookie.value());
            sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM sessions WHERE token_hash = $1 AND expires_at > now())",
            )
            .bind(token_hash)
            .fetch_one(&state.db)
            .await
            .unwrap_or(false)
        } else {
            false
        }
    } else {
        true
    };

    let password_policy = load_password_policy(&state.db).await;

    let mut response = build_auth_config_response(
        &state.config,
        state.mailer.is_some(),
        is_authenticated,
        password_policy,
    );
    if !response.allow_registration {
        response.allow_registration = !has_any_users(&state.db).await.unwrap_or(true);
    }
    Json(response)
}

/// Whether at least one account exists. While none does, the first (admin) account may always
/// register, so `ALLOW_REGISTRATION` can stay `false` from the very first boot.
async fn has_any_users(db: &sqlx::PgPool) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users)")
        .fetch_one(db)
        .await?)
}

#[utoipa::path(
    get,
    path = "/api/v1/legal/documents",
    tag = "Auth",
    responses(
        (status = 200, description = "Custom legal documents and external URLs", body = LegalDocumentsResponse)
    )
)]
pub async fn legal_documents(State(state): State<AppState>) -> Json<LegalDocumentsResponse> {
    Json(LegalDocumentsResponse {
        privacy_markdown: state.config.privacy_policy_markdown.clone(),
        privacy_url: state.config.privacy_policy_url.clone(),
        terms_markdown: state.config.terms_markdown.clone(),
        terms_url: state.config.terms_url.clone(),
    })
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/register",
    tag = "Auth",
    request_body = RegisterRequest,
    responses(
        (status = 201, description = "User registered and signed in", body = AuthUserResponse),
        (status = 400, description = "Invalid input", body = crate::error::ProblemDetails),
        (status = 403, description = "Registration is disabled", body = crate::error::ProblemDetails),
        (status = 409, description = "Email already registered", body = crate::error::ProblemDetails),
        (status = 429, description = "Too many registration attempts", body = crate::error::ProblemDetails)
    )
)]
pub async fn register(
    State(state): State<AppState>,
    client_ip: ClientIp,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<RegisterRequest>,
) -> Result<(StatusCode, CookieJar, Json<AuthUserResponse>), AppError> {
    let registration_disabled = || {
        AppError::Forbidden("User registration is disabled on this server.".to_string())
    };
    if !state.config.allow_registration && has_any_users(&state.db).await? {
        return Err(registration_disabled());
    }

    state.auth_rate_limiter.check_register(&client_ip.0)?;

    let email = req.email.trim().to_lowercase();
    if !email.contains('@') || email.len() < 5 {
        return Err(AppError::BadRequest("Please provide a valid email address.".to_string()));
    }
    let policy = load_password_policy(&state.db).await;
    policy.validate(&req.password)?;
    let display_name = req.display_name.trim().to_string();
    if display_name.is_empty() {
        return Err(AppError::BadRequest("Display name is required.".to_string()));
    }
    let base_currency = validate_currency(&req.base_currency)?;
    let password_hash = hash_password(&req.password)?;

    let mut tx = state.db.begin().await?;

    let existing: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM users WHERE email = $1")
        .bind(&email)
        .fetch_optional(&mut *tx)
        .await?;
    if existing.is_some() {
        return Err(AppError::Conflict(
            "An account with this email already exists.".to_string(),
        ));
    }

    sqlx::query("SELECT pg_advisory_xact_lock(84920147291042)")
        .execute(&mut *tx)
        .await?;

    let has_any_users: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users)")
        .fetch_one(&mut *tx)
        .await?;
    if !state.config.allow_registration && has_any_users {
        return Err(registration_disabled());
    }
    let is_admin = !has_any_users;

    let user_id: (Uuid,) = sqlx::query_as(
        r#"
        INSERT INTO users (email, password_hash, display_name, base_currency, is_admin)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id
        "#,
    )
    .bind(&email)
    .bind(&password_hash)
    .bind(&display_name)
    .bind(&base_currency)
    .bind(is_admin)
    .fetch_one(&mut *tx)
    .await?;
    let user_id = user_id.0;

    provision_new_user_defaults(&mut tx, user_id).await?;

    let verify_token = if state.mailer.is_some() {
        Some(issue_email_action_token(&mut tx, user_id, "verify_email", "of_ev_", Duration::hours(24)).await?)
    } else {
        None
    };

    if state.config.require_email_verification {
        tx.commit().await?;

        if let (Some(mailer), Some(raw_token)) = (state.mailer.as_ref(), verify_token.as_deref())
            && let Err(err) = mailer
                .send_verification_email(&email, &display_name, raw_token)
                .await
        {
            tracing::error!(error = %err, email = %email, "Failed to send verification email during registration");
        }

        return Ok((
            StatusCode::CREATED,
            jar,
            Json(AuthUserResponse {
                id: user_id,
                email,
                display_name,
                base_currency,
                auth_method: "pending_verification".to_string(),
                totp_enabled: false,
                email_verified: false,
                is_admin,
                avatar_url: None,
                verification_required: true,
                scopes: vec![],
                currency_migration: None,
                pending_email: None,
            }),
        ));
    }

    // Create interactive session
    let (session_token, _, session_hash) = generate_random_token("of_sess_");
    let expires_at = Utc::now() + Duration::days(30);
    let user_agent = extract_user_agent(&headers);
    sqlx::query(
        r#"
        INSERT INTO sessions (user_id, token_hash, expires_at, user_agent, ip_address)
        VALUES ($1, $2, $3, $4, $5)
        "#,
    )
    .bind(user_id)
    .bind(&session_hash)
    .bind(expires_at)
    .bind(&user_agent)
    .bind(&client_ip.0)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    if let (Some(mailer), Some(raw_token)) = (state.mailer.clone(), verify_token) {
        let email_clone = email.clone();
        let name_clone = display_name.clone();
        tokio::spawn(async move {
            if let Err(err) = mailer
                .send_verification_email(&email_clone, &name_clone, &raw_token)
                .await
            {
                tracing::error!(error = %err, email = %email_clone, "Failed to send optional verification email");
            }
        });
    }

    let jar = jar.add(build_session_cookie(session_token, state.config.cookie_secure));
    Ok((
        StatusCode::CREATED,
        jar,
        Json(AuthUserResponse {
            id: user_id,
            email,
            display_name,
            base_currency,
            auth_method: "session".to_string(),
            totp_enabled: false,
            email_verified: false,
            is_admin,
            avatar_url: None,
            verification_required: false,
            scopes: VALID_SCOPES.iter().map(|s| (*s).to_string()).collect(),
            currency_migration: None,
            pending_email: None,
        }),
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/login",
    tag = "Auth",
    request_body = LoginRequest,
    responses(
        (status = 200, description = "Signed in", body = AuthUserResponse),
        (status = 401, description = "Invalid credentials", body = crate::error::ProblemDetails),
        (status = 429, description = "Too many login attempts", body = crate::error::ProblemDetails)
    )
)]
pub async fn login(
    State(state): State<AppState>,
    client_ip: ClientIp,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<LoginRequest>,
) -> Result<(CookieJar, Json<AuthUserResponse>), AppError> {
    let email = req.email.trim().to_lowercase();
    state.auth_rate_limiter.check_login(&client_ip.0, &email)?;

    if req.password.len() > MAX_PASSWORD_LEN {
        return Err(AppError::Unauthorized);
    }

    let user = sqlx::query_as::<_, UserRow>(
        r#"
        SELECT
            id,
            email,
            password_hash,
            display_name,
            TRIM(base_currency) AS base_currency,
            totp_enabled,
            totp_secret_encrypted,
            totp_last_used_step,
            email_verified_at,
            is_admin,
            avatar_updated_at
        FROM users
        WHERE email = $1
        "#,
    )
    .bind(&email)
    .fetch_optional(&state.db)
    .await?;

    let Some(user) = user else {
        let _ = verify_password(&req.password, &DUMMY_PASSWORD_HASH);
        return Err(AppError::Unauthorized);
    };

    if !verify_password(&req.password, &user.password_hash)? {
        return Err(AppError::Unauthorized);
    }

    if state.config.require_email_verification && user.email_verified_at.is_none() {
        return Err(AppError::EmailNotVerified);
    }

    if user.totp_enabled {
        let totp_code = req
            .totp_code
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let recovery_code = req
            .recovery_code
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        if let Some(code) = totp_code {
            let encrypted_secret = user.totp_secret_encrypted.as_deref().ok_or_else(|| {
                AppError::Internal("TOTP is enabled but secret is missing.".to_string())
            })?;
            let secret = decrypt_secret(&state.config.encryption_key, SecretPurpose::TotpSecret, user.id, encrypted_secret)?;
            let Some(matched_step) = totp::verify_totp_code(
                &secret,
                code,
                Utc::now().timestamp(),
                user.totp_last_used_step,
            ) else {
                return Err(AppError::Unauthorized);
            };

            let updated = sqlx::query(
                r#"
                UPDATE users
                SET totp_last_used_step = $2
                WHERE id = $1
                  AND (totp_last_used_step IS NULL OR totp_last_used_step < $2)
                "#,
            )
            .bind(user.id)
            .bind(matched_step)
            .execute(&state.db)
            .await?;

            if updated.rows_affected() != 1 {
                return Err(AppError::Unauthorized);
            }
        } else if let Some(rc) = recovery_code {
            let normalized = totp::normalize_recovery_code(rc);
            if normalized.is_empty() {
                return Err(AppError::Unauthorized);
            }
            let code_hash = sha256_hex(&normalized);
            let mut tx = state.db.begin().await?;
            let consumed: Option<(Uuid,)> = sqlx::query_as(
                r#"
                UPDATE user_recovery_codes
                SET used_at = now()
                WHERE id = (
                    SELECT id
                    FROM user_recovery_codes
                    WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
                    LIMIT 1
                    FOR UPDATE SKIP LOCKED
                )
                AND used_at IS NULL
                RETURNING id
                "#,
            )
            .bind(user.id)
            .bind(&code_hash)
            .fetch_optional(&mut *tx)
            .await?;

            let Some((code_id,)) = consumed else {
                return Err(AppError::Unauthorized);
            };

            sqlx::query(
                r#"
                INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
                VALUES ($1, 'user', $1, 'auth.recovery_code_used', 'user_recovery_code', $2, '{}'::jsonb)
                "#,
            )
            .bind(user.id)
            .bind(code_id)
            .execute(&mut *tx)
            .await?;

            tx.commit().await?;
        } else {
            return Err(AppError::TotpRequired);
        }
    }

    state.auth_rate_limiter.clear_login_email(&email);

    let (session_token, _, session_hash) = generate_random_token("of_sess_");
    let expires_at = Utc::now() + Duration::days(30);
    let user_agent = extract_user_agent(&headers);
    sqlx::query(
        r#"
        INSERT INTO sessions (user_id, token_hash, expires_at, user_agent, ip_address)
        VALUES ($1, $2, $3, $4, $5)
        "#,
    )
    .bind(user.id)
    .bind(&session_hash)
    .bind(expires_at)
    .bind(&user_agent)
    .bind(&client_ip.0)
    .execute(&state.db)
    .await?;

    let pending_email = fetch_pending_email(&state.db, user.id).await;
    let jar = jar.add(build_session_cookie(session_token, state.config.cookie_secure));
    Ok((
        jar,
        Json(AuthUserResponse {
            id: user.id,
            email: user.email,
            display_name: user.display_name,
            base_currency: user.base_currency,
            auth_method: "session".to_string(),
            totp_enabled: user.totp_enabled,
            email_verified: user.email_verified_at.is_some(),
            is_admin: user.is_admin,
            avatar_url: format_avatar_url(user.id, user.avatar_updated_at),
            verification_required: false,
            scopes: VALID_SCOPES.iter().map(|s| (*s).to_string()).collect(),
            currency_migration: None,
            pending_email,
        }),
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/logout",
    tag = "Auth",
    responses(
        (status = 204, description = "Signed out")
    )
)]
pub async fn logout(
    State(state): State<AppState>,
    jar: CookieJar,
) -> Result<(StatusCode, CookieJar), AppError> {
    if let Some(cookie) = jar.get(SESSION_COOKIE_NAME) {
        let token_hash = sha256_hex(cookie.value());
        sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
            .bind(&token_hash)
            .execute(&state.db)
            .await?;
    }

    let jar = jar.add(build_clear_cookie(state.config.cookie_secure));
    Ok((StatusCode::NO_CONTENT, jar))
}

pub(crate) async fn fetch_pending_email(db: &sqlx::PgPool, user_id: Uuid) -> Option<String> {
    sqlx::query_scalar::<_, Option<String>>(
        r#"
        SELECT payload
        FROM email_action_tokens
        WHERE user_id = $1
          AND purpose = 'change_email'
          AND used_at IS NULL
          AND expires_at > now()
        ORDER BY created_at DESC
        LIMIT 1
        "#,
    )
    .bind(user_id)
    .fetch_optional(db)
    .await
    .ok()
    .flatten()
    .flatten()
}

#[utoipa::path(
    get,
    path = "/api/v1/auth/me",
    tag = "Auth",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    responses(
        (status = 200, description = "Authenticated user profile", body = AuthUserResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails)
    )
)]
pub async fn me(State(state): State<AppState>, auth: AuthContext) -> Json<AuthUserResponse> {
    let auth_method = match auth.actor_type {
        ActorType::User => "session",
        ActorType::ApiToken => "api_token",
        ActorType::Mcp => "mcp",
    };
    let pending_email = fetch_pending_email(&state.db, auth.actor_user_id).await;

    Json(AuthUserResponse {
        id: auth.actor_user_id,
        email: auth.email,
        display_name: auth.display_name,
        base_currency: auth.actor_base_currency,
        auth_method: auth_method.to_string(),
        totp_enabled: auth.totp_enabled,
        email_verified: auth.email_verified,
        is_admin: auth.is_admin,
        avatar_url: auth.avatar_url,
        verification_required: false,
        scopes: auth.scopes,
        currency_migration: None,
        pending_email,
    })
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/verify-email",
    tag = "Auth",
    request_body = VerifyEmailRequest,
    responses(
        (status = 200, description = "Email verified", body = VerifyEmailResponse),
        (status = 400, description = "Invalid or expired verification token", body = crate::error::ProblemDetails)
    )
)]
pub async fn verify_email(
    State(state): State<AppState>,
    Json(req): Json<VerifyEmailRequest>,
) -> Result<Json<VerifyEmailResponse>, AppError> {
    let trimmed = req.token.trim();
    if trimmed.is_empty() {
        return Err(AppError::BadRequest(
            "Verification link is invalid or has expired.".to_string(),
        ));
    }

    let token_hash = sha256_hex(trimmed);
    let mut tx = state.db.begin().await?;

    let consumed: Option<(Uuid, Uuid)> = sqlx::query_as(
        r#"
        UPDATE email_action_tokens
        SET used_at = now()
        WHERE token_hash = $1
          AND purpose = 'verify_email'
          AND used_at IS NULL
          AND expires_at > now()
        RETURNING id, user_id
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((_, user_id)) = consumed else {
        return Err(AppError::BadRequest(
            "Verification link is invalid or has expired.".to_string(),
        ));
    };

    let (email,): (String,) = sqlx::query_as(
        r#"
        UPDATE users
        SET email_verified_at = COALESCE(email_verified_at, now())
        WHERE id = $1
        RETURNING email
        "#,
    )
    .bind(user_id)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'auth.email_verified', 'user', $1, '{}'::jsonb)
        "#,
    )
    .bind(user_id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(VerifyEmailResponse {
        email,
        verified: true,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/confirm-email-change",
    tag = "Auth",
    request_body = VerifyEmailRequest,
    responses(
        (status = 200, description = "Email address updated", body = ConfirmEmailChangeResponse),
        (status = 400, description = "Invalid or expired email change token", body = crate::error::ProblemDetails),
        (status = 409, description = "Email address already in use", body = crate::error::ProblemDetails)
    )
)]
pub async fn confirm_email_change(
    State(state): State<AppState>,
    Json(req): Json<VerifyEmailRequest>,
) -> Result<Json<ConfirmEmailChangeResponse>, AppError> {
    let trimmed = req.token.trim();
    if trimmed.is_empty() {
        return Err(AppError::BadRequest(
            "Email change link is invalid or has expired.".to_string(),
        ));
    }

    let token_hash = sha256_hex(trimmed);
    let mut tx = state.db.begin().await?;

    let token_row: Option<(Uuid, Uuid, Option<String>)> = sqlx::query_as(
        r#"
        SELECT id, user_id, payload
        FROM email_action_tokens
        WHERE token_hash = $1
          AND purpose = 'change_email'
          AND used_at IS NULL
          AND expires_at > now()
        FOR UPDATE
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((token_id, user_id, payload)) = token_row else {
        return Err(AppError::BadRequest(
            "Email change link is invalid or has expired.".to_string(),
        ));
    };

    let new_email = payload
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::BadRequest("Email change link is invalid or has expired.".to_string())
        })?;

    let conflict: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM users WHERE lower(email) = lower($1) AND id <> $2",
    )
    .bind(&new_email)
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await?;
    if conflict.is_some() {
        return Err(AppError::Conflict(
            "An account with this email already exists.".to_string(),
        ));
    }

    let previous_email: String = sqlx::query_scalar("SELECT email FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_one(&mut *tx)
        .await?;

    sqlx::query(
        r#"
        UPDATE users
        SET email = $2,
            email_verified_at = COALESCE(email_verified_at, now())
        WHERE id = $1
        "#,
    )
    .bind(user_id)
    .bind(&new_email)
    .execute(&mut *tx)
    .await?;

    sqlx::query("UPDATE email_action_tokens SET used_at = now() WHERE id = $1")
        .bind(token_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'profile.email_changed', 'user', $1, $2)
        "#,
    )
    .bind(user_id)
    .bind(serde_json::json!({
        "previous_email": previous_email,
        "new_email": new_email,
    }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(Json(ConfirmEmailChangeResponse {
        message: format!("Email address updated to {new_email}."),
        email: new_email,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/resend-verification",
    tag = "Auth",
    request_body = EmailActionRequest,
    responses(
        (status = 200, description = "Verification email queued if account exists and is unverified", body = MessageResponse),
        (status = 429, description = "Too many requests", body = crate::error::ProblemDetails),
        (status = 503, description = "Email delivery not configured", body = crate::error::ProblemDetails)
    )
)]
pub async fn resend_verification(
    State(state): State<AppState>,
    client_ip: ClientIp,
    Json(req): Json<EmailActionRequest>,
) -> Result<Json<MessageResponse>, AppError> {
    let Some(mailer) = state.mailer.clone() else {
        return Err(AppError::ServiceUnavailable(
            "Email delivery is not configured on this server.".to_string(),
        ));
    };

    let email = req.email.trim().to_lowercase();
    state.auth_rate_limiter.check_email_action(&client_ip.0, &email)?;

    if !email.is_empty() {
        let user: Option<(Uuid, String, Option<chrono::DateTime<Utc>>)> = sqlx::query_as(
            "SELECT id, display_name, email_verified_at FROM users WHERE email = $1",
        )
        .bind(&email)
        .fetch_optional(&state.db)
        .await?;

        if let Some((user_id, display_name, None)) = user {
            let mut tx = state.db.begin().await?;
            let raw_token = issue_email_action_token(
                &mut tx,
                user_id,
                "verify_email",
                "of_ev_",
                Duration::hours(24),
            )
            .await?;
            tx.commit().await?;

            let email_clone = email.clone();
            tokio::spawn(async move {
                if let Err(err) = mailer
                    .send_verification_email(&email_clone, &display_name, &raw_token)
                    .await
                {
                    tracing::error!(error = %err, email = %email_clone, "Failed to resend verification email");
                }
            });
        }
    }

    Ok(Json(MessageResponse {
        message: "If an unverified account with that email exists, a verification link has been sent."
            .to_string(),
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/forgot-password",
    tag = "Auth",
    request_body = EmailActionRequest,
    responses(
        (status = 200, description = "Password reset email queued if account exists", body = MessageResponse),
        (status = 429, description = "Too many requests", body = crate::error::ProblemDetails),
        (status = 503, description = "Email delivery not configured", body = crate::error::ProblemDetails)
    )
)]
pub async fn forgot_password(
    State(state): State<AppState>,
    client_ip: ClientIp,
    Json(req): Json<EmailActionRequest>,
) -> Result<Json<MessageResponse>, AppError> {
    let Some(mailer) = state.mailer.clone() else {
        return Err(AppError::ServiceUnavailable(
            "Email delivery is not configured on this server.".to_string(),
        ));
    };

    let email = req.email.trim().to_lowercase();
    state.auth_rate_limiter.check_email_action(&client_ip.0, &email)?;

    if !email.is_empty() {
        let user: Option<(Uuid, String)> =
            sqlx::query_as("SELECT id, display_name FROM users WHERE email = $1")
                .bind(&email)
                .fetch_optional(&state.db)
                .await?;

        if let Some((user_id, display_name)) = user {
            let mut tx = state.db.begin().await?;
            let raw_token = issue_email_action_token(
                &mut tx,
                user_id,
                "reset_password",
                "of_pr_",
                Duration::minutes(30),
            )
            .await?;
            tx.commit().await?;

            let email_clone = email.clone();
            tokio::spawn(async move {
                if let Err(err) = mailer
                    .send_password_reset_email(&email_clone, &display_name, &raw_token)
                    .await
                {
                    tracing::error!(error = %err, email = %email_clone, "Failed to send password reset email");
                }
            });
        }
    }

    Ok(Json(MessageResponse {
        message: "If an account with that email exists, a password reset link has been sent."
            .to_string(),
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/reset-password",
    tag = "Auth",
    request_body = ResetPasswordRequest,
    responses(
        (status = 200, description = "Password reset and active sessions revoked", body = MessageResponse),
        (status = 400, description = "Invalid password or expired reset token", body = crate::error::ProblemDetails)
    )
)]
pub async fn reset_password(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(req): Json<ResetPasswordRequest>,
) -> Result<(CookieJar, Json<MessageResponse>), AppError> {
    let trimmed_token = req.token.trim();
    if trimmed_token.is_empty() {
        return Err(AppError::BadRequest(
            "Password reset link is invalid or has expired.".to_string(),
        ));
    }

    let policy = load_password_policy(&state.db).await;
    policy.validate(&req.new_password)?;

    let new_hash = hash_password(&req.new_password)?;
    let token_hash = sha256_hex(trimmed_token);
    let mut tx = state.db.begin().await?;

    let consumed: Option<(Uuid, Uuid)> = sqlx::query_as(
        r#"
        UPDATE email_action_tokens
        SET used_at = now()
        WHERE token_hash = $1
          AND purpose = 'reset_password'
          AND used_at IS NULL
          AND expires_at > now()
        RETURNING id, user_id
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((_, user_id)) = consumed else {
        return Err(AppError::BadRequest(
            "Password reset link is invalid or has expired.".to_string(),
        ));
    };

    let (email,): (String,) = sqlx::query_as(
        r#"
        UPDATE users
        SET password_hash = $2,
            email_verified_at = COALESCE(email_verified_at, now())
        WHERE id = $1
        RETURNING email
        "#,
    )
    .bind(user_id)
    .bind(&new_hash)
    .fetch_one(&mut *tx)
    .await?;

    let revoked = sqlx::query("DELETE FROM sessions WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?
        .rows_affected();

    // A reset is account recovery: an attacker may have minted long-lived API tokens.
    let revoked_tokens = sqlx::query(
        "UPDATE api_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
    )
    .bind(user_id)
    .execute(&mut *tx)
    .await?
    .rows_affected();

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'auth.password_reset', 'user', $1, $2)
        "#,
    )
    .bind(user_id)
    .bind(serde_json::json!({ "revoked_sessions": revoked, "revoked_api_tokens": revoked_tokens }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    state.auth_rate_limiter.clear_login_email(&email);

    let jar = jar.add(build_clear_cookie(state.config.cookie_secure));
    Ok((
        jar,
        Json(MessageResponse {
            message: "Password has been reset. You can now sign in with your new password."
                .to_string(),
        }),
    ))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::config::{Config, INSECURE_DEV_ENCRYPTION_KEY_HEX};

    fn test_config() -> Config {
        let mut dev_key = [0u8; 32];
        hex::decode_to_slice(INSECURE_DEV_ENCRYPTION_KEY_HEX, &mut dev_key).expect("dev key");
        Config {
            host: "0.0.0.0".to_string(),
            port: 8080,
            database_url: "postgres://openflow:pw@postgres:5432/openflow".to_string(),
            encryption_key: dev_key,
            cookie_secure: false,
            allow_registration: false,
            public_base_url: "https://finance.example.no".to_string(),
            static_dir: PathBuf::from("./static"),
            enable_banking_app_id: None,
            enable_banking_private_key_path: None,
            enable_banking_api_url: "https://api.enablebanking.com".to_string(),
            enable_banking_sandbox: false,
            teller_application_id: None,
            teller_environment: "development".to_string(),
            teller_cert_path: None,
            teller_key_path: None,
            sync_interval_hours: 8,
            consent_valid_days: 90,
            cors_allowed_origins: vec![],
            enable_api_docs: false,
            trust_proxy: false,
            smtp: None,
            require_email_verification: false,
            webhook_allow_private_ips: false,
            app_env: "production".to_string(),
            privacy_operator_name: Some("Ola Nordmann".to_string()),
            privacy_operator_address: Some("Storgata 1, 0155 Oslo".to_string()),
            privacy_operator_org_number: Some("912 345 678".to_string()),
            privacy_contact_email: Some("privacy@example.no".to_string()),
            privacy_operator_details_visibility: "authenticated".to_string(),
            privacy_backup_retention_days: Some(30),
            audit_log_retention_days: 365,
            privacy_shutdown_notice_days: 30,
            privacy_processors: Vec::new(),
            privacy_third_country_transfers: None,
            enable_banking_gdpr_role: "controller".to_string(),
            privacy_policy_version: "1.0".to_string(),
            privacy_policy_updated_at: Some("2026-12-10".to_string()),
            privacy_policy_markdown: None,
            privacy_policy_url: None,
            terms_version: "1.0".to_string(),
            terms_updated_at: Some("2026-12-10".to_string()),
            terms_markdown: None,
            terms_url: None,
            terms_termination_notice_days: 14,
        }
    }

    #[test]
    fn auth_config_hides_operator_details_when_unauthenticated() {
        let cfg = test_config();

        let unauth = build_auth_config_response(&cfg, false, false, PasswordPolicy::default());
        assert_eq!(unauth.privacy_operator_name, None);
        assert_eq!(unauth.privacy_operator_address, None);
        assert_eq!(unauth.privacy_operator_org_number, None);
        assert_eq!(
            unauth.privacy_contact_email.as_deref(),
            Some("privacy@example.no")
        );

        let authed = build_auth_config_response(&cfg, false, true, PasswordPolicy::default());
        assert_eq!(authed.privacy_operator_name.as_deref(), Some("Ola Nordmann"));
        assert_eq!(
            authed.privacy_operator_address.as_deref(),
            Some("Storgata 1, 0155 Oslo")
        );
        assert_eq!(
            authed.privacy_operator_org_number.as_deref(),
            Some("912 345 678")
        );
    }

    #[test]
    fn auth_config_exposes_legal_override_metadata() {
        let mut cfg = test_config();
        let default_res = build_auth_config_response(&cfg, false, false, PasswordPolicy::default());
        assert_eq!(default_res.privacy_policy_url, None);
        assert_eq!(default_res.terms_url, None);
        assert!(!default_res.has_custom_privacy_policy);
        assert!(!default_res.has_custom_terms);

        cfg.privacy_policy_url = Some("https://legal.example.com/privacy".to_string());
        cfg.terms_markdown = Some("# Custom Terms".to_string());
        let custom_res = build_auth_config_response(&cfg, false, false, PasswordPolicy::default());
        assert_eq!(
            custom_res.privacy_policy_url.as_deref(),
            Some("https://legal.example.com/privacy")
        );
        assert_eq!(custom_res.terms_url, None);
        assert!(custom_res.has_custom_privacy_policy);
        assert!(custom_res.has_custom_terms);
    }
}
