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
    pub syncing_connections: Arc<Mutex<HashSet<Uuid>>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ActorType {
    User,
    ApiToken,
}

#[derive(Clone, Debug)]
pub struct AuthContext {
    pub user_id: Uuid,
    pub email: String,
    pub display_name: String,
    pub base_currency: String,
    pub actor_type: ActorType,
    pub token_id: Option<Uuid>,
    pub scopes: Vec<String>,
}

impl AuthContext {
    pub fn require_scope(&self, scope: &str) -> Result<(), AppError> {
        if self.actor_type == ActorType::User || self.scopes.iter().any(|s| s == scope) {
            Ok(())
        } else {
            Err(AppError::Forbidden(format!(
                "Token is missing required scope '{scope}'."
            )))
        }
    }

    pub fn require_any_scope(&self, scopes: &[&str]) -> Result<(), AppError> {
        if self.actor_type == ActorType::User
            || scopes.iter().any(|req| self.scopes.iter().any(|s| s == req))
        {
            Ok(())
        } else {
            Err(AppError::Forbidden(format!(
                "Token requires one of scopes: {}.",
                scopes.join(", ")
            )))
        }
    }

    pub fn audit_actor(&self) -> (&'static str, Uuid) {
        match self.actor_type {
            ActorType::User => ("user", self.user_id),
            ActorType::ApiToken => ("api_token", self.token_id.unwrap_or(self.user_id)),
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
}

#[derive(sqlx::FromRow)]
struct SessionLookupRow {
    user_id: Uuid,
    email: String,
    display_name: String,
    base_currency: String,
}

#[derive(sqlx::FromRow)]
struct TokenLookupRow {
    token_id: Uuid,
    user_id: Uuid,
    email: String,
    display_name: String,
    base_currency: String,
    scopes: Vec<String>,
}

impl FromRequestParts<AppState> for AuthContext {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        // 1. Check Authorization: Bearer <token>
        if let Some(auth_header) = parts
            .headers
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            && let Some(token) = auth_header.strip_prefix("Bearer ")
        {
            let token_hash = sha256_hex(token.trim());
            let row = sqlx::query_as::<_, TokenLookupRow>(
                r#"
                SELECT
                    t.id AS token_id,
                    u.id AS user_id,
                    u.email,
                    u.display_name,
                    TRIM(u.base_currency) AS base_currency,
                    t.scopes
                FROM api_tokens t
                JOIN users u ON u.id = t.user_id
                WHERE t.token_hash = $1
                  AND t.revoked_at IS NULL
                  AND (t.expires_at IS NULL OR t.expires_at > now())
                "#,
            )
            .bind(&token_hash)
            .fetch_optional(&state.db)
            .await?;

            let row = row.ok_or(AppError::Unauthorized)?;

            // Update last_used_at without blocking the request
            let db = state.db.clone();
            let token_id = row.token_id;
            tokio::spawn(async move {
                let _ = sqlx::query("UPDATE api_tokens SET last_used_at = now() WHERE id = $1")
                    .bind(token_id)
                    .execute(&db)
                    .await;
            });

            return Ok(Self {
                user_id: row.user_id,
                email: row.email,
                display_name: row.display_name,
                base_currency: row.base_currency,
                actor_type: ActorType::ApiToken,
                token_id: Some(row.token_id),
                scopes: row.scopes,
            });
        }

        // 2. Fallback to HTTP-only session cookie
        let jar = CookieJar::from_headers(&parts.headers);
        if let Some(cookie) = jar.get(SESSION_COOKIE_NAME) {
            let token_hash = sha256_hex(cookie.value());
            let row = sqlx::query_as::<_, SessionLookupRow>(
                r#"
                SELECT
                    u.id AS user_id,
                    u.email,
                    u.display_name,
                    TRIM(u.base_currency) AS base_currency
                FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = $1
                  AND s.expires_at > now()
                "#,
            )
            .bind(&token_hash)
            .fetch_optional(&state.db)
            .await?;

            if let Some(row) = row {
                return Ok(Self {
                    user_id: row.user_id,
                    email: row.email,
                    display_name: row.display_name,
                    base_currency: row.base_currency,
                    actor_type: ActorType::User,
                    token_id: None,
                    scopes: VALID_SCOPES.iter().map(|s| (*s).to_string()).collect(),
                });
            }
        }

        Err(AppError::Unauthorized)
    }
}
