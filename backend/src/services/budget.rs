use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Datelike, Duration, NaiveDate, Utc};
use serde::Serialize;
use sqlx::PgPool;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    error::AppError,
    services::fx::{convert_minor_amount, get_fx_rate},
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CycleWindow {
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub total_days: i64,
    pub days_elapsed: i64,
    pub remaining_days: i64,
    pub is_current_period: bool,
    pub previous_period_date: NaiveDate,
    pub next_period_date: NaiveDate,
}

#[derive(Debug, Clone, Serialize, ToSchema, sqlx::FromRow)]
pub struct BudgetPlanSummary {
    pub id: Uuid,
    pub name: String,
    pub is_active: bool,
    pub cycle_start_day: i16,
    pub income_basis: String,
    pub expected_monthly_income_minor: i64,
    pub rolling_avg_months: i16,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct BudgetPeriodSummary {
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub total_days: i64,
    pub days_elapsed: i64,
    pub remaining_days: i64,
    pub is_current_period: bool,
    pub previous_period_date: NaiveDate,
    pub next_period_date: NaiveDate,
    pub income_override_minor: Option<i64>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct IncomeOverview {
    pub effective_income_minor: i64,
    pub income_source: String,
    pub expected_monthly_income_minor: i64,
    pub actual_income_minor: i64,
    pub actual_income_booked_minor: i64,
    pub actual_income_pending_minor: i64,
    pub rolling_avg_income_minor: i64,
    pub rolling_avg_months: i16,
    pub income_override_minor: Option<i64>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CategorySpendingItem {
    pub id: Uuid,
    pub name: String,
    pub color: Option<String>,
    pub spent_booked_minor: i64,
    pub spent_pending_minor: i64,
    pub spent_total_minor: i64,
    pub transaction_count: i64,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct BucketOverview {
    pub id: Uuid,
    pub name: String,
    pub slug: String,
    pub target_percentage_bps: i32,
    pub color: String,
    pub sort_order: i32,
    pub target_amount_minor: i64,
    pub spent_booked_minor: i64,
    pub spent_pending_minor: i64,
    pub spent_total_minor: i64,
    pub remaining_minor: i64,
    pub utilization_bps: i32,
    pub categories: Vec<CategorySpendingItem>,
}

#[derive(Debug, Clone)]
pub struct SafeToSpendInput {
    pub discretionary_allocation_minor: i64,
    pub discretionary_spent_minor: i64,
    pub needs_target_minor: i64,
    pub needs_spent_minor: i64,
    pub uncategorized_spent_minor: i64,
    pub liquid_checking_balance_minor: i64,
    pub unpaid_credit_card_balances_minor: i64,
    pub reserved_unpaid_recurring_bills_minor: i64,
    pub pending_outflows_minor: i64,
    pub remaining_days: i64,
}

#[derive(Debug, Clone, Serialize, ToSchema, PartialEq, Eq)]
pub struct SafeToSpendBreakdown {
    pub safe_to_spend_minor: i64,
    pub daily_safe_to_spend_minor: i64,
    pub binding_constraint: String,
    pub budget_safe_to_spend_minor: i64,
    pub discretionary_allocation_minor: i64,
    pub discretionary_spent_minor: i64,
    pub uncovered_needs_overrun_minor: i64,
    pub uncategorized_expenses_minor: i64,
    pub liquidity_cap_minor: i64,
    pub liquid_checking_balance_minor: i64,
    pub unpaid_credit_card_balances_minor: i64,
    pub reserved_unpaid_recurring_bills_minor: i64,
    pub pending_outflows_minor: i64,
    pub remaining_days: i64,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct FxStatusSummary {
    pub latest_rate_date: Option<NaiveDate>,
    pub cached_rates_count: i64,
    pub has_fallback_conversions: bool,
    pub has_foreign_currencies: bool,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RecurringSummary {
    pub due_in_period_count: usize,
    pub paid_in_period_count: usize,
    pub unpaid_bills_count: usize,
    pub reserved_unpaid_bills_minor: i64,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct BudgetOverviewResponse {
    pub base_currency: String,
    pub plan: BudgetPlanSummary,
    pub period: BudgetPeriodSummary,
    pub income: IncomeOverview,
    pub buckets: Vec<BucketOverview>,
    pub total_spent_booked_minor: i64,
    pub total_spent_pending_minor: i64,
    pub total_spent_minor: i64,
    pub uncategorized_spent_booked_minor: i64,
    pub uncategorized_spent_pending_minor: i64,
    pub uncategorized_spent_minor: i64,
    pub net_cashflow_minor: i64,
    pub safe_to_spend: SafeToSpendBreakdown,
    pub recurring_summary: RecurringSummary,
    pub fx_status: FxStatusSummary,
}

#[derive(Debug, Clone)]
pub struct RecurringCandidateItem {
    pub id: Uuid,
    pub name: String,
    pub kind: String,
    pub expected_amount_minor: i64,
    pub currency: String,
    pub frequency: String,
    pub due_day: Option<i16>,
    pub next_due_date: Option<NaiveDate>,
    pub category_id: Option<Uuid>,
    pub match_rule_id: Option<Uuid>,
    pub is_active: bool,
}

#[derive(Debug, Clone)]
pub struct PeriodTransactionForRecurring {
    pub id: Uuid,
    pub amount_minor: i64,
    pub base_amount_minor: i64,
    pub category_id: Option<Uuid>,
    pub matched_rule_id: Option<Uuid>,
    pub merchant_normalized: Option<String>,
    pub remittance_info: Option<String>,
}

#[derive(Debug, Clone)]
pub struct RecurringEvaluation {
    pub due_in_period: bool,
    pub occurrence_date: Option<NaiveDate>,
    pub is_paid_in_period: bool,
    pub matched_transaction_id: Option<Uuid>,
}

#[derive(sqlx::FromRow)]
struct BucketRow {
    id: Uuid,
    name: String,
    slug: String,
    target_percentage_bps: i32,
    color: String,
    sort_order: i32,
}

#[derive(sqlx::FromRow)]
struct CategoryRow {
    id: Uuid,
    bucket_id: Option<Uuid>,
    name: String,
    color: Option<String>,
}

#[derive(sqlx::FromRow)]
struct PeriodTxRow {
    id: Uuid,
    status: String,
    kind: String,
    amount_minor: i64,
    base_amount_minor: i64,
    category_id: Option<Uuid>,
    matched_rule_id: Option<Uuid>,
    merchant_normalized: Option<String>,
    remittance_info: Option<String>,
}

#[derive(sqlx::FromRow)]
struct SafeToSpendAccountRow {
    account_type: String,
    currency: String,
    booked_balance_minor: i64,
}

#[derive(sqlx::FromRow)]
struct RecurringItemRow {
    id: Uuid,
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

#[derive(sqlx::FromRow)]
struct FxStatsRow {
    latest_rate_date: Option<NaiveDate>,
    cached_rates_count: i64,
}

fn days_in_month(year: i32, month: u32) -> u32 {
    let (next_year, next_month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let next_first = NaiveDate::from_ymd_opt(next_year, next_month, 1).unwrap();
    (next_first - Duration::days(1)).day()
}

fn add_months_clamped(year: i32, month: u32, day: u32, delta_months: i32) -> NaiveDate {
    let total_months = (year * 12 + (month as i32 - 1)) + delta_months;
    let target_year = total_months.div_euclid(12);
    let target_month = (total_months.rem_euclid(12) + 1) as u32;
    let max_day = days_in_month(target_year, target_month);
    NaiveDate::from_ymd_opt(target_year, target_month, day.min(max_day)).unwrap()
}

/// Computes the pay-cycle window containing `reference_date` for `cycle_start_day` (clamped `1..=28`).
pub fn compute_budget_cycle(
    reference_date: NaiveDate,
    cycle_start_day: u32,
    today: NaiveDate,
) -> CycleWindow {
    let start_day = cycle_start_day.clamp(1, 28);
    let (period_start, next_start) = if reference_date.day() >= start_day {
        let start =
            NaiveDate::from_ymd_opt(reference_date.year(), reference_date.month(), start_day)
                .unwrap();
        let next = add_months_clamped(start.year(), start.month(), start_day, 1);
        (start, next)
    } else {
        let next =
            NaiveDate::from_ymd_opt(reference_date.year(), reference_date.month(), start_day)
                .unwrap();
        let start = add_months_clamped(next.year(), next.month(), start_day, -1);
        (start, next)
    };

    let period_end = next_start - Duration::days(1);
    let total_days = (period_end - period_start).num_days() + 1;
    let is_current_period = today >= period_start && today <= period_end;

    let days_elapsed = if today < period_start {
        0
    } else if today > period_end {
        total_days
    } else {
        (today - period_start).num_days() + 1
    };

    let remaining_days = if today < period_start {
        total_days
    } else if today > period_end {
        1
    } else {
        ((period_end - today).num_days() + 1).max(1)
    };

    CycleWindow {
        period_start,
        period_end,
        total_days,
        days_elapsed,
        remaining_days,
        is_current_period,
        previous_period_date: period_start - Duration::days(1),
        next_period_date: period_end + Duration::days(1),
    }
}

/// Allocates `income_basis_minor` across buckets `(bucket_id, target_percentage_bps, sort_order)`
/// with exact largest-remainder distribution when percentages sum to `10000`.
pub fn allocate_buckets(
    income_basis_minor: i64,
    buckets: &[(Uuid, i32, i32)],
) -> HashMap<Uuid, i64> {
    let income = income_basis_minor.max(0) as i128;
    let mut allocations = HashMap::with_capacity(buckets.len());
    let mut remainders: Vec<(Uuid, i128, i32)> = Vec::with_capacity(buckets.len());
    let mut sum_bps: i64 = 0;
    let mut sum_base: i128 = 0;

    for &(id, bps, sort_order) in buckets {
        let clamped_bps = bps.max(0) as i128;
        sum_bps += bps.max(0) as i64;
        let product = income * clamped_bps;
        let base = product / 10_000;
        let rem = product % 10_000;
        allocations.insert(id, base as i64);
        remainders.push((id, rem, sort_order));
        sum_base += base;
    }

    if sum_bps == 10_000 && income > sum_base {
        let mut leftover = (income - sum_base) as usize;
        remainders.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.2.cmp(&b.2)));
        for (id, _, _) in remainders {
            if leftover == 0 {
                break;
            }
            if let Some(val) = allocations.get_mut(&id) {
                *val += 1;
                leftover -= 1;
            }
        }
    }

    allocations
}

/// Determines whether a recurring item has an occurrence in `[period_start, period_end]`.
pub fn occurrence_in_period(
    frequency: &str,
    due_day: Option<i16>,
    next_due_date: Option<NaiveDate>,
    period_start: NaiveDate,
    period_end: NaiveDate,
) -> Option<NaiveDate> {
    let freq = frequency.trim().to_ascii_lowercase();
    let step_months: i32 = match freq.as_str() {
        "monthly" => 1,
        "quarterly" => 3,
        "yearly" => 12,
        _ => return None,
    };

    if let Some(anchor) = next_due_date {
        let anchor_day = anchor.day();
        let mut current = anchor;
        if current < period_start {
            for step in 1..=240 {
                current = add_months_clamped(
                    anchor.year(),
                    anchor.month(),
                    anchor_day,
                    step * step_months,
                );
                if current >= period_start {
                    break;
                }
            }
        } else if current > period_end {
            for step in 1..=240 {
                current = add_months_clamped(
                    anchor.year(),
                    anchor.month(),
                    anchor_day,
                    -step * step_months,
                );
                if current <= period_end {
                    break;
                }
            }
        }

        return if current >= period_start && current <= period_end {
            Some(current)
        } else {
            None
        };
    }

    if freq != "monthly" {
        return None;
    }

    let Some(day) = due_day else {
        return Some(period_end);
    };
    let clamped_day = (day.clamp(1, 31)) as u32;

    let start_month_max = days_in_month(period_start.year(), period_start.month());
    let cand_start = NaiveDate::from_ymd_opt(
        period_start.year(),
        period_start.month(),
        clamped_day.min(start_month_max),
    )
    .unwrap();
    if cand_start >= period_start && cand_start <= period_end {
        return Some(cand_start);
    }

    let end_month_max = days_in_month(period_end.year(), period_end.month());
    let cand_end = NaiveDate::from_ymd_opt(
        period_end.year(),
        period_end.month(),
        clamped_day.min(end_month_max),
    )
    .unwrap();
    if cand_end >= period_start && cand_end <= period_end {
        return Some(cand_end);
    }

    None
}

fn recurring_expected_sign_matches(kind: &str, amount_minor: i64) -> bool {
    match kind {
        "income" => amount_minor > 0,
        _ => amount_minor < 0,
    }
}

/// Returns the unused transaction closest to the expected amount among those `is_candidate` accepts.
fn closest_transaction(
    item: &RecurringCandidateItem,
    expected_abs: i64,
    tolerance_percent: Option<i64>,
    txs: &[PeriodTransactionForRecurring],
    used_tx_ids: &HashSet<Uuid>,
    is_candidate: impl Fn(&PeriodTransactionForRecurring) -> bool,
) -> Option<Uuid> {
    txs.iter()
        .filter(|tx| {
            !used_tx_ids.contains(&tx.id)
                && recurring_expected_sign_matches(&item.kind, tx.amount_minor)
                && is_candidate(tx)
        })
        .map(|tx| (tx.id, (tx.base_amount_minor.abs() - expected_abs).abs()))
        .filter(|(_, diff)| tolerance_percent.is_none_or(|pct| *diff <= expected_abs * pct / 100))
        .min_by_key(|(_, diff)| *diff)
        .map(|(id, _)| id)
}

/// Evaluates which recurring items are due in the period and matches them against period transactions.
///
/// Every item gets a chance at a more specific match before any item falls back to a weaker one,
/// so one item cannot claim a transaction that clearly belongs to another.
pub fn match_recurring_transactions(
    items: &[RecurringCandidateItem],
    expected_base_amounts: &HashMap<Uuid, i64>,
    txs: &[PeriodTransactionForRecurring],
    period_start: NaiveDate,
    period_end: NaiveDate,
) -> HashMap<Uuid, RecurringEvaluation> {
    let mut results: HashMap<Uuid, RecurringEvaluation> = items
        .iter()
        .map(|item| {
            let occurrence_date = if item.is_active {
                occurrence_in_period(
                    &item.frequency,
                    item.due_day,
                    item.next_due_date,
                    period_start,
                    period_end,
                )
            } else {
                None
            };
            (
                item.id,
                RecurringEvaluation {
                    due_in_period: occurrence_date.is_some(),
                    occurrence_date,
                    is_paid_in_period: false,
                    matched_transaction_id: None,
                },
            )
        })
        .collect();

    #[derive(Clone, Copy)]
    enum Pass {
        LinkedRule,
        Name,
        Category,
    }

    let mut used_tx_ids: HashSet<Uuid> = HashSet::new();
    for pass in [Pass::LinkedRule, Pass::Name, Pass::Category] {
        for item in items {
            let Some(result) = results.get_mut(&item.id) else {
                continue;
            };
            if !result.due_in_period || result.is_paid_in_period {
                continue;
            }

            let expected_abs = expected_base_amounts
                .get(&item.id)
                .copied()
                .unwrap_or(item.expected_amount_minor)
                .abs();
            let matched = match pass {
                Pass::LinkedRule => item.match_rule_id.and_then(|rule_id| {
                    closest_transaction(item, expected_abs, None, txs, &used_tx_ids, |tx| {
                        tx.matched_rule_id == Some(rule_id)
                    })
                }),
                Pass::Name => {
                    let needle = item.name.trim().to_lowercase();
                    let contains_name = |text: Option<&str>| {
                        text.is_some_and(|t| t.to_lowercase().contains(&needle))
                    };
                    if needle.len() < 3 {
                        None
                    } else {
                        closest_transaction(item, expected_abs, Some(35), txs, &used_tx_ids, |tx| {
                            contains_name(tx.merchant_normalized.as_deref())
                                || contains_name(tx.remittance_info.as_deref())
                        })
                    }
                }
                Pass::Category => item.category_id.and_then(|category_id| {
                    closest_transaction(item, expected_abs, Some(25), txs, &used_tx_ids, |tx| {
                        tx.category_id == Some(category_id)
                    })
                }),
            };

            if let Some(tx_id) = matched {
                used_tx_ids.insert(tx_id);
                result.is_paid_in_period = true;
                result.matched_transaction_id = Some(tx_id);
            }
        }
    }

    results
}

/// Computes the inspectable Safe-to-Spend breakdown per SPEC.md.
pub fn compute_safe_to_spend(input: &SafeToSpendInput) -> SafeToSpendBreakdown {
    let uncovered_needs_overrun_minor = (input.needs_spent_minor - input.needs_target_minor).max(0);
    let uncategorized_expenses_minor = input.uncategorized_spent_minor.max(0);

    let budget_safe_to_spend_minor = input.discretionary_allocation_minor
        - input.discretionary_spent_minor
        - uncovered_needs_overrun_minor
        - uncategorized_expenses_minor;

    let liquidity_cap_minor = input.liquid_checking_balance_minor
        - input.unpaid_credit_card_balances_minor
        - input.reserved_unpaid_recurring_bills_minor
        - input.pending_outflows_minor;

    let safe_to_spend_minor = budget_safe_to_spend_minor.min(liquidity_cap_minor);
    let binding_constraint = if budget_safe_to_spend_minor <= liquidity_cap_minor {
        "budget".to_string()
    } else {
        "liquidity".to_string()
    };

    let remaining_days = input.remaining_days.max(1);
    let daily_safe_to_spend_minor = safe_to_spend_minor / remaining_days;

    SafeToSpendBreakdown {
        safe_to_spend_minor,
        daily_safe_to_spend_minor,
        binding_constraint,
        budget_safe_to_spend_minor,
        discretionary_allocation_minor: input.discretionary_allocation_minor,
        discretionary_spent_minor: input.discretionary_spent_minor,
        uncovered_needs_overrun_minor,
        uncategorized_expenses_minor,
        liquidity_cap_minor,
        liquid_checking_balance_minor: input.liquid_checking_balance_minor,
        unpaid_credit_card_balances_minor: input.unpaid_credit_card_balances_minor,
        reserved_unpaid_recurring_bills_minor: input.reserved_unpaid_recurring_bills_minor,
        pending_outflows_minor: input.pending_outflows_minor,
        remaining_days,
    }
}

/// Limits an average over the last `max_cycles` completed cycles to those covered by transaction
/// history, returning its start date and cycle count. A partly covered first cycle only counts
/// when there is no full one.
pub fn completed_cycles_with_history(
    current_cycle_start: NaiveDate,
    max_cycles: i32,
    first_transaction_date: Option<NaiveDate>,
) -> (NaiveDate, i32) {
    let start_of = |cycles_back: i32| {
        add_months_clamped(
            current_cycle_start.year(),
            current_cycle_start.month(),
            current_cycle_start.day(),
            -cycles_back,
        )
    };
    let count = (1..=max_cycles)
        .take_while(|n| first_transaction_date.is_some_and(|first| start_of(*n) >= first))
        .count()
        .max(1) as i32;
    (start_of(count), count)
}

/// Date of the user's first transaction on an account that counts towards the budget.
pub async fn first_transaction_date(
    db: &PgPool,
    user_id: Uuid,
) -> Result<Option<NaiveDate>, AppError> {
    let date = sqlx::query_scalar(
        r#"
        SELECT MIN(t.booking_date)
        FROM transactions t
        JOIN accounts a ON a.id = t.account_id
        WHERE t.user_id = $1
          AND a.include_in_budget = true
          AND a.is_archived = false
        "#,
    )
    .bind(user_id)
    .fetch_one(db)
    .await?;
    Ok(date)
}

pub async fn ensure_active_plan(db: &PgPool, user_id: Uuid) -> Result<BudgetPlanSummary, AppError> {
    if let Some(plan) = sqlx::query_as::<_, BudgetPlanSummary>(
        r#"
        SELECT id, name, is_active, cycle_start_day, income_basis,
               expected_monthly_income_minor, rolling_avg_months, created_at
        FROM budget_plans
        WHERE user_id = $1 AND is_active = true
        ORDER BY created_at ASC
        LIMIT 1
        "#,
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?
    {
        return Ok(plan);
    }

    let created = sqlx::query_as::<_, BudgetPlanSummary>(
        r#"
        INSERT INTO budget_plans (
            user_id, name, is_active, cycle_start_day, income_basis, expected_monthly_income_minor
        )
        VALUES ($1, 'Default 50/30/20 Plan', true, 1, 'fixed', 0)
        RETURNING id, name, is_active, cycle_start_day, income_basis,
                  expected_monthly_income_minor, rolling_avg_months, created_at
        "#,
    )
    .bind(user_id)
    .fetch_one(db)
    .await?;

    Ok(created)
}

pub async fn evaluate_recurring_items_for_period(
    db: &PgPool,
    user_id: Uuid,
    base_currency: &str,
    period_start: NaiveDate,
    period_end: NaiveDate,
) -> Result<(Vec<RecurringCandidateItem>, HashMap<Uuid, i64>, HashMap<Uuid, RecurringEvaluation>, bool), AppError> {
    let rows = sqlx::query_as::<_, RecurringItemRow>(
        r#"
        SELECT id, name, kind, expected_amount_minor, TRIM(currency) AS currency,
               frequency, due_day, next_due_date, category_id, match_rule_id, is_active
        FROM recurring_items
        WHERE user_id = $1
        ORDER BY is_active DESC, due_day ASC NULLS LAST, name ASC
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let items: Vec<RecurringCandidateItem> = rows
        .into_iter()
        .map(|r| RecurringCandidateItem {
            id: r.id,
            name: r.name,
            kind: r.kind,
            expected_amount_minor: r.expected_amount_minor,
            currency: r.currency,
            frequency: r.frequency,
            due_day: r.due_day,
            next_due_date: r.next_due_date,
            category_id: r.category_id,
            match_rule_id: r.match_rule_id,
            is_active: r.is_active,
        })
        .collect();

    let fx_date = period_end.min(Utc::now().date_naive());
    let mut expected_base_amounts = HashMap::with_capacity(items.len());
    let mut has_fallback = false;
    for item in &items {
        let fx = get_fx_rate(db, fx_date, &item.currency, base_currency).await?;
        if fx.is_fallback {
            has_fallback = true;
        }
        let converted = convert_minor_amount(
            item.expected_amount_minor,
            &item.currency,
            base_currency,
            fx.rate,
        );
        expected_base_amounts.insert(item.id, converted);
    }

    let period_txs = sqlx::query_as::<_, PeriodTxRow>(
        r#"
        SELECT t.id, t.status, t.kind, t.amount_minor, t.base_amount_minor,
               t.category_id, t.matched_rule_id, t.merchant_normalized, t.remittance_info
        FROM transactions t
        JOIN accounts a ON a.id = t.account_id
        WHERE t.user_id = $1
          AND a.user_id = $1
          AND a.include_in_budget = true
          AND a.is_archived = false
          AND t.kind <> 'ignored'
          AND t.booking_date >= $2
          AND t.booking_date <= $3
        ORDER BY t.booking_date DESC, t.created_at DESC
        "#,
    )
    .bind(user_id)
    .bind(period_start)
    .bind(period_end)
    .fetch_all(db)
    .await?;

    let txs_for_matching: Vec<PeriodTransactionForRecurring> = period_txs
        .into_iter()
        .map(|t| PeriodTransactionForRecurring {
            id: t.id,
            amount_minor: t.amount_minor,
            base_amount_minor: t.base_amount_minor,
            category_id: t.category_id,
            matched_rule_id: t.matched_rule_id,
            merchant_normalized: t.merchant_normalized,
            remittance_info: t.remittance_info,
        })
        .collect();

    let evaluations = match_recurring_transactions(
        &items,
        &expected_base_amounts,
        &txs_for_matching,
        period_start,
        period_end,
    );

    Ok((items, expected_base_amounts, evaluations, has_fallback))
}

pub async fn get_budget_overview(
    db: &PgPool,
    user_id: Uuid,
    base_currency: &str,
    period_date: Option<NaiveDate>,
) -> Result<BudgetOverviewResponse, AppError> {
    let today = Utc::now().date_naive();
    let plan = ensure_active_plan(db, user_id).await?;
    let cycle = compute_budget_cycle(
        period_date.unwrap_or(today),
        plan.cycle_start_day.clamp(1, 28) as u32,
        today,
    );

    let income_override_minor: Option<i64> = sqlx::query_scalar(
        r#"
        SELECT income_override_minor
        FROM budget_periods
        WHERE user_id = $1 AND plan_id = $2 AND period_start = $3
        "#,
    )
    .bind(user_id)
    .bind(plan.id)
    .bind(cycle.period_start)
    .fetch_optional(db)
    .await?
    .flatten();

    let buckets_rows = sqlx::query_as::<_, BucketRow>(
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

    let categories_rows = sqlx::query_as::<_, CategoryRow>(
        r#"
        SELECT id, bucket_id, name, color
        FROM categories
        WHERE user_id = $1 AND is_archived = false
        ORDER BY name ASC
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let category_map: HashMap<Uuid, &CategoryRow> =
        categories_rows.iter().map(|c| (c.id, c)).collect();

    let period_txs = sqlx::query_as::<_, PeriodTxRow>(
        r#"
        SELECT t.id, t.status, t.kind, t.amount_minor, t.base_amount_minor,
               t.category_id, t.matched_rule_id, t.merchant_normalized, t.remittance_info
        FROM transactions t
        JOIN accounts a ON a.id = t.account_id
        WHERE t.user_id = $1
          AND a.user_id = $1
          AND a.include_in_budget = true
          AND a.is_archived = false
          AND t.kind NOT IN ('transfer', 'ignored')
          AND t.booking_date >= $2
          AND t.booking_date <= $3
        "#,
    )
    .bind(user_id)
    .bind(cycle.period_start)
    .bind(cycle.period_end)
    .fetch_all(db)
    .await?;

    let mut actual_income_booked_minor = 0_i64;
    let mut actual_income_pending_minor = 0_i64;

    // (booked_minor, pending_minor, tx_count)
    let mut cat_spend: HashMap<Uuid, (i64, i64, i64)> = HashMap::new();
    let mut uncategorized_spent_booked_minor = 0_i64;
    let mut uncategorized_spent_pending_minor = 0_i64;

    for tx in &period_txs {
        if tx.kind == "income" && tx.base_amount_minor > 0 {
            if tx.status == "pending" {
                actual_income_pending_minor += tx.base_amount_minor;
            } else {
                actual_income_booked_minor += tx.base_amount_minor;
            }
        } else if tx.kind == "expense" {
            let spent = -tx.base_amount_minor;
            let is_pending = tx.status == "pending";
            if let Some(cat_id) = tx.category_id
                && let Some(cat) = category_map.get(&cat_id)
            {
                if cat.bucket_id.is_some() {
                    let entry = cat_spend.entry(cat_id).or_insert((0, 0, 0));
                    if is_pending {
                        entry.1 += spent;
                    } else {
                        entry.0 += spent;
                    }
                    entry.2 += 1;
                } else if is_pending {
                    uncategorized_spent_pending_minor += spent;
                } else {
                    uncategorized_spent_booked_minor += spent;
                }
            } else if is_pending {
                uncategorized_spent_pending_minor += spent;
            } else {
                uncategorized_spent_booked_minor += spent;
            }
        }
    }

    let actual_income_minor = actual_income_booked_minor + actual_income_pending_minor;

    // Rolling average income across the N completed cycles prior to cycle.period_start
    let rolling_months = plan.rolling_avg_months.clamp(1, 24) as i32;
    let first_date = first_transaction_date(db, user_id).await?;
    let (rolling_start, rolling_months) =
        completed_cycles_with_history(cycle.period_start, rolling_months, first_date);
    let rolling_end = cycle.period_start - Duration::days(1);
    let rolling_total_income: i64 = sqlx::query_scalar(
        r#"
        SELECT COALESCE(SUM(t.base_amount_minor), 0)::BIGINT
        FROM transactions t
        JOIN accounts a ON a.id = t.account_id
        WHERE t.user_id = $1
          AND a.user_id = $1
          AND a.include_in_budget = true
          AND a.is_archived = false
          AND t.kind = 'income'
          AND t.base_amount_minor > 0
          AND t.booking_date >= $2
          AND t.booking_date <= $3
        "#,
    )
    .bind(user_id)
    .bind(rolling_start)
    .bind(rolling_end)
    .fetch_one(db)
    .await?;

    let rolling_avg_income_minor = rolling_total_income / i64::from(rolling_months);

    let (effective_income_minor, income_source) = if let Some(override_val) = income_override_minor {
        (override_val.max(0), "period_override".to_string())
    } else {
        match plan.income_basis.as_str() {
            "actual" => (actual_income_minor.max(0), "actual".to_string()),
            "rolling_avg" => (rolling_avg_income_minor.max(0), "rolling_avg".to_string()),
            _ => (
                plan.expected_monthly_income_minor.max(0),
                "fixed".to_string(),
            ),
        }
    };

    let bucket_inputs: Vec<(Uuid, i32, i32)> = buckets_rows
        .iter()
        .map(|b| (b.id, b.target_percentage_bps, b.sort_order))
        .collect();
    let bucket_targets = allocate_buckets(effective_income_minor, &bucket_inputs);

    let mut buckets_overview = Vec::with_capacity(buckets_rows.len());
    let mut total_bucketed_booked = 0_i64;
    let mut total_bucketed_pending = 0_i64;

    for b in &buckets_rows {
        let target_amount_minor = bucket_targets.get(&b.id).copied().unwrap_or(0);
        let mut spent_booked_minor = 0_i64;
        let mut spent_pending_minor = 0_i64;
        let mut cat_items = Vec::new();

        for cat in categories_rows.iter().filter(|c| c.bucket_id == Some(b.id)) {
            let (cb, cp, cnt) = cat_spend.get(&cat.id).copied().unwrap_or((0, 0, 0));
            let ct = cb + cp;
            spent_booked_minor += cb;
            spent_pending_minor += cp;
            if cnt > 0 || ct != 0 {
                cat_items.push(CategorySpendingItem {
                    id: cat.id,
                    name: cat.name.clone(),
                    color: cat.color.clone(),
                    spent_booked_minor: cb,
                    spent_pending_minor: cp,
                    spent_total_minor: ct,
                    transaction_count: cnt,
                });
            }
        }

        cat_items.sort_by(|a, b_item| {
            b_item
                .spent_total_minor
                .cmp(&a.spent_total_minor)
                .then_with(|| a.name.cmp(&b_item.name))
        });

        let spent_total_minor = spent_booked_minor + spent_pending_minor;
        total_bucketed_booked += spent_booked_minor;
        total_bucketed_pending += spent_pending_minor;

        let remaining_minor = target_amount_minor - spent_total_minor;
        let utilization_bps = if target_amount_minor > 0 {
            ((spent_total_minor as i128 * 10_000) / target_amount_minor as i128)
                .clamp(-1_000_000, 1_000_000) as i32
        } else {
            0
        };

        buckets_overview.push(BucketOverview {
            id: b.id,
            name: b.name.clone(),
            slug: b.slug.clone(),
            target_percentage_bps: b.target_percentage_bps,
            color: b.color.clone(),
            sort_order: b.sort_order,
            target_amount_minor,
            spent_booked_minor,
            spent_pending_minor,
            spent_total_minor,
            remaining_minor,
            utilization_bps,
            categories: cat_items,
        });
    }

    let uncategorized_spent_minor =
        uncategorized_spent_booked_minor + uncategorized_spent_pending_minor;
    let total_spent_booked_minor = total_bucketed_booked + uncategorized_spent_booked_minor;
    let total_spent_pending_minor = total_bucketed_pending + uncategorized_spent_pending_minor;
    let total_spent_minor = total_spent_booked_minor + total_spent_pending_minor;
    let net_cashflow_minor = actual_income_minor - total_spent_minor;

    // Identify Needs and Discretionary (Wants) buckets
    let needs_bucket = buckets_overview
        .iter()
        .find(|b| b.slug.eq_ignore_ascii_case("needs"));
    let discretionary_bucket = buckets_overview
        .iter()
        .find(|b| b.slug.eq_ignore_ascii_case("wants"))
        .or_else(|| {
            buckets_overview.iter().find(|b| {
                !b.slug.eq_ignore_ascii_case("needs") && !b.slug.eq_ignore_ascii_case("savings")
            })
        });

    let needs_target_minor = needs_bucket.map(|b| b.target_amount_minor).unwrap_or(0);
    let needs_spent_minor = needs_bucket.map(|b| b.spent_total_minor).unwrap_or(0);
    let discretionary_allocation_minor = discretionary_bucket
        .map(|b| b.target_amount_minor)
        .unwrap_or(0);
    let discretionary_spent_minor = discretionary_bucket
        .map(|b| b.spent_total_minor)
        .unwrap_or(0);

    // Compute liquidity accounts for Safe-to-Spend
    let sts_accounts = sqlx::query_as::<_, SafeToSpendAccountRow>(
        r#"
        SELECT account_type, TRIM(currency) AS currency, booked_balance_minor
        FROM accounts
        WHERE user_id = $1
          AND include_in_safe_to_spend = true
          AND is_archived = false
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let mut liquid_checking_balance_minor = 0_i64;
    let mut unpaid_credit_card_balances_minor = 0_i64;
    let mut has_fallback_conversions = false;

    for acc in sts_accounts {
        let fx = get_fx_rate(db, today, &acc.currency, base_currency).await?;
        if fx.is_fallback {
            has_fallback_conversions = true;
        }
        let balance_base = convert_minor_amount(
            acc.booked_balance_minor,
            &acc.currency,
            base_currency,
            fx.rate,
        );
        match acc.account_type.as_str() {
            "checking" => liquid_checking_balance_minor += balance_base,
            "credit_card" => unpaid_credit_card_balances_minor += (-balance_base).max(0),
            _ => {}
        }
    }

    let pending_outflows_minor: i64 = sqlx::query_scalar(
        r#"
        SELECT COALESCE(SUM(-t.base_amount_minor), 0)::BIGINT
        FROM transactions t
        JOIN accounts a ON a.id = t.account_id
        WHERE t.user_id = $1
          AND a.user_id = $1
          AND a.include_in_safe_to_spend = true
          AND a.is_archived = false
          AND a.account_type IN ('checking', 'credit_card')
          AND t.status = 'pending'
          AND t.base_amount_minor < 0
          AND t.kind <> 'ignored'
        "#,
    )
    .bind(user_id)
    .fetch_one(db)
    .await?;

    // Recurring items evaluation & unpaid bills reservation
    let (recurring_items, expected_base_map, evaluations, recurring_fx_fallback) =
        evaluate_recurring_items_for_period(
            db,
            user_id,
            base_currency,
            cycle.period_start,
            cycle.period_end,
        )
        .await?;
    if recurring_fx_fallback {
        has_fallback_conversions = true;
    }

    let mut due_in_period_count = 0_usize;
    let mut paid_in_period_count = 0_usize;
    let mut unpaid_bills_count = 0_usize;
    let mut reserved_unpaid_recurring_bills_minor = 0_i64;

    for item in &recurring_items {
        let Some(eval) = evaluations.get(&item.id) else {
            continue;
        };
        if !eval.due_in_period {
            continue;
        }
        due_in_period_count += 1;
        if eval.is_paid_in_period {
            paid_in_period_count += 1;
        } else if matches!(
            item.kind.as_str(),
            "bill" | "subscription" | "savings_transfer"
        ) {
            unpaid_bills_count += 1;
            reserved_unpaid_recurring_bills_minor += expected_base_map
                .get(&item.id)
                .copied()
                .unwrap_or(item.expected_amount_minor)
                .max(0);
        }
    }

    let safe_to_spend = compute_safe_to_spend(&SafeToSpendInput {
        discretionary_allocation_minor,
        discretionary_spent_minor,
        needs_target_minor,
        needs_spent_minor,
        uncategorized_spent_minor,
        liquid_checking_balance_minor,
        unpaid_credit_card_balances_minor,
        reserved_unpaid_recurring_bills_minor,
        pending_outflows_minor,
        remaining_days: cycle.remaining_days,
    });

    let fx_stats = sqlx::query_as::<_, FxStatsRow>(
        r#"
        SELECT MAX(rate_date) AS latest_rate_date, COUNT(*)::BIGINT AS cached_rates_count
        FROM exchange_rates
        "#,
    )
    .fetch_one(db)
    .await?;

    let has_foreign_currencies: bool = sqlx::query_scalar(
        r#"
        SELECT (
            EXISTS (
                SELECT 1 FROM accounts
                WHERE user_id = $1 AND is_archived = false AND UPPER(TRIM(currency)) <> UPPER(TRIM($2))
            )
            OR EXISTS (
                SELECT 1 FROM recurring_items
                WHERE user_id = $1 AND is_active = true AND UPPER(TRIM(currency)) <> UPPER(TRIM($2))
            )
            OR EXISTS (
                SELECT 1 FROM transactions
                WHERE user_id = $1 AND UPPER(TRIM(currency)) <> UPPER(TRIM($2))
            )
        )
        "#,
    )
    .bind(user_id)
    .bind(base_currency)
    .fetch_one(db)
    .await?;

    Ok(BudgetOverviewResponse {
        base_currency: base_currency.to_string(),
        plan: plan.clone(),
        period: BudgetPeriodSummary {
            period_start: cycle.period_start,
            period_end: cycle.period_end,
            total_days: cycle.total_days,
            days_elapsed: cycle.days_elapsed,
            remaining_days: cycle.remaining_days,
            is_current_period: cycle.is_current_period,
            previous_period_date: cycle.previous_period_date,
            next_period_date: cycle.next_period_date,
            income_override_minor,
        },
        income: IncomeOverview {
            effective_income_minor,
            income_source,
            expected_monthly_income_minor: plan.expected_monthly_income_minor,
            actual_income_minor,
            actual_income_booked_minor,
            actual_income_pending_minor,
            rolling_avg_income_minor,
            rolling_avg_months: plan.rolling_avg_months,
            income_override_minor,
        },
        buckets: buckets_overview,
        total_spent_booked_minor,
        total_spent_pending_minor,
        total_spent_minor,
        uncategorized_spent_booked_minor,
        uncategorized_spent_pending_minor,
        uncategorized_spent_minor,
        net_cashflow_minor,
        safe_to_spend,
        recurring_summary: RecurringSummary {
            due_in_period_count,
            paid_in_period_count,
            unpaid_bills_count,
            reserved_unpaid_bills_minor: reserved_unpaid_recurring_bills_minor,
        },
        fx_status: FxStatusSummary {
            latest_rate_date: fx_stats.latest_rate_date,
            cached_rates_count: fx_stats.cached_rates_count,
            has_fallback_conversions,
            has_foreign_currencies,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_budget_cycles_across_month_and_year_boundaries() {
        let today = NaiveDate::from_ymd_opt(2026, 2, 10).unwrap();

        // Standard 1st-of-month cycle in leap year February
        let feb_leap = compute_budget_cycle(
            NaiveDate::from_ymd_opt(2024, 2, 15).unwrap(),
            1,
            NaiveDate::from_ymd_opt(2024, 2, 20).unwrap(),
        );
        assert_eq!(
            feb_leap.period_start,
            NaiveDate::from_ymd_opt(2024, 2, 1).unwrap()
        );
        assert_eq!(
            feb_leap.period_end,
            NaiveDate::from_ymd_opt(2024, 2, 29).unwrap()
        );
        assert_eq!(feb_leap.total_days, 29);
        assert_eq!(feb_leap.days_elapsed, 20);
        assert_eq!(feb_leap.remaining_days, 10);
        assert!(feb_leap.is_current_period);

        // Payday cycle (25th) before the 25th in January -> Dec 25 .. Jan 24
        let jan_before_25 = compute_budget_cycle(
            NaiveDate::from_ymd_opt(2026, 1, 10).unwrap(),
            25,
            today,
        );
        assert_eq!(
            jan_before_25.period_start,
            NaiveDate::from_ymd_opt(2025, 12, 25).unwrap()
        );
        assert_eq!(
            jan_before_25.period_end,
            NaiveDate::from_ymd_opt(2026, 1, 24).unwrap()
        );
        assert!(!jan_before_25.is_current_period);

        // Payday cycle (25th) on the 25th in December -> Dec 25 .. Jan 24
        let dec_on_25 = compute_budget_cycle(
            NaiveDate::from_ymd_opt(2025, 12, 25).unwrap(),
            25,
            today,
        );
        assert_eq!(
            dec_on_25.period_start,
            NaiveDate::from_ymd_opt(2025, 12, 25).unwrap()
        );
        assert_eq!(
            dec_on_25.period_end,
            NaiveDate::from_ymd_opt(2026, 1, 24).unwrap()
        );
    }

    #[test]
    fn allocates_buckets_with_exact_minor_unit_remainder() {
        let needs = Uuid::new_v4();
        let wants = Uuid::new_v4();
        let savings = Uuid::new_v4();
        let buckets = vec![(needs, 5000, 1), (wants, 3000, 2), (savings, 2000, 3)];

        let alloc = allocate_buckets(10001, &buckets);
        assert_eq!(alloc[&needs], 5001);
        assert_eq!(alloc[&wants], 3000);
        assert_eq!(alloc[&savings], 2000);
        assert_eq!(alloc.values().sum::<i64>(), 10001);
    }

    #[test]
    fn computes_safe_to_spend_for_budget_and_liquidity_caps() {
        // Scenario 1: Budget-capped (high checking balance, needs overrun + uncategorized spend)
        let budget_capped = compute_safe_to_spend(&SafeToSpendInput {
            discretionary_allocation_minor: 1_500_000, // 15,000 NOK
            discretionary_spent_minor: 400_000,       // 4,000 NOK
            needs_target_minor: 2_500_000,            // 25,000 NOK
            needs_spent_minor: 2_700_000,             // 27,000 NOK -> 2,000 overrun
            uncategorized_spent_minor: 100_000,       // 1,000 NOK
            liquid_checking_balance_minor: 5_000_000, // 50,000 NOK
            unpaid_credit_card_balances_minor: 200_000,
            reserved_unpaid_recurring_bills_minor: 300_000,
            pending_outflows_minor: 50_000,
            remaining_days: 10,
        });
        assert_eq!(budget_capped.uncovered_needs_overrun_minor, 200_000);
        assert_eq!(budget_capped.budget_safe_to_spend_minor, 800_000); // 15k - 4k - 2k - 1k = 8k
        assert_eq!(budget_capped.liquidity_cap_minor, 4_450_000);
        assert_eq!(budget_capped.safe_to_spend_minor, 800_000);
        assert_eq!(budget_capped.daily_safe_to_spend_minor, 80_000);
        assert_eq!(budget_capped.binding_constraint, "budget");

        // Scenario 2: Liquidity-capped (low checking + credit card debt + unpaid bills + pending)
        let liquidity_capped = compute_safe_to_spend(&SafeToSpendInput {
            discretionary_allocation_minor: 1_500_000,
            discretionary_spent_minor: 100_000,
            needs_target_minor: 2_500_000,
            needs_spent_minor: 2_000_000,
            uncategorized_spent_minor: 0,
            liquid_checking_balance_minor: 900_000,
            unpaid_credit_card_balances_minor: 500_000,
            reserved_unpaid_recurring_bills_minor: 600_000,
            pending_outflows_minor: 100_000,
            remaining_days: 0, // guard clamps to >= 1
        });
        assert_eq!(liquidity_capped.budget_safe_to_spend_minor, 1_400_000);
        assert_eq!(liquidity_capped.liquidity_cap_minor, -300_000);
        assert_eq!(liquidity_capped.safe_to_spend_minor, -300_000);
        assert_eq!(liquidity_capped.daily_safe_to_spend_minor, -300_000);
        assert_eq!(liquidity_capped.remaining_days, 1);
        assert_eq!(liquidity_capped.binding_constraint, "liquidity");
    }

    #[test]
    fn evaluates_recurring_occurrences_and_paid_matching() {
        let feb_start = NaiveDate::from_ymd_opt(2026, 2, 1).unwrap();
        let feb_end = NaiveDate::from_ymd_opt(2026, 2, 28).unwrap();

        // Monthly due_day = 31 clamps cleanly to Feb 28
        assert_eq!(
            occurrence_in_period("monthly", Some(31), None, feb_start, feb_end),
            Some(feb_end)
        );
        // Quarterly anchored in Nov -> due Feb 15
        assert_eq!(
            occurrence_in_period(
                "quarterly",
                None,
                Some(NaiveDate::from_ymd_opt(2025, 11, 15).unwrap()),
                feb_start,
                feb_end
            ),
            Some(NaiveDate::from_ymd_opt(2026, 2, 15).unwrap())
        );

        let rent_id = Uuid::new_v4();
        let gym_id = Uuid::new_v4();
        let rent_cat = Uuid::new_v4();
        let tx_rent = Uuid::new_v4();

        let items = vec![
            RecurringCandidateItem {
                id: rent_id,
                name: "Apartment Rent".to_string(),
                kind: "bill".to_string(),
                expected_amount_minor: 1_200_000,
                currency: "NOK".to_string(),
                frequency: "monthly".to_string(),
                due_day: Some(1),
                next_due_date: None,
                category_id: Some(rent_cat),
                match_rule_id: None,
                is_active: true,
            },
            RecurringCandidateItem {
                id: gym_id,
                name: "SATS Membership".to_string(),
                kind: "subscription".to_string(),
                expected_amount_minor: 59_900,
                currency: "NOK".to_string(),
                frequency: "monthly".to_string(),
                due_day: Some(20),
                next_due_date: None,
                category_id: None,
                match_rule_id: None,
                is_active: true,
            },
        ];

        let mut expected_base = HashMap::new();
        expected_base.insert(rent_id, 1_200_000);
        expected_base.insert(gym_id, 59_900);

        let txs = vec![PeriodTransactionForRecurring {
            id: tx_rent,
            amount_minor: -1_200_000,
            base_amount_minor: -1_200_000,
            category_id: Some(rent_cat),
            matched_rule_id: None,
            merchant_normalized: Some("landlord".to_string()),
            remittance_info: None,
        }];

        let eval = match_recurring_transactions(&items, &expected_base, &txs, feb_start, feb_end);
        assert!(eval[&rent_id].due_in_period);
        assert!(eval[&rent_id].is_paid_in_period);
        assert_eq!(eval[&rent_id].matched_transaction_id, Some(tx_rent));

        assert!(eval[&gym_id].due_in_period);
        assert!(!eval[&gym_id].is_paid_in_period);
        assert_eq!(eval[&gym_id].matched_transaction_id, None);
    }

    #[test]
    fn recurring_items_are_not_paid_by_other_purchases_in_the_same_category() {
        let start = NaiveDate::from_ymd_opt(2026, 12, 1).unwrap();
        let end = NaiveDate::from_ymd_opt(2026, 12, 31).unwrap();
        let streaming = Uuid::new_v4();
        let item = |name: &str| RecurringCandidateItem {
            id: Uuid::new_v4(),
            name: name.to_string(),
            kind: "subscription".to_string(),
            expected_amount_minor: 9_900,
            currency: "NOK".to_string(),
            frequency: "monthly".to_string(),
            due_day: Some(15),
            next_due_date: None,
            category_id: Some(streaming),
            match_rule_id: None,
            is_active: true,
        };
        let tx = |merchant: &str, amount: i64| PeriodTransactionForRecurring {
            id: Uuid::new_v4(),
            amount_minor: -amount,
            base_amount_minor: -amount,
            category_id: Some(streaming),
            matched_rule_id: None,
            merchant_normalized: Some(merchant.to_string()),
            remittance_info: None,
        };

        let items = [item("Netflix"), item("Spotify")];
        let txs = [tx("spotify", 9_900), tx("hbo max", 14_900)];
        let eval = match_recurring_transactions(&items, &HashMap::new(), &txs, start, end);

        assert!(!eval[&items[0].id].is_paid_in_period);
        assert_eq!(eval[&items[1].id].matched_transaction_id, Some(txs[0].id));
    }

    #[test]
    fn averages_only_cover_cycles_with_history() {
        let date = |m, d| NaiveDate::from_ymd_opt(2026, m, d).unwrap();
        let cycles = |first| completed_cycles_with_history(date(12, 1), 3, first);

        assert_eq!(cycles(Some(date(1, 1))), (date(9, 1), 3));
        assert_eq!(cycles(Some(date(10, 20))), (date(11, 1), 1));
        assert_eq!(cycles(None), (date(11, 1), 1));
    }
}
