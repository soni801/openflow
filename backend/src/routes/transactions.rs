use axum::{
    Json,
    extract::{Path, Query, State},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::{
    auth::{AppState, AuthContext},
    error::AppError,
};

#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct TransactionResponse {
    pub id: Uuid,
    pub account_id: Uuid,
    pub account_name: String,
    pub status: String,
    pub booking_date: NaiveDate,
    pub value_date: Option<NaiveDate>,
    pub amount_minor: i64,
    pub currency: String,
    pub original_amount_minor: Option<i64>,
    pub original_currency: Option<String>,
    pub base_amount_minor: i64,
    pub fx_rate_used: f64,
    pub merchant_raw: Option<String>,
    pub merchant_normalized: Option<String>,
    pub counterparty_iban: Option<String>,
    pub remittance_info: Option<String>,
    pub mcc: Option<String>,
    pub kind: String,
    pub category_id: Option<Uuid>,
    pub categorization_source: String,
    pub categorization_confidence: Option<f32>,
    pub is_category_locked: bool,
    pub notes: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct TransactionDetailResponse {
    pub id: Uuid,
    pub account_id: Uuid,
    pub account_name: String,
    pub external_transaction_id: Option<String>,
    pub entry_reference: Option<String>,
    pub status: String,
    pub booking_date: NaiveDate,
    pub value_date: Option<NaiveDate>,
    pub amount_minor: i64,
    pub currency: String,
    pub original_amount_minor: Option<i64>,
    pub original_currency: Option<String>,
    pub base_amount_minor: i64,
    pub fx_rate_used: f64,
    pub merchant_raw: Option<String>,
    pub merchant_normalized: Option<String>,
    pub counterparty_iban: Option<String>,
    pub remittance_info: Option<String>,
    pub mcc: Option<String>,
    pub kind: String,
    pub category_id: Option<Uuid>,
    pub categorization_source: String,
    pub categorization_confidence: Option<f32>,
    pub is_category_locked: bool,
    pub notes: Option<String>,
    pub raw_payload: Option<serde_json::Value>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct ListTransactionsQuery {
    pub account_id: Option<Uuid>,
    pub status: Option<String>,
    pub kind: Option<String>,
    pub date_from: Option<NaiveDate>,
    pub date_to: Option<NaiveDate>,
    pub search: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ListTransactionsResponse {
    pub items: Vec<TransactionResponse>,
    pub next_cursor: Option<String>,
}

fn encode_cursor(booking_date: NaiveDate, id: Uuid) -> String {
    let raw = format!("{}|{id}", booking_date.format("%Y-%m-%d"));
    URL_SAFE_NO_PAD.encode(raw.as_bytes())
}

fn decode_cursor(cursor: &str) -> Result<(NaiveDate, Uuid), AppError> {
    let bytes = URL_SAFE_NO_PAD
        .decode(cursor.trim())
        .map_err(|_| AppError::BadRequest("Invalid pagination cursor.".to_string()))?;
    let s = String::from_utf8(bytes)
        .map_err(|_| AppError::BadRequest("Invalid pagination cursor.".to_string()))?;
    let mut parts = s.splitn(2, '|');
    let date_str = parts
        .next()
        .ok_or_else(|| AppError::BadRequest("Invalid pagination cursor.".to_string()))?;
    let id_str = parts
        .next()
        .ok_or_else(|| AppError::BadRequest("Invalid pagination cursor.".to_string()))?;
    let date = NaiveDate::parse_from_str(date_str, "%Y-%m-%d")
        .map_err(|_| AppError::BadRequest("Invalid pagination cursor date.".to_string()))?;
    let id = Uuid::parse_str(id_str)
        .map_err(|_| AppError::BadRequest("Invalid pagination cursor ID.".to_string()))?;
    Ok((date, id))
}

#[utoipa::path(
    get,
    path = "/api/v1/transactions",
    tag = "Transactions",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(ListTransactionsQuery),
    responses(
        (status = 200, description = "List transactions with keyset cursor pagination", body = ListTransactionsResponse),
        (status = 400, description = "Invalid filter or cursor", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_transactions(
    State(state): State<AppState>,
    auth: AuthContext,
    Query(query): Query<ListTransactionsQuery>,
) -> Result<Json<ListTransactionsResponse>, AppError> {
    auth.require_scope("read:transactions")?;

    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let fetch_limit = limit + 1;

    let (cursor_date, cursor_id) = match query.cursor.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(c) => {
            let (d, id) = decode_cursor(c)?;
            (Some(d), Some(id))
        }
        None => (None, None),
    };

    let search_pattern = query
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{s}%"));

    let status_filter = query
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let kind_filter = query
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut items = sqlx::query_as::<_, TransactionResponse>(
        r#"
        SELECT
            t.id,
            t.account_id,
            COALESCE(a.display_name, a.name) AS account_name,
            t.status,
            t.booking_date,
            t.value_date,
            t.amount_minor,
            TRIM(t.currency) AS currency,
            t.original_amount_minor,
            TRIM(t.original_currency) AS original_currency,
            t.base_amount_minor,
            t.fx_rate_used::DOUBLE PRECISION AS fx_rate_used,
            t.merchant_raw,
            t.merchant_normalized,
            t.counterparty_iban,
            t.remittance_info,
            t.mcc,
            t.kind,
            t.category_id,
            t.categorization_source,
            t.categorization_confidence,
            t.is_category_locked,
            t.notes,
            t.created_at,
            t.updated_at
        FROM transactions t
        JOIN accounts a ON a.id = t.account_id
        WHERE t.user_id = $1
          AND ($2::UUID IS NULL OR t.account_id = $2)
          AND ($3::TEXT IS NULL OR t.status = $3)
          AND ($4::TEXT IS NULL OR t.kind = $4)
          AND ($5::DATE IS NULL OR t.booking_date >= $5)
          AND ($6::DATE IS NULL OR t.booking_date <= $6)
          AND (
              $7::TEXT IS NULL
              OR COALESCE(t.merchant_raw, '') ILIKE $7
              OR COALESCE(t.remittance_info, '') ILIKE $7
              OR COALESCE(t.notes, '') ILIKE $7
          )
          AND (
              $8::DATE IS NULL
              OR (t.booking_date, t.id) < ($8, $9)
          )
        ORDER BY t.booking_date DESC, t.id DESC
        LIMIT $10
        "#,
    )
    .bind(auth.user_id)
    .bind(query.account_id)
    .bind(status_filter)
    .bind(kind_filter)
    .bind(query.date_from)
    .bind(query.date_to)
    .bind(search_pattern)
    .bind(cursor_date)
    .bind(cursor_id)
    .bind(fetch_limit)
    .fetch_all(&state.db)
    .await?;

    let next_cursor = if items.len() > limit as usize {
        items.truncate(limit as usize);
        items
            .last()
            .map(|last| encode_cursor(last.booking_date, last.id))
    } else {
        None
    };

    Ok(Json(ListTransactionsResponse { items, next_cursor }))
}

#[utoipa::path(
    get,
    path = "/api/v1/transactions/{id}",
    tag = "Transactions",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Transaction ID")),
    responses(
        (status = 200, description = "Transaction details including raw bank payload", body = TransactionDetailResponse),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Transaction not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn get_transaction(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
) -> Result<Json<TransactionDetailResponse>, AppError> {
    auth.require_scope("read:transactions")?;

    let tx = sqlx::query_as::<_, TransactionDetailResponse>(
        r#"
        SELECT
            t.id,
            t.account_id,
            COALESCE(a.display_name, a.name) AS account_name,
            t.external_transaction_id,
            t.entry_reference,
            t.status,
            t.booking_date,
            t.value_date,
            t.amount_minor,
            TRIM(t.currency) AS currency,
            t.original_amount_minor,
            TRIM(t.original_currency) AS original_currency,
            t.base_amount_minor,
            t.fx_rate_used::DOUBLE PRECISION AS fx_rate_used,
            t.merchant_raw,
            t.merchant_normalized,
            t.counterparty_iban,
            t.remittance_info,
            t.mcc,
            t.kind,
            t.category_id,
            t.categorization_source,
            t.categorization_confidence,
            t.is_category_locked,
            t.notes,
            t.raw_payload,
            t.created_at,
            t.updated_at
        FROM transactions t
        JOIN accounts a ON a.id = t.account_id
        WHERE t.id = $1 AND t.user_id = $2
        "#,
    )
    .bind(id)
    .bind(auth.user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("Transaction not found.".to_string()))?;

    Ok(Json(tx))
}
