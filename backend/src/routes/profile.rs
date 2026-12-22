use axum::{
    Json,
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use axum_extra::extract::cookie::CookieJar;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::{ActorType, AppState, AuthContext, VALID_SCOPES, format_avatar_url},
    crypto::{
        SecretPurpose, decrypt_secret, generate_numeric_code_6, generate_random_token, sha256_hex,
        verify_password_async,
    },
    error::AppError,
    routes::auth::{
        AuthUserResponse, CurrencyMigrationSummary, build_clear_cookie, fetch_pending_email,
        validate_currency,
    },
    security::ClientIp,
    services::fx::{
        convert_minor_amount, get_fx_rate, refresh_fx_rates,
        revalue_all_user_transactions_for_base_currency,
    },
    totp::{normalize_recovery_code, verify_totp_code},
};

pub const MAX_AVATAR_BYTES: usize = 1_048_576; // 1 MiB

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateProfileRequest {
    pub display_name: Option<String>,
    pub base_currency: Option<String>,
    #[serde(default = "default_true")]
    pub convert_budget_income: bool,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct DeleteAccountRequest {
    pub password: String,
    pub totp_code: Option<String>,
    pub recovery_code: Option<String>,
    pub email_code: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct DeleteCodeResponse {
    pub message: String,
    pub expires_in_minutes: i64,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ChangeEmailRequest {
    pub new_email: String,
    pub current_password: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ChangeEmailResponse {
    pub status: String,
    pub email: String,
    pub pending_email: Option<String>,
    pub message: String,
}

#[derive(sqlx::FromRow)]
struct ProfileUserRow {
    id: Uuid,
    email: String,
    display_name: String,
    base_currency: String,
    totp_enabled: bool,
    email_verified_at: Option<DateTime<Utc>>,
    is_admin: bool,
    avatar_updated_at: Option<DateTime<Utc>>,
}

#[derive(sqlx::FromRow)]
struct AvatarRow {
    avatar_bytes: Option<Vec<u8>>,
    avatar_content_type: Option<String>,
    avatar_updated_at: Option<DateTime<Utc>>,
}

pub fn detect_avatar_mime(bytes: &[u8]) -> Result<&'static str, AppError> {
    if bytes.is_empty() {
        return Err(AppError::BadRequest(
            "Avatar image payload cannot be empty.".to_string(),
        ));
    }
    if bytes.len() > MAX_AVATAR_BYTES {
        return Err(AppError::BadRequest(format!(
            "Avatar image exceeds maximum size of {} bytes.",
            MAX_AVATAR_BYTES
        )));
    }
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Ok("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Ok("image/jpeg");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Ok("image/webp");
    }
    Err(AppError::BadRequest(
        "Unsupported avatar format. Please upload a PNG, JPEG, or WebP image.".to_string(),
    ))
}

fn build_auth_user_response(
    row: ProfileUserRow,
    auth_method: &str,
    currency_migration: Option<CurrencyMigrationSummary>,
    pending_email: Option<String>,
) -> AuthUserResponse {
    AuthUserResponse {
        id: row.id,
        email: row.email,
        display_name: row.display_name,
        base_currency: row.base_currency,
        auth_method: auth_method.to_string(),
        totp_enabled: row.totp_enabled,
        email_verified: row.email_verified_at.is_some(),
        is_admin: row.is_admin,
        avatar_url: format_avatar_url(row.id, row.avatar_updated_at),
        verification_required: false,
        scopes: VALID_SCOPES.iter().map(|s| (*s).to_string()).collect(),
        currency_migration,
        pending_email,
    }
}

async fn fetch_profile_user(db: &sqlx::PgPool, user_id: Uuid) -> Result<ProfileUserRow, AppError> {
    sqlx::query_as::<_, ProfileUserRow>(
        r#"
        SELECT
            id,
            email,
            display_name,
            TRIM(base_currency) AS base_currency,
            totp_enabled,
            email_verified_at,
            is_admin,
            avatar_updated_at
        FROM users
        WHERE id = $1
        "#,
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?
    .ok_or(AppError::Unauthorized)
}

#[utoipa::path(
    patch,
    path = "/api/v1/profile",
    tag = "Profile",
    security(("cookie_auth" = [])),
    request_body = UpdateProfileRequest,
    responses(
        (status = 200, description = "Profile updated", body = AuthUserResponse),
        (status = 400, description = "Invalid profile input", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Forbidden", body = crate::error::ProblemDetails)
    )
)]
pub async fn update_profile(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<UpdateProfileRequest>,
) -> Result<Json<AuthUserResponse>, AppError> {
    auth.require_owner_session()?;

    let existing = fetch_profile_user(&state.db, auth.user_id).await?;

    let next_display_name = match req.display_name {
        Some(raw) => {
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() || trimmed.chars().count() > 100 {
                return Err(AppError::BadRequest(
                    "display_name must be between 1 and 100 characters.".to_string(),
                ));
            }
            trimmed
        }
        None => existing.display_name.clone(),
    };

    let next_base_currency = match req.base_currency {
        Some(ref code) => validate_currency(code)?,
        None => existing.base_currency.clone(),
    };

    let currency_changed = next_base_currency != existing.base_currency;

    // Rates are fetched before anything changes, so amounts never end up in mixed currencies
    let fx = if currency_changed {
        let today = Utc::now().date_naive();
        let mut fx =
            get_fx_rate(&state.db, today, &existing.base_currency, &next_base_currency).await?;
        if fx.is_fallback {
            if let Err(err) = refresh_fx_rates(&state.db).await {
                tracing::warn!(
                    user_id = %auth.user_id,
                    from = %existing.base_currency,
                    to = %next_base_currency,
                    error = %err,
                    "Failed to refresh FX rates during base currency change"
                );
            } else {
                fx = get_fx_rate(&state.db, today, &existing.base_currency, &next_base_currency)
                    .await?;
            }
        }
        if fx.is_fallback {
            let has_transactions: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM transactions WHERE user_id = $1)",
            )
            .bind(auth.user_id)
            .fetch_one(&state.db)
            .await?;
            if has_transactions {
                return Err(AppError::ServiceUnavailable(
                    "No exchange rate is available for this currency right now. Your base currency was not changed."
                        .to_string(),
                ));
            }
        }
        Some(fx)
    } else {
        None
    };

    let mut tx = state.db.begin().await?;
    sqlx::query(
        r#"
        UPDATE users
        SET display_name = $1,
            base_currency = $2
        WHERE id = $3
        "#,
    )
    .bind(&next_display_name)
    .bind(&next_base_currency)
    .bind(auth.user_id)
    .execute(&mut *tx)
    .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'profile.updated', 'user', $1, $4)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(serde_json::json!({
        "display_name": next_display_name,
        "base_currency": next_base_currency,
        "currency_changed": currency_changed,
    }))
    .execute(&mut *tx)
    .await?;

    let currency_migration = if let Some(fx) = fx {
        let transactions_revalued = revalue_all_user_transactions_for_base_currency(
            &state.db,
            &mut tx,
            auth.user_id,
            &next_base_currency,
        )
        .await?;

        let mut budget_income_converted = false;
        let mut previous_expected_income_minor: Option<i64> = None;
        let mut new_expected_income_minor: Option<i64> = None;

        if req.convert_budget_income && !fx.is_fallback {
            let current_expected: Option<i64> = sqlx::query_scalar(
                r#"
                SELECT expected_monthly_income_minor
                FROM budget_plans
                WHERE user_id = $1 AND is_active = true
                ORDER BY created_at DESC
                LIMIT 1
                "#,
            )
            .bind(auth.user_id)
            .fetch_optional(&mut *tx)
            .await?;

            if let Some(prev_income) = current_expected {
                let converted_income = convert_minor_amount(
                    prev_income,
                    &existing.base_currency,
                    &next_base_currency,
                    fx.rate,
                );
                sqlx::query(
                    r#"
                    UPDATE budget_plans
                    SET expected_monthly_income_minor = $1
                    WHERE user_id = $2 AND is_active = true
                    "#,
                )
                .bind(converted_income)
                .bind(auth.user_id)
                .execute(&mut *tx)
                .await?;

                let override_rows: Vec<(Uuid, i64)> = sqlx::query_as(
                    r#"
                    SELECT id, income_override_minor
                    FROM budget_periods
                    WHERE user_id = $1 AND income_override_minor IS NOT NULL
                    "#,
                )
                .bind(auth.user_id)
                .fetch_all(&mut *tx)
                .await?;

                for (period_id, override_minor) in override_rows {
                    let converted_override = convert_minor_amount(
                        override_minor,
                        &existing.base_currency,
                        &next_base_currency,
                        fx.rate,
                    );
                    sqlx::query(
                        "UPDATE budget_periods SET income_override_minor = $1 WHERE id = $2 AND user_id = $3",
                    )
                    .bind(converted_override)
                    .bind(period_id)
                    .bind(auth.user_id)
                    .execute(&mut *tx)
                    .await?;
                }

                budget_income_converted = true;
                previous_expected_income_minor = Some(prev_income);
                new_expected_income_minor = Some(converted_income);
            }
        }

        Some(CurrencyMigrationSummary {
            from_currency: existing.base_currency.clone(),
            to_currency: next_base_currency.clone(),
            fx_rate_used: if fx.is_fallback { None } else { Some(fx.rate) },
            fx_fallback: fx.is_fallback,
            transactions_revalued,
            budget_income_converted,
            previous_expected_income_minor,
            new_expected_income_minor,
        })
    } else {
        None
    };

    tx.commit().await?;

    let updated = fetch_profile_user(&state.db, auth.user_id).await?;
    let pending_email = fetch_pending_email(&state.db, auth.user_id).await;
    let auth_method = match auth.actor_type {
        ActorType::User => "session",
        ActorType::ApiToken => "api_token",
        ActorType::Mcp => "mcp",
    };
    Ok(Json(build_auth_user_response(
        updated,
        auth_method,
        currency_migration,
        pending_email,
    )))
}

