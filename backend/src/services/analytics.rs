use std::collections::HashMap;

use chrono::{Duration, NaiveDate, Utc};
use serde::Serialize;
use sqlx::PgPool;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    error::AppError,
    services::{
        budget::{completed_cycles_with_history, compute_budget_cycle, ensure_active_plan, first_transaction_date, get_budget_overview},
        fx::{convert_minor_amount, get_fx_rate},
    },
};

#[derive(Debug, Clone, Serialize, ToSchema, PartialEq, Eq)]
pub struct SpendingBreakdownItem {
    pub key: String,
    pub label: String,
    pub id: Option<Uuid>,
    pub bucket_name: Option<String>,
    pub color: Option<String>,
    pub spent_minor: i64,
    pub share_bps: i32,
    pub transaction_count: i64,
}

#[derive(Debug, Clone, Serialize, ToSchema, PartialEq, Eq)]
pub struct SpendingBreakdownResponse {
    pub base_currency: String,
    pub date_from: NaiveDate,
    pub date_to: NaiveDate,
    pub group_by: String,
    pub total_spent_minor: i64,
    pub transaction_count: i64,
    pub items: Vec<SpendingBreakdownItem>,
}

#[derive(Debug, Clone, Serialize, ToSchema, PartialEq, Eq)]
pub struct CashflowTrendPoint {
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub label: String,
    pub income_minor: i64,
    pub expense_minor: i64,
    pub net_cashflow_minor: i64,
    pub savings_rate_bps: Option<i32>,
    pub transaction_count: i64,
}

#[derive(Debug, Clone, Serialize, ToSchema, PartialEq, Eq)]
pub struct CashflowTrendsResponse {
    pub base_currency: String,
    pub months: i16,
    pub points: Vec<CashflowTrendPoint>,
    pub average_income_minor: i64,
    pub average_expense_minor: i64,
    pub average_net_cashflow_minor: i64,
}

#[derive(Debug, Clone, Serialize, ToSchema, PartialEq, Eq)]
pub struct BalanceHistoryPoint {
    pub date: NaiveDate,
    pub balance_minor: i64,
}

#[derive(Debug, Clone, Serialize, ToSchema, PartialEq, Eq)]
pub struct BalanceHistoryAccount {
    pub id: Uuid,
    pub name: String,
    pub account_type: String,
    pub currency: String,
    pub current_balance_minor: i64,
}

#[derive(Debug, Clone, Serialize, ToSchema, PartialEq, Eq)]
pub struct BalanceHistoryResponse {
    pub base_currency: String,
    pub date_from: NaiveDate,
    pub date_to: NaiveDate,
    pub current_balance_minor: i64,
    pub start_balance_minor: i64,
    pub change_minor: i64,
    pub change_bps: i32,
    pub accounts: Vec<BalanceHistoryAccount>,
    pub points: Vec<BalanceHistoryPoint>,
}

#[derive(Debug, Clone, Serialize, ToSchema, PartialEq, Eq)]
pub struct HealthMetric {
    pub key: String,
    pub label: String,
    pub score: i32,
    pub weight_pct: i32,
    pub status: String,
    pub value_label: String,
    pub target_label: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, ToSchema, PartialEq, Eq)]
