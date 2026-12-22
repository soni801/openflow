use std::collections::HashSet;

use axum::{
    Json,
    extract::{Query, State},
};
use chrono::{NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::{
    auth::{AppState, AuthContext},
    error::AppError,
    routes::categories::BudgetBucketSummary,
    services::{
        budget::{
            BudgetOverviewResponse, BudgetPeriodSummary, BudgetPlanSummary, compute_budget_cycle,
            ensure_active_plan, get_budget_overview,
        },
        fx::{refresh_fx_rates, revalue_user_foreign_transactions},
    },
};

#[derive(Debug, Deserialize, IntoParams)]
pub struct BudgetOverviewQuery {
    pub period_date: Option<NaiveDate>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BudgetPlanAndBucketsResponse {
    pub plan: BudgetPlanSummary,
    pub buckets: Vec<BudgetBucketSummary>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateBudgetPlanRequest {
    pub name: Option<String>,
    pub cycle_start_day: Option<i16>,
    pub income_basis: Option<String>,
    pub expected_monthly_income_minor: Option<i64>,
    pub rolling_avg_months: Option<i16>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateBudgetBucketItem {
    pub id: Option<Uuid>,
    pub name: String,
    pub slug: String,
    pub target_percentage_bps: i32,
    pub color: Option<String>,
    pub sort_order: Option<i32>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateBudgetBucketsRequest {
    pub buckets: Vec<UpdateBudgetBucketItem>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateCurrentPeriodRequest {
    pub period_date: Option<NaiveDate>,
    pub income_override_minor: Option<i64>,
    #[serde(default)]
    pub clear_income_override: bool,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct FxRatesQuery {
    pub base_currency: Option<String>,
    pub quote_currency: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct ExchangeRateItem {
    pub rate_date: NaiveDate,
    pub base_currency: String,
    pub quote_currency: String,
    pub rate: f64,
    pub source: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct FxRatesListResponse {
    pub rates: Vec<ExchangeRateItem>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct FxRefreshResponse {
    pub source: String,
    pub upserted_count: usize,
    pub latest_rate_date: Option<NaiveDate>,
    pub revalued_transactions_count: i64,
}

#[utoipa::path(
    get,
    path = "/api/v1/budget/overview",
    tag = "Budget",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(BudgetOverviewQuery),
    responses(
        (status = 200, description = "Budget overview and inspectable Safe-to-Spend", body = BudgetOverviewResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn get_overview(
    State(state): State<AppState>,
    auth: AuthContext,
    Query(query): Query<BudgetOverviewQuery>,
) -> Result<Json<BudgetOverviewResponse>, AppError> {
    auth.require_scope("read:budget")?;
    let overview =
        get_budget_overview(&state.db, auth.user_id, &auth.base_currency, query.period_date).await?;
    Ok(Json(overview))
}

#[utoipa::path(
    get,
    path = "/api/v1/budget/plan",
    tag = "Budget",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    responses(
        (status = 200, description = "Active budget plan and buckets", body = BudgetPlanAndBucketsResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn get_plan(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<BudgetPlanAndBucketsResponse>, AppError> {
    auth.require_scope("read:budget")?;

    let plan = ensure_active_plan(&state.db, auth.user_id).await?;
    let buckets = sqlx::query_as::<_, BudgetBucketSummary>(
        r#"
        SELECT id, name, slug, target_percentage_bps, color, sort_order
        FROM budget_buckets
        WHERE user_id = $1
        ORDER BY sort_order ASC, name ASC
        "#,
    )
    .bind(auth.user_id)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(BudgetPlanAndBucketsResponse { plan, buckets }))
}

pub async fn update_budget_plan_for_user(
    db: &sqlx::PgPool,
    auth: &AuthContext,
    req: UpdateBudgetPlanRequest,
) -> Result<BudgetPlanSummary, AppError> {
    let existing = ensure_active_plan(db, auth.user_id).await?;

    let next_name = match req.name {
        Some(n) => {
            let trimmed = n.trim().to_string();
            if trimmed.is_empty() {
                return Err(AppError::BadRequest(
                    "Plan name cannot be empty.".to_string(),
                ));
            }
            trimmed
        }
        None => existing.name,
    };

    let next_cycle_start_day = match req.cycle_start_day {
        Some(day) => {
            if !(1..=28).contains(&day) {
                return Err(AppError::BadRequest(
                    "cycle_start_day must be between 1 and 28.".to_string(),
                ));
            }
            day
        }
        None => existing.cycle_start_day,
    };

    let next_income_basis = match req.income_basis {
        Some(b) => {
            let norm = b.trim().to_ascii_lowercase();
            if !matches!(norm.as_str(), "fixed" | "actual" | "rolling_avg") {
                return Err(AppError::BadRequest(
                    "income_basis must be one of: fixed, actual, rolling_avg.".to_string(),
                ));
            }
            norm
        }
        None => existing.income_basis,
    };

    let next_expected_income = match req.expected_monthly_income_minor {
        Some(amt) => {
            if amt < 0 {
                return Err(AppError::BadRequest(
                    "expected_monthly_income_minor must be >= 0.".to_string(),
                ));
            }
            amt
        }
        None => existing.expected_monthly_income_minor,
    };

    let next_rolling_months = match req.rolling_avg_months {
        Some(m) => {
            if !(1..=24).contains(&m) {
                return Err(AppError::BadRequest(
                    "rolling_avg_months must be between 1 and 24.".to_string(),
                ));
            }
            m
        }
        None => existing.rolling_avg_months,
    };

    let mut tx = db.begin().await?;
    let updated = sqlx::query_as::<_, BudgetPlanSummary>(
        r#"
        UPDATE budget_plans
        SET name = $1,
            cycle_start_day = $2,
            income_basis = $3,
            expected_monthly_income_minor = $4,
            rolling_avg_months = $5
        WHERE id = $6 AND user_id = $7
        RETURNING id, name, is_active, cycle_start_day, income_basis,
                  expected_monthly_income_minor, rolling_avg_months, created_at
        "#,
    )
    .bind(&next_name)
    .bind(next_cycle_start_day)
    .bind(&next_income_basis)
    .bind(next_expected_income)
    .bind(next_rolling_months)
    .bind(existing.id)
    .bind(auth.user_id)
    .fetch_one(&mut *tx)
    .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'budget_plan.updated', 'budget_plan', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(updated.id)
    .bind(serde_json::json!({
        "name": updated.name,
        "cycle_start_day": updated.cycle_start_day,
        "income_basis": updated.income_basis,
        "expected_monthly_income_minor": updated.expected_monthly_income_minor,
        "rolling_avg_months": updated.rolling_avg_months,
    }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(updated)
}

#[utoipa::path(
    patch,
    path = "/api/v1/budget/plan",
    tag = "Budget",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    request_body = UpdateBudgetPlanRequest,
    responses(
        (status = 200, description = "Budget plan updated", body = BudgetPlanSummary),
        (status = 400, description = "Invalid plan input", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn update_plan(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<UpdateBudgetPlanRequest>,
) -> Result<Json<BudgetPlanSummary>, AppError> {
    auth.require_scope("write:budget")?;
    let updated = update_budget_plan_for_user(&state.db, &auth, req).await?;
    Ok(Json(updated))
}

#[utoipa::path(
    put,
    path = "/api/v1/budget/buckets",
    tag = "Budget",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    request_body = UpdateBudgetBucketsRequest,
    responses(
        (status = 200, description = "Budget buckets updated", body = Vec<BudgetBucketSummary>),
        (status = 400, description = "Bucket percentages must sum to 10000 bps (100%)", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn update_buckets(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<UpdateBudgetBucketsRequest>,
) -> Result<Json<Vec<BudgetBucketSummary>>, AppError> {
    auth.require_scope("write:budget")?;

    if req.buckets.is_empty() {
        return Err(AppError::BadRequest(
            "At least one budget bucket is required.".to_string(),
        ));
    }

    let mut total_bps = 0_i64;
    let mut seen_slugs = HashSet::new();
    let mut normalized_items = Vec::with_capacity(req.buckets.len());

    for (idx, item) in req.buckets.iter().enumerate() {
        let name = item.name.trim().to_string();
        if name.is_empty() {
            return Err(AppError::BadRequest(
                "Every budget bucket must have a non-empty name.".to_string(),
            ));
        }
        let slug = item.slug.trim().to_ascii_lowercase();
        if slug.is_empty()
            || !slug
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
        {
            return Err(AppError::BadRequest(format!(
                "Invalid bucket slug '{}'. Use lowercase letters, digits, '-' or '_'.",
                item.slug
            )));
        }
        if !seen_slugs.insert(slug.clone()) {
            return Err(AppError::BadRequest(format!(
                "Duplicate bucket slug '{slug}'."
            )));
        }
        if !(0..=10_000).contains(&item.target_percentage_bps) {
            return Err(AppError::BadRequest(
                "Each bucket target_percentage_bps must be between 0 and 10000.".to_string(),
            ));
        }
        total_bps += i64::from(item.target_percentage_bps);

        let color = item
            .color
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("#64748b")
            .to_string();
        let sort_order = item.sort_order.unwrap_or((idx + 1) as i32);

        normalized_items.push((
            item.id,
            name,
            slug,
            item.target_percentage_bps,
            color,
            sort_order,
        ));
    }

    if total_bps != 10_000 {
        return Err(AppError::BadRequest(format!(
            "Bucket target percentages must sum to 10000 basis points (100.00%), got {total_bps}."
        )));
    }

    let mut tx = state.db.begin().await?;

    let existing_ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM budget_buckets WHERE user_id = $1",
    )
    .bind(auth.user_id)
    .fetch_all(&mut *tx)
    .await?;
    let existing_set: HashSet<Uuid> = existing_ids.into_iter().collect();

    let mut retained_ids: HashSet<Uuid> = HashSet::new();
    for (id_opt, _, _, _, _, _) in &normalized_items {
        if let Some(id) = id_opt {
            if !existing_set.contains(id) {
                return Err(AppError::BadRequest(format!(
                    "Budget bucket {id} was not found for this user."
                )));
            }
            retained_ids.insert(*id);
        }
    }

    for existing_id in existing_set {
        if !retained_ids.contains(&existing_id) {
            sqlx::query("DELETE FROM budget_buckets WHERE id = $1 AND user_id = $2")
                .bind(existing_id)
                .bind(auth.user_id)
                .execute(&mut *tx)
                .await?;
        }
    }

    // Temporarily offset slugs to avoid unique constraint collisions during renames
    for id in &retained_ids {
        sqlx::query(
            "UPDATE budget_buckets SET slug = CONCAT('__tmp_', id::text) WHERE id = $1 AND user_id = $2",
        )
        .bind(id)
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;
    }

    for (id_opt, name, slug, bps, color, sort_order) in &normalized_items {
        if let Some(id) = id_opt {
            sqlx::query(
                r#"
                UPDATE budget_buckets
                SET name = $1,
                    slug = $2,
                    target_percentage_bps = $3,
                    color = $4,
                    sort_order = $5
                WHERE id = $6 AND user_id = $7
                "#,
            )
            .bind(name)
            .bind(slug)
            .bind(bps)
            .bind(color)
            .bind(sort_order)
            .bind(id)
            .bind(auth.user_id)
            .execute(&mut *tx)
            .await?;
        } else {
            sqlx::query(
                r#"
                INSERT INTO budget_buckets (user_id, name, slug, target_percentage_bps, color, sort_order)
                VALUES ($1, $2, $3, $4, $5, $6)
                "#,
            )
            .bind(auth.user_id)
            .bind(name)
            .bind(slug)
            .bind(bps)
            .bind(color)
            .bind(sort_order)
            .execute(&mut *tx)
            .await?;
        }
    }

    let updated = sqlx::query_as::<_, BudgetBucketSummary>(
        r#"
        SELECT id, name, slug, target_percentage_bps, color, sort_order
        FROM budget_buckets
        WHERE user_id = $1
        ORDER BY sort_order ASC, name ASC
        "#,
    )
    .bind(auth.user_id)
    .fetch_all(&mut *tx)
    .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, diff)
        VALUES ($1, $2, $3, 'budget_buckets.updated', 'budget_bucket', $4)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(serde_json::json!({ "buckets": &updated }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(updated))
}

#[utoipa::path(
    patch,
    path = "/api/v1/budget/periods/current",
    tag = "Budget",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    request_body = UpdateCurrentPeriodRequest,
    responses(
        (status = 200, description = "Budget period income override updated", body = BudgetPeriodSummary),
        (status = 400, description = "Invalid period override", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn update_current_period(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<UpdateCurrentPeriodRequest>,
) -> Result<Json<BudgetPeriodSummary>, AppError> {
    auth.require_scope("write:budget")?;

    if let Some(amt) = req.income_override_minor
        && amt < 0
    {
        return Err(AppError::BadRequest(
            "income_override_minor must be >= 0.".to_string(),
        ));
    }

    let today = Utc::now().date_naive();
    let plan = ensure_active_plan(&state.db, auth.user_id).await?;
    let cycle = compute_budget_cycle(
        req.period_date.unwrap_or(today),
        plan.cycle_start_day.clamp(1, 28) as u32,
        today,
    );

    let next_override = if req.clear_income_override {
        None
    } else {
        req.income_override_minor
    };

    let buckets = sqlx::query_as::<_, BudgetBucketSummary>(
        r#"
        SELECT id, name, slug, target_percentage_bps, color, sort_order
        FROM budget_buckets
        WHERE user_id = $1
        ORDER BY sort_order ASC, name ASC
        "#,
    )
    .bind(auth.user_id)
    .fetch_all(&state.db)
    .await?;
    let snapshot = serde_json::to_value(&buckets)
        .map_err(|e| AppError::Internal(format!("Snapshot serialization failed: {e}")))?;

    let mut tx = state.db.begin().await?;
    let period_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO budget_periods (
            user_id, plan_id, period_start, period_end, income_override_minor, bucket_targets_snapshot
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (user_id, plan_id, period_start)
        DO UPDATE SET period_end = EXCLUDED.period_end,
                      income_override_minor = EXCLUDED.income_override_minor,
                      bucket_targets_snapshot = EXCLUDED.bucket_targets_snapshot
        RETURNING id
        "#,
    )
    .bind(auth.user_id)
    .bind(plan.id)
    .bind(cycle.period_start)
    .bind(cycle.period_end)
    .bind(next_override)
    .bind(snapshot)
    .fetch_one(&mut *tx)
    .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'budget_period.updated', 'budget_period', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(period_id)
    .bind(serde_json::json!({
        "period_start": cycle.period_start,
        "period_end": cycle.period_end,
        "income_override_minor": next_override,
    }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(Json(BudgetPeriodSummary {
        period_start: cycle.period_start,
        period_end: cycle.period_end,
        total_days: cycle.total_days,
        days_elapsed: cycle.days_elapsed,
        remaining_days: cycle.remaining_days,
        is_current_period: cycle.is_current_period,
        previous_period_date: cycle.previous_period_date,
        next_period_date: cycle.next_period_date,
        income_override_minor: next_override,
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/fx/rates",
    tag = "FX",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(FxRatesQuery),
    responses(
        (status = 200, description = "Cached daily exchange rates", body = FxRatesListResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_fx_rates(
    State(state): State<AppState>,
    auth: AuthContext,
    Query(query): Query<FxRatesQuery>,
) -> Result<Json<FxRatesListResponse>, AppError> {
    auth.require_scope("read:budget")?;

    let base_filter = query
        .base_currency
        .as_deref()
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|s| !s.is_empty());
    let quote_filter = query
        .quote_currency
        .as_deref()
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|s| !s.is_empty());
    let limit = query.limit.unwrap_or(50).clamp(1, 500);

    let rates = sqlx::query_as::<_, ExchangeRateItem>(
        r#"
        SELECT rate_date,
               TRIM(base_currency) AS base_currency,
               TRIM(quote_currency) AS quote_currency,
               rate::DOUBLE PRECISION AS rate,
               source
        FROM exchange_rates
        WHERE ($1::TEXT IS NULL OR TRIM(base_currency) = $1)
          AND ($2::TEXT IS NULL OR TRIM(quote_currency) = $2)
        ORDER BY rate_date DESC, base_currency ASC, quote_currency ASC
        LIMIT $3
        "#,
    )
    .bind(base_filter)
    .bind(quote_filter)
    .bind(limit)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(FxRatesListResponse { rates }))
}

#[utoipa::path(
    post,
    path = "/api/v1/fx/refresh",
    tag = "FX",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    responses(
        (status = 200, description = "Refreshed daily FX rates and revalued foreign transactions", body = FxRefreshResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails),
        (status = 502, description = "Upstream FX provider unavailable", body = crate::error::ProblemDetails)
    )
)]
pub async fn trigger_fx_refresh(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<FxRefreshResponse>, AppError> {
    auth.require_scope("write:budget")?;

    let refreshed = refresh_fx_rates(&state.db).await?;
    let revalued =
        revalue_user_foreign_transactions(
            &state.db,
            &mut *state.db.acquire().await?,
            auth.user_id,
            &auth.base_currency,
        )
        .await?;

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, diff)
        VALUES ($1, $2, $3, 'fx_rates.refreshed', 'exchange_rate', $4)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(serde_json::json!({
        "source": &refreshed.source,
        "upserted_count": refreshed.upserted_count,
        "latest_rate_date": refreshed.latest_rate_date,
        "revalued_transactions_count": revalued,
    }))
    .execute(&state.db)
    .await?;

    Ok(Json(FxRefreshResponse {
        source: refreshed.source,
        upserted_count: refreshed.upserted_count,
        latest_rate_date: refreshed.latest_rate_date,
        revalued_transactions_count: revalued,
    }))
}
