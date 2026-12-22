use std::time::Duration;

use chrono::Utc;
use tokio::sync::watch;
use uuid::Uuid;

use crate::{auth::AppState, services::sync::sync_connection};

#[derive(sqlx::FromRow)]
struct DueConnectionRow {
    id: Uuid,
    user_id: Uuid,
}

pub fn spawn_scheduler(state: AppState, mut shutdown_rx: watch::Receiver<bool>) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(15 * 60));
        // Skip immediate tick at startup so server boot stays fast
        interval.tick().await;

        loop {
            tokio::select! {
                _ = interval.tick() => {
                    run_scheduler_tick(&state).await;
                }
                res = shutdown_rx.changed() => {
                    if res.is_err() || *shutdown_rx.borrow() {
                        tracing::info!("Background sync scheduler shutting down");
                        break;
                    }
                }
            }
        }
    });
}

async fn run_scheduler_tick(state: &AppState) {
    // 1. Refresh daily FX rates if stale or missing
    let today = Utc::now().date_naive();
    let latest_fx_date = sqlx::query_scalar::<_, Option<chrono::NaiveDate>>(
        "SELECT MAX(rate_date) FROM exchange_rates",
    )
    .fetch_one(&state.db)
    .await
    .ok()
    .flatten();

    if latest_fx_date.is_none_or(|d| d < today) {
        match crate::services::fx::refresh_fx_rates(&state.db).await {
            Ok(res) => {
                tracing::info!(
                    source = %res.source,
                    upserted_count = res.upserted_count,
                    latest_rate_date = ?res.latest_rate_date,
                    "Refreshed daily FX rates"
                );
                if let Err(err) =
                    crate::services::fx::revalue_unconverted_transactions(&state.db).await
                {
                    tracing::warn!(error = %err, "Failed to revalue unconverted transactions");
                }
            }
            Err(err) => {
                tracing::warn!(error = %err, "Scheduled FX rate refresh failed");
            }
        }
    }

    // 2. Refresh consent status transitions across all connections
    let _ = sqlx::query(
        r#"
        UPDATE bank_connections
        SET status = CASE
                WHEN consent_valid_until IS NOT NULL AND consent_valid_until <= now() THEN 'expired'
                WHEN consent_valid_until IS NOT NULL AND consent_valid_until <= now() + interval '14 days' THEN 'expiring_soon'
                ELSE 'active'
            END,
            updated_at = now()
        WHERE status <> 'expired'
          AND consent_valid_until IS NOT NULL
        "#,
    )
    .execute(&state.db)
    .await;

    // 3. Prune expired idempotency keys, sessions, and OAuth states
    let _ = sqlx::query("DELETE FROM idempotency_keys WHERE expires_at <= now()")
        .execute(&state.db)
        .await;
    let _ = sqlx::query("DELETE FROM sessions WHERE expires_at <= now()")
        .execute(&state.db)
        .await;
    let _ = sqlx::query("DELETE FROM bank_auth_states WHERE expires_at <= now()")
        .execute(&state.db)
        .await;
    let _ = sqlx::query(
        "DELETE FROM email_action_tokens WHERE expires_at <= now() OR used_at < now() - interval '7 days'",
    )
    .execute(&state.db)
    .await;
    let _ = sqlx::query(
        "DELETE FROM user_invitations WHERE (revoked_at IS NOT NULL AND revoked_at < now() - interval '30 days') OR (accepted_at IS NULL AND expires_at < now() - interval '30 days')",
    )
    .execute(&state.db)
    .await;
    let _ = sqlx::query(
        "DELETE FROM audit_logs WHERE created_at < now() - make_interval(days => $1)",
    )
    .bind(state.config.audit_log_retention_days as i32)
    .execute(&state.db)
    .await;
    let _ = sqlx::query(
        r#"
        DELETE FROM consent_logs
        WHERE (withdrawn_at IS NOT NULL AND withdrawn_at < now() - interval '365 days')
           OR (
               consent_type = 'bank_art9_explicit_consent'
               AND bank_connection_id IS NULL
               AND withdrawn_at IS NULL
               AND granted_at < now() - interval '365 days'
           )
        "#,
    )
    .execute(&state.db)
    .await;

    // Failed attempts also wait a full interval, since they count towards the bank's daily limit
    let cutoff = Utc::now() - chrono::Duration::hours(state.config.sync_interval_hours as i64);
    let due_connections = sqlx::query_as::<_, DueConnectionRow>(
        r#"
        SELECT c.id, c.user_id
        FROM bank_connections c
        WHERE c.status IN ('active', 'expiring_soon')
          AND c.session_id_encrypted IS NOT NULL
          AND (c.last_synced_at IS NULL OR c.last_synced_at < $1)
          AND NOT EXISTS (
              SELECT 1
              FROM sync_runs r
              WHERE r.user_id = c.user_id
                AND r.connection_id = c.id
                AND r.trigger = 'scheduled'
                AND r.started_at >= $1
          )
          AND CASE c.provider
                WHEN 'simplefin' THEN true
                WHEN 'teller' THEN $2
                ELSE EXISTS (SELECT 1 FROM enable_banking_apps e WHERE e.user_id = c.user_id)
              END
        ORDER BY c.last_synced_at ASC NULLS FIRST
        "#,
    )
    .bind(cutoff)
    .bind(state.teller.is_some())
    .fetch_all(&state.db)
    .await;

    let Ok(connections) = due_connections else {
        return;
    };

    for conn in connections {
        if let Err(err) = sync_connection(state, conn.user_id, conn.id, "scheduled", None).await {
            tracing::warn!(
                connection_id = %conn.id,
                user_id = %conn.user_id,
                error = %err,
                "Scheduled bank sync failed"
            );
        }
    }
}
