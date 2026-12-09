use axum::{
    Json,
    extract::{Query, State},
};
use chrono::NaiveDate;
use serde::Deserialize;
use utoipa::IntoParams;
use uuid::Uuid;

use crate::{
    auth::{AppState, AuthContext},
    error::AppError,
    services::analytics::{
        BalanceHistoryResponse, CashflowTrendsResponse, FinancialHealthResponse,
        SpendingBreakdownResponse, get_balance_history, get_cashflow_trends,
        get_financial_health, get_spending_breakdown,
    },
};

#[derive(Debug, Deserialize, IntoParams)]
pub struct SpendingBreakdownQuery {
    pub period_date: Option<NaiveDate>,
    pub date_from: Option<NaiveDate>,
    pub date_to: Option<NaiveDate>,
    pub group_by: Option<String>,
    pub include_pending: Option<bool>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct CashflowTrendsQuery {
    pub months: Option<i16>,
    pub period_date: Option<NaiveDate>,
    pub include_pending: Option<bool>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct BalanceHistoryQuery {
    pub days: Option<i64>,
    pub account_id: Option<Uuid>,
}

#[utoipa::path(
    get,
    path = "/api/v1/analytics/spending-breakdown",
    tag = "Analytics",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(SpendingBreakdownQuery),
    responses(
        (status = 200, description = "Spending breakdown grouped by category, bucket, or merchant", body = SpendingBreakdownResponse),
        (status = 400, description = "Invalid query parameters", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn get_spending_breakdown_handler(
    State(state): State<AppState>,
    auth: AuthContext,
    Query(query): Query<SpendingBreakdownQuery>,
) -> Result<Json<SpendingBreakdownResponse>, AppError> {
    auth.require_scope("read:budget")?;

    let breakdown = get_spending_breakdown(
        &state.db,
        auth.user_id,
        &auth.base_currency,
        query.period_date,
        query.date_from,
        query.date_to,
        query.group_by.as_deref(),
        query.include_pending.unwrap_or(true),
    )
    .await?;

    Ok(Json(breakdown))
}

#[utoipa::path(
    get,
    path = "/api/v1/analytics/cashflow-trends",
    tag = "Analytics",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(CashflowTrendsQuery),
    responses(
        (status = 200, description = "Multi-period income, expense, and net cashflow trends", body = CashflowTrendsResponse),
        (status = 400, description = "Invalid query parameters", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn get_cashflow_trends_handler(
    State(state): State<AppState>,
    auth: AuthContext,
    Query(query): Query<CashflowTrendsQuery>,
) -> Result<Json<CashflowTrendsResponse>, AppError> {
    auth.require_scope("read:budget")?;

    let trends = get_cashflow_trends(
        &state.db,
        auth.user_id,
        &auth.base_currency,
        query.months,
        query.period_date,
        query.include_pending.unwrap_or(true),
    )
    .await?;

    Ok(Json(trends))
}

#[utoipa::path(
    get,
    path = "/api/v1/analytics/balance-history",
    tag = "Analytics",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(BalanceHistoryQuery),
    responses(
        (status = 200, description = "Daily balance history reconstructed backwards from current booked balances", body = BalanceHistoryResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails),
        (status = 404, description = "Account not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn get_balance_history_handler(
    State(state): State<AppState>,
    auth: AuthContext,
    Query(query): Query<BalanceHistoryQuery>,
) -> Result<Json<BalanceHistoryResponse>, AppError> {
    auth.require_any_scope(&["read:accounts", "read:budget"])?;

    let history = get_balance_history(
        &state.db,
        auth.user_id,
        &auth.base_currency,
        query.days,
        query.account_id,
    )
    .await?;

    Ok(Json(history))
}

#[utoipa::path(
    get,
    path = "/api/v1/analytics/financial-health",
    tag = "Analytics",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    responses(
        (status = 200, description = "Composite financial health score, weighted metrics, and insights", body = FinancialHealthResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn get_financial_health_handler(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<FinancialHealthResponse>, AppError> {
    auth.require_scope("read:budget")?;

    let health = get_financial_health(&state.db, auth.user_id, &auth.base_currency).await?;

    Ok(Json(health))
}
