use std::{collections::HashSet, fs, future::Future, time::Duration};

use chrono::{NaiveDate, Utc};
use jsonwebtoken::{Algorithm, EncodingKey, Header, encode};
use reqwest::{Client, Method, StatusCode};
use serde::{Deserialize, Serialize};
use url::Url;

use crate::config::Config;

use super::types::{
    AspspInfo, AspspsResponse, AuthRequest, AuthResponse, BalancesResponse, CreateSessionRequest,
    EnableBankingError, PsuHeaders, SessionResponse, TransactionsPage,
};

const MAX_TRANSACTION_PAGES: usize = 100;
const MAX_RATE_LIMIT_RETRIES: usize = 3;

#[derive(Debug, Serialize, Deserialize)]
struct JwtClaims {
    iss: String,
    aud: String,
    iat: i64,
    exp: i64,
}

/// Builds the error for an unsuccessful response. A 401 alone does not mean the bank session is
/// gone: it can also be caused by a wrong app key or clock skew, which reconnecting cannot fix.
fn parse_error_response(status: StatusCode, raw_body: &str) -> EnableBankingError {
    let body: serde_json::Value = serde_json::from_str(raw_body).unwrap_or_default();
    let text = |key: &str| body.get(key).and_then(|v| v.as_str()).map(ToString::to_string);

    // `code` may hold the numeric HTTP status, with the error code in `error`
    let code = text("error").or_else(|| text("code"));
    let message = text("message")
        .or_else(|| text("detail"))
        .unwrap_or_else(|| {
            if raw_body.trim().is_empty() {
                format!("HTTP {}", status.as_u16())
            } else {
                raw_body.to_string()
            }
        });

    let is_session_gone = [text("error"), text("code")].iter().flatten().any(|c| {
        matches!(
            c.to_ascii_uppercase().as_str(),
            "EXPIRED_SESSION"
                | "CLOSED_SESSION"
                | "REVOKED_SESSION"
                | "SESSION_DOES_NOT_EXIST"
                | "SESSION_EXPIRED"
                | "INVALID_SESSION"
        )
    });
    if is_session_gone {
        return EnableBankingError::ExpiredSession(message);
    }

    EnableBankingError::ApiError {
        status: status.as_u16(),
        code,
        message,
    }
}

pub trait BankProvider: Send + Sync {
    fn list_aspsps(
        &self,
        country: Option<&str>,
        psu_type: Option<&str>,
    ) -> impl Future<Output = Result<Vec<AspspInfo>, EnableBankingError>> + Send;

    fn start_authorization(
        &self,
        req: &AuthRequest,
    ) -> impl Future<Output = Result<AuthResponse, EnableBankingError>> + Send;

    fn create_session(
        &self,
        code: &str,
    ) -> impl Future<Output = Result<SessionResponse, EnableBankingError>> + Send;

    fn get_balances(
        &self,
        account_uid: &str,
        psu: Option<&PsuHeaders>,
    ) -> impl Future<Output = Result<BalancesResponse, EnableBankingError>> + Send;

    fn get_transactions_page(
        &self,
        account_uid: &str,
        date_from: Option<NaiveDate>,
        date_to: Option<NaiveDate>,
        continuation_key: Option<&str>,
        psu: Option<&PsuHeaders>,
    ) -> impl Future<Output = Result<TransactionsPage, EnableBankingError>> + Send;
}

#[derive(Clone)]
pub struct EnableBankingClient {
    http: Client,
    base_url: String,
    app_id: String,
    encoding_key: EncodingKey,
}

impl EnableBankingClient {
    pub fn from_config(config: &Config) -> Result<Option<Self>, String> {
        let (Some(app_id), Some(key_path)) = (
            config.enable_banking_app_id.as_ref(),
            config.enable_banking_private_key_path.as_ref(),
        ) else {
            return Ok(None);
        };

        let pem_bytes = fs::read(key_path).map_err(|e| {
            format!(
                "Failed to read Enable Banking private key at '{}': {e}",
                key_path.display()
            )
        })?;
        let encoding_key = EncodingKey::from_rsa_pem(&pem_bytes).map_err(|e| {
            format!(
                "Failed to parse RSA private key PEM at '{}': {e}",
                key_path.display()
            )
        })?;

        let http = Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;

        Ok(Some(Self {
            http,
            base_url: config.enable_banking_api_url.clone(),
            app_id: app_id.clone(),
            encoding_key,
        }))
    }

