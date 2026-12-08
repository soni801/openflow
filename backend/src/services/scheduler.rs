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
    // 1. Refresh consent status transitions across all connections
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

    if state.enable_banking.is_none() {
        return;
    }

    let cutoff = Utc::now() - chrono::Duration::hours(state.config.sync_interval_hours as i64);
    let due_connections = sqlx::query_as::<_, DueConnectionRow>(
        r#"
        SELECT id, user_id
        FROM bank_connections
        WHERE status IN ('active', 'expiring_soon')
          AND session_id_encrypted IS NOT NULL
          AND (last_synced_at IS NULL OR last_synced_at < $1)
        ORDER BY last_synced_at ASC NULLS FIRST
        "#,
    )
    .bind(cutoff)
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
