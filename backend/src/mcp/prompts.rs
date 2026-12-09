use rmcp::{
    ErrorData,
    handler::server::wrapper::Parameters,
    model::{GetPromptResult, PromptMessage, Role},
    prompt, prompt_router, schemars,
};
use serde::Deserialize;

use super::OpenFlowMcpServer;

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct MonthlyReviewPromptParams {
    /// Optional reference date (YYYY-MM-DD) for the budget period to review.
    pub period_date: Option<String>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct TriageUncategorizedPromptParams {
    /// Maximum number of uncategorized/review transactions to inspect (default 25).
    pub limit: Option<i64>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct SubscriptionAuditPromptParams {
    /// Number of past budget cycles to analyze (default 3).
    pub months: Option<i16>,
}

#[prompt_router(vis = "pub")]
impl OpenFlowMcpServer {
    #[prompt(description = "Run a structured monthly budget, Safe-to-Spend, and cashflow review.")]
    async fn monthly_review(
        &self,
        Parameters(params): Parameters<MonthlyReviewPromptParams>,
    ) -> Result<GetPromptResult, ErrorData> {
        let period_clause = params
            .period_date
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|d| format!("for period_date={d}"))
            .unwrap_or_else(|| "for the current budget cycle".to_string());

        let text = format!(
            "Perform a concise financial review {period_clause} using OpenFlow tools:\n\
            1. Call `get_budget_overview` and `get_safe_to_spend`.\n\
            2. Call `get_spending_breakdown` (group_by='category' and group_by='bucket') and `get_cashflow_trends` (months=6).\n\
            3. Summarize income vs. expenses, 50/30/20 bucket pacing, Safe-to-Spend binding constraint (budget vs. liquidity), any uncategorized expenses, and 2-3 actionable recommendations."
        );

        Ok(
            GetPromptResult::new(vec![PromptMessage::new_text(Role::User, text)])
                .with_description("Monthly budget and Safe-to-Spend review"),
        )
    }

    #[prompt(description = "Triage uncategorized and needs-review transactions and propose reusable rules.")]
    async fn triage_uncategorized(
        &self,
        Parameters(params): Parameters<TriageUncategorizedPromptParams>,
    ) -> Result<GetPromptResult, ErrorData> {
        let limit = params.limit.unwrap_or(25).clamp(1, 200);
        let text = format!(
            "Help triage uncategorized transactions in OpenFlow:\n\
            1. Call `list_categories_and_rules` to see available categories and existing rules.\n\
            2. Call `search_transactions` with `uncategorized=true` (limit={limit}) and also check `needs_review=true`.\n\
            3. Group recurring merchants, propose the best matching category for each, and ask for confirmation before calling `categorize_transaction` or `create_categorization_rule`."
        );

        Ok(
            GetPromptResult::new(vec![PromptMessage::new_text(Role::User, text)])
                .with_description("Triage uncategorized transactions"),
        )
    }

    #[prompt(description = "Audit active subscriptions and recurring bills against recent spending.")]
    async fn subscription_audit(
        &self,
        Parameters(params): Parameters<SubscriptionAuditPromptParams>,
    ) -> Result<GetPromptResult, ErrorData> {
        let months = params.months.unwrap_or(3).clamp(1, 12);
        let text = format!(
            "Audit recurring bills and subscriptions over the last {months} cycles in OpenFlow:\n\
            1. Call `list_recurring_items` to inspect tracked bills and subscriptions.\n\
            2. Call `get_spending_breakdown` with `group_by='merchant'` and `search_transactions` for recent `expense` rows.\n\
            3. Identify unpaid due bills, duplicate or forgotten subscriptions, and cost increases."
        );

        Ok(
            GetPromptResult::new(vec![PromptMessage::new_text(Role::User, text)])
                .with_description("Subscription and recurring bill audit"),
        )
    }
}
