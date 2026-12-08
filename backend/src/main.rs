mod auth;
mod config;
mod crypto;
mod db;
mod error;
mod routes;

use std::net::SocketAddr;
use tokio::signal;
use tracing_subscriber::{EnvFilter, fmt};

use crate::{auth::AppState, config::Config};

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

    let state = AppState { db: pool, config };
    let app = routes::build_router(state);

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .unwrap_or_else(|err| {
            tracing::error!(error = %err, %addr, "Failed to bind TCP listener");
            std::process::exit(1);
        });

    tracing::info!(%addr, "OpenFlow server listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .unwrap_or_else(|err| {
            tracing::error!(error = %err, "Server error");
            std::process::exit(1);
        });
}

async fn shutdown_signal() {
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
}
