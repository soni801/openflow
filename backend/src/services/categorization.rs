use std::{
    collections::{HashMap, HashSet},
    sync::OnceLock,
};

use chrono::NaiveDate;
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::error::AppError;

const BANK_PREFIXES: &[&str] = &[
    // English & international bank/payment prefixes (longer first)
    "sepa direct debit",
    "debit card purchase",
    "visa purchase",
    "card purchase",
    "pos purchase",
    "pos debit",
    "direct debit",
    "standing order",
    "sepa transfer",
    "instant transfer",
    "bank transfer",
    "wire transfer",
    "faster payment",
    "card payment",
    "atm withdrawal",
    "cash withdrawal",
    "contactless",
    "purchase",
    "payment",
    "withdrawal",
    "apple pay",
    "google pay",
    "paypal *",
    "paypal*",
    "stripe *",
    "stripe*",
    "iz *",
    "iz*",
    "zettle_",
    "sumup *",
    "sq *",
    "sp *",
    "kl *",
    "klarna*",
    "vipps *",
    "vipps*",
    "vipps",
    "mastercard",
    "amex",
    "visa",
    // Norwegian bank/payment prefixes
    "visa varekjøp",
    "visa varekjop",
    "varekjøp",
    "varekjop",
    "kortkjøp",
    "kortkjop",
    "kontaktløs",
    "kontaktlos",
    "avtalegiro",
    "efaktura",
    "straksbetaling",
    "overføring",
    "overforing",
    "nettgiro",
    "giro",
    "betaling",
    "uttak",
    "minibank",
    "mobilbetaling",
];

const CORPORATE_SUFFIXES: &[&str] = &[
    "inc", "llc", "ltd", "limited", "plc", "corp", "gmbh", "bv", "nv", "sa", "oy", "aps",
    "as", "asa", "ab", "ans", "da", "nuf", "no", "se", "dk", "uk", "gb", "us", "ie", "nl",
    "de", "lu", "norway", "norge", "sweden", "denmark", "ireland",
];

const COMMON_LOCATION_SUFFIXES: &[&str] = &[
    // Major international & European cities
    "london",
    "manchester",
    "dublin",
    "stockholm",
    "copenhagen",
    "amsterdam",
    "berlin",
    "paris",
    "zurich",
    "helsinki",
    // Major Norwegian cities
    "oslo",
    "bergen",
    "trondheim",
    "stavanger",
    "drammen",
    "fredrikstad",
    "kristiansand",
    "sandnes",
    "tromsø",
    "tromso",
    "sarpsborg",
    "skien",
    "ålesund",
    "alesund",
    "sandefjord",
    "haugesund",
    "tønsberg",
    "tonsberg",
    "moss",
    "porsgrunn",
    "bodø",
    "bodo",
    "arendal",
    "hamar",
    "lillehammer",
    "bærum",
    "baerum",
    "sandvika",
    "lillestrøm",
    "lillestrom",
    "fornebu",
    "gardermoen",
    "asker",
];

const TRANSFER_HINTS: &[&str] = &[
    // English & international transfer hints
    "transfer",
    "internal transfer",
    "own account",
    "to account",
    "from account",
    "credit card",
    "card payment",
    "bill payment",
    "autopay",
    "repayment",
    "savings",
    "invoice",
    // Norwegian transfer hints
    "overføring",
    "overforing",
    "egenkonto",
    "til konto",
    "fra konto",
    "kredittkort",
    "innbetaling",
    "faktura",
];

fn date_time_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\b(?:\d{4}-\d{2}-\d{2}|\d{2}[./]\d{2}(?:[./]\d{2,4})?|\d{2}:\d{2})\b")
            .expect("valid date_time regex")
    })
}

fn masked_card_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:\b(?:xxxx|kort|card)\s*\*?\s*\d{4}\b|\*{2,}\d{4}\b|\*\d{4}\b)")
            .expect("valid masked_card regex")
    })
}

fn strip_leading_prefix<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.starts_with(prefix) {
        let rest = &s[prefix.len()..];
        if rest.is_empty()
            || prefix.ends_with('*')
            || prefix.ends_with('_')
            || rest.starts_with(char::is_whitespace)
            || rest.starts_with('*')
            || rest.starts_with(':')
            || rest.starts_with('-')
        {
            return Some(rest.trim_start_matches(|c: char| {
                c.is_whitespace() || matches!(c, '*' | ':' | '-')
            }));
        }
    }
    None
}

fn is_branch_id_token(token: &str, prev_token: Option<&str>) -> bool {
    if let Some(rest) = token.strip_prefix('#') {
        return !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit());
    }
    if (2..=6).contains(&token.len()) && token.chars().all(|c| c.is_ascii_digit()) {
        if token == "1000" && prev_token == Some("rema") {
            return false;
        }
        return true;
    }
    false
}

/// Normalizes bank merchant and remittance text into a clean canonical merchant name.
pub fn normalize_merchant(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let lower = trimmed.to_lowercase();
    let mut s = lower.as_str();

    // Loop-strip common leading bank/payment prefixes.
    loop {
        let mut stripped = false;
        for prefix in BANK_PREFIXES {
            if let Some(rest) = strip_leading_prefix(s, prefix) {
                s = rest;
                stripped = true;
                break;
            }
        }
        if !stripped {
            break;
        }
    }

    let without_dates = date_time_regex().replace_all(s, " ");
    let without_cards = masked_card_regex().replace_all(&without_dates, " ");

    let cleaned: String = without_cards
        .chars()
        .map(|c| {
            if matches!(c, '*' | '_' | '/' | ',' | ';' | ':' | '(' | ')') {
                ' '
            } else {
                c
            }
        })
        .collect();

    let mut tokens: Vec<&str> = cleaned.split_whitespace().collect();

    while tokens.len() > 1 {
        let last = *tokens.last().expect("tokens non-empty");
        let prev = tokens.get(tokens.len() - 2).copied();

        if CORPORATE_SUFFIXES.contains(&last)
            || COMMON_LOCATION_SUFFIXES.contains(&last)
            || is_branch_id_token(last, prev)
            || matches!(last, "store" | "branch" | "avd" | "nr")
        {
            tokens.pop();
        } else {
            break;
        }
    }

    if tokens.is_empty() {
        let fallback = lower.split_whitespace().collect::<Vec<_>>().join(" ");
        if fallback.is_empty() {
            None
        } else {
            Some(fallback)
        }
    } else {
        Some(tokens.join(" "))
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema, schemars::JsonSchema)]
pub struct RuleConditions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counterparty_iban: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merchant_exact: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merchant_contains: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remittance_contains: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remittance_regex: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcc: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_amount_minor: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_amount_minor: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<Uuid>,
}

