use std::time::Duration;

use chrono::NaiveDate;
use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use sqlx::{PgConnection, PgPool};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::error::AppError;

const NORGES_BANK_URL: &str =
    "https://data.norges-bank.no/api/data/EXR/B..NOK.SP?format=sdmx-json&lastNObservations=";
const DAILY_OBSERVATIONS: u32 = 10;
/// Business days covering the 90 days of history a first bank sync imports.
const BACKFILL_OBSERVATIONS: u32 = 70;
const ECB_DAILY_URL: &str = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct FxLookup {
    pub rate: f64,
    pub rate_date: NaiveDate,
    pub source: String,
    pub is_fallback: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FxRateEntry {
    pub rate_date: NaiveDate,
    pub base_currency: String,
    pub quote_currency: String,
    pub rate: f64,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct FxRefreshResult {
    pub source: String,
    pub upserted_count: usize,
    pub latest_rate_date: Option<NaiveDate>,
}

#[derive(sqlx::FromRow)]
struct RateRow {
    rate_date: NaiveDate,
    rate: f64,
    source: String,
}

#[derive(sqlx::FromRow)]
struct ForeignTxRow {
    id: Uuid,
    booking_date: NaiveDate,
    amount_minor: i64,
    currency: String,
    base_amount_minor: i64,
    fx_rate_used: f64,
}

/// Returns the ISO 4217 minor-unit decimal places for a currency code.
pub fn currency_minor_digits(currency: &str) -> usize {
    match currency.trim().to_ascii_uppercase().as_str() {
        "BIF" | "CLP" | "DJF" | "GNF" | "ISK" | "JPY" | "KMF" | "KRW" | "PYG" | "RWF" | "UGX"
        | "VND" | "VUV" | "XAF" | "XOF" | "XPF" => 0,
        "BHD" | "JOD" | "KWD" | "OMR" | "TND" => 3,
        _ => 2,
    }
}

/// Converts an integer minor-unit amount from `from_currency` to `to_currency`
/// using `rate` (where `1 from_currency = rate to_currency`), adjusting for minor-unit scale.
pub fn convert_minor_amount(
    amount_minor: i64,
    from_currency: &str,
    to_currency: &str,
    rate: f64,
) -> i64 {
    let from = from_currency.trim();
    let to = to_currency.trim();
    if from.eq_ignore_ascii_case(to) {
        return amount_minor;
    }

    let from_digits = currency_minor_digits(from) as i32;
    let to_digits = currency_minor_digits(to) as i32;
    let scale = 10_f64.powi(to_digits - from_digits);

    ((amount_minor as f64) * rate * scale).round() as i64
}

async fn query_direct_rate(
    db: &PgPool,
    base_currency: &str,
    quote_currency: &str,
    as_of_date: Option<NaiveDate>,
) -> Result<Option<RateRow>, AppError> {
    let row = if let Some(date) = as_of_date {
        sqlx::query_as::<_, RateRow>(
            r#"
            SELECT rate_date, rate::DOUBLE PRECISION AS rate, source
            FROM exchange_rates
            WHERE TRIM(base_currency) = $1
              AND TRIM(quote_currency) = $2
              AND rate_date <= $3
            ORDER BY rate_date DESC
            LIMIT 1
            "#,
        )
        .bind(base_currency)
        .bind(quote_currency)
        .bind(date)
        .fetch_optional(db)
        .await?
    } else {
        sqlx::query_as::<_, RateRow>(
            r#"
            SELECT rate_date, rate::DOUBLE PRECISION AS rate, source
            FROM exchange_rates
            WHERE TRIM(base_currency) = $1
              AND TRIM(quote_currency) = $2
            ORDER BY rate_date ASC
            LIMIT 1
            "#,
        )
        .bind(base_currency)
        .bind(quote_currency)
        .fetch_optional(db)
        .await?
    };

    Ok(row)
}

async fn lookup_direct_or_inverse(
    db: &PgPool,
    from: &str,
    to: &str,
    as_of_date: Option<NaiveDate>,
) -> Result<Option<FxLookup>, AppError> {
    if let Some(direct) = query_direct_rate(db, from, to, as_of_date).await?
        && direct.rate > 0.0
    {
        return Ok(Some(FxLookup {
            rate: direct.rate,
            rate_date: direct.rate_date,
            source: direct.source,
            is_fallback: false,
        }));
    }

    if let Some(inverse) = query_direct_rate(db, to, from, as_of_date).await?
        && inverse.rate > 0.0
    {
        return Ok(Some(FxLookup {
            rate: 1.0 / inverse.rate,
            rate_date: inverse.rate_date,
            source: inverse.source,
            is_fallback: false,
        }));
    }

    Ok(None)
}

async fn lookup_with_cross(
    db: &PgPool,
    from: &str,
    to: &str,
    as_of_date: Option<NaiveDate>,
) -> Result<Option<FxLookup>, AppError> {
    if let Some(found) = lookup_direct_or_inverse(db, from, to, as_of_date).await? {
        return Ok(Some(found));
    }

    for pivot in ["NOK", "EUR"] {
        if from == pivot || to == pivot {
            continue;
        }
        if let (Some(leg_a), Some(leg_b)) = (
            lookup_direct_or_inverse(db, from, pivot, as_of_date).await?,
            lookup_direct_or_inverse(db, pivot, to, as_of_date).await?,
        ) {
            return Ok(Some(FxLookup {
                rate: leg_a.rate * leg_b.rate,
                rate_date: leg_a.rate_date.min(leg_b.rate_date),
                source: "cross".to_string(),
                is_fallback: false,
            }));
        }
    }

    Ok(None)
}

/// Looks up the exchange rate `1 from_currency = rate to_currency` as of `as_of_date`.
/// Supports direct pairs, inverse pairs, and triangulated cross rates via NOK/EUR.
pub async fn get_fx_rate(
    db: &PgPool,
    as_of_date: NaiveDate,
    from_currency: &str,
    to_currency: &str,
) -> Result<FxLookup, AppError> {
    let from = from_currency.trim().to_ascii_uppercase();
    let to = to_currency.trim().to_ascii_uppercase();

    if from == to || from.is_empty() || to.is_empty() {
        return Ok(FxLookup {
            rate: 1.0,
            rate_date: as_of_date,
            source: "identity".to_string(),
            is_fallback: false,
        });
    }

    if let Some(found) = lookup_with_cross(db, &from, &to, Some(as_of_date)).await? {
        return Ok(found);
    }

    if let Some(nearest) = lookup_with_cross(db, &from, &to, None).await? {
        return Ok(nearest);
    }

    Ok(FxLookup {
        rate: 1.0,
        rate_date: as_of_date,
        source: "unavailable".to_string(),
        is_fallback: true,
    })
}

/// Parses Norges Bank SDMX-JSON exchange rate payload (`EXR/B..NOK.SP`).
pub fn parse_norges_bank_sdmx_json(body: &str) -> Result<Vec<FxRateEntry>, String> {
    let root: Value =
        serde_json::from_str(body).map_err(|e| format!("Invalid Norges Bank JSON: {e}"))?;

    let data = root.get("data").unwrap_or(&root);
    let structure = data
        .get("structures")
        .and_then(|s| s.get(0))
        .or_else(|| data.get("structure"))
        .ok_or_else(|| "Missing SDMX structure in Norges Bank response".to_string())?;

    let series_dims = structure
        .get("dimensions")
        .and_then(|d| d.get("series"))
        .and_then(|v| v.as_array())
        .ok_or_else(|| "Missing series dimensions in Norges Bank response".to_string())?;

    let mut base_cur_dim: Option<(usize, Vec<String>)> = None;
    let mut quote_cur_dim: Option<(usize, Vec<String>)> = None;

    for (idx, dim) in series_dims.iter().enumerate() {
        let id = dim.get("id").and_then(|v| v.as_str()).unwrap_or_default();
        let values: Vec<String> = dim
            .get("values")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .map(|item| {
                        item.get("id")
                            .and_then(|v| v.as_str())
                            .unwrap_or_default()
                            .trim()
                            .to_ascii_uppercase()
                    })
                    .collect()
            })
            .unwrap_or_default();

        match id {
            "BASE_CUR" => base_cur_dim = Some((idx, values)),
            "QUOTE_CUR" => quote_cur_dim = Some((idx, values)),
            _ => {}
        }
    }

    let (base_idx, base_values) =
        base_cur_dim.ok_or_else(|| "Missing BASE_CUR dimension".to_string())?;
    let (quote_idx, quote_values) =
        quote_cur_dim.ok_or_else(|| "Missing QUOTE_CUR dimension".to_string())?;

    // UNIT_MULT attribute: e.g. "2" means quoted per 100 units (JPY, SEK, ISK)
    let mut unit_mult_attr: Option<(usize, Vec<i32>)> = None;
    if let Some(series_attrs) = structure
        .get("attributes")
        .and_then(|a| a.get("series"))
        .and_then(|v| v.as_array())
    {
        for (idx, attr) in series_attrs.iter().enumerate() {
            if attr.get("id").and_then(|v| v.as_str()) == Some("UNIT_MULT") {
                let vals = attr
                    .get("values")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .map(|item| {
                                item.get("id")
                                    .and_then(|v| v.as_str())
                                    .and_then(|s| s.trim().parse::<i32>().ok())
                                    .unwrap_or(0)
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                unit_mult_attr = Some((idx, vals));
                break;
            }
        }
    }

    let time_values: Vec<NaiveDate> = structure
        .get("dimensions")
        .and_then(|d| d.get("observation"))
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|dim| dim.get("values"))
        .and_then(|v| v.as_array())
        .ok_or_else(|| "Missing observation TIME_PERIOD values".to_string())?
        .iter()
        .filter_map(|item| {
            let raw = item
                .get("id")
                .or_else(|| item.get("name"))
                .and_then(|v| v.as_str())?;
            NaiveDate::parse_from_str(raw.trim(), "%Y-%m-%d").ok()
        })
        .collect();

    let series_map = data
        .get("dataSets")
        .and_then(|d| d.get(0))
        .and_then(|ds| ds.get("series"))
        .and_then(|s| s.as_object())
        .ok_or_else(|| "Missing dataSets[0].series in Norges Bank response".to_string())?;

    let mut entries = Vec::new();
    for (series_key, series_val) in series_map {
        let key_indices: Vec<usize> = series_key
            .split(':')
            .filter_map(|part| part.parse::<usize>().ok())
            .collect();

        let Some(&b_pos) = key_indices.get(base_idx) else {
            continue;
        };
        let Some(&q_pos) = key_indices.get(quote_idx) else {
            continue;
        };
        let Some(base_currency) = base_values.get(b_pos) else {
            continue;
        };
        let Some(quote_currency) = quote_values.get(q_pos) else {
            continue;
        };
        if base_currency.len() != 3 || quote_currency.len() != 3 {
            continue;
        }

        let unit_mult = unit_mult_attr
            .as_ref()
            .and_then(|(attr_idx, vals)| {
                let val_idx = series_val
                    .get("attributes")
                    .and_then(|a| a.get(*attr_idx))
                    .and_then(|v| v.as_u64())? as usize;
                vals.get(val_idx).copied()
            })
            .unwrap_or(0);
        let divisor = 10_f64.powi(unit_mult);

        let Some(observations) = series_val.get("observations").and_then(|o| o.as_object()) else {
            continue;
        };

        for (obs_key, obs_val) in observations {
            let Ok(obs_idx) = obs_key.parse::<usize>() else {
                continue;
            };
            let Some(&rate_date) = time_values.get(obs_idx) else {
                continue;
            };
            let Some(raw_rate) = obs_val.get(0).and_then(|v| {
                v.as_f64()
                    .or_else(|| v.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
            }) else {
                continue;
            };
            let rate = raw_rate / divisor;
            if rate <= 0.0 || !rate.is_finite() {
                continue;
            }

            entries.push(FxRateEntry {
                rate_date,
                base_currency: base_currency.clone(),
                quote_currency: quote_currency.clone(),
                rate,
                source: "norges_bank".to_string(),
            });
        }
    }

    Ok(entries)
}

/// Parses ECB daily Euro foreign exchange reference rates XML.
pub fn parse_ecb_daily_xml(body: &str) -> Result<Vec<FxRateEntry>, String> {
    let time_re = Regex::new(r#"<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]"#)
        .map_err(|e| format!("Regex error: {e}"))?;
    let rate_re = Regex::new(r#"<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]+)['"]"#)
        .map_err(|e| format!("Regex error: {e}"))?;

    let date_str = time_re
        .captures(body)
        .and_then(|cap| cap.get(1))
        .map(|m| m.as_str())
        .ok_or_else(|| "Missing reference date in ECB XML".to_string())?;
    let rate_date = NaiveDate::parse_from_str(date_str, "%Y-%m-%d")
        .map_err(|e| format!("Invalid ECB reference date: {e}"))?;

    let mut entries = Vec::new();
    for cap in rate_re.captures_iter(body) {
        let Some(currency) = cap.get(1).map(|m| m.as_str().to_string()) else {
            continue;
        };
        let Some(rate) = cap
            .get(2)
            .and_then(|m| m.as_str().parse::<f64>().ok())
        else {
            continue;
        };
        if rate <= 0.0 || !rate.is_finite() {
            continue;
        }
        entries.push(FxRateEntry {
            rate_date,
            base_currency: "EUR".to_string(),
            quote_currency: currency,
            rate,
            source: "ecb".to_string(),
        });
    }

    if entries.is_empty() {
        return Err("No currency rates found in ECB XML".to_string());
    }

    Ok(entries)
}

async fn upsert_fx_entries(db: &PgPool, entries: &[FxRateEntry]) -> Result<usize, AppError> {
    let mut tx = db.begin().await?;
    for entry in entries {
        sqlx::query(
            r#"
            INSERT INTO exchange_rates (rate_date, base_currency, quote_currency, rate, source)
            VALUES ($1, $2, $3, $4::DOUBLE PRECISION::NUMERIC(18,8), $5)
            ON CONFLICT (rate_date, base_currency, quote_currency)
            DO UPDATE SET rate = EXCLUDED.rate,
                          source = EXCLUDED.source
            "#,
        )
        .bind(entry.rate_date)
        .bind(&entry.base_currency)
        .bind(&entry.quote_currency)
        .bind(entry.rate)
        .bind(&entry.source)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(entries.len())
}

/// Fetches daily FX rates from Norges Bank (primary) or ECB (fallback) and upserts them into PostgreSQL.
pub async fn refresh_fx_rates(db: &PgPool) -> Result<FxRefreshResult, AppError> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| AppError::Internal(format!("Failed to create HTTP client: {e}")))?;

    let mut entries: Vec<FxRateEntry> = Vec::new();
    let mut source = String::new();

    // Checked for one active currency, since discontinued ones only have years-old rates
    let has_history: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS (
            SELECT 1 FROM exchange_rates
            WHERE source = 'norges_bank'
              AND base_currency = 'EUR'
              AND rate_date BETWEEN CURRENT_DATE - 100 AND CURRENT_DATE - 85
        )
        "#,
    )
    .fetch_one(db)
    .await?;
    let observations = if has_history { DAILY_OBSERVATIONS } else { BACKFILL_OBSERVATIONS };

    match client.get(format!("{NORGES_BANK_URL}{observations}")).send().await {
        Ok(resp) if resp.status().is_success() => match resp.text().await {
            Ok(body) => match parse_norges_bank_sdmx_json(&body) {
                Ok(parsed) if !parsed.is_empty() => {
                    entries = parsed;
                    source = "norges_bank".to_string();
                }
                Ok(_) => tracing::warn!("Norges Bank FX response contained 0 entries"),
                Err(err) => tracing::warn!(error = %err, "Failed to parse Norges Bank FX response"),
            },
            Err(err) => tracing::warn!(error = %err, "Failed to read Norges Bank FX response body"),
        },
        Ok(resp) => tracing::warn!(status = %resp.status(), "Norges Bank FX endpoint returned error"),
        Err(err) => tracing::warn!(error = %err, "Failed to fetch Norges Bank FX rates"),
    }

    if entries.is_empty() {
        let resp = client
            .get(ECB_DAILY_URL)
            .send()
            .await
            .map_err(|e| AppError::BadGateway(format!("Failed to fetch FX rates from Norges Bank and ECB: {e}")))?;
        if !resp.status().is_success() {
            return Err(AppError::BadGateway(format!(
                "ECB FX endpoint returned HTTP {}",
                resp.status()
            )));
        }
        let body = resp
            .text()
            .await
            .map_err(|e| AppError::BadGateway(format!("Failed to read ECB FX response: {e}")))?;
        entries = parse_ecb_daily_xml(&body).map_err(AppError::BadGateway)?;
        source = "ecb".to_string();
    }

    let latest_rate_date = entries.iter().map(|e| e.rate_date).max();
    let upserted_count = upsert_fx_entries(db, &entries).await?;

    Ok(FxRefreshResult {
        source,
        upserted_count,
        latest_rate_date,
    })
}

/// Recomputes `base_amount_minor` and `fx_rate_used` on a user's foreign-currency transactions
/// whenever a valid cached FX rate is available.
pub async fn revalue_user_foreign_transactions(
    db: &PgPool,
    conn: &mut PgConnection,
    user_id: Uuid,
    user_base_currency: &str,
) -> Result<i64, AppError> {
    let rows = sqlx::query_as::<_, ForeignTxRow>(
        r#"
        SELECT id,
               booking_date,
               amount_minor,
               TRIM(currency) AS currency,
               base_amount_minor,
               fx_rate_used::DOUBLE PRECISION AS fx_rate_used
        FROM transactions
        WHERE user_id = $1
          AND TRIM(currency) <> $2
        "#,
    )
    .bind(user_id)
    .bind(user_base_currency.trim().to_ascii_uppercase())
    .fetch_all(&mut *conn)
    .await?;

    let mut updated_count = 0_i64;
    for row in rows {
        let fx = get_fx_rate(db, row.booking_date, &row.currency, user_base_currency).await?;
        if fx.is_fallback {
            continue;
        }
        let next_base_minor =
            convert_minor_amount(row.amount_minor, &row.currency, user_base_currency, fx.rate);
        if next_base_minor == row.base_amount_minor && (fx.rate - row.fx_rate_used).abs() < 1e-8 {
            continue;
        }

        sqlx::query(
            r#"
            UPDATE transactions
            SET base_amount_minor = $1,
                fx_rate_used = $2::DOUBLE PRECISION::NUMERIC(18,8),
                updated_at = now()
            WHERE id = $3 AND user_id = $4
            "#,
        )
        .bind(next_base_minor)
        .bind(fx.rate)
        .bind(row.id)
        .bind(user_id)
        .execute(&mut *conn)
        .await?;
        updated_count += 1;
    }

    Ok(updated_count)
}

/// Revalues transactions that were stored at the 1:1 placeholder rate because no FX rate was
/// available when they were synced.
pub async fn revalue_unconverted_transactions(db: &PgPool) -> Result<i64, AppError> {
    let users = sqlx::query_as::<_, (Uuid, String)>(
        r#"
        SELECT DISTINCT u.id, TRIM(u.base_currency)
        FROM users u
        JOIN transactions t ON t.user_id = u.id
        WHERE t.fx_rate_used = 1.0
          AND t.currency <> u.base_currency
        "#,
    )
    .fetch_all(db)
    .await?;

    let mut conn = db.acquire().await?;
    let mut updated_count = 0_i64;
    for (user_id, base_currency) in users {
        updated_count +=
            revalue_user_foreign_transactions(db, &mut conn, user_id, &base_currency).await?;
    }

    Ok(updated_count)
}

/// Revalues all transactions for a user after their `base_currency` changes. Currencies without a
/// rate get the 1:1 placeholder instead of keeping amounts in the old base currency.
pub async fn revalue_all_user_transactions_for_base_currency(
    db: &PgPool,
    conn: &mut PgConnection,
    user_id: Uuid,
    new_base_currency: &str,
) -> Result<i64, AppError> {
    let normalized = new_base_currency.trim().to_ascii_uppercase();
    let res = sqlx::query(
        r#"
        UPDATE transactions
        SET base_amount_minor = amount_minor,
            fx_rate_used = 1.0,
            updated_at = now()
        WHERE user_id = $1
          AND (base_amount_minor <> amount_minor OR fx_rate_used <> 1.0)
        "#,
    )
    .bind(user_id)
    .execute(&mut *conn)
    .await?;

    let reset_count = res.rows_affected() as i64;
    let foreign_count =
        revalue_user_foreign_transactions(db, conn, user_id, &normalized).await?;

    Ok(reset_count.max(foreign_count))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_minor_amounts_across_decimal_scales() {
        // Identity
        assert_eq!(convert_minor_amount(12345, "NOK", "NOK", 99.0), 12345);
        // EUR (2 dec) -> NOK (2 dec): 10.00 EUR * 11.50 = 115.00 NOK
        assert_eq!(convert_minor_amount(1000, "EUR", "NOK", 11.50), 11500);
        // Negative expense: -25.00 EUR -> -287.50 NOK
        assert_eq!(convert_minor_amount(-2500, "EUR", "NOK", 11.50), -28750);
        // JPY (0 dec) -> NOK (2 dec): 1000 JPY * 0.0725 = 72.50 NOK (7250 øre)
        assert_eq!(convert_minor_amount(1000, "JPY", "NOK", 0.0725), 7250);
        // NOK (2 dec) -> JPY (0 dec): 72.50 NOK (7250 øre) * (1 / 0.0725) = 1000 JPY
        assert_eq!(convert_minor_amount(7250, "NOK", "JPY", 1.0 / 0.0725), 1000);
        // KWD (3 dec) -> NOK (2 dec): 1.000 KWD (1000 fils) * 35.0 = 35.00 NOK (3500 øre)
        assert_eq!(convert_minor_amount(1000, "KWD", "NOK", 35.0), 3500);
    }

    #[test]
    fn parses_norges_bank_sdmx_json_with_unit_multiplier() {
        let sample = r#"{
          "data": {
            "dataSets": [{
              "series": {
                "0:0:0:0": {
                  "attributes": [0],
                  "observations": { "0": [11.6525] }
                },
                "0:1:0:0": {
                  "attributes": [1],
                  "observations": { "0": [7.25] }
                }
              }
            }],
            "structures": [{
              "dimensions": {
                "series": [
                  { "id": "FREQ", "values": [{ "id": "B" }] },
                  { "id": "BASE_CUR", "values": [{ "id": "EUR" }, { "id": "JPY" }] },
                  { "id": "QUOTE_CUR", "values": [{ "id": "NOK" }] },
                  { "id": "TENOR", "values": [{ "id": "SP" }] }
                ],
                "observation": [{
                  "id": "TIME_PERIOD",
                  "values": [{ "id": "2026-12-08" }]
                }]
              },
              "attributes": {
                "series": [
                  { "id": "UNIT_MULT", "values": [{ "id": "0" }, { "id": "2" }] }
                ]
              }
            }]
          }
        }"#;

        let parsed = parse_norges_bank_sdmx_json(sample).expect("should parse Norges Bank JSON");
        assert_eq!(parsed.len(), 2);

        let eur = parsed.iter().find(|e| e.base_currency == "EUR").unwrap();
        assert_eq!(eur.quote_currency, "NOK");
        assert_eq!(eur.rate_date, NaiveDate::from_ymd_opt(2026, 12, 8).unwrap());
        assert!((eur.rate - 11.6525).abs() < 1e-9);

        let jpy = parsed.iter().find(|e| e.base_currency == "JPY").unwrap();
        assert!((jpy.rate - 0.0725).abs() < 1e-9);
    }

    #[test]
    fn parses_ecb_daily_xml() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <gesmes:Envelope xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
          <Cube>
            <Cube time='2026-12-08'>
              <Cube currency='USD' rate='1.0542'/>
              <Cube currency='NOK' rate='11.6480'/>
              <Cube currency='JPY' rate='160.15'/>
            </Cube>
          </Cube>
        </gesmes:Envelope>"#;

        let parsed = parse_ecb_daily_xml(xml).expect("should parse ECB XML");
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0].base_currency, "EUR");
        assert_eq!(parsed[1].quote_currency, "NOK");
        assert!((parsed[1].rate - 11.6480).abs() < 1e-9);
    }
}