pub struct FinancialHealthResponse {
    pub base_currency: String,
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub overall_score: i32,
    pub grade: String,
    pub metrics: Vec<HealthMetric>,
    pub insights: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct FinancialHealthInput {
    pub base_currency: String,
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub avg_income_minor: i64,
    pub avg_expense_minor: i64,
    pub avg_net_cashflow_minor: i64,
    pub liquid_cash_minor: i64,
    pub unpaid_credit_card_minor: i64,
    pub effective_monthly_income_minor: i64,
    pub monthly_recurring_bills_minor: i64,
    pub total_spent_minor: i64,
    pub uncategorized_spent_minor: i64,
    pub bucket_utilizations_bps: Vec<(String, i32)>,
}

#[derive(Debug, Clone)]
pub struct AnalyticsTxRow {
    pub booking_date: NaiveDate,
    pub kind: String,
    pub base_amount_minor: i64,
    pub category_id: Option<Uuid>,
    pub category_name: Option<String>,
    pub category_color: Option<String>,
    pub bucket_id: Option<Uuid>,
    pub bucket_name: Option<String>,
    pub bucket_color: Option<String>,
    pub merchant_normalized: Option<String>,
    pub merchant_raw: Option<String>,
}

#[derive(sqlx::FromRow)]
struct AnalyticsTxDbRow {
    booking_date: NaiveDate,
    kind: String,
    base_amount_minor: i64,
    category_id: Option<Uuid>,
    category_name: Option<String>,
    category_color: Option<String>,
    bucket_id: Option<Uuid>,
    bucket_name: Option<String>,
    bucket_color: Option<String>,
    merchant_normalized: Option<String>,
    merchant_raw: Option<String>,
}

impl From<AnalyticsTxDbRow> for AnalyticsTxRow {
    fn from(r: AnalyticsTxDbRow) -> Self {
        Self {
            booking_date: r.booking_date,
            kind: r.kind,
            base_amount_minor: r.base_amount_minor,
            category_id: r.category_id,
            category_name: r.category_name,
            category_color: r.category_color,
            bucket_id: r.bucket_id,
            bucket_name: r.bucket_name,
            bucket_color: r.bucket_color,
            merchant_normalized: r.merchant_normalized,
            merchant_raw: r.merchant_raw,
        }
    }
}

/// Pure aggregator for spending breakdown by `category`, `bucket`, or `merchant`.
pub fn aggregate_spending_breakdown(
    base_currency: &str,
    date_from: NaiveDate,
    date_to: NaiveDate,
    group_by: &str,
    txs: &[AnalyticsTxRow],
) -> SpendingBreakdownResponse {
    struct Accum {
        label: String,
        id: Option<Uuid>,
        bucket_name: Option<String>,
        color: Option<String>,
        spent_minor: i64,
        transaction_count: i64,
    }

    let mut groups: HashMap<String, Accum> = HashMap::new();
    let mut total_spent_minor = 0_i64;
    let mut total_tx_count = 0_i64;

    for tx in txs {
        if tx.kind != "expense" {
            continue;
        }
        let spent = -tx.base_amount_minor;
        if spent == 0 {
            continue;
        }
        total_spent_minor += spent;
        total_tx_count += 1;

        let (key, label, id, bucket_name, color) = match group_by {
            "bucket" => match (tx.bucket_id, tx.bucket_name.as_deref()) {
                (Some(bid), Some(bname)) => (
                    bid.to_string(),
                    bname.to_string(),
                    Some(bid),
                    Some(bname.to_string()),
                    tx.bucket_color.clone(),
                ),
                _ => (
                    "uncategorized".to_string(),
                    "Uncategorized".to_string(),
                    None,
                    None,
                    None,
                ),
            },
            "merchant" => {
                let raw_name = tx
                    .merchant_normalized
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .or_else(|| {
                        tx.merchant_raw
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                    })
                    .unwrap_or("Unknown Merchant");
                let key = raw_name.to_ascii_lowercase();
                (key, raw_name.to_string(), None, None, None)
            }
            _ => match (tx.category_id, tx.category_name.as_deref()) {
                (Some(cid), Some(cname)) => (
                    cid.to_string(),
                    cname.to_string(),
                    Some(cid),
                    tx.bucket_name.clone(),
                    tx.category_color.clone(),
                ),
                _ => (
                    "uncategorized".to_string(),
                    "Uncategorized".to_string(),
                    None,
                    None,
                    None,
                ),
            },
        };

        let entry = groups.entry(key).or_insert(Accum {
            label,
            id,
            bucket_name,
            color,
            spent_minor: 0,
            transaction_count: 0,
        });
        entry.spent_minor += spent;
        entry.transaction_count += 1;
    }

    let mut items: Vec<SpendingBreakdownItem> = groups
        .into_iter()
        .map(|(key, acc)| {
            let share_bps = if total_spent_minor > 0 {
                ((acc.spent_minor as i128 * 10_000) / total_spent_minor as i128) as i32
            } else {
                0
            };
            SpendingBreakdownItem {
                key,
                label: acc.label,
                id: acc.id,
                bucket_name: acc.bucket_name,
                color: acc.color,
                spent_minor: acc.spent_minor,
                share_bps,
                transaction_count: acc.transaction_count,
            }
        })
        .collect();

    items.sort_by(|a, b| {
        b.spent_minor
            .cmp(&a.spent_minor)
            .then_with(|| a.label.cmp(&b.label))
    });

    SpendingBreakdownResponse {
        base_currency: base_currency.to_string(),
        date_from,
        date_to,
        group_by: group_by.to_string(),
        total_spent_minor,
        transaction_count: total_tx_count,
        items,
    }
}

/// Pure aggregator for multi-period cashflow trends aligned to the user's budget cycle.
pub fn aggregate_cashflow_trends(
    base_currency: &str,
    months: i16,
    cycle_start_day: u32,
    anchor_date: NaiveDate,
    today: NaiveDate,
    txs: &[AnalyticsTxRow],
) -> CashflowTrendsResponse {
    let count = months.clamp(1, 24) as usize;
    let mut windows = Vec::with_capacity(count);
    let mut cursor_date = anchor_date;
    for _ in 0..count {
        let cycle = compute_budget_cycle(cursor_date, cycle_start_day, today);
        cursor_date = cycle.previous_period_date;
        windows.push(cycle);
    }
    windows.reverse();

    let mut points: Vec<CashflowTrendPoint> = windows
        .iter()
        .map(|w| CashflowTrendPoint {
            period_start: w.period_start,
            period_end: w.period_end,
            label: w.period_start.format("%b %Y").to_string(),
            income_minor: 0,
            expense_minor: 0,
            net_cashflow_minor: 0,
            savings_rate_bps: None,
            transaction_count: 0,
        })
        .collect();

    for tx in txs {
        let Some(idx) = points
            .iter()
            .position(|p| tx.booking_date >= p.period_start && tx.booking_date <= p.period_end)
        else {
            continue;
        };

        let p = &mut points[idx];
        if tx.kind == "income" && tx.base_amount_minor > 0 {
            p.income_minor += tx.base_amount_minor;
            p.transaction_count += 1;
        } else if tx.kind == "expense" {
            p.expense_minor += -tx.base_amount_minor;
            p.transaction_count += 1;
        }
    }

    let mut total_income = 0_i64;
    let mut total_expense = 0_i64;
    let mut total_net = 0_i64;

    for p in &mut points {
        p.net_cashflow_minor = p.income_minor - p.expense_minor;
        p.savings_rate_bps = if p.income_minor > 0 {
            Some(((p.net_cashflow_minor as i128 * 10_000) / p.income_minor as i128) as i32)
        } else {
            None
        };
        total_income += p.income_minor;
        total_expense += p.expense_minor;
        total_net += p.net_cashflow_minor;
    }

    let divisor = points.len().max(1) as i64;

    CashflowTrendsResponse {
        base_currency: base_currency.to_string(),
        months: count as i16,
        points,
        average_income_minor: total_income / divisor,
        average_expense_minor: total_expense / divisor,
        average_net_cashflow_minor: total_net / divisor,
    }
}

pub async fn get_spending_breakdown(
    db: &PgPool,
    user_id: Uuid,
    base_currency: &str,
    period_date: Option<NaiveDate>,
    date_from: Option<NaiveDate>,
    date_to: Option<NaiveDate>,
    group_by: Option<&str>,
    include_pending: bool,
) -> Result<SpendingBreakdownResponse, AppError> {
    let norm_group = match group_by.map(str::trim).filter(|s| !s.is_empty()) {
        None => "category".to_string(),
        Some(g) => {
            let lower = g.to_ascii_lowercase();
            if matches!(lower.as_str(), "category" | "bucket" | "merchant") {
                lower
            } else {
                return Err(AppError::BadRequest(
                    "group_by must be one of: category, bucket, merchant.".to_string(),
                ));
            }
        }
    };

    let (resolved_from, resolved_to) = match (date_from, date_to) {
        (Some(from), Some(to)) => {
            if from > to {
                return Err(AppError::BadRequest(
                    "date_from must be on or before date_to.".to_string(),
                ));
            }
            (from, to)
        }
        (Some(_), None) | (None, Some(_)) => {
            return Err(AppError::BadRequest(
                "Both date_from and date_to must be provided together.".to_string(),
            ));
        }
        (None, None) => {
            let today = Utc::now().date_naive();
            let plan = ensure_active_plan(db, user_id).await?;
            let cycle = compute_budget_cycle(
                period_date.unwrap_or(today),
                plan.cycle_start_day.clamp(1, 28) as u32,
                today,
            );
            (cycle.period_start, cycle.period_end)
        }
    };

    let rows = sqlx::query_as::<_, AnalyticsTxDbRow>(
        r#"
        SELECT
            t.booking_date,
            t.kind,
            t.base_amount_minor,
            t.category_id,
            c.name AS category_name,
            c.color AS category_color,
            b.id AS bucket_id,
            b.name AS bucket_name,
            b.color AS bucket_color,
            t.merchant_normalized,
            t.merchant_raw
        FROM transactions t
        JOIN accounts a ON a.id = t.account_id
        LEFT JOIN categories c ON c.id = t.category_id
        LEFT JOIN budget_buckets b ON b.id = c.bucket_id
        WHERE t.user_id = $1
          AND a.user_id = $1
          AND a.include_in_budget = true
          AND a.is_archived = false
          AND t.kind = 'expense'
          AND ($4 = true OR t.status = 'booked')
          AND t.booking_date >= $2
          AND t.booking_date <= $3
        "#,
    )
    .bind(user_id)
    .bind(resolved_from)
    .bind(resolved_to)
    .bind(include_pending)
    .fetch_all(db)
    .await?;

    let mapped: Vec<AnalyticsTxRow> = rows.into_iter().map(Into::into).collect();
    Ok(aggregate_spending_breakdown(
        base_currency,
        resolved_from,
        resolved_to,
        &norm_group,
        &mapped,
    ))
}

pub async fn get_cashflow_trends(
    db: &PgPool,
    user_id: Uuid,
    base_currency: &str,
    months: Option<i16>,
    period_date: Option<NaiveDate>,
    include_pending: bool,
) -> Result<CashflowTrendsResponse, AppError> {
    let requested_months = months.unwrap_or(6);
    if !(1..=24).contains(&requested_months) {
        return Err(AppError::BadRequest(
            "months must be between 1 and 24.".to_string(),
        ));
    }

    let today = Utc::now().date_naive();
    let plan = ensure_active_plan(db, user_id).await?;
    let cycle_start_day = plan.cycle_start_day.clamp(1, 28) as u32;
    let anchor_date = period_date.unwrap_or(today);

    let mut earliest_start = compute_budget_cycle(anchor_date, cycle_start_day, today).period_start;
    let mut cursor = anchor_date;
    for _ in 0..requested_months {
        let c = compute_budget_cycle(cursor, cycle_start_day, today);
        earliest_start = c.period_start;
        cursor = c.previous_period_date;
    }
    let latest_end = compute_budget_cycle(anchor_date, cycle_start_day, today).period_end;

    let rows = sqlx::query_as::<_, AnalyticsTxDbRow>(
        r#"
        SELECT
            t.booking_date,
            t.kind,
            t.base_amount_minor,
            t.category_id,
            c.name AS category_name,
            c.color AS category_color,
            b.id AS bucket_id,
            b.name AS bucket_name,
            b.color AS bucket_color,
            t.merchant_normalized,
            t.merchant_raw
        FROM transactions t
        JOIN accounts a ON a.id = t.account_id
        LEFT JOIN categories c ON c.id = t.category_id
        LEFT JOIN budget_buckets b ON b.id = c.bucket_id
        WHERE t.user_id = $1
          AND a.user_id = $1
          AND a.include_in_budget = true
          AND a.is_archived = false
          AND t.kind IN ('income', 'expense')
          AND ($4 = true OR t.status = 'booked')
          AND t.booking_date >= $2
          AND t.booking_date <= $3
        "#,
    )
    .bind(user_id)
    .bind(earliest_start)
    .bind(latest_end)
    .bind(include_pending)
    .fetch_all(db)
    .await?;

    let mapped: Vec<AnalyticsTxRow> = rows.into_iter().map(Into::into).collect();
    Ok(aggregate_cashflow_trends(
        base_currency,
        requested_months,
        cycle_start_day,
        anchor_date,
        today,
        &mapped,
    ))
}

#[derive(sqlx::FromRow)]
struct BalanceAccountRow {
    id: Uuid,
    name: String,
    account_type: String,
    currency: String,
    booked_balance_minor: i64,
}

#[derive(sqlx::FromRow)]
struct BalanceTxRow {
    booking_date: NaiveDate,
    base_amount_minor: i64,
}

#[derive(sqlx::FromRow)]
struct HealthAccountRow {
    account_type: String,
    currency: String,
    booked_balance_minor: i64,
}

#[derive(sqlx::FromRow)]
struct HealthRecurringRow {
    kind: String,
    expected_amount_minor: i64,
    currency: String,
    frequency: String,
}

/// Reconstructs daily balance points in chronological order by walking backwards from `date_to`
/// down to `date_from` using `daily_net_changes`.
pub fn compute_balance_series(
    current_balance_minor: i64,
    daily_net_changes: &HashMap<NaiveDate, i64>,
    date_from: NaiveDate,
    date_to: NaiveDate,
) -> Vec<BalanceHistoryPoint> {
    if date_from > date_to {
        return Vec::new();
    }

    let total_days = (date_to - date_from).num_days() as usize + 1;
    let mut points = Vec::with_capacity(total_days);
    let mut running_balance = current_balance_minor;
    let mut day = date_to;

    loop {
        points.push(BalanceHistoryPoint {
            date: day,
            balance_minor: running_balance,
        });
        if day == date_from {
            break;
        }
        let net_change = daily_net_changes.get(&day).copied().unwrap_or(0);
        running_balance -= net_change;
        day -= Duration::days(1);
    }

    points.reverse();
    points
}

pub async fn get_balance_history(
    db: &PgPool,
    user_id: Uuid,
    base_currency: &str,
    days: Option<i64>,
    account_id: Option<Uuid>,
) -> Result<BalanceHistoryResponse, AppError> {
    let clamped_days = days.unwrap_or(90).clamp(7, 365);
    let today = Utc::now().date_naive();
    let date_from = today - Duration::days(clamped_days);

    let account_rows = sqlx::query_as::<_, BalanceAccountRow>(
        r#"
        SELECT id,
               COALESCE(NULLIF(TRIM(display_name), ''), name) AS name,
               account_type,
               TRIM(currency) AS currency,
               booked_balance_minor
        FROM accounts
        WHERE user_id = $1
          AND is_archived = false
        ORDER BY created_at ASC, name ASC
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    if let Some(target_id) = account_id
        && !account_rows.iter().any(|row| row.id == target_id)
    {
        return Err(AppError::NotFound("Account not found.".to_string()));
    }

    let mut accounts = Vec::with_capacity(account_rows.len());
    let mut account_ids = Vec::with_capacity(account_rows.len());
    let mut current_balance_minor = 0_i64;

    for acct in account_rows {
        let include_in_series = account_id.is_none() || account_id == Some(acct.id);
        if include_in_series {
            let fx = get_fx_rate(db, today, &acct.currency, base_currency).await?;
            let converted = convert_minor_amount(
                acct.booked_balance_minor,
                &acct.currency,
                base_currency,
                fx.rate,
            );
            current_balance_minor += converted;
            account_ids.push(acct.id);
        }
        accounts.push(BalanceHistoryAccount {
            id: acct.id,
            name: acct.name,
            account_type: acct.account_type,
            currency: acct.currency,
            current_balance_minor: acct.booked_balance_minor,
        });
    }

    let mut daily_net_changes: HashMap<NaiveDate, i64> = HashMap::new();
    if !account_ids.is_empty() {
        let tx_rows = sqlx::query_as::<_, BalanceTxRow>(
            r#"
            SELECT booking_date, base_amount_minor
            FROM transactions
            WHERE user_id = $1
              AND account_id = ANY($2)
              AND status = 'booked'
              AND booking_date > $3
              AND booking_date <= $4
            "#,
        )
        .bind(user_id)
        .bind(&account_ids)
        .bind(date_from)
        .bind(today)
        .fetch_all(db)
        .await?;

        for row in tx_rows {
            *daily_net_changes.entry(row.booking_date).or_insert(0) += row.base_amount_minor;
        }
    }

    let points =
        compute_balance_series(current_balance_minor, &daily_net_changes, date_from, today);
    let start_balance_minor = points
        .first()
        .map(|p| p.balance_minor)
        .unwrap_or(current_balance_minor);
    let change_minor = current_balance_minor - start_balance_minor;
    let change_bps = if start_balance_minor != 0 {
        ((change_minor as i128 * 10_000) / start_balance_minor.abs() as i128)
            .clamp(i32::MIN as i128, i32::MAX as i128) as i32
    } else {
        0
    };

    Ok(BalanceHistoryResponse {
        base_currency: base_currency.to_string(),
        date_from,
        date_to: today,
        current_balance_minor,
        start_balance_minor,
        change_minor,
        change_bps,
        accounts,
        points,
    })
}

fn metric_status(score: i32) -> String {
    if score >= 70 {
        "healthy".to_string()
    } else if score >= 45 {
        "caution".to_string()
    } else {
        "warning".to_string()
    }
}

/// Pure scorer computing the 5 financial health metrics, weighted overall score, grade, and insights.
pub fn compute_financial_health(input: &FinancialHealthInput) -> FinancialHealthResponse {
    // 1. Savings rate (weight 25)
    let (savings_score, savings_value_label, savings_pct_opt) = if input.avg_income_minor <= 0 {
        (0, "No income".to_string(), None)
    } else {
        let rate = input.avg_net_cashflow_minor as f64 / input.avg_income_minor as f64;
        let score = if rate >= 0.20 {
            100
        } else if rate >= 0.0 {
            (20.0 + (rate / 0.20) * 80.0).round() as i32
        } else {
            0
        }
        .clamp(0, 100);
        let pct = rate * 100.0;
        (score, format!("{pct:.1}%"), Some(pct))
    };

    // 2. Emergency runway (weight 25)
    let (runway_score, runway_value_label, runway_months_opt) = if input.liquid_cash_minor <= 0 {
        (0, "0.0 mo".to_string(), Some(0.0))
    } else if input.avg_expense_minor <= 0 {
        (100, "6.0+ mo".to_string(), None)
    } else {
        let months = input.liquid_cash_minor as f64 / input.avg_expense_minor as f64;
        let score = if months >= 6.0 {
            100.0
        } else if months >= 3.0 {
            70.0 + ((months - 3.0) / 3.0) * 30.0
        } else if months >= 1.0 {
            40.0 + ((months - 1.0) / 2.0) * 30.0
        } else {
            months * 40.0
        }
        .round()
        .clamp(0.0, 100.0) as i32;
        (score, format!("{months:.1} mo"), Some(months))
    };

    // 3. Budget discipline (weight 20)
    let mut overrun_names = Vec::new();
    let mut overrun_penalty = 0.0_f64;
    for (name, util_bps) in &input.bucket_utilizations_bps {
        if *util_bps > 10_000 {
            overrun_names.push(name.clone());
            let excess_ratio = (*util_bps - 10_000) as f64 / 10_000.0;
            overrun_penalty += 10.0 + excess_ratio * 30.0;
        }
    }
    let uncat_ratio = if input.total_spent_minor > 0 {
        (input.uncategorized_spent_minor.max(0) as f64 / input.total_spent_minor as f64)
            .clamp(0.0, 1.0)
    } else {
        0.0
    };
    let uncat_penalty = uncat_ratio * 60.0;
    let discipline_score = (100.0 - overrun_penalty - uncat_penalty)
        .round()
        .clamp(0.0, 100.0) as i32;
    let uncat_pct = uncat_ratio * 100.0;
    let discipline_value_label = format!(
        "{} overrun(s), {:.0}% uncat.",
        overrun_names.len(),
        uncat_pct
    );

    // 4. Credit coverage (weight 15)
    let (credit_score, credit_value_label, credit_ratio_opt) = if input.unpaid_credit_card_minor
        <= 0
    {
        (100, "Debt-free".to_string(), None)
    } else {
        let ratio =
            input.liquid_cash_minor.max(0) as f64 / input.unpaid_credit_card_minor as f64;
        let score = if ratio >= 3.0 {
            95
        } else if ratio >= 1.0 {
            (60.0 + ((ratio - 1.0) / 2.0) * 35.0).round() as i32
        } else {
            15
        };
        (score, format!("{ratio:.1}x"), Some(ratio))
    };

    // 5. Fixed costs ratio (weight 15)
    let (fixed_score, fixed_value_label, fixed_pct_opt) =
        if input.effective_monthly_income_minor <= 0 {
            if input.monthly_recurring_bills_minor <= 0 {
                (100, "0.0%".to_string(), Some(0.0))
            } else {
                (15, "No income set".to_string(), None)
            }
        } else {
            let ratio = input.monthly_recurring_bills_minor.max(0) as f64
                / input.effective_monthly_income_minor as f64;
            let score = if ratio <= 0.50 {
                100.0
            } else if ratio <= 0.70 {
                100.0 - ((ratio - 0.50) / 0.20) * 50.0
            } else if ratio <= 0.80 {
                50.0 - ((ratio - 0.70) / 0.10) * 35.0
            } else {
                15.0
            }
            .round()
            .clamp(0.0, 100.0) as i32;
            let pct = ratio * 100.0;
            (score, format!("{pct:.1}%"), Some(pct))
        };

    let metrics = vec![
        HealthMetric {
            key: "savings_rate".to_string(),
            label: "Savings Rate".to_string(),
            score: savings_score,
            weight_pct: 25,
            status: metric_status(savings_score),
            value_label: savings_value_label,
            target_label: ">= 20%".to_string(),
            description: "Average net cashflow relative to income over the last 3 budget periods."
                .to_string(),
        },
        HealthMetric {
            key: "emergency_runway".to_string(),
            label: "Emergency Runway".to_string(),
            score: runway_score,
            weight_pct: 25,
            status: metric_status(runway_score),
            value_label: runway_value_label,
            target_label: ">= 6.0 mo".to_string(),
            description:
                "Months of average monthly expenses covered by checking and savings balances."
                    .to_string(),
        },
        HealthMetric {
            key: "budget_discipline".to_string(),
            label: "Budget Discipline".to_string(),
            score: discipline_score,
            weight_pct: 20,
            status: metric_status(discipline_score),
            value_label: discipline_value_label,
            target_label: "0 overruns, <10% uncat.".to_string(),
            description:
                "Adherence to bucket allocations and share of categorized expenses this period."
                    .to_string(),
        },
        HealthMetric {
            key: "credit_coverage".to_string(),
            label: "Credit Coverage".to_string(),
            score: credit_score,
            weight_pct: 15,
            status: metric_status(credit_score),
            value_label: credit_value_label,
            target_label: "Debt-free or >= 3.0x".to_string(),
            description:
                "Liquid checking and savings cash relative to unpaid credit card balances."
                    .to_string(),
        },
        HealthMetric {
            key: "fixed_costs_ratio".to_string(),
            label: "Fixed Costs Ratio".to_string(),
            score: fixed_score,
            weight_pct: 15,
            status: metric_status(fixed_score),
            value_label: fixed_value_label,
            target_label: "<= 50%".to_string(),
            description:
                "Monthly equivalent of active recurring bills and subscriptions versus effective income."
                    .to_string(),
        },
    ];

    let weighted_sum: i32 = metrics.iter().map(|m| m.score * m.weight_pct).sum();
    let overall_score = ((weighted_sum + 50) / 100).clamp(0, 100);
    let grade = if overall_score >= 80 {
        "Excellent".to_string()
    } else if overall_score >= 65 {
        "Good".to_string()
    } else if overall_score >= 45 {
        "Fair".to_string()
    } else {
        "Needs Attention".to_string()
    };

    let mut insights = Vec::new();
    match savings_pct_opt {
        None => insights.push(
            "No income recorded across the last 3 periods; categorize income transactions to track your savings rate.".to_string(),
        ),
        Some(pct) if savings_score < 70 => insights.push(format!(
            "Your 3-period average savings rate is {pct:.1}%, below the 20.0% target."
        )),
        Some(pct) => insights.push(format!(
            "Strong savings rate: you saved {pct:.1}% of income on average over the last 3 periods."
        )),
    }

    if let Some(months) = runway_months_opt {
        if months < 3.0 {
            insights.push(format!(
                "Liquid reserves cover {months:.1} months of average expenses; aim for 3–6 months."
            ));
        } else if months >= 6.0 {
            insights.push(format!(
                "Emergency reserves cover {months:.1} months of expenses, exceeding the 6.0-month benchmark."
            ));
        }
    }

    if !overrun_names.is_empty() {
        insights.push(format!(
            "{} budget bucket(s) exceeded 100% utilization ({}); review spending in those categories.",
            overrun_names.len(),
            overrun_names.join(", ")
        ));
    } else if uncat_pct >= 15.0 {
        insights.push(format!(
            "{uncat_pct:.0}% of current-period expenses are uncategorized; categorizing them sharpens budget tracking."
        ));
    }

    if let Some(ratio) = credit_ratio_opt {
        if ratio < 1.0 {
            insights.push(format!(
                "Liquid cash covers only {ratio:.1}x of your unpaid credit card debt; prioritize paying down card balances."
            ));
        }
    }

    if let Some(pct) = fixed_pct_opt {
        if pct > 50.0 {
            insights.push(format!(
                "Recurring bills and subscriptions consume {pct:.1}% of effective monthly income (target <= 50%)."
            ));
        }
    } else {
        insights.push(
            "Active recurring bills exist without an effective monthly income configured in your budget plan.".to_string(),
        );
    }

    if insights.len() < 2 {
        insights.push(format!(
            "Overall financial health score is {overall_score}/100 ({grade}) with {uncat_pct:.0}% uncategorized spending."
        ));
    }
    insights.truncate(4);

    FinancialHealthResponse {
        base_currency: input.base_currency.clone(),
        period_start: input.period_start,
        period_end: input.period_end,
        overall_score,
        grade,
        metrics,
        insights,
    }
}

pub async fn get_financial_health(
    db: &PgPool,
    user_id: Uuid,
    base_currency: &str,
) -> Result<FinancialHealthResponse, AppError> {
    let today = Utc::now().date_naive();
    let overview = get_budget_overview(db, user_id, base_currency, None).await?;
    // The current cycle is left out of the averages, since it is not finished
    let trends = get_cashflow_trends(db, user_id, base_currency, Some(4), None, true).await?;
    let first_date = first_transaction_date(db, user_id).await?;
    let (average_start, _) =
        completed_cycles_with_history(overview.period.period_start, 3, first_date);
    let averaged: Vec<&CashflowTrendPoint> = trends
        .points
        .iter()
        .filter(|p| {
            p.period_start >= average_start && p.period_start < overview.period.period_start
        })
        .collect();
    let cycle_count = averaged.len().max(1) as i64;
    let avg_income_minor = averaged.iter().map(|p| p.income_minor).sum::<i64>() / cycle_count;
    let avg_expense_minor = averaged.iter().map(|p| p.expense_minor).sum::<i64>() / cycle_count;

    let account_rows = sqlx::query_as::<_, HealthAccountRow>(
        r#"
        SELECT account_type, TRIM(currency) AS currency, booked_balance_minor
        FROM accounts
        WHERE user_id = $1
          AND is_archived = false
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let mut liquid_cash_minor = 0_i64;
    let mut unpaid_credit_card_minor = 0_i64;
    for acct in account_rows {
        let fx = get_fx_rate(db, today, &acct.currency, base_currency).await?;
        let balance_base = convert_minor_amount(
            acct.booked_balance_minor,
            &acct.currency,
            base_currency,
            fx.rate,
        );
        match acct.account_type.as_str() {
            "checking" | "savings" => liquid_cash_minor += balance_base,
            "credit_card" => unpaid_credit_card_minor += (-balance_base).max(0),
            _ => {}
        }
    }

    let recurring_rows = sqlx::query_as::<_, HealthRecurringRow>(
        r#"
        SELECT kind, expected_amount_minor, TRIM(currency) AS currency, frequency
        FROM recurring_items
        WHERE user_id = $1
          AND is_active = true
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let mut monthly_recurring_bills_minor = 0_i64;
    for item in recurring_rows {
        if !matches!(item.kind.as_str(), "bill" | "subscription") {
            continue;
        }
        let fx = get_fx_rate(db, today, &item.currency, base_currency).await?;
        let converted = convert_minor_amount(
            item.expected_amount_minor,
            &item.currency,
            base_currency,
            fx.rate,
        )
        .max(0);
        let monthly_equiv = match item.frequency.trim().to_ascii_lowercase().as_str() {
            "quarterly" => converted / 3,
            "yearly" => converted / 12,
            _ => converted,
        };
        monthly_recurring_bills_minor += monthly_equiv;
    }

    let bucket_utilizations_bps = overview
        .buckets
        .iter()
        .map(|b| (b.name.clone(), b.utilization_bps))
        .collect();

    Ok(compute_financial_health(&FinancialHealthInput {
        base_currency: base_currency.to_string(),
        period_start: overview.period.period_start,
        period_end: overview.period.period_end,
        avg_income_minor,
        avg_expense_minor,
        avg_net_cashflow_minor: avg_income_minor - avg_expense_minor,
        liquid_cash_minor,
        unpaid_credit_card_minor,
        effective_monthly_income_minor: overview.income.effective_income_minor,
        monthly_recurring_bills_minor,
        total_spent_minor: overview.total_spent_minor,
        uncategorized_spent_minor: overview.uncategorized_spent_minor,
        bucket_utilizations_bps,
    }))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use chrono::NaiveDate;
    use uuid::Uuid;

    use super::{
        AnalyticsTxRow, FinancialHealthInput, aggregate_cashflow_trends,
        aggregate_spending_breakdown, compute_balance_series, compute_financial_health,
    };

    fn sample_tx(
        date: NaiveDate,
        kind: &str,
        base_amount_minor: i64,
        cat: Option<(Uuid, &str)>,
        bucket: Option<(Uuid, &str)>,
        merchant: Option<&str>,
    ) -> AnalyticsTxRow {
        AnalyticsTxRow {
            booking_date: date,
            kind: kind.to_string(),
            base_amount_minor,
            category_id: cat.map(|c| c.0),
            category_name: cat.map(|c| c.1.to_string()),
            category_color: None,
            bucket_id: bucket.map(|b| b.0),
            bucket_name: bucket.map(|b| b.1.to_string()),
            bucket_color: None,
            merchant_normalized: merchant.map(str::to_string),
            merchant_raw: merchant.map(str::to_string),
        }
    }

    #[test]
    fn spending_breakdown_groups_and_excludes_transfers() {
        let groc_id = Uuid::new_v4();
        let dining_id = Uuid::new_v4();
        let needs_id = Uuid::new_v4();
        let wants_id = Uuid::new_v4();
        let d = NaiveDate::from_ymd_opt(2026, 12, 5).unwrap();

        let txs = vec![
            sample_tx(d, "expense", -300_00, Some((groc_id, "Groceries")), Some((needs_id, "Needs")), Some("rema 1000")),
            sample_tx(d, "expense", -100_00, Some((dining_id, "Dining")), Some((wants_id, "Wants")), Some("cafe")),
            sample_tx(d, "expense", -100_00, None, None, None),
            sample_tx(d, "transfer", -500_00, None, None, Some("internal")),
            sample_tx(d, "income", 2_000_00, None, None, Some("salary")),
        ];

        let by_cat = aggregate_spending_breakdown("NOK", d, d, "category", &txs);
        assert_eq!(by_cat.total_spent_minor, 500_00);
        assert_eq!(by_cat.transaction_count, 3);
        assert_eq!(by_cat.items[0].label, "Groceries");
        assert_eq!(by_cat.items[0].share_bps, 6000);
        assert_eq!(by_cat.items[2].label, "Uncategorized");

        let by_bucket = aggregate_spending_breakdown("NOK", d, d, "bucket", &txs);
        assert_eq!(by_bucket.items.len(), 3);
        assert_eq!(by_bucket.items[0].label, "Needs");
        assert_eq!(by_bucket.items[0].spent_minor, 300_00);
    }

    #[test]
    fn cashflow_trends_computes_cycle_totals_and_savings_rate() {
        let d_nov = NaiveDate::from_ymd_opt(2026, 11, 10).unwrap();
        let d_dec = NaiveDate::from_ymd_opt(2026, 12, 5).unwrap();

        let txs = vec![
            sample_tx(d_nov, "income", 4_000_00, None, None, Some("salary")),
            sample_tx(d_nov, "expense", -1_000_00, None, None, Some("rent")),
            sample_tx(d_dec, "income", 5_000_00, None, None, Some("salary")),
            sample_tx(d_dec, "expense", -2_500_00, None, None, Some("rent")),
            sample_tx(d_dec, "transfer", -1_000_00, None, None, Some("cc payoff")),
        ];

        let trends = aggregate_cashflow_trends("NOK", 2, 1, d_dec, d_dec, &txs);
        assert_eq!(trends.points.len(), 2);
        assert_eq!(trends.points[0].income_minor, 4_000_00);
        assert_eq!(trends.points[0].expense_minor, 1_000_00);
        assert_eq!(trends.points[0].net_cashflow_minor, 3_000_00);
        assert_eq!(trends.points[0].savings_rate_bps, Some(7500));

        assert_eq!(trends.points[1].income_minor, 5_000_00);
        assert_eq!(trends.points[1].expense_minor, 2_500_00);
        assert_eq!(trends.points[1].net_cashflow_minor, 2_500_00);
        assert_eq!(trends.points[1].savings_rate_bps, Some(5000));

        assert_eq!(trends.average_income_minor, 4_500_00);
        assert_eq!(trends.average_expense_minor, 1_750_00);
        assert_eq!(trends.average_net_cashflow_minor, 2_750_00);
    }

    #[test]
    fn balance_series_walks_backwards_chronologically() {
        let d1 = NaiveDate::from_ymd_opt(2026, 12, 1).unwrap();
        let d2 = NaiveDate::from_ymd_opt(2026, 12, 2).unwrap();
        let d3 = NaiveDate::from_ymd_opt(2026, 12, 3).unwrap();
        let d4 = NaiveDate::from_ymd_opt(2026, 12, 4).unwrap();

        let mut net = HashMap::new();
        net.insert(d1, 9_999_00); // outside (date_from + 1..=date_to), should not be subtracted
        net.insert(d2, 2_000_00);
        net.insert(d4, -500_00);

        let points = compute_balance_series(10_000_00, &net, d1, d4);
        assert_eq!(points.len(), 4);
        assert_eq!(points[0].date, d1);
        assert_eq!(points[0].balance_minor, 8_500_00);
        assert_eq!(points[1].date, d2);
        assert_eq!(points[1].balance_minor, 10_500_00);
        assert_eq!(points[2].date, d3);
        assert_eq!(points[2].balance_minor, 10_500_00);
        assert_eq!(points[3].date, d4);
        assert_eq!(points[3].balance_minor, 10_000_00);
    }

    #[test]
    fn financial_health_scores_healthy_and_edge_cases() {
        let start = NaiveDate::from_ymd_opt(2026, 12, 1).unwrap();
        let end = NaiveDate::from_ymd_opt(2026, 12, 31).unwrap();

        let healthy = compute_financial_health(&FinancialHealthInput {
            base_currency: "NOK".to_string(),
            period_start: start,
            period_end: end,
            avg_income_minor: 50_000_00,
            avg_expense_minor: 30_000_00,
            avg_net_cashflow_minor: 20_000_00, // 40% savings
            liquid_cash_minor: 240_000_00,     // 8m runway
            unpaid_credit_card_minor: 0,
            effective_monthly_income_minor: 50_000_00,
            monthly_recurring_bills_minor: 15_000_00, // 30% fixed
            total_spent_minor: 20_000_00,
            uncategorized_spent_minor: 0,
            bucket_utilizations_bps: vec![("Needs".to_string(), 8_000), ("Wants".to_string(), 6_000)],
        });
        assert_eq!(healthy.overall_score, 100);
        assert_eq!(healthy.grade, "Excellent");
        assert_eq!(healthy.metrics.len(), 5);
        assert!(healthy.metrics.iter().all(|m| m.status == "healthy"));
        assert!((2..=4).contains(&healthy.insights.len()));

        // Zero expenses with positive liquid cash => 100 runway; negative savings => 0;
        // >80% fixed costs => 15; <1x CC coverage => 15; bucket overrun + uncategorized penalty.
        let stressed = compute_financial_health(&FinancialHealthInput {
            base_currency: "NOK".to_string(),
            period_start: start,
            period_end: end,
            avg_income_minor: 20_000_00,
            avg_expense_minor: 0,
            avg_net_cashflow_minor: -5_000_00,
            liquid_cash_minor: 5_000_00,
            unpaid_credit_card_minor: 10_000_00, // 0.5x -> 15
            effective_monthly_income_minor: 20_000_00,
            monthly_recurring_bills_minor: 18_000_00, // 90% -> 15
            total_spent_minor: 10_000_00,
            uncategorized_spent_minor: 5_000_00, // 50% uncat (-30)
            bucket_utilizations_bps: vec![("Needs".to_string(), 15_000)], // -25
        });
        let map: HashMap<&str, i32> = stressed
            .metrics
            .iter()
            .map(|m| (m.key.as_str(), m.score))
            .collect();
        assert_eq!(map["savings_rate"], 0);
        assert_eq!(map["emergency_runway"], 100);
        assert_eq!(map["budget_discipline"], 45);
        assert_eq!(map["credit_coverage"], 15);
        assert_eq!(map["fixed_costs_ratio"], 15);
        assert_eq!(stressed.grade, "Needs Attention");
        assert!((2..=4).contains(&stressed.insights.len()));

        // Zero income & zero bills edge case
        let empty = compute_financial_health(&FinancialHealthInput {
            base_currency: "NOK".to_string(),
            period_start: start,
            period_end: end,
            avg_income_minor: 0,
            avg_expense_minor: 0,
            avg_net_cashflow_minor: 0,
            liquid_cash_minor: 0,
            unpaid_credit_card_minor: 0,
            effective_monthly_income_minor: 0,
            monthly_recurring_bills_minor: 0,
            total_spent_minor: 0,
            uncategorized_spent_minor: 0,
            bucket_utilizations_bps: vec![],
        });
        let empty_map: HashMap<&str, i32> = empty
            .metrics
            .iter()
            .map(|m| (m.key.as_str(), m.score))
            .collect();
        assert_eq!(empty_map["savings_rate"], 0);
        assert_eq!(empty_map["emergency_runway"], 0);
        assert_eq!(empty_map["budget_discipline"], 100);
        assert_eq!(empty_map["credit_coverage"], 100);
        assert_eq!(empty_map["fixed_costs_ratio"], 100);
        assert!((2..=4).contains(&empty.insights.len()));
    }

    #[test]
    fn financial_health_anchor_points_and_grades() {
        let start = NaiveDate::from_ymd_opt(2026, 12, 1).unwrap();
        let end = NaiveDate::from_ymd_opt(2026, 12, 31).unwrap();

        // Check mid-range anchor points:
        // savings_rate = 0% -> 20
        // emergency_runway = 3.0m -> 70
        // budget_discipline = 100
        // credit_coverage = 1.0x -> 60
        // fixed_costs_ratio = 70% -> 50
        let mid = compute_financial_health(&FinancialHealthInput {
            base_currency: "NOK".to_string(),
            period_start: start,
            period_end: end,
            avg_income_minor: 40_000_00,
            avg_expense_minor: 40_000_00,
            avg_net_cashflow_minor: 0,
            liquid_cash_minor: 120_000_00,
            unpaid_credit_card_minor: 120_000_00,
            effective_monthly_income_minor: 40_000_00,
            monthly_recurring_bills_minor: 28_000_00,
            total_spent_minor: 30_000_00,
            uncategorized_spent_minor: 0,
            bucket_utilizations_bps: vec![("Needs".to_string(), 9_000)],
        });
        let mid_map: HashMap<&str, i32> = mid
            .metrics
            .iter()
            .map(|m| (m.key.as_str(), m.score))
            .collect();
        assert_eq!(mid_map["savings_rate"], 20);
        assert_eq!(mid_map["emergency_runway"], 70);
        assert_eq!(mid_map["budget_discipline"], 100);
        assert_eq!(mid_map["credit_coverage"], 60);
        assert_eq!(mid_map["fixed_costs_ratio"], 50);
        // Weighted: (20*25 + 70*25 + 100*20 + 60*15 + 50*15) / 100 = 5900 / 100 = 59 ("Fair")
        assert_eq!(mid.overall_score, 59);
        assert_eq!(mid.grade, "Fair");

        // 1m runway -> 40, 3x CC coverage -> 95, 60% fixed costs -> 75, 20% savings -> 100
        let good = compute_financial_health(&FinancialHealthInput {
            base_currency: "NOK".to_string(),
            period_start: start,
            period_end: end,
            avg_income_minor: 50_000_00,
            avg_expense_minor: 40_000_00,
            avg_net_cashflow_minor: 10_000_00,
            liquid_cash_minor: 40_000_00,
            unpaid_credit_card_minor: 10_000_00, // 4x >= 3x -> 95
            effective_monthly_income_minor: 50_000_00,
            monthly_recurring_bills_minor: 30_000_00, // 60% -> 75
            total_spent_minor: 40_000_00,
            uncategorized_spent_minor: 0,
            bucket_utilizations_bps: vec![],
        });
        let good_map: HashMap<&str, i32> = good
            .metrics
            .iter()
            .map(|m| (m.key.as_str(), m.score))
            .collect();
        assert_eq!(good_map["savings_rate"], 100);
        assert_eq!(good_map["emergency_runway"], 40);
        assert_eq!(good_map["credit_coverage"], 95);
        assert_eq!(good_map["fixed_costs_ratio"], 75);
        // Weighted: (100*25 + 40*25 + 100*20 + 95*15 + 75*15) / 100 = 8050 / 100 = 81 -> Excellent
        assert_eq!(good.overall_score, 81);
        assert_eq!(good.grade, "Excellent");
    }
}
