pub mod prompts;
pub mod resources;
pub mod tools;

use std::sync::Arc;

use axum::{
    Router,
    extract::{Request, State},
    http::header::AUTHORIZATION,
    middleware::{self, Next},
    response::{IntoResponse, Response},
};
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    handler::server::router::{prompt::PromptRouter, tool::ToolRouter},
    model::{
        ErrorCode, Implementation, ListResourcesResult, PaginatedRequestParams, ProtocolVersion,
        ReadResourceRequestParams, ReadResourceResponse, ServerCapabilities, ServerConfig,
    },
    prompt_handler,
    service::RequestContext,
    tool_handler,
    transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
    },
};
use url::Url;

use crate::{
    auth::{ActorType, AppState, AuthContext, authenticate_bearer_token},
    error::AppError,
};

#[derive(Clone)]
pub struct OpenFlowMcpServer {
    pub state: AppState,
    pub tool_router: ToolRouter<Self>,
    pub prompt_router: PromptRouter<Self>,
}

impl OpenFlowMcpServer {
    pub fn new(state: AppState) -> Self {
        Self {
            state,
            tool_router: Self::tool_router(),
            prompt_router: Self::prompt_router(),
        }
    }
}

#[tool_handler(router = self.tool_router)]
#[prompt_handler(router = self.prompt_router)]
impl ServerHandler for OpenFlowMcpServer {
    fn get_info(&self) -> ServerConfig {
        let mut info = ServerConfig::new(
            ServerCapabilities::builder()
                .enable_tools()
                .enable_resources()
                .enable_prompts()
                .build(),
        );
        info.protocol_version = ProtocolVersion::V_2025_03_26;
        info.server_info = Implementation::new("openflow", env!("CARGO_PKG_VERSION"));
        info.instructions = Some(
            "OpenFlow personal budgeting MCP server. Use tools to inspect accounts, transactions, budget buckets, Safe-to-Spend, spending breakdowns, cashflow trends, and recurring items, or to categorize transactions, create rules, update budget plans, and trigger bank syncs. All requests require a scoped Personal Access Token (PAT) and are audit-logged."
                .to_string(),
        );
        info
    }

    async fn list_resources(
        &self,
        _request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListResourcesResult, ErrorData> {
        let _auth = extract_auth(&context)?;
        Ok(resources::list_available_resources())
    }

    async fn read_resource(
        &self,
        request: ReadResourceRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<ReadResourceResponse, ErrorData> {
        let auth = extract_auth(&context)?;
        resources::read_resource_by_uri(&self.state, &auth, &request.uri).await
    }
}

pub fn extract_auth(ctx: &RequestContext<RoleServer>) -> Result<AuthContext, ErrorData> {
    let parts = ctx
        .extensions
        .get::<axum::http::request::Parts>()
        .ok_or_else(|| ErrorData::new(ErrorCode(-32001), "Authentication required.", None))?;

    parts
        .extensions
        .get::<AuthContext>()
        .cloned()
        .ok_or_else(|| ErrorData::new(ErrorCode(-32001), "Authentication required.", None))
}

pub fn map_app_error(err: AppError) -> ErrorData {
    match err {
        AppError::Unauthorized | AppError::TotpRequired => {
            ErrorData::new(ErrorCode(-32001), "Authentication required.", None)
        }
        AppError::EmailNotVerified => {
            ErrorData::new(ErrorCode(-32003), "Email verification required.", None)
        }
        AppError::Forbidden(msg) => {
            ErrorData::new(ErrorCode(-32003), format!("Forbidden: {msg}"), None)
        }
        AppError::NotFound(msg) => ErrorData::new(ErrorCode(-32004), msg, None),
        AppError::Conflict(msg) => ErrorData::new(ErrorCode(-32009), msg, None),
        AppError::BadRequest(msg) => ErrorData::invalid_params(msg, None),
        AppError::TooManyRequests(msg) => ErrorData::new(ErrorCode(-32029), msg, None),
        AppError::Database(err) => {
            tracing::error!(error = %err, "MCP database error");
            ErrorData::internal_error("An unexpected database error occurred.", None)
        }
        AppError::Internal(msg) => {
            tracing::error!(error = %msg, "MCP internal error");
            ErrorData::internal_error("An unexpected internal error occurred.", None)
        }
        other => ErrorData::internal_error(other.to_string(), None),
    }
}

pub fn serialize_json_text<T: serde::Serialize>(value: &T) -> Result<String, ErrorData> {
    serde_json::to_string_pretty(value)
        .map_err(|e| ErrorData::internal_error(format!("Failed to serialize MCP response: {e}"), None))
}

async fn mcp_auth_middleware(
    State(state): State<AppState>,
    mut req: Request,
    next: Next,
) -> Response {
    let token = req
        .headers()
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|h| h.strip_prefix("Bearer "));

    let Some(raw_token) = token else {
        return AppError::Unauthorized.into_response();
    };

    match authenticate_bearer_token(&state.db, raw_token, ActorType::Mcp).await {
        Ok(auth) => {
            req.extensions_mut().insert(auth);
            next.run(req).await
        }
        Err(err) => err.into_response(),
    }
}

/// Hosts accepted by the MCP transport's DNS rebinding check: loopback and the public address.
fn allowed_hosts(public_base_url: &str) -> Vec<String> {
    let mut hosts = vec![
        "localhost".to_string(),
        "127.0.0.1".to_string(),
        "::1".to_string(),
    ];
    if let Ok(url) = Url::parse(public_base_url.trim())
        && let Some(host) = url.host_str()
    {
        hosts.push(host.to_string());
    }
    hosts
}

pub fn build_mcp_router(state: AppState) -> Router {
    let service_state = state.clone();
    let mcp_service = StreamableHttpService::new(
        move || Ok(OpenFlowMcpServer::new(service_state.clone())),
        Arc::new(LocalSessionManager::default()),
        StreamableHttpServerConfig::default()
            .with_allowed_hosts(allowed_hosts(&state.config.public_base_url)),
    );

    Router::new()
        .nest_service("/mcp", mcp_service)
        .layer(middleware::from_fn_with_state(state, mcp_auth_middleware))
}

#[cfg(test)]
mod tests {
    use rmcp::model::ErrorCode;
    use uuid::Uuid;

