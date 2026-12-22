use axum::{Json, extract::State, http::StatusCode};
use serde::Deserialize;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::{AppState, AuthContext},
    error::AppError,
    services::enable_banking_app::{remove_app, save_app},
};

const MAX_PRIVATE_KEY_LEN: usize = 16 * 1024;

#[derive(Deserialize, ToSchema)]
pub struct SaveEnableBankingAppRequest {
    /// Application ID from the Enable Banking control panel.
    pub app_id: Uuid,
    /// RSA private key in PEM format. Stored encrypted and never returned.
    pub private_key: String,
}

#[utoipa::path(
    put,
    path = "/api/v1/bank-connections/enable-banking-app",
    tag = "Banking",
    security(("cookie_auth" = [])),
    request_body = SaveEnableBankingAppRequest,
    responses(
        (status = 204, description = "Application verified and stored"),
        (status = 400, description = "Application rejected", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 502, description = "Enable Banking unreachable", body = crate::error::ProblemDetails)
    )
)]
pub async fn save(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<SaveEnableBankingAppRequest>,
) -> Result<StatusCode, AppError> {
    auth.require_owner_session()?;
    let private_key = req.private_key.trim();
    if private_key.is_empty() || private_key.len() > MAX_PRIVATE_KEY_LEN {
        return Err(AppError::BadRequest("A private key in PEM format is required.".to_string()));
    }

    save_app(&state, auth.user_id, &req.app_id.to_string(), private_key).await?;
    record_audit(&state, auth.user_id, "enable_banking_app.saved").await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    delete,
    path = "/api/v1/bank-connections/enable-banking-app",
    tag = "Banking",
    security(("cookie_auth" = [])),
    responses(
        (status = 204, description = "Application removed; its bank connections must be reconnected"),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails)
    )
)]
pub async fn remove(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<StatusCode, AppError> {
    auth.require_owner_session()?;
    remove_app(&state, auth.user_id).await?;
    record_audit(&state, auth.user_id, "enable_banking_app.removed").await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn record_audit(state: &AppState, user_id: Uuid, action: &str) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type)
        VALUES ($1, 'user', $1, $2, 'enable_banking_app')
        "#,
    )
    .bind(user_id)
    .bind(action)
    .execute(&state.db)
    .await?;
    Ok(())
}
