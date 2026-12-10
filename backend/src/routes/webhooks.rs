use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::{AppState, AuthContext},
    crypto::{SecretPurpose, encrypt_secret, generate_random_token},
    error::AppError,
    services::webhooks::{
        SUPPORTED_WEBHOOK_EVENTS, WebhookDeliveryItem, is_supported_webhook_event,
        send_test_webhook, validate_webhook_url, verify_webhook_target_ip,
    },
};

#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct WebhookItem {
    pub id: Uuid,
    pub name: String,
    pub url: String,
    pub events: Vec<String>,
    pub is_active: bool,
    pub last_triggered_at: Option<DateTime<Utc>>,
    pub last_status_code: Option<i16>,
    pub last_error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ListWebhooksResponse {
    pub webhooks: Vec<WebhookItem>,
    pub supported_events: Vec<String>,
    pub allow_private_ips: bool,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateWebhookRequest {
    pub name: String,
    pub url: String,
    pub events: Vec<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CreateWebhookResponse {
    pub webhook: WebhookItem,
    pub signing_secret: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateWebhookRequest {
    pub name: Option<String>,
    pub url: Option<String>,
    pub events: Option<Vec<String>>,
    pub is_active: Option<bool>,
}

fn normalize_events(events: &[String]) -> Result<Vec<String>, AppError> {
    let mut normalized = Vec::new();
    for raw in events {
        let ev = raw.trim().to_ascii_lowercase();
        if ev.is_empty() {
            continue;
        }
        if !is_supported_webhook_event(&ev) {
            return Err(AppError::BadRequest(format!(
                "Unsupported webhook event '{ev}'. Supported events: {}",
                SUPPORTED_WEBHOOK_EVENTS.join(", ")
            )));
        }
        if !normalized.contains(&ev) {
            normalized.push(ev);
        }
    }
    if normalized.is_empty() {
        return Err(AppError::BadRequest(
            "Select at least one webhook event.".to_string(),
        ));
    }
    Ok(normalized)
}

#[utoipa::path(
    get,
    path = "/api/v1/webhooks",
    tag = "Webhooks",
    security(("cookie_auth" = [])),
    responses(
        (status = 200, description = "List configured outbound webhooks", body = ListWebhooksResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Forbidden", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_webhooks(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<ListWebhooksResponse>, AppError> {
    auth.require_owner_session()?;

    let webhooks = sqlx::query_as::<_, WebhookItem>(
        r#"
        SELECT id, name, url, events, is_active, last_triggered_at,
               last_status_code, last_error, created_at, updated_at
        FROM webhooks
        WHERE user_id = $1
        ORDER BY created_at DESC
        "#,
    )
    .bind(auth.user_id)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(ListWebhooksResponse {
        webhooks,
        supported_events: SUPPORTED_WEBHOOK_EVENTS
            .iter()
            .map(|s| (*s).to_string())
            .collect(),
        allow_private_ips: state.config.webhook_allow_private_ips,
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/webhooks",
    tag = "Webhooks",
    security(("cookie_auth" = [])),
    request_body = CreateWebhookRequest,
    responses(
        (status = 201, description = "Webhook created with one-time signing secret", body = CreateWebhookResponse),
        (status = 400, description = "Invalid webhook configuration", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Forbidden", body = crate::error::ProblemDetails)
    )
)]
pub async fn create_webhook(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateWebhookRequest>,
) -> Result<(StatusCode, Json<CreateWebhookResponse>), AppError> {
    auth.require_owner_session()?;

    let name = req.name.trim().to_string();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(AppError::BadRequest(
            "Webhook name must be between 1 and 100 characters.".to_string(),
        ));
    }

    let parsed_url = validate_webhook_url(&req.url, state.config.webhook_allow_private_ips)?;
    verify_webhook_target_ip(&parsed_url, state.config.webhook_allow_private_ips).await?;
    let events = normalize_events(&req.events)?;

    let (signing_secret, _, _) = generate_random_token("whsec_");
    let secret_encrypted = encrypt_secret(&state.config.encryption_key, SecretPurpose::WebhookSigningSecret, auth.user_id, &signing_secret)?;

    let mut tx = state.db.begin().await?;
    let webhook = sqlx::query_as::<_, WebhookItem>(
        r#"
        INSERT INTO webhooks (user_id, name, url, secret_encrypted, events)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, name, url, events, is_active, last_triggered_at,
                  last_status_code, last_error, created_at, updated_at
        "#,
    )
    .bind(auth.user_id)
    .bind(&name)
    .bind(parsed_url.as_str())
    .bind(&secret_encrypted)
    .bind(&events)
    .fetch_one(&mut *tx)
    .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'webhook.created', 'webhook', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(webhook.id)
    .bind(serde_json::json!({
        "name": webhook.name,
        "url": webhook.url,
        "events": webhook.events,
    }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok((
        StatusCode::CREATED,
        Json(CreateWebhookResponse {
            webhook,
            signing_secret,
        }),
    ))
}

#[utoipa::path(
    patch,
    path = "/api/v1/webhooks/{id}",
    tag = "Webhooks",
    security(("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Webhook ID")),
    request_body = UpdateWebhookRequest,
    responses(
        (status = 200, description = "Webhook updated", body = WebhookItem),
        (status = 400, description = "Invalid webhook update", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Forbidden", body = crate::error::ProblemDetails),
        (status = 404, description = "Webhook not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn update_webhook(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateWebhookRequest>,
) -> Result<Json<WebhookItem>, AppError> {
    auth.require_owner_session()?;

    let existing = sqlx::query_as::<_, WebhookItem>(
        r#"
        SELECT id, name, url, events, is_active, last_triggered_at,
               last_status_code, last_error, created_at, updated_at
        FROM webhooks
        WHERE id = $1 AND user_id = $2
        "#,
    )
    .bind(id)
    .bind(auth.user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("Webhook not found.".to_string()))?;

    let next_name = match req.name {
        Some(raw) => {
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() || trimmed.chars().count() > 100 {
                return Err(AppError::BadRequest(
                    "Webhook name must be between 1 and 100 characters.".to_string(),
                ));
            }
            trimmed
        }
        None => existing.name,
    };

    let next_url = match req.url {
        Some(raw) => {
            let parsed = validate_webhook_url(&raw, state.config.webhook_allow_private_ips)?;
            verify_webhook_target_ip(&parsed, state.config.webhook_allow_private_ips).await?;
            parsed.to_string()
        }
        None => existing.url,
    };

    let next_events = match req.events {
        Some(ev) => normalize_events(&ev)?,
        None => existing.events,
    };
    let next_active = req.is_active.unwrap_or(existing.is_active);

    let mut tx = state.db.begin().await?;
    let updated = sqlx::query_as::<_, WebhookItem>(
        r#"
        UPDATE webhooks
        SET name = $1,
            url = $2,
            events = $3,
            is_active = $4,
            updated_at = now()
        WHERE id = $5 AND user_id = $6
        RETURNING id, name, url, events, is_active, last_triggered_at,
                  last_status_code, last_error, created_at, updated_at
        "#,
    )
    .bind(&next_name)
    .bind(&next_url)
    .bind(&next_events)
    .bind(next_active)
    .bind(id)
    .bind(auth.user_id)
    .fetch_one(&mut *tx)
    .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'webhook.updated', 'webhook', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(id)
    .bind(serde_json::json!({
        "name": updated.name,
        "url": updated.url,
        "events": updated.events,
        "is_active": updated.is_active,
    }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(updated))
}

#[utoipa::path(
    delete,
    path = "/api/v1/webhooks/{id}",
    tag = "Webhooks",
    security(("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Webhook ID")),
    responses(
        (status = 204, description = "Webhook deleted"),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Forbidden", body = crate::error::ProblemDetails),
        (status = 404, description = "Webhook not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn delete_webhook(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    auth.require_owner_session()?;

    let mut tx = state.db.begin().await?;
    let name: String =
        sqlx::query_scalar("SELECT name FROM webhooks WHERE id = $1 AND user_id = $2")
            .bind(id)
            .bind(auth.user_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::NotFound("Webhook not found.".to_string()))?;

    sqlx::query("DELETE FROM webhooks WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'webhook.deleted', 'webhook', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(id)
    .bind(serde_json::json!({ "name": name }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/api/v1/webhooks/{id}/test",
    tag = "Webhooks",
    security(("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Webhook ID")),
    responses(
        (status = 200, description = "Test webhook delivered", body = WebhookDeliveryItem),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Forbidden", body = crate::error::ProblemDetails),
        (status = 404, description = "Webhook not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn test_webhook(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> Result<Json<WebhookDeliveryItem>, AppError> {
    auth.require_owner_session()?;
    let item = send_test_webhook(&state, auth.user_id, id).await?;
    Ok(Json(item))
}

#[utoipa::path(
    get,
    path = "/api/v1/webhooks/{id}/deliveries",
    tag = "Webhooks",
    security(("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Webhook ID")),
    responses(
        (status = 200, description = "Latest webhook deliveries", body = Vec<WebhookDeliveryItem>),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Forbidden", body = crate::error::ProblemDetails),
        (status = 404, description = "Webhook not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_webhook_deliveries(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> Result<Json<Vec<WebhookDeliveryItem>>, AppError> {
    auth.require_owner_session()?;

    let exists: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM webhooks WHERE id = $1 AND user_id = $2")
            .bind(id)
            .bind(auth.user_id)
            .fetch_optional(&state.db)
            .await?;
    if exists.is_none() {
        return Err(AppError::NotFound("Webhook not found.".to_string()));
    }

    let items = sqlx::query_as::<_, WebhookDeliveryItem>(
        r#"
        SELECT id, webhook_id, event, status_code, success, duration_ms, error_message, created_at
        FROM webhook_deliveries
        WHERE webhook_id = $1 AND user_id = $2
        ORDER BY created_at DESC
        LIMIT 20
        "#,
    )
    .bind(id)
    .bind(auth.user_id)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(items))
}
