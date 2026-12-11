use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::Arc,
    time::{Duration, Instant},
};

use chrono::{DateTime, Utc};
use reqwest::{
    dns::{Addrs, Name, Resolve, Resolving},
    redirect::Policy,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use url::Url;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{auth::AppState, crypto::{SecretPurpose, decrypt_secret}, error::AppError};

pub const SUPPORTED_WEBHOOK_EVENTS: &[&str] = &[
    "sync.completed",
    "sync.failed",
    "transaction.uncategorized",
    "budget.threshold_exceeded",
    "rule.created",
    "recurring.detected",
];

#[derive(Debug, Clone, Serialize, ToSchema, sqlx::FromRow)]
pub struct WebhookDeliveryItem {
    pub id: Uuid,
    pub webhook_id: Uuid,
    pub event: String,
    pub status_code: Option<i16>,
    pub success: bool,
    pub duration_ms: i32,
    pub error_message: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct ActiveWebhookRow {
    id: Uuid,
    url: String,
    secret_encrypted: String,
}

pub fn is_supported_webhook_event(event: &str) -> bool {
    SUPPORTED_WEBHOOK_EVENTS.contains(&event)
}

fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    let is_cgnat = octets[0] == 100 && (64..=127).contains(&octets[1]);
    let is_this_network = octets[0] == 0; // 0.0.0.0/8
    let is_benchmarking = octets[0] == 198 && (octets[1] & 0xfe) == 18; // 198.18.0.0/15
    let is_reserved = octets[0] >= 240; // 240.0.0.0/4 (incl. broadcast)
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_documentation()
        || is_cgnat
        || is_this_network
        || is_benchmarking
        || is_reserved
}

fn is_blocked_ipv6(ip: Ipv6Addr) -> bool {
    // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d) addresses.
    if let Some(v4) = ip.to_ipv4() {
        return is_blocked_ipv4(v4);
    }
    let segs = ip.segments();
    let embedded = |hi: u16, lo: u16| Ipv4Addr::from(((hi as u32) << 16) | lo as u32);
    // NAT64 (64:ff9b::/96 and local-use 64:ff9b:1::/48) and 6to4 (2002::/16) tunnel to IPv4.
    if segs[0] == 0x0064 && segs[1] == 0xff9b {
        return segs[2] == 0x0001 || is_blocked_ipv4(embedded(segs[6], segs[7]));
    }
    if segs[0] == 0x2002 {
        return is_blocked_ipv4(embedded(segs[1], segs[2]));
    }
    let seg0 = segs[0];
    let is_ula = (seg0 & 0xfe00) == 0xfc00;
    let is_link_local = (seg0 & 0xffc0) == 0xfe80;
    ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() || is_ula || is_link_local
}

/// Returns true if `ip` is a loopback, private, link-local, metadata, or otherwise non-public address.
pub fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => is_blocked_ipv6(v6),
    }
}

/// Validates a webhook URL syntax, scheme (`http`/`https`), and static SSRF rules.
pub fn validate_webhook_url(raw_url: &str, allow_private_ips: bool) -> Result<Url, AppError> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err(AppError::BadRequest(
            "Webhook URL must be between 1 and 2048 characters.".to_string(),
        ));
    }

    let url = Url::parse(trimmed)
        .map_err(|_| AppError::BadRequest("Webhook URL is not a valid URL.".to_string()))?;

    if !matches!(url.scheme(), "https" | "http") {
        return Err(AppError::BadRequest(
            "Webhook URL must use https:// or http://.".to_string(),
        ));
    }

    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::BadRequest(
            "Webhook URL must not contain embedded credentials.".to_string(),
        ));
    }

    let Some(host) = url.host_str() else {
        return Err(AppError::BadRequest(
            "Webhook URL must include a valid host.".to_string(),
        ));
    };

    if !allow_private_ips {
        let lower_host = host.to_ascii_lowercase();
        if lower_host == "localhost"
            || lower_host.ends_with(".localhost")
            || lower_host.ends_with(".local")
            || lower_host.ends_with(".internal")
        {
            return Err(AppError::BadRequest(
                "Webhook target resolves to a local/private host, which is blocked by SSRF protection (set WEBHOOK_ALLOW_PRIVATE_IPS=true for local LAN targets).".to_string(),
            ));
        }

        if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>()
            && is_blocked_ip(ip)
        {
            return Err(AppError::BadRequest(
                "Webhook target IP is a private, loopback, or link-local address, which is blocked by SSRF protection.".to_string(),
            ));
        }
    }

    Ok(url)
}

