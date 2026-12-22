use axum::{
    Json,
    extract::{Query, State},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::{
    auth::{AppState, AuthContext, WorkspacePermission},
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

/// Entity types a shared-workspace grantee may see in the owner's log. Account-security events
/// (sessions, 2FA, email/password changes, tokens, shares, invitations) stay private to the owner.
const SHARED_WORKSPACE_ENTITY_TYPES: &[&str] = &[
    "account",
    "bank_connection",
    "budget_bucket",
    "budget_period",
    "budget_plan",
    "categorization",
    "categorization_rule",
    "category",
    "exchange_rate",
    "recurring_item",
    "transaction",
];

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
    let visible_entity_types: Option<Vec<String>> =
        (auth.workspace_permission != WorkspacePermission::Owner).then(|| {
            SHARED_WORKSPACE_ENTITY_TYPES
                .iter()
                .map(|t| t.to_string())
                .collect()
        });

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

    let entity_types_filter: Option<Vec<String>> = query
        .entity_type
        .as_deref()
        .map(|raw| {
            raw.split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect::<Vec<String>>()
        })
        .filter(|list| !list.is_empty());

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
          AND ($3::TEXT[] IS NULL OR al.entity_type = ANY($3))
          AND ($4::TEXT IS NULL OR al.action = $4)
          AND (
              $5::TIMESTAMPTZ IS NULL
              OR (al.created_at, al.id) < ($5, $6)
          )
          AND ($8::TEXT[] IS NULL OR al.entity_type = ANY($8))
        ORDER BY al.created_at DESC, al.id DESC
        LIMIT $7
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type_filter)
    .bind(entity_types_filter)
    .bind(action_filter)
    .bind(cursor_ts)
    .bind(cursor_id)
    .bind(fetch_limit)
    .bind(visible_entity_types)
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

#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct AdminAuditLogItem {
    pub id: Uuid,
    pub user_id: Uuid,
    pub owner_display_name: Option<String>,
    pub owner_email: Option<String>,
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
pub struct ListAdminAuditLogsResponse {
    pub items: Vec<AdminAuditLogItem>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct ListAdminAuditLogsQuery {
    pub actor_type: Option<String>,
    pub entity_type: Option<String>,
    pub action: Option<String>,
    pub user_id: Option<Uuid>,
    pub cursor: Option<String>,
    pub limit: Option<i64>,
}

#[utoipa::path(
    get,
    path = "/api/v1/admin/audit-logs",
    tag = "Admin",
    security(("cookie_auth" = [])),
    params(ListAdminAuditLogsQuery),
    responses(
        (status = 200, description = "System-wide privacy-safe audit log entries for admins", body = ListAdminAuditLogsResponse),
        (status = 400, description = "Invalid filter or cursor", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Admin privileges required", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_admin_audit_logs(
    State(state): State<AppState>,
    auth: AuthContext,
    Query(query): Query<ListAdminAuditLogsQuery>,
) -> Result<Json<ListAdminAuditLogsResponse>, AppError> {
    auth.require_admin_session()?;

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

    let entity_types_filter: Option<Vec<String>> = query
        .entity_type
        .as_deref()
        .map(|raw| {
            raw.split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect::<Vec<String>>()
        })
        .filter(|list| !list.is_empty());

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

    let mut items = sqlx::query_as::<_, AdminAuditLogItem>(
        r#"
        SELECT
            al.id,
            al.user_id,
            owner.display_name AS owner_display_name,
            owner.email AS owner_email,
            al.actor_type,
            al.actor_id,
            COALESCE(
                t.name,
                actor_u.display_name,
                CASE WHEN al.actor_type = 'system' THEN 'System' END
            ) AS actor_label,
            al.action,
            al.entity_type,
            al.entity_id,
            CASE
                WHEN al.entity_type IN (
                    'user', 'session', 'user_invitation', 'instance_settings', 'workspace_share',
                    'api_token', 'access', 'webhook', 'bank_connection'
                )
                THEN al.diff
                ELSE NULL
            END AS diff,
            al.created_at
        FROM audit_logs al
        LEFT JOIN users owner ON owner.id = al.user_id
        LEFT JOIN api_tokens t
            ON al.actor_type IN ('api_token', 'mcp')
           AND t.id = al.actor_id
           AND t.user_id = al.user_id
        LEFT JOIN users actor_u
            ON al.actor_type = 'user'
           AND actor_u.id = al.actor_id
        WHERE ($1::UUID IS NULL OR al.user_id = $1)
          AND ($2::TEXT IS NULL OR al.actor_type = $2)
          AND ($3::TEXT[] IS NULL OR al.entity_type = ANY($3))
          AND ($4::TEXT IS NULL OR al.action = $4)
          AND (
              $5::TIMESTAMPTZ IS NULL
              OR (al.created_at, al.id) < ($5, $6)
          )
        ORDER BY al.created_at DESC, al.id DESC
        LIMIT $7
        "#,
    )
    .bind(query.user_id)
    .bind(actor_type_filter)
    .bind(entity_types_filter)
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

    Ok(Json(ListAdminAuditLogsResponse { items, next_cursor }))
}

/// Inserts an access/activity log entry asynchronously without blocking the request.
pub fn spawn_access_log(
    db: PgPool,
    user_id: Uuid,
    actor_type: &'static str,
    actor_id: Uuid,
    action: &'static str,
    entity_type: &'static str,
    diff: serde_json::Value,
) {
    tokio::spawn(async move {
        let res = sqlx::query(
            r#"
            INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, diff)
            VALUES ($1, $2, $3, $4, $5, $6)
            "#,
        )
        .bind(user_id)
        .bind(actor_type)
        .bind(actor_id)
        .bind(action)
        .bind(entity_type)
        .bind(diff)
        .execute(&db)
        .await;
        if let Err(err) = res {
            tracing::debug!(error = %err, action, "Failed to write access audit log");
        }
    });
}

/// Logs a shared workspace read event at most once every 15 minutes per `(owner, viewer)`.
pub fn spawn_throttled_workspace_view_log(
    db: PgPool,
    owner_user_id: Uuid,
    viewer_user_id: Uuid,
    permission: &'static str,
    path: String,
) {
    tokio::spawn(async move {
        let res = sqlx::query(
            r#"
            INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
            SELECT $1, 'user', $2, 'workspace.viewed', 'access', $2, $3
            WHERE NOT EXISTS (
                SELECT 1
                FROM audit_logs
                WHERE user_id = $1
                  AND actor_type = 'user'
                  AND actor_id = $2
                  AND action = 'workspace.viewed'
                  AND created_at > now() - interval '15 minutes'
            )
            "#,
        )
        .bind(owner_user_id)
        .bind(viewer_user_id)
        .bind(serde_json::json!({
            "permission": permission,
            "path": path,
        }))
        .execute(&db)
        .await;
        if let Err(err) = res {
            tracing::debug!(error = %err, "Failed to write throttled workspace view audit log");
        }
    });
}
