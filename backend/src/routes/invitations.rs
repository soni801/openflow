use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use axum_extra::extract::cookie::CookieJar;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::{AppState, AuthContext, VALID_SCOPES, format_avatar_url},
    crypto::{generate_random_token, hash_password_async, sha256_hex},
    error::AppError,
    routes::auth::{
        AuthUserResponse, build_session_cookie, default_currency, extract_user_agent,
        provision_new_user_defaults, validate_currency,
    },
    security::{
        ClientIp, MAX_CONFIGURABLE_PASSWORD_LEN, MAX_PASSWORD_LEN_LIMIT,
        MIN_CONFIGURABLE_PASSWORD_LEN, PasswordPolicy, load_password_policy,
    },
};

fn default_invite_expires_days() -> i64 {
    7
}

#[derive(Debug, Serialize, ToSchema)]
pub struct InvitationSummary {
    pub id: Uuid,
    pub email: String,
    pub status: String,
    pub invited_by_name: String,
    pub expires_at: DateTime<Utc>,
    pub accepted_at: Option<DateTime<Utc>>,
    pub revoked_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateInvitationRequest {
    pub email: String,
    #[serde(default = "default_invite_expires_days")]
    pub expires_in_days: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CreateInvitationResponse {
    pub invitation: InvitationSummary,
    pub invite_url: String,
    pub email_sent: bool,
    pub email_error: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ValidateInvitationRequest {
    pub token: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct InvitationPreviewResponse {
    pub email: String,
    pub invited_by_name: String,
    pub expires_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct AcceptInvitationRequest {
    pub token: String,
    pub display_name: String,
    pub password: String,
    #[serde(default = "default_currency")]
    pub base_currency: String,
}

#[derive(sqlx::FromRow)]
struct InvitationRow {
    id: Uuid,
    email: String,
    invited_by_name: String,
    expires_at: DateTime<Utc>,
    accepted_at: Option<DateTime<Utc>>,
    revoked_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

impl InvitationRow {
    fn into_summary(self, now: DateTime<Utc>) -> InvitationSummary {
        let status = if self.accepted_at.is_some() {
            "accepted"
        } else if self.revoked_at.is_some() {
            "revoked"
        } else if self.expires_at <= now {
            "expired"
        } else {
            "pending"
        };

        InvitationSummary {
            id: self.id,
            email: self.email,
            status: status.to_string(),
            invited_by_name: self.invited_by_name,
            expires_at: self.expires_at,
            accepted_at: self.accepted_at,
            revoked_at: self.revoked_at,
            created_at: self.created_at,
        }
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/admin/invitations",
    tag = "Admin",
    security(("cookie_auth" = [])),
    responses(
        (status = 200, description = "List recent user invitations", body = [InvitationSummary]),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Admin session required", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_invitations(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<Vec<InvitationSummary>>, AppError> {
    auth.require_admin_session()?;

    let rows = sqlx::query_as::<_, InvitationRow>(
        r#"
        SELECT
            i.id,
            i.email,
            u.display_name AS invited_by_name,
            i.expires_at,
            i.accepted_at,
            i.revoked_at,
            i.created_at
        FROM user_invitations i
        JOIN users u ON u.id = i.invited_by_user_id
        ORDER BY i.created_at DESC
        LIMIT 100
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    let now = Utc::now();
    Ok(Json(
        rows.into_iter().map(|r| r.into_summary(now)).collect(),
    ))
}

#[utoipa::path(
    post,
    path = "/api/v1/admin/invitations",
    tag = "Admin",
    security(("cookie_auth" = [])),
    request_body = CreateInvitationRequest,
    responses(
        (status = 201, description = "Invitation created", body = CreateInvitationResponse),
        (status = 400, description = "Invalid email or expiry", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Admin session required", body = crate::error::ProblemDetails),
        (status = 409, description = "User with email already exists", body = crate::error::ProblemDetails)
    )
)]
pub async fn create_invitation(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateInvitationRequest>,
) -> Result<(StatusCode, Json<CreateInvitationResponse>), AppError> {
    auth.require_admin_session()?;

    let email = req.email.trim().to_lowercase();
    if email.len() < 5
        || !email.contains('@')
        || email.chars().any(char::is_whitespace)
        || email.parse::<lettre::message::Mailbox>().is_err()
    {
        return Err(AppError::BadRequest(
            "Please provide a valid email address.".to_string(),
        ));
    }

    if !(1..=30).contains(&req.expires_in_days) {
        return Err(AppError::BadRequest(
            "expires_in_days must be between 1 and 30.".to_string(),
        ));
    }

    let mut tx = state.db.begin().await?;

    let existing_user: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM users WHERE email = $1")
        .bind(&email)
        .fetch_optional(&mut *tx)
        .await?;
    if existing_user.is_some() {
        return Err(AppError::Conflict(
            "An account with this email already exists.".to_string(),
        ));
    }

    // Revoke any previous pending invitations for this email
    sqlx::query(
        r#"
        UPDATE user_invitations
        SET revoked_at = now()
        WHERE email = $1 AND accepted_at IS NULL AND revoked_at IS NULL
        "#,
    )
    .bind(&email)
    .execute(&mut *tx)
    .await?;

    let (raw_token, _, token_hash) = generate_random_token("of_inv_");
    let expires_at = Utc::now() + Duration::days(req.expires_in_days);

    let (inv_id, created_at): (Uuid, DateTime<Utc>) = sqlx::query_as(
        r#"
        INSERT INTO user_invitations (email, token_hash, invited_by_user_id, expires_at)
        VALUES ($1, $2, $3, $4)
        RETURNING id, created_at
        "#,
    )
    .bind(&email)
    .bind(&token_hash)
    .bind(auth.actor_user_id)
    .bind(expires_at)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'admin.invitation_created', 'user_invitation', $2, $3)
        "#,
    )
    .bind(auth.actor_user_id)
    .bind(inv_id)
    .bind(serde_json::json!({
        "email": email,
        "expires_in_days": req.expires_in_days,
    }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let invite_url =
        crate::services::email::build_action_link(&state.config.public_base_url, "invite", &raw_token);

    let (email_sent, email_error) = if let Some(mailer) = state.mailer.as_ref() {
        match mailer
            .send_invitation_email(
                &email,
                &auth.display_name,
                state.config.privacy_operator_name.as_deref(),
                state.config.privacy_policy_url.as_deref(),
                &raw_token,
                req.expires_in_days,
            )
            .await
        {
            Ok(()) => (true, None),
            Err(_) => (
                false,
                Some(
                    "Invitation created, but sending the email failed. Copy and share the invite link manually."
                        .to_string(),
                ),
            ),
        }
    } else {
        (false, None)
    };

    Ok((
        StatusCode::CREATED,
        Json(CreateInvitationResponse {
            invitation: InvitationSummary {
                id: inv_id,
                email,
                status: "pending".to_string(),
                invited_by_name: auth.display_name,
                expires_at,
                accepted_at: None,
                revoked_at: None,
                created_at,
            },
            invite_url,
            email_sent,
            email_error,
        }),
    ))
}

#[utoipa::path(
    delete,
    path = "/api/v1/admin/invitations/{id}",
    tag = "Admin",
    security(("cookie_auth" = [])),
    params(
        ("id" = Uuid, Path, description = "Invitation ID")
    ),
    responses(
        (status = 204, description = "Invitation revoked"),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Admin session required", body = crate::error::ProblemDetails),
        (status = 404, description = "Invitation not found", body = crate::error::ProblemDetails),
        (status = 409, description = "Invitation already accepted or revoked", body = crate::error::ProblemDetails)
    )
)]
pub async fn revoke_invitation(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    auth.require_admin_session()?;

    let mut tx = state.db.begin().await?;

    let revoked_email: Option<String> = sqlx::query_scalar(
        r#"
        UPDATE user_invitations
        SET revoked_at = now()
        WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL
        RETURNING email
        "#,
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(email) = revoked_email else {
        let existing: Option<(Option<DateTime<Utc>>, Option<DateTime<Utc>>)> = sqlx::query_as(
            "SELECT accepted_at, revoked_at FROM user_invitations WHERE id = $1",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;

        return match existing {
            None => Err(AppError::NotFound("Invitation not found.".to_string())),
            Some(_) => Err(AppError::Conflict(
                "Invitation has already been accepted or revoked.".to_string(),
            )),
        };
    };

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'admin.invitation_revoked', 'user_invitation', $2, $3)
        "#,
    )
    .bind(auth.actor_user_id)
    .bind(id)
    .bind(serde_json::json!({ "email": email }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/invitations/validate",
    tag = "Auth",
    request_body = ValidateInvitationRequest,
    responses(
        (status = 200, description = "Invitation is valid", body = InvitationPreviewResponse),
        (status = 400, description = "Invalid, revoked, or expired invitation", body = crate::error::ProblemDetails),
        (status = 429, description = "Too many invitation checks", body = crate::error::ProblemDetails)
    )
)]
pub async fn validate_invitation(
    State(state): State<AppState>,
    client_ip: ClientIp,
    Json(req): Json<ValidateInvitationRequest>,
) -> Result<Json<InvitationPreviewResponse>, AppError> {
    state.auth_rate_limiter.check_invite_lookup(&client_ip.0)?;

    let trimmed = req.token.trim();
    if trimmed.is_empty() {
        return Err(AppError::BadRequest(
            "This invitation link is invalid, revoked, or has expired.".to_string(),
        ));
    }

    let token_hash = sha256_hex(trimmed);
    let row: Option<(String, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT i.email, u.display_name, i.expires_at
        FROM user_invitations i
        JOIN users u ON u.id = i.invited_by_user_id
        WHERE i.token_hash = $1
          AND i.accepted_at IS NULL
          AND i.revoked_at IS NULL
          AND i.expires_at > now()
          AND NOT EXISTS (SELECT 1 FROM users eu WHERE eu.email = i.email)
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(&state.db)
    .await?;

    let Some((email, invited_by_name, expires_at)) = row else {
        return Err(AppError::BadRequest(
            "This invitation link is invalid, revoked, or has expired.".to_string(),
        ));
    };

    Ok(Json(InvitationPreviewResponse {
        email,
        invited_by_name,
        expires_at,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/auth/invitations/accept",
    tag = "Auth",
    request_body = AcceptInvitationRequest,
    responses(
        (status = 201, description = "Account created from invitation and signed in", body = AuthUserResponse),
        (status = 400, description = "Invalid input or expired invitation", body = crate::error::ProblemDetails),
        (status = 409, description = "Email already registered", body = crate::error::ProblemDetails),
        (status = 429, description = "Too many registration attempts", body = crate::error::ProblemDetails)
    )
)]
pub async fn accept_invitation(
    State(state): State<AppState>,
    client_ip: ClientIp,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<AcceptInvitationRequest>,
) -> Result<(StatusCode, CookieJar, Json<AuthUserResponse>), AppError> {
    state.auth_rate_limiter.check_register(&client_ip.0)?;

    let trimmed_token = req.token.trim();
    if trimmed_token.is_empty() {
        return Err(AppError::BadRequest(
            "This invitation link is invalid, revoked, or has expired.".to_string(),
        ));
    }

    let display_name = req.display_name.trim().to_string();
    if display_name.is_empty() {
        return Err(AppError::BadRequest(
            "Display name is required.".to_string(),
        ));
    }
    let policy = load_password_policy(&state.db).await;
    policy.validate(&req.password)?;
    let base_currency = validate_currency(&req.base_currency)?;
    let password_hash = hash_password_async(&req.password).await?;
    let token_hash = sha256_hex(trimmed_token);

    let mut tx = state.db.begin().await?;

    let locked_invite: Option<(Uuid, String, Uuid)> = sqlx::query_as(
        r#"
        SELECT id, email, invited_by_user_id
        FROM user_invitations
        WHERE token_hash = $1
          AND accepted_at IS NULL
          AND revoked_at IS NULL
          AND expires_at > now()
        FOR UPDATE
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((inv_id, email, inviter_id)) = locked_invite else {
        return Err(AppError::BadRequest(
            "This invitation link is invalid, revoked, or has expired.".to_string(),
        ));
    };

    let existing_user: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM users WHERE email = $1")
        .bind(&email)
        .fetch_optional(&mut *tx)
        .await?;
    if existing_user.is_some() {
        return Err(AppError::Conflict(
            "An account with this email already exists.".to_string(),
        ));
    }

    let (user_id,): (Uuid,) = sqlx::query_as(
        r#"
        INSERT INTO users (email, password_hash, display_name, base_currency, email_verified_at, is_admin)
        VALUES ($1, $2, $3, $4, now(), false)
        RETURNING id
        "#,
    )
    .bind(&email)
    .bind(&password_hash)
    .bind(&display_name)
    .bind(&base_currency)
    .fetch_one(&mut *tx)
    .await?;

    provision_new_user_defaults(&mut tx, user_id).await?;

    let updated = sqlx::query(
        r#"
        UPDATE user_invitations
        SET accepted_at = now(), accepted_user_id = $2
        WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL
        "#,
    )
    .bind(inv_id)
    .bind(user_id)
    .execute(&mut *tx)
    .await?;

    if updated.rows_affected() != 1 {
        return Err(AppError::BadRequest(
            "This invitation link is invalid, revoked, or has expired.".to_string(),
        ));
    }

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

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'auth.invitation_accepted', 'user_invitation', $2, $3)
        "#,
    )
    .bind(user_id)
    .bind(inv_id)
    .bind(serde_json::json!({ "invited_by_user_id": inviter_id }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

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
            email_verified: true,
            is_admin: false,
            avatar_url: None,
            verification_required: false,
            scopes: VALID_SCOPES.iter().map(|s| (*s).to_string()).collect(),
            currency_migration: None,
            pending_email: None,
        }),
    ))
}

#[derive(Debug, Serialize, ToSchema)]
pub struct AdminUserSummary {
    pub id: Uuid,
    pub email: String,
    pub display_name: String,
    pub base_currency: String,
    pub is_admin: bool,
    pub email_verified: bool,
    pub totp_enabled: bool,
    pub avatar_url: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct AdminUserRow {
    id: Uuid,
    email: String,
    display_name: String,
    base_currency: String,
    is_admin: bool,
    email_verified_at: Option<DateTime<Utc>>,
    totp_enabled: bool,
    avatar_updated_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

#[utoipa::path(
    get,
    path = "/api/v1/admin/users",
    tag = "Admin",
    security(("cookie_auth" = [])),
    responses(
        (status = 200, description = "List all registered users", body = Vec<AdminUserSummary>),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Administrator privileges required", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_admin_users(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<Vec<AdminUserSummary>>, AppError> {
    auth.require_admin_session()?;

    let rows = sqlx::query_as::<_, AdminUserRow>(
        r#"
        SELECT
            id,
            email,
            display_name,
            TRIM(base_currency) AS base_currency,
            is_admin,
            email_verified_at,
            totp_enabled,
            avatar_updated_at,
            created_at
        FROM users
        ORDER BY created_at ASC
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    let users = rows
        .into_iter()
        .map(|r| AdminUserSummary {
            id: r.id,
            email: r.email,
            display_name: r.display_name,
            base_currency: r.base_currency,
            is_admin: r.is_admin,
            email_verified: r.email_verified_at.is_some(),
            totp_enabled: r.totp_enabled,
            avatar_url: format_avatar_url(r.id, r.avatar_updated_at),
            created_at: r.created_at,
        })
        .collect();

    Ok(Json(users))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdatePasswordPolicyRequest {
    pub min_length: i32,
    pub require_uppercase: bool,
    pub require_lowercase: bool,
    pub require_digit: bool,
    pub require_special: bool,
}

#[utoipa::path(
    patch,
    path = "/api/v1/admin/settings/password-policy",
    tag = "Admin",
    security(("cookie_auth" = [])),
    request_body = UpdatePasswordPolicyRequest,
    responses(
        (status = 200, description = "Updated instance password policy", body = PasswordPolicy),
        (status = 400, description = "Invalid password policy", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Administrator privileges required", body = crate::error::ProblemDetails)
    )
)]
pub async fn update_password_policy(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<UpdatePasswordPolicyRequest>,
) -> Result<Json<PasswordPolicy>, AppError> {
    auth.require_admin_session()?;

    if !(MIN_CONFIGURABLE_PASSWORD_LEN..=MAX_CONFIGURABLE_PASSWORD_LEN).contains(&req.min_length) {
        return Err(AppError::BadRequest(format!(
            "min_length must be between {MIN_CONFIGURABLE_PASSWORD_LEN} and {MAX_CONFIGURABLE_PASSWORD_LEN}."
        )));
    }

    let mut tx = state.db.begin().await?;
    sqlx::query(
        r#"
        INSERT INTO instance_settings (
            id, password_min_length, password_require_uppercase, password_require_lowercase,
            password_require_digit, password_require_special, updated_at
        )
        VALUES (1, $1, $2, $3, $4, $5, now())
        ON CONFLICT (id) DO UPDATE SET
            password_min_length = EXCLUDED.password_min_length,
            password_require_uppercase = EXCLUDED.password_require_uppercase,
            password_require_lowercase = EXCLUDED.password_require_lowercase,
            password_require_digit = EXCLUDED.password_require_digit,
            password_require_special = EXCLUDED.password_require_special,
            updated_at = now()
        "#,
    )
    .bind(req.min_length)
    .bind(req.require_uppercase)
    .bind(req.require_lowercase)
    .bind(req.require_digit)
    .bind(req.require_special)
    .execute(&mut *tx)
    .await?;

    let policy = PasswordPolicy {
        min_length: req.min_length,
        max_length: MAX_PASSWORD_LEN_LIMIT,
        require_uppercase: req.require_uppercase,
        require_lowercase: req.require_lowercase,
        require_digit: req.require_digit,
        require_special: req.require_special,
    };

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, diff)
        VALUES ($1, 'user', $1, 'admin.password_policy_updated', 'instance_settings', $2)
        "#,
    )
    .bind(auth.actor_user_id)
    .bind(serde_json::to_value(&policy).unwrap_or_default())
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(policy))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateUserRoleRequest {
    pub is_admin: bool,
}

#[utoipa::path(
    patch,
    path = "/api/v1/admin/users/{id}/role",
    tag = "Admin",
    security(("cookie_auth" = [])),
    params(
        ("id" = Uuid, Path, description = "User ID")
    ),
    request_body = UpdateUserRoleRequest,
    responses(
        (status = 200, description = "Updated user administrator role", body = AdminUserSummary),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Administrator privileges required", body = crate::error::ProblemDetails),
        (status = 404, description = "User not found", body = crate::error::ProblemDetails),
        (status = 409, description = "Cannot demote the last remaining administrator", body = crate::error::ProblemDetails)
    )
)]
pub async fn update_admin_user_role(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateUserRoleRequest>,
) -> Result<Json<AdminUserSummary>, AppError> {
    auth.require_admin_session()?;

    let mut tx = state.db.begin().await?;
    // Serialize role changes so two admins demoting each other cannot both pass the
    // last-admin check below.
    sqlx::query("SELECT pg_advisory_xact_lock(84920147291043)")
        .execute(&mut *tx)
        .await?;
    let target = sqlx::query_as::<_, AdminUserRow>(
        r#"
        SELECT
            id,
            email,
            display_name,
            TRIM(base_currency) AS base_currency,
            is_admin,
            email_verified_at,
            totp_enabled,
            avatar_updated_at,
            created_at
        FROM users
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound("User not found.".to_string()))?;

    if !req.is_admin && target.is_admin {
        let other_admins: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM users WHERE is_admin = true AND id <> $1",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;

        if other_admins == 0 {
            return Err(AppError::Conflict(
                "Cannot remove administrator privileges from the last remaining administrator."
                    .to_string(),
            ));
        }
    }

    if target.is_admin != req.is_admin {
        sqlx::query("UPDATE users SET is_admin = $2 WHERE id = $1")
            .bind(id)
            .bind(req.is_admin)
            .execute(&mut *tx)
            .await?;

        sqlx::query(
            r#"
            INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
            VALUES ($1, 'user', $1, 'admin.user_role_updated', 'user', $2, $3)
            "#,
        )
        .bind(auth.actor_user_id)
        .bind(target.id)
        .bind(serde_json::json!({
            "target_email": target.email,
            "previous_is_admin": target.is_admin,
            "is_admin": req.is_admin,
        }))
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    Ok(Json(AdminUserSummary {
        id: target.id,
        email: target.email,
        display_name: target.display_name,
        base_currency: target.base_currency,
        is_admin: req.is_admin,
        email_verified: target.email_verified_at.is_some(),
        totp_enabled: target.totp_enabled,
        avatar_url: format_avatar_url(target.id, target.avatar_updated_at),
        created_at: target.created_at,
    }))
}
