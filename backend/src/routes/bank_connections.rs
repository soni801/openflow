use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::Redirect,
};
use axum_extra::extract::cookie::CookieJar;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use url::Url;
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::{
    auth::{ActorType, AppState, AuthContext, SESSION_COOKIE_NAME, authenticate_session_cookie},
    crypto::generate_random_token,
    enable_banking::{AspspInfo, AuthAccess, AuthAspsp, AuthRequest, BankProvider, PsuHeaders},
    error::AppError,
    security::ClientIp,
    services::{
        enable_banking_app::{find_app, find_client, require_client},
        sync::{StoredBankSession, SyncRunSummary, close_bank_sessions, complete_bank_session, compute_connection_status, sync_connection},
    },
};

#[derive(Debug, Serialize, ToSchema)]
pub struct BankIntegrationStatusResponse {
    /// The user has added their own Enable Banking application.
    pub configured: bool,
    pub sandbox: bool,
    /// The user's Enable Banking application ID (only shown to the workspace owner).
    pub enable_banking_app_id: Option<String>,
    pub callback_url: String,
    pub sync_interval_hours: u64,
    pub consent_valid_days: i64,
    /// SimpleFIN (US/Canada) needs no server configuration and is always available.
    pub simplefin_available: bool,
    /// Teller (US) is configured on this server.
    pub teller_configured: bool,
    /// Public Teller application id for Teller Connect (None when not configured).
    pub teller_application_id: Option<String>,
    /// Teller environment: sandbox, development or production.
    pub teller_environment: String,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct AspspsQuery {
    pub country: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct BankConnectionResponse {
    pub id: Uuid,
    pub provider: String,
    /// Provider reference, e.g. the Teller enrollment id (used for reconnecting).
    pub provider_ref: Option<String>,
    pub aspsp_name: String,
    pub aspsp_country: String,
    pub status: String,
    pub consent_valid_until: Option<DateTime<Utc>>,
    pub days_until_expiry: Option<i64>,
    pub last_synced_at: Option<DateTime<Utc>>,
    pub last_error_code: Option<String>,
    pub last_error_message: Option<String>,
    pub accounts_count: i64,
    pub created_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct BankConnectionRow {
    id: Uuid,
    provider: String,
    provider_ref: Option<String>,
    aspsp_name: String,
    aspsp_country: String,
    status: String,
    consent_valid_until: Option<DateTime<Utc>>,
    last_synced_at: Option<DateTime<Utc>>,
    last_error_code: Option<String>,
    last_error_message: Option<String>,
    accounts_count: i64,
    created_at: DateTime<Utc>,
}

impl From<BankConnectionRow> for BankConnectionResponse {
    fn from(row: BankConnectionRow) -> Self {
        let now = Utc::now();
        let effective_status =
            compute_connection_status(&row.status, row.consent_valid_until, now).to_string();
        let days_until_expiry = row
            .consent_valid_until
            .map(|until| (until - now).num_days());

        Self {
            id: row.id,
            provider: row.provider,
            provider_ref: row.provider_ref,
            aspsp_name: row.aspsp_name,
            aspsp_country: row.aspsp_country,
            status: effective_status,
            consent_valid_until: row.consent_valid_until,
            days_until_expiry,
            last_synced_at: row.last_synced_at,
            last_error_code: row.last_error_code,
            last_error_message: row.last_error_message,
            accounts_count: row.accounts_count,
            created_at: row.created_at,
        }
    }
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct AuthorizeBankRequest {
    pub aspsp_name: String,
    #[serde(default = "default_country")]
    pub aspsp_country: String,
    pub reconnect_connection_id: Option<Uuid>,
}

fn default_country() -> String {
    "NO".to_string()
}

#[derive(Debug, Serialize, ToSchema)]
pub struct AuthorizeBankResponse {
    pub redirect_url: String,
    pub state: String,
    pub expires_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CallbackQuery {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct CompleteBankRequest {
    pub callback_url_or_code: String,
    pub state: Option<String>,
}

#[derive(sqlx::FromRow)]
struct AuthStateRow {
    state: String,
    user_id: Uuid,
    aspsp_name: String,
    aspsp_country: String,
    reconnect_connection_id: Option<Uuid>,
    consent_valid_until: DateTime<Utc>,
}

fn extract_psu_headers(headers: &HeaderMap, client_ip: &ClientIp) -> PsuHeaders {
    let ip_address = client_ip
        .0
        .parse::<std::net::IpAddr>()
        .ok()
        .map(|ip| ip.to_string());

    let user_agent = headers
        .get("user-agent")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string());

    PsuHeaders {
        ip_address,
        user_agent,
    }
}

async fn fetch_connection_response(
    state: &AppState,
    user_id: Uuid,
    connection_id: Uuid,
) -> Result<BankConnectionResponse, AppError> {
    let row = sqlx::query_as::<_, BankConnectionRow>(
        r#"
        SELECT
            c.id, c.provider, c.provider_ref, c.aspsp_name, TRIM(c.aspsp_country) AS aspsp_country,
            c.status, c.consent_valid_until, c.last_synced_at,
            c.last_error_code, c.last_error_message, c.created_at,
            (SELECT COUNT(*) FROM accounts a WHERE a.connection_id = c.id AND a.is_archived = false) AS accounts_count
        FROM bank_connections c
        WHERE c.id = $1 AND c.user_id = $2
        "#,
    )
    .bind(connection_id)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("Bank connection not found.".to_string()))?;

    Ok(row.into())
}

#[utoipa::path(
    get,
    path = "/api/v1/bank-connections/status",
    tag = "Banking",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    responses(
        (status = 200, description = "Enable Banking configuration status", body = BankIntegrationStatusResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails)
    )
)]
pub async fn get_status(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<BankIntegrationStatusResponse>, AppError> {
    auth.require_scope("read:accounts")?;

    let app = find_app(&state, auth.user_id).await?;
    Ok(Json(BankIntegrationStatusResponse {
        configured: app.is_some(),
        sandbox: app.as_ref().is_some_and(|a| a.is_sandbox),
        enable_banking_app_id: app
            .filter(|_| auth.require_owner_session().is_ok())
            .map(|a| a.app_id),
        callback_url: state.config.enable_banking_callback_url(),
        sync_interval_hours: state.config.sync_interval_hours,
        consent_valid_days: state.config.consent_valid_days,
        simplefin_available: true,
        teller_configured: state.teller.is_some(),
        teller_application_id: state.teller.as_ref().map(|t| t.application_id.clone()),
        teller_environment: state.config.teller_environment.clone(),
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/bank-connections/aspsps",
    tag = "Banking",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(AspspsQuery),
    responses(
        (status = 200, description = "List supported banks (ASPSPs)", body = Vec<AspspInfo>),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 409, description = "No Enable Banking application added", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_aspsps(
    State(state): State<AppState>,
    auth: AuthContext,
    Query(query): Query<AspspsQuery>,
) -> Result<Json<Vec<AspspInfo>>, AppError> {
    auth.require_scope("read:accounts")?;

    let client = require_client(&state, auth.user_id).await?;

    let country = query.country.as_deref().unwrap_or("NO");
    let aspsps = client.list_aspsps(Some(country), Some("personal")).await?;
    Ok(Json(aspsps))
}

#[utoipa::path(
    get,
    path = "/api/v1/bank-connections",
    tag = "Banking",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    responses(
        (status = 200, description = "List connected banks", body = Vec<BankConnectionResponse>),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_connections(
    State(state): State<AppState>,
    auth: AuthContext,
) -> Result<Json<Vec<BankConnectionResponse>>, AppError> {
    auth.require_scope("read:accounts")?;

    let rows = sqlx::query_as::<_, BankConnectionRow>(
        r#"
        SELECT
            c.id, c.provider, c.provider_ref, c.aspsp_name, TRIM(c.aspsp_country) AS aspsp_country,
            c.status, c.consent_valid_until, c.last_synced_at,
            c.last_error_code, c.last_error_message, c.created_at,
            (SELECT COUNT(*) FROM accounts a WHERE a.connection_id = c.id AND a.is_archived = false) AS accounts_count
        FROM bank_connections c
        WHERE c.user_id = $1
        ORDER BY c.created_at DESC
        "#,
    )
    .bind(auth.user_id)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(rows.into_iter().map(Into::into).collect()))
}

#[utoipa::path(
    post,
    path = "/api/v1/bank-connections/authorize",
    tag = "Banking",
    security(("cookie_auth" = [])),
    request_body = AuthorizeBankRequest,
    responses(
        (status = 200, description = "Bank authorization redirect URL", body = AuthorizeBankResponse),
        (status = 400, description = "Invalid request", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 409, description = "No Enable Banking application added", body = crate::error::ProblemDetails)
    )
)]
pub async fn start_authorize(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<AuthorizeBankRequest>,
) -> Result<Json<AuthorizeBankResponse>, AppError> {
    auth.require_owner_session()?;

    let client = require_client(&state, auth.user_id).await?;

    let aspsp_name = req.aspsp_name.trim().to_string();
    if aspsp_name.is_empty() {
        return Err(AppError::BadRequest("aspsp_name is required.".to_string()));
    }
    let aspsp_country = req.aspsp_country.trim().to_ascii_uppercase();
    if aspsp_country.len() != 2 {
        return Err(AppError::BadRequest(
            "aspsp_country must be a 2-letter ISO country code (e.g. NO).".to_string(),
        ));
    }

    if let Some(reconnect_id) = req.reconnect_connection_id {
        let exists: Option<(Uuid,)> = sqlx::query_as(
            "SELECT id FROM bank_connections WHERE id = $1 AND user_id = $2",
        )
        .bind(reconnect_id)
        .bind(auth.user_id)
        .fetch_optional(&state.db)
        .await?;
        if exists.is_none() {
            return Err(AppError::NotFound(
                "Bank connection to reconnect was not found.".to_string(),
            ));
        }
    }

    let now = Utc::now();
    let consent_valid_until = now + Duration::days(state.config.consent_valid_days);
    let expires_at = now + Duration::minutes(30);
    let (auth_state, _, _) = generate_random_token("of_eb_");

    sqlx::query(
        r#"
        INSERT INTO bank_auth_states (
            state, user_id, aspsp_name, aspsp_country,
            reconnect_connection_id, consent_valid_until, expires_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        "#,
    )
    .bind(&auth_state)
    .bind(auth.user_id)
    .bind(&aspsp_name)
    .bind(&aspsp_country)
    .bind(req.reconnect_connection_id)
    .bind(consent_valid_until)
    .bind(expires_at)
    .execute(&state.db)
    .await?;

    let eb_req = AuthRequest {
        access: AuthAccess {
            balances: true,
            transactions: true,
            valid_until: consent_valid_until.to_rfc3339(),
        },
        aspsp: AuthAspsp {
            name: aspsp_name.clone(),
            country: aspsp_country.clone(),
        },
        state: auth_state.clone(),
        redirect_url: state.config.enable_banking_callback_url(),
        psu_type: "personal".to_string(),
    };

    let eb_resp = client.start_authorization(&eb_req).await?;

    let _ = sqlx::query(
        r#"
        INSERT INTO consent_logs (
            user_id, bank_connection_id, auth_state, consent_type,
            legal_basis, policy_version, aspsp_name, aspsp_country, metadata
        )
        VALUES ($1, $2, $3, 'bank_art9_explicit_consent', 'GDPR Art. 9(2)(a)', $4, $5, $6, $7)
        "#,
    )
    .bind(auth.user_id)
    .bind(req.reconnect_connection_id)
    .bind(&auth_state)
    .bind(&state.config.privacy_policy_version)
    .bind(&aspsp_name)
    .bind(&aspsp_country)
    .bind(serde_json::json!({
        "reconnect": req.reconnect_connection_id.is_some(),
    }))
    .execute(&state.db)
    .await;

    let _ = sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, diff)
        VALUES ($1, 'user', $1, 'bank_connection.art9_consent_recorded', 'bank_connection', $2)
        "#,
    )
    .bind(auth.user_id)
    .bind(serde_json::json!({
        "aspsp_name": aspsp_name,
        "aspsp_country": aspsp_country,
        "legal_basis": "GDPR Art. 9(2)(a)",
        "policy_version": state.config.privacy_policy_version,
    }))
    .execute(&state.db)
    .await;

    Ok(Json(AuthorizeBankResponse {
        redirect_url: eb_resp.url,
        state: auth_state,
        expires_at,
    }))
}

/// Redirects back to the banking tab with a fixed error code that the UI maps to a message.
fn redirect_with_error(code: &str) -> Redirect {
    let mut url = Url::parse("http://localhost/").expect("valid base");
    url.query_pairs_mut()
        .append_pair("tab", "banking")
        .append_pair("bank_error", code);
    let target = format!("/?{}", url.query().unwrap_or("tab=banking"));
    Redirect::to(&target)
}

#[utoipa::path(
    get,
    path = "/api/v1/bank-connections/callback",
    tag = "Banking",
    responses(
        (status = 302, description = "Redirects back to OpenFlow Banking tab")
    )
)]
pub async fn oauth_callback(
    State(state): State<AppState>,
    jar: CookieJar,
    headers: HeaderMap,
    client_ip: ClientIp,
    Query(query): Query<CallbackQuery>,
) -> Redirect {
    let Some(session_cookie) = jar.get(SESSION_COOKIE_NAME) else {
        tracing::warn!("OAuth callback attempted without a session cookie");
        return redirect_with_error("signin_required");
    };

    let session_auth = match authenticate_session_cookie(&state.db, session_cookie.value()).await {
        Ok(Some(auth)) => auth,
        Ok(None) => {
            tracing::warn!("OAuth callback attempted with an invalid or expired session cookie");
            return redirect_with_error("signin_required");
        }
        Err(err) => {
            tracing::error!(error = %err, "Failed to verify session during OAuth callback");
            return redirect_with_error("failed");
        }
    };

    if let Some(err) = query.error {
        // Provider text is never reflected into the UI: a crafted link could otherwise make
        // OpenFlow display arbitrary (phishing) text.
        tracing::warn!(error = %err, description = ?query.error_description, "Bank authorization rejected by provider");
        return redirect_with_error("provider_rejected");
    }

    let (Some(code), Some(state_param)) = (
        query.code.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        query.state.as_deref().map(str::trim).filter(|s| !s.is_empty()),
    ) else {
        return redirect_with_error("missing_params");
    };

    let auth_state = match sqlx::query_as::<_, AuthStateRow>(
        // Consume the state atomically so concurrent callbacks cannot both use it.
        r#"
        DELETE FROM bank_auth_states
        WHERE state = $1 AND expires_at > now()
        RETURNING state, user_id, aspsp_name, TRIM(aspsp_country) AS aspsp_country,
                  reconnect_connection_id, consent_valid_until
        "#,
    )
    .bind(state_param)
    .fetch_optional(&state.db)
    .await
    {
        Ok(Some(row)) => row,
        Ok(None) => return redirect_with_error("state_expired"),
        Err(err) => {
            tracing::error!(error = %err, "Failed to load bank authorization state");
            return redirect_with_error("failed");
        }
    };

    if session_auth.user_id != auth_state.user_id {
        tracing::warn!(
            session_user_id = %session_auth.user_id,
            state_user_id = %auth_state.user_id,
            "OAuth callback user mismatch"
        );
        return redirect_with_error("state_mismatch");
    }

    let connection_id = match complete_bank_session(
        &state,
        auth_state.user_id,
        code,
        &auth_state.aspsp_name,
        &auth_state.aspsp_country,
        auth_state.reconnect_connection_id,
        auth_state.consent_valid_until,
        Some(&auth_state.state),
    )
    .await
    {
        Ok(id) => id,
        Err(err) => {
            tracing::error!(error = %err, "Failed to complete bank session");
            return redirect_with_error("failed");
        }
    };

    // Best-effort initial sync right after connection
    let psu = extract_psu_headers(&headers, &client_ip);
    if let Err(err) =
        sync_connection(&state, auth_state.user_id, connection_id, "manual", Some(psu)).await
    {
        tracing::warn!(%connection_id, error = %err, "Initial sync after bank connection failed");
    }

    let target = format!("/?tab=banking&bank_connected={connection_id}");
    Redirect::to(&target)
}

#[utoipa::path(
    post,
    path = "/api/v1/bank-connections/complete",
    tag = "Banking",
    security(("cookie_auth" = [])),
    request_body = CompleteBankRequest,
    responses(
        (status = 200, description = "Bank connection completed", body = BankConnectionResponse),
        (status = 400, description = "Invalid callback URL or code", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails)
    )
)]
pub async fn complete_manual(
    State(state): State<AppState>,
    auth: AuthContext,
    headers: HeaderMap,
    client_ip: ClientIp,
    Json(req): Json<CompleteBankRequest>,
) -> Result<Json<BankConnectionResponse>, AppError> {
    auth.require_owner_session()?;

    let input = req.callback_url_or_code.trim();
    if input.is_empty() {
        return Err(AppError::BadRequest(
            "callback_url_or_code is required.".to_string(),
        ));
    }

    let (code, parsed_state) = if input.starts_with("http://") || input.starts_with("https://") {
        let parsed = Url::parse(input)
            .map_err(|e| AppError::BadRequest(format!("Invalid callback URL: {e}")))?;
        let mut code_val = None;
        let mut state_val = None;
        for (k, v) in parsed.query_pairs() {
            if k == "code" {
                code_val = Some(v.into_owned());
            } else if k == "state" {
                state_val = Some(v.into_owned());
            }
        }
        let code = code_val
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| AppError::BadRequest("Callback URL does not contain 'code'.".to_string()))?;
        (code, state_val.or(req.state))
    } else {
        (input.to_string(), req.state)
    };