pub async fn upload_avatar(
    State(state): State<AppState>,
    auth: AuthContext,
    body: Bytes,
) -> Result<Json<AuthUserResponse>, AppError> {
    auth.require_owner_session()?;

    let content_type = detect_avatar_mime(&body)?;

    let mut tx = state.db.begin().await?;
    sqlx::query(
        r#"
        UPDATE users
        SET avatar_bytes = $1,
            avatar_content_type = $2,
            avatar_updated_at = now()
        WHERE id = $3
        "#,
    )
    .bind(body.as_ref())
    .bind(content_type)
    .bind(auth.user_id)
    .execute(&mut *tx)
    .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'profile.avatar_updated', 'user', $1, $4)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(serde_json::json!({ "content_type": content_type, "bytes": body.len() }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let updated = fetch_profile_user(&state.db, auth.user_id).await?;
    let pending_email = fetch_pending_email(&state.db, auth.user_id).await;
    Ok(Json(build_auth_user_response(
        updated,
        "session",
        None,
        pending_email,
    )))
}

#[utoipa::path(
    delete,
    path = "/api/v1/profile/avatar",
    tag = "Profile",
    security(("cookie_auth" = [])),
    responses(
        (status = 200, description = "Avatar removed", body = AuthUserResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Forbidden", body = crate::error::ProblemDetails)
    )
)]
pub async fn delete_avatar(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<AuthUserResponse>, AppError> {
    auth.require_owner_session()?;

    let mut tx = state.db.begin().await?;
    sqlx::query(
        r#"
        UPDATE users
        SET avatar_bytes = NULL,
            avatar_content_type = NULL,
            avatar_updated_at = NULL
        WHERE id = $1
        "#,
    )
    .bind(auth.user_id)
    .execute(&mut *tx)
    .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'profile.avatar_deleted', 'user', $1, '{}'::jsonb)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let updated = fetch_profile_user(&state.db, auth.user_id).await?;
    let pending_email = fetch_pending_email(&state.db, auth.user_id).await;
    Ok(Json(build_auth_user_response(
        updated,
        "session",
        None,
        pending_email,
    )))
}

