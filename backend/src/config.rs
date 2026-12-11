use std::{env, fmt, path::PathBuf};

use serde::{Deserialize, Serialize};
use url::Url;
use utoipa::ToSchema;

pub const INSECURE_DEV_ENCRYPTION_KEY_HEX: &str =
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PrivacyProcessorConfig {
    pub name: String,
    pub role: String,
    pub purpose: String,
    pub country: String,
    #[serde(default)]
    pub transfer_safeguard: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SmtpTlsMode {
    StartTls,
    Tls,
    None,
}

#[derive(Clone)]
pub struct SmtpConfig {
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
    pub from: String,
    pub tls_mode: SmtpTlsMode,
}

impl fmt::Debug for SmtpConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SmtpConfig")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("username", &self.username)
            .field("password", &self.password.as_ref().map(|_| "[REDACTED]"))
            .field("from", &self.from)
            .field("tls_mode", &self.tls_mode)
            .finish()
    }
}

#[derive(Clone)]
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
    /// Teller (US): application id (public), environment, and mTLS client certificate/key.
    pub teller_application_id: Option<String>,
    pub teller_environment: String,
    pub teller_cert_path: Option<PathBuf>,
    pub teller_key_path: Option<PathBuf>,
    pub sync_interval_hours: u64,
    pub consent_valid_days: i64,
    pub cors_allowed_origins: Vec<String>,
    pub enable_api_docs: bool,
    pub trust_proxy: bool,
    pub smtp: Option<SmtpConfig>,
    pub require_email_verification: bool,
    pub webhook_allow_private_ips: bool,
    pub app_env: String,
    pub privacy_operator_name: Option<String>,
    pub privacy_operator_address: Option<String>,
    pub privacy_operator_org_number: Option<String>,
    pub privacy_contact_email: Option<String>,
    pub privacy_operator_details_visibility: String,
    pub privacy_backup_retention_days: Option<u32>,
    pub audit_log_retention_days: u32,
    pub privacy_shutdown_notice_days: u32,
    pub privacy_processors: Vec<PrivacyProcessorConfig>,
    pub privacy_third_country_transfers: Option<String>,
    pub enable_banking_gdpr_role: String,
    pub privacy_policy_version: String,
    pub privacy_policy_updated_at: Option<String>,
    pub privacy_policy_markdown: Option<String>,
    pub privacy_policy_url: Option<String>,
    pub terms_version: String,
    pub terms_updated_at: Option<String>,
    pub terms_markdown: Option<String>,
    pub terms_url: Option<String>,
    pub terms_termination_notice_days: u32,
}

const MAX_LEGAL_MARKDOWN_BYTES: u64 = 256 * 1024;

fn validate_http_url(env_name: &str, raw: &str) -> Result<String, String> {
    let parsed = Url::parse(raw)
        .map_err(|e| format!("Invalid {env_name} URL '{raw}': {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(format!(
            "Invalid {env_name} URL '{raw}': must use http:// or https:// with a valid host."
        ));
    }
    Ok(raw.to_string())
}