    let auth_state = if let Some(ref st) = parsed_state {
        sqlx::query_as::<_, AuthStateRow>(
            r#"
            SELECT state, user_id, aspsp_name, TRIM(aspsp_country) AS aspsp_country,
                   reconnect_connection_id, consent_valid_until
            FROM bank_auth_states
            WHERE state = $1 AND user_id = $2 AND expires_at > now()
            "#,
        )
        .bind(st)
        .bind(auth.user_id)
        .fetch_optional(&state.db)
        .await?
    } else {
        sqlx::query_as::<_, AuthStateRow>(
            r#"
            SELECT state, user_id, aspsp_name, TRIM(aspsp_country) AS aspsp_country,
                   reconnect_connection_id, consent_valid_until
            FROM bank_auth_states
            WHERE user_id = $1 AND expires_at > now()
            ORDER BY created_at DESC
            LIMIT 1
            "#,
        )
        .bind(auth.user_id)
        .fetch_optional(&state.db)
        .await?
    }
    .ok_or_else(|| {
        AppError::BadRequest(
            "No matching active authorization attempt found. Please start bank authorization again."
                .to_string(),
        )
    })?;

    let connection_id = complete_bank_session(
        &state,
        auth.user_id,
        &code,
        &auth_state.aspsp_name,
        &auth_state.aspsp_country,
        auth_state.reconnect_connection_id,
        auth_state.consent_valid_until,
        Some(&auth_state.state),
    )
    .await?;

