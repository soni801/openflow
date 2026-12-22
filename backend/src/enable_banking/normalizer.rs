use std::collections::HashMap;

use chrono::{NaiveDate, Utc};
use serde_json::Value;
use uuid::Uuid;

use crate::crypto::sha256_hex;

use super::types::EbBalance;

#[derive(Debug, Clone)]
pub struct NormalizedTransaction {
    pub external_transaction_id: Option<String>,
    pub entry_reference: Option<String>,
    pub fingerprint_hash: String,
    pub status: &'static str,
    pub booking_date: NaiveDate,
    pub value_date: Option<NaiveDate>,
    pub amount_minor: i64,
    pub currency: String,
    pub original_amount_minor: Option<i64>,
    pub original_currency: Option<String>,
    pub merchant_raw: Option<String>,
    pub merchant_normalized: Option<String>,
    pub counterparty_iban: Option<String>,
    pub remittance_info: Option<String>,
    pub mcc: Option<String>,
    pub kind: &'static str,
    pub raw_payload: Value,
}

pub fn currency_minor_digits(currency: &str) -> usize {
    crate::services::fx::currency_minor_digits(currency)
}

/// Parses an exact decimal string (e.g. "-847.50", "1234,5", "100") into integer minor units
/// without floating-point rounding.
pub fn parse_amount_to_minor(amount_str: &str, currency: &str) -> Result<i64, String> {
    let trimmed = amount_str.trim().replace(' ', "");
    if trimmed.is_empty() {
        return Err("Amount string is empty".to_string());
    }

    let (negative, unsigned) = if let Some(rest) = trimmed.strip_prefix('-') {
        (true, rest)
    } else if let Some(rest) = trimmed.strip_prefix('+') {
        (false, rest)
    } else {
        (false, trimmed.as_str())
    };

    if unsigned.is_empty() {
        return Err(format!("Invalid amount '{amount_str}'"));
    }

    // Support either '.' or ',' as a single decimal separator.
    let normalized = if unsigned.contains('.') && unsigned.contains(',') {
        return Err(format!("Ambiguous decimal separators in '{amount_str}'"));
    } else {
        unsigned.replace(',', ".")
    };

    let mut parts = normalized.split('.');
    let whole_str = parts.next().unwrap_or("");
    let frac_str = parts.next();
    if parts.next().is_some() {
        return Err(format!("Multiple decimal points in '{amount_str}'"));
    }

    if !whole_str.is_empty() && !whole_str.bytes().all(|b| b.is_ascii_digit()) {
        return Err(format!("Invalid whole digits in '{amount_str}'"));
    }
    if let Some(frac) = frac_str
        && !frac.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(format!("Invalid fractional digits in '{amount_str}'"));
    }

    let scale = currency_minor_digits(currency);
    let whole_val: i128 = if whole_str.is_empty() {
        0
    } else {
        whole_str
            .parse::<i128>()
            .map_err(|e| format!("Invalid whole number '{amount_str}': {e}"))?
    };

    let mut frac_val: i128 = 0;
    if let Some(frac) = frac_str {
        let mut digits: Vec<u8> = frac.bytes().map(|b| b - b'0').collect();
        if digits.len() < scale {
            digits.resize(scale, 0);
        }
        for d in digits.iter().take(scale) {
            frac_val = frac_val * 10 + i128::from(*d);
        }
        // Round half-up if extra precision digits exist beyond currency scale.
        if digits.len() > scale && digits[scale] >= 5 {
            frac_val += 1;
        }
    }

    let factor = 10_i128.pow(scale as u32);
    let total = whole_val
        .checked_mul(factor)
        .and_then(|v| v.checked_add(frac_val))
        .ok_or_else(|| format!("Amount overflow for '{amount_str}'"))?;

    let signed = if negative { -total } else { total };
    i64::try_from(signed).map_err(|_| format!("Amount out of i64 range: '{amount_str}'"))
}

