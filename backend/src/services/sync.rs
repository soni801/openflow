use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
};

use chrono::{DateTime, Duration, NaiveDate, NaiveTime, Utc};
use serde::Serialize;
use sqlx::PgPool;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    auth::AppState,
    crypto::{SecretPurpose, decrypt_secret, encrypt_secret},
    enable_banking::{
        BankProvider, EbAccount, EnableBankingClient, EnableBankingError, NormalizedTransaction, PsuHeaders, extract_balances,
        fetch_all_transactions, normalize_account_type, normalize_transactions,
    },
    error::AppError,
    services::{
        categorization::release_transfer_partners,
        fx::{convert_minor_amount, get_fx_rate, refresh_fx_rates},
    },
    simplefin,
    teller::{self, TellerClient, TellerError},
};

#[derive(Debug, Clone, Serialize, ToSchema, sqlx::FromRow)]
pub struct SyncRunSummary {
    pub id: Uuid,
    pub connection_id: Uuid,
    pub trigger: String,
    pub started_at: DateTime<Utc>,
    pub finished_at: Option<DateTime<Utc>>,
    pub status: String,
    pub fetched_count: i32,
    pub inserted_count: i32,
    pub updated_count: i32,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PendingCandidate {
    pub id: Uuid,
    pub booking_date: NaiveDate,
    pub amount_minor: i64,
    pub currency: String,
    pub merchant_normalized: Option<String>,
    pub remittance_info: Option<String>,
}

#[derive(sqlx::FromRow)]
struct PendingCandidateRow {
    id: Uuid,
    booking_date: NaiveDate,
    amount_minor: i64,
    currency: String,
    merchant_normalized: Option<String>,
    remittance_info: Option<String>,
}

#[derive(sqlx::FromRow)]
struct ConnectionRow {
    id: Uuid,
    provider: String,
    session_id_encrypted: Option<String>,
    status: String,
    consent_valid_until: Option<DateTime<Utc>>,
}

#[derive(sqlx::FromRow)]
struct AccountSyncRow {
    id: Uuid,
    external_uid: Option<String>,
    currency: String,
    last_synced_at: Option<DateTime<Utc>>,
}

/// An optional error code for the sync run, and the error itself.
type SyncError = (Option<String>, AppError);

#[derive(Default)]
struct SyncTotals {
    fetched: i32,
    inserted: i32,
    updated: i32,
}

struct SyncGuard {
    set: Arc<Mutex<HashSet<Uuid>>>,
    connection_id: Uuid,
}

impl SyncGuard {
    fn acquire(set: Arc<Mutex<HashSet<Uuid>>>, connection_id: Uuid) -> Option<Self> {
        let mut guard = set.lock().ok()?;
        if !guard.insert(connection_id) {
            return None;
        }
        drop(guard);
        Some(Self { set, connection_id })
    }
}

impl Drop for SyncGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.set.lock() {
            guard.remove(&self.connection_id);
        }
    }
}

pub fn compute_connection_status(
    current_status: &str,
    consent_valid_until: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> &'static str {
    if current_status == "expired" {
        return "expired";
    }
    if let Some(valid_until) = consent_valid_until {
        if valid_until <= now {
            return "expired";
        }
        if valid_until <= now + Duration::days(14) {
            return "expiring_soon";
        }
    }
    "active"
}

fn significant_tokens(text: &str) -> HashSet<String> {
    text.to_ascii_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|tok| tok.len() >= 4)
        .map(ToString::to_string)
        .collect()
}

fn merchant_similarity_score(
    incoming: &NormalizedTransaction,
    candidate: &PendingCandidate,
) -> Option<u8> {
    match (
        incoming.merchant_normalized.as_deref(),
        candidate.merchant_normalized.as_deref(),
    ) {
        (Some(a), Some(b)) => {
            if a == b {
                return Some(3);
            }
            if a.contains(b) || b.contains(a) {
                return Some(2);
            }
            let tokens_a = significant_tokens(a);
            let tokens_b = significant_tokens(b);
            if tokens_a.intersection(&tokens_b).next().is_some() {
                return Some(1);
            }
            None
        }
        (None, None) => {
            if incoming.remittance_info == candidate.remittance_info {
                Some(1)
            } else {
                None
            }
        }
        _ => {
            // Check if one's merchant appears in the other's remittance_info
            let a_text = incoming
                .merchant_normalized
                .as_deref()
                .or(incoming.remittance_info.as_deref())
                .unwrap_or("");
            let b_text = candidate
                .merchant_normalized
                .as_deref()
                .or(candidate.remittance_info.as_deref())
                .unwrap_or("");
            let tokens_a = significant_tokens(a_text);
            let tokens_b = significant_tokens(b_text);
            if tokens_a.intersection(&tokens_b).next().is_some() {
                Some(1)
            } else {
                None
            }
        }
    }
}

/// Matches an incoming `booked` transaction against existing `pending` rows on the same account.
pub fn find_matching_pending_candidate(
    incoming: &NormalizedTransaction,
    candidates: &[PendingCandidate],
) -> Option<Uuid> {
    if incoming.status != "booked" {
        return None;
    }

    let mut best: Option<(i64, u8, Uuid)> = None;

    for candidate in candidates {
        if candidate.amount_minor != incoming.amount_minor
            || !candidate.currency.eq_ignore_ascii_case(&incoming.currency)
        {
            continue;
        }

        let date_delta = (incoming.booking_date - candidate.booking_date)
            .num_days()
            .abs();
        if date_delta > 5 {
            continue;
        }

        let Some(score) = merchant_similarity_score(incoming, candidate) else {
            continue;
        };

        let replace = match best {
            None => true,
            Some((best_delta, best_score, _)) => {
                date_delta < best_delta || (date_delta == best_delta && score > best_score)
            }
        };

        if replace {
            best = Some((date_delta, score, candidate.id));
        }
    }

    best.map(|(_, _, id)| id)
}

fn extract_account_identifiers(acc: &EbAccount) -> (Option<String>, Option<String>) {
    let mut iban = acc
        .account_id
        .as_ref()
        .and_then(|id| id.iban.as_deref())
        .map(|s| s.replace(' ', "").to_ascii_uppercase())
        .filter(|s| !s.is_empty());

    let mut bban = acc
        .account_id
        .as_ref()
        .and_then(|id| id.other.as_ref())
        .and_then(|o| o.identification.as_deref())
        .map(|s| s.replace(' ', "").to_ascii_uppercase())
        .filter(|s| !s.is_empty());

    for alt in &acc.all_account_ids {
        let Some(ident) = alt
            .identification
            .as_deref()
            .map(|s| s.replace(' ', "").to_ascii_uppercase())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        let scheme = alt
            .scheme_name
            .as_deref()
            .unwrap_or_default()
            .to_ascii_uppercase();
        if scheme.contains("IBAN") && iban.is_none() {
            iban = Some(ident);
        } else if (scheme.contains("BBAN") || scheme.contains("OTHER")) && bban.is_none() {
            bban = Some(ident);
        }
    }

    (iban, bban)
}