    let psu = extract_psu_headers(&headers, &client_ip);
    if let Err(err) = sync_connection(&state, auth.user_id, connection_id, "manual", Some(psu)).await
    {
        tracing::warn!(%connection_id, error = %err, "Initial sync after manual completion failed");
    }

    let conn = fetch_connection_response(&state, auth.user_id, connection_id).await?;
    Ok(Json(conn))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ConnectSimplefinRequest {
    /// One-time setup token from SimpleFIN Bridge (base64).
    pub setup_token: String,
    /// Replace the access token of an existing SimpleFIN connection instead of creating one.
    pub reconnect_connection_id: Option<Uuid>,
}

#[utoipa::path(
    post,
    path = "/api/v1/bank-connections/simplefin",
    tag = "Banking",
    security(("cookie_auth" = [])),
    request_body = ConnectSimplefinRequest,
    responses(
        (status = 200, description = "SimpleFIN connection created and synced", body = BankConnectionResponse),
        (status = 400, description = "Invalid or already-used setup token", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 502, description = "SimpleFIN unreachable", body = crate::error::ProblemDetails)
    )
)]
pub async fn connect_simplefin(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<ConnectSimplefinRequest>,
) -> Result<Json<BankConnectionResponse>, AppError> {
    auth.require_owner_session()?;

    if let Some(reconnect_id) = req.reconnect_connection_id {
        let provider: Option<String> = sqlx::query_scalar(
            "SELECT provider FROM bank_connections WHERE id = $1 AND user_id = $2",
        )
        .bind(reconnect_id)
        .bind(auth.user_id)
        .fetch_optional(&state.db)
        .await?;
        match provider.as_deref() {
            None => {
                return Err(AppError::NotFound("Bank connection to reconnect was not found.".to_string()));
            }
            Some(p) if p != crate::simplefin::PROVIDER => {
                return Err(AppError::BadRequest("That connection is not a SimpleFIN connection.".to_string()));
            }
            _ => {}
        }
    }

    // Claim first: a setup token is single-use, so nothing is written unless this succeeds.
    let access_url = crate::simplefin::claim_setup_token(&req.setup_token).await?;
    let encrypted = crate::crypto::encrypt_secret(
        &state.config.encryption_key,
        crate::crypto::SecretPurpose::BankSession,
        auth.user_id,
        &access_url,
    )?;

    let mut tx = state.db.begin().await?;
    let connection_id: Uuid = if let Some(existing) = req.reconnect_connection_id {
        sqlx::query_scalar(
            r#"
            UPDATE bank_connections
            SET session_id_encrypted = $1, status = 'active', consent_valid_until = NULL,
                last_error_code = NULL, last_error_message = NULL, updated_at = now()
            WHERE id = $2 AND user_id = $3
            RETURNING id
            "#,
        )
        .bind(&encrypted)
        .bind(existing)
        .bind(auth.user_id)
        .fetch_one(&mut *tx)
        .await?
    } else {
        sqlx::query_scalar(
            r#"
            INSERT INTO bank_connections (
                user_id, provider, aspsp_name, aspsp_country,
                session_id_encrypted, status, consent_valid_until, updated_at
            )
            VALUES ($1, $2, 'SimpleFIN', 'US', $3, 'active', NULL, now())
            RETURNING id
            "#,
        )
        .bind(auth.user_id)
        .bind(crate::simplefin::PROVIDER)
        .bind(&encrypted)
        .fetch_one(&mut *tx)
        .await?
    };

    sqlx::query(
        r#"
        INSERT INTO consent_logs (
            user_id, bank_connection_id, consent_type, legal_basis,
            policy_version, aspsp_name, aspsp_country, metadata
        )
        VALUES ($1, $2, 'bank_art9_explicit_consent', 'GDPR Art. 9(2)(a)', $3, 'SimpleFIN', 'US', $4)
        "#,
    )
    .bind(auth.user_id)
    .bind(connection_id)
    .bind(&state.config.privacy_policy_version)
    .bind(serde_json::json!({
        "provider": crate::simplefin::PROVIDER,
        "reconnect": req.reconnect_connection_id.is_some(),
    }))
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'bank_connection.connected', 'bank_connection', $2, $3)
        "#,
    )
    .bind(auth.user_id)
    .bind(connection_id)
    .bind(serde_json::json!({
        "provider": crate::simplefin::PROVIDER,
        "reconnect": req.reconnect_connection_id.is_some(),
    }))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    if let Err(err) = sync_connection(&state, auth.user_id, connection_id, "manual", None).await {
        tracing::warn!(%connection_id, error = %err, "Initial SimpleFIN sync failed");
    }

    let conn = fetch_connection_response(&state, auth.user_id, connection_id).await?;
    Ok(Json(conn))
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct ConnectTellerRequest {
    /// Access token from Teller Connect's onSuccess enrollment object.
    pub access_token: String,
    /// Enrollment id from Teller Connect (enrollment.enrollment.id).
    pub enrollment_id: Option<String>,
    /// Update an existing Teller connection (after reconnecting in Teller Connect).
    pub reconnect_connection_id: Option<Uuid>,
}

