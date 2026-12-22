use axum::{
    extract::{Query, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::{
    auth::{AppState, AuthContext},
    error::AppError,
    services::{
        budget::{BudgetOverviewResponse, get_budget_overview},
        fx::currency_minor_digits,
    },
};

const MAX_EXPORT_TRANSACTIONS: i64 = 50_000;

#[derive(Debug, Deserialize, IntoParams)]
pub struct ExportTransactionsQuery {
    pub format: Option<String>,
    pub account_id: Option<Uuid>,
    pub status: Option<String>,
    pub kind: Option<String>,
    pub category_id: Option<Uuid>,
    pub uncategorized: Option<bool>,
    pub needs_review: Option<bool>,
    pub date_from: Option<NaiveDate>,
    pub date_to: Option<NaiveDate>,
    pub search: Option<String>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct ExportBudgetQuery {
    pub format: Option<String>,
    pub period_date: Option<NaiveDate>,
}

#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct ExportTransactionRow {
    pub id: Uuid,
    pub account_id: Uuid,
    pub account_name: String,
    pub status: String,
    pub booking_date: NaiveDate,
    pub value_date: Option<NaiveDate>,
    pub amount_minor: i64,
    pub currency: String,
    pub base_amount_minor: i64,
    pub fx_rate_used: f64,
    pub original_amount_minor: Option<i64>,
    pub original_currency: Option<String>,
    pub kind: String,
    pub category_id: Option<Uuid>,
    pub category_name: Option<String>,
    pub merchant_raw: Option<String>,
    pub merchant_normalized: Option<String>,
    pub remittance_info: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct TransactionsExportPayload {
    pub exported_at: DateTime<Utc>,
    pub base_currency: String,
    pub count: usize,
    pub transactions: Vec<ExportTransactionRow>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ExportFormat {
    Csv,
    Json,
}

fn parse_export_format(raw: Option<&str>, default: ExportFormat) -> Result<ExportFormat, AppError> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(default),
        Some(v) if v.eq_ignore_ascii_case("csv") => Ok(ExportFormat::Csv),
        Some(v) if v.eq_ignore_ascii_case("json") => Ok(ExportFormat::Json),
        Some(other) => Err(AppError::BadRequest(format!(
            "Unsupported export format '{other}'. Use 'csv' or 'json'."
        ))),
    }
}

/// Formats an integer minor-unit amount into a decimal string using ISO 4217 currency precision.
pub fn format_minor_decimal(amount_minor: i64, currency: &str) -> String {
    let digits = currency_minor_digits(currency);
    let abs = i128::from(amount_minor).unsigned_abs();
    let sign = if amount_minor < 0 { "-" } else { "" };

    if digits == 0 {
        format!("{sign}{abs}")
    } else {
        let scale = 10_u128.pow(digits as u32);
        let whole = abs / scale;
        let frac = abs % scale;
        format!("{sign}{whole}.{frac:0width$}", width = digits)
    }
}

/// Standard RFC 4180 CSV field quoting without altering leading characters.
pub fn csv_escape_raw(value: &str) -> String {
    if value.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

/// RFC 4180 CSV escaping for free-text fields with spreadsheet formula-injection neutralization.
pub fn csv_escape_text(value: &str) -> String {
    let neutralized = if value.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        format!("'{value}")
    } else {
        value.to_string()
    };
    csv_escape_raw(&neutralized)
}

pub fn render_transactions_csv(rows: &[ExportTransactionRow], base_currency: &str) -> String {
    let mut lines = Vec::with_capacity(rows.len() + 1);
    lines.push(
        "booking_date,value_date,status,account_name,kind,category_name,merchant_raw,merchant_normalized,amount_minor,amount_major,currency,base_amount_minor,base_amount_major,base_currency,fx_rate_used,original_amount_minor,original_currency,remittance_info,notes"
            .to_string(),
    );

    for row in rows {
        let value_date = row
            .value_date
            .map(|d| d.format("%Y-%m-%d").to_string())
            .unwrap_or_default();
        let amount_major = format_minor_decimal(row.amount_minor, &row.currency);
        let base_amount_major = format_minor_decimal(row.base_amount_minor, base_currency);
        let original_amount_minor = row
            .original_amount_minor
            .map(|v| v.to_string())
            .unwrap_or_default();

        let fields = [
            csv_escape_raw(&row.booking_date.format("%Y-%m-%d").to_string()),
            csv_escape_raw(&value_date),
            csv_escape_raw(&row.status),
            csv_escape_text(&row.account_name),
            csv_escape_raw(&row.kind),
            csv_escape_text(row.category_name.as_deref().unwrap_or("")),
            csv_escape_text(row.merchant_raw.as_deref().unwrap_or("")),
            csv_escape_text(row.merchant_normalized.as_deref().unwrap_or("")),
            csv_escape_raw(&row.amount_minor.to_string()),
            csv_escape_raw(&amount_major),
            csv_escape_raw(&row.currency),
            csv_escape_raw(&row.base_amount_minor.to_string()),
            csv_escape_raw(&base_amount_major),
            csv_escape_raw(base_currency),
            csv_escape_raw(&format!("{:.8}", row.fx_rate_used)),
            csv_escape_raw(&original_amount_minor),
            csv_escape_raw(row.original_currency.as_deref().unwrap_or("")),
            csv_escape_text(row.remittance_info.as_deref().unwrap_or("")),
            csv_escape_text(row.notes.as_deref().unwrap_or("")),
        ];

        lines.push(fields.join(","));
    }

    let mut out = lines.join("\r\n");
    out.push_str("\r\n");
    out
}

pub fn render_budget_csv(overview: &BudgetOverviewResponse) -> String {
    let mut lines = Vec::new();
    lines.push(
        "row_type,period_start,period_end,bucket_name,category_name,target_percentage,target_amount_minor,target_amount_major,spent_booked_minor,spent_pending_minor,spent_total_minor,spent_total_major,remaining_minor,remaining_major,currency,transaction_count"
            .to_string(),
    );

    let period_start = overview.period.period_start.format("%Y-%m-%d").to_string();
    let period_end = overview.period.period_end.format("%Y-%m-%d").to_string();
    let currency = overview.base_currency.as_str();

    for bucket in &overview.buckets {
        let bucket_tx_count: i64 = bucket.categories.iter().map(|c| c.transaction_count).sum();
        let target_pct = format!("{:.2}", f64::from(bucket.target_percentage_bps) / 100.0);

        let bucket_fields = [
            csv_escape_raw("bucket"),
            csv_escape_raw(&period_start),
            csv_escape_raw(&period_end),
            csv_escape_text(&bucket.name),
            csv_escape_text(""),
            csv_escape_raw(&target_pct),
            csv_escape_raw(&bucket.target_amount_minor.to_string()),
            csv_escape_raw(&format_minor_decimal(bucket.target_amount_minor, currency)),
            csv_escape_raw(&bucket.spent_booked_minor.to_string()),
            csv_escape_raw(&bucket.spent_pending_minor.to_string()),
            csv_escape_raw(&bucket.spent_total_minor.to_string()),
            csv_escape_raw(&format_minor_decimal(bucket.spent_total_minor, currency)),
            csv_escape_raw(&bucket.remaining_minor.to_string()),
            csv_escape_raw(&format_minor_decimal(bucket.remaining_minor, currency)),
            csv_escape_raw(currency),
            csv_escape_raw(&bucket_tx_count.to_string()),
        ];
        lines.push(bucket_fields.join(","));

        for category in &bucket.categories {
            let category_fields = [
                csv_escape_raw("category"),
                csv_escape_raw(&period_start),
                csv_escape_raw(&period_end),
                csv_escape_text(&bucket.name),
                csv_escape_text(&category.name),
                csv_escape_raw(""),
                csv_escape_raw(""),
                csv_escape_raw(""),
                csv_escape_raw(&category.spent_booked_minor.to_string()),
                csv_escape_raw(&category.spent_pending_minor.to_string()),
                csv_escape_raw(&category.spent_total_minor.to_string()),
                csv_escape_raw(&format_minor_decimal(category.spent_total_minor, currency)),
                csv_escape_raw(""),
                csv_escape_raw(""),
                csv_escape_raw(currency),
                csv_escape_raw(&category.transaction_count.to_string()),
            ];
            lines.push(category_fields.join(","));
        }
    }

    if overview.uncategorized_spent_minor != 0 {
        let uncategorized_fields = [
            csv_escape_raw("uncategorized"),
            csv_escape_raw(&period_start),
            csv_escape_raw(&period_end),
            csv_escape_text(""),
            csv_escape_text("Uncategorized"),
            csv_escape_raw(""),
            csv_escape_raw(""),
            csv_escape_raw(""),
            csv_escape_raw(&overview.uncategorized_spent_booked_minor.to_string()),
            csv_escape_raw(&overview.uncategorized_spent_pending_minor.to_string()),
            csv_escape_raw(&overview.uncategorized_spent_minor.to_string()),
            csv_escape_raw(&format_minor_decimal(
                overview.uncategorized_spent_minor,
                currency,
            )),
            csv_escape_raw(""),
            csv_escape_raw(""),
            csv_escape_raw(currency),
            csv_escape_raw(""),
        ];
        lines.push(uncategorized_fields.join(","));
    }

    let safe_fields = [
        csv_escape_raw("safe_to_spend"),
        csv_escape_raw(&period_start),
        csv_escape_raw(&period_end),
        csv_escape_text(""),
        csv_escape_text(""),
        csv_escape_raw(""),
        csv_escape_raw(&overview.income.effective_income_minor.to_string()),
        csv_escape_raw(&format_minor_decimal(
            overview.income.effective_income_minor,
            currency,
        )),
        csv_escape_raw(&overview.total_spent_booked_minor.to_string()),
        csv_escape_raw(&overview.total_spent_pending_minor.to_string()),
        csv_escape_raw(&overview.total_spent_minor.to_string()),
        csv_escape_raw(&format_minor_decimal(overview.total_spent_minor, currency)),
        csv_escape_raw(&overview.safe_to_spend.safe_to_spend_minor.to_string()),
        csv_escape_raw(&format_minor_decimal(
            overview.safe_to_spend.safe_to_spend_minor,
            currency,
        )),
        csv_escape_raw(currency),
        csv_escape_raw(""),
    ];
    lines.push(safe_fields.join(","));

    let mut out = lines.join("\r\n");
    out.push_str("\r\n");
    out
}

fn attachment_response(
    content_type: &'static str,
    filename: &str,
    body: String,
) -> Result<Response, AppError> {
    let disposition = format!("attachment; filename=\"{filename}\"");
    let disposition_header = HeaderValue::from_str(&disposition)
        .map_err(|e| AppError::Internal(format!("Invalid Content-Disposition header: {e}")))?;

    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, HeaderValue::from_static(content_type)),
            (header::CONTENT_DISPOSITION, disposition_header),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        body,
    )
        .into_response())
}

