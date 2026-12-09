use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::{AppState, AuthContext, VALID_SCOPES},
    crypto::generate_random_token,
    error::AppError,
};

#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct ApiTokenSummary {
    pub id: Uuid,
    pub name: String,
    pub token_prefix: String,
    pub scopes: Vec<String>,
    pub expires_at: Option<DateTime<Utc>>,
    pub last_used_at: Option<DateTime<Utc>>,
    pub revoked_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateTokenRequest {
    pub name: String,
    pub scopes: Vec<String>,
    pub expires_in_days: Option<i64>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CreateTokenResponse {
    pub token: ApiTokenSummary,
    pub plaintext_token: String,
}

#[utoipa::path(
    get,
    path = "/api/v1/tokens",
    tag = "Tokens",
    security(("cookie_auth" = [])),
    responses(
        (status = 200, description = "List personal access tokens", body = Vec<ApiTokenSummary>),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Requires interactive session", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_tokens(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<Vec<ApiTokenSummary>>, AppError> {
    auth.require_owner_session()?;

    let tokens = sqlx::query_as::<_, ApiTokenSummary>(
        r#"
        SELECT id, name, token_prefix, scopes, expires_at, last_used_at, revoked_at, created_at
        FROM api_tokens
        WHERE user_id = $1
        ORDER BY created_at DESC
        "#,
    )
    .bind(auth.user_id)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(tokens))
}

#[utoipa::path(
    post,
    path = "/api/v1/tokens",
    tag = "Tokens",
    security(("cookie_auth" = [])),
    request_body = CreateTokenRequest,
    responses(
        (status = 201, description = "Created personal access token", body = CreateTokenResponse),
        (status = 400, description = "Invalid token request", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Requires interactive session", body = crate::error::ProblemDetails)
    )
)]
pub async fn create_token(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateTokenRequest>,
) -> Result<(StatusCode, Json<CreateTokenResponse>), AppError> {
    auth.require_owner_session()?;

    let name = req.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::BadRequest("Token name is required.".to_string()));
    }
    if req.scopes.is_empty() {
        return Err(AppError::BadRequest(
            "At least one scope must be selected.".to_string(),
        ));
    }
    for scope in &req.scopes {
        if !VALID_SCOPES.contains(&scope.as_str()) {
            return Err(AppError::BadRequest(format!("Invalid scope: '{scope}'.")));
        }
    }

    const MAX_TOKEN_EXPIRY_DAYS: i64 = 3650;
    let expires_at = match req.expires_in_days {
        Some(days) if !(1..=MAX_TOKEN_EXPIRY_DAYS).contains(&days) => {
            return Err(AppError::BadRequest(format!(
                "expires_in_days must be between 1 and {MAX_TOKEN_EXPIRY_DAYS}."
            )));
        }
        Some(days) => Some(Utc::now() + Duration::try_days(days).unwrap_or_else(|| Duration::days(MAX_TOKEN_EXPIRY_DAYS))),
        None => None,
    };

    let (plaintext_token, token_prefix, token_hash) = generate_random_token("of_pat_");

    let mut tx = state.db.begin().await?;

    let token = sqlx::query_as::<_, ApiTokenSummary>(
        r#"
        INSERT INTO api_tokens (user_id, name, token_prefix, token_hash, scopes, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, name, token_prefix, scopes, expires_at, last_used_at, revoked_at, created_at
        "#,
    )
    .bind(auth.user_id)
    .bind(&name)
    .bind(&token_prefix)
    .bind(&token_hash)
    .bind(&req.scopes)
    .bind(expires_at)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'token.created', 'api_token', $2, $3)
        "#,
    )
    .bind(auth.user_id)
    .bind(token.id)
    .bind(serde_json::json!({ "name": name, "scopes": req.scopes }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok((
        StatusCode::CREATED,
        Json(CreateTokenResponse {
            token,
            plaintext_token,
        }),
    ))
}

#[utoipa::path(
    delete,
    path = "/api/v1/tokens/{id}",
    tag = "Tokens",
    security(("cookie_auth" = [])),
    params(
        ("id" = Uuid, Path, description = "Personal access token ID")
    ),
    responses(
        (status = 204, description = "Token revoked"),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Requires interactive session", body = crate::error::ProblemDetails),
        (status = 404, description = "Token not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn revoke_token(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    auth.require_owner_session()?;

    let mut tx = state.db.begin().await?;

    let result = sqlx::query(
        r#"
        UPDATE api_tokens
        SET revoked_at = now()
        WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
        "#,
    )
    .bind(id)
    .bind(auth.user_id)
    .execute(&mut *tx)
    .await?;

    if result.rows_affected() == 0 {
        return Err(AppError::NotFound(
            "Token not found or already revoked.".to_string(),
        ));
    }

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id)
        VALUES ($1, 'user', $1, 'token.revoked', 'api_token', $2)
        "#,
    )
    .bind(auth.user_id)
    .bind(id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(StatusCode::NO_CONTENT)
}