#[utoipa::path(
    post,
    path = "/api/v1/bank-connections/teller",
    tag = "Banking",
    security(("cookie_auth" = [])),
    request_body = ConnectTellerRequest,
    responses(
        (status = 200, description = "Teller connection created and synced", body = BankConnectionResponse),
        (status = 400, description = "Invalid access token", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 503, description = "Teller not configured", body = crate::error::ProblemDetails)
    )
)]
pub async fn connect_teller(
    State(state): State<AppState>,
    auth: AuthContext,
    Json(req): Json<ConnectTellerRequest>,
) -> Result<Json<BankConnectionResponse>, AppError> {
    auth.require_owner_session()?;

    let client = state.teller.as_ref().ok_or_else(|| {
        AppError::ServiceUnavailable("Teller is not configured on this server.".to_string())
    })?;

    let token = req.access_token.trim();
    if token.is_empty() || token.len() > 512 || token.chars().any(char::is_whitespace) {
        return Err(AppError::BadRequest("A valid Teller access token is required.".to_string()));
    }
    let enrollment_id = req
        .enrollment_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .map(ToString::to_string);

    if let Some(reconnect_id) = req.reconnect_connection_id {
        let provider: Option<String> = sqlx::query_scalar(
            "SELECT provider FROM bank_connections WHERE id = $1 AND user_id = $2",
        )
        .bind(reconnect_id)
        .bind(auth.user_id)
        .fetch_optional(&state.db)
        .await?;
        match provider.as_deref() {
            None => return Err(AppError::NotFound("Bank connection to reconnect was not found.".to_string())),
            Some(p) if p != crate::teller::PROVIDER => {
                return Err(AppError::BadRequest("That connection is not a Teller connection.".to_string()));
            }
            _ => {}
        }
    }

    // Proves the token is live and belongs to this application (it only works with our cert).
    let accounts = client.list_accounts(token).await.map_err(|e| match e {
        crate::teller::TellerError::Disconnected(_) => {
            AppError::BadRequest("Teller did not accept that access token.".to_string())
        }
        other => AppError::from(other),
    })?;
    let institution = accounts
        .iter()
        .find_map(|a| a.institution.as_ref().and_then(|i| i.name.clone()))
        .unwrap_or_else(|| "Teller".to_string());
    let enrollment_id = enrollment_id.or_else(|| accounts.iter().find_map(|a| a.enrollment_id.clone()));

    let encrypted = crate::crypto::encrypt_secret(
        &state.config.encryption_key,
        crate::crypto::SecretPurpose::BankSession,
        auth.user_id,
        token,
    )?;

    let mut tx = state.db.begin().await?;
    let connection_id: Uuid = if let Some(existing) = req.reconnect_connection_id {
        sqlx::query_scalar(
            r#"
            UPDATE bank_connections
            SET session_id_encrypted = $1, provider_ref = COALESCE($2, provider_ref),
                status = 'active', consent_valid_until = NULL,
                last_error_code = NULL, last_error_message = NULL, updated_at = now()
            WHERE id = $3 AND user_id = $4
            RETURNING id
            "#,
        )
        .bind(&encrypted)
        .bind(&enrollment_id)
        .bind(existing)
        .bind(auth.user_id)
        .fetch_one(&mut *tx)
        .await?
    } else {
        sqlx::query_scalar(
            r#"
            INSERT INTO bank_connections (
                user_id, provider, provider_ref, aspsp_name, aspsp_country,
                session_id_encrypted, status, consent_valid_until, updated_at
            )
            VALUES ($1, $2, $3, $4, 'US', $5, 'active', NULL, now())
            RETURNING id
            "#,
        )
        .bind(auth.user_id)
        .bind(crate::teller::PROVIDER)
        .bind(&enrollment_id)
        .bind(institution.chars().take(200).collect::<String>())
        .bind(&encrypted)
        .fetch_one(&mut *tx)
        .await?
    };

    sqlx::query(
        r#"
        INSERT INTO consent_logs (
            user_id, bank_connection_id, consent_type, legal_basis,
            policy_version, aspsp_name, aspsp_country, metadata
        )
        VALUES ($1, $2, 'bank_art9_explicit_consent', 'GDPR Art. 9(2)(a)', $3, $4, 'US', $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(connection_id)
    .bind(&state.config.privacy_policy_version)
    .bind(&institution)
    .bind(serde_json::json!({
        "provider": crate::teller::PROVIDER,
        "reconnect": req.reconnect_connection_id.is_some(),
    }))
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'bank_connection.connected', 'bank_connection', $2, $3)
        "#,
    )
    .bind(auth.user_id)
    .bind(connection_id)
    .bind(serde_json::json!({
        "provider": crate::teller::PROVIDER,
        "institution": institution,
        "accounts_count": accounts.len(),
        "reconnect": req.reconnect_connection_id.is_some(),
    }))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    if let Err(err) = sync_connection(&state, auth.user_id, connection_id, "manual", None).await {
        tracing::warn!(%connection_id, error = %err, "Initial Teller sync failed");
    }

    let conn = fetch_connection_response(&state, auth.user_id, connection_id).await?;
    Ok(Json(conn))
}