/// Performs DNS resolution on the webhook host and rejects private/loopback/metadata IPs unless permitted.
pub async fn verify_webhook_target_ip(url: &Url, allow_private_ips: bool) -> Result<(), AppError> {
    if allow_private_ips {
        return Ok(());
    }

    let host = url
        .host_str()
        .ok_or_else(|| AppError::BadRequest("Webhook URL must include a valid host.".to_string()))?;
    let port = url.port_or_known_default().unwrap_or(443);

    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        if is_blocked_ip(ip) {
            return Err(AppError::BadRequest(
                "Webhook target IP is blocked by SSRF protection.".to_string(),
            ));
        }
        return Ok(());
    }

    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|err| AppError::BadRequest(format!("Failed to resolve webhook host: {err}")))?;

    let mut resolved_any = false;
    for addr in addrs {
        resolved_any = true;
        if is_blocked_ip(addr.ip()) {
            return Err(AppError::BadRequest(
                "Webhook host resolves to a private or loopback IP, which is blocked by SSRF protection.".to_string(),
            ));
        }
    }

    if !resolved_any {
        return Err(AppError::BadRequest(
            "Webhook host did not resolve to any IP address.".to_string(),
        ));
    }

    Ok(())
}

/// DNS resolver for outbound webhooks that drops the whole lookup if any address is blocked.
/// Using it for the actual connection (not just a pre-check) closes the DNS-rebinding gap
/// between validating a host and connecting to it.
pub(crate) struct SsrfSafeResolver;

impl Resolve for SsrfSafeResolver {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), 0))
                .await?
                .collect();
            if addrs.is_empty() || addrs.iter().any(|a| is_blocked_ip(a.ip())) {
                return Err("webhook host resolves to a blocked address".into());
            }
            Ok(Box::new(addrs.into_iter()) as Addrs)
        })
    }
}

/// Maps transport errors to coarse, user-safe messages so delivery logs cannot be used to
/// fingerprint network internals.
fn describe_delivery_error(err: &reqwest::Error) -> &'static str {
    if err.is_timeout() {
        "Request timed out"
    } else if err.is_connect() {
        "Could not connect to the endpoint"
    } else {
        "Request failed"
    }
}

fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    const BLOCK_SIZE: usize = 64;
    let mut key_block = [0u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let hashed = Sha256::digest(key);
        key_block[..32].copy_from_slice(&hashed);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }

    let mut ipad = [0x36u8; BLOCK_SIZE];
    let mut opad = [0x5cu8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }

    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(message);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    outer.finalize().into()
}

/// Computes `sha256=<hex>` HMAC-SHA256 signature over `"{timestamp}.{body}"`.
pub fn sign_webhook_payload(secret: &str, timestamp: i64, body: &[u8]) -> String {
    let mut msg = Vec::with_capacity(24 + body.len());
    msg.extend_from_slice(timestamp.to_string().as_bytes());
    msg.push(b'.');
    msg.extend_from_slice(body);
    let digest = hmac_sha256(secret.as_bytes(), &msg);
    format!("sha256={}", hex::encode(digest))
}

struct DeliveryAttemptResult {
    status_code: Option<i16>,
    success: bool,
    duration_ms: i32,
    error_message: Option<String>,
}

