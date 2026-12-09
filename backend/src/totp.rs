use aes_gcm::aead::{OsRng, rand_core::RngCore};
use hmac::{Hmac, KeyInit, Mac};
use sha1::Sha1;
use url::form_urlencoded;

type HmacSha1 = Hmac<Sha1>;

const BASE32_ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const RECOVERY_ALPHABET: &[u8; 32] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
pub const TOTP_PERIOD_SECS: i64 = 30;
pub const TOTP_DIGITS: u32 = 6;
pub const RECOVERY_CODE_COUNT: usize = 8;

/// Encodes bytes as uppercase RFC 4648 Base32 without padding.
pub fn base32_encode(data: &[u8]) -> String {
    if data.is_empty() {
        return String::new();
    }

    let mut out = String::with_capacity((data.len() * 8).div_ceil(5));
    let mut buffer: u32 = 0;
    let mut bits_left: u8 = 0;

    for &byte in data {
        buffer = (buffer << 8) | u32::from(byte);
        bits_left += 8;
        while bits_left >= 5 {
            bits_left -= 5;
            let idx = ((buffer >> bits_left) & 0x1f) as usize;
            out.push(BASE32_ALPHABET[idx] as char);
        }
    }

    if bits_left > 0 {
        let idx = ((buffer << (5 - bits_left)) & 0x1f) as usize;
        out.push(BASE32_ALPHABET[idx] as char);
    }

    out
}

/// Decodes RFC 4648 Base32 (case-insensitive, ignoring ASCII whitespace and hyphens).
pub fn base32_decode(input: &str) -> Result<Vec<u8>, String> {
    let mut buffer: u32 = 0;
    let mut bits_left: u8 = 0;
    let mut out = Vec::with_capacity(input.len() * 5 / 8);

    for b in input.bytes() {
        if b.is_ascii_whitespace() || b == b'-' || b == b'=' {
            continue;
        }
        let upper = b.to_ascii_uppercase();
        let val = match upper {
            b'A'..=b'Z' => upper - b'A',
            b'2'..=b'7' => upper - b'2' + 26,
            _ => return Err("Invalid Base32 character in TOTP secret".to_string()),
        };

        buffer = (buffer << 5) | u32::from(val);
        bits_left += 5;
        if bits_left >= 8 {
            bits_left -= 8;
            out.push(((buffer >> bits_left) & 0xff) as u8);
        }
    }

    if out.is_empty() {
        return Err("TOTP secret cannot be empty".to_string());
    }

    Ok(out)
}

/// Generates a 160-bit Base32 TOTP secret (32 uppercase Base32 characters).
pub fn generate_totp_secret() -> String {
    let mut bytes = [0u8; 20];
    OsRng.fill_bytes(&mut bytes);
    base32_encode(&bytes)
}

/// Builds a standard `otpauth://totp/...` provisioning URI for authenticator apps.
pub fn build_otpauth_uri(issuer: &str, account_email: &str, base32_secret: &str) -> String {
    let encoded_issuer: String = form_urlencoded::byte_serialize(issuer.as_bytes()).collect();
    let encoded_email: String = form_urlencoded::byte_serialize(account_email.as_bytes()).collect();
    let query = form_urlencoded::Serializer::new(String::new())
        .append_pair("secret", base32_secret)
        .append_pair("issuer", issuer)
        .append_pair("algorithm", "SHA1")
        .append_pair("digits", "6")
        .append_pair("period", "30")
        .finish();

    format!("otpauth://totp/{encoded_issuer}:{encoded_email}?{query}")
}

/// Computes a 6-digit RFC 4226 / RFC 6238 HMAC-SHA1 TOTP code for a given time step.
pub fn totp_code_for_step(secret_bytes: &[u8], step: u64) -> String {
    let mut mac = <HmacSha1 as KeyInit>::new_from_slice(secret_bytes)
        .expect("HMAC accepts keys of any size");
    mac.update(&step.to_be_bytes());
    let result = mac.finalize().into_bytes();

    let offset = (result[19] & 0x0f) as usize;
    let binary = ((u32::from(result[offset]) & 0x7f) << 24)
        | (u32::from(result[offset + 1]) << 16)
        | (u32::from(result[offset + 2]) << 8)
        | u32::from(result[offset + 3]);

    let otp = binary % 10u32.pow(TOTP_DIGITS);
    format!("{otp:06}")
}

fn constant_time_eq_6(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.bytes()
        .zip(b.bytes())
        .fold(0u8, |acc, (x, y)| acc | (x ^ y))
        == 0
}