    use super::{allowed_hosts, map_app_error};
    use crate::{
        auth::{ActorType, AuthContext, WorkspacePermission},
        error::AppError,
    };

    #[test]
    fn mcp_actor_uses_mcp_audit_type_and_enforces_scopes() {
        let token_id = Uuid::new_v4();
        let uid = Uuid::new_v4();
        let auth = AuthContext {
            user_id: uid,
            actor_user_id: uid,
            email: "mcp@openflow.local".to_string(),
            display_name: "MCP User".to_string(),
            base_currency: "NOK".to_string(),
            actor_base_currency: "NOK".to_string(),
            actor_type: ActorType::Mcp,
            workspace_permission: WorkspacePermission::Owner,
            session_id: None,
            token_id: Some(token_id),
            totp_enabled: false,
            email_verified: true,
            is_admin: true,
            avatar_url: None,
            scopes: vec!["read:budget".to_string()],
        };

        assert_eq!(auth.audit_actor(), ("mcp", token_id));
        assert!(auth.require_scope("read:budget").is_ok());
        assert!(matches!(
            auth.require_scope("write:budget"),
            Err(AppError::Forbidden(_))
        ));
        assert!(auth.require_session().is_err());
        assert!(auth.require_admin_session().is_err());
    }

    #[test]
    fn map_app_error_translates_domain_errors_accurately() {
        let forbidden = map_app_error(AppError::Forbidden("missing scope".to_string()));
        assert_eq!(forbidden.code, ErrorCode(-32003));

        let not_found = map_app_error(AppError::NotFound("Transaction not found.".to_string()));
        assert_eq!(not_found.code, ErrorCode(-32004));

        let bad_req = map_app_error(AppError::BadRequest("invalid date".to_string()));
        assert_eq!(bad_req.code, ErrorCode::INVALID_PARAMS);

        let db_err = map_app_error(AppError::Database(sqlx::Error::RowNotFound));
        assert_eq!(db_err.code, ErrorCode::INTERNAL_ERROR);
        assert!(!db_err.message.contains("RowNotFound"));
    }

    #[test]
    fn mcp_accepts_loopback_and_the_public_host() {
        let hosts = allowed_hosts("https://openflow.example.com:8443/");
        assert!(hosts.contains(&"localhost".to_string()));
        assert!(hosts.contains(&"openflow.example.com".to_string()));
    }
}
