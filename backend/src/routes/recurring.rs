use std::collections::HashMap;

use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::{
    auth::{AppState, AuthContext},
    error::AppError,
    services::budget::{
        compute_budget_cycle, ensure_active_plan, evaluate_recurring_items_for_period,
    },
};

#[derive(Debug, Deserialize, IntoParams)]
pub struct ListRecurringQuery {
    #[serde(default)]
    pub include_inactive: bool,
    pub period_date: Option<NaiveDate>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct RecurringItemResponse {
    pub id: Uuid,
    pub name: String,
    pub kind: String,
    pub expected_amount_minor: i64,
    pub currency: String,
    pub expected_base_amount_minor: i64,
    pub frequency: String,
    pub due_day: Option<i16>,
    pub next_due_date: Option<NaiveDate>,
    pub category_id: Option<Uuid>,
    pub category_name: Option<String>,
    pub match_rule_id: Option<Uuid>,
    pub match_rule_name: Option<String>,
    pub is_active: bool,
    pub due_in_period: bool,
    pub occurrence_date: Option<NaiveDate>,
    pub is_paid_in_period: bool,
    pub matched_transaction_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ListRecurringItemsResponse {
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub items: Vec<RecurringItemResponse>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct CreateRecurringItemRequest {
    pub name: String,
    #[serde(default = "default_recurring_kind")]
    pub kind: String,
    pub expected_amount_minor: i64,
    pub currency: Option<String>,
    #[serde(default = "default_frequency")]
    pub frequency: String,
    pub due_day: Option<i16>,
    pub next_due_date: Option<NaiveDate>,
    pub category_id: Option<Uuid>,
    pub match_rule_id: Option<Uuid>,
    #[serde(default = "default_active")]
    pub is_active: bool,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateRecurringItemRequest {
    pub name: Option<String>,
    pub kind: Option<String>,
    pub expected_amount_minor: Option<i64>,
    pub currency: Option<String>,
    pub frequency: Option<String>,
    pub due_day: Option<i16>,
    #[serde(default)]
    pub clear_due_day: bool,
    pub next_due_date: Option<NaiveDate>,
    #[serde(default)]
    pub clear_next_due_date: bool,
    pub category_id: Option<Uuid>,
    #[serde(default)]
    pub clear_category: bool,
    pub match_rule_id: Option<Uuid>,
    #[serde(default)]
    pub clear_match_rule: bool,
    pub is_active: Option<bool>,
}

#[derive(sqlx::FromRow)]
struct RecurringMetaRow {
    id: Uuid,
    category_name: Option<String>,
    match_rule_name: Option<String>,
    created_at: DateTime<Utc>,
}

fn default_recurring_kind() -> String {
    "bill".to_string()
}

fn default_frequency() -> String {
    "monthly".to_string()
}

fn default_active() -> bool {
    true
}

fn validate_kind(kind: &str) -> Result<String, AppError> {
    let norm = kind.trim().to_ascii_lowercase();
    if matches!(
        norm.as_str(),
        "bill" | "subscription" | "income" | "savings_transfer"
    ) {
        Ok(norm)
    } else {
        Err(AppError::BadRequest(
            "kind must be one of: bill, subscription, income, savings_transfer.".to_string(),
        ))
    }
}

fn validate_frequency(freq: &str) -> Result<String, AppError> {
    let norm = freq.trim().to_ascii_lowercase();
    if matches!(norm.as_str(), "monthly" | "quarterly" | "yearly") {
        Ok(norm)
    } else {
        Err(AppError::BadRequest(
            "frequency must be one of: monthly, quarterly, yearly.".to_string(),
        ))
    }
}

fn validate_currency(code: &str) -> Result<String, AppError> {
    let norm = code.trim().to_ascii_uppercase();
    if norm.len() == 3 && norm.bytes().all(|b| b.is_ascii_uppercase()) {
        Ok(norm)
    } else {
        Err(AppError::BadRequest(
            "currency must be a 3-letter ISO 4217 currency code.".to_string(),
        ))
    }
}

async fn validate_owned_refs(
    db: &PgPool,
    user_id: Uuid,
    category_id: Option<Uuid>,
    match_rule_id: Option<Uuid>,
) -> Result<(), AppError> {
    if let Some(cat_id) = category_id {
        let exists: Option<Uuid> =
            sqlx::query_scalar("SELECT id FROM categories WHERE id = $1 AND user_id = $2")
                .bind(cat_id)
                .bind(user_id)
                .fetch_optional(db)
                .await?;
        if exists.is_none() {
            return Err(AppError::BadRequest(
                "Selected category was not found.".to_string(),
            ));
        }
    }

    if let Some(rule_id) = match_rule_id {
        let exists: Option<Uuid> =
            sqlx::query_scalar("SELECT id FROM categorization_rules WHERE id = $1 AND user_id = $2")
                .bind(rule_id)
                .bind(user_id)
                .fetch_optional(db)
                .await?;
        if exists.is_none() {
            return Err(AppError::BadRequest(
                "Selected categorization rule was not found.".to_string(),
            ));
        }
    }

    Ok(())
}

pub async fn query_recurring_items(
    db: &PgPool,
    user_id: Uuid,
    base_currency: &str,
    period_date: Option<NaiveDate>,
    include_inactive: bool,
) -> Result<ListRecurringItemsResponse, AppError> {
    build_enriched_recurring_list(db, user_id, base_currency, period_date, include_inactive).await
}

async fn build_enriched_recurring_list(
    db: &PgPool,
    user_id: Uuid,
    base_currency: &str,
    period_date: Option<NaiveDate>,
    include_inactive: bool,
) -> Result<ListRecurringItemsResponse, AppError> {
    let today = Utc::now().date_naive();
    let plan = ensure_active_plan(db, user_id).await?;
    let cycle = compute_budget_cycle(
        period_date.unwrap_or(today),
        plan.cycle_start_day.clamp(1, 28) as u32,
        today,
    );

    let (items, expected_base_map, evaluations, _) = evaluate_recurring_items_for_period(
        db,
        user_id,
        base_currency,
        cycle.period_start,
        cycle.period_end,
    )
    .await?;

    let meta_rows = sqlx::query_as::<_, RecurringMetaRow>(
        r#"
        SELECT r.id,
               c.name AS category_name,
               cr.name AS match_rule_name,
               r.created_at
        FROM recurring_items r
        LEFT JOIN categories c ON c.id = r.category_id
        LEFT JOIN categorization_rules cr ON cr.id = r.match_rule_id
        WHERE r.user_id = $1
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;
    let meta_map: HashMap<Uuid, RecurringMetaRow> =
        meta_rows.into_iter().map(|m| (m.id, m)).collect();

    let mut responses = Vec::with_capacity(items.len());
    for item in items {
        if !include_inactive && !item.is_active {
            continue;
        }
        let eval = evaluations.get(&item.id);
        let meta = meta_map.get(&item.id);
        responses.push(RecurringItemResponse {
            id: item.id,
            name: item.name,
            kind: item.kind,
            expected_amount_minor: item.expected_amount_minor,
            currency: item.currency,
            expected_base_amount_minor: expected_base_map
                .get(&item.id)
                .copied()
                .unwrap_or(item.expected_amount_minor),
            frequency: item.frequency,
            due_day: item.due_day,
            next_due_date: item.next_due_date,
            category_id: item.category_id,
            category_name: meta.and_then(|m| m.category_name.clone()),
            match_rule_id: item.match_rule_id,
            match_rule_name: meta.and_then(|m| m.match_rule_name.clone()),
            is_active: item.is_active,
            due_in_period: eval.is_some_and(|e| e.due_in_period),
            occurrence_date: eval.and_then(|e| e.occurrence_date),
            is_paid_in_period: eval.is_some_and(|e| e.is_paid_in_period),
            matched_transaction_id: eval.and_then(|e| e.matched_transaction_id),
            created_at: meta.map(|m| m.created_at).unwrap_or_else(Utc::now),
        });
    }

    Ok(ListRecurringItemsResponse {
        period_start: cycle.period_start,
        period_end: cycle.period_end,
        items: responses,
    })
}

#[utoipa::path(
    get,
    path = "/api/v1/recurring-items",
    tag = "Recurring",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(ListRecurringQuery),
    responses(
        (status = 200, description = "List recurring items with paid/unpaid period status", body = ListRecurringItemsResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_recurring_items(
    State(state): State<AppState>,
    auth: AuthContext,
    Query(query): Query<ListRecurringQuery>,
) -> Result<Json<ListRecurringItemsResponse>, AppError> {
    auth.require_scope("read:budget")?;

    let list = build_enriched_recurring_list(
        &state.db,
        auth.user_id,
        &auth.base_currency,
        query.period_date,
        query.include_inactive,
    )
    .await?;

    Ok(Json(list))
}

#[utoipa::path(
    post,
    path = "/api/v1/recurring-items",
    tag = "Recurring",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    request_body = CreateRecurringItemRequest,
    responses(
        (status = 201, description = "Recurring item created", body = RecurringItemResponse),
        (status = 400, description = "Invalid recurring item input", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn create_recurring_item(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<CreateRecurringItemRequest>,
) -> Result<(StatusCode, Json<RecurringItemResponse>), AppError> {
    auth.require_scope("write:budget")?;

    let name = req.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::BadRequest(
            "Recurring item name is required.".to_string(),
        ));
    }
    let kind = validate_kind(&req.kind)?;
    if req.expected_amount_minor <= 0 {
        return Err(AppError::BadRequest(
            "expected_amount_minor must be > 0.".to_string(),
        ));
    }
    let currency = match req.currency {
        Some(ref c) => validate_currency(c)?,
        None => auth.base_currency.clone(),
    };
    let frequency = validate_frequency(&req.frequency)?;
    if let Some(day) = req.due_day
        && !(1..=31).contains(&day)
    {
        return Err(AppError::BadRequest(
            "due_day must be between 1 and 31.".to_string(),
        ));
    }

    validate_owned_refs(&state.db, auth.user_id, req.category_id, req.match_rule_id).await?;

    let mut tx = state.db.begin().await?;
    let id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO recurring_items (
            user_id, name, kind, expected_amount_minor, currency, frequency,
            due_day, next_due_date, category_id, match_rule_id, is_active
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        RETURNING id
        "#,
    )
    .bind(auth.user_id)
    .bind(&name)
    .bind(&kind)
    .bind(req.expected_amount_minor)
    .bind(&currency)
    .bind(&frequency)
    .bind(req.due_day)
    .bind(req.next_due_date)
    .bind(req.category_id)
    .bind(req.match_rule_id)
    .bind(req.is_active)
    .fetch_one(&mut *tx)
    .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'recurring_item.created', 'recurring_item', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(id)
    .bind(serde_json::json!({
        "name": name,
        "kind": kind,
        "expected_amount_minor": req.expected_amount_minor,
        "currency": currency,
        "frequency": frequency,
    }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let enriched =
        build_enriched_recurring_list(&state.db, auth.user_id, &auth.base_currency, None, true)
            .await?;
    let created = enriched
        .items
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| AppError::Internal("Created recurring item not found.".to_string()))?;

    Ok((StatusCode::CREATED, Json(created)))
}

#[utoipa::path(
    patch,
    path = "/api/v1/recurring-items/{id}",
    tag = "Recurring",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Recurring item ID")),
    request_body = UpdateRecurringItemRequest,
    responses(
        (status = 200, description = "Recurring item updated", body = RecurringItemResponse),
        (status = 400, description = "Invalid recurring item update", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Recurring item not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn update_recurring_item(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateRecurringItemRequest>,
) -> Result<Json<RecurringItemResponse>, AppError> {
    auth.require_scope("write:budget")?;

    #[derive(sqlx::FromRow)]
    struct ExistingRow {
        name: String,
        kind: String,
        expected_amount_minor: i64,
        currency: String,
        frequency: String,
        due_day: Option<i16>,
        next_due_date: Option<NaiveDate>,
        category_id: Option<Uuid>,
        match_rule_id: Option<Uuid>,
        is_active: bool,
    }

    let existing = sqlx::query_as::<_, ExistingRow>(
        r#"
        SELECT name, kind, expected_amount_minor, TRIM(currency) AS currency,
               frequency, due_day, next_due_date, category_id, match_rule_id, is_active
        FROM recurring_items
        WHERE id = $1 AND user_id = $2
        "#,
    )
    .bind(id)
    .bind(auth.user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("Recurring item not found.".to_string()))?;

    let next_name = match req.name {
        Some(n) => {
            let trimmed = n.trim().to_string();
            if trimmed.is_empty() {
                return Err(AppError::BadRequest(
                    "Recurring item name cannot be empty.".to_string(),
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
    let next_amount = match req.expected_amount_minor {
        Some(amt) => {
            if amt <= 0 {
                return Err(AppError::BadRequest(
                    "expected_amount_minor must be > 0.".to_string(),
                ));
            }
            amt
        }
        None => existing.expected_amount_minor,
    };
    let next_currency = match req.currency {
        Some(ref c) => validate_currency(c)?,
        None => existing.currency,
    };
    let next_frequency = match req.frequency {
        Some(ref f) => validate_frequency(f)?,
        None => existing.frequency,
    };
    let next_due_day = if req.clear_due_day {
        None
    } else if let Some(day) = req.due_day {
        if !(1..=31).contains(&day) {
            return Err(AppError::BadRequest(
                "due_day must be between 1 and 31.".to_string(),
            ));
        }
        Some(day)
    } else {
        existing.due_day
    };
    let next_due_date = if req.clear_next_due_date {
        None
    } else {
        req.next_due_date.or(existing.next_due_date)
    };
    let next_category_id = if req.clear_category {
        None
    } else {
        req.category_id.or(existing.category_id)
    };
    let next_match_rule_id = if req.clear_match_rule {
        None
    } else {
        req.match_rule_id.or(existing.match_rule_id)
    };
    let next_active = req.is_active.unwrap_or(existing.is_active);

    validate_owned_refs(&state.db, auth.user_id, next_category_id, next_match_rule_id).await?;

    let mut tx = state.db.begin().await?;
    sqlx::query(
        r#"
        UPDATE recurring_items
        SET name = $1,
            kind = $2,
            expected_amount_minor = $3,
            currency = $4,
            frequency = $5,
            due_day = $6,
            next_due_date = $7,
            category_id = $8,
            match_rule_id = $9,
            is_active = $10
        WHERE id = $11 AND user_id = $12
        "#,
    )
    .bind(&next_name)
    .bind(&next_kind)
    .bind(next_amount)
    .bind(&next_currency)
    .bind(&next_frequency)
    .bind(next_due_day)
    .bind(next_due_date)
    .bind(next_category_id)
    .bind(next_match_rule_id)
    .bind(next_active)
    .bind(id)
    .bind(auth.user_id)
    .execute(&mut *tx)
    .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'recurring_item.updated', 'recurring_item', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(id)
    .bind(serde_json::json!({
        "name": next_name,
        "kind": next_kind,
        "expected_amount_minor": next_amount,
        "currency": next_currency,
        "frequency": next_frequency,
        "is_active": next_active,
    }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let enriched =
        build_enriched_recurring_list(&state.db, auth.user_id, &auth.base_currency, None, true)
            .await?;
    let updated = enriched
        .items
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| AppError::NotFound("Recurring item not found.".to_string()))?;

    Ok(Json(updated))
}

#[utoipa::path(
    delete,
    path = "/api/v1/recurring-items/{id}",
    tag = "Recurring",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Recurring item ID")),
    responses(
        (status = 204, description = "Recurring item deleted"),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Recurring item not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn delete_recurring_item(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, AppError> {
    auth.require_scope("write:budget")?;

    let mut tx = state.db.begin().await?;
    let deleted_name: Option<String> = sqlx::query_scalar(
        "DELETE FROM recurring_items WHERE id = $1 AND user_id = $2 RETURNING name",
    )
    .bind(id)
    .bind(auth.user_id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(name) = deleted_name else {
        return Err(AppError::NotFound("Recurring item not found.".to_string()));
    };

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'recurring_item.deleted', 'recurring_item', $4, $5)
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
