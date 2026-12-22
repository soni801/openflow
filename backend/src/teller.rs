//! Teller (https://teller.io) integration for US banks.
//!
//! The browser runs Teller Connect and hands us an enrollment access token. Every API call
//! authenticates with that token (HTTP Basic username, empty password) *and* this
//! application's mTLS client certificate (required outside the sandbox), so a token is
//! useless to anyone without the certificate.

use std::{collections::HashMap, fs, time::Duration};

use chrono::{NaiveDate, Utc};
use reqwest::{Client, Identity, StatusCode, redirect::Policy};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::Value;
use uuid::Uuid;

use crate::{
    config::Config,
    crypto::sha256_hex,
    enable_banking::{NormalizedTransaction, normalizer::parse_amount_to_minor},
    error::AppError,
};

pub const PROVIDER: &str = "teller";
const API_BASE: &str = "https://api.teller.io";
const PAGE_SIZE: usize = 250;
const MAX_PAGES: usize = 40;

#[derive(Debug)]
pub enum TellerError {
    /// Enrollment disconnected (404 `enrollment.disconnected*`) or token revoked (403).
    Disconnected(String),
    RateLimited(String),
    /// 410 `account.closed`.
    AccountClosed,
    Other(AppError),
}

impl TellerError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Disconnected(_) => "EXPIRED_SESSION",
            Self::RateLimited(_) => "RATE_LIMITED",
            Self::AccountClosed => "ACCOUNT_CLOSED",
            Self::Other(_) => "TELLER_ERROR",
        }
    }
}

