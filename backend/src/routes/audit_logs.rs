use axum::{
    Json,
    extract::{Query, State},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::{
    auth::{AppState, AuthContext},
    error::AppError,
};

#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct AuditLogItem {
    pub id: Uuid,
    pub actor_type: String,
    pub actor_id: Option<Uuid>,
    pub actor_label: Option<String>,
    pub action: String,
    pub entity_type: String,
    pub entity_id: Option<Uuid>,
    pub diff: Option<serde_json::Value>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ListAuditLogsResponse {
    pub items: Vec<AuditLogItem>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct ListAuditLogsQuery {
    pub actor_type: Option<String>,
    pub entity_type: Option<String>,
    pub action: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<i64>,
}

fn encode_cursor(created_at: DateTime<Utc>, id: Uuid) -> String {
    let raw = format!("{}|{id}", created_at.to_rfc3339());
    URL_SAFE_NO_PAD.encode(raw.as_bytes())
}

fn decode_cursor(cursor: &str) -> Result<(DateTime<Utc>, Uuid), AppError> {
    let bytes = URL_SAFE_NO_PAD
        .decode(cursor.trim())
        .map_err(|_| AppError::BadRequest("Invalid pagination cursor.".to_string()))?;
    let s = String::from_utf8(bytes)
        .map_err(|_| AppError::BadRequest("Invalid pagination cursor.".to_string()))?;
    let mut parts = s.splitn(2, '|');
    let ts_str = parts
        .next()
        .ok_or_else(|| AppError::BadRequest("Invalid pagination cursor.".to_string()))?;
    let id_str = parts
        .next()
        .ok_or_else(|| AppError::BadRequest("Invalid pagination cursor.".to_string()))?;
    let ts = DateTime::parse_from_rfc3339(ts_str)
        .map_err(|_| AppError::BadRequest("Invalid pagination cursor timestamp.".to_string()))?
        .with_timezone(&Utc);
    let id = Uuid::parse_str(id_str)
        .map_err(|_| AppError::BadRequest("Invalid pagination cursor ID.".to_string()))?;
    Ok((ts, id))
}

#[utoipa::path(
    get,
    path = "/api/v1/audit-logs",
    tag = "Audit Logs",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(ListAuditLogsQuery),
    responses(
        (status = 200, description = "Paginated audit log entries for the authenticated user", body = ListAuditLogsResponse),
        (status = 400, description = "Invalid filter or cursor", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_audit_logs(
    State(state): State<AppState>,
    auth: AuthContext,
    Query(query): Query<ListAuditLogsQuery>,
) -> Result<Json<ListAuditLogsResponse>, AppError> {
    auth.require_any_scope(&["read:accounts", "read:transactions", "read:budget"])?;

    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let fetch_limit = limit + 1;

    let actor_type_filter = match query
        .actor_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        None => None,
        Some(v) => {
            let lower = v.to_ascii_lowercase();
            if matches!(lower.as_str(), "user" | "api_token" | "mcp" | "system") {
                Some(lower)
            } else {
                return Err(AppError::BadRequest(
                    "actor_type must be one of: user, api_token, mcp, system.".to_string(),
                ));
            }
        }
    };

    let entity_type_filter = query
        .entity_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let action_filter = query
        .action
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let (cursor_ts, cursor_id) = match query.cursor.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(c) => {
            let (ts, id) = decode_cursor(c)?;
            (Some(ts), Some(id))
        }
        None => (None, None),
    };

    let mut items = sqlx::query_as::<_, AuditLogItem>(
        r#"
        SELECT
            al.id,
            al.actor_type,
            al.actor_id,
            COALESCE(
                t.name,
                u.display_name,
                CASE WHEN al.actor_type = 'system' THEN 'System' END
            ) AS actor_label,
            al.action,
            al.entity_type,
            al.entity_id,
            al.diff,
            al.created_at
        FROM audit_logs al
        LEFT JOIN api_tokens t
            ON al.actor_type IN ('api_token', 'mcp')
           AND t.id = al.actor_id
           AND t.user_id = al.user_id
        LEFT JOIN users u
            ON al.actor_type = 'user'
           AND u.id = al.actor_id
        WHERE al.user_id = $1
          AND ($2::TEXT IS NULL OR al.actor_type = $2)
          AND ($3::TEXT IS NULL OR al.entity_type = $3)
          AND ($4::TEXT IS NULL OR al.action = $4)
          AND (
              $5::TIMESTAMPTZ IS NULL
              OR (al.created_at, al.id) < ($5, $6)
          )
        ORDER BY al.created_at DESC, al.id DESC
        LIMIT $7
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type_filter)
    .bind(entity_type_filter)
    .bind(action_filter)
    .bind(cursor_ts)
    .bind(cursor_id)
    .bind(fetch_limit)
    .fetch_all(&state.db)
    .await?;

    let next_cursor = if items.len() > limit as usize {
        items.truncate(limit as usize);
        items
            .last()
            .map(|last| encode_cursor(last.created_at, last.id))
    } else {
        None
    };

    Ok(Json(ListAuditLogsResponse { items, next_cursor }))
}
