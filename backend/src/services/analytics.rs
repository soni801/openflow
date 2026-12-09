use std::collections::HashMap;

use chrono::{NaiveDate, Utc};
use serde::Serialize;
use sqlx::PgPool;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    error::AppError,
    services::budget::{compute_budget_cycle, ensure_active_plan},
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

#[cfg(test)]
mod tests {
    use chrono::NaiveDate;
    use uuid::Uuid;

    use super::{AnalyticsTxRow, aggregate_cashflow_trends, aggregate_spending_breakdown};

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
}