/// Verifies a 6-digit TOTP code within ±1 step (30s) while rejecting replayed steps.
/// Returns `Some(matched_step)` on success.
pub fn verify_totp_code(
    base32_secret: &str,
    user_code: &str,
    unix_secs: i64,
    last_used_step: Option<i64>,
) -> Option<i64> {
    let cleaned: String = user_code
        .chars()
        .filter(|c| !c.is_ascii_whitespace() && *c != '-')
        .collect();
    if cleaned.len() != 6 || !cleaned.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }

    let secret_bytes = base32_decode(base32_secret).ok()?;
    let current_step = unix_secs.div_euclid(TOTP_PERIOD_SECS);

    for delta in [-1i64, 0, 1] {
        let candidate_step = current_step + delta;
        if candidate_step < 0 {
            continue;
        }
        if last_used_step.is_some_and(|last| candidate_step <= last) {
            continue;
        }
        let expected = totp_code_for_step(&secret_bytes, candidate_step as u64);
        if constant_time_eq_6(&expected, &cleaned) {
            return Some(candidate_step);
        }
    }

    None
}

/// Generates `count` unambiguous `XXXX-XXXX` recovery codes using `OsRng`.
pub fn generate_recovery_codes(count: usize) -> Vec<String> {
    let mut codes = Vec::with_capacity(count);
    for _ in 0..count {
        let mut bytes = [0u8; 8];
        OsRng.fill_bytes(&mut bytes);
        let mut raw = String::with_capacity(9);
        for (idx, b) in bytes.iter().enumerate() {
            if idx == 4 {
                raw.push('-');
            }
            raw.push(RECOVERY_ALPHABET[(b & 0x1f) as usize] as char);
        }
        codes.push(raw);
    }
    codes
}

/// Normalizes a recovery code by stripping whitespace/hyphens and uppercasing.
pub fn normalize_recovery_code(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_ascii_whitespace() && *c != '-')
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    #[test]
    fn base32_roundtrip_and_whitespace_tolerance() {
        let sample = b"OpenFlow-2FA-Secret!";
        let encoded = base32_encode(sample);
        assert_eq!(base32_decode(&encoded).unwrap(), sample);

        let spaced = format!("  {} - {} ", &encoded[..8].to_lowercase(), &encoded[8..]);
        assert_eq!(base32_decode(&spaced).unwrap(), sample);
    }

    #[test]
    fn rfc6238_sha1_test_vectors() {
        // Official RFC 6238 SHA-1 test secret ("12345678901234567890"), truncated to 6 digits
        let secret = base32_encode(b"12345678901234567890");
        let vectors = [
            (59i64, "287082"),
            (1_111_111_109, "081804"),
            (1_234_567_890, "005924"),
            (2_000_000_000, "279037"),
        ];

        for (ts, expected_6) in vectors {
            let step = verify_totp_code(&secret, expected_6, ts, None);
            assert_eq!(step, Some(ts / 30), "failed vector at ts={ts}");
        }
    }

    #[test]
    fn totp_allows_clock_skew_and_blocks_replay() {
        let secret = generate_totp_secret();
        let secret_bytes = base32_decode(&secret).unwrap();
        let base_ts = 1_700_000_000i64;
        let current_step = base_ts / 30;

        let prev_code = totp_code_for_step(&secret_bytes, (current_step - 1) as u64);
        assert_eq!(
            verify_totp_code(&secret, &prev_code, base_ts, None),
            Some(current_step - 1)
        );

        let current_code = totp_code_for_step(&secret_bytes, current_step as u64);
        assert_eq!(
            verify_totp_code(&secret, &current_code, base_ts, Some(current_step - 1)),
            Some(current_step)
        );

        // Same or older step must be rejected once recorded as last_used_step
        assert_eq!(
            verify_totp_code(&secret, &current_code, base_ts, Some(current_step)),
            None
        );
        assert_eq!(
            verify_totp_code(&secret, &prev_code, base_ts, Some(current_step)),
            None
        );
    }

    #[test]
    fn recovery_codes_format_and_uniqueness() {
        let codes = generate_recovery_codes(RECOVERY_CODE_COUNT);
        assert_eq!(codes.len(), 8);
        let unique: HashSet<&String> = codes.iter().collect();
        assert_eq!(unique.len(), 8);
        for code in &codes {
            assert_eq!(code.len(), 9);
            assert_eq!(code.as_bytes()[4], b'-');
            assert_eq!(normalize_recovery_code(code).len(), 8);
        }
    }
}