#[utoipa::path(
    get,
    path = "/api/v1/export/transactions",
    tag = "Export",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(ExportTransactionsQuery),
    responses(
        (status = 200, description = "Transactions exported as CSV or JSON", content_type = "text/csv", body = String),
        (status = 400, description = "Invalid export format or filter", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn export_transactions(
    State(state): State<AppState>,
    auth: AuthContext,
    Query(query): Query<ExportTransactionsQuery>,
) -> Result<Response, AppError> {
    auth.require_scope("read:transactions")?;
    let format = parse_export_format(query.format.as_deref(), ExportFormat::Csv)?;

    let search_pattern = query
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{s}%"));

    let status_filter = query
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let kind_filter = query
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let rows = sqlx::query_as::<_, ExportTransactionRow>(
        r#"
        SELECT
            t.id,
            t.account_id,
            COALESCE(a.display_name, a.name) AS account_name,
            t.status,
            t.booking_date,
            t.value_date,
            t.amount_minor,
            TRIM(t.currency) AS currency,
            t.base_amount_minor,
            t.fx_rate_used::DOUBLE PRECISION AS fx_rate_used,
            t.original_amount_minor,
            TRIM(t.original_currency) AS original_currency,
            t.kind,
            t.category_id,
            c.name AS category_name,
            t.merchant_raw,
            t.merchant_normalized,
            t.remittance_info,
            t.notes
        FROM transactions t
        JOIN accounts a ON a.id = t.account_id
        LEFT JOIN categories c ON c.id = t.category_id
        WHERE t.user_id = $1
          AND ($2::UUID IS NULL OR t.account_id = $2)
          AND ($3::TEXT IS NULL OR t.status = $3)
          AND ($4::TEXT IS NULL OR t.kind = $4)
          AND ($5::DATE IS NULL OR t.booking_date >= $5)
          AND ($6::DATE IS NULL OR t.booking_date <= $6)
          AND (
              $7::TEXT IS NULL
              OR COALESCE(t.merchant_raw, '') ILIKE $7
              OR COALESCE(t.merchant_normalized, '') ILIKE $7
              OR COALESCE(t.remittance_info, '') ILIKE $7
              OR COALESCE(t.notes, '') ILIKE $7
          )
          AND ($8::UUID IS NULL OR t.category_id = $8)
          AND ($9::BOOLEAN IS NOT TRUE OR t.category_id IS NULL)
          AND ($10::BOOLEAN IS NOT TRUE OR (t.category_id IS NULL AND t.suggested_category_id IS NOT NULL))
        ORDER BY t.booking_date DESC, t.id DESC
        LIMIT $11
        "#,
    )
    .bind(auth.user_id)
    .bind(query.account_id)
    .bind(status_filter)
    .bind(kind_filter)
    .bind(query.date_from)
    .bind(query.date_to)
    .bind(search_pattern)
    .bind(query.category_id)
    .bind(query.uncategorized)
    .bind(query.needs_review)
    .bind(MAX_EXPORT_TRANSACTIONS + 1)
    .fetch_all(&state.db)
    .await?;
    if rows.len() as i64 > MAX_EXPORT_TRANSACTIONS {
        return Err(AppError::BadRequest(format!(
            "The export is limited to {MAX_EXPORT_TRANSACTIONS} transactions. Choose a shorter date range."
        )));
    }

    let today = Utc::now().date_naive().format("%Y-%m-%d");
    match format {
        ExportFormat::Csv => {
            let csv = render_transactions_csv(&rows, &auth.base_currency);
            let filename = format!("openflow-transactions-{today}.csv");
            attachment_response("text/csv; charset=utf-8", &filename, csv)
        }
        ExportFormat::Json => {
            let payload = TransactionsExportPayload {
                exported_at: Utc::now(),
                base_currency: auth.base_currency,
                count: rows.len(),
                transactions: rows,
            };
            let json = serde_json::to_string_pretty(&payload)
                .map_err(|e| AppError::Internal(format!("Export serialization failed: {e}")))?;
            let filename = format!("openflow-transactions-{today}.json");
            attachment_response("application/json; charset=utf-8", &filename, json)
        }
    }
}

#[utoipa::path(
    get,
    path = "/api/v1/export/budget",
    tag = "Export",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(ExportBudgetQuery),
    responses(
        (status = 200, description = "Budget snapshot exported as JSON or CSV", content_type = "application/json", body = String),
        (status = 400, description = "Invalid export format", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 403, description = "Insufficient scope", body = crate::error::ProblemDetails)
    )
)]
pub async fn export_budget(
    State(state): State<AppState>,
    auth: AuthContext,
    Query(query): Query<ExportBudgetQuery>,
) -> Result<Response, AppError> {
    auth.require_scope("read:budget")?;
    let format = parse_export_format(query.format.as_deref(), ExportFormat::Json)?;

    let overview =
        get_budget_overview(&state.db, auth.user_id, &auth.base_currency, query.period_date)
            .await?;
    let period_label = overview.period.period_start.format("%Y-%m-%d");

    match format {
        ExportFormat::Json => {
            let json = serde_json::to_string_pretty(&overview)
                .map_err(|e| AppError::Internal(format!("Export serialization failed: {e}")))?;
            let filename = format!("openflow-budget-{period_label}.json");
            attachment_response("application/json; charset=utf-8", &filename, json)
        }
        ExportFormat::Csv => {
            let csv = render_budget_csv(&overview);
            let filename = format!("openflow-budget-{period_label}.csv");
            attachment_response("text/csv; charset=utf-8", &filename, csv)
        }
    }
}

