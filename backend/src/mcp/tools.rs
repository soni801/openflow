use chrono::NaiveDate;
use rmcp::{
    ErrorData, RoleServer,
    handler::server::wrapper::Parameters,
    model::{CallToolResult, ContentBlock},
    schemars,
    service::RequestContext,
    tool, tool_router,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{OpenFlowMcpServer, extract_auth, map_app_error, serialize_json_text};
use crate::{
    routes::{
        accounts::query_accounts,
        audit_logs::spawn_access_log,
        bank_connections::trigger_sync_for_user,
        budget::update_budget_plan_for_user,
        categories::query_categories_and_buckets,
        recurring::query_recurring_items,
        rules::{create_rule_for_user, query_rules},
        transactions::{ListTransactionsQuery, UpdateTransactionRequest, apply_transaction_update, query_transactions},
    },
    services::{
        analytics::{get_cashflow_trends, get_spending_breakdown},
        budget::{RecurringSummary, SafeToSpendBreakdown, get_budget_overview},
        categorization::RuleConditions,
    },
};

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct PeriodDateParams {
    /// Optional reference date (YYYY-MM-DD) within the target budget cycle. Defaults to today.
    pub period_date: Option<NaiveDate>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct ListAccountsParams {
    /// Include archived accounts in the result. Defaults to false.
    pub include_archived: Option<bool>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct SearchTransactionsParams {
    pub account_id: Option<Uuid>,
    /// Filter by status: 'booked' or 'pending'.
    pub status: Option<String>,
    /// Filter by kind: 'expense', 'income', 'transfer', or 'ignored'.
    pub kind: Option<String>,
    pub category_id: Option<Uuid>,
    pub uncategorized: Option<bool>,
    pub needs_review: Option<bool>,
    pub date_from: Option<NaiveDate>,
    pub date_to: Option<NaiveDate>,
    /// Case-insensitive substring search across merchant, remittance info, and notes.
    pub search: Option<String>,
    pub cursor: Option<String>,
    /// Maximum rows to return (1-200, default 50).
    pub limit: Option<i64>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct SpendingBreakdownParams {
    /// Optional reference date (YYYY-MM-DD) for the budget cycle when date_from/date_to are omitted.
    pub period_date: Option<NaiveDate>,
    pub date_from: Option<NaiveDate>,
    pub date_to: Option<NaiveDate>,
    /// Grouping dimension: 'category' (default), 'bucket', or 'merchant'.
    pub group_by: Option<String>,
    /// Include pending transactions alongside booked ones. Defaults to true.
    pub include_pending: Option<bool>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct CashflowTrendsParams {
    /// Number of consecutive budget cycles to return (1-24, default 6).
    pub months: Option<i16>,
    pub period_date: Option<NaiveDate>,
    /// Include pending transactions alongside booked ones. Defaults to true.
    pub include_pending: Option<bool>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct ListCategoriesAndRulesParams {
    pub include_archived: Option<bool>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct ListRecurringItemsParams {
    pub include_inactive: Option<bool>,
    pub period_date: Option<NaiveDate>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct CategorizeTransactionParams {
    pub transaction_id: Uuid,
    pub category_id: Option<Uuid>,
    pub clear_category: Option<bool>,
    /// Optional transaction kind override: 'expense', 'income', 'transfer', or 'ignored'.
    pub kind: Option<String>,
    pub is_category_locked: Option<bool>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct CreateRuleParams {
    pub name: String,
    pub priority: Option<i32>,
    pub is_active: Option<bool>,
    pub conditions: RuleConditions,
    pub target_category_id: Option<Uuid>,
    /// Optional kind override: 'expense', 'income', 'transfer', or 'ignored'.
    pub target_kind: Option<String>,
    /// Apply the new rule to existing unlocked transactions immediately.
    pub apply_to_existing: Option<bool>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct UpdateBudgetPlanParams {
    pub name: Option<String>,
    /// Pay-cycle start day (1-28).
    pub cycle_start_day: Option<i16>,
    /// Income calculation basis: 'fixed', 'actual', or 'rolling_avg'.
    pub income_basis: Option<String>,
    pub expected_monthly_income_minor: Option<i64>,
    /// Rolling average window in months (1-24).
    pub rolling_avg_months: Option<i16>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct TriggerBankSyncParams {
    /// Specific bank connection ID to sync. When omitted, syncs all active/expiring_soon connections.
    pub connection_id: Option<Uuid>,
}

#[derive(Debug, Serialize)]
struct SafeToSpendPayload {
    base_currency: String,
    period_start: NaiveDate,
    period_end: NaiveDate,
    safe_to_spend: SafeToSpendBreakdown,
    recurring_summary: RecurringSummary,
}

#[derive(Debug, Serialize)]
struct SyncErrorEntry {
    connection_id: Uuid,
    error: String,
}

#[derive(Debug, Serialize)]
struct TriggerSyncBatchPayload {
    synced: Vec<crate::services::sync::SyncRunSummary>,
    errors: Vec<SyncErrorEntry>,
}

#[tool_router(vis = "pub")]
impl OpenFlowMcpServer {
    #[tool(description = "Get the full budget overview for a cycle including 50/30/20 bucket progress, income, spending, recurring summary, FX status, and Safe-to-Spend breakdown.")]
    async fn get_budget_overview(
        &self,
        Parameters(params): Parameters<PeriodDateParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let auth = extract_auth(&ctx)?;
        auth.require_scope("read:budget").map_err(map_app_error)?;
        let (actor_type, actor_id) = auth.audit_actor();
        spawn_access_log(
            self.state.db.clone(),
            auth.user_id,
            actor_type,
            actor_id,
            "mcp.tool_called",
            "access",
            serde_json::json!({ "tool": "get_budget_overview" }),
        );

        let overview = get_budget_overview(
            &self.state.db,
            auth.user_id,
            &auth.base_currency,
            params.period_date,
        )
        .await
        .map_err(map_app_error)?;

        Ok(CallToolResult::success(vec![ContentBlock::text(
            serialize_json_text(&overview)?,
        )]))
    }

    #[tool(description = "Get the inspectable Safe-to-Spend calculation (budget cap vs. liquidity cap, daily safe-to-spend, and recurring bill reservations) for a budget period.")]
    async fn get_safe_to_spend(
        &self,
        Parameters(params): Parameters<PeriodDateParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let auth = extract_auth(&ctx)?;
        auth.require_scope("read:budget").map_err(map_app_error)?;
        let (actor_type, actor_id) = auth.audit_actor();
        spawn_access_log(
            self.state.db.clone(),
            auth.user_id,
            actor_type,
            actor_id,
            "mcp.tool_called",
            "access",
            serde_json::json!({ "tool": "get_safe_to_spend" }),
        );

        let overview = get_budget_overview(
            &self.state.db,
            auth.user_id,
            &auth.base_currency,
            params.period_date,
        )
        .await
        .map_err(map_app_error)?;

        let payload = SafeToSpendPayload {
            base_currency: overview.base_currency,
            period_start: overview.period.period_start,
            period_end: overview.period.period_end,
            safe_to_spend: overview.safe_to_spend,
            recurring_summary: overview.recurring_summary,
        };

        Ok(CallToolResult::success(vec![ContentBlock::text(
            serialize_json_text(&payload)?,
        )]))
    }

    #[tool(description = "List the authenticated user's bank accounts, account types (checking, savings, credit_card), currencies, and current balances.")]
    async fn list_accounts(
        &self,
        Parameters(params): Parameters<ListAccountsParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let auth = extract_auth(&ctx)?;
        auth.require_scope("read:accounts").map_err(map_app_error)?;
        let (actor_type, actor_id) = auth.audit_actor();
        spawn_access_log(
            self.state.db.clone(),
            auth.user_id,
            actor_type,
            actor_id,
            "mcp.tool_called",
            "access",
            serde_json::json!({ "tool": "list_accounts" }),
        );

        let accounts = query_accounts(
            &self.state.db,
            auth.user_id,
            params.include_archived.unwrap_or(false),
        )
        .await
        .map_err(map_app_error)?;

        Ok(CallToolResult::success(vec![ContentBlock::text(
            serialize_json_text(&accounts)?,
        )]))
    }

    #[tool(description = "Search and paginate transactions by account, status, kind, category, uncategorized/review flags, date range, or text search.")]
    async fn search_transactions(
        &self,
        Parameters(params): Parameters<SearchTransactionsParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let auth = extract_auth(&ctx)?;
        auth.require_scope("read:transactions")
            .map_err(map_app_error)?;
        let (actor_type, actor_id) = auth.audit_actor();
        spawn_access_log(
            self.state.db.clone(),
            auth.user_id,
            actor_type,
            actor_id,
            "mcp.tool_called",
            "access",
            serde_json::json!({ "tool": "search_transactions" }),
        );

        let query = ListTransactionsQuery {
            account_id: params.account_id,
            status: params.status,
            kind: params.kind,
            category_id: params.category_id,
            uncategorized: params.uncategorized,
            needs_review: params.needs_review,
            date_from: params.date_from,
            date_to: params.date_to,
            search: params.search,
            cursor: params.cursor,
            limit: params.limit,
        };

        let res = query_transactions(&self.state.db, auth.user_id, &query)
            .await
            .map_err(map_app_error)?;

        Ok(CallToolResult::success(vec![ContentBlock::text(
            serialize_json_text(&res)?,
        )]))
    }

    #[tool(description = "Get an expense spending breakdown grouped by category, bucket, or merchant for a budget cycle or explicit date range.")]
    async fn get_spending_breakdown(
        &self,
        Parameters(params): Parameters<SpendingBreakdownParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let auth = extract_auth(&ctx)?;
        auth.require_scope("read:budget").map_err(map_app_error)?;
        let (actor_type, actor_id) = auth.audit_actor();
        spawn_access_log(
            self.state.db.clone(),
            auth.user_id,
            actor_type,
            actor_id,
            "mcp.tool_called",
            "access",
            serde_json::json!({ "tool": "get_spending_breakdown" }),
        );

        let breakdown = get_spending_breakdown(
            &self.state.db,
            auth.user_id,
            &auth.base_currency,
            params.period_date,
            params.date_from,
            params.date_to,
            params.group_by.as_deref(),
            params.include_pending.unwrap_or(true),
        )
        .await
        .map_err(map_app_error)?;

        Ok(CallToolResult::success(vec![ContentBlock::text(
            serialize_json_text(&breakdown)?,
        )]))
    }

    #[tool(description = "Get multi-period income, expense, net cashflow, and savings rate trends aligned to the user's budget cycle.")]
    async fn get_cashflow_trends(
        &self,
        Parameters(params): Parameters<CashflowTrendsParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let auth = extract_auth(&ctx)?;
        auth.require_scope("read:budget").map_err(map_app_error)?;
        let (actor_type, actor_id) = auth.audit_actor();
        spawn_access_log(
            self.state.db.clone(),
            auth.user_id,
            actor_type,
            actor_id,
            "mcp.tool_called",
            "access",
            serde_json::json!({ "tool": "get_cashflow_trends" }),
        );

        let trends = get_cashflow_trends(
            &self.state.db,
            auth.user_id,
            &auth.base_currency,
            params.months,
            params.period_date,
            params.include_pending.unwrap_or(true),
        )
        .await
        .map_err(map_app_error)?;

        Ok(CallToolResult::success(vec![ContentBlock::text(
            serialize_json_text(&trends)?,
        )]))
    }

    #[tool(description = "List budget buckets, categories, and automatic categorization rules ordered by priority.")]
    async fn list_categories_and_rules(
        &self,
        Parameters(params): Parameters<ListCategoriesAndRulesParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let auth = extract_auth(&ctx)?;
        auth.require_any_scope(&["read:budget", "read:transactions"])
            .map_err(map_app_error)?;
        let (actor_type, actor_id) = auth.audit_actor();
        spawn_access_log(
            self.state.db.clone(),
            auth.user_id,
            actor_type,
            actor_id,
            "mcp.tool_called",
            "access",
            serde_json::json!({ "tool": "list_categories_and_rules" }),
        );

        let cats = query_categories_and_buckets(
            &self.state.db,
            auth.user_id,
            params.include_archived.unwrap_or(false),
        )
        .await
        .map_err(map_app_error)?;
        let rules = query_rules(&self.state.db, auth.user_id)
            .await
            .map_err(map_app_error)?;

        let payload = serde_json::json!({
            "buckets": cats.buckets,
            "categories": cats.categories,
            "rules": rules,
        });

        Ok(CallToolResult::success(vec![ContentBlock::text(
            serialize_json_text(&payload)?,
        )]))
    }

    #[tool(description = "List recurring bills, subscriptions, expected income, and savings transfers with paid/unpaid status for the target period.")]
    async fn list_recurring_items(
        &self,
        Parameters(params): Parameters<ListRecurringItemsParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let auth = extract_auth(&ctx)?;
        auth.require_scope("read:budget").map_err(map_app_error)?;
        let (actor_type, actor_id) = auth.audit_actor();
        spawn_access_log(
            self.state.db.clone(),
            auth.user_id,
            actor_type,
            actor_id,
            "mcp.tool_called",
            "access",
            serde_json::json!({ "tool": "list_recurring_items" }),
        );

        let items = query_recurring_items(
            &self.state.db,
            auth.user_id,
            &auth.base_currency,
            params.period_date,
            params.include_inactive.unwrap_or(false),
        )
        .await
        .map_err(map_app_error)?;

        Ok(CallToolResult::success(vec![ContentBlock::text(
            serialize_json_text(&items)?,
        )]))
    }

    #[tool(description = "Categorize or update a transaction (category, kind, lock flag, notes). Records feedback, locks manual changes, and logs an MCP audit entry.")]
    async fn categorize_transaction(
        &self,
        Parameters(params): Parameters<CategorizeTransactionParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let auth = extract_auth(&ctx)?;
        auth.require_scope("write:transactions")
            .map_err(map_app_error)?;

        let req = UpdateTransactionRequest {
            category_id: params.category_id,
            clear_category: params.clear_category.unwrap_or(false),
            kind: params.kind,
            is_category_locked: params.is_category_locked,
            notes: params.notes,
        };

        let res = apply_transaction_update(&self.state.db, &auth, params.transaction_id, req)
            .await
            .map_err(map_app_error)?;

        Ok(CallToolResult::success(vec![ContentBlock::text(
            serialize_json_text(&res)?,
        )]))
    }

    #[tool(description = "Create a new automatic categorization rule with optional immediate backfill across unlocked transactions.")]
    async fn create_categorization_rule(
        &self,
        Parameters(params): Parameters<CreateRuleParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let auth = extract_auth(&ctx)?;
        auth.require_scope("write:transactions")
            .map_err(map_app_error)?;

        let req = crate::routes::rules::CreateRuleRequest {
            name: params.name,
            priority: params.priority,
            is_active: params.is_active.unwrap_or(true),
            conditions: params.conditions,
            target_category_id: params.target_category_id,
            target_kind: params.target_kind,
            apply_to_existing: params.apply_to_existing.unwrap_or(false),
            source_transaction_id: None,
        };

        let res = create_rule_for_user(&self.state.db, &auth, req)
            .await
            .map_err(map_app_error)?;

        Ok(CallToolResult::success(vec![ContentBlock::text(
            serialize_json_text(&res)?,
        )]))
    }

    #[tool(description = "Update the active budget plan (name, cycle_start_day 1-28, income_basis, expected_monthly_income_minor, rolling_avg_months).")]
    async fn update_budget_plan(
        &self,
        Parameters(params): Parameters<UpdateBudgetPlanParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let auth = extract_auth(&ctx)?;
        auth.require_scope("write:budget").map_err(map_app_error)?;

        let req = crate::routes::budget::UpdateBudgetPlanRequest {
            name: params.name,
            cycle_start_day: params.cycle_start_day,
            income_basis: params.income_basis,
            expected_monthly_income_minor: params.expected_monthly_income_minor,
            rolling_avg_months: params.rolling_avg_months,
        };

        let res = update_budget_plan_for_user(&self.state.db, &auth, req)
            .await
            .map_err(map_app_error)?;

        Ok(CallToolResult::success(vec![ContentBlock::text(
            serialize_json_text(&res)?,
        )]))
    }

    #[tool(description = "Trigger an on-demand bank sync for a specific connection_id or all active bank connections.")]
    async fn trigger_bank_sync(
        &self,
        Parameters(params): Parameters<TriggerBankSyncParams>,
        ctx: RequestContext<RoleServer>,
    ) -> Result<CallToolResult, ErrorData> {
        let auth = extract_auth(&ctx)?;
        auth.require_scope("sync:trigger").map_err(map_app_error)?;

        if let Some(connection_id) = params.connection_id {
            let summary = trigger_sync_for_user(&self.state, &auth, connection_id, None)
                .await
                .map_err(map_app_error)?;
            return Ok(CallToolResult::success(vec![ContentBlock::text(
                serialize_json_text(&summary)?,
            )]));
        }

        let conn_ids: Vec<Uuid> = sqlx::query_scalar(
            r#"
            SELECT id
            FROM bank_connections
            WHERE user_id = $1
              AND status IN ('active', 'expiring_soon')
            ORDER BY created_at ASC
            "#,
        )
        .bind(auth.user_id)
        .fetch_all(&self.state.db)
        .await
        .map_err(|e| map_app_error(crate::error::AppError::Database(e)))?;

        let mut synced = Vec::new();
        let mut errors = Vec::new();
        for cid in conn_ids {
            match trigger_sync_for_user(&self.state, &auth, cid, None).await {
                Ok(summary) => synced.push(summary),
                Err(err) => errors.push(SyncErrorEntry {
                    connection_id: cid,
                    error: err.to_string(),
                }),
            }
        }

        let payload = TriggerSyncBatchPayload { synced, errors };
        Ok(CallToolResult::success(vec![ContentBlock::text(
            serialize_json_text(&payload)?,
        )]))
    }
}