#[derive(sqlx::FromRow)]
struct EmailChangeUserRow {
    email: String,
    display_name: String,
    password_hash: String,
}

#[utoipa::path(
    post,
    path = "/api/v1/profile/email",
    tag = "Profile",
    security(("cookie_auth" = [])),
    request_body = ChangeEmailRequest,
    responses(
        (status = 200, description = "Email updated or confirmation sent", body = ChangeEmailResponse),
        (status = 400, description = "Invalid email address", body = crate::error::ProblemDetails),
        (status = 401, description = "Invalid current password", body = crate::error::ProblemDetails),
        (status = 409, description = "Email already in use", body = crate::error::ProblemDetails),
        (status = 429, description = "Too many requests", body = crate::error::ProblemDetails)
    )
)]
pub async fn request_email_change(
    State(state): State<AppState>,
    auth: AuthContext,
    client_ip: ClientIp,
    Json(req): Json<ChangeEmailRequest>,
) -> Result<Json<ChangeEmailResponse>, AppError> {
    auth.require_owner_session()?;

    let new_email = req.new_email.trim().to_lowercase();
    if !new_email.contains('@') || new_email.len() < 5 {
        return Err(AppError::BadRequest(
            "Please provide a valid email address.".to_string(),
        ));
    }
    if req.current_password.is_empty() {
        return Err(AppError::BadRequest(
            "Current password is required to change your email address.".to_string(),
        ));
    }

    let user = sqlx::query_as::<_, EmailChangeUserRow>(
        "SELECT email, display_name, password_hash FROM users WHERE id = $1",
    )
    .bind(auth.user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::Unauthorized)?;

    state.auth_rate_limiter.check_reauth(&auth.user_id.to_string())?;
    if !verify_password_async(&req.current_password, &user.password_hash).await? {
        return Err(AppError::Unauthorized);
    }
    if new_email == user.email.trim().to_lowercase() {
        return Err(AppError::BadRequest(
            "New email address must be different from your current email address.".to_string(),
        ));
    }

    let conflict: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM users WHERE lower(email) = lower($1) AND id <> $2",
    )
    .bind(&new_email)
    .bind(auth.user_id)
    .fetch_optional(&state.db)
    .await?;
    if conflict.is_some() {
        return Err(AppError::Conflict(
            "An account with this email already exists.".to_string(),
        ));
    }

    if let Some(mailer) = state.mailer.as_ref() {
        state.auth_rate_limiter.check_email_action(&client_ip.0, &new_email)?;

        let (raw_token, _, token_hash) = generate_random_token("of_ec_");
        let expires_at = Utc::now() + Duration::hours(24);
        let mut tx = state.db.begin().await?;

        sqlx::query(
            "DELETE FROM email_action_tokens WHERE user_id = $1 AND purpose = 'change_email' AND used_at IS NULL",
        )
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            r#"
            INSERT INTO email_action_tokens (user_id, purpose, token_hash, expires_at, payload)
            VALUES ($1, 'change_email', $2, $3, $4)
            "#,
        )
        .bind(auth.user_id)
        .bind(&token_hash)
        .bind(expires_at)
        .bind(&new_email)
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            r#"
            INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
            VALUES ($1, 'user', $1, 'profile.email_change_requested', 'user', $1, $2)
            "#,
        )
        .bind(auth.user_id)
        .bind(serde_json::json!({
            "previous_email": user.email,
            "requested_email": new_email,
        }))
        .execute(&mut *tx)
        .await?;

        tx.commit().await?;

        mailer
            .send_email_change_confirmation(&new_email, &user.display_name, &raw_token)
            .await?;

        if let Err(err) = mailer
            .send_email_change_notice(&user.email, &user.display_name, &new_email)
            .await
        {
            tracing::warn!(error = %err, "Failed to send email change security notice to previous email");
        }

        Ok(Json(ChangeEmailResponse {
            status: "verification_sent".to_string(),
            email: user.email,
            pending_email: Some(new_email.clone()),
            message: format!(
                "Confirmation link sent to {new_email}. Click it within 24 hours to complete the change."
            ),
        }))
    } else {
        let mut tx = state.db.begin().await?;

        sqlx::query("UPDATE users SET email = $2 WHERE id = $1")
            .bind(auth.user_id)
            .bind(&new_email)
            .execute(&mut *tx)
            .await?;

        sqlx::query(
            "DELETE FROM email_action_tokens WHERE user_id = $1 AND purpose = 'change_email'",
        )
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            r#"
            INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
            VALUES ($1, 'user', $1, 'profile.email_changed', 'user', $1, $2)
            "#,
        )
        .bind(auth.user_id)
        .bind(serde_json::json!({
            "previous_email": user.email,
            "new_email": new_email,
        }))
        .execute(&mut *tx)
        .await?;

        tx.commit().await?;

        Ok(Json(ChangeEmailResponse {
            status: "updated".to_string(),
            email: new_email,
            pending_email: None,
            message: "Email address updated.".to_string(),
        }))
    }
}

