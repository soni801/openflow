use axum::{
    body::{Body, to_bytes},
    extract::{Request, State},
    http::{HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    auth::{AppState, resolve_user_id_from_headers},
    error::AppError,
};

const IDEMPOTENCY_HEADER: &str = "idempotency-key";
const REPLAY_HEADER: &str = "idempotent-replayed";
/// Stored while the first request is still running, before there is a response to replay.
const STATUS_IN_PROGRESS: i16 = 0;
const MAX_KEY_LENGTH: usize = 255;
const MAX_BODY_BYTES: usize = 2 * 1024 * 1024; // 2 MiB

#[derive(sqlx::FromRow)]
struct IdempotencyRecordRow {
    method: String,
    path: String,
    request_hash: String,
    status_code: i16,
    content_type: String,
    response_body: Vec<u8>,
}

/// Computes a deterministic SHA-256 hash over HTTP method, path+query, and request body bytes.
pub fn compute_request_hash(method: &str, path_and_query: &str, body: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(method.as_bytes());
    hasher.update(b"\n");
    hasher.update(path_and_query.as_bytes());
    hasher.update(b"\n");
    hasher.update(body);
    hex::encode(hasher.finalize())
}

fn is_sensitive_path(path: &str) -> bool {
    path == "/api/v1/tokens"
        || path.starts_with("/api/v1/tokens/")
        || path.starts_with("/api/v1/auth/")
        || path.starts_with("/api/v1/security/")
        || path.starts_with("/api/v1/profile")
        || path.starts_with("/api/v1/shares")
        || path.starts_with("/api/v1/webhooks")
        || path.starts_with("/api/v1/admin/")
}

/// Axum middleware providing `Idempotency-Key` replay & payload-conflict protection on mutating routes.
pub async fn idempotency_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    if !matches!(req.method(), &Method::POST | &Method::PUT | &Method::PATCH) {
        return next.run(req).await;
    }

    if is_sensitive_path(req.uri().path()) {
        return next.run(req).await;
    }

    let Some(raw_key) = req.headers().get(IDEMPOTENCY_HEADER) else {
        return next.run(req).await;
    };

    let Ok(key_str) = raw_key.to_str() else {
        return AppError::BadRequest("Invalid Idempotency-Key header.".to_string()).into_response();
    };
    let key = key_str.trim().to_string();
    if key.is_empty() || key.len() > MAX_KEY_LENGTH {
        return AppError::BadRequest(format!(
            "Idempotency-Key must be between 1 and {MAX_KEY_LENGTH} characters."
        ))
        .into_response();
    }

    let user_id = match resolve_user_id_from_headers(&state.db, req.headers()).await {
        Ok(Some(uid)) => uid,
        Ok(None) => return next.run(req).await,
        Err(err) => return err.into_response(),
    };

    let (parts, body) = req.into_parts();
    let method = parts.method.as_str().to_string();
    let path_and_query = parts
        .uri
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_else(|| parts.uri.path().to_string());

    let workspace_owner = parts
        .headers
        .get("x-workspace-owner")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .unwrap_or("");
    let hash_path = if workspace_owner.is_empty() {
        path_and_query.clone()
    } else {
        format!("{path_and_query}|ws={workspace_owner}")
    };

    let body_bytes = match to_bytes(body, MAX_BODY_BYTES).await {
        Ok(bytes) => bytes,
        Err(_) => {
            return AppError::BadRequest("Request body exceeds idempotency buffer limit.".to_string())
                .into_response();
        }
    };

    let request_hash = compute_request_hash(&method, &hash_path, &body_bytes);

    match reserve_idempotency_key(&state, user_id, &key, &method, &path_and_query, &request_hash).await
    {
        Ok(true) => {
            let request = Request::from_parts(parts, Body::from(body_bytes));
            // Spawned so that a client disconnect cannot leave the key reserved without a response
            let task = tokio::spawn(run_and_store_response(state, user_id, key, request, next));
            return task.await.unwrap_or_else(|err| {
                AppError::Internal(format!("Idempotent request failed: {err}")).into_response()
            });
        }
        Ok(false) => {}
        Err(err) => return AppError::Database(err).into_response(),
    }

    if !workspace_owner.is_empty() && workspace_owner != user_id.to_string() {
        match has_write_share(&state, workspace_owner, user_id).await {
            Ok(true) => {}
            Ok(false) => {
                return AppError::Forbidden(
                    "You do not have write access to this workspace.".to_string(),
                )
                .into_response();
            }
            Err(err) => return AppError::Database(err).into_response(),
        }
    }

    let existing = sqlx::query_as::<_, IdempotencyRecordRow>(
        r#"
        SELECT method, path, request_hash, status_code, content_type, response_body
        FROM idempotency_keys
        WHERE user_id = $1
          AND idempotency_key = $2
          AND expires_at > now()
        "#,
    )
    .bind(user_id)
    .bind(&key)
    .fetch_optional(&state.db)
    .await;

    match existing {
        Ok(Some(record)) => {
            if record.method != method
                || record.path != path_and_query
                || record.request_hash != request_hash
            {
                return AppError::Conflict(
                    "Idempotency-Key was already used with a different request payload or endpoint."
                        .to_string(),
                )
                .into_response();
            }

            if record.status_code == STATUS_IN_PROGRESS {
                return AppError::Conflict(
                    "A request with this Idempotency-Key is still being processed.".to_string(),
                )
                .into_response();
            }

            let status = StatusCode::from_u16(record.status_code as u16)
                .unwrap_or(StatusCode::OK);
            let mut response = Response::builder().status(status);
            if let Ok(ct) = HeaderValue::from_str(&record.content_type) {
                response = response.header(header::CONTENT_TYPE, ct);
            }
            response = response.header(REPLAY_HEADER, "true");
            response
                .body(Body::from(record.response_body))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
        // The first request failed and released the key in the meantime
        Ok(None) => AppError::Conflict(
            "The original request with this Idempotency-Key failed. Please try again.".to_string(),
        )
        .into_response(),
        Err(err) => AppError::Database(err).into_response(),
    }
}

/// Claims the key for this request. Returns `false` if another request already holds it.
async fn reserve_idempotency_key(
    state: &AppState,
    user_id: Uuid,
    key: &str,
    method: &str,
    path: &str,
    request_hash: &str,
) -> Result<bool, sqlx::Error> {
    let result = sqlx::query(
        r#"
        INSERT INTO idempotency_keys (
            user_id, idempotency_key, method, path, request_hash,
            status_code, response_body, created_at, expires_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, ''::BYTEA, now(), now() + INTERVAL '10 minutes')
        ON CONFLICT (user_id, idempotency_key) DO UPDATE SET
            method = EXCLUDED.method,
            path = EXCLUDED.path,
            request_hash = EXCLUDED.request_hash,
            status_code = EXCLUDED.status_code,
            response_body = EXCLUDED.response_body,
            created_at = now(),
            expires_at = EXCLUDED.expires_at
        WHERE idempotency_keys.expires_at <= now()
        "#,
    )
    .bind(user_id)
    .bind(key)
    .bind(method)
    .bind(path)
    .bind(request_hash)
    .bind(STATUS_IN_PROGRESS)
    .execute(&state.db)
    .await?;
    Ok(result.rows_affected() == 1)
}

async fn release_idempotency_key(state: &AppState, user_id: Uuid, key: &str) {
    let result = sqlx::query(
        "DELETE FROM idempotency_keys WHERE user_id = $1 AND idempotency_key = $2 AND status_code = $3",
    )
    .bind(user_id)
    .bind(key)
    .bind(STATUS_IN_PROGRESS)
    .execute(&state.db)
    .await;
    if let Err(err) = result {
        tracing::warn!(error = %err, "Failed to release idempotency key");
    }
}

/// Stored responses are replayed before the route checks permissions, so check the share here.
async fn has_write_share(
    state: &AppState,
    workspace_owner: &str,
    user_id: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        r#"
        SELECT EXISTS (
            SELECT 1 FROM workspace_shares
            WHERE owner_user_id::TEXT = lower($1)
              AND shared_with_user_id = $2
              AND permission = 'write'
        )
        "#,
    )
    .bind(workspace_owner)
    .bind(user_id)
    .fetch_one(&state.db)
    .await
}

