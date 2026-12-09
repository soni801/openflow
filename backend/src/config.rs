use std::{env, path::PathBuf};

#[derive(Clone, Debug)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub database_url: String,
    pub encryption_key: [u8; 32],
    pub cookie_secure: bool,
    pub allow_registration: bool,
    pub public_base_url: String,
    pub static_dir: PathBuf,
    pub enable_banking_app_id: Option<String>,
    pub enable_banking_private_key_path: Option<PathBuf>,
    pub enable_banking_api_url: String,
    pub enable_banking_sandbox: bool,
    pub sync_interval_hours: u64,
    pub consent_valid_days: i64,
    pub cors_allowed_origins: Vec<String>,
}

fn optional_non_empty_env(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let host = env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
        let port = env::var("PORT")
            .unwrap_or_else(|_| "8080".to_string())
            .parse::<u16>()
            .map_err(|e| format!("Invalid PORT: {e}"))?;

        let database_url = env::var("DATABASE_URL")
            .map_err(|_| "DATABASE_URL environment variable is required".to_string())?;

        let key_hex = env::var("APP_ENCRYPTION_KEY")
            .map_err(|_| "APP_ENCRYPTION_KEY environment variable is required".to_string())?;
        let key_bytes = hex::decode(key_hex.trim())
            .map_err(|e| format!("APP_ENCRYPTION_KEY must be valid hex: {e}"))?;
        let encryption_key: [u8; 32] = key_bytes
            .try_into()
            .map_err(|_| "APP_ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes)".to_string())?;

        let cookie_secure = env::var("COOKIE_SECURE")
            .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
            .unwrap_or(false);

        let allow_registration = env::var("ALLOW_REGISTRATION")
            .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
            .unwrap_or(true);

        let public_base_url = env::var("PUBLIC_BASE_URL")
            .unwrap_or_else(|_| format!("http://localhost:{port}"));

        let static_dir = PathBuf::from(
            env::var("STATIC_DIR").unwrap_or_else(|_| "./static".to_string()),
        );

        let enable_banking_app_id = optional_non_empty_env("ENABLE_BANKING_APP_ID");
        let enable_banking_private_key_path =
            optional_non_empty_env("ENABLE_BANKING_PRIVATE_KEY_PATH").map(PathBuf::from);
        let enable_banking_api_url = optional_non_empty_env("ENABLE_BANKING_API_URL")
            .unwrap_or_else(|| "https://api.enablebanking.com".to_string())
            .trim_end_matches('/')
            .to_string();
        let enable_banking_sandbox = env::var("ENABLE_BANKING_SANDBOX")
            .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
            .unwrap_or(false);

        let sync_interval_hours = match optional_non_empty_env("SYNC_INTERVAL_HOURS") {
            Some(raw) => raw
                .parse::<u64>()
                .map_err(|e| format!("Invalid SYNC_INTERVAL_HOURS: {e}"))?
                .max(1),
            None => 8,
        };
        if sync_interval_hours < 6 {
            tracing::warn!(
                sync_interval_hours,
                "SYNC_INTERVAL_HOURS < 6 may exceed PSD2 4x/day PSU-absent rate limit"
            );
        }

        let consent_valid_days = match optional_non_empty_env("ENABLE_BANKING_CONSENT_DAYS") {
            Some(raw) => raw
                .parse::<i64>()
                .map_err(|e| format!("Invalid ENABLE_BANKING_CONSENT_DAYS: {e}"))?
                .clamp(1, 180),
            None => 90,
        };

        let cors_allowed_origins = optional_non_empty_env("CORS_ALLOWED_ORIGINS")
            .map(|raw| {
                raw.split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .collect()
            })
            .unwrap_or_default();

        Ok(Self {
            host,
            port,
            database_url,
            encryption_key,
            cookie_secure,
            allow_registration,
            public_base_url,
            static_dir,
            enable_banking_app_id,
            enable_banking_private_key_path,
            enable_banking_api_url,
            enable_banking_sandbox,
            sync_interval_hours,
            consent_valid_days,
            cors_allowed_origins,
        })
    }

    pub fn enable_banking_callback_url(&self) -> String {
        format!(
            "{}/api/v1/bank-connections/callback",
            self.public_base_url.trim_end_matches('/')
        )
    }
}
