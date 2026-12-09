use rmcp::{
    ErrorData,
    model::{ListResourcesResult, ReadResourceResponse, ReadResourceResult, Resource, ResourceContents},
};

use super::{map_app_error, serialize_json_text};
use crate::{
    auth::{AppState, AuthContext},
    routes::{
        accounts::query_accounts,
        audit_logs::spawn_access_log,
        categories::query_categories_and_buckets,
    },
    services::budget::get_budget_overview,
};

pub const URI_BUDGET_CURRENT: &str = "openflow://budget/current";
pub const URI_ACCOUNTS: &str = "openflow://accounts";
pub const URI_CATEGORIES: &str = "openflow://categories";

pub fn list_available_resources() -> ListResourcesResult {
    ListResourcesResult::with_all_items(vec![
        Resource::new(URI_BUDGET_CURRENT, "Current Budget Overview")
            .with_title("Current Budget & Safe-to-Spend")
            .with_description("Current budget cycle overview, 50/30/20 bucket progress, and Safe-to-Spend breakdown.")
            .with_mime_type("application/json"),
        Resource::new(URI_ACCOUNTS, "Bank Accounts")
            .with_title("Connected Bank Accounts")
            .with_description("Active bank accounts, account types, currencies, and balances.")
            .with_mime_type("application/json"),
        Resource::new(URI_CATEGORIES, "Categories & Buckets")
            .with_title("Budget Categories & Buckets")
            .with_description("Configured budget buckets and active expense/income/transfer categories.")
            .with_mime_type("application/json"),
    ])
}

pub async fn read_resource_by_uri(
    state: &AppState,
    auth: &AuthContext,
    uri: &str,
) -> Result<ReadResourceResponse, ErrorData> {
    let json_text = match uri {
        URI_BUDGET_CURRENT => {
            auth.require_scope("read:budget").map_err(map_app_error)?;
            let overview =
                get_budget_overview(&state.db, auth.user_id, &auth.base_currency, None)
                    .await
                    .map_err(map_app_error)?;
            serialize_json_text(&overview)?
        }
        URI_ACCOUNTS => {
            auth.require_scope("read:accounts").map_err(map_app_error)?;
            let accounts = query_accounts(&state.db, auth.user_id, false)
                .await
                .map_err(map_app_error)?;
            serialize_json_text(&accounts)?
        }
        URI_CATEGORIES => {
            auth.require_any_scope(&["read:budget", "read:transactions"])
                .map_err(map_app_error)?;
            let cats = query_categories_and_buckets(&state.db, auth.user_id, false)
                .await
                .map_err(map_app_error)?;
            serialize_json_text(&cats)?
        }
        _ => {
            return Err(ErrorData::resource_not_found(
                format!("Unknown resource URI: {uri}"),
                None,
            ));
        }
    };

    let (actor_type, actor_id) = auth.audit_actor();
    spawn_access_log(
        state.db.clone(),
        auth.user_id,
        actor_type,
        actor_id,
        "mcp.resource_read",
        "access",
        serde_json::json!({ "uri": uri }),
    );

    Ok(ReadResourceResponse::from(ReadResourceResult::new(vec![
        ResourceContents::text(json_text, uri),
    ])))
}
