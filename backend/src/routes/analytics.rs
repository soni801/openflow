use axum::{
    Json,
    extract::{Query, State},
};
use chrono::NaiveDate;
use serde::Deserialize;
use utoipa::IntoParams;

use crate::{
    auth::{AppState, AuthContext},
    error::AppError,
    services::analytics::{
        CashflowTrendsResponse, SpendingBreakdownResponse, get_cashflow_trends,
        get_spending_breakdown,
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