#[utoipa::path(
    delete,
    path = "/api/v1/profile/email/pending",
    tag = "Profile",
    security(("cookie_auth" = [])),
    responses(
        (status = 204, description = "Pending email change cancelled"),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails)
    )
)]
pub async fn cancel_email_change(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<StatusCode, AppError> {
    auth.require_owner_session()?;

    let mut tx = state.db.begin().await?;
    let res = sqlx::query(
        "DELETE FROM email_action_tokens WHERE user_id = $1 AND purpose = 'change_email' AND used_at IS NULL",
    )
    .bind(auth.user_id)
    .execute(&mut *tx)
    .await?;

    if res.rows_affected() > 0 {
        sqlx::query(
            r#"
            INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
            VALUES ($1, 'user', $1, 'profile.email_change_cancelled', 'user', $1, '{}'::jsonb)
            "#,
        )
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(sqlx::FromRow)]
struct DeleteAccountAuthRow {
    email: String,
    display_name: String,
    password_hash: String,
    is_admin: bool,
    totp_enabled: bool,
    totp_secret_encrypted: Option<String>,
    totp_last_used_step: Option<i64>,
}

#[utoipa::path(
    post,
    path = "/api/v1/profile/delete-code",
    tag = "Profile",
    security(("cookie_auth" = [])),
    responses(
        (status = 200, description = "6-digit confirmation code sent", body = DeleteCodeResponse),
        (status = 400, description = "Email delivery not configured", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 409, description = "Cannot delete the last administrator", body = crate::error::ProblemDetails),
        (status = 429, description = "Too many requests", body = crate::error::ProblemDetails)
    )
)]
pub async fn request_delete_account_code(
    State(state): State<AppState>,
    auth: AuthContext,
    client_ip: ClientIp,
) -> Result<Json<DeleteCodeResponse>, AppError> {
    auth.require_owner_session()?;

    let Some(mailer) = state.mailer.as_ref() else {
        return Err(AppError::BadRequest(
            "Email delivery is not configured on this server.".to_string(),
        ));
    };

    let user: Option<(String, String, bool)> =
        sqlx::query_as("SELECT email, display_name, is_admin FROM users WHERE id = $1")
            .bind(auth.user_id)
            .fetch_optional(&state.db)
            .await?;
    let Some((email, display_name, is_admin)) = user else {
        return Err(AppError::Unauthorized);
    };

    if is_admin {
        let (other_users, other_admins): (i64, i64) = sqlx::query_as(
            "SELECT COUNT(*), COUNT(*) FILTER (WHERE is_admin) FROM users WHERE id <> $1",
        )
        .bind(auth.user_id)
        .fetch_one(&state.db)
        .await?;
        if other_users > 0 && other_admins == 0 {
            return Err(AppError::Conflict(
                "You are the only administrator on this instance. Promote another user to admin before deleting your account."
                    .to_string(),
            ));
        }
    }

    state.auth_rate_limiter.check_email_action(&client_ip.0, &email)?;

    let code = generate_numeric_code_6();
    let token_hash = sha256_hex(&format!("of_del:{}:{}", auth.user_id, code));
    let expires_at = Utc::now() + Duration::minutes(15);

    let mut tx = state.db.begin().await?;
    sqlx::query(
        "DELETE FROM email_action_tokens WHERE user_id = $1 AND purpose = 'delete_account' AND used_at IS NULL",
    )
    .bind(auth.user_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO email_action_tokens (user_id, purpose, token_hash, expires_at)
        VALUES ($1, 'delete_account', $2, $3)
        "#,
    )
    .bind(auth.user_id)
    .bind(&token_hash)
    .bind(expires_at)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    mailer
        .send_account_deletion_code_email(&email, &display_name, &code)
        .await?;

    Ok(Json(DeleteCodeResponse {
        message: format!("A 6-digit confirmation code was sent to {email}."),
        expires_in_minutes: 15,
    }))
}