fn load_legal_markdown_file(env_name: &str, path: &str) -> Result<String, String> {
    let meta = std::fs::metadata(path)
        .map_err(|e| format!("Failed to read {env_name} at '{path}': {e}"))?;
    if meta.len() > MAX_LEGAL_MARKDOWN_BYTES {
        return Err(format!(
            "{env_name} at '{path}' exceeds maximum size of {} bytes.",
            MAX_LEGAL_MARKDOWN_BYTES
        ));
    }
    let content = std::fs::read_to_string(path)
        .map_err(|e| format!("Failed to read {env_name} at '{path}' as UTF-8: {e}"))?;
    if content.trim().is_empty() {
        return Err(format!("{env_name} at '{path}' must not be empty."));
    }
    Ok(content)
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
            .unwrap_or(false);

        let public_base_url = env::var("PUBLIC_BASE_URL")
            .unwrap_or_else(|_| format!("http://localhost:{port}"));
        // An HTTPS public URL always needs Secure cookies (and HSTS), whatever COOKIE_SECURE says.
        let cookie_secure = cookie_secure
            || public_base_url
                .trim()
                .to_ascii_lowercase()
                .starts_with("https://");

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

        let teller_application_id = optional_non_empty_env("TELLER_APPLICATION_ID");
        let teller_environment = optional_non_empty_env("TELLER_ENVIRONMENT")
            .unwrap_or_else(|| "development".to_string())
            .to_ascii_lowercase();
        if !matches!(teller_environment.as_str(), "sandbox" | "development" | "production") {
            return Err(format!(
                "TELLER_ENVIRONMENT must be sandbox, development or production (got '{teller_environment}')"
            ));
        }
        let teller_cert_path = optional_non_empty_env("TELLER_CERT_PATH").map(PathBuf::from);
        let teller_key_path = optional_non_empty_env("TELLER_KEY_PATH").map(PathBuf::from);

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

        let enable_api_docs = env::var("ENABLE_API_DOCS")
            .map(|v| !(v.eq_ignore_ascii_case("false") || v == "0"))
            .unwrap_or(true);

        let trust_proxy = env::var("TRUST_PROXY")
            .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
            .unwrap_or(false);

        let smtp = if let Some(smtp_host) = optional_non_empty_env("SMTP_HOST") {
            let from = optional_non_empty_env("SMTP_FROM")
                .ok_or_else(|| "SMTP_FROM environment variable is required when SMTP_HOST is set".to_string())?;
            let tls_mode = match optional_non_empty_env("SMTP_TLS_MODE")
                .unwrap_or_else(|| "starttls".to_string())
                .to_ascii_lowercase()
                .as_str()
            {
                "starttls" => SmtpTlsMode::StartTls,
                "tls" | "smtps" => SmtpTlsMode::Tls,
                "none" | "plain" => SmtpTlsMode::None,
                other => {
                    return Err(format!(
                        "Invalid SMTP_TLS_MODE '{other}': expected starttls, tls, or none"
                    ));
                }
            };
            let default_port = match tls_mode {
                SmtpTlsMode::Tls => 465,
                SmtpTlsMode::StartTls | SmtpTlsMode::None => 587,
            };
            let port = match optional_non_empty_env("SMTP_PORT") {
                Some(raw) => raw
                    .parse::<u16>()
                    .map_err(|e| format!("Invalid SMTP_PORT: {e}"))?,
                None => default_port,
            };
            let username = optional_non_empty_env("SMTP_USERNAME");
            let password = optional_non_empty_env("SMTP_PASSWORD");

            Some(SmtpConfig {
                host: smtp_host,
                port,
                username,
                password,
                from,
                tls_mode,
            })
        } else {
            None
        };

        let require_email_verification = match optional_non_empty_env("REQUIRE_EMAIL_VERIFICATION") {
            Some(v) => v.eq_ignore_ascii_case("true") || v == "1",
            None => smtp.is_some(),
        };

        let webhook_allow_private_ips = env::var("WEBHOOK_ALLOW_PRIVATE_IPS")
            .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
            .unwrap_or(false);

        let app_env = optional_non_empty_env("APP_ENV")
            .or_else(|| optional_non_empty_env("NODE_ENV"))
            .unwrap_or_else(|| "development".to_string());
        let privacy_operator_name = optional_non_empty_env("PRIVACY_OPERATOR_NAME");
        let privacy_operator_address = optional_non_empty_env("PRIVACY_OPERATOR_ADDRESS");
        let privacy_operator_org_number = optional_non_empty_env("PRIVACY_OPERATOR_ORG_NUMBER");
        let privacy_contact_email = optional_non_empty_env("PRIVACY_CONTACT_EMAIL");
        let privacy_operator_details_visibility = match optional_non_empty_env(
            "PRIVACY_OPERATOR_DETAILS_VISIBILITY",
        )
        .unwrap_or_else(|| "public".to_string())
        .to_ascii_lowercase()
        .as_str()
        {
            "public" => "public".to_string(),
            "authenticated" => "authenticated".to_string(),
            other => {
                return Err(format!(
                    "Invalid PRIVACY_OPERATOR_DETAILS_VISIBILITY '{other}': expected public or authenticated"
                ));
            }
        };
        let privacy_backup_retention_days = match optional_non_empty_env("PRIVACY_BACKUP_RETENTION_DAYS") {
            Some(raw) => Some(
                raw.parse::<u32>()
                    .map_err(|e| format!("Invalid PRIVACY_BACKUP_RETENTION_DAYS: {e}"))?
                    .max(1),
            ),
            None => None,
        };
        let audit_log_retention_days = match optional_non_empty_env("AUDIT_LOG_RETENTION_DAYS") {
            Some(raw) => raw
                .parse::<u32>()
                .map_err(|e| format!("Invalid AUDIT_LOG_RETENTION_DAYS: {e}"))?
                .max(7),
            None => 365,
        };
        let privacy_shutdown_notice_days = match optional_non_empty_env("PRIVACY_SHUTDOWN_NOTICE_DAYS") {
            Some(raw) => raw
                .parse::<u32>()
                .map_err(|e| format!("Invalid PRIVACY_SHUTDOWN_NOTICE_DAYS: {e}"))?
                .max(1),
            None => 30,
        };
        let privacy_processors = match optional_non_empty_env("PRIVACY_PROCESSORS_JSON") {
            Some(raw) => serde_json::from_str::<Vec<PrivacyProcessorConfig>>(&raw)
                .map_err(|e| format!("Invalid PRIVACY_PROCESSORS_JSON: {e}"))?,
            None => Vec::new(),
        };
        let privacy_third_country_transfers =
            optional_non_empty_env("PRIVACY_THIRD_COUNTRY_TRANSFERS");
        let enable_banking_gdpr_role = match optional_non_empty_env("ENABLE_BANKING_GDPR_ROLE")
            .unwrap_or_else(|| "controller".to_string())
            .to_ascii_lowercase()
            .as_str()
        {
            "controller" => "controller".to_string(),
            "processor" => "processor".to_string(),
            other => {
                return Err(format!(
                    "Invalid ENABLE_BANKING_GDPR_ROLE '{other}': expected controller or processor"
                ));
            }
        };
        let privacy_policy_version = optional_non_empty_env("PRIVACY_POLICY_VERSION")
            .unwrap_or_else(|| "1.0".to_string());
        let privacy_policy_updated_at = optional_non_empty_env("PRIVACY_POLICY_UPDATED_AT");
        let privacy_policy_file = optional_non_empty_env("PRIVACY_POLICY_FILE");
        let privacy_policy_url_raw = optional_non_empty_env("PRIVACY_POLICY_URL");
        if privacy_policy_file.is_some() && privacy_policy_url_raw.is_some() {
            return Err("Set either PRIVACY_POLICY_FILE or PRIVACY_POLICY_URL, not both.".to_string());
        }
        let privacy_policy_markdown = privacy_policy_file
            .as_deref()
            .map(|path| load_legal_markdown_file("PRIVACY_POLICY_FILE", path))
            .transpose()?;
        let privacy_policy_url = privacy_policy_url_raw
            .as_deref()
            .map(|url| validate_http_url("PRIVACY_POLICY_URL", url))
            .transpose()?;

        let terms_version = optional_non_empty_env("TERMS_VERSION")
            .unwrap_or_else(|| "1.0".to_string());
        let terms_updated_at = optional_non_empty_env("TERMS_UPDATED_AT");
        let terms_file = optional_non_empty_env("TERMS_FILE");
        let terms_url_raw = optional_non_empty_env("TERMS_URL");
        if terms_file.is_some() && terms_url_raw.is_some() {
            return Err("Set either TERMS_FILE or TERMS_URL, not both.".to_string());
        }
        let terms_markdown = terms_file
            .as_deref()
            .map(|path| load_legal_markdown_file("TERMS_FILE", path))
            .transpose()?;
        let terms_url = terms_url_raw
            .as_deref()
            .map(|url| validate_http_url("TERMS_URL", url))
            .transpose()?;

        let terms_termination_notice_days =
            match optional_non_empty_env("TERMS_TERMINATION_NOTICE_DAYS") {
                Some(raw) => raw
                    .parse::<u32>()
                    .map_err(|e| format!("Invalid TERMS_TERMINATION_NOTICE_DAYS: {e}"))?
                    .max(1),
                None => 14,
            };

        let config = Self {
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
            teller_application_id,
            teller_environment,
            teller_cert_path,
            teller_key_path,
            sync_interval_hours,
            consent_valid_days,
            cors_allowed_origins,
            enable_api_docs,
            trust_proxy,
            smtp,
            require_email_verification,
            webhook_allow_private_ips,
            app_env,
            privacy_operator_name,
            privacy_operator_address,
            privacy_operator_org_number,
            privacy_contact_email,
            privacy_operator_details_visibility,
            privacy_backup_retention_days,
            audit_log_retention_days,
            privacy_shutdown_notice_days,
            privacy_processors,
            privacy_third_country_transfers,
            enable_banking_gdpr_role,
            privacy_policy_version,
            privacy_policy_updated_at,
            privacy_policy_markdown,
            privacy_policy_url,
            terms_version,
            terms_updated_at,
            terms_markdown,
            terms_url,
            terms_termination_notice_days,
        };
        config.validate_security()?;
        Ok(config)
    }

    pub fn is_insecure_encryption_key(&self) -> bool {
        let mut dev_key = [0u8; 32];
        if hex::decode_to_slice(INSECURE_DEV_ENCRYPTION_KEY_HEX, &mut dev_key).is_ok()
            && self.encryption_key == dev_key
        {
            return true;
        }
        let first = self.encryption_key[0];
        self.encryption_key.iter().all(|&b| b == first)
    }

    pub fn validate_security(&self) -> Result<(), String> {
        let is_https_mode = self.cookie_secure
            || self
                .public_base_url
                .trim()
                .to_ascii_lowercase()
                .starts_with("https://");

        if self.is_insecure_encryption_key() {
            if is_https_mode {
                return Err(
                    "Refusing to start with an insecure default APP_ENCRYPTION_KEY in HTTPS/production mode. Generate a unique 32-byte key (openssl rand -hex 32)."
                        .to_string(),
                );
            }
            tracing::warn!(
                "Using the insecure development APP_ENCRYPTION_KEY. Generate a unique 32-byte hex key (openssl rand -hex 32) before storing real bank connections."
            );
        }

        if is_https_mode && self.database_url.contains("openflow_dev_password") {
            return Err(
                "Refusing to start with the default development POSTGRES_PASSWORD in HTTPS/production mode. Set a unique password in DATABASE_URL / POSTGRES_PASSWORD."
                    .to_string(),
            );
        }

        if is_https_mode && self.allow_registration {
            tracing::warn!(
                "ALLOW_REGISTRATION is enabled in HTTPS/production mode. Set ALLOW_REGISTRATION=false once your user account(s) are created."
            );
        }

        if self.require_email_verification && self.smtp.is_none() {
            return Err(
                "REQUIRE_EMAIL_VERIFICATION=true requires SMTP_HOST and SMTP_FROM to be configured."
                    .to_string(),
            );
        }

        if let Some(smtp) = &self.smtp
            && smtp.username.is_some() != smtp.password.is_some()
        {
            return Err(
                "SMTP_USERNAME and SMTP_PASSWORD must either both be set or both be omitted."
                    .to_string(),
            );
        }

        if self.privacy_operator_details_visibility == "authenticated" && self.allow_registration {
            return Err(
                "PRIVACY_OPERATOR_DETAILS_VISIBILITY=authenticated requires ALLOW_REGISTRATION=false so prospective users can see the data controller before registering (GDPR Art. 13)."
                    .to_string(),
            );
        }

        let privacy_warnings = self.privacy_configuration_warnings();
        if self.app_env.eq_ignore_ascii_case("production") && !privacy_warnings.is_empty() {
            return Err(format!(
                "Refusing to start in production mode with incomplete or placeholder privacy configuration: {}",
                privacy_warnings.join(" ")
            ));
        }
        if is_https_mode {
            for warning in privacy_warnings {
                tracing::warn!(%warning, "Privacy policy configuration incomplete for production");
            }
        }

        Ok(())
    }

    pub fn has_custom_privacy_policy(&self) -> bool {
        self.privacy_policy_markdown.is_some() || self.privacy_policy_url.is_some()
    }

    pub fn privacy_configuration_warnings(&self) -> Vec<String> {
        let mut warnings = Vec::new();
        let placeholder_tokens = ["demo", "example", "placeholder", "todo", "your name"];
        let has_custom_privacy = self.has_custom_privacy_policy();

        match self.privacy_operator_name.as_deref() {
            None => {
                if !has_custom_privacy {
                    warnings.push("PRIVACY_OPERATOR_NAME is not configured.".to_string());
                }
            }
            Some(name) => {
                let lower = name.to_ascii_lowercase();
                if placeholder_tokens.iter().any(|tok| lower.contains(tok)) {
                    warnings.push("PRIVACY_OPERATOR_NAME appears to be a placeholder.".to_string());
                }
            }
        }

        if let Some(address) = self.privacy_operator_address.as_deref() {
            let lower = address.to_ascii_lowercase();
            if ["eksempel", "example", "demo", "placeholder", "todo"]
                .iter()
                .any(|tok| lower.contains(tok))
            {
                warnings.push("PRIVACY_OPERATOR_ADDRESS appears to be a placeholder.".to_string());
            }
        }

        if let Some(org) = self.privacy_operator_org_number.as_deref() {
            let digits: String = org.chars().filter(|c| c.is_ascii_digit()).collect();
            if matches!(digits.as_str(), "999999999" | "123456789" | "000000000") {
                warnings.push("PRIVACY_OPERATOR_ORG_NUMBER appears to be a placeholder.".to_string());
            }
        }

        match self.privacy_contact_email.as_deref() {
            None => {
                if !has_custom_privacy {
                    warnings.push("PRIVACY_CONTACT_EMAIL is not configured.".to_string());
                }
            }
            Some(email) => {
                let lower = email.to_ascii_lowercase();
                if lower.ends_with(".local")
                    || lower.contains("@example.")
                    || lower.contains("demo")
                    || lower.contains("placeholder")
                    || lower.contains("todo")
                    || !lower.contains('@')
                {
                    warnings.push(
                        "PRIVACY_CONTACT_EMAIL uses a placeholder or non-routable domain."
                            .to_string(),
                    );
                }
            }
        }

        for proc in &self.privacy_processors {
            let combined = format!(
                "{} {} {}",
                proc.name.to_ascii_lowercase(),
                proc.purpose.to_ascii_lowercase(),
                proc.country.to_ascii_lowercase()
            );
            if ["demo", "mailpit", "example", "placeholder", "todo"]
                .iter()
                .any(|tok| combined.contains(tok))
            {
                warnings.push(format!(
                    "PRIVACY_PROCESSORS_JSON contains placeholder processor '{}'.",
                    proc.name
                ));
            }
        }

        if let Some(transfers) = self.privacy_third_country_transfers.as_deref() {
            let lower = transfers.to_ascii_lowercase();
            if ["placeholder", "todo", "example"]
                .iter()
                .any(|tok| lower.contains(tok))
            {
                warnings.push(
                    "PRIVACY_THIRD_COUNTRY_TRANSFERS appears to contain placeholder text."
                        .to_string(),
                );
            }
        }

        if !has_custom_privacy && self.privacy_backup_retention_days.is_none() {
            warnings.push("PRIVACY_BACKUP_RETENTION_DAYS is not configured.".to_string());
        }
        warnings
    }

    pub fn allowed_origins(&self) -> Vec<String> {
        let mut origins = Vec::new();
        if let Ok(parsed) = Url::parse(self.public_base_url.trim())
            && let Some(host) = parsed.host_str()
        {
            let origin = match parsed.port() {
                Some(port) => format!("{}://{}:{}", parsed.scheme(), host, port),
                None => format!("{}://{}", parsed.scheme(), host),
            };
            origins.push(origin.to_ascii_lowercase());
        }
        for raw in &self.cors_allowed_origins {
            let normalized = raw.trim().trim_end_matches('/').to_ascii_lowercase();
            if !normalized.is_empty() && !origins.contains(&normalized) {
                origins.push(normalized);
            }
        }
        origins
    }

    pub fn enable_banking_callback_url(&self) -> String {
        format!(
            "{}/api/v1/bank-connections/callback",
            self.public_base_url.trim_end_matches('/')
        )
    }
}

