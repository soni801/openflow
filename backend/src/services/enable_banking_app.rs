//! The Enable Banking application each user registers and stores in OpenFlow.

use uuid::Uuid;

use crate::{
    auth::AppState,
    crypto::{SecretPurpose, decrypt_secret, encrypt_secret},
    enable_banking::{ApplicationInfo, EnableBankingClient, EnableBankingError},
    error::AppError,
    services::sync::{StoredBankSession, close_bank_sessions},
};

#[derive(sqlx::FromRow)]
pub struct StoredApp {
    pub app_id: String,
    private_key_encrypted: String,
    pub is_sandbox: bool,
}

pub async fn find_app(state: &AppState, user_id: Uuid) -> Result<Option<StoredApp>, AppError> {
    let app = sqlx::query_as(
        "SELECT app_id, private_key_encrypted, is_sandbox FROM enable_banking_apps WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?;
    Ok(app)
}

/// The client for the user's own application, or `None` when they have not added one.
pub async fn find_client(
    state: &AppState,
    user_id: Uuid,
) -> Result<Option<EnableBankingClient>, AppError> {
    let Some(app) = find_app(state, user_id).await? else {
        return Ok(None);
    };
    let private_key = decrypt_secret(
        &state.config.encryption_key,
        SecretPurpose::EnableBankingKey,
        user_id,
        &app.private_key_encrypted,
    )?;
    let client = EnableBankingClient::new(
        &state.config.enable_banking_api_url,
        &app.app_id,
        private_key.as_bytes(),
    )?;
    Ok(Some(client))
}

pub async fn require_client(
    state: &AppState,
    user_id: Uuid,
) -> Result<EnableBankingClient, AppError> {
    find_client(state, user_id).await?.ok_or_else(|| {
        AppError::Conflict("Add your Enable Banking application first.".to_string())
    })
}

/// Checks the application with Enable Banking and stores it. Connections made with a different
/// application must be reconnected, while a new key for the same application keeps them working.
pub async fn save_app(
    state: &AppState,
    user_id: Uuid,
    app_id: &str,
    private_key: &str,
) -> Result<(), AppError> {
    let client =
        EnableBankingClient::new(&state.config.enable_banking_api_url, app_id, private_key.as_bytes())
            .map_err(|_| {
                AppError::BadRequest("The private key is not a valid RSA key in PEM format.".to_string())
            })?;
    let info = client.get_application().await.map_err(|err| match err {
        EnableBankingError::ApiError { status: 400..=404, .. } => AppError::BadRequest(
            "Enable Banking did not accept this application ID and private key.".to_string(),
        ),
        other => other.into(),
    })?;
    check_redirect_url(&info, &state.config.enable_banking_callback_url())?;

    let private_key_encrypted = encrypt_secret(
        &state.config.encryption_key,
        SecretPurpose::EnableBankingKey,
        user_id,
        private_key,
    )?;

    let has_other_app = find_app(state, user_id).await?.is_some_and(|app| app.app_id != app_id);
    if has_other_app {
        remove_app(state, user_id).await?;
    }

    sqlx::query(
        r#"
        INSERT INTO enable_banking_apps (user_id, app_id, private_key_encrypted, is_sandbox)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (user_id) DO UPDATE
        SET app_id = EXCLUDED.app_id,
            private_key_encrypted = EXCLUDED.private_key_encrypted,
            is_sandbox = EXCLUDED.is_sandbox,
            updated_at = now()
        "#,
    )
    .bind(user_id)
    .bind(app_id)
    .bind(private_key_encrypted)
    .bind(info.is_sandbox())
    .execute(&state.db)
    .await?;
    Ok(())
}

/// Removes the application and ends the bank sessions that were made with it.
pub async fn remove_app(state: &AppState, user_id: Uuid) -> Result<(), AppError> {
    // The sessions can only be closed with the application that is about to be deleted
    let client = find_client(state, user_id).await.unwrap_or_else(|err| {
        tracing::warn!(%user_id, error = %err, "Could not load Enable Banking application");
        None
    });

    let mut tx = state.db.begin().await?;
    let sessions: Vec<StoredBankSession> = sqlx::query_as(
        r#"
        SELECT provider, session_id_encrypted
        FROM bank_connections
        WHERE user_id = $1 AND provider = 'enable_banking' AND session_id_encrypted IS NOT NULL
        FOR UPDATE
        "#,
    )
    .bind(user_id)
    .fetch_all(&mut *tx)
    .await?;
    sqlx::query(
        r#"
        UPDATE bank_connections
        SET session_id_encrypted = NULL,
            status = 'expired',
            last_error_code = 'EXPIRED_SESSION',
            last_error_message = 'The Enable Banking application was changed. Please reconnect your bank.',
            updated_at = now()
        WHERE user_id = $1 AND provider = 'enable_banking'
        "#,
    )
    .bind(user_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM bank_auth_states WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM enable_banking_apps WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    close_bank_sessions(client, state.config.encryption_key, user_id, sessions);
    Ok(())
}

fn check_redirect_url(info: &ApplicationInfo, callback_url: &str) -> Result<(), AppError> {
    if info.redirect_urls.iter().any(|url| url == callback_url) {
        Ok(())
    } else {
        Err(AppError::BadRequest(format!(
            "Add {callback_url} as a redirect URL for this application in Enable Banking, then try again."
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn application_must_allow_the_callback_url() {
        let info: ApplicationInfo = serde_json::from_value(serde_json::json!({
            "environment": "SANDBOX",
            "redirect_urls": ["https://flow.example/api/v1/bank-connections/callback"],
        }))
        .unwrap();
        assert!(info.is_sandbox());
        assert!(check_redirect_url(&info, "https://flow.example/api/v1/bank-connections/callback").is_ok());
        assert!(check_redirect_url(&info, "https://other.example/api/v1/bank-connections/callback").is_err());
    }
}