    pub fn sign_jwt(&self) -> Result<String, EnableBankingError> {
        let now = Utc::now().timestamp();
        let mut header = Header::new(Algorithm::RS256);
        header.typ = Some("JWT".to_string());
        header.kid = Some(self.app_id.clone());

        let claims = JwtClaims {
            iss: "enablebanking.com".to_string(),
            aud: "api.enablebanking.com".to_string(),
            iat: now,
            exp: now + 300,
        };

        encode(&header, &claims, &self.encoding_key)
            .map_err(|e| EnableBankingError::Jwt(e.to_string()))
    }

    async fn send_json<T: for<'de> Deserialize<'de>, B: Serialize + Sync>(
        &self,
        method: Method,
        url: Url,
        body: Option<&B>,
        psu: Option<&PsuHeaders>,
    ) -> Result<T, EnableBankingError> {
        for attempt in 0..=MAX_RATE_LIMIT_RETRIES {
            let jwt = self.sign_jwt()?;
            let mut req = self
                .http
                .request(method.clone(), url.clone())
                .bearer_auth(jwt)
                .header("Accept", "application/json");

            if let Some(psu_headers) = psu {
                if let Some(ip) = &psu_headers.ip_address
                    && !ip.trim().is_empty()
                {
                    req = req.header("psu-ip-address", ip.trim());
                }
                if let Some(ua) = &psu_headers.user_agent
                    && !ua.trim().is_empty()
                {
                    req = req.header("psu-user-agent", ua.trim());
                }
            }

            if let Some(payload) = body {
                req = req.json(payload);
            }

            let resp = req
                .send()
                .await
                .map_err(|e| EnableBankingError::Network(e.to_string()))?;

            let status = resp.status();
            let retry_after = resp
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.trim().parse::<u64>().ok());

            if status == StatusCode::TOO_MANY_REQUESTS {
                if attempt < MAX_RATE_LIMIT_RETRIES {
                    let wait_secs = retry_after.unwrap_or(1 << attempt).min(15);
                    tracing::warn!(
                        attempt,
                        wait_secs,
                        url = %url,
                        "Enable Banking returned 429; backing off"
                    );
                    tokio::time::sleep(Duration::from_secs(wait_secs)).await;
                    continue;
                }
                let text = resp.text().await.unwrap_or_default();
                return Err(EnableBankingError::RateLimited {
                    retry_after_secs: retry_after,
                    message: if text.is_empty() {
                        "Rate limit exceeded".to_string()
                    } else {
                        text
                    },
                });
            }

            let raw_body = resp
                .text()
                .await
                .map_err(|e| EnableBankingError::Network(e.to_string()))?;

            if status.is_success() {
                return serde_json::from_str::<T>(&raw_body).map_err(|e| {
                    EnableBankingError::ApiError {
                        status: status.as_u16(),
                        code: None,
                        message: format!("Failed to decode Enable Banking response: {e}"),
                    }
                });
            }

            return Err(parse_error_response(status, &raw_body));
        }

        Err(EnableBankingError::RateLimited {
            retry_after_secs: None,
            message: "Rate limit retries exhausted".to_string(),
        })
    }

    /// Closes a session, which also closes the consent at the bank where the bank supports it.
    pub async fn delete_session(&self, session_id: &str) -> Result<(), EnableBankingError> {
        let url = self.build_url(&format!("/sessions/{session_id}"))?;
        self.send_json::<serde_json::Value, ()>(Method::DELETE, url, None, None)
            .await?;
        Ok(())
    }

    fn build_url(&self, path: &str) -> Result<Url, EnableBankingError> {
        let joined = format!("{}{}", self.base_url, path);
        Url::parse(&joined).map_err(|e| EnableBankingError::Network(e.to_string()))
    }
}

impl BankProvider for EnableBankingClient {
    async fn list_aspsps(
        &self,
        country: Option<&str>,
        psu_type: Option<&str>,
    ) -> Result<Vec<AspspInfo>, EnableBankingError> {
        let mut url = self.build_url("/aspsps")?;
        {
            let mut qp = url.query_pairs_mut();
            if let Some(c) = country.filter(|s| !s.trim().is_empty()) {
                qp.append_pair("country", c.trim());
            }
            if let Some(p) = psu_type.filter(|s| !s.trim().is_empty()) {
                qp.append_pair("psu_type", p.trim());
            }
        }
        let resp: AspspsResponse = self
            .send_json::<AspspsResponse, ()>(Method::GET, url, None, None)
            .await?;
        Ok(resp.aspsps)
    }

