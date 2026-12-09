use std::sync::LazyLock;

use axum::{Json, extract::State, http::StatusCode};
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::{ActorType, AppState, AuthContext, SESSION_COOKIE_NAME, VALID_SCOPES},
    crypto::{generate_random_token, hash_password, sha256_hex, verify_password},
    error::AppError,
    security::ClientIp,
};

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

fn default_currency() -> String {
    "NOK".to_string()
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct LoginRequest {
    pub email: String,
    pub password: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct AuthUserResponse {
    pub id: Uuid,
    pub email: String,
    pub display_name: String,
    pub base_currency: String,
    pub auth_method: String,
    pub scopes: Vec<String>,
}

#[derive(sqlx::FromRow)]
struct UserRow {
    id: Uuid,
    email: String,
    password_hash: String,
    display_name: String,
    base_currency: String,
}

fn build_session_cookie(token: String, secure: bool) -> Cookie<'static> {
    Cookie::build((SESSION_COOKIE_NAME, token))
        .http_only(true)
        .same_site(SameSite::Lax)
        .path("/")
        .max_age(time::Duration::days(30))
        .secure(secure)
        .build()
}

fn build_clear_cookie(secure: bool) -> Cookie<'static> {
    Cookie::build((SESSION_COOKIE_NAME, ""))
        .http_only(true)
        .same_site(SameSite::Lax)
        .path("/")
        .max_age(time::Duration::ZERO)
        .secure(secure)
        .build()
}

fn validate_currency(code: &str) -> Result<String, AppError> {
    let trimmed = code.trim().to_ascii_uppercase();
    if trimmed.len() == 3 && trimmed.bytes().all(|b| b.is_ascii_uppercase()) {
        Ok(trimmed)
    } else {
        Err(AppError::BadRequest(
            "base_currency must be a 3-letter ISO 4217 currency code (e.g. NOK).".to_string(),
        ))
    }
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
    jar: CookieJar,
    Json(req): Json<RegisterRequest>,
) -> Result<(StatusCode, CookieJar, Json<AuthUserResponse>), AppError> {
    if !state.config.allow_registration {
        return Err(AppError::Forbidden(
            "User registration is disabled on this server.".to_string(),
        ));
    }

    state.auth_rate_limiter.check_register(&client_ip.0)?;

    let email = req.email.trim().to_lowercase();
    if !email.contains('@') || email.len() < 5 {
        return Err(AppError::BadRequest("Please provide a valid email address.".to_string()));
    }
    if req.password.len() < 10 {
        return Err(AppError::BadRequest(
            "Password must be at least 10 characters long.".to_string(),
        ));
    }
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

    let user_id: (Uuid,) = sqlx::query_as(
        r#"
        INSERT INTO users (email, password_hash, display_name, base_currency)
        VALUES ($1, $2, $3, $4)
        RETURNING id
        "#,
    )
    .bind(&email)
    .bind(&password_hash)
    .bind(&display_name)
    .bind(&base_currency)
    .fetch_one(&mut *tx)
    .await?;
    let user_id = user_id.0;

    // Seed default 50/30/20 budget buckets
    let needs_id: (Uuid,) = sqlx::query_as(
        r#"
        INSERT INTO budget_buckets (user_id, name, slug, target_percentage_bps, color, sort_order)
        VALUES ($1, 'Needs', 'needs', 5000, '#3b82f6', 1)
        RETURNING id
        "#,
    )
    .bind(user_id)
    .fetch_one(&mut *tx)
    .await?;

    let wants_id: (Uuid,) = sqlx::query_as(
        r#"
        INSERT INTO budget_buckets (user_id, name, slug, target_percentage_bps, color, sort_order)
        VALUES ($1, 'Wants', 'wants', 3000, '#8b5cf6', 2)
        RETURNING id
        "#,
    )
    .bind(user_id)
    .fetch_one(&mut *tx)
    .await?;

    let savings_id: (Uuid,) = sqlx::query_as(
        r#"
        INSERT INTO budget_buckets (user_id, name, slug, target_percentage_bps, color, sort_order)
        VALUES ($1, 'Savings', 'savings', 2000, '#10b981', 3)
        RETURNING id
        "#,
    )
    .bind(user_id)
    .fetch_one(&mut *tx)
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
        .execute(&mut *tx)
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
    .execute(&mut *tx)
    .await?;

    // Create interactive session
    let (session_token, _, session_hash) = generate_random_token("of_sess_");
    let expires_at = Utc::now() + Duration::days(30);
    sqlx::query(
        r#"
        INSERT INTO sessions (user_id, token_hash, expires_at)
        VALUES ($1, $2, $3)
        "#,
    )
    .bind(user_id)
    .bind(&session_hash)
    .bind(expires_at)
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
            scopes: VALID_SCOPES.iter().map(|s| (*s).to_string()).collect(),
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
    jar: CookieJar,
    Json(req): Json<LoginRequest>,
) -> Result<(CookieJar, Json<AuthUserResponse>), AppError> {
    let email = req.email.trim().to_lowercase();
    state.auth_rate_limiter.check_login(&client_ip.0, &email)?;

    let user = sqlx::query_as::<_, UserRow>(
        r#"
        SELECT id, email, password_hash, display_name, TRIM(base_currency) AS base_currency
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

    state.auth_rate_limiter.clear_login_email(&email);

    let (session_token, _, session_hash) = generate_random_token("of_sess_");
    let expires_at = Utc::now() + Duration::days(30);
    sqlx::query(
        r#"
        INSERT INTO sessions (user_id, token_hash, expires_at)
        VALUES ($1, $2, $3)
        "#,
    )
    .bind(user.id)
    .bind(&session_hash)
    .bind(expires_at)
    .execute(&state.db)
    .await?;

    let jar = jar.add(build_session_cookie(session_token, state.config.cookie_secure));
    Ok((
        jar,
        Json(AuthUserResponse {
            id: user.id,
            email: user.email,
            display_name: user.display_name,
            base_currency: user.base_currency,
            auth_method: "session".to_string(),
            scopes: VALID_SCOPES.iter().map(|s| (*s).to_string()).collect(),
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
pub async fn me(auth: AuthContext) -> Json<AuthUserResponse> {
    let auth_method = match auth.actor_type {
        ActorType::User => "session",
        ActorType::ApiToken => "api_token",
        ActorType::Mcp => "mcp",
    };

    Json(AuthUserResponse {
        id: auth.user_id,
        email: auth.email,
        display_name: auth.display_name,
        base_currency: auth.base_currency,
        auth_method: auth_method.to_string(),
        scopes: auth.scopes,
    })
}
