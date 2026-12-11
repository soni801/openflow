use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
};

use axum::{
    extract::FromRequestParts,
    http::{header::AUTHORIZATION, request::Parts},
};
use axum_extra::extract::CookieJar;
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    config::Config, crypto::sha256_hex, enable_banking::EnableBankingClient, error::AppError,
};

pub const SESSION_COOKIE_NAME: &str = "openflow_session";

pub const VALID_SCOPES: &[&str] = &[
    "read:accounts",
    "read:transactions",
    "write:transactions",
    "read:budget",
    "write:budget",
    "sync:trigger",
];

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub config: Config,
    pub enable_banking: Option<Arc<EnableBankingClient>>,
    pub teller: Option<Arc<crate::teller::TellerClient>>,
    pub mailer: Option<Arc<crate::services::email::Mailer>>,
    pub syncing_connections: Arc<Mutex<HashSet<Uuid>>>,
    pub auth_rate_limiter: Arc<crate::security::AuthRateLimiter>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ActorType {
    User,
    ApiToken,
    Mcp,
}

pub fn format_avatar_url(
    user_id: Uuid,
    avatar_updated_at: Option<chrono::DateTime<chrono::Utc>>,
) -> Option<String> {
    avatar_updated_at.map(|ts| format!("/api/v1/users/{user_id}/avatar?v={}", ts.timestamp_millis()))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkspacePermission {
    Owner,
    Write,
    Read,
}

#[derive(Clone, Debug)]
pub struct AuthContext {
    pub user_id: Uuid,
    pub actor_user_id: Uuid,
    pub email: String,
    pub display_name: String,
    pub base_currency: String,
    pub actor_base_currency: String,
    pub actor_type: ActorType,
    pub workspace_permission: WorkspacePermission,
    pub session_id: Option<Uuid>,
    pub token_id: Option<Uuid>,
    pub totp_enabled: bool,
    pub email_verified: bool,
    pub is_admin: bool,
    pub avatar_url: Option<String>,
    pub scopes: Vec<String>,
}

impl AuthContext {
    pub fn require_scope(&self, scope: &str) -> Result<(), AppError> {
        if (self.actor_type == ActorType::User
            && self.workspace_permission == WorkspacePermission::Owner)
            || self.scopes.iter().any(|s| s == scope)
        {
            Ok(())
        } else if self.workspace_permission == WorkspacePermission::Read {
            Err(AppError::Forbidden(
                "You have read-only access to this shared workspace.".to_string(),
            ))
        } else {
            Err(AppError::Forbidden(format!(
                "Token is missing required scope '{scope}'."
            )))
        }
    }

    pub fn require_any_scope(&self, scopes: &[&str]) -> Result<(), AppError> {
        if (self.actor_type == ActorType::User
            && self.workspace_permission == WorkspacePermission::Owner)
            || scopes.iter().any(|req| self.scopes.iter().any(|s| s == req))
        {
            Ok(())
        } else if self.workspace_permission == WorkspacePermission::Read {
            Err(AppError::Forbidden(
                "You have read-only access to this shared workspace.".to_string(),
            ))
        } else {
            Err(AppError::Forbidden(format!(
                "Token requires one of scopes: {}.",
                scopes.join(", ")
            )))
        }
    }

    pub fn audit_actor(&self) -> (&'static str, Uuid) {
        match self.actor_type {
            ActorType::User => ("user", self.actor_user_id),
            ActorType::ApiToken => ("api_token", self.token_id.unwrap_or(self.actor_user_id)),
            ActorType::Mcp => ("mcp", self.token_id.unwrap_or(self.actor_user_id)),
        }
    }

    pub fn require_session(&self) -> Result<(), AppError> {
        if self.actor_type == ActorType::User {
            Ok(())
        } else {
            Err(AppError::Forbidden(
                "This endpoint requires an interactive user session.".to_string(),
            ))
        }
    }

    pub fn require_owner_session(&self) -> Result<(), AppError> {
        self.require_session()?;
        if self.workspace_permission == WorkspacePermission::Owner {
            Ok(())
        } else {
            Err(AppError::Forbidden(
                "Only the workspace owner can perform this action.".to_string(),
            ))
        }
    }

    pub fn require_admin_session(&self) -> Result<(), AppError> {
        self.require_session()?;
        if self.is_admin {
            Ok(())
        } else {
            Err(AppError::Forbidden(
                "Administrator privileges are required for this action.".to_string(),
            ))
        }
    }
}

#[derive(sqlx::FromRow)]
struct SessionLookupRow {
    session_id: Uuid,
    user_id: Uuid,
    email: String,
    display_name: String,
    base_currency: String,
    totp_enabled: bool,
    email_verified_at: Option<chrono::DateTime<chrono::Utc>>,
    is_admin: bool,
    avatar_updated_at: Option<chrono::DateTime<chrono::Utc>>,
}

#[derive(sqlx::FromRow)]
struct TokenLookupRow {
    token_id: Uuid,
    user_id: Uuid,
    email: String,
    display_name: String,
    base_currency: String,
    totp_enabled: bool,
    email_verified_at: Option<chrono::DateTime<chrono::Utc>>,
    is_admin: bool,
    avatar_updated_at: Option<chrono::DateTime<chrono::Utc>>,
    scopes: Vec<String>,
}

pub async fn authenticate_bearer_token(
    db: &PgPool,
    raw_token: &str,
    actor_type: ActorType,
) -> Result<AuthContext, AppError> {
    let token_hash = sha256_hex(raw_token.trim());
    let row = sqlx::query_as::<_, TokenLookupRow>(
        r#"
        SELECT
            t.id AS token_id,
            u.id AS user_id,
            u.email,
            u.display_name,
            TRIM(u.base_currency) AS base_currency,
            u.totp_enabled,
            u.email_verified_at,
            u.is_admin,
            u.avatar_updated_at,
            t.scopes
        FROM api_tokens t
        JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = $1
          AND t.revoked_at IS NULL
          AND (t.expires_at IS NULL OR t.expires_at > now())
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(db)
    .await?;

    let row = row.ok_or(AppError::Unauthorized)?;

    // Update last_used_at without blocking the request
    let db_clone = db.clone();
    let token_id = row.token_id;
    tokio::spawn(async move {
        let _ = sqlx::query("UPDATE api_tokens SET last_used_at = now() WHERE id = $1")
            .bind(token_id)
            .execute(&db_clone)
            .await;
    });

    Ok(AuthContext {
        user_id: row.user_id,
        actor_user_id: row.user_id,
        email: row.email,
        display_name: row.display_name,
        actor_base_currency: row.base_currency.clone(),
        base_currency: row.base_currency,
        actor_type,
        workspace_permission: WorkspacePermission::Owner,
        session_id: None,
        token_id: Some(row.token_id),
        totp_enabled: row.totp_enabled,
        email_verified: row.email_verified_at.is_some(),
        is_admin: row.is_admin,
        avatar_url: format_avatar_url(row.user_id, row.avatar_updated_at),
        scopes: row.scopes,
    })
}

pub async fn authenticate_session_cookie(
    db: &PgPool,
    raw_cookie: &str,
) -> Result<Option<AuthContext>, AppError> {
    let token_hash = sha256_hex(raw_cookie);
    let row = sqlx::query_as::<_, SessionLookupRow>(
        r#"
        SELECT
            s.id AS session_id,
            u.id AS user_id,
            u.email,
            u.display_name,
            TRIM(u.base_currency) AS base_currency,
            u.totp_enabled,
            u.email_verified_at,
            u.is_admin,
            u.avatar_updated_at
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1
          AND s.expires_at > now()
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(db)
    .await?;

    if let Some(ref r) = row {
        let db_clone = db.clone();
        let session_id = r.session_id;
        tokio::spawn(async move {
            let _ = sqlx::query(
                r#"
                UPDATE sessions
                SET last_seen_at = now()
                WHERE id = $1 AND last_seen_at < now() - interval '1 minute'
                "#,
            )
            .bind(session_id)
            .execute(&db_clone)
            .await;
        });
    }

    Ok(row.map(|r| AuthContext {
        user_id: r.user_id,
        actor_user_id: r.user_id,
        email: r.email,
        display_name: r.display_name,
        actor_base_currency: r.base_currency.clone(),
        base_currency: r.base_currency,
        actor_type: ActorType::User,
        workspace_permission: WorkspacePermission::Owner,
        session_id: Some(r.session_id),
        token_id: None,
        totp_enabled: r.totp_enabled,
        email_verified: r.email_verified_at.is_some(),
        is_admin: r.is_admin,
        avatar_url: format_avatar_url(r.user_id, r.avatar_updated_at),
        scopes: VALID_SCOPES.iter().map(|s| (*s).to_string()).collect(),
    }))
}

/// Resolves the authenticated `user_id` from request headers without mutating `last_used_at`.
pub async fn resolve_user_id_from_headers(
    db: &PgPool,
    headers: &axum::http::HeaderMap,
) -> Result<Option<Uuid>, AppError> {
    if let Some(auth_header) = headers
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        && let Some(token) = auth_header.strip_prefix("Bearer ")
    {
        let token_hash = sha256_hex(token.trim());
        let user_id: Option<Uuid> = sqlx::query_scalar(
            r#"
            SELECT t.user_id
            FROM api_tokens t
            WHERE t.token_hash = $1
              AND t.revoked_at IS NULL
              AND (t.expires_at IS NULL OR t.expires_at > now())
            "#,
        )
        .bind(&token_hash)
        .fetch_optional(db)
        .await?;
        if user_id.is_some() {
            return Ok(user_id);
        }
    }

    let jar = CookieJar::from_headers(headers);
    if let Some(cookie) = jar.get(SESSION_COOKIE_NAME) {
        let token_hash = sha256_hex(cookie.value());
        let user_id: Option<Uuid> = sqlx::query_scalar(
            r#"
            SELECT s.user_id
            FROM sessions s
            WHERE s.token_hash = $1
              AND s.expires_at > now()
            "#,
        )
        .bind(&token_hash)
        .fetch_optional(db)
        .await?;
        if user_id.is_some() {
            return Ok(user_id);
        }
    }

    Ok(None)
}

#[derive(sqlx::FromRow)]
struct SharedWorkspaceLookupRow {
    permission: String,
    base_currency: String,
}

impl FromRequestParts<AppState> for AuthContext {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let requested_workspace = parts
            .headers
            .get("x-workspace-owner")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|raw| {
                Uuid::parse_str(raw)
                    .map_err(|_| AppError::BadRequest("Invalid X-Workspace-Owner header.".to_string()))
            })
            .transpose()?;

        // 1. Check Authorization: Bearer <token>
        if let Some(auth_header) = parts
            .headers
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            && let Some(token) = auth_header.strip_prefix("Bearer ")
        {
            let auth = authenticate_bearer_token(&state.db, token, ActorType::ApiToken).await?;
            if let Some(owner_id) = requested_workspace
                && owner_id != auth.actor_user_id
            {
                return Err(AppError::Forbidden(
                    "API tokens cannot access shared workspaces.".to_string(),
                ));
            }
            if parts.method == axum::http::Method::GET && parts.uri.path() != "/api/v1/audit-logs"
            {
                let (actor_type, actor_id) = auth.audit_actor();
                crate::routes::audit_logs::spawn_access_log(
                    state.db.clone(),
                    auth.user_id,
                    actor_type,
                    actor_id,
                    "api.read",
                    "access",
                    serde_json::json!({
                        "method": parts.method.as_str(),
                        "path": parts.uri.path(),
                    }),
                );
            }
            return Ok(auth);
        }

        // 2. Fallback to HTTP-only session cookie
        let jar = CookieJar::from_headers(&parts.headers);
        if let Some(cookie) = jar.get(SESSION_COOKIE_NAME)
            && let Some(mut auth) = authenticate_session_cookie(&state.db, cookie.value()).await?
        {
            if let Some(owner_id) = requested_workspace
                && owner_id != auth.actor_user_id
            {
                let share = sqlx::query_as::<_, SharedWorkspaceLookupRow>(
                    r#"
                    SELECT s.permission, TRIM(u.base_currency) AS base_currency
                    FROM workspace_shares s
                    JOIN users u ON u.id = s.owner_user_id
                    WHERE s.owner_user_id = $1 AND s.shared_with_user_id = $2
                    "#,
                )
                .bind(owner_id)
                .bind(auth.actor_user_id)
                .fetch_optional(&state.db)
                .await?
                .ok_or_else(|| {
                    AppError::Forbidden("You do not have access to this workspace.".to_string())
                })?;

                auth.user_id = owner_id;
                auth.base_currency = share.base_currency;
                if share.permission == "write" {
                    auth.workspace_permission = WorkspacePermission::Write;
                    auth.scopes = VALID_SCOPES.iter().map(|s| (*s).to_string()).collect();
                } else {
                    auth.workspace_permission = WorkspacePermission::Read;
                    auth.scopes = vec![
                        "read:accounts".to_string(),
                        "read:transactions".to_string(),
                        "read:budget".to_string(),
                    ];
                }
                if parts.method == axum::http::Method::GET
                    && parts.uri.path() != "/api/v1/audit-logs"
                {
                    let perm = if share.permission == "write" {
                        "write"
                    } else {
                        "read"
                    };
                    crate::routes::audit_logs::spawn_throttled_workspace_view_log(
                        state.db.clone(),
                        owner_id,
                        auth.actor_user_id,
                        perm,
                        parts.uri.path().to_string(),
                    );
                }
            }
            return Ok(auth);
        }

        Err(AppError::Unauthorized)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_shared_auth(permission: WorkspacePermission) -> (AuthContext, Uuid, Uuid) {
        let owner_id = Uuid::new_v4();
        let actor_id = Uuid::new_v4();
        let scopes = match permission {
            WorkspacePermission::Owner | WorkspacePermission::Write => {
                VALID_SCOPES.iter().map(|s| (*s).to_string()).collect()
            }
            WorkspacePermission::Read => vec![
                "read:accounts".to_string(),
                "read:transactions".to_string(),
                "read:budget".to_string(),
            ],
        };
        let auth = AuthContext {
            user_id: owner_id,
            actor_user_id: actor_id,
            email: "guest@openflow.local".to_string(),
            display_name: "Guest".to_string(),
            base_currency: "EUR".to_string(),
            actor_base_currency: "NOK".to_string(),
            actor_type: ActorType::User,
            workspace_permission: permission,
            session_id: Some(Uuid::new_v4()),
            token_id: None,
            totp_enabled: false,
            email_verified: true,
            is_admin: false,
            avatar_url: None,
            scopes,
        };
        (auth, owner_id, actor_id)
    }

    #[test]
    fn shared_read_blocks_writes_and_owner_actions() {
        let (auth, _owner_id, actor_id) = sample_shared_auth(WorkspacePermission::Read);
        assert!(auth.require_scope("read:transactions").is_ok());
        assert!(matches!(
            auth.require_scope("write:transactions"),
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            auth.require_scope("sync:trigger"),
            Err(AppError::Forbidden(_))
        ));
        assert!(matches!(
            auth.require_owner_session(),
            Err(AppError::Forbidden(_))
        ));
        assert_eq!(auth.audit_actor(), ("user", actor_id));
    }

    #[test]
    fn shared_write_allows_finance_writes_and_sync_but_blocks_owner_actions() {
        let (auth, _owner_id, actor_id) = sample_shared_auth(WorkspacePermission::Write);
        assert!(auth.require_scope("write:transactions").is_ok());
        assert!(auth.require_scope("write:budget").is_ok());
        assert!(auth.require_scope("sync:trigger").is_ok());
        assert!(matches!(
            auth.require_owner_session(),
            Err(AppError::Forbidden(_))
        ));
        assert_eq!(auth.audit_actor(), ("user", actor_id));
    }
}