impl From<TellerError> for AppError {
    fn from(err: TellerError) -> Self {
        match err {
            TellerError::Disconnected(m) => AppError::BadGateway(m),
            TellerError::RateLimited(m) => AppError::TooManyRequests(m),
            TellerError::AccountClosed => AppError::BadGateway("The bank account is closed.".to_string()),
            TellerError::Other(e) => e,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct TellerInstitution {
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TellerAccount {
    pub id: String,
    #[serde(default)]
    pub enrollment_id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default, rename = "type")]
    pub account_type: Option<String>,
    #[serde(default)]
    pub subtype: Option<String>,
    #[serde(default)]
    pub currency: Option<String>,
    #[serde(default)]
    pub last_four: Option<String>,
    #[serde(default)]
    pub institution: Option<TellerInstitution>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub links: HashMap<String, Value>,
}

impl TellerAccount {
    pub fn is_credit(&self) -> bool {
        self.account_type.as_deref() == Some("credit")
    }
    pub fn is_open(&self) -> bool {
        self.status.as_deref().is_none_or(|s| s == "open")
    }
    pub fn has_link(&self, name: &str) -> bool {
        self.links.get(name).is_some_and(|v| !v.is_null())
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct TellerBalances {
    #[serde(default)]
    pub ledger: Option<String>,
    #[serde(default)]
    pub available: Option<String>,
}

pub struct FetchedTransactions {
    pub items: Vec<Value>,
    /// False when paging stopped before the end of the period.
    pub is_complete: bool,
}

#[derive(Debug, Deserialize)]
struct ErrorBody {
    error: Option<ErrorInner>,
}
#[derive(Debug, Deserialize)]
struct ErrorInner {
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

#[derive(Clone)]
pub struct TellerClient {
    http: Client,
    pub application_id: String,
    pub environment: String,
}

impl TellerClient {
    /// `Ok(None)` when Teller is not configured.
    pub fn from_config(cfg: &Config) -> Result<Option<Self>, String> {
        let Some(application_id) = cfg.teller_application_id.clone() else {
            return Ok(None);
        };
        let mut builder = Client::builder()
            .timeout(Duration::from_secs(90))
            .redirect(Policy::none())
            .user_agent("OpenFlow-Teller/1.0");

        match (&cfg.teller_cert_path, &cfg.teller_key_path) {
            (Some(cert), Some(key)) => {
                let mut pem = fs::read(cert)
                    .map_err(|e| format!("Cannot read TELLER_CERT_PATH {}: {e}", cert.display()))?;
                pem.push(b'\n');
                pem.extend(
                    fs::read(key)
                        .map_err(|e| format!("Cannot read TELLER_KEY_PATH {}: {e}", key.display()))?,
                );
                let identity = Identity::from_pem(&pem)
                    .map_err(|e| format!("Invalid Teller certificate/key: {e}"))?;
                builder = builder.identity(identity);
            }
            (None, None) if cfg.teller_environment == "sandbox" => {}
            _ => {
                return Err(format!(
                    "Teller environment '{}' requires both TELLER_CERT_PATH and TELLER_KEY_PATH",
                    cfg.teller_environment
                ));
            }
        }

        let http = builder
            .build()
            .map_err(|e| format!("Failed to build Teller HTTP client: {e}"))?;
        Ok(Some(Self {
            http,
            application_id,
            environment: cfg.teller_environment.clone(),
        }))
    }

    async fn get<T: DeserializeOwned>(
        &self,
        token: &str,
        path: &str,
        query: &[(&str, String)],
    ) -> Result<T, TellerError> {
        let mut attempt = 0;
        loop {
            attempt += 1;
            let resp = self
                .http
                .get(format!("{API_BASE}{path}"))
                .basic_auth(token, Some(""))
                .query(query)
                .send()
                .await
                .map_err(|e| {
                    let what = if e.is_timeout() { "request timed out" } else if e.is_connect() { "could not connect" } else { "request failed" };
                    TellerError::Other(AppError::BadGateway(format!("Could not reach Teller: {what}")))
                })?;

            let status = resp.status();
            if status.is_success() {
                return resp.json::<T>().await.map_err(|e| {
                    TellerError::Other(AppError::BadGateway(format!("Unexpected Teller response: {e}")))
                });
            }

            let body: Option<ErrorBody> = resp.json().await.ok();
            let (code, message) = body
                .and_then(|b| b.error)
                .map(|e| (e.code.unwrap_or_default(), e.message.unwrap_or_default()))
                .unwrap_or_default();

            // Teller suggests retrying first-time transaction fetches that time out upstream.
            if (status == StatusCode::BAD_GATEWAY || status == StatusCode::GATEWAY_TIMEOUT) && attempt < 3 {
                tokio::time::sleep(Duration::from_secs(3 * attempt)).await;
                continue;
            }

            return Err(match status {
                StatusCode::NOT_FOUND if code.starts_with("enrollment.disconnected") => {
                    TellerError::Disconnected(format!(
                        "Bank login needs attention ({}). Click Reconnect to fix it.",
                        friendly_disconnect(&code)
                    ))
                }
                StatusCode::FORBIDDEN => TellerError::Disconnected(
                    "Teller access token is invalid or revoked. Click Reconnect.".to_string(),
                ),
                StatusCode::GONE => TellerError::AccountClosed,
                StatusCode::TOO_MANY_REQUESTS => {
                    TellerError::RateLimited("Teller rate limit reached; will retry later.".to_string())
                }
                StatusCode::BAD_REQUEST if message.to_ascii_lowercase().contains("certificate") => {
                    TellerError::Other(AppError::ServiceUnavailable(
                        "Teller rejected the client certificate. Check TELLER_CERT_PATH / TELLER_KEY_PATH.".to_string(),
                    ))
                }
                s => TellerError::Other(AppError::BadGateway(format!(
                    "Teller returned HTTP {}{}",
                    s.as_u16(),
                    if code.is_empty() { String::new() } else { format!(" ({code})") }
                ))),
            });
        }
    }

    pub async fn list_accounts(&self, token: &str) -> Result<Vec<TellerAccount>, TellerError> {
        self.get(token, "/accounts", &[]).await
    }

    pub async fn get_balances(&self, token: &str, account_id: &str) -> Result<TellerBalances, TellerError> {
        self.get(token, &format!("/accounts/{}/balances", urlencode(account_id)), &[]).await
    }

    pub async fn list_transactions(
        &self,
        token: &str,
        account_id: &str,
        start: NaiveDate,
        end: NaiveDate,
    ) -> Result<FetchedTransactions, TellerError> {
        let path = format!("/accounts/{}/transactions", urlencode(account_id));
        let mut all = Vec::new();
        let mut from_id: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let mut q = vec![
                ("start_date", start.format("%Y-%m-%d").to_string()),
                ("end_date", end.format("%Y-%m-%d").to_string()),
                ("count", PAGE_SIZE.to_string()),
            ];
            if let Some(ref id) = from_id {
                q.push(("from_id", id.clone()));
            }
            let page: Vec<Value> = self.get(token, &path, &q).await?;
            let len = page.len();
            from_id = page.last().and_then(|t| t.get("id")).and_then(Value::as_str).map(ToString::to_string);
            all.extend(page);
            if len < PAGE_SIZE {
                return Ok(FetchedTransactions { items: all, is_complete: true });
            }
            if from_id.is_none() {
                break;
            }
        }
        Ok(FetchedTransactions { items: all, is_complete: false })
    }
}

fn urlencode(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

fn friendly_disconnect(code: &str) -> &'static str {
    match code.trim_start_matches("enrollment.disconnected").trim_start_matches('.') {
        "credentials_invalid" => "bank password changed",
        "account_locked" => "account locked at the bank",
        "enrollment_inactive" => "connection inactive",
        "user_action.mfa_required" => "multi-factor login required",
        "user_action.captcha_required" => "captcha required",
        "user_action.web_login_required" => "log in on the bank's website first",
        "user_action.contact_information_required" => "bank needs updated contact info",
        "user_action.insufficient_permissions" => "insufficient permissions",
        _ => "disconnected",
    }
}

pub fn account_type(acc: &TellerAccount) -> &'static str {
    if acc.is_credit() {
        return "credit_card";
    }
    match acc.subtype.as_deref() {
        Some("savings" | "money_market" | "certificate_of_deposit" | "treasury") => "savings",
        _ => "checking",
    }
}

pub fn account_display_name(acc: &TellerAccount) -> String {
    let name = acc.name.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("Account");
    let mut label = match acc.institution.as_ref().and_then(|i| i.name.as_deref()).map(str::trim) {
        Some(inst) if !inst.is_empty() && !name.to_ascii_lowercase().contains(&inst.to_ascii_lowercase()) => {
            format!("{inst} – {name}")
        }
        _ => name.to_string(),
    };
    if let Some(l4) = acc.last_four.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        label.push_str(&format!(" ••{l4}"));
    }
    label
}

pub fn normalize_currency(raw: Option<&str>) -> String {
    raw.map(|c| c.trim().to_ascii_uppercase())
        .filter(|c| c.len() == 3 && c.chars().all(|ch| ch.is_ascii_alphabetic()))
        .unwrap_or_else(|| "USD".to_string())
}

/// Teller reports credit-card amounts and balances as positive when they add to the debt.
/// OpenFlow models money out / amount owed as negative, so credit values are negated.
fn sign_for(is_credit: bool) -> i64 {
    if is_credit { -1 } else { 1 }
}

pub fn balances_minor(bal: &TellerBalances, currency: &str, is_credit: bool) -> Option<(i64, i64)> {
    let parse = |s: Option<&str>| s.and_then(|v| parse_amount_to_minor(v.trim(), currency).ok());
    let ledger = parse(bal.ledger.as_deref());
    let available = parse(bal.available.as_deref());
    let booked = ledger.or(available)?;
    let s = sign_for(is_credit);
    // For credit cards "available" is remaining credit, not a balance: mirror the ledger.
    let avail = if is_credit { booked } else { available.unwrap_or(booked) };
    Some((booked * s, avail * s))
}

fn str_at(v: &Value, path: &[&str]) -> Option<String> {
    let mut cur = v;
    for key in path {
        cur = cur.get(*key)?;
    }
    cur.as_str().map(str::trim).filter(|s| !s.is_empty()).map(ToString::to_string)
}

pub fn normalize_transactions(
    account_id: Uuid,
    currency: &str,
    is_credit: bool,
    raw_items: &[Value],
) -> Vec<NormalizedTransaction> {
    let mut seen_fp: HashMap<String, usize> = HashMap::new();
    let mut out = Vec::with_capacity(raw_items.len());
    let sign = sign_for(is_credit);

    for raw in raw_items {
        let Some(id) = str_at(raw, &["id"]) else { continue };
        let Some(amount_str) = str_at(raw, &["amount"]) else { continue };
        let amount_minor = match parse_amount_to_minor(&amount_str, currency) {
            Ok(m) => m * sign,
            Err(err) => {
                tracing::warn!(%account_id, error = %err, "Skipping unparseable Teller amount");
                continue;
            }
        };
        let status = if str_at(raw, &["status"]).as_deref() == Some("pending") { "pending" } else { "booked" };
        let booking_date = str_at(raw, &["date"])
            .and_then(|d| NaiveDate::parse_from_str(&d, "%Y-%m-%d").ok())
            .unwrap_or_else(|| Utc::now().date_naive());

        let description = str_at(raw, &["description"]);
        let counterparty = str_at(raw, &["details", "counterparty", "name"]);
        let merchant_raw = counterparty.or_else(|| description.clone());
        let merchant_normalized = merchant_raw
            .as_deref()
            .and_then(crate::services::categorization::normalize_merchant);

        let base_fp = format!(
            "{}|{}|{}|{}|{}|{}",
            account_id,
            booking_date.format("%Y-%m-%d"),
            amount_minor,
            currency,
            merchant_normalized.as_deref().unwrap_or(""),
            description.as_deref().unwrap_or("")
        );
        let n = seen_fp.entry(base_fp.clone()).or_insert(0);
        let fingerprint_hash = if *n == 0 { sha256_hex(&base_fp) } else { sha256_hex(&format!("{base_fp}#{n}")) };
        *n += 1;

        out.push(NormalizedTransaction {
            // Unique within the account, so it identifies the transaction in later fetches
            entry_reference: Some(id.clone()),
            external_transaction_id: Some(id),
            fingerprint_hash,
            status,
            booking_date,
            value_date: None,
            amount_minor,
            currency: currency.to_string(),
            original_amount_minor: None,
            original_currency: None,
            merchant_raw,
            merchant_normalized,
            counterparty_iban: None,
            remittance_info: description,
            mcc: None,
            kind: if amount_minor < 0 { "expense" } else { "income" },
            raw_payload: raw.clone(),
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn acct(kind: &str, subtype: &str) -> TellerAccount {
        serde_json::from_value(json!({
            "id": "acc_1", "enrollment_id": "enr_1", "name": "Platinum Card",
            "type": kind, "subtype": subtype, "currency": "USD", "last_four": "7890",
            "institution": {"id": "chase", "name": "Chase"}, "status": "open",
            "links": {"self": "x", "balances": "x", "transactions": "x"}
        }))
        .unwrap()
    }

    #[test]
    fn maps_accounts() {
        let a = acct("credit", "credit_card");
        assert!(a.is_credit() && a.is_open() && a.has_link("transactions") && !a.has_link("details"));
        assert_eq!(account_type(&a), "credit_card");
        assert_eq!(account_display_name(&a), "Chase – Platinum Card ••7890");
        assert_eq!(account_type(&acct("depository", "money_market")), "savings");
        assert_eq!(account_type(&acct("depository", "checking")), "checking");
    }

    #[test]
    fn credit_amounts_and_balances_are_negated() {
        let txs = vec![
            json!({"id": "txn_1", "amount": "42.47", "date": "2026-12-01", "description": "ATM Withdrawal", "status": "posted",
                   "details": {"counterparty": {"name": "ATM"}}}),
            json!({"id": "txn_2", "amount": "-100.00", "date": "2026-12-02", "description": "Payment Thank You", "status": "pending"}),
        ];
        let credit = normalize_transactions(Uuid::nil(), "USD", true, &txs);
        assert_eq!(credit[0].amount_minor, -4247);
        assert_eq!(credit[0].kind, "expense");
        assert_eq!(credit[0].entry_reference.as_deref(), Some("txn_1"));
        assert_eq!(credit[0].merchant_raw.as_deref(), Some("ATM"));
        assert_eq!(credit[1].amount_minor, 10000);
        assert_eq!(credit[1].status, "pending");

        let checking = normalize_transactions(Uuid::nil(), "USD", false, &txs);
        assert_eq!(checking[0].amount_minor, 4247);
        assert_eq!(checking[1].amount_minor, -10000);

        let bal = TellerBalances { ledger: Some("500.25".into()), available: Some("4499.75".into()) };
        assert_eq!(balances_minor(&bal, "USD", true), Some((-50025, -50025)));
        assert_eq!(balances_minor(&bal, "USD", false), Some((50025, 449975)));
    }
}