#[cfg(test)]
mod tests {
    use chrono::{NaiveDate, Utc};
    use uuid::Uuid;

    use crate::services::budget::{
        BucketOverview, BudgetOverviewResponse, BudgetPeriodSummary, BudgetPlanSummary,
        CategorySpendingItem, FxStatusSummary, IncomeOverview, RecurringSummary,
        SafeToSpendBreakdown,
    };

    use super::{
        ExportTransactionRow, csv_escape_raw, csv_escape_text, format_minor_decimal,
        render_budget_csv, render_transactions_csv,
    };

    #[test]
    fn formats_minor_units_across_currency_scales() {
        assert_eq!(format_minor_decimal(1250, "JPY"), "1250");
        assert_eq!(format_minor_decimal(-1250, "JPY"), "-1250");
        assert_eq!(format_minor_decimal(12505, "NOK"), "125.05");
        assert_eq!(format_minor_decimal(-12505, "NOK"), "-125.05");
        assert_eq!(format_minor_decimal(5, "NOK"), "0.05");
        assert_eq!(format_minor_decimal(-5, "NOK"), "-0.05");
        assert_eq!(format_minor_decimal(1505, "KWD"), "1.505");
        assert_eq!(format_minor_decimal(-5, "KWD"), "-0.005");
    }