fn clean_opt(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

impl RuleConditions {
    pub fn normalized(self) -> Self {
        Self {
            counterparty_iban: clean_opt(self.counterparty_iban)
                .map(|s| s.replace(' ', "").to_ascii_uppercase()),
            merchant_exact: clean_opt(self.merchant_exact),
            merchant_contains: clean_opt(self.merchant_contains),
            remittance_contains: clean_opt(self.remittance_contains),
            remittance_regex: clean_opt(self.remittance_regex),
            mcc: clean_opt(self.mcc),
            min_amount_minor: self.min_amount_minor,
            max_amount_minor: self.max_amount_minor,
            direction: clean_opt(self.direction).map(|s| s.to_ascii_lowercase()),
            account_id: self.account_id,
        }
    }

    pub fn has_any(&self) -> bool {
        self.counterparty_iban.is_some()
            || self.merchant_exact.is_some()
            || self.merchant_contains.is_some()
            || self.remittance_contains.is_some()
            || self.remittance_regex.is_some()
            || self.mcc.is_some()
            || self.min_amount_minor.is_some()
            || self.max_amount_minor.is_some()
            || self.direction.is_some()
            || self.account_id.is_some()
    }

    pub fn validate(&self) -> Result<(), AppError> {
        if !self.has_any() {
            return Err(AppError::BadRequest(
                "Rule conditions must specify at least one matching criterion.".to_string(),
            ));
        }

        if let Some(ref dir) = self.direction
            && !matches!(dir.as_str(), "debit" | "credit")
        {
            return Err(AppError::BadRequest(
                "direction must be either 'debit' or 'credit'.".to_string(),
            ));
        }

        if let Some(min) = self.min_amount_minor
            && min < 0
        {
            return Err(AppError::BadRequest(
                "min_amount_minor must be non-negative.".to_string(),
            ));
        }
        if let Some(max) = self.max_amount_minor
            && max < 0
        {
            return Err(AppError::BadRequest(
                "max_amount_minor must be non-negative.".to_string(),
            ));
        }
        if let (Some(min), Some(max)) = (self.min_amount_minor, self.max_amount_minor)
            && min > max
        {
            return Err(AppError::BadRequest(
                "min_amount_minor cannot exceed max_amount_minor.".to_string(),
            ));
        }

        if let Some(ref pattern) = self.remittance_regex {
            if pattern.chars().count() > MAX_REMITTANCE_REGEX_LEN {
                return Err(AppError::BadRequest(format!(
                    "remittance_regex must be at most {MAX_REMITTANCE_REGEX_LEN} characters."
                )));
            }
            build_remittance_regex(pattern)
                .map_err(|e| AppError::BadRequest(format!("Invalid remittance_regex: {e}")))?;
        }

        Ok(())
    }
}

#[derive(Debug, Clone)]
pub struct CategorizableTx {
    pub id: Uuid,
    pub account_id: Uuid,
    pub amount_minor: i64,
    pub merchant_raw: Option<String>,
    pub merchant_normalized: Option<String>,
    pub counterparty_iban: Option<String>,
    pub remittance_info: Option<String>,
    pub mcc: Option<String>,
}

/// Evaluates whether all specified conditions on a rule match the transaction.
pub const MAX_REMITTANCE_REGEX_LEN: usize = 512;
const REGEX_CACHE_CAPACITY: usize = 512;

fn build_remittance_regex(pattern: &str) -> Result<Regex, regex::Error> {
    RegexBuilder::new(pattern)
        .size_limit(1 << 20)
        .case_insensitive(true)
        .build()
}

/// Compiled rule regexes, shared across categorization runs. Matching runs once per
/// transaction x rule, so recompiling each time let large patterns pin the CPU.
fn cached_remittance_regex(pattern: &str) -> Option<Regex> {
    static CACHE: std::sync::LazyLock<std::sync::Mutex<HashMap<String, Option<Regex>>>> =
        std::sync::LazyLock::new(Default::default);
    let mut cache = CACHE.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(entry) = cache.get(pattern) {
        return entry.clone();
    }
    if cache.len() >= REGEX_CACHE_CAPACITY {
        cache.clear();
    }
    let compiled = build_remittance_regex(pattern).ok();
    cache.insert(pattern.to_string(), compiled.clone());
    compiled
}

pub fn rule_matches(conditions: &RuleConditions, tx: &CategorizableTx) -> bool {
    if !conditions.has_any() {
        return false;
    }

    if let Some(ref iban) = conditions.counterparty_iban {
        let Some(ref tx_iban) = tx.counterparty_iban else {
            return false;
        };
        let norm_cond = iban.replace(' ', "").to_ascii_uppercase();
        let norm_tx = tx_iban.replace(' ', "").to_ascii_uppercase();
        if norm_cond != norm_tx {
            return false;
        }
    }

    if let Some(ref expected) = conditions.merchant_exact {
        let cond_norm = normalize_merchant(expected);
        let tx_norm = tx
            .merchant_normalized
            .as_deref()
            .and_then(normalize_merchant)
            .or_else(|| tx.merchant_raw.as_deref().and_then(normalize_merchant));
        if cond_norm.is_none() || cond_norm != tx_norm {
            return false;
        }
    }

    if let Some(ref needle) = conditions.merchant_contains {
        let needle_lower = needle.trim().to_lowercase();
        if needle_lower.is_empty() {
            return false;
        }
        let matches_norm = tx
            .merchant_normalized
            .as_deref()
            .is_some_and(|m| m.to_lowercase().contains(&needle_lower));
        let matches_raw = tx
            .merchant_raw
            .as_deref()
            .is_some_and(|m| m.to_lowercase().contains(&needle_lower));
        if !matches_norm && !matches_raw {
            return false;
        }
    }

    if let Some(ref needle) = conditions.remittance_contains {
        let needle_lower = needle.trim().to_lowercase();
        let Some(ref rem) = tx.remittance_info else {
            return false;
        };
        if needle_lower.is_empty() || !rem.to_lowercase().contains(&needle_lower) {
            return false;
        }
    }

    if let Some(ref pattern) = conditions.remittance_regex {
        let Some(ref rem) = tx.remittance_info else {
            return false;
        };
        let Some(re) = cached_remittance_regex(pattern) else {
            return false;
        };
        if !re.is_match(rem) {
            return false;
        }
    }

    if let Some(ref mcc) = conditions.mcc {
        let Some(ref tx_mcc) = tx.mcc else {
            return false;
        };
        if tx_mcc.trim() != mcc.trim() {
            return false;
        }
    }

    let abs_amount = tx.amount_minor.unsigned_abs();
    if let Some(min) = conditions.min_amount_minor
        && abs_amount < min.unsigned_abs()
    {
        return false;
    }
    if let Some(max) = conditions.max_amount_minor
        && abs_amount > max.unsigned_abs()
    {
        return false;
    }

    if let Some(ref dir) = conditions.direction {
        match dir.as_str() {
            "debit" if tx.amount_minor >= 0 => return false,
            "credit" if tx.amount_minor <= 0 => return false,
            "debit" | "credit" => {}
            _ => return false,
        }
    }

    if let Some(account_id) = conditions.account_id
        && tx.account_id != account_id
    {
        return false;
    }

    true
}

/// Flags a rule as degraded when users frequently override its automatic assignments.
pub fn is_rule_degraded(hit_count: i32, override_count: i32) -> bool {
    override_count >= 3
        && (hit_count <= 0 || (override_count as f32) / ((hit_count + override_count) as f32) >= 0.30)
}

#[derive(Debug, Clone)]
pub struct AccountMeta {
    pub account_type: String,
    pub iban: Option<String>,
    pub bban: Option<String>,
}

#[derive(Debug, Clone)]
pub struct TransferCandidate {
    pub id: Uuid,
    pub account_id: Uuid,
    pub booking_date: NaiveDate,
    pub amount_minor: i64,
    pub base_amount_minor: i64,
    pub currency: String,
    pub merchant_raw: Option<String>,
    pub remittance_info: Option<String>,
    pub counterparty_iban: Option<String>,
    pub kind: String,
    pub transfer_pair_id: Option<Uuid>,
    pub is_category_locked: bool,
}

fn contains_transfer_hint(merchant_raw: Option<&str>, remittance: Option<&str>) -> bool {
    let combined = format!(
        "{} {}",
        merchant_raw.unwrap_or_default(),
        remittance.unwrap_or_default()
    )
    .to_lowercase();
    TRANSFER_HINTS.iter().any(|hint| combined.contains(hint))
}

/// Compares two account numbers, treating an IBAN and its domestic part (BBAN) as equal.
fn is_same_account_number(a: &str, b: &str) -> bool {
    fn domestic_part(number: &str) -> &str {
        let is_iban = number.len() > 4 && number.bytes().take(2).all(|c| c.is_ascii_alphabetic());
        if is_iban { number.get(4..).unwrap_or(number) } else { number }
    }

    let a = a.replace(' ', "").to_ascii_uppercase();
    let b = b.replace(' ', "").to_ascii_uppercase();
    if a.is_empty() || b.is_empty() {
        return false;
    }
    a == b || domestic_part(&a) == b || a == domestic_part(&b)
}

/// Whether a transaction's counterparty is `acc`, or `None` when either side is unknown.
fn counterparty_is_account(counterparty: Option<&str>, acc: &AccountMeta) -> Option<bool> {
    let counterparty = counterparty.filter(|c| !c.trim().is_empty())?;
    let mut numbers = [acc.iban.as_deref(), acc.bban.as_deref()]
        .into_iter()
        .flatten()
        .peekable();
    numbers.peek()?;
    Some(numbers.any(|number| is_same_account_number(counterparty, number)))
}

/// Detects internal account transfers and credit card monthly bill payoffs without double-counting.
///
/// Matching amounts and dates are not enough, since unrelated payments often share both. A pair
/// also needs a matching account number, account types that imply a transfer, or a transfer text
/// that no known counterparty contradicts.
pub fn detect_transfer_pairs(
    txs: &[TransferCandidate],
    accounts: &HashMap<Uuid, AccountMeta>,
) -> Vec<(Uuid, Uuid)> {
    let eligible: Vec<&TransferCandidate> = txs
        .iter()
        .filter(|t| !t.is_category_locked && t.kind != "ignored" && t.transfer_pair_id.is_none())
        .collect();

    let outflows: Vec<&TransferCandidate> =
        eligible.iter().copied().filter(|t| t.amount_minor < 0).collect();
    let inflows: Vec<&TransferCandidate> =
        eligible.iter().copied().filter(|t| t.amount_minor > 0).collect();

    let mut scored_pairs: Vec<(i32, Uuid, Uuid)> = Vec::new();

    for out_tx in &outflows {
        for in_tx in &inflows {
            if out_tx.account_id == in_tx.account_id {
                continue;
            }

            let days_apart = (out_tx.booking_date - in_tx.booking_date).num_days().abs();
            if days_apart > 3 {
                continue;
            }

            let amount_matches = if out_tx.currency.eq_ignore_ascii_case(&in_tx.currency) {
                out_tx.amount_minor == -in_tx.amount_minor
            } else {
                out_tx.base_amount_minor != 0
                    && out_tx.base_amount_minor == -in_tx.base_amount_minor
            };
            if !amount_matches {
                continue;
            }

            let Some(out_acc) = accounts.get(&out_tx.account_id) else {
                continue;
            };
            let Some(in_acc) = accounts.get(&in_tx.account_id) else {
                continue;
            };

            let counterparty_matches = [
                counterparty_is_account(out_tx.counterparty_iban.as_deref(), in_acc),
                counterparty_is_account(in_tx.counterparty_iban.as_deref(), out_acc),
            ];
            let is_confirmed = counterparty_matches.contains(&Some(true));
            let is_contradicted = !is_confirmed && counterparty_matches.contains(&Some(false));

            let is_card_payoff =
                out_acc.account_type != "credit_card" && in_acc.account_type == "credit_card";
            let involves_savings =
                out_acc.account_type == "savings" || in_acc.account_type == "savings";
            let has_hint = contains_transfer_hint(
                out_tx.merchant_raw.as_deref(),
                out_tx.remittance_info.as_deref(),
            ) || contains_transfer_hint(
                in_tx.merchant_raw.as_deref(),
                in_tx.remittance_info.as_deref(),
            );

            // Card payoffs may go through the issuer's collection account, so a different
            // counterparty does not rule them out.
            let has_evidence = is_confirmed
                || is_card_payoff
                || (!is_contradicted && (involves_savings || has_hint));
            if !has_evidence {
                continue;
            }

            let mut score: i32 = 10 - (days_apart as i32 * 5);
            if is_confirmed {
                score += 100;
            }
            if is_card_payoff {
                score += 40;
            }
            if has_hint {
                score += 20;
            }

            scored_pairs.push((score, out_tx.id, in_tx.id));
        }
    }

    scored_pairs.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)).then_with(|| a.2.cmp(&b.2)));

    let mut used: HashSet<Uuid> = HashSet::new();
    let mut matched = Vec::new();

    for (_score, out_id, in_id) in scored_pairs {
        if used.contains(&out_id) || used.contains(&in_id) {
            continue;
        }
        used.insert(out_id);
        used.insert(in_id);
        matched.push((out_id, in_id));
    }

    matched
}