async fn run_and_store_response(
    state: AppState,
    user_id: Uuid,
    key: String,
    request: Request,
    next: Next,
) -> Response {
    let response = next.run(request).await;

    if !response.status().is_success() {
        release_idempotency_key(&state, user_id, &key).await;
        return response;
    }

    let (resp_parts, resp_body) = response.into_parts();
    let resp_bytes = match to_bytes(resp_body, MAX_BODY_BYTES).await {
        Ok(bytes) => bytes,
        Err(_) => {
            return AppError::Internal("Response body exceeded idempotency buffer limit.".to_string())
                .into_response();
        }
    };

    let status_code = resp_parts.status.as_u16() as i16;
    let content_type = resp_parts
        .headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/json")
        .to_string();

    if let Err(err) = store_idempotency_record(
        &state,
        user_id,
        &key,
        status_code,
        &content_type,
        &resp_bytes,
    )
    .await
    {
        tracing::warn!(error = %err, "Failed to persist idempotency key record");
    }

    Response::from_parts(resp_parts, Body::from(resp_bytes))
}

async fn store_idempotency_record(
    state: &AppState,
    user_id: Uuid,
    key: &str,
    status_code: i16,
    content_type: &str,
    response_body: &[u8],
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        UPDATE idempotency_keys
        SET status_code = $3,
            content_type = $4,
            response_body = $5,
            expires_at = now() + INTERVAL '24 hours'
        WHERE user_id = $1 AND idempotency_key = $2
        "#,
    )
    .bind(user_id)
    .bind(key)
    .bind(status_code)
    .bind(content_type)
    .bind(response_body)
    .execute(&state.db)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{compute_request_hash, is_sensitive_path};

    #[test]
    fn sensitive_paths_bypass_idempotency() {
        assert!(is_sensitive_path("/api/v1/security/totp/setup"));
        assert!(is_sensitive_path("/api/v1/security/totp/confirm"));
        assert!(is_sensitive_path("/api/v1/auth/login"));
        assert!(is_sensitive_path("/api/v1/auth/invitations/accept"));
        assert!(is_sensitive_path("/api/v1/admin/invitations"));
        assert!(is_sensitive_path("/api/v1/tokens"));
        assert!(is_sensitive_path("/api/v1/tokens/123"));

        assert!(!is_sensitive_path("/api/v1/categories"));
        assert!(!is_sensitive_path("/api/v1/transactions/1"));
        assert!(!is_sensitive_path("/api/v1/budget/plan"));
    }

    #[test]
    fn request_hash_is_deterministic_and_sensitive() {
        let h1 = compute_request_hash("POST", "/api/v1/categories", br#"{"name":"Coffee"}"#);
        let h2 = compute_request_hash("POST", "/api/v1/categories", br#"{"name":"Coffee"}"#);
        let h_diff_body = compute_request_hash("POST", "/api/v1/categories", br#"{"name":"Tea"}"#);
        let h_diff_path =
            compute_request_hash("POST", "/api/v1/categorization-rules", br#"{"name":"Coffee"}"#);
        let h_diff_method =
            compute_request_hash("PATCH", "/api/v1/categories", br#"{"name":"Coffee"}"#);

        assert_eq!(h1, h2);
        assert_ne!(h1, h_diff_body);
        assert_ne!(h1, h_diff_path);
        assert_ne!(h1, h_diff_method);
    }
}