pub async fn trigger_sync_for_user(
    state: &AppState,
    auth: &AuthContext,
    connection_id: Uuid,
    psu: Option<PsuHeaders>,
) -> Result<SyncRunSummary, AppError> {
    let trigger = match auth.actor_type {
        ActorType::User => "manual",
        ActorType::ApiToken | ActorType::Mcp => "api",
    };

    let summary = sync_connection(state, auth.user_id, connection_id, trigger, psu).await?;

    let (actor_type_str, actor_id) = auth.audit_actor();
    let _ = sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'bank_connection.synced', 'bank_connection', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type_str)
    .bind(actor_id)
    .bind(connection_id)
    .bind(serde_json::json!({
        "trigger": trigger,
        "fetched_count": summary.fetched_count,
        "inserted_count": summary.inserted_count,
        "updated_count": summary.updated_count
    }))
    .execute(&state.db)
    .await;

    Ok(summary)
}

#[utoipa::path(
    post,
    path = "/api/v1/bank-connections/{id}/sync",
    tag = "Banking",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Bank connection ID")),
    responses(
        (status = 200, description = "Sync completed", body = SyncRunSummary),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Connection not found", body = crate::error::ProblemDetails),
        (status = 409, description = "Sync already in progress", body = crate::error::ProblemDetails)
    )
)]
pub async fn trigger_sync(
    State(state): State<AppState>,
    auth: AuthContext,
    headers: HeaderMap,
    client_ip: ClientIp,
    Path(id): Path<Uuid>,
) -> Result<Json<SyncRunSummary>, AppError> {
    auth.require_scope("sync:trigger")?;

    let psu = if auth.actor_type == ActorType::User {
        Some(extract_psu_headers(&headers, &client_ip))
    } else {
        None
    };

    let summary = trigger_sync_for_user(&state, &auth, id, psu).await?;
    Ok(Json(summary))
}

