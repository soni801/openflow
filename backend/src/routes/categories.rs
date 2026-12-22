use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::{
    auth::{AppState, AuthContext},
    error::AppError,
};

#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct BudgetBucketSummary {
    pub id: Uuid,
    pub name: String,
    pub slug: String,
    pub target_percentage_bps: i32,
    pub color: String,
    pub sort_order: i32,
}

#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct CategoryResponse {
    pub id: Uuid,
    pub bucket_id: Option<Uuid>,
    pub bucket_name: Option<String>,
    pub name: String,
    pub kind: String,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub is_system: bool,
    pub is_archived: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ListCategoriesResponse {
    pub categories: Vec<CategoryResponse>,
    pub buckets: Vec<BudgetBucketSummary>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct ListCategoriesQuery {
    #[serde(default)]
    pub include_archived: bool,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateCategoryRequest {
    pub name: String,
    pub bucket_id: Option<Uuid>,
    #[serde(default = "default_kind")]
    pub kind: String,
    pub icon: Option<String>,
    pub color: Option<String>,
}

fn default_kind() -> String {
    "expense".to_string()
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateCategoryRequest {
    pub name: Option<String>,
    pub bucket_id: Option<Uuid>,
    #[serde(default)]
    pub clear_bucket: bool,
    pub kind: Option<String>,
    pub icon: Option<String>,
    pub color: Option<String>,
    pub is_archived: Option<bool>,
}

fn validate_kind(kind: &str) -> Result<String, AppError> {
    let normalized = kind.trim().to_ascii_lowercase();
    if matches!(normalized.as_str(), "expense" | "income" | "transfer") {
        Ok(normalized)
    } else {
        Err(AppError::BadRequest(
            "kind must be one of: expense, income, transfer.".to_string(),
        ))
    }
}

async fn ensure_bucket_owned(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user_id: Uuid,
    bucket_id: Uuid,
) -> Result<(), AppError> {
    let exists: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM budget_buckets WHERE id = $1 AND user_id = $2")
            .bind(bucket_id)
            .bind(user_id)
            .fetch_optional(&mut **tx)
            .await?;
    if exists.is_none() {
        return Err(AppError::BadRequest(
            "Selected budget bucket was not found.".to_string(),
        ));
    }
    Ok(())
}

async fn fetch_category_by_id(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user_id: Uuid,
    id: Uuid,
) -> Result<CategoryResponse, AppError> {
    sqlx::query_as::<_, CategoryResponse>(
        r#"
        SELECT c.id, c.bucket_id, b.name AS bucket_name, c.name, c.kind,
               c.icon, c.color, c.is_system, c.is_archived, c.created_at
        FROM categories c
        LEFT JOIN budget_buckets b ON b.id = c.bucket_id
        WHERE c.id = $1 AND c.user_id = $2
        "#,
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| AppError::NotFound("Category not found.".to_string()))
}

pub async fn query_categories_and_buckets(
    db: &sqlx::PgPool,
    user_id: Uuid,
    include_archived: bool,
) -> Result<ListCategoriesResponse, AppError> {
    let categories = sqlx::query_as::<_, CategoryResponse>(
        r#"
        SELECT c.id, c.bucket_id, b.name AS bucket_name, c.name, c.kind,
               c.icon, c.color, c.is_system, c.is_archived, c.created_at
        FROM categories c
        LEFT JOIN budget_buckets b ON b.id = c.bucket_id
        WHERE c.user_id = $1
          AND ($2 = true OR c.is_archived = false)
        ORDER BY c.is_archived ASC, c.is_system DESC, c.name ASC
        "#,
    )
    .bind(user_id)
    .bind(include_archived)
    .fetch_all(db)
    .await?;

    let buckets = sqlx::query_as::<_, BudgetBucketSummary>(
        r#"
        SELECT id, name, slug, target_percentage_bps, color, sort_order
        FROM budget_buckets
        WHERE user_id = $1
        ORDER BY sort_order ASC, name ASC
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    Ok(ListCategoriesResponse { categories, buckets })
}

#[utoipa::path(
    get,
    path = "/api/v1/categories",
    tag = "Categories",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(ListCategoriesQuery),
    responses(
        (status = 200, description = "List user categories and budget buckets", body = ListCategoriesResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_categories(
    State(state): State<AppState>,
    auth: AuthContext,
    Query(query): Query<ListCategoriesQuery>,
) -> Result<Json<ListCategoriesResponse>, AppError> {
    auth.require_any_scope(&["read:budget", "read:transactions"])?;
    let res = query_categories_and_buckets(&state.db, auth.user_id, query.include_archived).await?;
    Ok(Json(res))
}

#[utoipa::path(
    post,
    path = "/api/v1/categories",
    tag = "Categories",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    request_body = CreateCategoryRequest,
    responses(
        (status = 201, description = "Category created", body = CategoryResponse),
        (status = 400, description = "Invalid category input", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails)
    )
)]
pub async fn create_category(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateCategoryRequest>,
) -> Result<(StatusCode, Json<CategoryResponse>), AppError> {
    auth.require_scope("write:budget")?;

    let name = req.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::BadRequest(
            "Category name is required.".to_string(),
        ));
    }
    let kind = validate_kind(&req.kind)?;
    let icon = req
        .icon
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let color = req
        .color
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let mut tx = state.db.begin().await?;
    if let Some(bucket_id) = req.bucket_id {
        ensure_bucket_owned(&mut tx, auth.user_id, bucket_id).await?;
    }

    let id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO categories (user_id, bucket_id, name, kind, icon, color, is_system)
        VALUES ($1, $2, $3, $4, $5, $6, false)
        RETURNING id
        "#,
    )
    .bind(auth.user_id)
    .bind(req.bucket_id)
    .bind(&name)
    .bind(&kind)
    .bind(&icon)
    .bind(&color)
    .fetch_one(&mut *tx)
    .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'category.created', 'category', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(id)
    .bind(serde_json::json!({
        "name": name,
        "kind": kind,
        "bucket_id": req.bucket_id,
    }))
    .execute(&mut *tx)
    .await?;

    let created = fetch_category_by_id(&mut tx, auth.user_id, id).await?;
    tx.commit().await?;

    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(
    patch,
    path = "/api/v1/categories/{id}",
    tag = "Categories",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Category ID")),
    request_body = UpdateCategoryRequest,
    responses(
        (status = 200, description = "Category updated", body = CategoryResponse),
        (status = 400, description = "Invalid category update", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Category not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn update_category(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateCategoryRequest>,
) -> Result<Json<CategoryResponse>, AppError> {
    auth.require_scope("write:budget")?;

    let mut tx = state.db.begin().await?;
    let existing = fetch_category_by_id(&mut tx, auth.user_id, id).await?;

    let next_name = match req.name {
        Some(n) => {
            let trimmed = n.trim().to_string();
            if trimmed.is_empty() {
                return Err(AppError::BadRequest(
                    "Category name cannot be empty.".to_string(),
                ));
            }
            trimmed
        }
        None => existing.name,
    };

    let next_kind = match req.kind {
        Some(ref k) => validate_kind(k)?,
        None => existing.kind,
    };

    let next_bucket_id = if req.clear_bucket {
        None
    } else if let Some(b_id) = req.bucket_id {
        ensure_bucket_owned(&mut tx, auth.user_id, b_id).await?;
        Some(b_id)
    } else {
        existing.bucket_id
    };

    let next_icon = match req.icon {
        Some(i) => {
            let t = i.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        }
        None => existing.icon,
    };

    let next_color = match req.color {
        Some(c) => {
            let t = c.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        }
        None => existing.color,
    };

    let next_archived = req.is_archived.unwrap_or(existing.is_archived);

    sqlx::query(
        r#"
        UPDATE categories
        SET name = $1,
            bucket_id = $2,
            kind = $3,
            icon = $4,
            color = $5,
            is_archived = $6
        WHERE id = $7 AND user_id = $8
        "#,
    )
    .bind(&next_name)
    .bind(next_bucket_id)
    .bind(&next_kind)
    .bind(&next_icon)
    .bind(&next_color)
    .bind(next_archived)
    .bind(id)
    .bind(auth.user_id)
    .execute(&mut *tx)
    .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'category.updated', 'category', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(id)
    .bind(serde_json::json!({
        "name": next_name,
        "kind": next_kind,
        "bucket_id": next_bucket_id,
        "is_archived": next_archived,
    }))
    .execute(&mut *tx)
    .await?;

    let updated = fetch_category_by_id(&mut tx, auth.user_id, id).await?;
    tx.commit().await?;

    Ok(Json(updated))
}

#[utoipa::path(
    delete,
    path = "/api/v1/categories/{id}",
    tag = "Categories",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Category ID")),
    responses(
        (status = 204, description = "Category deleted"),
        (status = 400, description = "System categories cannot be deleted", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Category not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn delete_category(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    auth.require_scope("write:budget")?;

    let mut tx = state.db.begin().await?;
    let existing = fetch_category_by_id(&mut tx, auth.user_id, id).await?;
    if existing.is_system {
        return Err(AppError::BadRequest(
            "System categories cannot be deleted; archive them instead.".to_string(),
        ));
    }

    // Rules that only assigned this category would keep matching and block the rules below them
    sqlx::query(
        r#"
        UPDATE categorization_rules
        SET is_active = false
        WHERE target_category_id = $1
          AND user_id = $2
          AND (target_kind IS NULL OR target_kind IN ('expense', 'income'))
        "#,
    )
    .bind(id)
    .bind(auth.user_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query("DELETE FROM categories WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'category.deleted', 'category', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(id)
    .bind(serde_json::json!({ "name": existing.name }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