    async fn start_authorization(
        &self,
        req: &AuthRequest,
    ) -> Result<AuthResponse, EnableBankingError> {
        let url = self.build_url("/auth")?;
        self.send_json(Method::POST, url, Some(req), None).await
    }

    async fn create_session(&self, code: &str) -> Result<SessionResponse, EnableBankingError> {
        let url = self.build_url("/sessions")?;
        let body = CreateSessionRequest {
            code: code.to_string(),
        };
        self.send_json(Method::POST, url, Some(&body), None).await
    }

    async fn get_balances(
        &self,
        account_uid: &str,
        psu: Option<&PsuHeaders>,
    ) -> Result<BalancesResponse, EnableBankingError> {
        let url = self.build_url(&format!("/accounts/{account_uid}/balances"))?;
        self.send_json::<BalancesResponse, ()>(Method::GET, url, None, psu)
            .await
    }

    async fn get_transactions_page(
        &self,
        account_uid: &str,
        date_from: Option<NaiveDate>,
        date_to: Option<NaiveDate>,
        continuation_key: Option<&str>,
        psu: Option<&PsuHeaders>,
    ) -> Result<TransactionsPage, EnableBankingError> {
        let mut url = self.build_url(&format!("/accounts/{account_uid}/transactions"))?;
        {
            let mut qp = url.query_pairs_mut();
            if let Some(from) = date_from {
                qp.append_pair("date_from", &from.format("%Y-%m-%d").to_string());
            }
            if let Some(to) = date_to {
                qp.append_pair("date_to", &to.format("%Y-%m-%d").to_string());
            }
            if let Some(key) = continuation_key.filter(|k| !k.trim().is_empty()) {
                qp.append_pair("continuation_key", key);
            }
        }
        self.send_json::<TransactionsPage, ()>(Method::GET, url, None, psu)
            .await
    }
}

/// Fetches all transaction pages for an account, strictly iterating until `continuation_key`
/// is absent/empty even when an intermediate page returns an empty `transactions` array.
/// Transactions returned for a date range.
pub struct FetchedTransactions {
    pub items: Vec<serde_json::Value>,
    /// `false` when pagination stopped early, so a missing transaction may still exist at the bank.
    pub is_complete: bool,
}

pub async fn fetch_all_transactions<P: BankProvider + ?Sized>(
    provider: &P,
    account_uid: &str,
    date_from: Option<NaiveDate>,
    date_to: Option<NaiveDate>,
    psu: Option<&PsuHeaders>,
) -> Result<FetchedTransactions, EnableBankingError> {
    let mut all = Vec::new();
    let mut continuation_key: Option<String> = None;
    let mut seen_keys = HashSet::new();
    let mut is_complete = false;

    for page_idx in 0..MAX_TRANSACTION_PAGES {
        let page = provider
            .get_transactions_page(
                account_uid,
                date_from,
                date_to,
                continuation_key.as_deref(),
                psu,
            )
            .await?;

        all.extend(page.transactions);

        match page.continuation_key {
            Some(next_key) if !next_key.trim().is_empty() => {
                if !seen_keys.insert(next_key.clone()) {
                    tracing::warn!(
                        account_uid,
                        page_idx,
                        "Repeated continuation_key detected; stopping pagination"
                    );
                    break;
                }
                continuation_key = Some(next_key);
            }
            _ => {
                is_complete = true;
                break;
            }
        }
    }

    Ok(FetchedTransactions {
        items: all,
        is_complete,
    })
}