impl fmt::Debug for Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Config")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("database_url", &"[REDACTED]")
            .field("encryption_key", &"[REDACTED]")
            .field("cookie_secure", &self.cookie_secure)
            .field("allow_registration", &self.allow_registration)
            .field("public_base_url", &self.public_base_url)
            .field("static_dir", &self.static_dir)
            .field("enable_banking_app_id", &self.enable_banking_app_id)
            .field(
                "enable_banking_private_key_path",
                &self.enable_banking_private_key_path,
            )
            .field("enable_banking_api_url", &self.enable_banking_api_url)
            .field("enable_banking_sandbox", &self.enable_banking_sandbox)
            .field("teller_application_id", &self.teller_application_id)
            .field("teller_environment", &self.teller_environment)
            .field("teller_cert_path", &self.teller_cert_path)
            .field("teller_key_path", &self.teller_key_path)
            .field("sync_interval_hours", &self.sync_interval_hours)
            .field("consent_valid_days", &self.consent_valid_days)
            .field("cors_allowed_origins", &self.cors_allowed_origins)
            .field("enable_api_docs", &self.enable_api_docs)
            .field("trust_proxy", &self.trust_proxy)
            .field("smtp", &self.smtp)
            .field(
                "require_email_verification",
                &self.require_email_verification,
            )
            .field("webhook_allow_private_ips", &self.webhook_allow_private_ips)
            .field("app_env", &self.app_env)
            .field("privacy_operator_name", &self.privacy_operator_name)
            .field("privacy_operator_address", &self.privacy_operator_address)
            .field("privacy_operator_org_number", &self.privacy_operator_org_number)
            .field("privacy_contact_email", &self.privacy_contact_email)
            .field("privacy_operator_details_visibility", &self.privacy_operator_details_visibility)
            .field("privacy_backup_retention_days", &self.privacy_backup_retention_days)
            .field("audit_log_retention_days", &self.audit_log_retention_days)
            .field("privacy_shutdown_notice_days", &self.privacy_shutdown_notice_days)
            .field("privacy_processors", &self.privacy_processors)
            .field("privacy_third_country_transfers", &self.privacy_third_country_transfers)
            .field("enable_banking_gdpr_role", &self.enable_banking_gdpr_role)
            .field("privacy_policy_version", &self.privacy_policy_version)
            .field("privacy_policy_updated_at", &self.privacy_policy_updated_at)
            .field(
                "privacy_policy_markdown",
                &self
                    .privacy_policy_markdown
                    .as_ref()
                    .map(|s| format!("<{} bytes>", s.len())),
            )
            .field("privacy_policy_url", &self.privacy_policy_url)
            .field("terms_version", &self.terms_version)
            .field("terms_updated_at", &self.terms_updated_at)
            .field(
                "terms_markdown",
                &self
                    .terms_markdown
                    .as_ref()
                    .map(|s| format!("<{} bytes>", s.len())),
            )
            .field("terms_url", &self.terms_url)
            .field("terms_termination_notice_days", &self.terms_termination_notice_days)
            .finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_config() -> Config {
        let mut dev_key = [0u8; 32];
        hex::decode_to_slice(INSECURE_DEV_ENCRYPTION_KEY_HEX, &mut dev_key).expect("dev key");
        Config {
            host: "0.0.0.0".to_string(),
            port: 8080,
            database_url: "postgres://openflow:openflow_dev_password@postgres:5432/openflow"
                .to_string(),
            encryption_key: dev_key,
            cookie_secure: false,
            allow_registration: true,
            public_base_url: "http://localhost:8080".to_string(),
            static_dir: PathBuf::from("./static"),
            enable_banking_app_id: None,
            enable_banking_private_key_path: None,
            enable_banking_api_url: "https://api.enablebanking.com".to_string(),
            enable_banking_sandbox: false,
            teller_application_id: None,
            teller_environment: "development".to_string(),
            teller_cert_path: None,
            teller_key_path: None,
            sync_interval_hours: 8,
            consent_valid_days: 90,
            cors_allowed_origins: vec![],
            enable_api_docs: true,
            trust_proxy: false,
            smtp: None,
            require_email_verification: false,
            webhook_allow_private_ips: false,
            app_env: "development".to_string(),
            privacy_operator_name: None,
            privacy_operator_address: None,
            privacy_operator_org_number: None,
            privacy_contact_email: None,
            privacy_operator_details_visibility: "public".to_string(),
            privacy_backup_retention_days: None,
            audit_log_retention_days: 365,
            privacy_shutdown_notice_days: 30,
            privacy_processors: Vec::new(),
            privacy_third_country_transfers: None,
            enable_banking_gdpr_role: "controller".to_string(),
            privacy_policy_version: "1.0".to_string(),
            privacy_policy_updated_at: None,
            privacy_policy_markdown: None,
            privacy_policy_url: None,
            terms_version: "1.0".to_string(),
            terms_updated_at: None,
            terms_markdown: None,
            terms_url: None,
            terms_termination_notice_days: 14,
        }
    }

    #[test]
    fn config_debug_redacts_secrets() {
        let mut cfg = sample_config();
        cfg.database_url = "postgres://user:super_secret_pw@db:5432/openflow".to_string();
        cfg.encryption_key = [0xab; 32];

        let rendered = format!("{cfg:?}");
        assert!(rendered.contains("[REDACTED]"));
        assert!(!rendered.contains("super_secret_pw"));
        assert!(!rendered.contains("171, 171"));
    }

    #[test]
    fn validate_security_rejects_dev_secrets_in_https_mode_and_allows_local_http() {
        // Local HTTP dev config is permitted (warns only)
        let local_cfg = sample_config();
        assert!(local_cfg.validate_security().is_ok());

        // HTTPS / cookie_secure with default dev key must fail
        let mut prod_dev_key = sample_config();
        prod_dev_key.cookie_secure = true;
        assert!(prod_dev_key.validate_security().is_err());

        // Strong key + dev postgres password in HTTPS mode must fail
        let mut strong_key = [0u8; 32];
        for (i, b) in strong_key.iter_mut().enumerate() {
            *b = (i as u8).wrapping_mul(7).wrapping_add(1);
        }
        let mut prod_dev_db = sample_config();
        prod_dev_db.public_base_url = "https://openflow.example.com".to_string();
        prod_dev_db.encryption_key = strong_key;
        assert!(prod_dev_db.validate_security().is_err());

        // Strong key + unique DB password in HTTPS mode passes
        let mut prod_ok = prod_dev_db;
        prod_ok.cookie_secure = true;
        prod_ok.database_url =
            "postgres://openflow:strong_unique_password@postgres:5432/openflow".to_string();
        assert!(prod_ok.validate_security().is_ok());
    }

    #[test]
    fn validate_security_checks_smtp_and_email_verification_invariants() {
        let mut cfg = sample_config();
        cfg.require_email_verification = true;
        assert!(cfg.validate_security().is_err());

        cfg.require_email_verification = false;
        cfg.smtp = Some(SmtpConfig {
            host: "smtp.example.com".to_string(),
            port: 587,
            username: Some("mailer".to_string()),
            password: None,
            from: "OpenFlow <noreply@example.com>".to_string(),
            tls_mode: SmtpTlsMode::StartTls,
        });
        assert!(cfg.validate_security().is_err());

        if let Some(smtp) = cfg.smtp.as_mut() {
            smtp.password = Some("super-secret-smtp-password".to_string());
        }
        cfg.require_email_verification = true;
        assert!(cfg.validate_security().is_ok());

        let rendered = format!("{cfg:?}");
        assert!(rendered.contains("[REDACTED]"));
        assert!(!rendered.contains("super-secret-smtp-password"));
    }

    #[test]
    fn privacy_configuration_warnings_flags_missing_and_placeholder_values() {
        let mut cfg = sample_config();
        assert_eq!(cfg.privacy_configuration_warnings().len(), 3);

        cfg.privacy_operator_name = Some("OpenFlow Demo Operator".to_string());
        cfg.privacy_operator_address = Some("Eksempelgata 12".to_string());
        cfg.privacy_operator_org_number = Some("999 999 999".to_string());
        cfg.privacy_contact_email = Some("privacy@openflow.local".to_string());
        cfg.privacy_processors = vec![PrivacyProcessorConfig {
            name: "Local Mailpit SMTP (Demo)".to_string(),
            role: "processor".to_string(),
            purpose: "email".to_string(),
            country: "Norway".to_string(),
            transfer_safeguard: None,
        }];
        assert_eq!(cfg.privacy_configuration_warnings().len(), 6);

        cfg.app_env = "production".to_string();
        assert!(cfg.validate_security().is_err());

        cfg.privacy_operator_name = Some("Ola Nordmann".to_string());
        cfg.privacy_operator_address = None;
        cfg.privacy_operator_org_number = None;
        cfg.privacy_contact_email = Some("ola@nordmann.no".to_string());
        cfg.privacy_processors.clear();
        cfg.privacy_backup_retention_days = Some(30);
        assert!(cfg.privacy_configuration_warnings().is_empty());
        assert!(cfg.validate_security().is_ok());
    }

    #[test]
    fn authenticated_operator_visibility_requires_registration_disabled() {
        let mut cfg = sample_config();
        cfg.privacy_operator_details_visibility = "authenticated".to_string();
        cfg.allow_registration = true;
        assert!(cfg.validate_security().is_err());

        cfg.allow_registration = false;
        assert!(cfg.validate_security().is_ok());
    }

    #[test]
    fn legal_url_and_file_helpers_validate_inputs() {
        assert!(validate_http_url("PRIVACY_POLICY_URL", "javascript:alert(1)").is_err());
        assert!(validate_http_url("PRIVACY_POLICY_URL", "ftp://example.com/privacy").is_err());
        assert_eq!(
            validate_http_url("PRIVACY_POLICY_URL", "https://example.com/privacy").unwrap(),
            "https://example.com/privacy"
        );

        let dir = std::env::temp_dir();
        let valid_path = dir.join(format!("openflow_legal_valid_{}.md", std::process::id()));
        let empty_path = dir.join(format!("openflow_legal_empty_{}.md", std::process::id()));
        let oversized_path = dir.join(format!("openflow_legal_big_{}.md", std::process::id()));
        let missing_path = dir.join(format!("openflow_legal_missing_{}.md", std::process::id()));

        std::fs::write(&valid_path, "# Privacy\n\nCustom policy.\n").unwrap();
        std::fs::write(&empty_path, "   \n\t ").unwrap();
        std::fs::write(&oversized_path, "a".repeat((MAX_LEGAL_MARKDOWN_BYTES as usize) + 1))
            .unwrap();

        assert_eq!(
            load_legal_markdown_file("PRIVACY_POLICY_FILE", valid_path.to_str().unwrap()).unwrap(),
            "# Privacy\n\nCustom policy.\n"
        );
        assert!(load_legal_markdown_file("PRIVACY_POLICY_FILE", empty_path.to_str().unwrap()).is_err());
        assert!(load_legal_markdown_file("PRIVACY_POLICY_FILE", oversized_path.to_str().unwrap()).is_err());
        assert!(load_legal_markdown_file("PRIVACY_POLICY_FILE", missing_path.to_str().unwrap()).is_err());

        let _ = std::fs::remove_file(valid_path);
        let _ = std::fs::remove_file(empty_path);
        let _ = std::fs::remove_file(oversized_path);
    }

    #[test]
    fn custom_privacy_policy_skips_missing_builtin_field_warnings() {
        let mut cfg = sample_config();
        cfg.app_env = "production".to_string();
        cfg.privacy_policy_url = Some("https://example.org/privacy".to_string());
        assert!(cfg.privacy_configuration_warnings().is_empty());
        assert!(cfg.validate_security().is_ok());

        cfg.privacy_policy_url = None;
        cfg.privacy_policy_markdown = Some("# Privacy\n\nCustom US policy.".to_string());
        assert!(cfg.privacy_configuration_warnings().is_empty());
        assert!(cfg.validate_security().is_ok());

        cfg.privacy_contact_email = Some("privacy@openflow.local".to_string());
        assert_eq!(cfg.privacy_configuration_warnings().len(), 1);
        assert!(cfg.validate_security().is_err());
    }
}