#[allow(clippy::too_many_arguments)]
pub async fn complete_bank_session(
    state: &AppState,
    user_id: Uuid,
    code: &str,
    aspsp_name: &str,
    aspsp_country: &str,
    reconnect_connection_id: Option<Uuid>,
    consent_valid_until: DateTime<Utc>,
    auth_state: Option<&str>,
) -> Result<Uuid, AppError> {
    let client = state.enable_banking.as_ref().ok_or_else(|| {
        AppError::ServiceUnavailable("Enable Banking is not configured on this server.".to_string())
    })?;

    let session = client.create_session(code).await?;
    let encrypted_session = encrypt_secret(&state.config.encryption_key, SecretPurpose::BankSession, user_id, &session.session_id)?;
    let now = Utc::now();
    let status = compute_connection_status("active", Some(consent_valid_until), now);

    let mut tx = state.db.begin().await?;

    let connection_id = if let Some(existing_id) = reconnect_connection_id {
        let updated: Option<(Uuid,)> = sqlx::query_as(
            r#"
            UPDATE bank_connections
            SET session_id_encrypted = $1,
                status = $2,
                consent_valid_until = $3,
                last_error_code = NULL,
                last_error_message = NULL,
                updated_at = now()
            WHERE id = $4 AND user_id = $5
            RETURNING id
            "#,
        )
        .bind(&encrypted_session)
        .bind(status)
        .bind(consent_valid_until)
        .bind(existing_id)
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?;

        updated
            .ok_or_else(|| AppError::NotFound("Bank connection to reconnect was not found.".to_string()))?
            .0
    } else {
        let inserted: (Uuid,) = sqlx::query_as(
            r#"
            INSERT INTO bank_connections (
                user_id, provider, aspsp_name, aspsp_country,
                session_id_encrypted, status, consent_valid_until, updated_at
            )
            VALUES ($1, 'enable_banking', $2, $3, $4, $5, $6, now())
            RETURNING id
            "#,
        )
        .bind(user_id)
        .bind(aspsp_name)
        .bind(aspsp_country)
        .bind(&encrypted_session)
        .bind(status)
        .bind(consent_valid_until)
        .fetch_one(&mut *tx)
        .await?;
        inserted.0
    };

    let mut matched_ids: Vec<Uuid> = Vec::new();
    for eb_acc in &session.accounts {
        let (iban, bban) = extract_account_identifiers(eb_acc);
        let currency = eb_acc
            .currency
            .as_deref()
            .map(|c| c.trim().to_ascii_uppercase())
            .filter(|c| c.len() == 3)
            .unwrap_or_else(|| "NOK".to_string());
        let name = eb_acc
            .name
            .as_deref()
            .or(eb_acc.product.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Bank Account")
            .to_string();
        let account_type = normalize_account_type(
            eb_acc.cash_account_type.as_deref(),
            eb_acc.name.as_deref(),
            eb_acc.product.as_deref(),
        );

        // Match existing user account by stable IBAN -> BBAN -> external_uid on same connection.
        // Accounts in different currencies may share an account number.
        let mut matched_account_id: Option<Uuid> = None;

        if let Some(ref iban_val) = iban {
            matched_account_id = sqlx::query_scalar::<_, Uuid>(
                "SELECT id FROM accounts WHERE user_id = $1 AND iban = $2 AND TRIM(currency) = $3 AND id <> ALL($4) LIMIT 1",
            )
            .bind(user_id)
            .bind(iban_val)
            .bind(&currency)
            .bind(&matched_ids)
            .fetch_optional(&mut *tx)
            .await?;
        }
        if matched_account_id.is_none()
            && let Some(ref bban_val) = bban
        {
            matched_account_id = sqlx::query_scalar::<_, Uuid>(
                "SELECT id FROM accounts WHERE user_id = $1 AND bban = $2 AND TRIM(currency) = $3 AND id <> ALL($4) LIMIT 1",
            )
            .bind(user_id)
            .bind(bban_val)
            .bind(&currency)
            .bind(&matched_ids)
            .fetch_optional(&mut *tx)
            .await?;
        }
        if matched_account_id.is_none() {
            matched_account_id = sqlx::query_scalar::<_, Uuid>(
                "SELECT id FROM accounts WHERE user_id = $1 AND connection_id = $2 AND external_uid = $3 LIMIT 1",
            )
            .bind(user_id)
            .bind(connection_id)
            .bind(&eb_acc.uid)
            .fetch_optional(&mut *tx)
            .await?;
        }

        if let Some(acc_id) = matched_account_id {
            matched_ids.push(acc_id);
            // Preserve user-edited display_name, include_in_budget, include_in_safe_to_spend, is_archived
            sqlx::query(
                r#"
                UPDATE accounts
                SET connection_id = $1,
                    external_uid = $2,
                    iban = COALESCE($3, iban),
                    bban = COALESCE($4, bban),
                    name = $5,
                    currency = $6,
                    updated_at = now()
                WHERE id = $7 AND user_id = $8
                "#,
            )
            .bind(connection_id)
            .bind(&eb_acc.uid)
            .bind(&iban)
            .bind(&bban)
            .bind(&name)
            .bind(&currency)
            .bind(acc_id)
            .bind(user_id)
            .execute(&mut *tx)
            .await?;
        } else {
            let new_id: Uuid = sqlx::query_scalar(
                r#"
                INSERT INTO accounts (
                    user_id, connection_id, external_uid, iban, bban,
                    name, account_type, currency
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                RETURNING id
                "#,
            )
            .bind(user_id)
            .bind(connection_id)
            .bind(&eb_acc.uid)
            .bind(&iban)
            .bind(&bban)
            .bind(&name)
            .bind(account_type)
            .bind(&currency)
            .fetch_one(&mut *tx)
            .await?;
            matched_ids.push(new_id);
        }
    }

    if let Some(state_key) = auth_state {
        sqlx::query(
            r#"
            UPDATE consent_logs
            SET bank_connection_id = $1
            WHERE user_id = $2 AND auth_state = $3 AND bank_connection_id IS NULL
            "#,
        )
        .bind(connection_id)
        .bind(user_id)
        .bind(state_key)
        .execute(&mut *tx)
        .await?;

        sqlx::query("DELETE FROM bank_auth_states WHERE state = $1")
            .bind(state_key)
            .execute(&mut *tx)
            .await?;
    }

    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, 'user', $1, 'bank_connection.connected', 'bank_connection', $2, $3)
        "#,
    )
    .bind(user_id)
    .bind(connection_id)
    .bind(serde_json::json!({
        "aspsp_name": aspsp_name,
        "aspsp_country": aspsp_country,
        "accounts_count": session.accounts.len()
    }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(connection_id)
}

pub async fn sync_connection(
    state: &AppState,
    user_id: Uuid,
    connection_id: Uuid,
    trigger: &str,
    psu: Option<PsuHeaders>,
) -> Result<SyncRunSummary, AppError> {
    let Some(_guard) = SyncGuard::acquire(state.syncing_connections.clone(), connection_id) else {
        return Err(AppError::Conflict(
            "A sync is already in progress for this bank connection.".to_string(),
        ));
    };

    let conn = sqlx::query_as::<_, ConnectionRow>(
        r#"
        SELECT id, provider, session_id_encrypted, status, consent_valid_until
        FROM bank_connections
        WHERE id = $1 AND user_id = $2
        "#,
    )
    .bind(connection_id)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("Bank connection not found.".to_string()))?;

    enum Provider<'a> {
        EnableBanking(&'a EnableBankingClient),
        Simplefin,
        Teller(&'a TellerClient),
    }
    let provider = match conn.provider.as_str() {
        simplefin::PROVIDER => Provider::Simplefin,
        teller::PROVIDER => Provider::Teller(state.teller.as_deref().ok_or_else(|| {
            AppError::ServiceUnavailable("Teller is not configured on this server.".to_string())
        })?),
        _ => Provider::EnableBanking(state.enable_banking.as_deref().ok_or_else(|| {
            AppError::ServiceUnavailable("Enable Banking is not configured on this server.".to_string())
        })?),
    };

    let user_base_currency: String = sqlx::query_scalar(
        "SELECT TRIM(base_currency) FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_one(&state.db)
    .await?;

    let run_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO sync_runs (user_id, connection_id, trigger, status)
        VALUES ($1, $2, $3, 'running')
        RETURNING id
        "#,
    )
    .bind(user_id)
    .bind(connection_id)
    .bind(trigger)
    .fetch_one(&state.db)
    .await?;

    let mut totals = SyncTotals::default();
    let result = match provider {
        Provider::EnableBanking(client) => execute_sync_inner(
            state,
            client,
            &conn,
            user_id,
            &user_base_currency,
            psu.as_ref(),
            &mut totals,
        )
        .await
        .map(|()| Vec::new()),
        Provider::Simplefin => {
            execute_simplefin_sync(state, &conn, user_id, &user_base_currency, &mut totals).await
        }
        Provider::Teller(client) => {
            execute_teller_sync(state, client, &conn, user_id, &user_base_currency, &mut totals)
                .await
                .map(|()| Vec::new())
        }
    };

    // Accounts that synced before another one failed still have new transactions
    if (totals.inserted > 0 || totals.updated > 0)
        && let Err(err) =
            crate::services::categorization::run_categorization_for_user(&state.db, user_id).await
    {
        tracing::warn!(
            %user_id,
            %connection_id,
            error = %err,
            "Auto-categorization after bank sync failed"
        );
    }

    match result {
        Ok(provider_warnings) => {
            let now = Utc::now();
            let new_status = compute_connection_status("active", conn.consent_valid_until, now);
            let warning_message = (!provider_warnings.is_empty())
                .then(|| provider_warnings.join(" · ").chars().take(1000).collect::<String>());
            let warning_code = warning_message.as_ref().map(|_| "PROVIDER_WARNING");

            sqlx::query(
                r#"
                UPDATE bank_connections
                SET last_synced_at = $1,
                    status = $2,
                    last_error_code = $5,
                    last_error_message = $6,
                    updated_at = now()
                WHERE id = $3 AND user_id = $4
                "#,
            )
            .bind(now)
            .bind(new_status)
            .bind(connection_id)
            .bind(user_id)
            .bind(warning_code)
            .bind(warning_message)
            .execute(&state.db)
            .await?;

            let summary = sqlx::query_as::<_, SyncRunSummary>(
                r#"
                UPDATE sync_runs
                SET finished_at = now(),
                    status = 'succeeded',
                    fetched_count = $1,
                    inserted_count = $2,
                    updated_count = $3
                WHERE id = $4
                RETURNING id, connection_id, trigger, started_at, finished_at, status,
                          fetched_count, inserted_count, updated_count, error_code, error_message
                "#,
            )
            .bind(totals.fetched)
            .bind(totals.inserted)
            .bind(totals.updated)
            .bind(run_id)
            .fetch_one(&state.db)
            .await?;

            crate::services::webhooks::dispatch_webhook_event(
                state.clone(),
                user_id,
                "sync.completed",
                serde_json::json!({
                    "connection_id": connection_id,
                    "run_id": summary.id,
                    "trigger": summary.trigger,
                    "fetched_count": summary.fetched_count,
                    "inserted_count": summary.inserted_count,
                    "updated_count": summary.updated_count,
                }),
            );

            let state_for_alerts = state.clone();
            let base_currency_for_alerts = user_base_currency.clone();
            tokio::spawn(async move {
                if let Ok(uncat_count) = sqlx::query_scalar::<_, i64>(
                    r#"
                    SELECT COUNT(*)
                    FROM transactions
                    WHERE user_id = $1
                      AND category_id IS NULL
                      AND kind NOT IN ('transfer', 'ignored')
                    "#,
                )
                .bind(user_id)
                .fetch_one(&state_for_alerts.db)
                .await
                    && uncat_count > 0
                {
                    crate::services::webhooks::dispatch_webhook_event(
                        state_for_alerts.clone(),
                        user_id,
                        "transaction.uncategorized",
                        serde_json::json!({
                            "connection_id": connection_id,
                            "uncategorized_count": uncat_count,
                        }),
                    );
                }

                if let Ok(overview) = crate::services::budget::get_budget_overview(
                    &state_for_alerts.db,
                    user_id,
                    &base_currency_for_alerts,
                    None,
                )
                .await
                {
                    let exceeded: Vec<_> = overview
                        .buckets
                        .iter()
                        .filter(|b| b.utilization_bps >= 8_500)
                        .map(|b| {
                            serde_json::json!({
                                "bucket_id": b.id,
                                "name": b.name,
                                "utilization_bps": b.utilization_bps,
                                "spent_total_minor": b.spent_total_minor,
                                "target_amount_minor": b.target_amount_minor,
                            })
                        })
                        .collect();
                    if !exceeded.is_empty() {
                        crate::services::webhooks::dispatch_webhook_event(
                            state_for_alerts,
                            user_id,
                            "budget.threshold_exceeded",
                            serde_json::json!({
                                "base_currency": overview.base_currency,
                                "buckets": exceeded,
                            }),
                        );
                    }
                }
            });

            Ok(summary)
        }
        Err((err_code, app_err)) => {
            let err_msg = app_err.to_string();
            if err_code.as_deref() == Some("EXPIRED_SESSION") {
                let _ = sqlx::query(
                    r#"
                    UPDATE bank_connections
                    SET status = 'expired',
                        last_error_code = 'EXPIRED_SESSION',
                        last_error_message = $1,
                        updated_at = now()
                    WHERE id = $2 AND user_id = $3
                    "#,
                )
                .bind(&err_msg)
                .bind(connection_id)
                .bind(user_id)
                .execute(&state.db)
                .await;
            } else {
                let _ = sqlx::query(
                    r#"
                    UPDATE bank_connections
                    SET last_error_code = $1,
                        last_error_message = $2,
                        updated_at = now()
                    WHERE id = $3 AND user_id = $4
                    "#,
                )
                .bind(err_code.as_deref().unwrap_or("SYNC_FAILED"))
                .bind(&err_msg)
                .bind(connection_id)
                .bind(user_id)
                .execute(&state.db)
                .await;
            }

            let _ = sqlx::query(
                r#"
                UPDATE sync_runs
                SET finished_at = now(),
                    status = 'failed',
                    error_code = $1,
                    error_message = $2,
                    fetched_count = $3,
                    inserted_count = $4,
                    updated_count = $5
                WHERE id = $6
                "#,
            )
            .bind(err_code.as_deref().unwrap_or("SYNC_FAILED"))
            .bind(&err_msg)
            .bind(totals.fetched)
            .bind(totals.inserted)
            .bind(totals.updated)
            .bind(run_id)
            .execute(&state.db)
            .await;

            crate::services::webhooks::dispatch_webhook_event(
                state.clone(),
                user_id,
                "sync.failed",
                serde_json::json!({
                    "connection_id": connection_id,
                    "run_id": run_id,
                    "trigger": trigger,
                    "error_code": err_code.as_deref().unwrap_or("SYNC_FAILED"),
                    "error_message": err_msg,
                }),
            );

            Err(app_err)
        }
    }
}

async fn execute_sync_inner(
    state: &AppState,
    client: &EnableBankingClient,
    conn: &ConnectionRow,
    user_id: Uuid,
    user_base_currency: &str,
    psu: Option<&PsuHeaders>,
    totals: &mut SyncTotals,
) -> Result<(), SyncError> {
    let encrypted_session = conn.session_id_encrypted.as_deref().ok_or_else(|| {
        (
            Some("NO_SESSION".to_string()),
            AppError::BadRequest("Bank connection has no active session. Please reconnect.".to_string()),
        )
    })?;

    // Validate stored session can be decrypted
    let _session_id = decrypt_secret(&state.config.encryption_key, SecretPurpose::BankSession, user_id, encrypted_session)
        .map_err(|e| (Some("DECRYPT_ERROR".to_string()), e))?;

    if conn.status == "expired" {
        return Err((
            Some("EXPIRED_SESSION".to_string()),
            AppError::BadGateway("Bank consent has expired. Please reconnect your bank.".to_string()),
        ));
    }

    let accounts = sqlx::query_as::<_, AccountSyncRow>(
        r#"
        SELECT id, external_uid, TRIM(currency) AS currency, last_synced_at
        FROM accounts
        WHERE connection_id = $1 AND user_id = $2 AND is_archived = false
        "#,
    )
    .bind(conn.id)
    .bind(user_id)
    .fetch_all(&state.db)
    .await
    .map_err(|e| (Some("DB_ERROR".to_string()), AppError::Database(e)))?;

    // One failing account must not keep the others from syncing
    let mut first_error: Option<SyncError> = None;
    for account in &accounts {
        let Some(ref external_uid) = account.external_uid else {
            continue;
        };
        let result = sync_account(
            state,
            client,
            account,
            external_uid,
            user_id,
            user_base_currency,
            psu,
            totals,
        )
        .await;
        if let Err(err) = result {
            tracing::warn!(account_id = %account.id, error = %err.1, "Account sync failed");
            let is_session_expired = err.0.as_deref() == Some("EXPIRED_SESSION");
            if is_session_expired {
                return Err(err);
            }
            first_error.get_or_insert(err);
        }
    }

    first_error.map_or(Ok(()), Err)
}

#[allow(clippy::too_many_arguments)]
async fn sync_account(
    state: &AppState,
    client: &EnableBankingClient,
    account: &AccountSyncRow,
    external_uid: &str,
    user_id: Uuid,
    user_base_currency: &str,
    psu: Option<&PsuHeaders>,
    totals: &mut SyncTotals,
) -> Result<(), SyncError> {
    let sync_started_at = Utc::now();
    let today = sync_started_at.date_naive();

    // 1. Fetch & update balances
    let balances_resp = client.get_balances(external_uid, psu).await.map_err(|e| {
        let code = match &e {
            EnableBankingError::ExpiredSession(_) => Some("EXPIRED_SESSION".to_string()),
            EnableBankingError::RateLimited { .. } => Some("RATE_LIMITED".to_string()),
            _ => Some("BALANCES_ERROR".to_string()),
        };
        (code, AppError::from(e))
    })?;

    if let Some((booked_minor, available_minor)) = extract_balances(&balances_resp.balances) {
        sqlx::query(
            r#"
            UPDATE accounts
            SET booked_balance_minor = $1,
                available_balance_minor = $2,
                updated_at = now()
            WHERE id = $3 AND user_id = $4
            "#,
        )
        .bind(booked_minor)
        .bind(available_minor)
        .bind(account.id)
        .bind(user_id)
        .execute(&state.db)
        .await
        .map_err(|e| (Some("DB_ERROR".to_string()), AppError::Database(e)))?;
    }

    // 2. Fetch & normalize transactions
    let account_date_from = account_date_from(
        &state.db,
        account.id,
        account.last_synced_at,
        Duration::days(7),
        today - Duration::days(90),
    )
    .await?;

    let fetched = fetch_all_transactions(client, external_uid, Some(account_date_from), Some(today), psu)
        .await
        .map_err(|e| {
            let code = match &e {
                EnableBankingError::ExpiredSession(_) => Some("EXPIRED_SESSION".to_string()),
                EnableBankingError::RateLimited { .. } => Some("RATE_LIMITED".to_string()),
                _ => Some("TRANSACTIONS_ERROR".to_string()),
            };
            (code, AppError::from(e))
        })?;

    let normalized = normalize_transactions(account.id, &account.currency, fetched.items);
    store_account_transactions(
        state,
        user_id,
        account.id,
        user_base_currency,
        normalized,
        fetched.is_complete,
        today,
        totals,
    )
    .await?;
    record_account_synced(state, user_id, account.id, sync_started_at).await
}

/// The first date to fetch: a little before the last sync, or `earliest` for an account that has
/// never synced. Reaches back to the oldest pending transaction, so that a pending transaction
/// missing from the response is known to be gone.
async fn account_date_from(
    db: &PgPool,
    account_id: Uuid,
    last_synced_at: Option<DateTime<Utc>>,
    overlap: Duration,
    earliest: NaiveDate,
) -> Result<NaiveDate, SyncError> {
    let date_from =
        last_synced_at.map_or(earliest, |ts| (ts - overlap).date_naive().max(earliest));
    let oldest_pending: Option<NaiveDate> = sqlx::query_scalar(
        "SELECT MIN(booking_date) FROM transactions WHERE account_id = $1 AND status = 'pending'",
    )
    .bind(account_id)
    .fetch_one(db)
    .await
    .map_err(db_err)?;
    Ok(oldest_pending.map_or(date_from, |oldest| oldest.max(earliest).min(date_from)))
}

/// Stores one account's fetched transactions. `is_complete` tells whether the provider returned
/// everything in the period; only then are missing pending transactions known to be gone.
#[allow(clippy::too_many_arguments)]
async fn store_account_transactions(
    state: &AppState,
    user_id: Uuid,
    account_id: Uuid,
    user_base_currency: &str,
    normalized: Vec<NormalizedTransaction>,
    is_complete: bool,
    fetched_until: NaiveDate,
    totals: &mut SyncTotals,
) -> Result<(), SyncError> {
    totals.fetched += normalized.len() as i32;
    let stored =
        store_transactions(&state.db, user_id, account_id, user_base_currency, normalized).await?;
    totals.inserted += stored.inserted;
    totals.updated += stored.updated;

    if is_complete {
        remove_stale_pending(&state.db, user_id, account_id, fetched_until, &stored.ids)
            .await
            .map_err(|e| (Some("DB_ERROR".to_string()), e))?;
    }
    Ok(())
}

async fn record_account_synced(
    state: &AppState,
    user_id: Uuid,
    account_id: Uuid,
    sync_started_at: DateTime<Utc>,
) -> Result<(), SyncError> {
    sqlx::query("UPDATE accounts SET last_synced_at = $1 WHERE id = $2 AND user_id = $3")
        .bind(sync_started_at)
        .bind(account_id)
        .bind(user_id)
        .execute(&state.db)
        .await
        .map_err(db_err)?;
    Ok(())
}

fn db_err(e: sqlx::Error) -> SyncError {
    (Some("DB_ERROR".to_string()), AppError::Database(e))
}

/// SimpleFIN: one `GET /accounts` call returns every account (across institutions) with
/// balances and transactions. Accounts are created/updated from the response on each sync,
/// so accounts added at SimpleFIN later appear automatically. Returns the provider's warnings.
async fn execute_simplefin_sync(
    state: &AppState,
    conn: &ConnectionRow,
    user_id: Uuid,
    user_base_currency: &str,
    totals: &mut SyncTotals,
) -> Result<Vec<String>, SyncError> {
    let encrypted = conn.session_id_encrypted.as_deref().ok_or_else(|| {
        (
            Some("NO_SESSION".to_string()),
            AppError::BadRequest("SimpleFIN connection has no access token. Please reconnect.".to_string()),
        )
    })?;
    let access_url = decrypt_secret(&state.config.encryption_key, SecretPurpose::BankSession, user_id, encrypted)
        .map_err(|e| (Some("DECRYPT_ERROR".to_string()), e))?;

    if conn.status == "expired" {
        return Err((
            Some("EXPIRED_SESSION".to_string()),
            AppError::BadGateway("SimpleFIN access was revoked. Reconnect with a new setup token.".to_string()),
        ));
    }

    let sync_started_at = Utc::now();
    let today = sync_started_at.date_naive();
    let earliest = today - Duration::days(89);
    let overlap = Duration::days(7);

    let known_accounts: Vec<(Uuid, Option<DateTime<Utc>>)> = sqlx::query_as(
        "SELECT id, last_synced_at FROM accounts WHERE connection_id = $1 AND user_id = $2 AND is_archived = false",
    )
    .bind(conn.id)
    .bind(user_id)
    .fetch_all(&state.db)
    .await
    .map_err(db_err)?;
    let mut start = if known_accounts.is_empty() { earliest } else { today };
    for (account_id, last_synced_at) in known_accounts {
        start = start
            .min(account_date_from(&state.db, account_id, last_synced_at, overlap, earliest).await?);
    }

    let fetch = async |from: NaiveDate| {
        simplefin::fetch_accounts(&access_url, from.and_time(NaiveTime::MIN).and_utc())
            .await
            .map_err(|e| (Some(e.code().to_string()), AppError::from(e)))
    };
    let mut set = fetch(start).await?;

    // Accounts that are new to this connection may need older history than the others
    let mut needed_start = start;
    for sf in &set.accounts {
        if let Some(account) = upsert_simplefin_account(state, conn.id, user_id, sf).await? {
            let account_start = account_date_from(
                &state.db,
                account.id,
                account.last_synced_at,
                overlap,
                earliest,
            )
            .await?;
            needed_start = needed_start.min(account_start);
        }
    }
    if needed_start < start {
        set = fetch(needed_start).await?;
    }

    // With errors, some institutions may be missing data. Their accounts keep their old sync time
    // so that the next sync covers the same period again.
    let is_complete = set.errors.is_empty();
    for sf in &set.accounts {
        let Some(account) = upsert_simplefin_account(state, conn.id, user_id, sf).await? else {
            continue;
        };
        let currency = simplefin::normalize_currency(sf.currency.as_deref());

        if let Some(booked) = simplefin::balance_minor(sf.balance.as_deref(), &currency) {
            let available =
                simplefin::balance_minor(sf.available_balance.as_deref(), &currency).unwrap_or(booked);
            set_account_balances(state, user_id, account.id, booked, available).await?;
        }

        let normalized = simplefin::normalize_transactions(account.id, &currency, &sf.transactions);
        store_account_transactions(
            state,
            user_id,
            account.id,
            user_base_currency,
            normalized,
            is_complete,
            today,
            totals,
        )
        .await?;
        if is_complete {
            record_account_synced(state, user_id, account.id, sync_started_at).await?;
        }
    }

    // Keep the connection label in step with the institutions behind the token.
    let mut orgs: Vec<String> = set
        .accounts
        .iter()
        .filter_map(|a| a.org.as_ref().and_then(|o| o.name.clone().or_else(|| o.domain.clone())))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    orgs.sort();
    orgs.dedup();
    if !orgs.is_empty() {
        let mut label = format!("SimpleFIN: {}", orgs.join(", "));
        if label.chars().count() > 200 {
            label = label.chars().take(197).collect::<String>() + "...";
        }
        let _ = sqlx::query("UPDATE bank_connections SET aspsp_name = $1 WHERE id = $2 AND user_id = $3")
            .bind(label)
            .bind(conn.id)
            .bind(user_id)
            .execute(&state.db)
            .await;
    }

    Ok(set.errors)
}

async fn upsert_simplefin_account(
    state: &AppState,
    connection_id: Uuid,
    user_id: Uuid,
    sf: &simplefin::SfAccount,
) -> Result<Option<ProviderAccount>, SyncError> {
    let name = simplefin::account_display_name(sf);
    upsert_provider_account(
        state,
        connection_id,
        user_id,
        &sf.id,
        &name,
        simplefin::guess_account_type(&name),
        &simplefin::normalize_currency(sf.currency.as_deref()),
    )
    .await
}

struct ProviderAccount {
    id: Uuid,
    last_synced_at: Option<DateTime<Utc>>,
}

/// Finds the account for a provider account id on this connection, on a disconnected kept
/// account, or on another of the user's connections to the same provider (the same bank
/// connected again instead of reconnected), refreshes it and moves it to this connection, or
/// creates it. Returns None for archived accounts, which are not synced.
async fn upsert_provider_account(
    state: &AppState,
    connection_id: Uuid,
    user_id: Uuid,
    external_uid: &str,
    name: &str,
    account_type: &str,
    currency: &str,
) -> Result<Option<ProviderAccount>, SyncError> {
    let existing: Option<(Uuid, bool, Option<DateTime<Utc>>)> = sqlx::query_as(
        r#"
        SELECT a.id, a.is_archived, a.last_synced_at FROM accounts a
        LEFT JOIN bank_connections c ON c.id = a.connection_id
        WHERE a.user_id = $1 AND a.external_uid = $2
          AND (
            a.connection_id IS NULL
            OR c.provider = (SELECT provider FROM bank_connections WHERE id = $3)
          )
        ORDER BY (a.connection_id IS NOT DISTINCT FROM $3) DESC, a.created_at ASC
        LIMIT 1
        "#,
    )
    .bind(user_id)
    .bind(external_uid)
    .bind(connection_id)
    .fetch_optional(&state.db)
    .await
    .map_err(db_err)?;

    match existing {
        Some((id, archived, last_synced_at)) => {
            sqlx::query(
                "UPDATE accounts SET connection_id = $1, name = $2, currency = $3, updated_at = now() WHERE id = $4 AND user_id = $5",
            )
            .bind(connection_id)
            .bind(name)
            .bind(currency)
            .bind(id)
            .bind(user_id)
            .execute(&state.db)
            .await
            .map_err(db_err)?;
            Ok((!archived).then_some(ProviderAccount { id, last_synced_at }))
        }
        None => sqlx::query_scalar::<_, Uuid>(
            r#"
            INSERT INTO accounts (user_id, connection_id, external_uid, name, account_type, currency)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING id
            "#,
        )
        .bind(user_id)
        .bind(connection_id)
        .bind(external_uid)
        .bind(name)
        .bind(account_type)
        .bind(currency)
        .fetch_one(&state.db)
        .await
        .map(|id| Some(ProviderAccount { id, last_synced_at: None }))
        .map_err(db_err),
    }
}

async fn set_account_balances(
    state: &AppState,
    user_id: Uuid,
    account_id: Uuid,
    booked: i64,
    available: i64,
) -> Result<(), SyncError> {
    sqlx::query(
        "UPDATE accounts SET booked_balance_minor = $1, available_balance_minor = $2, updated_at = now() WHERE id = $3 AND user_id = $4",
    )
    .bind(booked)
    .bind(available)
    .bind(account_id)
    .bind(user_id)
    .execute(&state.db)
    .await
    .map_err(db_err)?;
    Ok(())
}

/// Teller: list the enrollment's accounts, then balances and transactions per account.
async fn execute_teller_sync(
    state: &AppState,
    client: &TellerClient,
    conn: &ConnectionRow,
    user_id: Uuid,
    user_base_currency: &str,
    totals: &mut SyncTotals,
) -> Result<(), SyncError> {
    let encrypted = conn.session_id_encrypted.as_deref().ok_or_else(|| {
        (
            Some("NO_SESSION".to_string()),
            AppError::BadRequest("Teller connection has no access token. Please reconnect.".to_string()),
        )
    })?;
    let token = decrypt_secret(&state.config.encryption_key, SecretPurpose::BankSession, user_id, encrypted)
        .map_err(|e| (Some("DECRYPT_ERROR".to_string()), e))?;

    if conn.status == "expired" {
        return Err((
            Some("EXPIRED_SESSION".to_string()),
            AppError::BadGateway("Teller connection is disconnected. Click Reconnect.".to_string()),
        ));
    }

    let accounts = client.list_accounts(&token).await.map_err(teller_err)?;

    // Label the connection with its institution.
    if let Some(inst) = accounts
        .iter()
        .find_map(|a| a.institution.as_ref().and_then(|i| i.name.clone()))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        let _ = sqlx::query("UPDATE bank_connections SET aspsp_name = $1 WHERE id = $2 AND user_id = $3")
            .bind(inst.chars().take(200).collect::<String>())
            .bind(conn.id)
            .bind(user_id)
            .execute(&state.db)
            .await;
    }

    // One failing account must not keep the others from syncing
    let mut first_error: Option<SyncError> = None;
    for acc in accounts.iter().filter(|a| a.is_open()) {
        let result =
            sync_teller_account(state, client, &token, conn.id, acc, user_id, user_base_currency, totals)
                .await;
        if let Err(err) = result {
            tracing::warn!(connection_id = %conn.id, error = %err.1, "Teller account sync failed");
            if err.0.as_deref() == Some("EXPIRED_SESSION") {
                return Err(err);
            }
            first_error.get_or_insert(err);
        }
    }

    first_error.map_or(Ok(()), Err)
}

fn teller_err(e: TellerError) -> SyncError {
    (Some(e.code().to_string()), AppError::from(e))
}

#[allow(clippy::too_many_arguments)]
async fn sync_teller_account(
    state: &AppState,
    client: &TellerClient,
    token: &str,
    connection_id: Uuid,
    acc: &teller::TellerAccount,
    user_id: Uuid,
    user_base_currency: &str,
    totals: &mut SyncTotals,
) -> Result<(), SyncError> {
    let sync_started_at = Utc::now();
    let today = sync_started_at.date_naive();
    let currency = teller::normalize_currency(acc.currency.as_deref());
    let Some(account) = upsert_provider_account(
        state,
        connection_id,
        user_id,
        &acc.id,
        &teller::account_display_name(acc),
        teller::account_type(acc),
        &currency,
    )
    .await?
    else {
        return Ok(());
    };

    if acc.has_link("balances") {
        match client.get_balances(token, &acc.id).await {
            Ok(bal) => {
                if let Some((booked, available)) = teller::balances_minor(&bal, &currency, acc.is_credit()) {
                    set_account_balances(state, user_id, account.id, booked, available).await?;
                }
            }
            Err(TellerError::AccountClosed) => return Ok(()),
            Err(e) => return Err(teller_err(e)),
        }
    }

    if !acc.has_link("transactions") {
        return Ok(());
    }
    // Teller recommends re-reading 7-10 days, since pending items can change date on posting
    let start = account_date_from(
        &state.db,
        account.id,
        account.last_synced_at,
        Duration::days(10),
        today - Duration::days(90),
    )
    .await?;
    let fetched = match client.list_transactions(token, &acc.id, start, today).await {
        Ok(fetched) => fetched,
        Err(TellerError::AccountClosed) => return Ok(()),
        Err(e) => return Err(teller_err(e)),
    };

    let normalized =
        teller::normalize_transactions(account.id, &currency, acc.is_credit(), &fetched.items);
    store_account_transactions(
        state,
        user_id,
        account.id,
        user_base_currency,
        normalized,
        fetched.is_complete,
        today,
        totals,
    )
    .await?;
    record_account_synced(state, user_id, account.id, sync_started_at).await
}

struct StoredTransactions {
    /// Every row the bank returned in this fetch, whether inserted or updated.
    ids: HashSet<Uuid>,
    inserted: i32,
    updated: i32,
}

async fn store_transactions(
    db: &PgPool,
    user_id: Uuid,
    account_id: Uuid,
    user_base_currency: &str,
    normalized: Vec<NormalizedTransaction>,
) -> Result<StoredTransactions, SyncError> {
    let mut stored_ids: HashSet<Uuid> = HashSet::new();
    let mut inserted = 0_i32;
    let mut updated = 0_i32;
    let mut fx_refresh_attempted = false;

    for tx_item in normalized {
        let mut fx = get_fx_rate(db, tx_item.booking_date, &tx_item.currency, user_base_currency)
            .await
            .map_err(|e| (Some("FX_ERROR".to_string()), e))?;
        if fx.is_fallback && !fx_refresh_attempted {
            // New installs can sync before the scheduler has fetched any rates. If this fails,
            // the scheduler revalues the transaction once a rate is available.
            fx_refresh_attempted = true;
            match refresh_fx_rates(db).await {
                Ok(_) => {
                    fx = get_fx_rate(
                        db,
                        tx_item.booking_date,
                        &tx_item.currency,
                        user_base_currency,
                    )
                    .await
                    .map_err(|e| (Some("FX_ERROR".to_string()), e))?;
                }
                Err(err) => tracing::warn!(error = %err, "FX rate refresh during sync failed"),
            }
        }
        let fx_rate = fx.rate;

        let base_amount_minor = convert_minor_amount(
            tx_item.amount_minor,
            &tx_item.currency,
            user_base_currency,
            fx_rate,
        );

        // Stage 1: Exact deduplication (entry_reference -> fingerprint_hash). transaction_id is
        // not used, since the provider may change it between fetches.
        let mut existing_id: Option<Uuid> = None;
        if let Some(ref er) = tx_item.entry_reference {
            existing_id = sqlx::query_scalar(
                "SELECT id FROM transactions WHERE account_id = $1 AND entry_reference = $2 LIMIT 1",
            )
            .bind(account_id)
            .bind(er)
            .fetch_optional(db)
            .await
            .map_err(|e| (Some("DB_ERROR".to_string()), AppError::Database(e)))?;
        }
        if existing_id.is_none() {
            // A row with its own entry_reference is a different transaction that merely looks alike
            existing_id = sqlx::query_scalar(
                r#"
                SELECT id
                FROM transactions
                WHERE account_id = $1
                  AND fingerprint_hash = $2
                  AND entry_reference IS NULL
                  AND id <> ALL($3)
                LIMIT 1
                "#,
            )
            .bind(account_id)
            .bind(&tx_item.fingerprint_hash)
            .bind(stored_ids.iter().copied().collect::<Vec<_>>())
            .fetch_optional(db)
            .await
            .map_err(|e| (Some("DB_ERROR".to_string()), AppError::Database(e)))?;
        }

        if let Some(tx_id) = existing_id {
            stored_ids.insert(tx_id);
            // Update bank metadata ONLY; preserve category_id, categorization_*, is_category_locked, notes, kind, transfer_pair_id
            sqlx::query(
                r#"
                UPDATE transactions
                SET status = $1,
                    booking_date = $2,
                    value_date = $3,
                    amount_minor = $4,
                    currency = $5,
                    original_amount_minor = $6,
                    original_currency = $7,
                    base_amount_minor = $8,
                    fx_rate_used = $9::DOUBLE PRECISION::NUMERIC(18,8),
                    merchant_raw = COALESCE($10, merchant_raw),
                    merchant_normalized = COALESCE($11, merchant_normalized),
                    counterparty_iban = COALESCE($12, counterparty_iban),
                    remittance_info = COALESCE($13, remittance_info),
                    mcc = COALESCE($14, mcc),
                    raw_payload = $15,
                    entry_reference = COALESCE($16, entry_reference),
                    external_transaction_id = COALESCE($17, external_transaction_id),
                    updated_at = now()
                WHERE id = $18 AND user_id = $19
                "#,
            )
            .bind(tx_item.status)
            .bind(tx_item.booking_date)
            .bind(tx_item.value_date)
            .bind(tx_item.amount_minor)
            .bind(&tx_item.currency)
            .bind(tx_item.original_amount_minor)
            .bind(&tx_item.original_currency)
            .bind(base_amount_minor)
            .bind(fx_rate)
            .bind(&tx_item.merchant_raw)
            .bind(&tx_item.merchant_normalized)
            .bind(&tx_item.counterparty_iban)
            .bind(&tx_item.remittance_info)
            .bind(&tx_item.mcc)
            .bind(&tx_item.raw_payload)
            .bind(&tx_item.entry_reference)
            .bind(&tx_item.external_transaction_id)
            .bind(tx_id)
            .bind(user_id)
            .execute(db)
            .await
            .map_err(|e| (Some("DB_ERROR".to_string()), AppError::Database(e)))?;

            updated += 1;
            continue;
        }

        // Stage 2: In-place PDNG -> BOOK reconciliation
        if tx_item.status == "booked" {
            let min_date = tx_item.booking_date - Duration::days(5);
            let max_date = tx_item.booking_date + Duration::days(5);

            let pending_rows = sqlx::query_as::<_, PendingCandidateRow>(
                r#"
                SELECT id, booking_date, amount_minor, TRIM(currency) AS currency,
                       merchant_normalized, remittance_info
                FROM transactions
                WHERE account_id = $1
                  AND user_id = $2
                  AND status = 'pending'
                  AND amount_minor = $3
                  AND booking_date BETWEEN $4 AND $5
                "#,
            )
            .bind(account_id)
            .bind(user_id)
            .bind(tx_item.amount_minor)
            .bind(min_date)
            .bind(max_date)
            .fetch_all(db)
            .await
            .map_err(|e| (Some("DB_ERROR".to_string()), AppError::Database(e)))?;

            let candidates: Vec<PendingCandidate> = pending_rows
                .into_iter()
                .filter(|r| !stored_ids.contains(&r.id))
                .map(|r| PendingCandidate {
                    id: r.id,
                    booking_date: r.booking_date,
                    amount_minor: r.amount_minor,
                    currency: r.currency,
                    merchant_normalized: r.merchant_normalized,
                    remittance_info: r.remittance_info,
                })
                .collect();

            if let Some(matched_pending_id) =
                find_matching_pending_candidate(&tx_item, &candidates)
            {
                stored_ids.insert(matched_pending_id);

                sqlx::query(
                    r#"
                    UPDATE transactions
                    SET status = 'booked',
                        entry_reference = COALESCE($1, entry_reference),
                        external_transaction_id = COALESCE($2, external_transaction_id),
                        fingerprint_hash = $3,
                        booking_date = $4,
                        value_date = $5,
                        original_amount_minor = COALESCE($6, original_amount_minor),
                        original_currency = COALESCE($7, original_currency),
                        base_amount_minor = $8,
                        fx_rate_used = $9::DOUBLE PRECISION::NUMERIC(18,8),
                        merchant_raw = COALESCE($10, merchant_raw),
                        merchant_normalized = COALESCE($11, merchant_normalized),
                        counterparty_iban = COALESCE($12, counterparty_iban),
                        remittance_info = COALESCE($13, remittance_info),
                        mcc = COALESCE($14, mcc),
                        raw_payload = $15,
                        updated_at = now()
                    WHERE id = $16 AND user_id = $17
                    "#,
                )
                .bind(&tx_item.entry_reference)
                .bind(&tx_item.external_transaction_id)
                .bind(&tx_item.fingerprint_hash)
                .bind(tx_item.booking_date)
                .bind(tx_item.value_date)
                .bind(tx_item.original_amount_minor)
                .bind(&tx_item.original_currency)
                .bind(base_amount_minor)
                .bind(fx_rate)
                .bind(&tx_item.merchant_raw)
                .bind(&tx_item.merchant_normalized)
                .bind(&tx_item.counterparty_iban)
                .bind(&tx_item.remittance_info)
                .bind(&tx_item.mcc)
                .bind(&tx_item.raw_payload)
                .bind(matched_pending_id)
                .bind(user_id)
                .execute(db)
                .await
                .map_err(|e| (Some("DB_ERROR".to_string()), AppError::Database(e)))?;

                updated += 1;
                continue;
            }
        }

        // Stage 3: Insert new transaction
        let new_id: Uuid = sqlx::query_scalar(
            r#"
            INSERT INTO transactions (
                user_id, account_id, external_transaction_id, entry_reference, fingerprint_hash,
                status, booking_date, value_date, amount_minor, currency,
                original_amount_minor, original_currency, base_amount_minor, fx_rate_used,
                merchant_raw, merchant_normalized, counterparty_iban, remittance_info, mcc,
                raw_payload, kind
            )
            VALUES (
                $1, $2, $3, $4, $5,
                $6, $7, $8, $9, $10,
                $11, $12, $13, $14::DOUBLE PRECISION::NUMERIC(18,8),
                $15, $16, $17, $18, $19,
                $20, $21
            )
            RETURNING id
            "#,
        )
        .bind(user_id)
        .bind(account_id)
        .bind(&tx_item.external_transaction_id)
        .bind(&tx_item.entry_reference)
        .bind(&tx_item.fingerprint_hash)
        .bind(tx_item.status)
        .bind(tx_item.booking_date)
        .bind(tx_item.value_date)
        .bind(tx_item.amount_minor)
        .bind(&tx_item.currency)
        .bind(tx_item.original_amount_minor)
        .bind(&tx_item.original_currency)
        .bind(base_amount_minor)
        .bind(fx_rate)
        .bind(&tx_item.merchant_raw)
        .bind(&tx_item.merchant_normalized)
        .bind(&tx_item.counterparty_iban)
        .bind(&tx_item.remittance_info)
        .bind(&tx_item.mcc)
        .bind(&tx_item.raw_payload)
        .bind(tx_item.kind)
        .fetch_one(db)
        .await
        .map_err(|e| (Some("DB_ERROR".to_string()), AppError::Database(e)))?;

        stored_ids.insert(new_id);
        inserted += 1;
    }

    Ok(StoredTransactions {
        ids: stored_ids,
        inserted,
        updated,
    })
}

/// Deletes pending transactions the bank no longer returns: they were cancelled, or booked with
/// a different amount and stored as a new transaction.
async fn remove_stale_pending(
    db: &PgPool,
    user_id: Uuid,
    account_id: Uuid,
    fetched_until: NaiveDate,
    returned_ids: &HashSet<Uuid>,
) -> Result<(), AppError> {
    let returned_ids: Vec<Uuid> = returned_ids.iter().copied().collect();
    let mut tx = db.begin().await?;

    let stale_ids: Vec<Uuid> = sqlx::query_scalar(
        r#"
        SELECT id
        FROM transactions
        WHERE account_id = $1
          AND user_id = $2
          AND status = 'pending'
          AND booking_date <= $3
          AND id <> ALL($4)
        "#,
    )
    .bind(account_id)
    .bind(user_id)
    .bind(fetched_until)
    .bind(&returned_ids)
    .fetch_all(&mut *tx)
    .await?;
    if stale_ids.is_empty() {
        return Ok(());
    }

    release_transfer_partners(&mut tx, user_id, &stale_ids).await?;
    sqlx::query("DELETE FROM transactions WHERE user_id = $1 AND id = ANY($2)")
        .bind(user_id)
        .bind(&stale_ids)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    Ok(())
}

#[derive(sqlx::FromRow)]
pub struct StoredBankSession {
    pub provider: String,
    pub session_id_encrypted: String,
}

/// Other providers store their own credentials in the same column, and those must never be sent
/// to Enable Banking.
fn enable_banking_sessions(sessions: Vec<StoredBankSession>) -> Vec<String> {
    sessions
        .into_iter()
        .filter(|s| s.provider == "enable_banking")
        .map(|s| s.session_id_encrypted)
        .collect()
}

/// Closes Enable Banking sessions the user no longer needs. Runs in the background: disconnecting must work
/// even when the provider is unavailable, and an unclosed consent still expires on its own.
pub fn close_bank_sessions(state: &AppState, user_id: Uuid, sessions: Vec<StoredBankSession>) {
    let Some(client) = state.enable_banking.clone() else {
        return;
    };
    let encryption_key = state.config.encryption_key;
    tokio::spawn(async move {
        for encrypted in enable_banking_sessions(sessions) {
            let result = match decrypt_secret(
                &encryption_key,
                SecretPurpose::BankSession,
                user_id,
                &encrypted,
            ) {
                Ok(session_id) => client
                    .delete_session(&session_id)
                    .await
                    .map_err(|e| e.to_string()),
                Err(err) => Err(err.to_string()),
            };
            if let Err(err) = result {
                tracing::warn!(%user_id, error = %err, "Failed to close bank session");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn make_booked(date: NaiveDate, amount: i64, merchant: &str) -> NormalizedTransaction {
        NormalizedTransaction {
            external_transaction_id: Some("ext-1".to_string()),
            entry_reference: Some("ref-1".to_string()),
            fingerprint_hash: "fp".to_string(),
            status: "booked",
            booking_date: date,
            value_date: Some(date),
            amount_minor: amount,
            currency: "NOK".to_string(),
            original_amount_minor: None,
            original_currency: None,
            merchant_raw: Some(merchant.to_string()),
            merchant_normalized: Some(merchant.to_ascii_lowercase()),
            counterparty_iban: None,
            remittance_info: None,
            mcc: None,
            kind: "expense",
            raw_payload: json!({}),
        }
    }

    #[test]
    fn pending_to_booked_reconciliation_matches_closest_within_5_days() {
        let d_booked = NaiveDate::from_ymd_opt(2026, 12, 5).unwrap();
        let id_far = Uuid::new_v4();
        let id_near = Uuid::new_v4();
        let id_wrong_merchant = Uuid::new_v4();

        let incoming = make_booked(d_booked, -34990, "REMA 1000 OSLO");
        let candidates = vec![
            PendingCandidate {
                id: id_far,
                booking_date: NaiveDate::from_ymd_opt(2026, 12, 1).unwrap(),
                amount_minor: -34990,
                currency: "NOK".to_string(),
                merchant_normalized: Some("rema 1000".to_string()),
                remittance_info: None,
            },
            PendingCandidate {
                id: id_near,
                booking_date: NaiveDate::from_ymd_opt(2026, 12, 4).unwrap(),
                amount_minor: -34990,
                currency: "NOK".to_string(),
                merchant_normalized: Some("rema 1000".to_string()),
                remittance_info: None,
            },
            PendingCandidate {
                id: id_wrong_merchant,
                booking_date: d_booked,
                amount_minor: -34990,
                currency: "NOK".to_string(),
                merchant_normalized: Some("kiwi minipris".to_string()),
                remittance_info: None,
            },
        ];

        assert_eq!(
            find_matching_pending_candidate(&incoming, &candidates),
            Some(id_near)
        );
    }

    #[test]
    fn pending_to_booked_rejects_outside_5_days_or_amount_mismatch() {
        let d_booked = NaiveDate::from_ymd_opt(2026, 12, 10).unwrap();
        let incoming = make_booked(d_booked, -50000, "Meny");

        let candidates = vec![
            PendingCandidate {
                id: Uuid::new_v4(),
                booking_date: NaiveDate::from_ymd_opt(2026, 12, 4).unwrap(), // 6 days delta
                amount_minor: -50000,
                currency: "NOK".to_string(),
                merchant_normalized: Some("meny".to_string()),
                remittance_info: None,
            },
            PendingCandidate {
                id: Uuid::new_v4(),
                booking_date: d_booked,
                amount_minor: -50001, // 1 øre off
                currency: "NOK".to_string(),
                merchant_normalized: Some("meny".to_string()),
                remittance_info: None,
            },
        ];

        assert_eq!(find_matching_pending_candidate(&incoming, &candidates), None);
    }

    #[test]
    fn only_enable_banking_sessions_are_closed_at_enable_banking() {
        let sessions = ["simplefin", "enable_banking", "teller"]
            .map(|provider| StoredBankSession {
                provider: provider.to_string(),
                session_id_encrypted: format!("{provider}-secret"),
            })
            .into();
        assert_eq!(enable_banking_sessions(sessions), ["enable_banking-secret"]);
    }

    #[test]
    fn connection_status_transitions_respect_14_day_warning_and_expiry() {
        let now = Utc::now();
        assert_eq!(
            compute_connection_status("active", Some(now + Duration::days(30)), now),
            "active"
        );
        assert_eq!(
            compute_connection_status("active", Some(now + Duration::days(10)), now),
            "expiring_soon"
        );
        assert_eq!(
            compute_connection_status("active", Some(now - Duration::minutes(1)), now),
            "expired"
        );
        assert_eq!(
            compute_connection_status("expired", Some(now + Duration::days(60)), now),
            "expired"
        );
    }
}