async fn deliver_webhook_once(
    url: &Url,
    secret: &str,
    event: &str,
    delivery_id: Uuid,
    payload: &serde_json::Value,
    allow_private_ips: bool,
) -> DeliveryAttemptResult {
    let started = Instant::now();

    if let Err(err) = verify_webhook_target_ip(url, allow_private_ips).await {
        return DeliveryAttemptResult {
            status_code: None,
            success: false,
            duration_ms: started.elapsed().as_millis().min(i32::MAX as u128) as i32,
            error_message: Some(err.to_string()),
        };
    }

    let timestamp = Utc::now().timestamp();
    let envelope = serde_json::json!({
        "id": delivery_id,
        "event": event,
        "timestamp": Utc::now().to_rfc3339(),
        "data": payload,
    });
    let body_bytes = match serde_json::to_vec(&envelope) {
        Ok(b) => b,
        Err(err) => {
            return DeliveryAttemptResult {
                status_code: None,
                success: false,
                duration_ms: started.elapsed().as_millis().min(i32::MAX as u128) as i32,
                error_message: Some(format!("Failed to serialize webhook payload: {err}")),
            };
        }
    };

    let signature = sign_webhook_payload(secret, timestamp, &body_bytes);

    let mut builder = reqwest::Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(10));
    if !allow_private_ips {
        // A proxy would resolve the host itself and bypass the resolver check.
        builder = builder.no_proxy().dns_resolver(Arc::new(SsrfSafeResolver));
    }
    let client = match builder.build() {
        Ok(c) => c,
        Err(err) => {
            return DeliveryAttemptResult {
                status_code: None,
                success: false,
                duration_ms: started.elapsed().as_millis().min(i32::MAX as u128) as i32,
                error_message: Some(format!("Failed to build HTTP client: {err}")),
            };
        }
    };

    let resp = client
        .post(url.as_str())
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(
            reqwest::header::USER_AGENT,
            concat!("OpenFlow-Webhook/", env!("CARGO_PKG_VERSION")),
        )
        .header("X-OpenFlow-Event", event)
        .header("X-OpenFlow-Delivery", delivery_id.to_string())
        .header("X-OpenFlow-Timestamp", timestamp.to_string())
        .header("X-OpenFlow-Signature-256", signature)
        .body(body_bytes)
        .send()
        .await;

    let duration_ms = started.elapsed().as_millis().min(i32::MAX as u128) as i32;
    match resp {
        Ok(r) => {
            let status_u16 = r.status().as_u16();
            let status_i16 = status_u16 as i16;
            let success = r.status().is_success();
            let error_message = if success {
                None
            } else {
                Some(format!("Endpoint returned HTTP {status_u16}"))
            };
            DeliveryAttemptResult {
                status_code: Some(status_i16),
                success,
                duration_ms,
                error_message,
            }
        }
        Err(err) => DeliveryAttemptResult {
            status_code: None,
            success: false,
            duration_ms,
            error_message: Some(describe_delivery_error(&err).to_string()),
        },
    }
}

