use serde::{Deserialize, Serialize};
use thiserror::Error;
use utoipa::ToSchema;

use crate::error::AppError;

#[derive(Debug, Error)]
pub enum EnableBankingError {
    #[error("Bank session expired: {0}")]
    ExpiredSession(String),

    #[error("Rate limited by bank API: {message}")]
    RateLimited {
        retry_after_secs: Option<u64>,
        message: String,
    },

    #[error("Enable Banking API error ({status}): {message}")]
    ApiError {
        status: u16,
        code: Option<String>,
        message: String,
    },

    #[error("Network error communicating with Enable Banking: {0}")]
    Network(String),

    #[error("JWT signing error: {0}")]
    Jwt(String),
}

impl From<EnableBankingError> for AppError {
    fn from(err: EnableBankingError) -> Self {
        match err {
            EnableBankingError::ExpiredSession(msg) => {
                AppError::Unauthorized // or BadGateway? Reconnect needed; 401/400/502
                    .into_with_detail_if_needed(msg)
            }
            EnableBankingError::RateLimited { message, .. } => AppError::TooManyRequests(message),
            EnableBankingError::ApiError { status, message, .. } => {
                if status == 400 || status == 422 {
                    AppError::BadRequest(message)
                } else {
                    AppError::BadGateway(message)
                }
            }
            EnableBankingError::Network(msg) => AppError::BadGateway(msg),
            EnableBankingError::Jwt(msg) => AppError::Internal(msg),
        }
    }
}

trait UnauthorizedHelper {
    fn into_with_detail_if_needed(self, msg: String) -> AppError;
}

impl UnauthorizedHelper for AppError {
    fn into_with_detail_if_needed(self, msg: String) -> AppError {
        AppError::BadGateway(format!("Bank session expired ({msg}). Please reconnect your bank."))
    }
}

#[derive(Debug, Deserialize)]
pub struct ApplicationInfo {
    pub environment: String,
    pub redirect_urls: Vec<String>,
}

impl ApplicationInfo {
    pub fn is_sandbox(&self) -> bool {
        self.environment.eq_ignore_ascii_case("sandbox")
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct AspspInfo {
    pub name: String,
    pub country: String,
    #[serde(default)]
    pub logo: Option<String>,
    #[serde(default)]
    pub bic: Option<String>,
    #[serde(default, alias = "psuTypes")]
    pub psu_types: Vec<String>,
    #[serde(default, alias = "maximumConsentValidity")]
    pub maximum_consent_validity: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AspspsResponse {
    #[serde(default)]
    pub aspsps: Vec<AspspInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AuthRequest {
    pub access: AuthAccess,
    pub aspsp: AuthAspsp,
    pub state: String,
    pub redirect_url: String,
    pub psu_type: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AuthAccess {
    pub balances: bool,
    pub transactions: bool,
    pub valid_until: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AuthAspsp {
    pub name: String,
    pub country: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AuthResponse {
    pub url: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CreateSessionRequest {
    pub code: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SessionResponse {
    pub session_id: String,
    #[serde(default)]
    pub accounts: Vec<EbAccount>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EbAccount {
    pub uid: String,
    #[serde(default, alias = "accountId")]
    pub account_id: Option<EbAccountId>,
    #[serde(default, alias = "allAccountIds")]
    pub all_account_ids: Vec<EbOtherAccountId>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub product: Option<String>,
    #[serde(default, alias = "cashAccountType")]
    pub cash_account_type: Option<String>,
    #[serde(default)]
    pub currency: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EbAccountId {
    #[serde(default)]
    pub iban: Option<String>,
    #[serde(default)]
    pub other: Option<EbOtherAccountId>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EbOtherAccountId {
    #[serde(default)]
    pub identification: Option<String>,
    #[serde(default, alias = "schemeName")]
    pub scheme_name: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BalancesResponse {
    #[serde(default)]
    pub balances: Vec<EbBalance>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EbBalance {
    #[serde(alias = "balanceAmount")]
    pub balance_amount: EbAmount,
    #[serde(default, alias = "balanceType")]
    pub balance_type: Option<String>,
    #[serde(default, alias = "creditDebitIndicator")]
    pub credit_debit_indicator: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EbAmount {
    pub amount: String,
    pub currency: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TransactionsPage {
    #[serde(default)]
    pub transactions: Vec<serde_json::Value>,
    #[serde(default, alias = "continuationKey")]
    pub continuation_key: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct PsuHeaders {
    pub ip_address: Option<String>,
    pub user_agent: Option<String>,
}
