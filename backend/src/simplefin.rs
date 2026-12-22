//! SimpleFIN Bridge integration (US/Canada bank data via https://beta-bridge.simplefin.org).
//!
//! Flow: the user creates a one-time *setup token* at SimpleFIN Bridge. It is the base64 of a
//! claim URL; POSTing to it returns a long-lived *access URL* (`https://user:pass@host/path`)
//! that we store encrypted (in `bank_connections.session_id_encrypted`) and use for
//! `GET {access}/accounts` with HTTP Basic auth.

use std::{collections::HashMap, sync::Arc, time::Duration};

use base64::{Engine, engine::general_purpose};
use chrono::{DateTime, NaiveDate, Utc};
use reqwest::{Client, StatusCode, redirect::Policy};
use serde::Deserialize;
use serde_json::Value;
use url::Url;
use uuid::Uuid;

use crate::{
    crypto::sha256_hex,
    enable_banking::{NormalizedTransaction, normalizer::parse_amount_to_minor},
    error::AppError,
    services::webhooks::SsrfSafeResolver,
};

pub const PROVIDER: &str = "simplefin";
const MAX_RESPONSE_BYTES: usize = 32 * 1024 * 1024;
/// The claim endpoint returns only the access URL as plain text.
const MAX_CLAIM_RESPONSE_BYTES: usize = 16 * 1024;

#[derive(Debug)]
pub enum SimplefinError {
    /// Access was revoked or the token is invalid (HTTP 403): user must reconnect.
    AccessRevoked(String),
    /// SimpleFIN subscription is unpaid (HTTP 402).
    PaymentRequired(String),
    Other(AppError),
}

impl SimplefinError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::AccessRevoked(_) => "EXPIRED_SESSION",
            Self::PaymentRequired(_) => "PAYMENT_REQUIRED",
            Self::Other(_) => "SIMPLEFIN_ERROR",
        }
    }
}

