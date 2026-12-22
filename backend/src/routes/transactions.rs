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
    services::categorization::{
        CategorizableTx, RuleProposal, build_rule_proposal, release_transfer_partners, rule_matches,
    },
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
    pub transfer_pair_id: Option<Uuid>,
    pub category_id: Option<Uuid>,
    pub category_name: Option<String>,
    pub category_color: Option<String>,
    pub suggested_category_id: Option<Uuid>,
    pub suggested_category_name: Option<String>,
    pub matched_rule_id: Option<Uuid>,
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
    pub transfer_pair_id: Option<Uuid>,
    pub category_id: Option<Uuid>,
    pub category_name: Option<String>,
    pub category_color: Option<String>,
    pub suggested_category_id: Option<Uuid>,
    pub suggested_category_name: Option<String>,
    pub matched_rule_id: Option<Uuid>,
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
    pub category_id: Option<Uuid>,
    pub uncategorized: Option<bool>,
    pub needs_review: Option<bool>,
    pub date_from: Option<NaiveDate>,
    pub date_to: Option<NaiveDate>,
    pub search: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateTransactionRequest {
    pub category_id: Option<Uuid>,
    #[serde(default)]
    pub clear_category: bool,
    pub kind: Option<String>,
    pub is_category_locked: Option<bool>,
    pub notes: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct UpdateTransactionResponse {
    pub transaction: TransactionDetailResponse,
    pub rule_proposal: Option<RuleProposal>,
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

pub async fn query_transactions(
    db: &sqlx::PgPool,
    user_id: Uuid,
    query: &ListTransactionsQuery,
) -> Result<ListTransactionsResponse, AppError> {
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
            t.transfer_pair_id,
            t.category_id,
            c.name AS category_name,
            c.color AS category_color,
            t.suggested_category_id,
            sc.name AS suggested_category_name,
            t.matched_rule_id,
            t.categorization_source,
            t.categorization_confidence,
            t.is_category_locked,
            t.notes,
            t.created_at,
            t.updated_at
        FROM transactions t
        JOIN accounts a ON a.id = t.account_id
        LEFT JOIN categories c ON c.id = t.category_id
        LEFT JOIN categories sc ON sc.id = t.suggested_category_id
        WHERE t.user_id = $1
          AND ($2::UUID IS NULL OR t.account_id = $2)
          AND ($3::TEXT IS NULL OR t.status = $3)
          AND ($4::TEXT IS NULL OR t.kind = $4)
          AND ($5::DATE IS NULL OR t.booking_date >= $5)
          AND ($6::DATE IS NULL OR t.booking_date <= $6)
          AND (
              $7::TEXT IS NULL
              OR COALESCE(t.merchant_raw, '') ILIKE $7
              OR COALESCE(t.merchant_normalized, '') ILIKE $7
              OR COALESCE(t.remittance_info, '') ILIKE $7
              OR COALESCE(t.notes, '') ILIKE $7
          )
          AND (
              $8::DATE IS NULL
              OR (t.booking_date, t.id) < ($8, $9)
          )
          AND ($11::UUID IS NULL OR t.category_id = $11)
          AND ($12::BOOLEAN IS NOT TRUE OR t.category_id IS NULL)
          AND ($13::BOOLEAN IS NOT TRUE OR (t.category_id IS NULL AND t.suggested_category_id IS NOT NULL))
        ORDER BY t.booking_date DESC, t.id DESC
        LIMIT $10
        "#,
    )
    .bind(user_id)
    .bind(query.account_id)
    .bind(status_filter)
    .bind(kind_filter)
    .bind(query.date_from)
    .bind(query.date_to)
    .bind(search_pattern)
    .bind(cursor_date)
    .bind(cursor_id)
    .bind(fetch_limit)
    .bind(query.category_id)
    .bind(query.uncategorized)
    .bind(query.needs_review)
    .fetch_all(db)
    .await?;

    let next_cursor = if items.len() > limit as usize {
        items.truncate(limit as usize);
        items
            .last()
            .map(|last| encode_cursor(last.booking_date, last.id))
    } else {
        None
    };

    Ok(ListTransactionsResponse { items, next_cursor })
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
    let res = query_transactions(&state.db, auth.user_id, &query).await?;
    Ok(Json(res))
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
            t.transfer_pair_id,
            t.category_id,
            c.name AS category_name,
            c.color AS category_color,
            t.suggested_category_id,
            sc.name AS suggested_category_name,
            t.matched_rule_id,
            t.categorization_source,
            t.categorization_confidence,
            t.is_category_locked,
            t.notes,
            t.raw_payload,
            t.created_at,
            t.updated_at
        FROM transactions t
        JOIN accounts a ON a.id = t.account_id
        LEFT JOIN categories c ON c.id = t.category_id
        LEFT JOIN categories sc ON sc.id = t.suggested_category_id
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

#[derive(sqlx::FromRow)]
struct UnlockedPeerRow {
    id: Uuid,
    account_id: Uuid,
    amount_minor: i64,
    merchant_raw: Option<String>,
    merchant_normalized: Option<String>,
    counterparty_iban: Option<String>,
    remittance_info: Option<String>,
    mcc: Option<String>,
}

/// Income and expense must not be mixed. Transfers and ignored transactions accept any category.
fn category_fits_transaction(category_kind: &str, transaction_kind: &str) -> bool {
    !matches!(
        (category_kind, transaction_kind),
        ("income", "expense") | ("expense", "income")
    )
}

#[utoipa::path(
    patch,
    path = "/api/v1/transactions/{id}",
    tag = "Transactions",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Transaction ID")),
    request_body = UpdateTransactionRequest,
    responses(
        (status = 200, description = "Transaction updated with optional rule proposal", body = UpdateTransactionResponse),
        (status = 400, description = "Invalid transaction update", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Transaction not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn apply_transaction_update(
    db: &sqlx::PgPool,
    auth: &AuthContext,
    id: Uuid,
    req: UpdateTransactionRequest,
) -> Result<UpdateTransactionResponse, AppError> {
    if let Some(ref k) = req.kind
        && !matches!(k.as_str(), "expense" | "income" | "transfer" | "ignored")
    {
        return Err(AppError::BadRequest(
            "kind must be one of: expense, income, transfer, ignored.".to_string(),
        ));
    }

    let mut db_tx = db.begin().await?;

    let existing = sqlx::query_as::<_, TransactionDetailResponse>(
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
            t.transfer_pair_id,
            t.category_id,
            c.name AS category_name,
            c.color AS category_color,
            t.suggested_category_id,
            sc.name AS suggested_category_name,
            t.matched_rule_id,
            t.categorization_source,
            t.categorization_confidence,
            t.is_category_locked,
            t.notes,
            t.raw_payload,
            t.created_at,
            t.updated_at
        FROM transactions t
        JOIN accounts a ON a.id = t.account_id
        LEFT JOIN categories c ON c.id = t.category_id
        LEFT JOIN categories sc ON sc.id = t.suggested_category_id
        WHERE t.id = $1 AND t.user_id = $2
        "#,
    )
    .bind(id)
    .bind(auth.user_id)
    .fetch_optional(&mut *db_tx)
    .await?
    .ok_or_else(|| AppError::NotFound("Transaction not found.".to_string()))?;

    let next_category_id = if req.clear_category {
        None
    } else if req.category_id.is_some() {
        req.category_id
    } else {
        existing.category_id
    };

    let next_kind = req.kind.clone().unwrap_or_else(|| existing.kind.clone());
    let category_changed = next_category_id != existing.category_id;
    let kind_changed = next_kind != existing.kind;
    let classification_changed = category_changed || kind_changed || req.clear_category;

    if let Some(category_id) = next_category_id {
        let category_kind: String =
            sqlx::query_scalar("SELECT kind FROM categories WHERE id = $1 AND user_id = $2")
                .bind(category_id)
                .bind(auth.user_id)
                .fetch_optional(&mut *db_tx)
                .await?
                .ok_or_else(|| {
                    AppError::BadRequest("Selected category was not found.".to_string())
                })?;
        // Transactions that already have a mismatch can still be edited in other ways
        if classification_changed && !category_fits_transaction(&category_kind, &next_kind) {
            return Err(AppError::BadRequest(format!(
                "An {category_kind} category cannot be used on an {next_kind} transaction."
            )));
        }
    }

    let next_locked = if let Some(explicit_lock) = req.is_category_locked {
        explicit_lock
    } else if classification_changed {
        true
    } else {
        existing.is_category_locked
    };

    let (next_source, next_confidence, next_matched_rule_id, next_suggested_id) =
        if req.clear_category {
            ("uncategorized".to_string(), None, None, None)
        } else if classification_changed {
            ("manual".to_string(), Some(1.0_f32), None, None)
        } else {
            (
                existing.categorization_source.clone(),
                existing.categorization_confidence,
                existing.matched_rule_id,
                existing.suggested_category_id,
            )
        };

    let next_notes = match req.notes {
        Some(n) => {
            let t = n.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        }
        None => existing.notes.clone(),
    };

    if classification_changed
        && let Some(prev_rule_id) = existing.matched_rule_id
    {
        sqlx::query(
            "UPDATE categorization_rules SET override_count = override_count + 1 WHERE id = $1 AND user_id = $2",
        )
        .bind(prev_rule_id)
        .bind(auth.user_id)
        .execute(&mut *db_tx)
        .await?;
    }

    let clear_transfer_pair = existing.transfer_pair_id.is_some() && next_kind != "transfer";
    if clear_transfer_pair {
        release_transfer_partners(&mut db_tx, auth.user_id, &[id]).await?;
    }

    sqlx::query(
        r#"
        UPDATE transactions
        SET category_id = $1,
            kind = $2,
            is_category_locked = $3,
            categorization_source = $4,
            categorization_confidence = $5,
            matched_rule_id = $6,
            suggested_category_id = $7,
            notes = $8,
            transfer_pair_id = CASE WHEN $9 THEN NULL ELSE transfer_pair_id END,
            updated_at = now()
        WHERE id = $10 AND user_id = $11
        "#,
    )
    .bind(next_category_id)
    .bind(&next_kind)
    .bind(next_locked)
    .bind(&next_source)
    .bind(next_confidence)
    .bind(next_matched_rule_id)
    .bind(next_suggested_id)
    .bind(&next_notes)
    .bind(clear_transfer_pair)
    .bind(id)
    .bind(auth.user_id)
    .execute(&mut *db_tx)
    .await?;

    let cat_tx = CategorizableTx {
        id: existing.id,
        account_id: existing.account_id,
        amount_minor: existing.amount_minor,
        merchant_raw: existing.merchant_raw.clone(),
        merchant_normalized: existing.merchant_normalized.clone(),
        counterparty_iban: existing.counterparty_iban.clone(),
        remittance_info: existing.remittance_info.clone(),
        mcc: existing.mcc.clone(),
    };

    let proposal_parts = next_category_id
        .filter(|_| classification_changed)
        .and_then(|cid| build_rule_proposal(&cat_tx, cid, Some(next_kind.clone())));

    if classification_changed {
        let extracted_features = proposal_parts
            .as_ref()
            .and_then(|(_, cond)| serde_json::to_value(cond).ok());
        sqlx::query(
            r#"
            INSERT INTO categorization_feedback (
                user_id, transaction_id, previous_category_id, new_category_id, extracted_features
            )
            VALUES ($1, $2, $3, $4, $5)
            "#,
        )
        .bind(auth.user_id)
        .bind(id)
        .bind(existing.category_id)
        .bind(next_category_id)
        .bind(extracted_features)
        .execute(&mut *db_tx)
        .await?;
    }

    let (actor_type, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'transaction.updated', 'transaction', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type)
    .bind(actor_id)
    .bind(id)
    .bind(serde_json::json!({
        "category_id": next_category_id,
        "kind": next_kind,
        "is_category_locked": next_locked,
        "notes": next_notes,
    }))
    .execute(&mut *db_tx)
    .await?;

    let updated = sqlx::query_as::<_, TransactionDetailResponse>(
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
            t.transfer_pair_id,
            t.category_id,
            c.name AS category_name,
            c.color AS category_color,
            t.suggested_category_id,
            sc.name AS suggested_category_name,
            t.matched_rule_id,
            t.categorization_source,
            t.categorization_confidence,
            t.is_category_locked,
            t.notes,
            t.raw_payload,
            t.created_at,
            t.updated_at
        FROM transactions t
        JOIN accounts a ON a.id = t.account_id
        LEFT JOIN categories c ON c.id = t.category_id
        LEFT JOIN categories sc ON sc.id = t.suggested_category_id
        WHERE t.id = $1 AND t.user_id = $2
        "#,
    )
    .bind(id)
    .bind(auth.user_id)
    .fetch_one(&mut *db_tx)
    .await?;

    let rule_proposal = if let (Some(cid), Some((suggested_name, conditions))) =
        (next_category_id, proposal_parts)
    {
        let peers = sqlx::query_as::<_, UnlockedPeerRow>(
            r#"
            SELECT id, account_id, amount_minor, merchant_raw, merchant_normalized,
                   counterparty_iban, remittance_info, mcc
            FROM transactions
            WHERE user_id = $1
              AND id <> $2
              AND is_category_locked = false
              AND kind <> 'transfer'
              AND kind <> 'ignored'
              AND (category_id IS NULL OR category_id <> $3)
            "#,
        )
        .bind(auth.user_id)
        .bind(id)
        .bind(cid)
        .fetch_all(&mut *db_tx)
        .await?;

        let matching_unlocked_count = peers
            .into_iter()
            .filter(|p| {
                rule_matches(
                    &conditions,
                    &CategorizableTx {
                        id: p.id,
                        account_id: p.account_id,
                        amount_minor: p.amount_minor,
                        merchant_raw: p.merchant_raw.clone(),
                        merchant_normalized: p.merchant_normalized.clone(),
                        counterparty_iban: p.counterparty_iban.clone(),
                        remittance_info: p.remittance_info.clone(),
                        mcc: p.mcc.clone(),
                    },
                )
            })
            .count() as i64;

        Some(RuleProposal {
            suggested_name,
            conditions,
            target_category_id: cid,
            target_kind: Some(next_kind),
            matching_unlocked_count,
        })
    } else {
        None
    };

    db_tx.commit().await?;

    Ok(UpdateTransactionResponse {
        transaction: updated,
        rule_proposal,
    })
}

#[utoipa::path(
    patch,
    path = "/api/v1/transactions/{id}",
    tag = "Transactions",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Transaction ID")),
    request_body = UpdateTransactionRequest,
    responses(
        (status = 200, description = "Transaction updated with optional rule proposal", body = UpdateTransactionResponse),
        (status = 400, description = "Invalid transaction update", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Transaction not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn update_transaction(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateTransactionRequest>,
) -> Result<Json<UpdateTransactionResponse>, AppError> {
    auth.require_scope("write:transactions")?;
    let res = apply_transaction_update(&state.db, &auth, id, req).await?;
    Ok(Json(res))
}