#[utoipa::path(
    delete,
    path = "/api/v1/profile",
    tag = "Profile",
    security(("cookie_auth" = [])),
    request_body = DeleteAccountRequest,
    responses(
        (status = 204, description = "User account and all associated data permanently deleted"),
        (status = 400, description = "Invalid input or missing 2FA code", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized or invalid credentials", body = crate::error::ProblemDetails),
        (status = 403, description = "Owner session required", body = crate::error::ProblemDetails),
        (status = 409, description = "Cannot delete the last administrator", body = crate::error::ProblemDetails)
    )
)]
pub async fn delete_account(
    State(state): State<AppState>,
    auth: AuthContext,
    jar: CookieJar,
    Json(req): Json<DeleteAccountRequest>,
) -> Result<(StatusCode, CookieJar), AppError> {
    auth.require_owner_session()?;

    if req.password.is_empty() {
        return Err(AppError::BadRequest(
            "Current password is required to delete your account.".to_string(),
        ));
    }

    let user_row = sqlx::query_as::<_, DeleteAccountAuthRow>(
        r#"
        SELECT email, display_name, password_hash, is_admin, totp_enabled, totp_secret_encrypted,
               totp_last_used_step
        FROM users
        WHERE id = $1
        "#,
    )
    .bind(auth.user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::Unauthorized)?;

    state.auth_rate_limiter.check_reauth(&auth.user_id.to_string())?;
    if !verify_password_async(&req.password, &user_row.password_hash).await? {
        return Err(AppError::Unauthorized);
    }

    let mut tx = state.db.begin().await?;

    if user_row.totp_enabled {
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
            let encrypted_secret = user_row.totp_secret_encrypted.as_deref().ok_or_else(|| {
                AppError::Internal("2FA is enabled but secret is missing.".to_string())
            })?;
            let secret = decrypt_secret(&state.config.encryption_key, SecretPurpose::TotpSecret, auth.user_id, encrypted_secret)?;
            let Some(matched_step) = verify_totp_code(
                &secret,
                code,
                Utc::now().timestamp(),
                user_row.totp_last_used_step,
            ) else {
                return Err(AppError::Unauthorized);
            };
            // Same replay protection as sign-in: each 30-second code is accepted only once.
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
            .execute(&state.db)
            .await?;
            if updated.rows_affected() != 1 {
                return Err(AppError::Unauthorized);
            }
        } else if let Some(rc) = recovery_code {
            let normalized = normalize_recovery_code(rc);
            if normalized.is_empty() {
                return Err(AppError::Unauthorized);
            }
            let code_hash = sha256_hex(&normalized);
            let matched: Option<(Uuid,)> = sqlx::query_as(
                r#"
                UPDATE user_recovery_codes
                SET used_at = now()
                WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
                RETURNING id
                "#,
            )
            .bind(auth.user_id)
            .bind(code_hash)
            .fetch_optional(&mut *tx)
            .await?;

            if matched.is_none() {
                return Err(AppError::Unauthorized);
            }
        } else {
            return Err(AppError::BadRequest(
                "Two-factor authentication code or recovery code is required.".to_string(),
            ));
        }
    }

    if user_row.is_admin {
        let (other_users, other_admins): (i64, i64) = sqlx::query_as(
            "SELECT COUNT(*), COUNT(*) FILTER (WHERE is_admin) FROM users WHERE id <> $1",
        )
        .bind(auth.user_id)
        .fetch_one(&mut *tx)
        .await?;
        if other_users > 0 && other_admins == 0 {
            return Err(AppError::Conflict(
                "You are the only administrator on this instance. Promote another user to admin before deleting your account."
                    .to_string(),
            ));
        }
    }

    if state.mailer.is_some() {
        let email_code = req
            .email_code
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::BadRequest(
                    "A 6-digit email confirmation code is required to delete your account."
                        .to_string(),
                )
            })?;
        let token_hash = sha256_hex(&format!("of_del:{}:{}", auth.user_id, email_code));
        let consumed: Option<(Uuid,)> = sqlx::query_as(
            r#"
            UPDATE email_action_tokens
            SET used_at = now()
            WHERE user_id = $1
              AND purpose = 'delete_account'
              AND token_hash = $2
              AND used_at IS NULL
              AND expires_at > now()
            RETURNING id
            "#,
        )
        .bind(auth.user_id)
        .bind(&token_hash)
        .fetch_optional(&mut *tx)
        .await?;
        if consumed.is_none() {
            return Err(AppError::BadRequest(
                "Invalid or expired email confirmation code.".to_string(),
            ));
        }
    }

    sqlx::query("DELETE FROM user_invitations WHERE lower(email) = lower($1)")
        .bind(&user_row.email)
        .execute(&mut *tx)
        .await?;

    let bank_sessions: Vec<crate::services::sync::StoredBankSession> = sqlx::query_as(
        "SELECT provider, session_id_encrypted FROM bank_connections WHERE user_id = $1 AND session_id_encrypted IS NOT NULL",
    )
    .bind(auth.user_id)
    .fetch_all(&mut *tx)
    .await?;

    // The application is deleted with the user, but is needed to close the bank sessions
    let enable_banking = crate::services::enable_banking_app::find_client(&state, auth.user_id)
        .await
        .unwrap_or_else(|err| {
            tracing::warn!(user_id = %auth.user_id, error = %err, "Could not load Enable Banking application");
            None
        });

    sqlx::query("DELETE FROM users WHERE id = $1")
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;
    crate::services::sync::close_bank_sessions(
        enable_banking,
        state.config.encryption_key,
        auth.user_id,
        bank_sessions,
    );

    if let Some(mailer) = state.mailer.as_ref()
        && let Err(err) = mailer
            .send_account_deleted_receipt_email(&user_row.email, &user_row.display_name)
            .await
    {
        tracing::warn!(error = %err, "Failed to send post-deletion receipt email");
    }

    let cleared = jar.add(build_clear_cookie(state.config.cookie_secure));
    Ok((StatusCode::NO_CONTENT, cleared))
}

