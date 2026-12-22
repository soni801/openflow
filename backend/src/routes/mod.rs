pub mod accounts;
pub mod analytics;
pub mod audit_logs;
pub mod auth;
pub mod bank_connections;
pub mod enable_banking_app;
pub mod budget;
pub mod categories;
pub mod export;
pub mod health;
pub mod invitations;
pub mod profile;
pub mod recurring;
pub mod rules;
pub mod security;
pub mod shares;
pub mod tokens;
pub mod transactions;
pub mod webhooks;

use axum::{
    Router,
    http::{HeaderName, HeaderValue, Method, header},
};
use tower_http::{
    compression::CompressionLayer,
    cors::{AllowOrigin, CorsLayer},
    services::{ServeDir, ServeFile},
    trace::TraceLayer,
};
use utoipa::{
    Modify, OpenApi,
    openapi::security::{ApiKey, ApiKeyValue, HttpAuthScheme, HttpBuilder, SecurityScheme},
};
use utoipa_axum::{router::OpenApiRouter, routes};
use utoipa_swagger_ui::SwaggerUi;

use crate::auth::{AppState, SESSION_COOKIE_NAME};

struct SecurityAddon;

impl Modify for SecurityAddon {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        if let Some(components) = openapi.components.as_mut() {
            components.add_security_scheme(
                "bearer_auth",
                SecurityScheme::Http(
                    HttpBuilder::new()
                        .scheme(HttpAuthScheme::Bearer)
                        .bearer_format("PAT")
                        .build(),
                ),
            );
            components.add_security_scheme(
                "cookie_auth",
                SecurityScheme::ApiKey(ApiKey::Cookie(ApiKeyValue::new(SESSION_COOKIE_NAME))),
            );
        }
    }
}

#[derive(OpenApi)]
#[openapi(
    info(
        title = "OpenFlow API",
        version = "0.4.3",
        description = "Self-hosted, multi-user personal budgeting API."
    ),
    modifiers(&SecurityAddon)
)]
struct ApiDoc;

