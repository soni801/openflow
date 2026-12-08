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

        Ok(Self {
            host,
            port,
            database_url,
            encryption_key,
            cookie_secure,
            allow_registration,
            public_base_url,
            static_dir,
        })
    }
}
