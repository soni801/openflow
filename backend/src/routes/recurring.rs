use std::collections::HashMap;

use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use chrono::{DateTime, Datelike, Duration, Months, NaiveDate, Utc};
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

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RecurringSuggestion {
    pub key: String,
    pub name: String,
    pub kind: String,
    pub expected_amount_minor: i64,
    pub currency: String,
    pub frequency: String,
    pub due_day: Option<i16>,
    /// Set for quarterly and yearly items, which cannot be scheduled by `due_day` alone.
    pub next_due_date: Option<NaiveDate>,
    pub category_id: Option<Uuid>,
    pub category_name: Option<String>,
    pub occurrence_count: usize,
    pub last_booking_date: NaiveDate,
    pub confidence: f32,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct SuggestionTxInput {
    pub booking_date: NaiveDate,
    pub amount_minor: i64,
    pub currency: String,
    pub merchant_normalized: Option<String>,
    pub merchant_raw: Option<String>,
    pub remittance_info: Option<String>,
    pub category_id: Option<Uuid>,
    pub category_name: Option<String>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ExistingRecurringPattern {
    pub name: String,
    pub category_id: Option<Uuid>,
    pub expected_amount_minor: i64,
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

fn require_anchor_date(
    frequency: &str,
    next_due_date: Option<NaiveDate>,
) -> Result<(), AppError> {
    if frequency != "monthly" && next_due_date.is_none() {
        return Err(AppError::BadRequest(
            "Quarterly and yearly items need a next due date (next_due_date).".to_string(),
        ));
    }
    Ok(())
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
    require_anchor_date(&frequency, req.next_due_date)?;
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
    if req.frequency.is_some() || req.clear_next_due_date {
        require_anchor_date(&next_frequency, next_due_date)?;
    }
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

fn extract_merchant_key_and_name(tx: &SuggestionTxInput) -> Option<(String, String)> {
    let raw = [
        tx.merchant_normalized.as_deref(),
        tx.merchant_raw.as_deref(),
        tx.remittance_info.as_deref(),
    ]
    .into_iter()
    .flatten()
    .map(str::trim)
    .find(|s| !s.is_empty())?;

    let key = raw.to_lowercase();
    if key.chars().count() < 3 {
        return None;
    }

    Some((key, raw.to_string()))
}

fn median_i64(sorted: &[i64]) -> i64 {
    let len = sorted.len();
    if len % 2 == 1 {
        sorted[len / 2]
    } else {
        (sorted[len / 2 - 1] + sorted[len / 2]) / 2
    }
}

fn classify_frequency(median_gap_days: i64) -> Option<&'static str> {
    match median_gap_days {
        25..=35 => Some("monthly"),
        80..=100 => Some("quarterly"),
        350..=380 => Some("yearly"),
        _ => None,
    }
}

fn matches_existing_pattern(
    key: &str,
    expected_amount_minor: i64,
    category_id: Option<Uuid>,
    existing: &[ExistingRecurringPattern],
) -> bool {
    existing.iter().any(|ex| {
        let ex_norm = ex.name.trim().to_lowercase();
        let name_match = !ex_norm.is_empty() && (key.contains(&ex_norm) || ex_norm.contains(key));
        let cat_amount_match = matches!((category_id, ex.category_id), (Some(c1), Some(c2)) if c1 == c2)
            && {
                let ex_amt = ex.expected_amount_minor.abs();
                ex_amt > 0 && (expected_amount_minor - ex_amt).abs() * 4 <= ex_amt
            };
        name_match || cat_amount_match
    })
}

fn infer_suggestion_kind(
    median_signed_amount: i64,
    expected_amount_minor: i64,
    category_name: Option<&str>,
) -> &'static str {
    if median_signed_amount > 0 {
        return "income";
    }
    let category_indicates_sub = category_name.is_some_and(|name| {
        let lower = name.to_lowercase();
        lower.contains("sub")
            || lower.contains("stream")
            || lower.contains("abonn")
            || lower.contains("software")
    });
    if expected_amount_minor <= 50_000 || category_indicates_sub {
        "subscription"
    } else {
        "bill"
    }
}

/// Detect likely recurring transactions from recent booked history, excluding patterns
/// already covered by existing active recurring items.
pub fn detect_recurring_suggestions(
    txs: &[SuggestionTxInput],
    existing: &[ExistingRecurringPattern],
) -> Vec<RecurringSuggestion> {
    let mut groups: HashMap<String, Vec<(&SuggestionTxInput, String)>> = HashMap::new();
    for tx in txs {
        if let Some((key, display_name)) = extract_merchant_key_and_name(tx) {
            groups.entry(key).or_default().push((tx, display_name));
        }
    }

    let mut suggestions = Vec::new();
    for (key, mut items) in groups {
        if items.len() < 2 {
            continue;
        }
        items.sort_by_key(|(tx, _)| tx.booking_date);

        let mut gaps: Vec<i64> = items
            .windows(2)
            .map(|w| {
                w[1].0
                    .booking_date
                    .signed_duration_since(w[0].0.booking_date)
                    .num_days()
            })
            .collect();
        gaps.sort_unstable();
        let Some(frequency) = classify_frequency(median_i64(&gaps)) else {
            continue;
        };

        let mut abs_amounts: Vec<i64> = items.iter().map(|(tx, _)| tx.amount_minor.abs()).collect();
        abs_amounts.sort_unstable();
        let expected_amount_minor = median_i64(&abs_amounts);
        if expected_amount_minor <= 0 {
            continue;
        }

        let tolerance = ((expected_amount_minor as f64) * 0.25).round() as i64;
        let max_diff = tolerance.max(2_000);
        let within_tolerance = abs_amounts
            .iter()
            .filter(|&&amt| (amt - expected_amount_minor).abs() <= max_diff)
            .count();
        if within_tolerance * 4 < items.len() * 3 {
            continue;
        }

        let (category_id, category_name) = items
            .iter()
            .rev()
            .find_map(|(tx, _)| {
                tx.category_id
                    .map(|id| (Some(id), tx.category_name.clone()))
            })
            .unwrap_or((None, None));

        if matches_existing_pattern(&key, expected_amount_minor, category_id, existing) {
            continue;
        }

        let mut signed_amounts: Vec<i64> = items.iter().map(|(tx, _)| tx.amount_minor).collect();
        signed_amounts.sort_unstable();
        let median_signed = median_i64(&signed_amounts);
        let kind = infer_suggestion_kind(
            median_signed,
            expected_amount_minor,
            category_name.as_deref(),
        );

        let mut days: Vec<i64> = items
            .iter()
            .map(|(tx, _)| tx.booking_date.day() as i64)
            .collect();
        days.sort_unstable();
        let due_day = Some(median_i64(&days).clamp(1, 31) as i16);

        // Without an anchor date there is no telling which months a non-monthly item is due in
        let step_months = match frequency {
            "quarterly" => Some(3),
            "yearly" => Some(12),
            _ => None,
        };
        let next_due_date = step_months.and_then(|months| {
            let (last_tx, _) = items.last()?;
            last_tx.booking_date.checked_add_months(Months::new(months))
        });

        let count = items.len();
        let confidence = (0.65 + 0.08 * (count.min(5) - 2) as f32).min(0.96);
        let (last_tx, display_name) = items.last().expect("group has at least 2 items");

        suggestions.push(RecurringSuggestion {
            key,
            name: display_name.clone(),
            kind: kind.to_string(),
            expected_amount_minor,
            currency: last_tx.currency.trim().to_string(),
            frequency: frequency.to_string(),
            due_day,
            next_due_date,
            category_id,
            category_name,
            occurrence_count: count,
            last_booking_date: last_tx.booking_date,
            confidence,
        });
    }

    suggestions.sort_by(|a, b| {
        b.confidence
            .total_cmp(&a.confidence)
            .then_with(|| b.occurrence_count.cmp(&a.occurrence_count))
            .then_with(|| b.last_booking_date.cmp(&a.last_booking_date))
            .then_with(|| a.key.cmp(&b.key))
    });
    suggestions.truncate(10);
    suggestions
}

#[utoipa::path(
    get,
    path = "/api/v1/recurring-items/suggestions",
    tag = "Recurring",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    responses(
        (status = 200, description = "Detected recurring transaction patterns", body = Vec<RecurringSuggestion>),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_recurring_suggestions(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<Vec<RecurringSuggestion>>, AppError> {
    auth.require_scope("read:budget")?;

    let cutoff = Utc::now().date_naive() - Duration::days(180);

    let txs = sqlx::query_as::<_, SuggestionTxInput>(
        r#"
        SELECT t.booking_date,
               t.amount_minor,
               TRIM(t.currency) AS currency,
               t.merchant_normalized,
               t.merchant_raw,
               t.remittance_info,
               t.category_id,
               c.name AS category_name
        FROM transactions t
        LEFT JOIN categories c ON c.id = t.category_id
        WHERE t.user_id = $1
          AND t.status = 'booked'
          AND t.kind IN ('expense', 'income')
          AND t.booking_date >= $2
        ORDER BY t.booking_date ASC
        "#,
    )
    .bind(auth.user_id)
    .bind(cutoff)
    .fetch_all(&state.db)
    .await?;

    let existing = sqlx::query_as::<_, ExistingRecurringPattern>(
        r#"
        SELECT name, category_id, expected_amount_minor
        FROM recurring_items
        WHERE user_id = $1
          AND is_active = true
        "#,
    )
    .bind(auth.user_id)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(detect_recurring_suggestions(&txs, &existing)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_tx(
        date: (i32, u32, u32),
        amount_minor: i64,
        merchant: &str,
        category_id: Option<Uuid>,
        category_name: Option<&str>,
    ) -> SuggestionTxInput {
        SuggestionTxInput {
            booking_date: NaiveDate::from_ymd_opt(date.0, date.1, date.2).unwrap(),
            amount_minor,
            currency: "NOK".to_string(),
            merchant_normalized: Some(merchant.to_string()),
            merchant_raw: None,
            remittance_info: None,
            category_id,
            category_name: category_name.map(str::to_string),
        }
    }

    #[test]
    fn detects_monthly_subscription_and_bill_and_income() {
        let sub_cat = Uuid::new_v4();
        let txs = vec![
            make_tx((2026, 9, 15), -12_900, "Spotify", Some(sub_cat), Some("Streaming")),
            make_tx((2026, 10, 15), -12_900, "Spotify", Some(sub_cat), Some("Streaming")),
            make_tx((2026, 11, 15), -12_900, "Spotify", Some(sub_cat), Some("Streaming")),
            make_tx((2026, 9, 1), -1_200_000, "Husleie AS", None, None),
            make_tx((2026, 10, 1), -1_200_000, "Husleie AS", None, None),
            make_tx((2026, 9, 20), 3_500_000, "Arbeidsgiver AS", None, None),
            make_tx((2026, 10, 20), 3_500_000, "Arbeidsgiver AS", None, None),
        ];

        let suggestions = detect_recurring_suggestions(&txs, &[]);
        assert_eq!(suggestions.len(), 3);

        let spotify = suggestions.iter().find(|s| s.key == "spotify").unwrap();
        assert_eq!(spotify.frequency, "monthly");
        assert_eq!(spotify.kind, "subscription");
        assert_eq!(spotify.expected_amount_minor, 12_900);
        assert_eq!(spotify.due_day, Some(15));
        assert_eq!(spotify.occurrence_count, 3);
        assert!((spotify.confidence - 0.73).abs() < 0.001);

        let rent = suggestions.iter().find(|s| s.key == "husleie as").unwrap();
        assert_eq!(rent.frequency, "monthly");
        assert_eq!(rent.kind, "bill");
        assert_eq!(rent.expected_amount_minor, 1_200_000);
        assert_eq!(rent.due_day, Some(1));

        let salary = suggestions
            .iter()
            .find(|s| s.key == "arbeidsgiver as")
            .unwrap();
        assert_eq!(salary.frequency, "monthly");
        assert_eq!(salary.kind, "income");
        assert_eq!(salary.expected_amount_minor, 3_500_000);
        assert_eq!(salary.due_day, Some(20));
    }

    #[test]
    fn detects_quarterly_pattern() {
        let txs = vec![
            make_tx((2026, 6, 10), -185_000, "Kommunale Avgifter", None, None),
            make_tx((2026, 9, 10), -189_000, "Kommunale Avgifter", None, None),
            make_tx((2026, 12, 10), -187_000, "Kommunale Avgifter", None, None),
        ];

        let suggestions = detect_recurring_suggestions(&txs, &[]);
        assert_eq!(suggestions.len(), 1);
        assert_eq!(suggestions[0].frequency, "quarterly");
        assert_eq!(suggestions[0].kind, "bill");
        assert_eq!(suggestions[0].expected_amount_minor, 187_000);
        assert_eq!(suggestions[0].due_day, Some(10));
        assert!(suggestions[0].next_due_date.is_some());
    }

    #[test]
    fn excludes_existing_recurring_items_by_name_or_category_and_amount() {
        let cat_id = Uuid::new_v4();
        let txs = vec![
            make_tx((2026, 9, 5), -14_900, "Netflix.com", None, None),
            make_tx((2026, 10, 5), -14_900, "Netflix.com", None, None),
            make_tx((2026, 9, 1), -850_000, "Boligutleie", Some(cat_id), Some("Bolig")),
            make_tx((2026, 10, 1), -850_000, "Boligutleie", Some(cat_id), Some("Bolig")),
            make_tx((2026, 9, 12), -39_900, "Treningsstudio", None, None),
            make_tx((2026, 10, 12), -39_900, "Treningsstudio", None, None),
        ];

        let existing = vec![
            ExistingRecurringPattern {
                name: "Netflix".to_string(),
                category_id: None,
                expected_amount_minor: 14_900,
            },
            ExistingRecurringPattern {
                name: "Husleie".to_string(),
                category_id: Some(cat_id),
                expected_amount_minor: 800_000,
            },
        ];

        let suggestions = detect_recurring_suggestions(&txs, &existing);
        assert_eq!(suggestions.len(), 1);
        assert_eq!(suggestions[0].key, "treningsstudio");
    }

    #[test]
    fn excludes_irregular_intervals_and_inconsistent_amounts() {
        let txs = vec![
            // Irregular intervals: 5 days, 12 days, 45 days (sorted gaps: 5, 12, 45 -> median 12)
            make_tx((2026, 9, 1), -25_000, "Rema 1000", None, None),
            make_tx((2026, 9, 6), -25_000, "Rema 1000", None, None),
            make_tx((2026, 9, 18), -25_000, "Rema 1000", None, None),
            make_tx((2026, 11, 2), -25_000, "Rema 1000", None, None),
            // Regular monthly interval, but wildly inconsistent amounts
            make_tx((2026, 9, 15), -10_000, "Diverse Butikk", None, None),
            make_tx((2026, 10, 15), -150_000, "Diverse Butikk", None, None),
            make_tx((2026, 11, 15), -400_000, "Diverse Butikk", None, None),
        ];

        let suggestions = detect_recurring_suggestions(&txs, &[]);
        assert!(suggestions.is_empty());
    }
}
