use axum::{
    Json,
    extract::{Path, Query, State},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::{
    auth::{AppState, AuthContext},
    error::AppError,
};

#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
pub struct AccountResponse {
    pub id: Uuid,
    pub connection_id: Option<Uuid>,
    pub iban: Option<String>,
    pub bban: Option<String>,
    pub name: String,
    pub display_name: Option<String>,
    pub account_type: String,
    pub currency: String,
    pub booked_balance_minor: i64,
    pub available_balance_minor: i64,
    pub include_in_budget: bool,
    pub include_in_safe_to_spend: bool,
    pub is_archived: bool,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize, IntoParams)]
pub struct ListAccountsQuery {
    #[serde(default)]
    pub include_archived: bool,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct UpdateAccountRequest {
    pub display_name: Option<String>,
    pub account_type: Option<String>,
    pub include_in_budget: Option<bool>,
    pub include_in_safe_to_spend: Option<bool>,
    pub is_archived: Option<bool>,
}

pub async fn query_accounts(
    db: &sqlx::PgPool,
    user_id: Uuid,
    include_archived: bool,
) -> Result<Vec<AccountResponse>, AppError> {
    let accounts = sqlx::query_as::<_, AccountResponse>(
        r#"
        SELECT id, connection_id, iban, bban, name, display_name, account_type,
               TRIM(currency) AS currency, booked_balance_minor, available_balance_minor,
               include_in_budget, include_in_safe_to_spend, is_archived, updated_at
        FROM accounts
        WHERE user_id = $1
          AND ($2 = true OR is_archived = false)
        ORDER BY is_archived ASC, created_at ASC
        "#,
    )
    .bind(user_id)
    .bind(include_archived)
    .fetch_all(db)
    .await?;

    Ok(accounts)
}

#[utoipa::path(
    get,
    path = "/api/v1/accounts",
    tag = "Accounts",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(ListAccountsQuery),
    responses(
        (status = 200, description = "List user bank accounts", body = Vec<AccountResponse>),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails)
    )
)]
pub async fn list_accounts(
    State(state): State<AppState>,
    auth: AuthContext,
    Query(query): Query<ListAccountsQuery>,
) -> Result<Json<Vec<AccountResponse>>, AppError> {
    auth.require_scope("read:accounts")?;
    let accounts = query_accounts(&state.db, auth.user_id, query.include_archived).await?;
    Ok(Json(accounts))
}

#[utoipa::path(
    patch,
    path = "/api/v1/accounts/{id}",
    tag = "Accounts",
    security(("bearer_auth" = []), ("cookie_auth" = [])),
    params(("id" = Uuid, Path, description = "Account ID")),
    request_body = UpdateAccountRequest,
    responses(
        (status = 200, description = "Account updated", body = AccountResponse),
        (status = 400, description = "Invalid account update", body = crate::error::ProblemDetails),
        (status = 401, description = "Unauthorized", body = crate::error::ProblemDetails),
        (status = 404, description = "Account not found", body = crate::error::ProblemDetails)
    )
)]
pub async fn update_account(
    State(state): State<AppState>,
    auth: AuthContext,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateAccountRequest>,
) -> Result<Json<AccountResponse>, AppError> {
    auth.require_scope("write:budget")?;

    if let Some(ref acc_type) = req.account_type
        && !matches!(acc_type.as_str(), "checking" | "savings" | "credit_card")
    {
        return Err(AppError::BadRequest(
            "account_type must be one of: checking, savings, credit_card.".to_string(),
        ));
    }

    let display_name = req
        .display_name
        .as_deref()
        .map(str::trim)
        .map(|s| if s.is_empty() { None } else { Some(s.to_string()) });

    let mut tx = state.db.begin().await?;

    let existing = sqlx::query_as::<_, AccountResponse>(
        r#"
        SELECT id, connection_id, iban, bban, name, display_name, account_type,
               TRIM(currency) AS currency, booked_balance_minor, available_balance_minor,
               include_in_budget, include_in_safe_to_spend, is_archived, updated_at
        FROM accounts
        WHERE id = $1 AND user_id = $2
        "#,
    )
    .bind(id)
    .bind(auth.user_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound("Account not found.".to_string()))?;

    let next_display_name = match display_name {
        Some(opt) => opt,
        None => existing.display_name,
    };
    let next_account_type = req.account_type.unwrap_or(existing.account_type);
    let next_include_in_budget = req.include_in_budget.unwrap_or(existing.include_in_budget);
    let next_include_in_safe = req
        .include_in_safe_to_spend
        .unwrap_or(existing.include_in_safe_to_spend);
    let next_is_archived = req.is_archived.unwrap_or(existing.is_archived);

    let updated = sqlx::query_as::<_, AccountResponse>(
        r#"
        UPDATE accounts
        SET display_name = $1,
            account_type = $2,
            include_in_budget = $3,
            include_in_safe_to_spend = $4,
            is_archived = $5,
            updated_at = now()
        WHERE id = $6 AND user_id = $7
        RETURNING id, connection_id, iban, bban, name, display_name, account_type,
                  TRIM(currency) AS currency, booked_balance_minor, available_balance_minor,
                  include_in_budget, include_in_safe_to_spend, is_archived, updated_at
        "#,
    )
    .bind(&next_display_name)
    .bind(&next_account_type)
    .bind(next_include_in_budget)
    .bind(next_include_in_safe)
    .bind(next_is_archived)
    .bind(id)
    .bind(auth.user_id)
    .fetch_one(&mut *tx)
    .await?;

    let (actor_type_str, actor_id) = auth.audit_actor();
    sqlx::query(
        r#"
        INSERT INTO audit_logs (user_id, actor_type, actor_id, action, entity_type, entity_id, diff)
        VALUES ($1, $2, $3, 'account.updated', 'account', $4, $5)
        "#,
    )
    .bind(auth.user_id)
    .bind(actor_type_str)
    .bind(actor_id)
    .bind(id)
    .bind(serde_json::json!({
        "display_name": next_display_name,
        "account_type": next_account_type,
        "include_in_budget": next_include_in_budget,
        "include_in_safe_to_spend": next_include_in_safe,
        "is_archived": next_is_archived
    }))
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(updated))
}
