mod auth;
mod config;
mod crypto;
mod db;
mod enable_banking;
mod simplefin;
mod teller;
mod error;
mod idempotency;
mod mcp;
mod routes;
mod security;
mod services;
mod totp;

use std::{
    collections::HashSet,
    net::SocketAddr,
    sync::{Arc, Mutex},
};
use tokio::{signal, sync::watch};
use tracing_subscriber::{EnvFilter, fmt};

use crate::{auth::AppState, config::Config, enable_banking::EnableBankingClient};

#[tokio::main]
async fn main() {
    dotenvy::dotenv().ok();

    fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("openflow=info,tower_http=info")),
        )
        .init();

    let config = Config::from_env().unwrap_or_else(|err| {
        tracing::error!(error = %err, "Configuration error");
        std::process::exit(1);
    });

    let enable_banking = match EnableBankingClient::from_config(&config) {
        Ok(Some(client)) => {
            tracing::info!(
                api_url = %config.enable_banking_api_url,
                sandbox = config.enable_banking_sandbox,
                "Enable Banking client initialized"
            );
            Some(Arc::new(client))
        }
        Ok(None) => {
            tracing::warn!(
                "Enable Banking is not configured (set ENABLE_BANKING_APP_ID and ENABLE_BANKING_PRIVATE_KEY_PATH to enable bank connections)"
            );
            None
        }
        Err(err) => {
            tracing::error!(error = %err, "Failed to initialize Enable Banking client");
            std::process::exit(1);
        }
    };

    let mailer = match &config.smtp {
        Some(smtp_cfg) => match services::email::Mailer::from_config(smtp_cfg, &config.public_base_url) {
            Ok(mailer) => {
                tracing::info!(
                    smtp_host = %smtp_cfg.host,
                    smtp_port = smtp_cfg.port,
                    require_email_verification = config.require_email_verification,
                    "SMTP email delivery initialized"
                );
                Some(Arc::new(mailer))
            }
            Err(err) => {
                tracing::error!(error = %err, "Failed to initialize SMTP mailer");
                std::process::exit(1);
            }
        },
        None => {
            tracing::info!("SMTP email delivery is not configured");
            None
        }
    };

    let pool = db::connect_and_migrate(&config.database_url)
        .await
        .unwrap_or_else(|err| {
            tracing::error!(error = %err, "Failed to connect to database or run migrations");
            std::process::exit(1);
        });

    let addr: SocketAddr = format!("{}:{}", config.host, config.port)
        .parse()
        .unwrap_or_else(|err| {
            tracing::error!(error = %err, "Invalid bind address");
            std::process::exit(1);
        });

    let teller = match teller::TellerClient::from_config(&config) {
        Ok(Some(client)) => {
            tracing::info!(environment = %client.environment, "Teller client initialized");
            Some(Arc::new(client))
        }
        Ok(None) => None,
        Err(err) => {
            // Keep the server up; Teller is just unavailable until the config is fixed.
            tracing::error!(error = %err, "Teller is misconfigured and has been disabled");
            None
        }
    };

    let state = AppState {
        db: pool,
        config,
        enable_banking,
        teller,
        mailer,
        syncing_connections: Arc::new(Mutex::new(HashSet::new())),
        auth_rate_limiter: Arc::new(security::AuthRateLimiter::default()),
    };

    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    services::scheduler::spawn_scheduler(state.clone(), shutdown_rx);

    let app = routes::build_router(state);

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .unwrap_or_else(|err| {
            tracing::error!(error = %err, %addr, "Failed to bind TCP listener");
            std::process::exit(1);
        });

    tracing::info!(%addr, "OpenFlow server listening");

    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
        .with_graceful_shutdown(shutdown_signal(shutdown_tx))
        .await
        .unwrap_or_else(|err| {
            tracing::error!(error = %err, "Server error");
            std::process::exit(1);
        });
}

async fn shutdown_signal(shutdown_tx: watch::Sender<bool>) {
    let ctrl_c = async {
        signal::ctrl_c()
            .await
            .expect("Failed to install Ctrl+C handler");
    };

    #[cfg(unix)]
    let terminate = async {
        signal::unix::signal(signal::unix::SignalKind::terminate())
            .expect("Failed to install SIGTERM handler")
            .recv()
            .await;
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("Shutdown signal received");
    let _ = shutdown_tx.send(true);
}