pub async fn get_user_avatar(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> Result<Response, AppError> {
    if id != auth.actor_user_id && !auth.is_admin {
        let has_share: Option<Uuid> = sqlx::query_scalar(
            r#"
            SELECT id FROM workspace_shares
            WHERE (owner_user_id = $1 AND shared_with_user_id = $2)
               OR (owner_user_id = $2 AND shared_with_user_id = $1)
            LIMIT 1
            "#,
        )
        .bind(id)
        .bind(auth.actor_user_id)
        .fetch_optional(&state.db)
        .await?;

        if has_share.is_none() {
            return Err(AppError::Forbidden(
                "You do not have permission to view this avatar.".to_string(),
            ));
        }
    }

    let row = sqlx::query_as::<_, AvatarRow>(
        r#"
        SELECT avatar_bytes, avatar_content_type, avatar_updated_at
        FROM users
        WHERE id = $1
        "#,
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("Avatar not found.".to_string()))?;

    let (Some(bytes), Some(content_type)) = (row.avatar_bytes, row.avatar_content_type) else {
        return Err(AppError::NotFound("Avatar not found.".to_string()));
    };

    let mut headers = HeaderMap::new();
    let parsed_ct = HeaderValue::from_str(&content_type)
        .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));
    headers.insert(header::CONTENT_TYPE, parsed_ct);
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=86400"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    if let Some(ts) = row.avatar_updated_at {
        let etag = format!("\"avatar-{}-{}\"", id, ts.timestamp_millis());
        if let Ok(val) = HeaderValue::from_str(&etag) {
            headers.insert(header::ETAG, val);
        }
    }

    Ok((StatusCode::OK, headers, bytes).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn avatar_magic_bytes_validation() {
        assert_eq!(
            detect_avatar_mime(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0])
                .unwrap(),
            "image/png"
        );
        assert_eq!(
            detect_avatar_mime(&[0xFF, 0xD8, 0xFF, 0xE0, 0, 16]).unwrap(),
            "image/jpeg"
        );
        assert_eq!(
            detect_avatar_mime(b"RIFF\x24\x00\x00\x00WEBPVP8 ").unwrap(),
            "image/webp"
        );
        assert!(detect_avatar_mime(b"<svg xmlns='http://www.w3.org/2000/svg'></svg>").is_err());
        assert!(detect_avatar_mime(b"").is_err());
        let oversized = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        let mut big = oversized;
        big.resize(MAX_AVATAR_BYTES + 1, 0);
        assert!(detect_avatar_mime(&big).is_err());
    }
}