impl From<SimplefinError> for AppError {
    fn from(err: SimplefinError) -> Self {
        match err {
            SimplefinError::AccessRevoked(m) | SimplefinError::PaymentRequired(m) => {
                AppError::BadGateway(m)
            }
            SimplefinError::Other(e) => e,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct SfOrg {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub domain: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SfAccount {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub currency: Option<String>,
    #[serde(default)]
    pub balance: Option<String>,
    #[serde(default, rename = "available-balance")]
    pub available_balance: Option<String>,
    #[serde(default)]
    pub org: Option<SfOrg>,
    #[serde(default)]
    pub transactions: Vec<Value>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SfAccountSet {
    #[serde(default)]
    pub errors: Vec<String>,
    #[serde(default)]
    pub accounts: Vec<SfAccount>,
}

fn http_client() -> Result<Client, AppError> {
    Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(120))
        .no_proxy()
        .dns_resolver(Arc::new(SsrfSafeResolver))
        .user_agent("OpenFlow-SimpleFIN/1.0")
        .build()
        .map_err(|e| AppError::Internal(format!("Failed to build HTTP client: {e}")))
}

/// Only https URLs to public hosts are allowed (the URL comes from user input).
fn validate_remote_url(raw: &str, what: &str) -> Result<Url, AppError> {
    let url = Url::parse(raw.trim())
        .map_err(|_| AppError::BadRequest(format!("The SimpleFIN {what} is not a valid URL.")))?;
    if url.scheme() != "https" {
        return Err(AppError::BadRequest(format!("The SimpleFIN {what} must use https://.")));
    }
    let host = url
        .host_str()
        .ok_or_else(|| AppError::BadRequest(format!("The SimpleFIN {what} has no host.")))?
        .to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") || host.ends_with(".internal") {
        return Err(AppError::BadRequest(format!("The SimpleFIN {what} points to a local host.")));
    }
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<std::net::IpAddr>()
        && crate::services::webhooks::is_blocked_ip(ip)
    {
        return Err(AppError::BadRequest(format!("The SimpleFIN {what} points to a private address.")));
    }
    Ok(url)
}

/// Decodes a setup token (base64 of the claim URL) and exchanges it for an access URL.
pub async fn claim_setup_token(setup_token: &str) -> Result<String, AppError> {
    let cleaned: String = setup_token.chars().filter(|c| !c.is_whitespace()).collect();
    if cleaned.is_empty() {
        return Err(AppError::BadRequest("A SimpleFIN setup token is required.".to_string()));
    }
    let decoded = general_purpose::STANDARD
        .decode(&cleaned)
        .or_else(|_| general_purpose::URL_SAFE.decode(&cleaned))
        .or_else(|_| general_purpose::STANDARD_NO_PAD.decode(cleaned.trim_end_matches('=')))
        .map_err(|_| AppError::BadRequest("That does not look like a SimpleFIN setup token (expected base64).".to_string()))?;
    let claim_url = String::from_utf8(decoded)
        .map_err(|_| AppError::BadRequest("That does not look like a SimpleFIN setup token.".to_string()))?;
    let claim_url = validate_remote_url(&claim_url, "setup token")?;

    let resp = http_client()?
        .post(claim_url)
        .header(reqwest::header::CONTENT_LENGTH, "0")
        .send()
        .await
        .map_err(|e| AppError::BadGateway(format!("Could not reach SimpleFIN: {}", describe(&e))))?;

    let status = resp.status();
    if status == StatusCode::FORBIDDEN {
        return Err(AppError::BadRequest(
            "SimpleFIN rejected this setup token. Setup tokens work only once: create a new one at SimpleFIN Bridge and try again.".to_string(),
        ));
    }
    if !status.is_success() {
        return Err(AppError::BadGateway(format!("SimpleFIN returned HTTP {} when claiming the setup token.", status.as_u16())));
    }
    let body = read_body_limited(resp, MAX_CLAIM_RESPONSE_BYTES)
        .await
        .map_err(|e| AppError::BadGateway(e.message()))?;
    let body = String::from_utf8(body)
        .map_err(|_| AppError::BadGateway("SimpleFIN returned an access URL that is not valid text.".to_string()))?;
    let access = body.trim().to_string();
    let parsed = validate_remote_url(&access, "access URL")?;
    if parsed.username().is_empty() {
        return Err(AppError::BadGateway("SimpleFIN returned an access URL without credentials.".to_string()));
    }
    Ok(access)
}

enum BodyReadError {
    TooLarge,
    Read(&'static str),
}

impl BodyReadError {
    fn message(&self) -> String {
        match self {
            Self::TooLarge => "SimpleFIN response too large.".to_string(),
            Self::Read(why) => format!("Could not read SimpleFIN response: {why}"),
        }
    }
}

/// Reads a response body chunk by chunk and stops as soon as it exceeds `limit`, so a hostile
/// or broken server cannot make us buffer an unbounded body in memory.
async fn read_body_limited(mut resp: reqwest::Response, limit: usize) -> Result<Vec<u8>, BodyReadError> {
    if resp.content_length().is_some_and(|len| len > limit as u64) {
        return Err(BodyReadError::TooLarge);
    }
    let mut body = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| BodyReadError::Read(describe(&e)))? {
        if body.len() + chunk.len() > limit {
            return Err(BodyReadError::TooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn describe(err: &reqwest::Error) -> &'static str {
    if err.is_timeout() {
        "request timed out"
    } else if err.is_connect() {
        "could not connect"
    } else {
        "request failed"
    }
}

/// Fetches all accounts (with transactions since `start`, including pending ones).
pub async fn fetch_accounts(
    access_url: &str,
    start: DateTime<Utc>,
) -> Result<SfAccountSet, SimplefinError> {
    let parsed = validate_remote_url(access_url, "access URL").map_err(SimplefinError::Other)?;
    let username = urlencoding_decode(parsed.username());
    let password = parsed.password().map(urlencoding_decode).unwrap_or_default();

    let mut url = parsed.clone();
    let _ = url.set_username("");
    let _ = url.set_password(None);
    let path = format!("{}/accounts", url.path().trim_end_matches('/'));
    url.set_path(&path);
    url.query_pairs_mut()
        .clear()
        .append_pair("start-date", &start.timestamp().to_string())
        .append_pair("pending", "1");

    let resp = http_client()
        .map_err(SimplefinError::Other)?
        .get(url)
        .basic_auth(username, Some(password))
        .send()
        .await
        .map_err(|e| SimplefinError::Other(AppError::BadGateway(format!("Could not reach SimpleFIN: {}", describe(&e)))))?;

    match resp.status() {
        StatusCode::FORBIDDEN => {
            return Err(SimplefinError::AccessRevoked(
                "SimpleFIN access was revoked or is invalid. Reconnect with a new setup token.".to_string(),
            ));
        }
        StatusCode::PAYMENT_REQUIRED => {
            return Err(SimplefinError::PaymentRequired(
                "SimpleFIN Bridge reports the subscription needs payment.".to_string(),
            ));
        }
        s if !s.is_success() => {
            return Err(SimplefinError::Other(AppError::BadGateway(format!(
                "SimpleFIN returned HTTP {}.",
                s.as_u16()
            ))));
        }
        _ => {}
    }

    let bytes = read_body_limited(resp, MAX_RESPONSE_BYTES)
        .await
        .map_err(|e| SimplefinError::Other(AppError::BadGateway(e.message())))?;
    serde_json::from_slice::<SfAccountSet>(&bytes).map_err(|e| {
        SimplefinError::Other(AppError::BadGateway(format!("Unexpected SimpleFIN response: {e}")))
    })
}

fn urlencoding_decode(s: &str) -> String {
    url::form_urlencoded::parse(format!("x={s}").as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| s.to_string())
}

/// SimpleFIN currency is an ISO 4217 code, or a URL for custom currencies.
pub fn normalize_currency(raw: Option<&str>) -> String {
    raw.map(|c| c.trim().to_ascii_uppercase())
        .filter(|c| c.len() == 3 && c.chars().all(|ch| ch.is_ascii_alphabetic()))
        .unwrap_or_else(|| "USD".to_string())
}

pub fn guess_account_type(name: &str) -> &'static str {
    let n = name.to_ascii_lowercase();
    if ["credit", "card", "visa", "mastercard", "amex", "discover"].iter().any(|k| n.contains(k)) {
        "credit_card"
    } else if ["saving", "money market", "cd "].iter().any(|k| n.contains(k)) {
        "savings"
    } else {
        "checking"
    }
}

pub fn account_display_name(acc: &SfAccount) -> String {
    let name = acc.name.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("Account");
    match acc.org.as_ref().and_then(|o| o.name.as_deref().or(o.domain.as_deref())).map(str::trim) {
        Some(org) if !org.is_empty() && !name.to_ascii_lowercase().contains(&org.to_ascii_lowercase()) => {
            format!("{org} – {name}")
        }
        _ => name.to_string(),
    }
}

/// Parses a balance string into minor units; returns None if missing/unparseable.
pub fn balance_minor(raw: Option<&str>, currency: &str) -> Option<i64> {
    raw.and_then(|s| parse_amount_to_minor(s.trim(), currency).ok())
}

fn unix_to_date(v: Option<&Value>) -> Option<NaiveDate> {
    let ts = v.and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))?;
    if ts <= 0 {
        return None;
    }
    DateTime::from_timestamp(ts, 0).map(|d| d.date_naive())
}

fn str_field(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

pub fn normalize_transactions(account_id: Uuid, currency: &str, raw_items: &[Value]) -> Vec<NormalizedTransaction> {
    let mut seen_fp: HashMap<String, usize> = HashMap::new();
    let mut out = Vec::with_capacity(raw_items.len());

    for raw in raw_items {
        let Some(id) = str_field(raw, "id") else {
            tracing::warn!(%account_id, "Skipping SimpleFIN transaction without id");
            continue;
        };
        let amount_str = match raw.get("amount") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Number(n)) => n.to_string(),
            _ => {
                tracing::warn!(%account_id, "Skipping SimpleFIN transaction without amount");
                continue;
            }
        };
        let amount_minor = match parse_amount_to_minor(amount_str.trim(), currency) {
            Ok(m) => m,
            Err(err) => {
                tracing::warn!(%account_id, error = %err, "Skipping unparseable SimpleFIN amount");
                continue;
            }
        };

        let posted = unix_to_date(raw.get("posted"));
        let transacted = unix_to_date(raw.get("transacted_at"));
        let is_pending = raw.get("pending").and_then(Value::as_bool).unwrap_or(false) || posted.is_none();
        let status = if is_pending { "pending" } else { "booked" };
        let booking_date = posted.or(transacted).unwrap_or_else(|| Utc::now().date_naive());
        let value_date = transacted;

        let description = str_field(raw, "description");
        let payee = str_field(raw, "payee");
        let memo = str_field(raw, "memo");

        let merchant_raw = payee.clone().or_else(|| description.clone());
        let merchant_normalized = merchant_raw
            .as_deref()
            .and_then(crate::services::categorization::normalize_merchant);
        let remittance_info = match (description.as_deref(), memo.as_deref()) {
            (Some(d), Some(m)) if d != m => Some(format!("{d} — {m}")),
            (Some(d), _) => Some(d.to_string()),
            (None, Some(m)) => Some(m.to_string()),
            (None, None) => None,
        };

        let base_fp = format!(
            "{}|{}|{}|{}|{}|{}",
            account_id,
            booking_date.format("%Y-%m-%d"),
            amount_minor,
            currency,
            merchant_normalized.as_deref().unwrap_or(""),
            remittance_info.as_deref().unwrap_or("")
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
            value_date,
            amount_minor,
            currency: currency.to_string(),
            original_amount_minor: None,
            original_currency: None,
            merchant_raw,
            merchant_normalized,
            counterparty_iban: None,
            remittance_info,
            mcc: str_field(raw, "mcc"),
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

    #[test]
    fn parses_account_set_and_normalizes_transactions() {
        let body = json!({
            "errors": ["Connection to Chase may need attention"],
            "accounts": [{
                "org": {"domain": "chase.com", "name": "Chase"},
                "id": "ACT-1",
                "name": "Total Checking",
                "currency": "USD",
                "balance": "1234.56",
                "available-balance": "1200.00",
                "balance-date": 1765400000,
                "transactions": [
                    {"id": "T1", "posted": 1765300000, "amount": "-12.34", "description": "STARBUCKS #123", "payee": "Starbucks"},
                    {"id": "T2", "posted": 0, "amount": "-5.00", "description": "PENDING THING", "pending": true},
                    {"id": "T3", "posted": 1765300000, "amount": "2500.00", "description": "PAYROLL"}
                ]
            }]
        });
        let set: SfAccountSet = serde_json::from_value(body).unwrap();
        assert_eq!(set.errors.len(), 1);
        let acc = &set.accounts[0];
        assert_eq!(account_display_name(acc), "Chase – Total Checking");
        assert_eq!(balance_minor(acc.balance.as_deref(), "USD"), Some(123456));
        assert_eq!(balance_minor(acc.available_balance.as_deref(), "USD"), Some(120000));

        let txs = normalize_transactions(Uuid::nil(), "USD", &acc.transactions);
        assert_eq!(txs.len(), 3);
        assert_eq!(txs[0].amount_minor, -1234);
        assert_eq!(txs[0].status, "booked");
        assert_eq!(txs[0].entry_reference.as_deref(), Some("T1"));
        assert_eq!(txs[0].merchant_raw.as_deref(), Some("Starbucks"));
        assert_eq!(txs[0].external_transaction_id.as_deref(), Some("T1"));
        assert_eq!(txs[1].status, "pending");
        assert_eq!(txs[2].kind, "income");
    }

    #[test]
    fn currency_and_type_guessing() {
        assert_eq!(normalize_currency(Some("usd")), "USD");
        assert_eq!(normalize_currency(Some("https://example.com/points")), "USD");
        assert_eq!(normalize_currency(None), "USD");
        assert_eq!(guess_account_type("Sapphire Preferred Card"), "credit_card");
        assert_eq!(guess_account_type("High Yield Savings"), "savings");
        assert_eq!(guess_account_type("Total Checking"), "checking");
    }

    #[test]
    fn rejects_non_https_and_private_claim_urls() {
        let tok = general_purpose::STANDARD.encode("http://example.com/claim/abc");
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        assert!(rt.block_on(claim_setup_token(&tok)).is_err());
        let tok = general_purpose::STANDARD.encode("https://127.0.0.1/claim/abc");
        assert!(rt.block_on(claim_setup_token(&tok)).is_err());
        assert!(rt.block_on(claim_setup_token("not base64!!")).is_err());
    }
}
