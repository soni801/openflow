use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use axum_extra::extract::cookie::CookieJar;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::{AppState, AuthContext},
    crypto::{SecretPurpose, decrypt_secret, encrypt_secret, hash_password_async, sha256_hex, verify_password_async},
    error::AppError,
    routes::auth::{MAX_PASSWORD_LEN, build_clear_cookie},
    security::load_password_policy,
    totp,
};

fn default_true() -> bool {
    true
}

#[derive(Debug, Serialize, ToSchema)]
pub struct SecurityStatusResponse {
    pub email_verified: bool,
    pub email_verified_at: Option<DateTime<Utc>>,
    pub email_enabled: bool,
    pub totp_enabled: bool,
    pub totp_enabled_at: Option<DateTime<Utc>>,
    pub recovery_codes_remaining: i64,
    pub active_sessions_count: i64,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ChangePasswordRequest {
    pub current_password: String,
    pub new_password: String,
    #[serde(default = "default_true")]
    pub revoke_other_sessions: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct SessionSummary {
    pub id: Uuid,
    pub ip_address: Option<String>,
    pub user_agent: Option<String>,
    pub created_at: DateTime<Utc>,
    pub last_seen_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    pub is_current: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RevokeSessionsResponse {
    pub revoked_count: i64,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TotpSetupRequest {
    pub current_password: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TotpSetupResponse {
    pub secret: String,
    pub otpauth_uri: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TotpConfirmRequest {
    pub code: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RecoveryCodesResponse {
    pub recovery_codes: Vec<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TotpDisableRequest {
    pub current_password: String,
    pub code: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct TotpRegenerateRequest {
    pub current_password: String,
    pub code: String,
}

#[derive(sqlx::FromRow)]
struct UserSecurityRow {
    email: String,
    password_hash: String,
    email_verified_at: Option<DateTime<Utc>>,
    totp_enabled: bool,
    totp_enabled_at: Option<DateTime<Utc>>,
    totp_secret_encrypted: Option<String>,
    totp_last_used_step: Option<i64>,
}

#[derive(sqlx::FromRow)]
struct SessionRow {
    id: Uuid,
    ip_address: Option<String>,
    user_agent: Option<String>,
    created_at: DateTime<Utc>,
    last_seen_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
}

async fn load_user_security(state: &AppState, user_id: Uuid) -> Result<UserSecurityRow, AppError> {
    sqlx::query_as::<_, UserSecurityRow>(
        r#"
        SELECT
            email,
            password_hash,
            email_verified_at,
            totp_enabled,
            totp_enabled_at,
            totp_secret_encrypted,
            totp_last_used_step
        FROM users
        WHERE id = $1
        "#,
    )
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::Unauthorized)
}

async fn verify_current_password(
    state: &AppState,
    user_id: Uuid,
    password: &str,
    hash: &str,
) -> Result<(), AppError> {
    state.auth_rate_limiter.check_reauth(&user_id.to_string())?;
    if password.len() > MAX_PASSWORD_LEN || !verify_password_async(password, hash).await? {
        return Err(AppError::BadRequest(
            "Current password is incorrect.".to_string(),
        ));
    }
    Ok(())
}

async fn insert_recovery_codes(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user_id: Uuid,
) -> Result<Vec<String>, AppError> {
    sqlx::query("DELETE FROM user_recovery_codes WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut **tx)
        .await?;

    let codes = totp::generate_recovery_codes(totp::RECOVERY_CODE_COUNT);
    for code in &codes {
        let code_hash = sha256_hex(&totp::normalize_recovery_code(code));
        sqlx::query(
            r#"
            INSERT INTO user_recovery_codes (user_id, code_hash)
            VALUES ($1, $2)
            "#,
        )
        .bind(user_id)
        .bind(&code_hash)
        .execute(&mut **tx)
        .await?;
    }

    Ok(codes)
}

#[utoipa::path(
    get,
    path = "/api/v1/security/status",
    tag = "Security",
    security(("cookie_auth" = [])),
    responses(
        (status = 200, description = "Account security status", body = SecurityStatusResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Requires interactive session", body = crate::error::ProblemDetails)
    )
)]
pub async fn get_security_status(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<SecurityStatusResponse>, AppError> {
    auth.require_owner_session()?;
    let user = load_user_security(&state, auth.user_id).await?;

    let recovery_codes_remaining: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM user_recovery_codes WHERE user_id = $1 AND used_at IS NULL",
    )
    .bind(auth.user_id)
    .fetch_one(&state.db)
    .await?;

    let active_sessions_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sessions WHERE user_id = $1 AND expires_at > now()",
    )
    .bind(auth.user_id)
    .fetch_one(&state.db)
    .await?;

    Ok(Json(SecurityStatusResponse {
        email_verified: user.email_verified_at.is_some(),
        email_verified_at: user.email_verified_at,
        email_enabled: state.mailer.is_some(),
        totp_enabled: user.totp_enabled,
        totp_enabled_at: user.totp_enabled_at,
        recovery_codes_remaining,
        active_sessions_count,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/security/password",
    tag = "Security",
    security(("cookie_auth" = [])),
    request_body = ChangePasswordRequest,
    responses(
        (status = 204, description = "Password changed"),
        (status = 400, description = "Invalid password", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails)
    )
)]
pub async fn change_password(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<ChangePasswordRequest>,
) -> Result<StatusCode, AppError> {
    auth.require_owner_session()?;
    let user = load_user_security(&state, auth.user_id).await?;
    verify_current_password(&state, auth.user_id, &req.current_password, &user.password_hash).await?;

    let policy = load_password_policy(&state.db).await;
    policy.validate(&req.new_password)?;

    let new_hash = hash_password_async(&req.new_password).await?;
    let mut tx = state.db.begin().await?;

    sqlx::query("UPDATE users SET password_hash = $2 WHERE id = $1")
        .bind(auth.user_id)
        .bind(&new_hash)
        .execute(&mut *tx)
        .await?;

    let revoked_others = if req.revoke_other_sessions {
        if let Some(current_sid) = auth.session_id {
            sqlx::query("DELETE FROM sessions WHERE user_id = $1 AND id <> $2")
                .bind(auth.user_id)
                .bind(current_sid)
                .execute(&mut *tx)
                .await?
                .rows_affected()
        } else {
            0
        }
    } else {
        0
    };

    // API tokens may have been created by whoever knew the old password
    let revoked_tokens = sqlx::query(
        "UPDATE api_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
    )
    .bind(auth.user_id)
    .execute(&mut *tx)
    .await?
    .rows_affected();

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'security.password_changed', 'user', $1, $2)
        "#,
    )
    .bind(auth.user_id)
    .bind(serde_json::json!({
        "revoked_other_sessions": revoked_others,
        "revoked_api_tokens": revoked_tokens,
    }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    get,
    path = "/api/v1/security/sessions",
    tag = "Security",
    security(("cookie_auth" = [])),
    responses(
        (status = 200, description = "Active sessions", body = Vec<SessionSummary>),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_sessions(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<Vec<SessionSummary>>, AppError> {
    auth.require_owner_session()?;

    let rows = sqlx::query_as::<_, SessionRow>(
        r#"
        SELECT id, ip_address, user_agent, created_at, last_seen_at, expires_at
        FROM sessions
        WHERE user_id = $1 AND expires_at > now()
        ORDER BY last_seen_at DESC
        "#,
    )
    .bind(auth.user_id)
    .fetch_all(&state.db)
    .await?;

    let items = rows
        .into_iter()
        .map(|row| SessionSummary {
            is_current: auth.session_id == Some(row.id),
            id: row.id,
            ip_address: row.ip_address,
            user_agent: row.user_agent,
            created_at: row.created_at,
            last_seen_at: row.last_seen_at,
            expires_at: row.expires_at,
        })
        .collect();

    Ok(Json(items))
}

#[utoipa::path(
    delete,
    path = "/api/v1/security/sessions/{id}",
    tag = "Security",
    security(("cookie_auth" = [])),
    params(
        ("id" = Uuid, Path, description = "Session ID")
    ),
    responses(
        (status = 204, description = "Session revoked"),
        (status = 404, description = "Session not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn revoke_session(
    State(state): State<AppState>,
    auth: AuthContext,
    jar: CookieJar,
    Path(id): Path<Uuid>,
) -> Result<(StatusCode, CookieJar), AppError> {
    auth.require_owner_session()?;

    let mut tx = state.db.begin().await?;
    let res = sqlx::query("DELETE FROM sessions WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;

    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("Session not found.".to_string()));
    }

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'security.session_revoked', 'session', $2, '{}'::jsonb)
        "#,
    )
    .bind(auth.user_id)
    .bind(id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let jar = if auth.session_id == Some(id) {
        jar.add(build_clear_cookie(state.config.cookie_secure))
    } else {
        jar
    };

    Ok((StatusCode::NO_CONTENT, jar))
}

#[utoipa::path(
    post,
    path = "/api/v1/security/sessions/revoke-others",
    tag = "Security",
    security(("cookie_auth" = [])),
    responses(
        (status = 200, description = "Other sessions revoked", body = RevokeSessionsResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails)
    )
)]
pub async fn revoke_other_sessions(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<RevokeSessionsResponse>, AppError> {
    auth.require_owner_session()?;
    let current_sid = auth.session_id.ok_or(AppError::Unauthorized)?;

    let mut tx = state.db.begin().await?;
    let res = sqlx::query("DELETE FROM sessions WHERE user_id = $1 AND id <> $2")
        .bind(auth.user_id)
        .bind(current_sid)
        .execute(&mut *tx)
        .await?;

    let revoked_count = res.rows_affected() as i64;

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'security.other_sessions_revoked', 'user', $1, $2)
        "#,
    )
    .bind(auth.user_id)
    .bind(serde_json::json!({ "revoked_count": revoked_count }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(Json(RevokeSessionsResponse { revoked_count }))
}

#[utoipa::path(
    post,
    path = "/api/v1/security/sessions/revoke-all",
    tag = "Security",
    security(("cookie_auth" = [])),
    responses(
        (status = 204, description = "All sessions revoked")
    )
)]
pub async fn revoke_all_sessions(
    State(state): State<AppState>,
    auth: AuthContext,
    jar: CookieJar,
) -> Result<(StatusCode, CookieJar), AppError> {
    auth.require_owner_session()?;

    let mut tx = state.db.begin().await?;
    let res = sqlx::query("DELETE FROM sessions WHERE user_id = $1")
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'security.all_sessions_revoked', 'user', $1, $2)
        "#,
    )
    .bind(auth.user_id)
    .bind(serde_json::json!({ "revoked_count": res.rows_affected() }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let jar = jar.add(build_clear_cookie(state.config.cookie_secure));
    Ok((StatusCode::NO_CONTENT, jar))
}

#[utoipa::path(
    post,
    path = "/api/v1/security/totp/setup",
    tag = "Security",
    security(("cookie_auth" = [])),
    request_body = TotpSetupRequest,
    responses(
        (status = 200, description = "Generated TOTP secret and otpauth URI", body = TotpSetupResponse),
        (status = 400, description = "Incorrect password", body = crate::error::ProblemDetails),
        (status = 409, description = "TOTP already enabled", body = crate::error::ProblemDetails)
    )
)]
pub async fn setup_totp(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<TotpSetupRequest>,
) -> Result<Json<TotpSetupResponse>, AppError> {
    auth.require_owner_session()?;
    let user = load_user_security(&state, auth.user_id).await?;
    verify_current_password(&state, auth.user_id, &req.current_password, &user.password_hash).await?;

    if user.totp_enabled {
        return Err(AppError::Conflict(
            "Two-factor authentication is already enabled.".to_string(),
        ));
    }

    let secret = totp::generate_totp_secret();
    let encrypted = encrypt_secret(&state.config.encryption_key, SecretPurpose::TotpSecret, auth.user_id, &secret)?;

    sqlx::query(
        r#"
        UPDATE users
        SET totp_secret_encrypted = $2,
            totp_enabled = false,
            totp_enabled_at = NULL,
            totp_last_used_step = NULL
        WHERE id = $1
        "#,
    )
    .bind(auth.user_id)
    .bind(&encrypted)
    .execute(&state.db)
    .await?;

    let otpauth_uri = totp::build_otpauth_uri("OpenFlow", &user.email, &secret);
    Ok(Json(TotpSetupResponse {
        secret,
        otpauth_uri,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/security/totp/confirm",
    tag = "Security",
    security(("cookie_auth" = [])),
    request_body = TotpConfirmRequest,
    responses(
        (status = 200, description = "TOTP enabled and recovery codes generated", body = RecoveryCodesResponse),
        (status = 400, description = "Invalid TOTP code or no pending setup", body = crate::error::ProblemDetails),
        (status = 409, description = "TOTP already enabled", body = crate::error::ProblemDetails)
    )
)]
pub async fn confirm_totp(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<TotpConfirmRequest>,
) -> Result<Json<RecoveryCodesResponse>, AppError> {
    auth.require_owner_session()?;
    let user = load_user_security(&state, auth.user_id).await?;

    if user.totp_enabled {
        return Err(AppError::Conflict(
            "Two-factor authentication is already enabled.".to_string(),
        ));
    }

    let encrypted = user.totp_secret_encrypted.as_deref().ok_or_else(|| {
        AppError::BadRequest("Start TOTP setup before confirming a code.".to_string())
    })?;
    let secret = decrypt_secret(&state.config.encryption_key, SecretPurpose::TotpSecret, auth.user_id, encrypted)?;

    let Some(matched_step) =
        totp::verify_totp_code(&secret, &req.code, Utc::now().timestamp(), None)
    else {
        return Err(AppError::BadRequest(
            "Invalid 6-digit authenticator code.".to_string(),
        ));
    };

    let mut tx = state.db.begin().await?;
    let updated = sqlx::query(
        r#"
        UPDATE users
        SET totp_enabled = true,
            totp_enabled_at = now(),
            totp_last_used_step = $2
        WHERE id = $1 AND totp_enabled = false
        "#,
    )
    .bind(auth.user_id)
    .bind(matched_step)
    .execute(&mut *tx)
    .await?;

    if updated.rows_affected() != 1 {
        return Err(AppError::Conflict(
            "Two-factor authentication is already enabled.".to_string(),
        ));
    }

    let recovery_codes = insert_recovery_codes(&mut tx, auth.user_id).await?;

    // Sessions created before 2FA was enabled never passed a second factor.
    let revoked_others = match auth.session_id {
        Some(current_sid) => sqlx::query("DELETE FROM sessions WHERE user_id = $1 AND id <> $2")
            .bind(auth.user_id)
            .bind(current_sid)
            .execute(&mut *tx)
            .await?
            .rows_affected(),
        None => 0,
    };

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'security.totp_enabled', 'user', $1, $2)
        "#,
    )
    .bind(auth.user_id)
    .bind(serde_json::json!({ "revoked_other_sessions": revoked_others }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(Json(RecoveryCodesResponse { recovery_codes }))
}

#[utoipa::path(
    post,
    path = "/api/v1/security/totp/disable",
    tag = "Security",
    security(("cookie_auth" = [])),
    request_body = TotpDisableRequest,
    responses(
        (status = 204, description = "TOTP disabled"),
        (status = 400, description = "Invalid password, code, or TOTP not enabled", body = crate::error::ProblemDetails)
    )
)]
pub async fn disable_totp(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<TotpDisableRequest>,
) -> Result<StatusCode, AppError> {
    auth.require_owner_session()?;
    let user = load_user_security(&state, auth.user_id).await?;
    verify_current_password(&state, auth.user_id, &req.current_password, &user.password_hash).await?;

    if !user.totp_enabled {
        return Err(AppError::BadRequest(
            "Two-factor authentication is not enabled.".to_string(),
        ));
    }

    let encrypted = user.totp_secret_encrypted.as_deref().ok_or_else(|| {
        AppError::Internal("TOTP is enabled but secret is missing.".to_string())
    })?;
    let secret = decrypt_secret(&state.config.encryption_key, SecretPurpose::TotpSecret, auth.user_id, encrypted)?;

    let mut tx = state.db.begin().await?;
    let totp_ok = totp::verify_totp_code(
        &secret,
        &req.code,
        Utc::now().timestamp(),
        user.totp_last_used_step,
    )
    .is_some();

    if !totp_ok {
        let normalized_rc = totp::normalize_recovery_code(&req.code);
        let rc_hash = sha256_hex(&normalized_rc);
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
        .bind(auth.user_id)
        .bind(&rc_hash)
        .fetch_optional(&mut *tx)
        .await?;

        if consumed.is_none() {
            return Err(AppError::BadRequest(
                "Invalid authenticator or recovery code.".to_string(),
            ));
        }
    }

    let updated = sqlx::query(
        r#"
        UPDATE users
        SET totp_secret_encrypted = NULL,
            totp_enabled = false,
            totp_enabled_at = NULL,
            totp_last_used_step = NULL
        WHERE id = $1 AND totp_enabled = true
        "#,
    )
    .bind(auth.user_id)
    .execute(&mut *tx)
    .await?;

    if updated.rows_affected() != 1 {
        return Err(AppError::BadRequest(
            "Two-factor authentication is not enabled.".to_string(),
        ));
    }

    sqlx::query("DELETE FROM user_recovery_codes WHERE user_id = $1")
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'security.totp_disabled', 'user', $1, '{}'::jsonb)
        "#,
    )
    .bind(auth.user_id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/api/v1/security/totp/recovery-codes/regenerate",
    tag = "Security",
    security(("cookie_auth" = [])),
    request_body = TotpRegenerateRequest,
    responses(
        (status = 200, description = "Regenerated recovery codes", body = RecoveryCodesResponse),
        (status = 400, description = "Invalid password, code, or TOTP not enabled", body = crate::error::ProblemDetails)
    )
)]
pub async fn regenerate_recovery_codes(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<TotpRegenerateRequest>,
) -> Result<Json<RecoveryCodesResponse>, AppError> {
    auth.require_owner_session()?;
    let user = load_user_security(&state, auth.user_id).await?;
    verify_current_password(&state, auth.user_id, &req.current_password, &user.password_hash).await?;

    if !user.totp_enabled {
        return Err(AppError::BadRequest(
            "Two-factor authentication must be enabled first.".to_string(),
        ));
    }

    let encrypted = user.totp_secret_encrypted.as_deref().ok_or_else(|| {
        AppError::Internal("TOTP is enabled but secret is missing.".to_string())
    })?;
    let secret = decrypt_secret(&state.config.encryption_key, SecretPurpose::TotpSecret, auth.user_id, encrypted)?;
    let Some(matched_step) = totp::verify_totp_code(
        &secret,
        &req.code,
        Utc::now().timestamp(),
        user.totp_last_used_step,
    ) else {
        return Err(AppError::BadRequest(
            "Invalid 6-digit authenticator code.".to_string(),
        ));
    };

    let mut tx = state.db.begin().await?;
    let updated = sqlx::query(
        r#"
        UPDATE users
        SET totp_last_used_step = $2
        WHERE id = $1
          AND (totp_last_used_step IS NULL OR totp_last_used_step < $2)
        "#,
    )
    .bind(auth.user_id)
    .bind(matched_step)
    .execute(&mut *tx)
    .await?;

    if updated.rows_affected() != 1 {
        return Err(AppError::BadRequest(
            "Authenticator code has already been used. Wait for the next code.".to_string(),
        ));
    }

    let recovery_codes = insert_recovery_codes(&mut tx, auth.user_id).await?;

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'security.recovery_codes_regenerated', 'user', $1, '{}'::jsonb)
        "#,
    )
    .bind(auth.user_id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(RecoveryCodesResponse { recovery_codes }))
}