#[derive(Debug, Clone)]
pub struct HistoricalLabeledTx {
    pub id: Uuid,
    pub amount_minor: i64,
    pub merchant_normalized: Option<String>,
    pub counterparty_iban: Option<String>,
    pub mcc: Option<String>,
    pub kind: String,
    pub category_id: Uuid,
    pub is_manual: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum LocalPrediction {
    AutoCategorize { category_id: Uuid, confidence: f32 },
    SuggestReview { category_id: Uuid, confidence: f32 },
    None,
}

fn token_jaccard(a: &str, b: &str) -> f32 {
    let set_a: HashSet<&str> = a.split_whitespace().collect();
    let set_b: HashSet<&str> = b.split_whitespace().collect();
    if set_a.is_empty() && set_b.is_empty() {
        return 1.0;
    }
    if set_a.is_empty() || set_b.is_empty() {
        return 0.0;
    }
    let intersection = set_a.intersection(&set_b).count() as f32;
    let union = set_a.union(&set_b).count() as f32;
    intersection / union
}

fn normalized_levenshtein(a: &str, b: &str) -> f32 {
    let chars_a: Vec<char> = a.chars().collect();
    let chars_b: Vec<char> = b.chars().collect();
    let len_a = chars_a.len();
    let len_b = chars_b.len();
    let max_len = len_a.max(len_b);
    if max_len == 0 {
        return 1.0;
    }

    let mut prev: Vec<usize> = (0..=len_b).collect();
    let mut curr = vec![0; len_b + 1];

    for (i, ca) in chars_a.iter().enumerate() {
        curr[0] = i + 1;
        for (j, cb) in chars_b.iter().enumerate() {
            let cost = usize::from(ca != cb);
            curr[j + 1] = (prev[j + 1] + 1).min(curr[j] + 1).min(prev[j] + cost);
        }
        std::mem::swap(&mut prev, &mut curr);
    }

    1.0 - (prev[len_b] as f32 / max_len as f32)
}

/// Predicts a category from historical manual/rule-labeled transactions using local similarity.
pub fn predict_category_local(
    tx: &CategorizableTx,
    history: &[HistoricalLabeledTx],
) -> LocalPrediction {
    let is_debit = tx.amount_minor < 0;
    let tx_iban = tx
        .counterparty_iban
        .as_deref()
        .map(|s| s.replace(' ', "").to_ascii_uppercase())
        .filter(|s| !s.is_empty());
    let tx_merchant = tx
        .merchant_normalized
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    struct BucketStats {
        total_weight: f32,
        best_sim: f32,
        count: usize,
    }

    let mut by_category: HashMap<Uuid, BucketStats> = HashMap::new();
    let mut total_weight: f32 = 0.0;

    for h in history {
        if h.id == tx.id || h.kind == "transfer" || (h.amount_minor < 0) != is_debit {
            continue;
        }

        let h_iban = h
            .counterparty_iban
            .as_deref()
            .map(|s| s.replace(' ', "").to_ascii_uppercase())
            .filter(|s| !s.is_empty());

        let sim = if let (Some(a), Some(b)) = (tx_iban.as_deref(), h_iban.as_deref())
            && a == b
        {
            0.95
        } else if let (Some(m1), Some(m2)) = (
            tx_merchant,
            h.merchant_normalized
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty()),
        ) {
            let mut s = if m1 == m2 {
                0.95
            } else {
                0.60 * token_jaccard(m1, m2) + 0.40 * normalized_levenshtein(m1, m2)
            };
            if let (Some(mcc1), Some(mcc2)) = (
                tx.mcc.as_deref().map(str::trim).filter(|v| !v.is_empty()),
                h.mcc.as_deref().map(str::trim).filter(|v| !v.is_empty()),
            ) && mcc1 == mcc2
            {
                s = (s + 0.05).min(0.95);
            }
            s
        } else {
            0.0
        };

        if sim < 0.50 {
            continue;
        }

        let base_weight = if h.is_manual { 1.2 } else { 1.0 };
        let weight = sim * base_weight;
        total_weight += weight;

        let entry = by_category.entry(h.category_id).or_insert(BucketStats {
            total_weight: 0.0,
            best_sim: 0.0,
            count: 0,
        });
        entry.total_weight += weight;
        if sim > entry.best_sim {
            entry.best_sim = sim;
        }
        entry.count += 1;
    }