pub fn normalize_account_type(
    cash_account_type: Option<&str>,
    name: Option<&str>,
    product: Option<&str>,
) -> &'static str {
    if let Some(code) = cash_account_type {
        match code.trim().to_ascii_uppercase().as_str() {
            "CARD" | "CCRD" => return "credit_card",
            "SVGS" => return "savings",
            "CACC" | "TRAN" => return "checking",
            _ => {}
        }
    }

    let combined = format!(
        "{} {}",
        name.unwrap_or_default(),
        product.unwrap_or_default()
    )
    .to_ascii_lowercase();

    if combined.contains("kreditt")
        || combined.contains("credit")
        || combined.contains("mastercard")
        || combined.contains("visa")
        || combined.contains("amex")
    {
        return "credit_card";
    }
    if combined.contains("sparekonto")
        || combined.contains("spare")
        || combined.contains("bsu")
        || combined.contains("savings")
    {
        return "savings";
    }

    "checking"
}

fn signed_balance_minor(bal: &EbBalance) -> Option<i64> {
    let parsed = parse_amount_to_minor(&bal.balance_amount.amount, &bal.balance_amount.currency).ok()?;
    match bal
        .credit_debit_indicator
        .as_deref()
        .map(|s| s.trim().to_ascii_uppercase())
        .as_deref()
    {
        Some("DBIT") => Some(-parsed.abs()),
        Some("CRDT") => Some(parsed.abs()),
        _ => Some(parsed),
    }
}

/// Extracts `(booked_balance_minor, available_balance_minor)` from Enable Banking balance list.
/// Returns the booked and available balance, or `None` if the bank sent no usable balance.
pub fn extract_balances(balances: &[EbBalance]) -> Option<(i64, i64)> {
    let find_by_priority = |priorities: &[&str]| -> Option<i64> {
        for code in priorities {
            if let Some(bal) = balances.iter().find(|b| {
                b.balance_type
                    .as_deref()
                    .is_some_and(|t| t.trim().eq_ignore_ascii_case(code))
            }) && let Some(val) = signed_balance_minor(bal)
            {
                return Some(val);
            }
        }
        None
    };

    let booked = find_by_priority(&["CLBD", "ITBD", "PRCD", "OPBD"])
        .or_else(|| balances.first().and_then(signed_balance_minor))?;

    let available = find_by_priority(&["ITAV", "CLAV", "XPCD", "FWAV"]).unwrap_or(booked);

    Some((booked, available))
}

fn str_at<'a>(val: &'a Value, keys: &[&str]) -> Option<&'a str> {
    for key in keys {
        if let Some(s) = val.get(*key).and_then(|v| v.as_str()) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

fn obj_at<'a>(val: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    for key in keys {
        if let Some(v) = val.get(*key)
            && !v.is_null()
        {
            return Some(v);
        }
    }
    None
}

fn parse_date_opt(raw: Option<&str>) -> Option<NaiveDate> {
    let s = raw?.trim();
    if s.len() >= 10 {
        NaiveDate::parse_from_str(&s[..10], "%Y-%m-%d").ok()
    } else {
        None
    }
}

fn extract_remittance(raw: &Value) -> Option<String> {
    let rem = obj_at(raw, &["remittance_information", "remittanceInformation"])?;
    match rem {
        Value::Array(items) => {
            let parts: Vec<&str> = items
                .iter()
                .filter_map(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect();
            if parts.is_empty() {
                None
            } else {
                Some(parts.join(" "))
            }
        }
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                None
            } else {
                Some(t.to_string())
            }
        }
        _ => None,
    }
}

fn extract_counterparty_iban(raw: &Value, is_debit: bool) -> Option<String> {
    let primary_keys: &[&str] = if is_debit {
        &["creditor_account", "creditorAccount"]
    } else {
        &["debtor_account", "debtorAccount"]
    };

    let acc = obj_at(raw, primary_keys)?;
    if let Some(iban) = str_at(acc, &["iban"]) {
        return Some(iban.replace(' ', "").to_ascii_uppercase());
    }
    if let Some(other) = obj_at(acc, &["other"])
        && let Some(id) = str_at(other, &["identification"])
    {
        return Some(id.replace(' ', "").to_ascii_uppercase());
    }
    None
}