    #[test]
    fn escapes_csv_and_neutralizes_formulas_on_text() {
        assert_eq!(csv_escape_raw("-42.50"), "-42.50");
        assert_eq!(csv_escape_raw("a,b"), "\"a,b\"");
        assert_eq!(csv_escape_raw("say \"hi\"\nnow"), "\"say \"\"hi\"\"\nnow\"");

        assert_eq!(csv_escape_text("=SUM(A1)"), "'=SUM(A1)");
        assert_eq!(csv_escape_text("+cmd"), "'+cmd");
        assert_eq!(csv_escape_text("@evil"), "'@evil");
        assert_eq!(csv_escape_text("-formula"), "'-formula");
        assert_eq!(csv_escape_text("=1,2"), "\"'=1,2\"");
        assert_eq!(csv_escape_text("Grocery Store"), "Grocery Store");
    }

    #[test]
    fn renders_transactions_csv_with_escaping_and_decimals() {
        let row = ExportTransactionRow {
            id: Uuid::nil(),
            account_id: Uuid::nil(),
            account_name: "Main, Checking".to_string(),
            status: "booked".to_string(),
            booking_date: NaiveDate::from_ymd_opt(2026, 12, 8).unwrap(),
            value_date: Some(NaiveDate::from_ymd_opt(2026, 12, 8).unwrap()),
            amount_minor: -12505,
            currency: "NOK".to_string(),
            base_amount_minor: -12505,
            fx_rate_used: 1.0,
            original_amount_minor: None,
            original_currency: None,
            kind: "expense".to_string(),
            category_id: None,
            category_name: Some("Groceries".to_string()),
            merchant_raw: Some("=SUM(1,1)".to_string()),
            merchant_normalized: Some("sum".to_string()),
            remittance_info: Some("Ref \"42\"".to_string()),
            notes: None,
        };

        let csv = render_transactions_csv(&[row], "NOK");
        let mut lines = csv.split("\r\n");
        let header = lines.next().unwrap();
        let data = lines.next().unwrap();

        assert!(header.starts_with("booking_date,value_date,status,account_name,"));
        assert!(data.contains("\"Main, Checking\""));
        assert!(data.contains("\"'=SUM(1,1)\""));
        assert!(data.contains(",-12505,-125.05,NOK,-12505,-125.05,NOK,"));
        assert!(data.contains("\"Ref \"\"42\"\"\""));
    }