pub fn build_router(state: AppState) -> Router {
    let static_dir = state.config.static_dir.clone();

    let (api_router, openapi) = OpenApiRouter::with_openapi(ApiDoc::openapi())
        .routes(routes!(health::health_check))
        .routes(routes!(health::get_changelog))
        .routes(routes!(auth::auth_config))
        .routes(routes!(auth::legal_documents))
        .routes(routes!(auth::register))
        .routes(routes!(auth::login))
        .routes(routes!(auth::logout))
        .routes(routes!(auth::me))
        .routes(routes!(profile::update_profile, profile::delete_account))
        .routes(routes!(profile::request_delete_account_code))
        .routes(routes!(profile::request_email_change))
        .routes(routes!(profile::cancel_email_change))
        .routes(routes!(profile::delete_avatar))
        .routes(routes!(shares::list_shares, shares::create_share))
        .routes(routes!(shares::update_share, shares::delete_share))
        .routes(routes!(webhooks::list_webhooks, webhooks::create_webhook))
        .routes(routes!(webhooks::update_webhook, webhooks::delete_webhook))
        .routes(routes!(webhooks::test_webhook))
        .routes(routes!(webhooks::list_webhook_deliveries))
        .routes(routes!(auth::verify_email))
        .routes(routes!(auth::confirm_email_change))
        .routes(routes!(auth::resend_verification))
        .routes(routes!(auth::forgot_password))
        .routes(routes!(auth::reset_password))
        .routes(routes!(invitations::validate_invitation))
        .routes(routes!(invitations::accept_invitation))
        .routes(routes!(invitations::list_admin_users))
        .routes(routes!(invitations::update_admin_user_role))
        .routes(routes!(invitations::update_password_policy))
        .routes(routes!(
            invitations::list_invitations,
            invitations::create_invitation
        ))
        .routes(routes!(invitations::revoke_invitation))
        .routes(routes!(tokens::list_tokens, tokens::create_token))
        .routes(routes!(tokens::revoke_token))
        .routes(routes!(security::get_security_status))
        .routes(routes!(security::change_password))
        .routes(routes!(security::list_sessions))
        .routes(routes!(security::revoke_session))
        .routes(routes!(security::revoke_other_sessions))
        .routes(routes!(security::revoke_all_sessions))
        .routes(routes!(security::setup_totp))
        .routes(routes!(security::confirm_totp))
        .routes(routes!(security::disable_totp))
        .routes(routes!(security::regenerate_recovery_codes))
        .routes(routes!(bank_connections::get_status))
        .routes(routes!(bank_connections::list_aspsps))
        .routes(routes!(bank_connections::list_connections))
        .routes(routes!(bank_connections::start_authorize))
        .routes(routes!(bank_connections::oauth_callback))
        .routes(routes!(bank_connections::complete_manual))
        .routes(routes!(enable_banking_app::save, enable_banking_app::remove))
        .routes(routes!(bank_connections::connect_simplefin))
        .routes(routes!(bank_connections::connect_teller))
        .routes(routes!(bank_connections::trigger_sync))
        .routes(routes!(bank_connections::list_sync_runs))
        .routes(routes!(bank_connections::delete_connection))
        .routes(routes!(accounts::list_accounts))
        .routes(routes!(accounts::update_account))
        .routes(routes!(categories::list_categories, categories::create_category))
        .routes(routes!(categories::update_category, categories::delete_category))
        .routes(routes!(rules::list_rules, rules::create_rule))
        .routes(routes!(rules::update_rule, rules::delete_rule))
        .routes(routes!(rules::apply_categorization))
        .routes(routes!(budget::get_overview))
        .routes(routes!(budget::get_plan, budget::update_plan))
        .routes(routes!(budget::update_buckets))
        .routes(routes!(budget::update_current_period))
        .routes(routes!(budget::list_fx_rates))
        .routes(routes!(budget::trigger_fx_refresh))
        .routes(routes!(
            recurring::list_recurring_items,
            recurring::create_recurring_item
        ))
        .routes(routes!(recurring::list_recurring_suggestions))
        .routes(routes!(
            recurring::update_recurring_item,
            recurring::delete_recurring_item
        ))
        .routes(routes!(analytics::get_spending_breakdown_handler))
        .routes(routes!(analytics::get_cashflow_trends_handler))
        .routes(routes!(analytics::get_balance_history_handler))
        .routes(routes!(analytics::get_financial_health_handler))
        .routes(routes!(audit_logs::list_audit_logs))
        .routes(routes!(audit_logs::list_admin_audit_logs))
        .routes(routes!(export::export_transactions))
        .routes(routes!(export::export_budget))
        .routes(routes!(transactions::list_transactions))
        .routes(routes!(transactions::get_transaction, transactions::update_transaction))
        .split_for_parts();

    let api_router = api_router
        .route("/api/v1/profile/avatar", axum::routing::put(profile::upload_avatar))
        .route("/api/v1/users/{id}/avatar", axum::routing::get(profile::get_user_avatar))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            crate::idempotency::idempotency_middleware,
        ));

    let mut rest_and_spa = api_router;
    if state.config.enable_api_docs {
        rest_and_spa =
            rest_and_spa.merge(SwaggerUi::new("/api/docs").url("/api/openapi.json", openapi));
    }
    let mut rest_and_spa = rest_and_spa.with_state(state.clone());

    if let Some(ref privacy_url) = state.config.privacy_policy_url {
        let target = privacy_url.clone();
        rest_and_spa = rest_and_spa.route(
            "/privacy",
            axum::routing::get(move || async move { axum::response::Redirect::temporary(&target) }),
        );
    }
    if let Some(ref terms_url) = state.config.terms_url {
        let target = terms_url.clone();
        rest_and_spa = rest_and_spa.route(
            "/terms",
            axum::routing::get(move || async move { axum::response::Redirect::temporary(&target) }),
        );
    }

    if static_dir.exists() {
        let index_html = static_dir.join("index.html");
        let spa_service = ServeDir::new(&static_dir).not_found_service(ServeFile::new(index_html.clone()));
        if state.config.privacy_policy_url.is_none() {
            rest_and_spa = rest_and_spa.route_service("/privacy", ServeFile::new(index_html.clone()));
        }
        if state.config.terms_url.is_none() {
            rest_and_spa = rest_and_spa.route_service("/terms", ServeFile::new(index_html));
        }
        rest_and_spa = rest_and_spa.fallback_service(spa_service);
    }

    let cors_origins: Vec<HeaderValue> = state
        .config
        .cors_allowed_origins
        .iter()
        .filter_map(|origin| match HeaderValue::from_str(origin) {
            Ok(val) => Some(val),
            Err(err) => {
                tracing::warn!(origin = %origin, error = %err, "Ignoring invalid CORS origin");
                None
            }
        })
        .collect();

    // Apply gzip compression only to REST + SPA; keep /mcp uncompressed for SSE streaming.
    let compressed_app = rest_and_spa.layer(CompressionLayer::new());

    let state_for_headers = state.clone();
    let state_for_csrf = state.clone();
    let mut router = Router::new()
        .merge(crate::mcp::build_mcp_router(state))
        .merge(compressed_app)
        .layer(axum::middleware::from_fn_with_state(
            state_for_csrf,
            crate::security::csrf_origin_middleware,
        ))
        .layer(axum::middleware::from_fn_with_state(
            state_for_headers,
            crate::security::security_headers_middleware,
        ));

    if !cors_origins.is_empty() {
        let cors = CorsLayer::new()
            .allow_origin(AllowOrigin::list(cors_origins))
            .allow_credentials(true)
            .allow_methods([
                Method::GET,
                Method::POST,
                Method::PUT,
                Method::PATCH,
                Method::DELETE,
                Method::OPTIONS,
            ])
            .allow_headers([
                header::AUTHORIZATION,
                header::CONTENT_TYPE,
                header::ACCEPT,
                HeaderName::from_static("idempotency-key"),
                HeaderName::from_static("mcp-session-id"),
                HeaderName::from_static("x-workspace-owner"),
            ]);
        router = router.layer(cors);
    }

    router.layer(TraceLayer::new_for_http())
}