fn extract_original_currency(
    raw: &Value,
    account_currency: &str,
) -> (Option<i64>, Option<String>) {
    // Check currency_exchange / currencyExchange first
    if let Some(ce) = obj_at(raw, &["currency_exchange", "currencyExchange"]) {
        let orig = obj_at(ce, &["instructed_amount", "instructedAmount"])
            .or_else(|| obj_at(ce, &["source_amount", "sourceAmount"]));
        if let Some(amt_obj) = orig
            && let (Some(amt), Some(cur)) =
                (str_at(amt_obj, &["amount"]), str_at(amt_obj, &["currency"]))
        {
            let cur_upper = cur.to_ascii_uppercase();
            if cur_upper != account_currency
                && let Ok(minor) = parse_amount_to_minor(amt, &cur_upper)
            {
                return (Some(minor), Some(cur_upper));
            }
        }
    }

    // Check top-level instructed_amount / instructedAmount
    if let Some(amt_obj) = obj_at(raw, &["instructed_amount", "instructedAmount"])
        && let (Some(amt), Some(cur)) =
            (str_at(amt_obj, &["amount"]), str_at(amt_obj, &["currency"]))
    {
        let cur_upper = cur.to_ascii_uppercase();
        if cur_upper != account_currency
            && let Ok(minor) = parse_amount_to_minor(amt, &cur_upper)
        {
            return (Some(minor), Some(cur_upper));
        }
    }

    (None, None)
}

pub fn baseline_normalize_merchant(raw: &str) -> Option<String> {
    crate::services::categorization::normalize_merchant(raw)
}

