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
    auth::{AppState, AuthContext, format_avatar_url},
    error::AppError,
};

#[derive(Debug, Serialize, ToSchema)]
pub struct OwnedShareItem {
    pub id: Uuid,
    pub user_id: Uuid,
    pub email: String,
    pub display_name: String,
    pub base_currency: String,
    pub avatar_url: Option<String>,
    pub permission: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct SharedWorkspaceItem {
    pub id: Uuid,
    pub owner_user_id: Uuid,
    pub owner_email: String,
    pub owner_display_name: String,
    pub owner_base_currency: String,
    pub owner_avatar_url: Option<String>,
    pub permission: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ListSharesResponse {
    pub owned_shares: Vec<OwnedShareItem>,
    pub shared_with_me: Vec<SharedWorkspaceItem>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateShareRequest {
    pub email: String,
    pub permission: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateShareRequest {
    pub permission: String,
}

#[derive(sqlx::FromRow)]
struct OwnedShareRow {
    id: Uuid,
    user_id: Uuid,
    email: String,
    display_name: String,
    base_currency: String,
    avatar_updated_at: Option<DateTime<Utc>>,
    permission: String,
    created_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct SharedWorkspaceRow {
    id: Uuid,
    owner_user_id: Uuid,
    owner_email: String,
    owner_display_name: String,
    owner_base_currency: String,
    owner_avatar_updated_at: Option<DateTime<Utc>>,
    permission: String,
    created_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct TargetUserRow {
    id: Uuid,
    email: String,
    display_name: String,
    base_currency: String,
    avatar_updated_at: Option<DateTime<Utc>>,
}

fn validate_permission(raw: &str) -> Result<String, AppError> {
    let norm = raw.trim().to_ascii_lowercase();
    if matches!(norm.as_str(), "read" | "write") {
        Ok(norm)
    } else {
        Err(AppError::BadRequest(
            "permission must be either 'read' or 'write'.".to_string(),
        ))
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/shares",
    tag = "Sharing",
    security(("cookie_auth" = [])),
    responses(
        (status = 200, description = "List owned shares and workspaces shared with the user", body = ListSharesResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_shares(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<ListSharesResponse>, AppError> {
    auth.require_session()?;

    let owned_rows = sqlx::query_as::<_, OwnedShareRow>(
        r#"
        SELECT
            s.id,
            u.id AS user_id,
            u.email,
            u.display_name,
            TRIM(u.base_currency) AS base_currency,
            u.avatar_updated_at,
            s.permission,
            s.created_at
        FROM workspace_shares s
        JOIN users u ON u.id = s.shared_with_user_id
        WHERE s.owner_user_id = $1
        ORDER BY s.created_at DESC
        "#,
    )
    .bind(auth.actor_user_id)
    .fetch_all(&state.db)
    .await?;

    let guest_rows = sqlx::query_as::<_, SharedWorkspaceRow>(
        r#"
        SELECT
            s.id,
            u.id AS owner_user_id,
            u.email AS owner_email,
            u.display_name AS owner_display_name,
            TRIM(u.base_currency) AS owner_base_currency,
            u.avatar_updated_at AS owner_avatar_updated_at,
            s.permission,
            s.created_at
        FROM workspace_shares s
        JOIN users u ON u.id = s.owner_user_id
        WHERE s.shared_with_user_id = $1
        ORDER BY u.display_name ASC, s.created_at DESC
        "#,
    )
    .bind(auth.actor_user_id)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(ListSharesResponse {
        owned_shares: owned_rows
            .into_iter()
            .map(|r| OwnedShareItem {
                id: r.id,
                user_id: r.user_id,
                email: r.email,
                display_name: r.display_name,
                base_currency: r.base_currency,
                avatar_url: format_avatar_url(r.user_id, r.avatar_updated_at),
                permission: r.permission,
                created_at: r.created_at,
            })
            .collect(),
        shared_with_me: guest_rows
            .into_iter()
            .map(|r| SharedWorkspaceItem {
                id: r.id,
                owner_user_id: r.owner_user_id,
                owner_email: r.owner_email,
                owner_display_name: r.owner_display_name,
                owner_base_currency: r.owner_base_currency,
                owner_avatar_url: format_avatar_url(r.owner_user_id, r.owner_avatar_updated_at),
                permission: r.permission,
                created_at: r.created_at,
            })
            .collect(),
    }))
}

#[utoipa::path(
    post,
    path = "/api/v1/shares",
    tag = "Sharing",
    security(("cookie_auth" = [])),
    request_body = CreateShareRequest,
    responses(
        (status = 201, description = "Workspace share created", body = OwnedShareItem),
        (status = 400, description = "Invalid share request", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Target user not found", body = crate::error::ProblemDetails),
        (status = 409, description = "Already shared with this user", body = crate::error::ProblemDetails)
    )
)]
pub async fn create_share(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateShareRequest>,
) -> Result<(StatusCode, Json<OwnedShareItem>), AppError> {
    auth.require_owner_session()?;

    let email = req.email.trim().to_lowercase();
    if email.is_empty() || !email.contains('@') {
        return Err(AppError::BadRequest(
            "Please enter a valid email address.".to_string(),
        ));
    }
    let permission = validate_permission(&req.permission)?;

    let target = sqlx::query_as::<_, TargetUserRow>(
        r#"
        SELECT id, email, display_name, TRIM(base_currency) AS base_currency, avatar_updated_at
        FROM users
        WHERE email = $1
        "#,
    )
    .bind(&email)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| {
        AppError::NotFound("No OpenFlow user was found with that email address.".to_string())
    })?;

    if target.id == auth.actor_user_id {
        return Err(AppError::BadRequest(
            "You cannot share your workspace with yourself.".to_string(),
        ));
    }

    let existing: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM workspace_shares WHERE owner_user_id = $1 AND shared_with_user_id = $2",
    )
    .bind(auth.actor_user_id)
    .bind(target.id)
    .fetch_optional(&state.db)
    .await?;

    if existing.is_some() {
        return Err(AppError::Conflict(
            "Your workspace is already shared with this user.".to_string(),
        ));
    }

    let mut tx = state.db.begin().await?;
    let (share_id, created_at): (Uuid, DateTime<Utc>) = sqlx::query_as(
        r#"
        INSERT INTO workspace_shares (owner_user_id, shared_with_user_id, permission)
        VALUES ($1, $2, $3)
        RETURNING id, created_at
        "#,
    )
    .bind(auth.actor_user_id)
    .bind(target.id)
    .bind(&permission)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'workspace_share.created', 'workspace_share', $2, $3)
        "#,
    )
    .bind(auth.actor_user_id)
    .bind(share_id)
    .bind(serde_json::json!({
        "shared_with_user_id": target.id,
        "shared_with_email": target.email,
        "permission": permission,
    }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok((
        StatusCode::CREATED,
        Json(OwnedShareItem {
            id: share_id,
            user_id: target.id,
            email: target.email,
            display_name: target.display_name,
            base_currency: target.base_currency,
            avatar_url: format_avatar_url(target.id, target.avatar_updated_at),
            permission,
            created_at,
        }),
    ))
}

#[utoipa::path(
    patch,
    path = "/api/v1/shares/{id}",
    tag = "Sharing",
    security(("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Share ID")),
    request_body = UpdateShareRequest,
    responses(
        (status = 200, description = "Share permission updated", body = OwnedShareItem),
        (status = 400, description = "Invalid permission", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Share not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn update_share(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateShareRequest>,
) -> Result<Json<OwnedShareItem>, AppError> {
    auth.require_owner_session()?;
    let permission = validate_permission(&req.permission)?;

    let mut tx = state.db.begin().await?;
    let updated = sqlx::query(
        r#"
        UPDATE workspace_shares
        SET permission = $1,
            updated_at = now()
        WHERE id = $2 AND owner_user_id = $3
        "#,
    )
    .bind(&permission)
    .bind(id)
    .bind(auth.actor_user_id)
    .execute(&mut *tx)
    .await?;

    if updated.rows_affected() == 0 {
        return Err(AppError::NotFound("Share not found.".to_string()));
    }

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'workspace_share.updated', 'workspace_share', $2, $3)
        "#,
    )
    .bind(auth.actor_user_id)
    .bind(id)
    .bind(serde_json::json!({ "permission": permission }))
    .execute(&mut *tx)
    .await?;

    let row = sqlx::query_as::<_, OwnedShareRow>(
        r#"
        SELECT
            s.id,
            u.id AS user_id,
            u.email,
            u.display_name,
            TRIM(u.base_currency) AS base_currency,
            u.avatar_updated_at,
            s.permission,
            s.created_at
        FROM workspace_shares s
        JOIN users u ON u.id = s.shared_with_user_id
        WHERE s.id = $1 AND s.owner_user_id = $2
        "#,
    )
    .bind(id)
    .bind(auth.actor_user_id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(Json(OwnedShareItem {
        id: row.id,
        user_id: row.user_id,
        email: row.email,
        display_name: row.display_name,
        base_currency: row.base_currency,
        avatar_url: format_avatar_url(row.user_id, row.avatar_updated_at),
        permission: row.permission,
        created_at: row.created_at,
    }))
}

#[utoipa::path(
    delete,
    path = "/api/v1/shares/{id}",
    tag = "Sharing",
    security(("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Share ID")),
    responses(
        (status = 204, description = "Share revoked"),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Share not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn delete_share(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    auth.require_session()?;

    let mut tx = state.db.begin().await?;
    let owner_id: Option<Uuid> = sqlx::query_scalar(
        r#"
        DELETE FROM workspace_shares
        WHERE id = $1
          AND (owner_user_id = $2 OR shared_with_user_id = $2)
        RETURNING owner_user_id
        "#,
    )
    .bind(id)
    .bind(auth.actor_user_id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(owner_user_id) = owner_id else {
        return Err(AppError::NotFound("Share not found.".to_string()));
    };

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $2, 'workspace_share.revoked', 'workspace_share', $3, '{}'::jsonb)
        "#,
    )
    .bind(owner_user_id)
    .bind(auth.actor_user_id)
    .bind(id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
