use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::{AppState, AuthContext},
    error::AppError,
    services::categorization::{
        CategorizationRunSummary, RuleConditions, apply_rule_to_existing_transactions,
        is_rule_degraded, run_categorization_for_user,
    },
};

#[derive(Debug, Serialize, ToSchema)]
pub struct CategorizationRuleResponse {
    pub id: Uuid,
    pub name: String,
    pub source: String,
    pub priority: i32,
    pub is_active: bool,
    pub conditions: RuleConditions,
    pub target_category_id: Option<Uuid>,
    pub target_category_name: Option<String>,
    pub target_category_color: Option<String>,
    pub target_kind: Option<String>,
    pub confidence_score: f32,
    pub hit_count: i32,
    pub override_count: i32,
    pub is_degraded: bool,
    pub last_matched_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct RuleDbRow {
    id: Uuid,
    name: String,
    source: String,
    priority: i32,
    is_active: bool,
    conditions: serde_json::Value,
    target_category_id: Option<Uuid>,
    target_category_name: Option<String>,
    target_category_color: Option<String>,
    target_kind: Option<String>,
    confidence_score: f32,
    hit_count: i32,
    override_count: i32,
    last_matched_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

impl From<RuleDbRow> for CategorizationRuleResponse {
    fn from(r: RuleDbRow) -> Self {
        let conditions = serde_json::from_value::<RuleConditions>(r.conditions).unwrap_or_default();
        let degraded = is_rule_degraded(r.hit_count, r.override_count);
        Self {
            id: r.id,
            name: r.name,
            source: r.source,
            priority: r.priority,
            is_active: r.is_active,
            conditions,
            target_category_id: r.target_category_id,
            target_category_name: r.target_category_name,
            target_category_color: r.target_category_color,
            target_kind: r.target_kind,
            confidence_score: r.confidence_score,
            hit_count: r.hit_count,
            override_count: r.override_count,
            is_degraded: degraded,
            last_matched_at: r.last_matched_at,
            created_at: r.created_at,
        }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateRuleRequest {
    pub name: String,
    pub priority: Option<i32>,
    #[serde(default = "default_true")]
    pub is_active: bool,
    pub conditions: RuleConditions,
    pub target_category_id: Option<Uuid>,
    pub target_kind: Option<String>,
    #[serde(default)]
    pub apply_to_existing: bool,
    pub source_transaction_id: Option<Uuid>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateRuleRequest {
    pub name: Option<String>,
    pub priority: Option<i32>,
    pub is_active: Option<bool>,
    pub conditions: Option<RuleConditions>,
    pub target_category_id: Option<Uuid>,
    #[serde(default)]
    pub clear_target_category: bool,
    pub target_kind: Option<String>,
    #[serde(default)]
    pub clear_target_kind: bool,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct CreateRuleResponse {
    pub rule: CategorizationRuleResponse,
    pub backfill: Option<CategorizationRunSummary>,
}

fn validate_target_kind(kind: Option<&str>) -> Result<Option<String>, AppError> {
    match kind.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(k) => {
            let lower = k.to_ascii_lowercase();
            if matches!(lower.as_str(), "expense" | "income" | "transfer" | "ignored") {
                Ok(Some(lower))
            } else {
                Err(AppError::BadRequest(
                    "target_kind must be one of: expense, income, transfer, ignored.".to_string(),
                ))
            }
        }
    }
}

async fn ensure_category_owned(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user_id: Uuid,
    category_id: Uuid,
) -> Result<(), AppError> {
    let exists: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM categories WHERE id = $1 AND user_id = $2")
            .bind(category_id)
            .bind(user_id)
            .fetch_optional(&mut **tx)
            .await?;
    if exists.is_none() {
        return Err(AppError::BadRequest(
            "Target category was not found.".to_string(),
        ));
    }
    Ok(())
}

async fn fetch_rule_by_id(
    db: &PgPool,
    user_id: Uuid,
    id: Uuid,
) -> Result<CategorizationRuleResponse, AppError> {
    let row = sqlx::query_as::<_, RuleDbRow>(
        r#"
        SELECT r.id, r.name, r.source, r.priority, r.is_active, r.conditions,
               r.target_category_id, c.name AS target_category_name, c.color AS target_category_color,
               r.target_kind, r.confidence_score, r.hit_count, r.override_count,
               r.last_matched_at, r.created_at
        FROM categorization_rules r
        LEFT JOIN categories c ON c.id = r.target_category_id
        WHERE r.id = $1 AND r.user_id = $2
        "#,
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| AppError::NotFound("Categorization rule not found.".to_string()))?;

    Ok(row.into())
}

pub async fn query_rules(
    db: &PgPool,
    user_id: Uuid,
) -> Result<Vec<CategorizationRuleResponse>, AppError> {
    let rows = sqlx::query_as::<_, RuleDbRow>(
        r#"
        SELECT r.id, r.name, r.source, r.priority, r.is_active, r.conditions,
               r.target_category_id, c.name AS target_category_name, c.color AS target_category_color,
               r.target_kind, r.confidence_score, r.hit_count, r.override_count,
               r.last_matched_at, r.created_at
        FROM categorization_rules r
        LEFT JOIN categories c ON c.id = r.target_category_id
        WHERE r.user_id = $1
        ORDER BY r.priority ASC, r.created_at ASC
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    Ok(rows.into_iter().map(Into::into).collect())
}

#[utoipa::path(
    get,
    path = "/api/v1/categorization-rules",
    tag = "Categorization Rules",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    responses(
        (status = 200, description = "List categorization rules ordered by priority", body = Vec<CategorizationRuleResponse>),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_rules(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<Vec<CategorizationRuleResponse>>, AppError> {
    auth.require_any_scope(&["read:transactions", "read:budget"])?;
    let rules = query_rules(&state.db, auth.user_id).await?;
    Ok(Json(rules))
}

const MAX_RULES_PER_USER: i64 = 1000;

pub async fn create_rule_for_user(
    db: &PgPool,
    auth: &AuthContext,
    req: CreateRuleRequest,
) -> Result<CreateRuleResponse, AppError> {
    let name = req.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::BadRequest("Rule name is required.".to_string()));
    }

    let conditions = req.conditions.normalized();
    conditions.validate()?;

    let target_kind = validate_target_kind(req.target_kind.as_deref())?;
    if req.target_category_id.is_none() && target_kind.is_none() {
        return Err(AppError::BadRequest(
            "Rule must specify target_category_id or target_kind.".to_string(),
        ));
    }

    let priority = req.priority.unwrap_or(100);
    let conditions_json = serde_json::to_value(&conditions)
        .map_err(|e| AppError::Internal(format!("Failed to serialize conditions: {e}")))?;

    let mut tx = db.begin().await?;
    let rule_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM categorization_rules WHERE user_id = $1")
            .bind(auth.user_id)
            .fetch_one(&mut *tx)
            .await?;
    if rule_count >= MAX_RULES_PER_USER {
        return Err(AppError::BadRequest(format!(
            "You can have at most {MAX_RULES_PER_USER} rules. Delete unused rules first."
        )));
    }
    if let Some(cat_id) = req.target_category_id {
        ensure_category_owned(&mut tx, auth.user_id, cat_id).await?;
    }

    let rule_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO categorization_rules (
            user_id, name, source, priority, is_active, conditions,
            target_category_id, target_kind, confidence_score
        )
        VALUES ($1, $2, 'user', $3, $4, $5, $6, $7, 1.0)
        RETURNING id
        "#,
    )
    .bind(auth.user_id)
    .bind(&name)
    .bind(priority)
    .bind(req.is_active)
    .bind(&conditions_json)
    .bind(req.target_category_id)
    .bind(&target_kind)
    .fetch_one(&mut *tx)
    .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'categorization_rule.created', 'categorization_rule', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(rule_id)
    .bind(serde_json::json!({
        "name": name,
        "priority": priority,
        "target_category_id": req.target_category_id,
        "target_kind": target_kind,
        "conditions": conditions,
    }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let backfill = if req.apply_to_existing {
        let summary = apply_rule_to_existing_transactions(db, auth.user_id, rule_id).await?;
        if let Some(source_tx_id) = req.source_transaction_id {
            let matched_for_rule: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM transactions WHERE user_id = $1 AND matched_rule_id = $2",
            )
            .bind(auth.user_id)
            .bind(rule_id)
            .fetch_one(db)
            .await?;

            let _ = sqlx::query(
                r#"
                UPDATE categorization_feedback
                SET applied_to_similar_count = $1
                WHERE id = (
                    SELECT id
                    FROM categorization_feedback
                    WHERE user_id = $2 AND transaction_id = $3
                    ORDER BY created_at DESC
                    LIMIT 1
                )
                "#,
            )
            .bind(matched_for_rule as i32)
            .bind(auth.user_id)
            .bind(source_tx_id)
            .execute(db)
            .await;
        }
        Some(summary)
    } else {
        None
    };

    let rule = fetch_rule_by_id(db, auth.user_id, rule_id).await?;
    Ok(CreateRuleResponse { rule, backfill })
}

#[utoipa::path(
    post,
    path = "/api/v1/categorization-rules",
    tag = "Categorization Rules",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    request_body = CreateRuleRequest,
    responses(
        (status = 201, description = "Categorization rule created", body = CreateRuleResponse),
        (status = 400, description = "Invalid rule definition", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails)
    )
)]
pub async fn create_rule(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateRuleRequest>,
) -> Result<(StatusCode, Json<CreateRuleResponse>), AppError> {
    auth.require_scope("write:transactions")?;
    let res = create_rule_for_user(&state.db, &auth, req).await?;
    crate::services::webhooks::dispatch_webhook_event(
        state,
        auth.user_id,
        "rule.created",
        serde_json::json!({
            "rule_id": res.rule.id,
            "name": res.rule.name,
            "target_category_id": res.rule.target_category_id,
            "target_kind": res.rule.target_kind,
            "matched_count": res.backfill.as_ref().map(|b| b.rule_matched_count).unwrap_or(0),
        }),
    );
    Ok((StatusCode::CREATED, Json(res)))
}

#[utoipa::path(
    patch,
    path = "/api/v1/categorization-rules/{id}",
    tag = "Categorization Rules",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Rule ID")),
    request_body = UpdateRuleRequest,
    responses(
        (status = 200, description = "Categorization rule updated", body = CategorizationRuleResponse),
        (status = 400, description = "Invalid rule update", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Rule not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn update_rule(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateRuleRequest>,
) -> Result<Json<CategorizationRuleResponse>, AppError> {
    auth.require_scope("write:transactions")?;

    let existing = fetch_rule_by_id(&state.db, auth.user_id, id).await?;

    let next_name = match req.name {
        Some(n) => {
            let trimmed = n.trim().to_string();
            if trimmed.is_empty() {
                return Err(AppError::BadRequest(
                    "Rule name cannot be empty.".to_string(),
                ));
            }
            trimmed
        }
        None => existing.name,
    };

    let next_conditions = match req.conditions {
        Some(c) => {
            let norm = c.normalized();
            norm.validate()?;
            norm
        }
        None => existing.conditions,
    };

    let next_target_kind = if req.clear_target_kind {
        None
    } else if req.target_kind.is_some() {
        validate_target_kind(req.target_kind.as_deref())?
    } else {
        existing.target_kind
    };

    let mut tx = state.db.begin().await?;
    let next_target_category_id = if req.clear_target_category {
        None
    } else if let Some(cat_id) = req.target_category_id {
        ensure_category_owned(&mut tx, auth.user_id, cat_id).await?;
        Some(cat_id)
    } else {
        existing.target_category_id
    };

    if next_target_category_id.is_none() && next_target_kind.is_none() {
        return Err(AppError::BadRequest(
            "Rule must keep either target_category_id or target_kind.".to_string(),
        ));
    }

    let next_priority = req.priority.unwrap_or(existing.priority);
    let next_is_active = req.is_active.unwrap_or(existing.is_active);
    let conditions_json = serde_json::to_value(&next_conditions)
        .map_err(|e| AppError::Internal(format!("Failed to serialize conditions: {e}")))?;

    sqlx::query(
        r#"
        UPDATE categorization_rules
        SET name = $1,
            priority = $2,
            is_active = $3,
            conditions = $4,
            target_category_id = $5,
            target_kind = $6
        WHERE id = $7 AND user_id = $8
        "#,
    )
    .bind(&next_name)
    .bind(next_priority)
    .bind(next_is_active)
    .bind(&conditions_json)
    .bind(next_target_category_id)
    .bind(&next_target_kind)
    .bind(id)
    .bind(auth.user_id)
    .execute(&mut *tx)
    .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'categorization_rule.updated', 'categorization_rule', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(id)
    .bind(serde_json::json!({
        "name": next_name,
        "priority": next_priority,
        "is_active": next_is_active,
        "target_category_id": next_target_category_id,
        "target_kind": next_target_kind,
    }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    let updated = fetch_rule_by_id(&state.db, auth.user_id, id).await?;
    Ok(Json(updated))
}

#[utoipa::path(
    delete,
    path = "/api/v1/categorization-rules/{id}",
    tag = "Categorization Rules",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Rule ID")),
    responses(
        (status = 204, description = "Categorization rule deleted"),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Rule not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn delete_rule(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    auth.require_scope("write:transactions")?;

    let mut tx = state.db.begin().await?;
    let existing = sqlx::query_scalar::<_, String>(
        "SELECT name FROM categorization_rules WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(auth.user_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound("Categorization rule not found.".to_string()))?;

    sqlx::query("DELETE FROM categorization_rules WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'categorization_rule.deleted', 'categorization_rule', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(id)
    .bind(serde_json::json!({ "name": existing }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[utoipa::path(
    post,
    path = "/api/v1/categorization-rules/apply",
    tag = "Categorization Rules",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    responses(
        (status = 200, description = "Re-ran transfer pairing, rules, and local learning across unlocked transactions", body = CategorizationRunSummary),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn apply_categorization(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<CategorizationRunSummary>, AppError> {
    auth.require_scope("write:transactions")?;

    let summary = run_categorization_for_user(&state.db, auth.user_id).await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'categorization.applied', 'categorization', NULL, $4)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(serde_json::to_value(&summary).unwrap_or_default())
    .execute(&state.db)
    .await?;

    Ok(Json(summary))
}