pub fn normalize_transactions(
    account_id: Uuid,
    account_currency: &str,
    raw_items: Vec<Value>,
) -> Vec<NormalizedTransaction> {
    let fallback_currency = account_currency.trim().to_ascii_uppercase();
    let mut base_fingerprint_counts: HashMap<String, usize> = HashMap::new();
    let mut normalized = Vec::with_capacity(raw_items.len());

    for raw in raw_items {
        let Some(tx_amt) = obj_at(&raw, &["transaction_amount", "transactionAmount"]) else {
            tracing::warn!(%account_id, "Skipping Enable Banking transaction without transaction_amount");
            continue;
        };
        let Some(amount_str) = str_at(tx_amt, &["amount"]) else {
            tracing::warn!(%account_id, "Skipping Enable Banking transaction without amount");
            continue;
        };

        let currency = str_at(tx_amt, &["currency"])
            .map(|c| c.to_ascii_uppercase())
            .unwrap_or_else(|| fallback_currency.clone());

        let parsed_minor = match parse_amount_to_minor(amount_str, &currency) {
            Ok(m) => m,
            Err(err) => {
                tracing::warn!(%account_id, error = %err, "Skipping unparseable transaction amount");
                continue;
            }
        };

        let indicator = str_at(&raw, &["credit_debit_indicator", "creditDebitIndicator"])
            .map(|s| s.to_ascii_uppercase());

        let amount_minor = match indicator.as_deref() {
            Some("DBIT") => -parsed_minor.abs(),
            Some("CRDT") => parsed_minor.abs(),
            _ => parsed_minor,
        };

        let is_debit = amount_minor < 0;

        let status = match str_at(&raw, &["status"]).map(|s| s.to_ascii_uppercase()).as_deref() {
            // Cancelled and rejected transactions never moved any money.
            Some("CNCL" | "RJCT") => continue,
            Some("PDNG") => "pending",
            _ => "booked",
        };

        let booking_date = parse_date_opt(str_at(&raw, &["booking_date", "bookingDate"]))
            .or_else(|| parse_date_opt(str_at(&raw, &["transaction_date", "transactionDate"])))
            .or_else(|| parse_date_opt(str_at(&raw, &["value_date", "valueDate"])))
            .unwrap_or_else(|| Utc::now().date_naive());

        let value_date = parse_date_opt(str_at(&raw, &["value_date", "valueDate"]));

        let entry_reference =
            str_at(&raw, &["entry_reference", "entryReference"]).map(ToString::to_string);
        let external_transaction_id =
            str_at(&raw, &["transaction_id", "transactionId"]).map(ToString::to_string);

        let remittance_info = extract_remittance(&raw);
        let note = str_at(&raw, &["note"]).map(ToString::to_string);

        let party_name = if is_debit {
            obj_at(&raw, &["creditor"]).and_then(|c| str_at(c, &["name"]))
        } else {
            obj_at(&raw, &["debtor"]).and_then(|d| str_at(d, &["name"]))
        };

        let merchant_raw = party_name
            .map(ToString::to_string)
            .or_else(|| remittance_info.clone())
            .or_else(|| note.clone());

        let merchant_normalized = merchant_raw
            .as_deref()
            .and_then(baseline_normalize_merchant);

        let counterparty_iban = extract_counterparty_iban(&raw, is_debit);
        let mcc = str_at(&raw, &["merchant_category_code", "merchantCategoryCode", "mcc"])
            .map(ToString::to_string);

        let (original_amount_minor, original_currency) = extract_original_currency(&raw, &currency);
        let original_amount_minor = original_amount_minor.map(|m| {
            if is_debit { -m.abs() } else { m.abs() }
        });

        let base_fp = format!(
            "{}|{}|{}|{}|{}|{}",
            account_id,
            booking_date.format("%Y-%m-%d"),
            amount_minor,
            currency,
            merchant_normalized.as_deref().unwrap_or(""),
            remittance_info.as_deref().unwrap_or("")
        );

        // Only `entry_reference` identifies a transaction: `transaction_id` may change on every
        // fetch. Without a reference, identical transactions are told apart by their position.
        let fingerprint_hash = if entry_reference.is_some() {
            sha256_hex(&base_fp)
        } else {
            let count = base_fingerprint_counts.entry(base_fp.clone()).or_insert(0);
            let occurrence = *count;
            *count += 1;
            if occurrence == 0 && external_transaction_id.is_some() {
                sha256_hex(&base_fp)
            } else {
                sha256_hex(&format!("{base_fp}#{occurrence}"))
            }
        };

        let kind = if amount_minor < 0 { "expense" } else { "income" };

        normalized.push(NormalizedTransaction {
            external_transaction_id,
            entry_reference,
            fingerprint_hash,
            status,
            booking_date,
            value_date,
            amount_minor,
            currency,
            original_amount_minor,
            original_currency,
            merchant_raw,
            merchant_normalized,
            counterparty_iban,
            remittance_info,
            mcc,
            kind,
            raw_payload: raw,
        });
    }

    normalized
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn parses_exact_minor_units_without_float_drift() {
        assert_eq!(parse_amount_to_minor("847.50", "NOK").unwrap(), 84750);
        assert_eq!(parse_amount_to_minor("-129.90", "NOK").unwrap(), -12990);
        assert_eq!(parse_amount_to_minor("100", "NOK").unwrap(), 10000);
        assert_eq!(parse_amount_to_minor("49,5", "NOK").unwrap(), 4950);
        assert_eq!(parse_amount_to_minor("1500", "JPY").unwrap(), 1500);
        assert_eq!(parse_amount_to_minor("1.234", "KWD").unwrap(), 1234);
    }

    #[test]
    fn normalizes_norwegian_debit_credit_card_vipps_and_fx_fixtures() {
        let account_id = Uuid::new_v4();
        let fixtures = vec![
            // 1. Norwegian debit purchase
            json!({
                "entry_reference": "REF-DEBIT-1",
                "status": "BOOK",
                "booking_date": "2026-12-01",
                "transaction_amount": { "amount": "349.90", "currency": "NOK" },
                "credit_debit_indicator": "DBIT",
                "creditor": { "name": "Varekjøp REMA 1000 OSLO" },
                "remittance_information": ["Varekjøp 01.12 REMA 1000"]
            }),
            // 2. Credit card purchase (unsigned positive amount + DBIT -> negative expense)
            json!({
                "transactionId": "CC-TX-1",
                "status": "BOOK",
                "bookingDate": "2026-12-02",
                "transactionAmount": { "amount": "1250.00", "currency": "NOK" },
                "creditDebitIndicator": "DBIT",
                "creditor": { "name": "SAS Airlines" },
                "merchantCategoryCode": "4511"
            }),
            // 3. Pending Vipps payment
            json!({
                "status": "PDNG",
                "transaction_date": "2026-12-03",
                "transaction_amount": { "amount": "150.00", "currency": "NOK" },
                "credit_debit_indicator": "DBIT",
                "remittance_information": ["VIPPS *Kaffebrenneriet"]
            }),
            // 4. Foreign currency purchase (EUR on NOK account)
            json!({
                "entry_reference": "REF-FX-1",
                "status": "BOOK",
                "booking_date": "2026-12-04",
                "transaction_amount": { "amount": "118.40", "currency": "NOK" },
                "credit_debit_indicator": "DBIT",
                "currency_exchange": {
                    "instructed_amount": { "amount": "10.00", "currency": "EUR" }
                },
                "creditor": { "name": "Spotify AB" }
            }),
            // 5. Cancelled authorization (skipped)
            json!({
                "status": "CNCL",
                "booking_date": "2026-12-04",
                "transaction_amount": { "amount": "500.00", "currency": "NOK" },
                "credit_debit_indicator": "DBIT"
            }),
        ];

        let txs = normalize_transactions(account_id, "NOK", fixtures);
        assert_eq!(txs.len(), 4);

        assert_eq!(txs[0].amount_minor, -34990);
        assert_eq!(txs[0].status, "booked");
        assert_eq!(txs[0].kind, "expense");
        assert_eq!(txs[0].entry_reference.as_deref(), Some("REF-DEBIT-1"));
        assert_eq!(txs[0].merchant_normalized.as_deref(), Some("rema 1000"));

        assert_eq!(txs[1].amount_minor, -125000);
        assert_eq!(txs[1].mcc.as_deref(), Some("4511"));

        assert_eq!(txs[2].status, "pending");
        assert_eq!(
            txs[2].merchant_raw.as_deref(),
            Some("VIPPS *Kaffebrenneriet")
        );
        assert_eq!(
            txs[2].merchant_normalized.as_deref(),
            Some("kaffebrenneriet")
        );

        assert_eq!(txs[3].amount_minor, -11840);
        assert_eq!(txs[3].currency, "NOK");
        assert_eq!(txs[3].original_amount_minor, Some(-1000));
        assert_eq!(txs[3].original_currency.as_deref(), Some("EUR"));
    }

    #[test]
    fn same_day_identical_transactions_without_ids_get_distinct_fingerprints() {
        let account_id = Uuid::new_v4();
        let item = json!({
            "status": "BOOK",
            "booking_date": "2026-12-05",
            "transaction_amount": { "amount": "45.00", "currency": "NOK" },
            "credit_debit_indicator": "DBIT",
            "creditor": { "name": "Narvesen" }
        });

        let batch1 = normalize_transactions(account_id, "NOK", vec![item.clone(), item.clone()]);
        let batch2 = normalize_transactions(account_id, "NOK", vec![item.clone(), item]);

        assert_ne!(batch1[0].fingerprint_hash, batch1[1].fingerprint_hash);
        assert_eq!(batch1[0].fingerprint_hash, batch2[0].fingerprint_hash);
        assert_eq!(batch1[1].fingerprint_hash, batch2[1].fingerprint_hash);
    }

    #[test]
    fn identical_transactions_keep_their_fingerprints_when_transaction_ids_change() {
        let account_id = Uuid::new_v4();
        let fetch = |transaction_ids: [&str; 2]| {
            let items = transaction_ids
                .iter()
                .map(|id| {
                    json!({
                        "transaction_id": id,
                        "status": "BOOK",
                        "booking_date": "2026-12-05",
                        "transaction_amount": { "amount": "45.00", "currency": "NOK" },
                        "credit_debit_indicator": "DBIT",
                        "creditor": { "name": "Narvesen" }
                    })
                })
                .collect();
            normalize_transactions(account_id, "NOK", items)
                .into_iter()
                .map(|tx| tx.fingerprint_hash)
                .collect::<Vec<_>>()
        };

        let first = fetch(["a", "b"]);
        assert_ne!(first[0], first[1]);
        assert_eq!(first, fetch(["c", "d"]));
    }
}