    let Some((best_cat, stats)) = by_category.into_iter().max_by(|a, b| {
        a.1.total_weight
            .total_cmp(&b.1.total_weight)
            .then_with(|| a.0.cmp(&b.0))
    }) else {
        return LocalPrediction::None;
    };

    if total_weight <= 0.0 {
        return LocalPrediction::None;
    }

    let consensus = stats.total_weight / total_weight;
    let mut confidence = stats.best_sim * (0.65 + 0.35 * consensus);
    if stats.count >= 2 && stats.best_sim >= 0.85 {
        confidence = (confidence + 0.03).min(0.99);
    } else if stats.count == 1 && stats.best_sim < 0.90 {
        confidence *= 0.90;
    }

    if confidence >= 0.85 {
        LocalPrediction::AutoCategorize {
            category_id: best_cat,
            confidence,
        }
    } else if confidence >= 0.50 {
        LocalPrediction::SuggestReview {
            category_id: best_cat,
            confidence,
        }
    } else {
        LocalPrediction::None
    }
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct RuleProposal {
    pub suggested_name: String,
    pub conditions: RuleConditions,
    pub target_category_id: Uuid,
    pub target_kind: Option<String>,
    pub matching_unlocked_count: i64,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct CategorizationRunSummary {
    pub scanned_count: i64,
    pub transfers_paired_count: i64,
    pub rule_matched_count: i64,
    pub learned_auto_count: i64,
    pub review_flagged_count: i64,
    pub uncategorized_count: i64,
}

pub fn build_rule_proposal(
    tx: &CategorizableTx,
    target_category_id: Uuid,
    target_kind: Option<String>,
) -> Option<(String, RuleConditions)> {
    let direction = if tx.amount_minor < 0 {
        Some("debit".to_string())
    } else if tx.amount_minor > 0 {
        Some("credit".to_string())
    } else {
        None
    };

    if let Some(ref norm) = tx
        .merchant_normalized
        .as_deref()
        .and_then(normalize_merchant)
        .or_else(|| tx.merchant_raw.as_deref().and_then(normalize_merchant))
    {
        return Some((
            format!("Match {norm}"),
            RuleConditions {
                merchant_exact: Some(norm.clone()),
                direction,
                ..Default::default()
            },
        ));
    }

    if let Some(ref iban) = tx
        .counterparty_iban
        .as_deref()
        .map(|s| s.replace(' ', "").to_ascii_uppercase())
        .filter(|s| !s.is_empty())
    {
        return Some((
            format!("Match IBAN {iban}"),
            RuleConditions {
                counterparty_iban: Some(iban.clone()),
                direction,
                ..Default::default()
            },
        ));
    }

    if let Some(ref rem) = tx
        .remittance_info
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let snippet: String = rem.chars().take(48).collect();
        return Some((
            format!("Match \"{snippet}\""),
            RuleConditions {
                remittance_contains: Some(snippet),
                direction,
                ..Default::default()
            },
        ));
    }

    let _ = target_category_id;
    let _ = target_kind;
    None
}

#[derive(sqlx::FromRow)]
struct AccountRow {
    id: Uuid,
    account_type: String,
    iban: Option<String>,
    bban: Option<String>,
}

#[derive(sqlx::FromRow)]
struct ActiveRuleRow {
    id: Uuid,
    conditions: serde_json::Value,
    target_category_id: Option<Uuid>,
    target_kind: Option<String>,
    confidence_score: f32,
}

#[derive(sqlx::FromRow)]
struct TxPipelineRow {
    id: Uuid,
    account_id: Uuid,
    booking_date: NaiveDate,
    amount_minor: i64,
    base_amount_minor: i64,
    currency: String,
    merchant_raw: Option<String>,
    merchant_normalized: Option<String>,
    counterparty_iban: Option<String>,
    remittance_info: Option<String>,
    mcc: Option<String>,
    kind: String,
    transfer_pair_id: Option<Uuid>,
    category_id: Option<Uuid>,
    categorization_source: String,
    is_category_locked: bool,
    matched_rule_id: Option<Uuid>,
}

/// Returns true if an explicit categorization rule should be evaluated on a transaction.
pub fn should_evaluate_rule_on_tx(
    is_category_locked: bool,
    kind: &str,
    categorization_source: &str,
) -> bool {
    !is_category_locked
        && kind != "transfer"
        && kind != "ignored"
        && categorization_source != "manual"
}

/// Returns true if the local statistical matcher should run on a transaction.
/// Strictly additive: never overwrites manual assignments or existing categories.
pub fn should_run_learned_prediction(
    is_category_locked: bool,
    kind: &str,
    categorization_source: &str,
    category_id: Option<Uuid>,
    rule_matched: bool,
) -> bool {
    !is_category_locked
        && kind != "transfer"
        && kind != "ignored"
        && !rule_matched
        && categorization_source != "manual"
        && category_id.is_none()
}

/// Applies a single newly created active rule to existing unlocked, non-manual transactions
/// without disturbing unrelated categorized transactions.
pub async fn apply_rule_to_existing_transactions(
    db: &PgPool,
    user_id: Uuid,
    rule_id: Uuid,
) -> Result<CategorizationRunSummary, AppError> {
    let Some(rule) = sqlx::query_as::<_, ActiveRuleRow>(
        r#"
        SELECT id, conditions, target_category_id, target_kind, confidence_score
        FROM categorization_rules
        WHERE id = $1 AND user_id = $2 AND is_active = true
        "#,
    )
    .bind(rule_id)
    .bind(user_id)
    .fetch_optional(db)
    .await?
    else {
        return Ok(CategorizationRunSummary {
            scanned_count: 0,
            transfers_paired_count: 0,
            rule_matched_count: 0,
            learned_auto_count: 0,
            review_flagged_count: 0,
            uncategorized_count: 0,
        });
    };

    let cond = serde_json::from_value::<RuleConditions>(rule.conditions)
        .map_err(|e| AppError::Internal(format!("Invalid rule conditions JSON: {e}")))?
        .normalized();
    if cond.validate().is_err() {
        return Ok(CategorizationRunSummary {
            scanned_count: 0,
            transfers_paired_count: 0,
            rule_matched_count: 0,
            learned_auto_count: 0,
            review_flagged_count: 0,
            uncategorized_count: 0,
        });
    }

    let txs = sqlx::query_as::<_, TxPipelineRow>(
        r#"
        SELECT
            id, account_id, booking_date, amount_minor, base_amount_minor,
            TRIM(currency) AS currency, merchant_raw, merchant_normalized,
            counterparty_iban, remittance_info, mcc, kind, transfer_pair_id,
            category_id, categorization_source, is_category_locked, matched_rule_id
        FROM transactions
        WHERE user_id = $1
        ORDER BY booking_date DESC, id DESC
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let scanned_count = txs.len() as i64;
    let mut rule_matched_count: i64 = 0;
    let mut new_hits: i32 = 0;

    for row in &txs {
        if !should_evaluate_rule_on_tx(
            row.is_category_locked,
            &row.kind,
            &row.categorization_source,
        ) {
            continue;
        }

        let cat_tx = CategorizableTx {
            id: row.id,
            account_id: row.account_id,
            amount_minor: row.amount_minor,
            merchant_raw: row.merchant_raw.clone(),
            merchant_normalized: row.merchant_normalized.clone(),
            counterparty_iban: row.counterparty_iban.clone(),
            remittance_info: row.remittance_info.clone(),
            mcc: row.mcc.clone(),
        };

        if rule_matches(&cond, &cat_tx) {
            let next_kind = rule.target_kind.as_deref().unwrap_or(row.kind.as_str());
            let next_cat_id = rule.target_category_id.or(row.category_id);
            let is_new_hit = row.matched_rule_id != Some(rule.id);

            sqlx::query(
                r#"
                UPDATE transactions
                SET category_id = $1,
                    kind = $2,
                    matched_rule_id = $3,
                    suggested_category_id = NULL,
                    categorization_source = 'rule',
                    categorization_confidence = $4,
                    updated_at = now()
                WHERE id = $5 AND user_id = $6 AND is_category_locked = false
                "#,
            )
            .bind(next_cat_id)
            .bind(next_kind)
            .bind(rule.id)
            .bind(rule.confidence_score)
            .bind(row.id)
            .bind(user_id)
            .execute(db)
            .await?;

            if is_new_hit {
                new_hits += 1;
            }
            rule_matched_count += 1;
        }
    }

    if new_hits > 0 {
        sqlx::query(
            r#"
            UPDATE categorization_rules
            SET hit_count = hit_count + $1,
                last_matched_at = now()
            WHERE id = $2 AND user_id = $3
            "#,
        )
        .bind(new_hits)
        .bind(rule.id)
        .bind(user_id)
        .execute(db)
        .await?;
    }

    Ok(CategorizationRunSummary {
        scanned_count,
        transfers_paired_count: 0,
        rule_matched_count,
        learned_auto_count: 0,
        review_flagged_count: 0,
        uncategorized_count: 0,
    })
}

/// Detaches the other side of transfers whose counterpart is reclassified or removed. Unlocked
/// partners go back to being ordinary income or expenses, ready to be categorized again.
pub async fn release_transfer_partners(
    conn: &mut PgConnection,
    user_id: Uuid,
    transaction_ids: &[Uuid],
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        UPDATE transactions
        SET transfer_pair_id = NULL,
            kind = CASE
                WHEN is_category_locked THEN kind
                WHEN amount_minor < 0 THEN 'expense'
                ELSE 'income'
            END,
            category_id = CASE WHEN is_category_locked THEN category_id END,
            categorization_source = CASE
                WHEN is_category_locked THEN categorization_source
                ELSE 'uncategorized'
            END,
            categorization_confidence = CASE
                WHEN is_category_locked THEN categorization_confidence
            END,
            updated_at = now()
        WHERE user_id = $1 AND transfer_pair_id = ANY($2)
        "#,
    )
    .bind(user_id)
    .bind(transaction_ids)
    .execute(conn)
    .await?;

    Ok(())
}

/// Runs transfer pairing, rule evaluation, and local statistical categorization for a user.
pub async fn run_categorization_for_user(
    db: &PgPool,
    user_id: Uuid,
) -> Result<CategorizationRunSummary, AppError> {
    let account_rows = sqlx::query_as::<_, AccountRow>(
        "SELECT id, account_type, iban, bban FROM accounts WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let accounts: HashMap<Uuid, AccountMeta> = account_rows
        .into_iter()
        .map(|a| {
            (
                a.id,
                AccountMeta {
                    account_type: a.account_type,
                    iban: a.iban,
                    bban: a.bban,
                },
            )
        })
        .collect();

    let rule_rows = sqlx::query_as::<_, ActiveRuleRow>(
        r#"
        SELECT id, conditions, target_category_id, target_kind, confidence_score
        FROM categorization_rules
        WHERE user_id = $1 AND is_active = true
        ORDER BY priority ASC, created_at ASC
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let parsed_rules: Vec<(Uuid, RuleConditions, Option<Uuid>, Option<String>, f32)> = rule_rows
        .into_iter()
        .filter_map(|r| {
            let cond = serde_json::from_value::<RuleConditions>(r.conditions)
                .ok()?
                .normalized();
            if cond.validate().is_err() {
                return None;
            }
            Some((
                r.id,
                cond,
                r.target_category_id,
                r.target_kind,
                r.confidence_score,
            ))
        })
        .collect();

    let mut txs = sqlx::query_as::<_, TxPipelineRow>(
        r#"
        SELECT
            id, account_id, booking_date, amount_minor, base_amount_minor,
            TRIM(currency) AS currency, merchant_raw, merchant_normalized,
            counterparty_iban, remittance_info, mcc, kind, transfer_pair_id,
            category_id, categorization_source, is_category_locked, matched_rule_id
        FROM transactions
        WHERE user_id = $1
        ORDER BY booking_date DESC, id DESC
        "#,
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let scanned_count = txs.len() as i64;

    // Ensure merchant_normalized reflects canonical merchant normalization.
    for row in &mut txs {
        let source_text = row
            .merchant_raw
            .as_deref()
            .or(row.remittance_info.as_deref());
        if let Some(raw_text) = source_text {
            let norm = normalize_merchant(raw_text);
            if norm.is_some() && norm != row.merchant_normalized {
                sqlx::query(
                    "UPDATE transactions SET merchant_normalized = $1, updated_at = now() WHERE id = $2 AND user_id = $3",
                )
                .bind(&norm)
                .bind(row.id)
                .bind(user_id)
                .execute(db)
                .await?;
                row.merchant_normalized = norm;
            }
        }
    }

    let transfer_category_id: Option<Uuid> = sqlx::query_scalar(
        r#"
        SELECT id
        FROM categories
        WHERE user_id = $1 AND kind = 'transfer'
        ORDER BY is_system DESC, created_at ASC
        LIMIT 1
        "#,
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?;

    // Pass 2: Internal & credit card transfer pairing
    let transfer_candidates: Vec<TransferCandidate> = txs
        .iter()
        .map(|t| TransferCandidate {
            id: t.id,
            account_id: t.account_id,
            booking_date: t.booking_date,
            amount_minor: t.amount_minor,
            base_amount_minor: t.base_amount_minor,
            currency: t.currency.clone(),
            merchant_raw: t.merchant_raw.clone(),
            remittance_info: t.remittance_info.clone(),
            counterparty_iban: t.counterparty_iban.clone(),
            kind: t.kind.clone(),
            transfer_pair_id: t.transfer_pair_id,
            is_category_locked: t.is_category_locked,
        })
        .collect();

    let pairs = detect_transfer_pairs(&transfer_candidates, &accounts);
    let mut newly_paired_ids: HashSet<Uuid> = HashSet::new();
    let transfers_paired_count = pairs.len() as i64;

    for (out_id, in_id) in pairs {
        newly_paired_ids.insert(out_id);
        newly_paired_ids.insert(in_id);

        sqlx::query(
            r#"
            UPDATE transactions
            SET kind = 'transfer',
                transfer_pair_id = $1,
                category_id = COALESCE($2, category_id),
                suggested_category_id = NULL,
                matched_rule_id = NULL,
                categorization_source = 'rule',
                categorization_confidence = 1.0,
                updated_at = now()
            WHERE id = $3 AND user_id = $4 AND is_category_locked = false
            "#,
        )
        .bind(in_id)
        .bind(transfer_category_id)
        .bind(out_id)
        .bind(user_id)
        .execute(db)
        .await?;

        sqlx::query(
            r#"
            UPDATE transactions
            SET kind = 'transfer',
                transfer_pair_id = $1,
                category_id = COALESCE($2, category_id),
                suggested_category_id = NULL,
                matched_rule_id = NULL,
                categorization_source = 'rule',
                categorization_confidence = 1.0,
                updated_at = now()
            WHERE id = $3 AND user_id = $4 AND is_category_locked = false
            "#,
        )
        .bind(out_id)
        .bind(transfer_category_id)
        .bind(in_id)
        .bind(user_id)
        .execute(db)
        .await?;
    }

    if !newly_paired_ids.is_empty() {
        for row in &mut txs {
            if newly_paired_ids.contains(&row.id) {
                row.kind = "transfer".to_string();
                if let Some(cat_id) = transfer_category_id {
                    row.category_id = Some(cat_id);
                }
                row.categorization_source = "rule".to_string();
                row.matched_rule_id = None;
            }
        }
    }

    // Pass 3: Explicit & learned rules
    let mut rule_matched_count: i64 = 0;
    let mut rule_matched_tx_ids: HashSet<Uuid> = HashSet::new();
    let mut rule_new_hits: HashMap<Uuid, i32> = HashMap::new();

    for row in &mut txs {
        if !should_evaluate_rule_on_tx(
            row.is_category_locked,
            &row.kind,
            &row.categorization_source,
        ) {
            continue;
        }

        let cat_tx = CategorizableTx {
            id: row.id,
            account_id: row.account_id,
            amount_minor: row.amount_minor,
            merchant_raw: row.merchant_raw.clone(),
            merchant_normalized: row.merchant_normalized.clone(),
            counterparty_iban: row.counterparty_iban.clone(),
            remittance_info: row.remittance_info.clone(),
            mcc: row.mcc.clone(),
        };

        if let Some((rule_id, _cond, target_cat_id, target_kind, confidence)) =
            parsed_rules.iter().find(|(_, cond, _, _, _)| rule_matches(cond, &cat_tx))
        {
            let next_kind = target_kind.as_deref().unwrap_or(row.kind.as_str());
            let next_cat_id = (*target_cat_id).or(row.category_id);
            let is_new_hit = row.matched_rule_id != Some(*rule_id);

            sqlx::query(
                r#"
                UPDATE transactions
                SET category_id = $1,
                    kind = $2,
                    matched_rule_id = $3,
                    suggested_category_id = NULL,
                    categorization_source = 'rule',
                    categorization_confidence = $4,
                    updated_at = now()
                WHERE id = $5 AND user_id = $6 AND is_category_locked = false
                "#,
            )
            .bind(next_cat_id)
            .bind(next_kind)
            .bind(*rule_id)
            .bind(*confidence)
            .bind(row.id)
            .bind(user_id)
            .execute(db)
            .await?;

            if is_new_hit {
                *rule_new_hits.entry(*rule_id).or_insert(0) += 1;
            }

            row.category_id = next_cat_id;
            row.kind = next_kind.to_string();
            row.matched_rule_id = Some(*rule_id);
            row.categorization_source = "rule".to_string();
            rule_matched_tx_ids.insert(row.id);
            rule_matched_count += 1;
        }
    }

    for (rule_id, delta) in rule_new_hits {
        sqlx::query(
            r#"
            UPDATE categorization_rules
            SET hit_count = hit_count + $1,
                last_matched_at = now()
            WHERE id = $2 AND user_id = $3
            "#,
        )
        .bind(delta)
        .bind(rule_id)
        .bind(user_id)
        .execute(db)
        .await?;
    }

    // Pass 4: Local statistical / fuzzy matcher over historical manual & rule-labeled transactions
    let history: Vec<HistoricalLabeledTx> = txs
        .iter()
        .filter_map(|row| {
            let cat_id = row.category_id?;
            if !matches!(row.categorization_source.as_str(), "manual" | "rule")
                || row.kind == "transfer"
            {
                return None;
            }
            Some(HistoricalLabeledTx {
                id: row.id,
                amount_minor: row.amount_minor,
                merchant_normalized: row.merchant_normalized.clone(),
                counterparty_iban: row.counterparty_iban.clone(),
                mcc: row.mcc.clone(),
                kind: row.kind.clone(),
                category_id: cat_id,
                is_manual: row.categorization_source == "manual",
            })
        })
        .collect();

    let mut learned_auto_count: i64 = 0;
    let mut review_flagged_count: i64 = 0;
    let mut uncategorized_count: i64 = 0;

    for row in &txs {
        if !should_run_learned_prediction(
            row.is_category_locked,
            &row.kind,
            &row.categorization_source,
            row.category_id,
            rule_matched_tx_ids.contains(&row.id),
        ) {
            continue;
        }

        let cat_tx = CategorizableTx {
            id: row.id,
            account_id: row.account_id,
            amount_minor: row.amount_minor,
            merchant_raw: row.merchant_raw.clone(),
            merchant_normalized: row.merchant_normalized.clone(),
            counterparty_iban: row.counterparty_iban.clone(),
            remittance_info: row.remittance_info.clone(),
            mcc: row.mcc.clone(),
        };

        match predict_category_local(&cat_tx, &history) {
            LocalPrediction::AutoCategorize {
                category_id,
                confidence,
            } => {
                sqlx::query(
                    r#"
                    UPDATE transactions
                    SET category_id = $1,
                        suggested_category_id = NULL,
                        matched_rule_id = NULL,
                        categorization_source = 'learned',
                        categorization_confidence = $2,
                        updated_at = now()
                    WHERE id = $3 AND user_id = $4 AND is_category_locked = false
                    "#,
                )
                .bind(category_id)
                .bind(confidence)
                .bind(row.id)
                .bind(user_id)
                .execute(db)
                .await?;
                learned_auto_count += 1;
            }
            LocalPrediction::SuggestReview {
                category_id,
                confidence,
            } => {
                sqlx::query(
                    r#"
                    UPDATE transactions
                    SET category_id = NULL,
                        suggested_category_id = $1,
                        matched_rule_id = NULL,
                        categorization_source = 'uncategorized',
                        categorization_confidence = $2,
                        updated_at = now()
                    WHERE id = $3 AND user_id = $4 AND is_category_locked = false
                    "#,
                )
                .bind(category_id)
                .bind(confidence)
                .bind(row.id)
                .bind(user_id)
                .execute(db)
                .await?;
                review_flagged_count += 1;
            }
            LocalPrediction::None => {
                sqlx::query(
                    r#"
                    UPDATE transactions
                    SET category_id = NULL,
                        suggested_category_id = NULL,
                        matched_rule_id = NULL,
                        categorization_source = 'uncategorized',
                        categorization_confidence = NULL,
                        updated_at = now()
                    WHERE id = $1 AND user_id = $2 AND is_category_locked = false
                    "#,
                )
                .bind(row.id)
                .bind(user_id)
                .execute(db)
                .await?;
                uncategorized_count += 1;
            }
        }
    }

    Ok(CategorizationRunSummary {
        scanned_count,
        transfers_paired_count,
        rule_matched_count,
        learned_auto_count,
        review_flagged_count,
        uncategorized_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn date(y: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, d).unwrap()
    }

    #[test]
    fn normalizes_bank_merchant_and_payment_strings() {
        assert_eq!(
            normalize_merchant("VISA PURCHASE 12/05 TESCO 3412 LONDON GB").as_deref(),
            Some("tesco")
        );
        assert_eq!(
            normalize_merchant("DIRECT DEBIT SPOTIFY LTD").as_deref(),
            Some("spotify")
        );
        assert_eq!(
            normalize_merchant("PAYPAL *DIGITALOCEAN INC").as_deref(),
            Some("digitalocean")
        );
        assert_eq!(
            normalize_merchant("Varekjøp REMA 1000 0412 OSLO").as_deref(),
            Some("rema 1000")
        );
        assert_eq!(
            normalize_merchant("Kortkjøp 01.12 KIWI 412 TRONDHEIM").as_deref(),
            Some("kiwi")
        );
        assert_eq!(
            normalize_merchant("VIPPS *Kaffebrenneriet").as_deref(),
            Some("kaffebrenneriet")
        );
        assert_eq!(
            normalize_merchant("Avtalegiro 15.12 TIBBER NORGE AS").as_deref(),
            Some("tibber")
        );
        assert_eq!(
            normalize_merchant("Straksbetaling 01.12.2026 XXXX4321 NARVESEN 0055 BERGEN")
                .as_deref(),
            Some("narvesen")
        );
    }

    #[test]
    fn detects_internal_and_credit_card_payoff_transfers() {
        let checking_id = Uuid::new_v4();
        let cc_id = Uuid::new_v4();

        let mut accounts = HashMap::new();
        accounts.insert(
            checking_id,
            AccountMeta {
                account_type: "checking".to_string(),
                iban: Some("NO9386011117947".to_string()),
                bban: None,
            },
        );
        accounts.insert(
            cc_id,
            AccountMeta {
                account_type: "credit_card".to_string(),
                iban: Some("NO1122334455667".to_string()),
                bban: None,
            },
        );

        let payoff_out = Uuid::new_v4();
        let payoff_in = Uuid::new_v4();
        let cc_purchase = Uuid::new_v4();
        let stale_in = Uuid::new_v4();

        let candidates = vec![
            TransferCandidate {
                id: payoff_out,
                account_id: checking_id,
                booking_date: date(2026, 12, 5),
                amount_minor: -150_000,
                base_amount_minor: -150_000,
                currency: "NOK".to_string(),
                merchant_raw: Some("Kredittkort faktura".to_string()),
                remittance_info: Some("Innbetaling Mastercard".to_string()),
                counterparty_iban: Some("NO1122334455667".to_string()),
                kind: "expense".to_string(),
                transfer_pair_id: None,
                is_category_locked: false,
            },
            TransferCandidate {
                id: payoff_in,
                account_id: cc_id,
                booking_date: date(2026, 12, 6),
                amount_minor: 150_000,
                base_amount_minor: 150_000,
                currency: "NOK".to_string(),
                merchant_raw: Some("Innbetaling".to_string()),
                remittance_info: None,
                counterparty_iban: None,
                kind: "income".to_string(),
                transfer_pair_id: None,
                is_category_locked: false,
            },
            TransferCandidate {
                id: cc_purchase,
                account_id: cc_id,
                booking_date: date(2026, 12, 6),
                amount_minor: -34990,
                base_amount_minor: -34990,
                currency: "NOK".to_string(),
                merchant_raw: Some("REMA 1000 OSLO".to_string()),
                remittance_info: None,
                counterparty_iban: None,
                kind: "expense".to_string(),
                transfer_pair_id: None,
                is_category_locked: false,
            },
            TransferCandidate {
                id: stale_in,
                account_id: cc_id,
                booking_date: date(2026, 12, 12),
                amount_minor: 150_000,
                base_amount_minor: 150_000,
                currency: "NOK".to_string(),
                merchant_raw: Some("Late".to_string()),
                remittance_info: None,
                counterparty_iban: None,
                kind: "income".to_string(),
                transfer_pair_id: None,
                is_category_locked: false,
            },
        ];

        let pairs = detect_transfer_pairs(&candidates, &accounts);
        assert_eq!(pairs, vec![(payoff_out, payoff_in)]);
    }

    #[test]
    fn transfer_pairing_requires_more_than_equal_amounts() {
        let checking_id = Uuid::new_v4();
        let other_id = Uuid::new_v4();
        let account = |account_type: &str, iban: &str| AccountMeta {
            account_type: account_type.to_string(),
            iban: Some(iban.to_string()),
            bban: None,
        };
        let tx = |account_id, amount_minor, text: &str, counterparty: Option<&str>| {
            TransferCandidate {
                id: Uuid::new_v4(),
                account_id,
                booking_date: date(2026, 12, 5),
                amount_minor,
                base_amount_minor: amount_minor,
                currency: "NOK".to_string(),
                merchant_raw: Some(text.to_string()),
                remittance_info: None,
                counterparty_iban: counterparty.map(ToString::to_string),
                kind: if amount_minor < 0 { "expense" } else { "income" }.to_string(),
                transfer_pair_id: None,
                is_category_locked: false,
            }
        };
        let pair_count = |other_type: &str, out_tx: TransferCandidate, in_tx: TransferCandidate| {
            let accounts = HashMap::from([
                (checking_id, account("checking", "NO9386011117947")),
                (other_id, account(other_type, "NO1122334455667")),
            ]);
            detect_transfer_pairs(&[out_tx, in_tx], &accounts).len()
        };

        // A card purchase and an unrelated payment from a friend, with and without a transfer text
        let purchase = || tx(other_id, -50_000, "Elkjøp", None);
        let friend = Some("NO5566778899001");
        assert_eq!(pair_count("credit_card", purchase(), tx(checking_id, 50_000, "Ola", None)), 0);
        assert_eq!(
            pair_count("credit_card", purchase(), tx(checking_id, 50_000, "Overføring", friend)),
            0
        );

        // A transfer to the user's own account, identified by its domestic account number
        assert_eq!(
            pair_count(
                "checking",
                tx(checking_id, -50_000, "Betaling", Some("22334455667")),
                tx(other_id, 50_000, "Betaling", None),
            ),
            1
        );
    }

    #[test]
    fn evaluates_rule_conditions_and_precedence() {
        let acc_id = Uuid::new_v4();
        let tx = CategorizableTx {
            id: Uuid::new_v4(),
            account_id: acc_id,
            amount_minor: -45900,
            merchant_raw: Some("Varekjøp REMA 1000 0412 OSLO".to_string()),
            merchant_normalized: Some("rema 1000".to_string()),
            counterparty_iban: Some("NO93 8601 1117 947".to_string()),
            remittance_info: Some("Avtalegiro ref 99123".to_string()),
            mcc: Some("5411".to_string()),
        };

        let matching = RuleConditions {
            counterparty_iban: Some("NO9386011117947".to_string()),
            merchant_exact: Some("REMA 1000 OSLO".to_string()),
            merchant_contains: Some("rema".to_string()),
            remittance_contains: Some("avtalegiro".to_string()),
            remittance_regex: Some(r"ref\s+\d{5}".to_string()),
            mcc: Some("5411".to_string()),
            min_amount_minor: Some(40000),
            max_amount_minor: Some(50000),
            direction: Some("debit".to_string()),
            account_id: Some(acc_id),
        };
        assert!(matching.validate().is_ok());
        assert!(rule_matches(&matching, &tx));

        let wrong_dir = RuleConditions {
            direction: Some("credit".to_string()),
            ..matching
        };
        assert!(!rule_matches(&wrong_dir, &tx));
    }

    #[test]
    fn local_statistical_matcher_enforces_thresholds_and_direction() {
        let groceries_id = Uuid::new_v4();
        let coffee_id = Uuid::new_v4();
        let salary_id = Uuid::new_v4();
        let acc_id = Uuid::new_v4();

        let history = vec![
            HistoricalLabeledTx {
                id: Uuid::new_v4(),
                amount_minor: -25000,
                merchant_normalized: Some("rema 1000".to_string()),
                counterparty_iban: None,
                mcc: Some("5411".to_string()),
                kind: "expense".to_string(),
                category_id: groceries_id,
                is_manual: true,
            },
            HistoricalLabeledTx {
                id: Uuid::new_v4(),
                amount_minor: -31000,
                merchant_normalized: Some("rema 1000".to_string()),
                counterparty_iban: None,
                mcc: Some("5411".to_string()),
                kind: "expense".to_string(),
                category_id: groceries_id,
                is_manual: true,
            },
            HistoricalLabeledTx {
                id: Uuid::new_v4(),
                amount_minor: -5900,
                merchant_normalized: Some("kaffebrenneriet".to_string()),
                counterparty_iban: None,
                mcc: None,
                kind: "expense".to_string(),
                category_id: coffee_id,
                is_manual: true,
            },
            HistoricalLabeledTx {
                id: Uuid::new_v4(),
                amount_minor: 4500000,
                merchant_normalized: Some("rema 1000".to_string()),
                counterparty_iban: None,
                mcc: None,
                kind: "income".to_string(),
                category_id: salary_id,
                is_manual: true,
            },
        ];

        // Exact repeated merchant -> AutoCategorize (>= 0.85)
        let exact_tx = CategorizableTx {
            id: Uuid::new_v4(),
            account_id: acc_id,
            amount_minor: -19900,
            merchant_raw: Some("REMA 1000".to_string()),
            merchant_normalized: Some("rema 1000".to_string()),
            counterparty_iban: None,
            remittance_info: None,
            mcc: Some("5411".to_string()),
        };
        assert!(matches!(
            predict_category_local(&exact_tx, &history),
            LocalPrediction::AutoCategorize { category_id, confidence }
                if category_id == groceries_id && confidence >= 0.85
        ));

        // Partial fuzzy match with 1 neighbor -> SuggestReview (0.50..0.85)
        let fuzzy_tx = CategorizableTx {
            id: Uuid::new_v4(),
            account_id: acc_id,
            amount_minor: -6500,
            merchant_raw: Some("Kaffebrenneriet Storo".to_string()),
            merchant_normalized: Some("kaffebrenneriet storo".to_string()),
            counterparty_iban: None,
            remittance_info: None,
            mcc: None,
        };
        assert!(matches!(
            predict_category_local(&fuzzy_tx, &history),
            LocalPrediction::SuggestReview { category_id, confidence }
                if category_id == coffee_id && (0.50..0.85).contains(&confidence)
        ));

        // Unrelated merchant -> None (< 0.50)
        let unknown_tx = CategorizableTx {
            id: Uuid::new_v4(),
            account_id: acc_id,
            amount_minor: -9900,
            merchant_raw: Some("Elkjøp".to_string()),
            merchant_normalized: Some("elkjop".to_string()),
            counterparty_iban: None,
            remittance_info: None,
            mcc: None,
        };
        assert_eq!(
            predict_category_local(&unknown_tx, &history),
            LocalPrediction::None
        );
    }

    #[test]
    fn builds_rule_proposal_and_flags_degraded_rules() {
        let cat_id = Uuid::new_v4();
        let tx = CategorizableTx {
            id: Uuid::new_v4(),
            account_id: Uuid::new_v4(),
            amount_minor: -34990,
            merchant_raw: Some("Varekjøp REMA 1000 0412 OSLO".to_string()),
            merchant_normalized: Some("rema 1000".to_string()),
            counterparty_iban: None,
            remittance_info: None,
            mcc: None,
        };

        let (name, cond) = build_rule_proposal(&tx, cat_id, Some("expense".to_string())).unwrap();
        assert_eq!(name, "Match rema 1000");
        assert_eq!(cond.merchant_exact.as_deref(), Some("rema 1000"));
        assert_eq!(cond.direction.as_deref(), Some("debit"));

        assert!(!is_rule_degraded(10, 2));
        assert!(is_rule_degraded(5, 3));
        assert!(!is_rule_degraded(20, 3));
    }

    #[test]
    fn preserves_manual_and_categorized_rows_across_repeated_runs() {
        let existing_cat = Some(Uuid::new_v4());

        // Manual assignments must never be overwritten by rules or Pass 4
        assert!(!should_evaluate_rule_on_tx(false, "expense", "manual"));
        assert!(!should_run_learned_prediction(
            false,
            "expense",
            "manual",
            existing_cat,
            false
        ));

        // Previously categorized transactions (e.g. learned/rule) must not be wiped by Pass 4
        assert!(!should_run_learned_prediction(
            false,
            "expense",
            "learned",
            existing_cat,
            false
        ));
        assert!(!should_run_learned_prediction(
            false,
            "expense",
            "rule",
            existing_cat,
            false
        ));

        // Truly uncategorized transactions remain eligible for rules and Pass 4
        assert!(should_evaluate_rule_on_tx(false, "expense", "uncategorized"));
        assert!(should_run_learned_prediction(
            false,
            "expense",
            "uncategorized",
            None,
            false
        ));
    }
}