async fn record_delivery(
    db: &PgPool,
    webhook_id: Uuid,
    user_id: Uuid,
    delivery_id: Uuid,
    event: &str,
    result: &DeliveryAttemptResult,
) -> Result<WebhookDeliveryItem, AppError> {
    let item = sqlx::query_as::<_, WebhookDeliveryItem>(
        r#"
        INSERT INTO webhook_deliveries (
            id, webhook_id, user_id, event, status_code, success, duration_ms, error_message
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id, webhook_id, event, status_code, success, duration_ms, error_message, created_at
        "#,
    )
    .bind(delivery_id)
    .bind(webhook_id)
    .bind(user_id)
    .bind(event)
    .bind(result.status_code)
    .bind(result.success)
    .bind(result.duration_ms)
    .bind(&result.error_message)
    .fetch_one(db)
    .await?;

    sqlx::query(
        r#"
        UPDATE webhooks
        SET last_triggered_at = now(),
            last_status_code = $1,
            last_error = $2,
            updated_at = now()
        WHERE id = $3 AND user_id = $4
        "#,
    )
    .bind(result.status_code)
    .bind(&result.error_message)
    .bind(webhook_id)
    .bind(user_id)
    .execute(db)
    .await?;

    // Prune older deliveries beyond the latest 50 per webhook
    let _ = sqlx::query(
        r#"
        DELETE FROM webhook_deliveries
        WHERE webhook_id = $1
          AND id NOT IN (
              SELECT id
              FROM webhook_deliveries
              WHERE webhook_id = $1
              ORDER BY created_at DESC
              LIMIT 50
          )
        "#,
    )
    .bind(webhook_id)
    .execute(db)
    .await;

    Ok(item)
}

/// Synchronously delivers a `webhook.test` event to a specific webhook and records the delivery.
pub async fn send_test_webhook(
    state: &AppState,
    user_id: Uuid,
    webhook_id: Uuid,
) -> Result<WebhookDeliveryItem, AppError> {
    let row = sqlx::query_as::<_, ActiveWebhookRow>(
        r#"
        SELECT id, url, secret_encrypted
        FROM webhooks
        WHERE id = $1 AND user_id = $2
        "#,
    )
    .bind(webhook_id)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("Webhook not found.".to_string()))?;

    let url = validate_webhook_url(&row.url, state.config.webhook_allow_private_ips)?;
    let secret = decrypt_secret(&state.config.encryption_key, SecretPurpose::WebhookSigningSecret, user_id, &row.secret_encrypted)?;
    let delivery_id = Uuid::new_v4();
    let payload = serde_json::json!({
        "message": "Test webhook delivery from OpenFlow",
        "webhook_id": webhook_id,
    });

    let result = deliver_webhook_once(
        &url,
        &secret,
        "webhook.test",
        delivery_id,
        &payload,
        state.config.webhook_allow_private_ips,
    )
    .await;

    record_delivery(
        &state.db,
        webhook_id,
        user_id,
        delivery_id,
        "webhook.test",
        &result,
    )
    .await
}