#[utoipa::path(
    get,
    path = "/api/v1/bank-connections/{id}/sync-runs",
    tag = "Banking",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Bank connection ID")),
    responses(
        (status = 200, description = "Recent sync runs", body = Vec<SyncRunSummary>),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Connection not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_sync_runs(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> Result<Json<Vec<SyncRunSummary>>, AppError> {
    auth.require_scope("read:accounts")?;

    let exists: Option<(Uuid,)> =
        sqlx::query_as("SELECT id FROM bank_connections WHERE id = $1 AND user_id = $2")
            .bind(id)
            .bind(auth.user_id)
            .fetch_optional(&state.db)
            .await?;
    if exists.is_none() {
        return Err(AppError::NotFound("Bank connection not found.".to_string()));
    }

    let runs = sqlx::query_as::<_, SyncRunSummary>(
        r#"
        SELECT id, connection_id, trigger, started_at, finished_at, status,
               fetched_count, inserted_count, updated_count, error_code, error_message
        FROM sync_runs
        WHERE connection_id = $1 AND user_id = $2
        ORDER BY started_at DESC
        LIMIT 20
        "#,
    )
    .bind(id)
    .bind(auth.user_id)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(runs))
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct DeleteBankConnectionQuery {
    pub delete_transactions: Option<bool>,
}

#[utoipa::path(
    delete,
    path = "/api/v1/bank-connections/{id}",
    tag = "Banking",
    security(("cookie_auth" = [])),
    params(
        ("id" = Uuid, Path, description = "Bank connection ID"),
        DeleteBankConnectionQuery
    ),
    responses(
        (status = 204, description = "Bank connection deleted"),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Connection not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn delete_connection(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Query(query): Query<DeleteBankConnectionQuery>,
) -> Result<StatusCode, AppError> {
    auth.require_owner_session()?;

    let delete_transactions = query.delete_transactions.unwrap_or(false);
    let mut tx = state.db.begin().await?;

    let conn_info: Option<(String, String, String, Option<String>)> = sqlx::query_as(
        "SELECT provider, aspsp_name, TRIM(aspsp_country), session_id_encrypted FROM bank_connections WHERE id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(auth.user_id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((provider, aspsp_name, aspsp_country, encrypted_session)) = conn_info else {
        return Err(AppError::NotFound("Bank connection not found.".to_string()));
    };

    let withdrawal_outcome = if delete_transactions {
        "deleted_transactions"
    } else {
        "kept_as_manual"
    };

    sqlx::query(
        r#"
        UPDATE consent_logs
        SET withdrawn_at = now(), withdrawal_outcome = $3
        WHERE user_id = $1 AND bank_connection_id = $2 AND withdrawn_at IS NULL
        "#,
    )
    .bind(auth.user_id)
    .bind(id)
    .bind(withdrawal_outcome)
    .execute(&mut *tx)
    .await?;

    if !delete_transactions {
        sqlx::query(
            r#"
            INSERT INTO consent_logs (
                user_id, bank_connection_id, consent_type, legal_basis,
                policy_version, aspsp_name, aspsp_country, metadata
            )
            VALUES ($1, NULL, 'retained_transactions_art9_consent', 'GDPR Art. 9(2)(a)', $2, $3, $4, $5)
            "#,
        )
        .bind(auth.user_id)
        .bind(&state.config.privacy_policy_version)
        .bind(&aspsp_name)
        .bind(&aspsp_country)
        .bind(serde_json::json!({
            "source_bank_connection_id": id,
            "outcome": "kept_as_manual",
        }))
        .execute(&mut *tx)
        .await?;
    }

    let mut deleted_transactions_count: u64 = 0;
    let mut deleted_accounts_count: u64 = 0;
    if delete_transactions {
        let deleted_tx = sqlx::query(
            r#"
            DELETE FROM transactions
            WHERE user_id = $1
              AND account_id IN (
                  SELECT id FROM accounts WHERE connection_id = $2 AND user_id = $1
              )
            "#,
        )
        .bind(auth.user_id)
        .bind(id)
        .execute(&mut *tx)
        .await?;
        deleted_transactions_count = deleted_tx.rows_affected();

        let deleted_acc = sqlx::query(
            "DELETE FROM accounts WHERE connection_id = $1 AND user_id = $2",
        )
        .bind(id)
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;
        deleted_accounts_count = deleted_acc.rows_affected();
    }

    let res = sqlx::query("DELETE FROM bank_connections WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?;

    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("Bank connection not found.".to_string()));
    }

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'bank_connection.deleted', 'bank_connection', $2, $3)
        "#,
    )
    .bind(auth.user_id)
    .bind(id)
    .bind(serde_json::json!({
        "delete_transactions": delete_transactions,
        "deleted_transactions_count": deleted_transactions_count,
        "deleted_accounts_count": deleted_accounts_count,
        "continued_art9_consent_for_retained": !delete_transactions,
    }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    let session = encrypted_session.map(|session_id_encrypted| StoredBankSession {
        provider,
        session_id_encrypted,
    });
    let client = find_client(&state, auth.user_id).await.unwrap_or_else(|err| {
        tracing::warn!(user_id = %auth.user_id, error = %err, "Could not load Enable Banking application");
        None
    });
    close_bank_sessions(
        client,
        state.config.encryption_key,
        auth.user_id,
        session.into_iter().collect(),
    );
    Ok(StatusCode::NO_CONTENT)
}