    #[test]
    fn renders_budget_csv_with_buckets_categories_and_safe_to_spend() {
        let period_start = NaiveDate::from_ymd_opt(2026, 12, 1).unwrap();
        let period_end = NaiveDate::from_ymd_opt(2026, 12, 31).unwrap();
        let overview = BudgetOverviewResponse {
            base_currency: "NOK".to_string(),
            plan: BudgetPlanSummary {
                id: Uuid::nil(),
                name: "50/30/20".to_string(),
                is_active: true,
                cycle_start_day: 1,
                income_basis: "fixed".to_string(),
                expected_monthly_income_minor: 5_000_000,
                rolling_avg_months: 3,
                created_at: Utc::now(),
            },
            period: BudgetPeriodSummary {
                period_start,
                period_end,
                total_days: 31,
                days_elapsed: 8,
                remaining_days: 23,
                is_current_period: true,
                previous_period_date: period_start,
                next_period_date: period_start,
                income_override_minor: None,
            },
            income: IncomeOverview {
                effective_income_minor: 5_000_000,
                income_source: "fixed".to_string(),
                expected_monthly_income_minor: 5_000_000,
                actual_income_minor: 0,
                actual_income_booked_minor: 0,
                actual_income_pending_minor: 0,
                rolling_avg_income_minor: 0,
                rolling_avg_months: 3,
                income_override_minor: None,
            },
            buckets: vec![BucketOverview {
                id: Uuid::nil(),
                name: "Needs".to_string(),
                slug: "needs".to_string(),
                target_percentage_bps: 5000,
                color: "#10b981".to_string(),
                sort_order: 1,
                target_amount_minor: 2_500_000,
                spent_booked_minor: 500_000,
                spent_pending_minor: 0,
                spent_total_minor: 500_000,
                remaining_minor: 2_000_000,
                utilization_bps: 2000,
                categories: vec![CategorySpendingItem {
                    id: Uuid::nil(),
                    name: "Housing".to_string(),
                    color: None,
                    spent_booked_minor: 500_000,
                    spent_pending_minor: 0,
                    spent_total_minor: 500_000,
                    transaction_count: 1,
                }],
            }],
            total_spent_booked_minor: 500_000,
            total_spent_pending_minor: 0,
            total_spent_minor: 500_000,
            uncategorized_spent_booked_minor: 0,
            uncategorized_spent_pending_minor: 0,
            uncategorized_spent_minor: 0,
            net_cashflow_minor: -500_000,
            safe_to_spend: SafeToSpendBreakdown {
                safe_to_spend_minor: 1_500_000,
                daily_safe_to_spend_minor: 65_217,
                binding_constraint: "budget".to_string(),
                budget_safe_to_spend_minor: 1_500_000,
                discretionary_allocation_minor: 1_500_000,
                discretionary_spent_minor: 0,
                uncovered_needs_overrun_minor: 0,
                uncategorized_expenses_minor: 0,
                liquidity_cap_minor: 2_000_000,
                liquid_checking_balance_minor: 2_000_000,
                unpaid_credit_card_balances_minor: 0,
                reserved_unpaid_recurring_bills_minor: 0,
                pending_outflows_minor: 0,
                remaining_days: 23,
            },
            recurring_summary: RecurringSummary {
                due_in_period_count: 0,
                paid_in_period_count: 0,
                unpaid_bills_count: 0,
                reserved_unpaid_bills_minor: 0,
            },
            fx_status: FxStatusSummary {
                latest_rate_date: None,
                cached_rates_count: 0,
                has_fallback_conversions: false,
                has_foreign_currencies: false,
            },
        };

        let csv = render_budget_csv(&overview);
        assert!(csv.contains("row_type,period_start,period_end,bucket_name,category_name"));
        assert!(csv.contains("bucket,2026-12-01,2026-12-31,Needs,,50.00,2500000,25000.00"));
        assert!(csv.contains("category,2026-12-01,2026-12-31,Needs,Housing,,,"));
        assert!(csv.contains("safe_to_spend,2026-12-01,2026-12-31,,,,5000000,50000.00,500000,0,500000,5000.00,1500000,15000.00,NOK,"));
    }
}