/// Dispatches an outbound webhook event asynchronously to all matching active webhooks for `user_id`.
pub fn dispatch_webhook_event(
    state: AppState,
    user_id: Uuid,
    event: &'static str,
    payload: serde_json::Value,
) {
    tokio::spawn(async move {
        let rows = match sqlx::query_as::<_, ActiveWebhookRow>(
            r#"
            SELECT id, url, secret_encrypted
            FROM webhooks
            WHERE user_id = $1
              AND is_active = true
              AND $2 = ANY(events)
            "#,
        )
        .bind(user_id)
        .bind(event)
        .fetch_all(&state.db)
        .await
        {
            Ok(r) => r,
            Err(err) => {
                tracing::warn!(error = %err, event, "Failed to query active webhooks");
                return;
            }
        };

        for row in rows {
            let Ok(url) = validate_webhook_url(&row.url, state.config.webhook_allow_private_ips)
            else {
                continue;
            };
            let Ok(secret) = decrypt_secret(&state.config.encryption_key, SecretPurpose::WebhookSigningSecret, user_id, &row.secret_encrypted)
            else {
                continue;
            };

            let delivery_id = Uuid::new_v4();
            let mut result = deliver_webhook_once(
                &url,
                &secret,
                event,
                delivery_id,
                &payload,
                state.config.webhook_allow_private_ips,
            )
            .await;

            // Retry once after 1s on network error or 5xx status
            let should_retry =
                !result.success && result.status_code.is_none_or(|code| code >= 500);
            if should_retry {
                tokio::time::sleep(Duration::from_secs(1)).await;
                result = deliver_webhook_once(
                    &url,
                    &secret,
                    event,
                    delivery_id,
                    &payload,
                    state.config.webhook_allow_private_ips,
                )
                .await;
            }

            if let Err(err) =
                record_delivery(&state.db, row.id, user_id, delivery_id, event, &result).await
            {
                tracing::warn!(
                    error = %err,
                    webhook_id = %row.id,
                    event,
                    "Failed to record webhook delivery"
                );
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_private_loopback_and_metadata_ips() {
        // Blocked IPv4
        assert!(is_blocked_ip("127.0.0.1".parse().unwrap()));
        assert!(is_blocked_ip("10.0.0.5".parse().unwrap()));
        assert!(is_blocked_ip("172.16.10.2".parse().unwrap()));
        assert!(is_blocked_ip("192.168.1.42".parse().unwrap()));
        assert!(is_blocked_ip("169.254.169.254".parse().unwrap()));
        assert!(is_blocked_ip("100.64.0.1".parse().unwrap()));
        assert!(is_blocked_ip("0.0.0.0".parse().unwrap()));

        // Blocked IPv6
        assert!(is_blocked_ip("::1".parse().unwrap()));
        assert!(is_blocked_ip("fe80::1".parse().unwrap()));
        assert!(is_blocked_ip("fc00::1".parse().unwrap()));
        assert!(is_blocked_ip("::ffff:127.0.0.1".parse().unwrap()));
        assert!(is_blocked_ip("::ffff:169.254.169.254".parse().unwrap()));
        assert!(is_blocked_ip("0.1.2.3".parse().unwrap()));
        assert!(is_blocked_ip("198.18.0.1".parse().unwrap()));
        assert!(is_blocked_ip("240.0.0.1".parse().unwrap()));
        assert!(is_blocked_ip("::127.0.0.1".parse().unwrap()));
        assert!(is_blocked_ip("64:ff9b::a9fe:a9fe".parse().unwrap())); // NAT64 169.254.169.254
        assert!(is_blocked_ip("2002:7f00:1::".parse().unwrap())); // 6to4 127.0.0.1
        assert!(!is_blocked_ip("64:ff9b::808:808".parse().unwrap())); // NAT64 8.8.8.8

        // Public IPs allowed
        assert!(!is_blocked_ip("8.8.8.8".parse().unwrap()));
        assert!(!is_blocked_ip("1.1.1.1".parse().unwrap()));
        assert!(!is_blocked_ip("2606:4700:4700::1111".parse().unwrap()));
    }

    #[test]
    fn validates_webhook_urls_and_respects_private_ip_flag() {
        assert!(validate_webhook_url("https://hooks.example.com/openflow", false).is_ok());
        assert!(validate_webhook_url("ftp://hooks.example.com/openflow", false).is_err());
        assert!(validate_webhook_url("https://user:pass@hooks.example.com/hook", false).is_err());
        assert!(validate_webhook_url("http://localhost:8123/api/webhook", false).is_err());
        assert!(validate_webhook_url("http://192.168.1.50:5678/webhook", false).is_err());
        assert!(validate_webhook_url("http://169.254.169.254/latest/meta-data", false).is_err());

        // Local LAN / localhost permitted when allow_private_ips = true
        assert!(validate_webhook_url("http://localhost:8123/api/webhook", true).is_ok());
        assert!(validate_webhook_url("http://192.168.1.50:5678/webhook", true).is_ok());
    }

    #[test]
    fn signs_webhook_payload_deterministically_with_sha256() {
        // RFC 4231 Test Case 2: key = "Jefe", data = "what do ya want for nothing?"
        let rfc_digest = hmac_sha256(b"Jefe", b"what do ya want for nothing?");
        assert_eq!(
            hex::encode(rfc_digest),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );

        let sig = sign_webhook_payload("whsec_test_secret", 1700000000, br#"{"hello":"world"}"#);
        assert!(sig.starts_with("sha256="));
        assert_eq!(sig.len(), 7 + 64);
        assert_eq!(
            sig,
            sign_webhook_payload("whsec_test_secret", 1700000000, br#"{"hello":"world"}"#)
        );
        assert_ne!(
            sig,
            sign_webhook_payload("whsec_other_secret", 1700000000, br#"{"hello":"world"}"#)
        );
    }
}