#[cfg(test)]
mod tests {
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header};
    use serde_json::json;

    use super::*;

    struct MockPaginationProvider {
        calls: Arc<AtomicUsize>,
        repeat_key: bool,
    }

    impl BankProvider for MockPaginationProvider {
        async fn list_aspsps(
            &self,
            _country: Option<&str>,
            _psu_type: Option<&str>,
        ) -> Result<Vec<AspspInfo>, EnableBankingError> {
            Ok(vec![])
        }

        async fn start_authorization(
            &self,
            _req: &AuthRequest,
        ) -> Result<AuthResponse, EnableBankingError> {
            unreachable!()
        }

        async fn create_session(&self, _code: &str) -> Result<SessionResponse, EnableBankingError> {
            unreachable!()
        }

        async fn get_balances(
            &self,
            _account_uid: &str,
            _psu: Option<&PsuHeaders>,
        ) -> Result<BalancesResponse, EnableBankingError> {
            Ok(BalancesResponse { balances: vec![] })
        }

        async fn get_transactions_page(
            &self,
            _account_uid: &str,
            _date_from: Option<NaiveDate>,
            _date_to: Option<NaiveDate>,
            continuation_key: Option<&str>,
            _psu: Option<&PsuHeaders>,
        ) -> Result<TransactionsPage, EnableBankingError> {
            let idx = self.calls.fetch_add(1, Ordering::SeqCst);
            if self.repeat_key {
                return Ok(TransactionsPage {
                    transactions: vec![json!({ "id": idx })],
                    continuation_key: Some("stuck-key".to_string()),
                });
            }

            match continuation_key {
                None => Ok(TransactionsPage {
                    transactions: vec![json!({ "id": 1 })],
                    continuation_key: Some("page-2".to_string()),
                }),
                Some("page-2") => Ok(TransactionsPage {
                    // Empty intermediate page MUST NOT stop pagination
                    transactions: vec![],
                    continuation_key: Some("page-3".to_string()),
                }),
                Some("page-3") => Ok(TransactionsPage {
                    transactions: vec![json!({ "id": 2 }), json!({ "id": 3 })],
                    continuation_key: None,
                }),
                _ => Ok(TransactionsPage {
                    transactions: vec![],
                    continuation_key: None,
                }),
            }
        }
    }

    #[tokio::test]
    async fn continuation_key_continues_across_empty_intermediate_page() {
        let calls = Arc::new(AtomicUsize::new(0));
        let provider = MockPaginationProvider {
            calls: calls.clone(),
            repeat_key: false,
        };

        let fetched = fetch_all_transactions(&provider, "acc-1", None, None, None)
            .await
            .expect("pagination succeeds");

        assert_eq!(calls.load(Ordering::SeqCst), 3);
        assert_eq!(fetched.items.len(), 3);
        assert!(fetched.is_complete);
    }

    #[tokio::test]
    async fn repeated_continuation_key_breaks_safely() {
        let calls = Arc::new(AtomicUsize::new(0));
        let provider = MockPaginationProvider {
            calls: calls.clone(),
            repeat_key: true,
        };

        let fetched = fetch_all_transactions(&provider, "acc-1", None, None, None)
            .await
            .expect("stops on repeated key");

        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(fetched.items.len(), 2);
        assert!(!fetched.is_complete);
    }

    #[test]
    fn jwt_signing_produces_valid_rs256_header_and_claims() {
        // Test-only throwaway RSA keypair for unit testing RS256 JWT structure.
        const TEST_PRIVATE_PEM: &[u8] = b"-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCdzcGp8aBqjWyL
zDRjAw5GE9o+8HY/x4NwN82Ee1iljUWYQTQ/yquZikQUagBwfZlnTs2teJpVBM0c
JOttWHwskJpXBHfzgrYv5HaGHo5gEVDFWUks/ev+Uf1lHgCGS97PVfvp8Og6Od+5
BPxp84KTI7yDK76UTddzU4gCzpW+EyzggphupcT0YXCfeXVtBdGuMxE5UmZ8Z0R/
YGD78U6oEFO3Y75J/4clOV38GGfUJOSUj9lrCpHP+c1xrQDdDA0nYO9tfRDhEXad
QFlDRwWu/7wPgWiz6B7bk0qZH8dYUtcuqrsiiLdfRr30LjDwKJO1424etxuKnSi+
IaXrGg+XAgMBAAECggEAKsCxfNThRKzvIQrgkIil59d+E/o61zm7Av6jWAbA9A1L
sx3LRZMnnZAHtM4pM1Db7FC9yYc4rNsBpOPdwsCr17kPj46+3sLlkCEh+WEy6pUW
YHk5qY5bzwmwkKIpuzi3801U1EM373p5gdt3dU8La8jNTG5gEjbqrayOV1BX4mhL
WdkRv0Ogh9DZ/XVLuMk9Oef7KYADrUvTj3H0Hfk5IE+GfChWOCfiNoulWfKrb+Wy
N3sHlXROKGihFs8wDn5TLTN1gVu8qPyhlYJJGAZ3sMS73Dpi3tpM7GrvvVH/DA/G
Hng5PVC/N0VTICUF19d+6oVGUdNHpZZkekiGEQiyEQKBgQDYAJK0/WIG/SvI0pQ9
spTwCDADuupM2qjkxr8QoSPqP7xIsvybq1hC7Ihck2EW62RVqFmiGMLUbdQpJ5W4
59UArK+AN76K68DsC3bHm7BL9Vwr/L0+PBgwd7y0xx+Teouads4ryjqCzT+jA5G8
0FVDhvQ0LVY//k5aAvi1wB325wKBgQC7BlOJnPIq5vZOJs1lfXP9BOMUZKG9sp60
6eV++9jjoc+aA1Ee4NwTFfBPPIY+7cvs4CA6RSd4dGkcc1KXfD3wKWx4RjpRCJSF
fgeAExTwKhRNkg15H1Gh1YiuoU69Xt9+M5mFJptKhYxfeCrtCUN0BsNTXElxbQFy
S1kIIxn70QKBgFWmbIYOD0fcLfd04MlSPdKsPHXOMUgGUIBe+rZaX0ZsvXlKV/ZW
TCpFZpDm89HFx0Rb/CbVkLPxVPZ4ttraOtEIqJK8B/dIIni21wOxjYehJEpg7p11
8NWPNSmt56xwJFk8kOY2S1tAjeJS8QAg0B51rfHepFu9uE3i7cIMCxWzAoGBAIw0
H+fn+jtjTX4k5JGSzKL/SOR+1CmLgCKLvXnGfz+WjDUfC28kjpbYOYCNFO6UAe4f
zskgEojga/PiGCZsA1rJEwHPU+RvlDfG1QSUSXwJb5L/TI5ihiXWGFMhpg+c0dqg
ABSrbnsdRrBDO5ra+PBAKamSY5RebVkrVyEcf1whAoGAc4YnhcsgNMzFYT6cjUY3
U9aawB3mIHwXB/I2Tok67yDK28yEtc0gkmtida1Cp4pQEkyRp8JuAW6HGl9O5+BC
E3WO32CyzCoufdmSI0WgHq4rJyDfPgzF1tst790dhvUPnKhNXlb2nEAxWaX1HA2p
drMAAB1vG1Cz1Iz2G/WJxgU=
-----END PRIVATE KEY-----";
        const TEST_PUBLIC_PEM: &[u8] = b"-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAnc3BqfGgao1si8w0YwMO
RhPaPvB2P8eDcDfNhHtYpY1FmEE0P8qrmYpEFGoAcH2ZZ07NrXiaVQTNHCTrbVh8
LJCaVwR384K2L+R2hh6OYBFQxVlJLP3r/lH9ZR4Ahkvez1X76fDoOjnfuQT8afOC
kyO8gyu+lE3Xc1OIAs6VvhMs4IKYbqXE9GFwn3l1bQXRrjMROVJmfGdEf2Bg+/FO
qBBTt2O+Sf+HJTld/Bhn1CTklI/ZawqRz/nNca0A3QwNJ2DvbX0Q4RF2nUBZQ0cF
rv+8D4Fos+ge25NKmR/HWFLXLqq7Ioi3X0a99C4w8CiTteNuHrcbip0oviGl6xoP
lwIDAQAB
-----END PUBLIC KEY-----";

        let client = EnableBankingClient {
            http: Client::new(),
            base_url: "https://api.enablebanking.com".to_string(),
            app_id: "app-test-123".to_string(),
            encoding_key: EncodingKey::from_rsa_pem(TEST_PRIVATE_PEM).expect("private key"),
        };

        let token = client.sign_jwt().expect("sign jwt");
        let header = decode_header(&token).expect("decode header");
        assert_eq!(header.alg, Algorithm::RS256);
        assert_eq!(header.kid.as_deref(), Some("app-test-123"));

        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_audience(&["api.enablebanking.com"]);
        validation.set_issuer(&["enablebanking.com"]);

        let decoded = decode::<JwtClaims>(
            &token,
            &DecodingKey::from_rsa_pem(TEST_PUBLIC_PEM).expect("public key"),
            &validation,
        )
        .expect("verify jwt");

        assert_eq!(decoded.claims.iss, "enablebanking.com");
        assert_eq!(decoded.claims.aud, "api.enablebanking.com");
        assert!(decoded.claims.exp > decoded.claims.iat);
    }

    #[test]
    fn only_session_errors_are_treated_as_an_expired_session() {
        let parse = |body: &str| parse_error_response(StatusCode::UNAUTHORIZED, body);

        assert!(matches!(
            parse(r#"{"code": 401, "error": "EXPIRED_SESSION", "message": "Session is expired"}"#),
            EnableBankingError::ExpiredSession(_)
        ));
        assert!(matches!(
            parse(r#"{"code": 401, "error": "UNAUTHORIZED_ACCESS", "message": "Bad JWT"}"#),
            EnableBankingError::ApiError { status: 401, .. }
        ));
    }
}
