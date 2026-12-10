use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit, OsRng as AeadOsRng, rand_core::RngCore},
};
use argon2::{
    Argon2,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString, rand_core::OsRng},
};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use sha2::{Digest, Sha256};

use crate::error::AppError;

pub fn hash_password(password: &str) -> Result<String, AppError> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| AppError::Internal(format!("Password hashing failed: {e}")))
}

pub fn verify_password(password: &str, hash: &str) -> Result<bool, AppError> {
    let parsed = PasswordHash::new(hash)
        .map_err(|e| AppError::Internal(format!("Invalid stored password hash: {e}")))?;
    Ok(Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok())
}

pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

/// Generates a random bearer/session token: `(plaintext, prefix_preview, sha256_hex)`.
pub fn generate_random_token(prefix: &str) -> (String, String, String) {
    let mut bytes = [0u8; 32];
    AeadOsRng.fill_bytes(&mut bytes);
    let random_hex = hex::encode(bytes);
    let plaintext = format!("{prefix}{random_hex}");
    let prefix_len = (prefix.len() + 8).min(plaintext.len());
    let prefix_preview = plaintext[..prefix_len].to_string();
    let hash = sha256_hex(&plaintext);
    (plaintext, prefix_preview, hash)
}

pub fn generate_numeric_code_6() -> String {
    loop {
        let mut buf = [0u8; 4];
        AeadOsRng.fill_bytes(&mut buf);
        let value = u32::from_le_bytes(buf);
        if value < 4_294_000_000 {
            return format!("{:06}", value % 1_000_000);
        }
    }
}

/// Encrypts plaintext using AES-256-GCM with a random 96-bit nonce prepended, base64-encoded.
pub fn encrypt_secret(key: &[u8; 32], plaintext: &str) -> Result<String, AppError> {
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| AppError::Internal(format!("Cipher init failed: {e}")))?;
    let mut nonce_bytes = [0u8; 12];
    AeadOsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|e| AppError::Internal(format!("Encryption failed: {e}")))?;

    let mut combined = Vec::with_capacity(nonce_bytes.len() + ciphertext.len());
    combined.extend_from_slice(&nonce_bytes);
    combined.extend_from_slice(&ciphertext);
    Ok(BASE64.encode(combined))
}

pub fn decrypt_secret(key: &[u8; 32], encoded: &str) -> Result<String, AppError> {
    let combined = BASE64
        .decode(encoded)
        .map_err(|e| AppError::Internal(format!("Ciphertext decode failed: {e}")))?;
    if combined.len() < 13 {
        return Err(AppError::Internal("Ciphertext is too short".to_string()));
    }

    let (nonce_bytes, ciphertext) = combined.split_at(12);
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|e| AppError::Internal(format!("Cipher init failed: {e}")))?;
    let nonce = Nonce::from_slice(nonce_bytes);

    let plaintext = cipher
        .decrypt(nonce, ciphertext)
        .map_err(|_| AppError::Internal("Decryption failed (tampered or wrong key)".to_string()))?;

    String::from_utf8(plaintext)
        .map_err(|e| AppError::Internal(format!("Decrypted secret is not valid UTF-8: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_hash_and_verify() {
        let hash = hash_password("correct-horse-battery-staple").expect("hash");
        assert!(verify_password("correct-horse-battery-staple", &hash).expect("verify"));
        assert!(!verify_password("wrong-password", &hash).expect("verify"));
    }

    #[test]
    fn aes_gcm_roundtrip_and_tamper_rejection() {
        let key = [0x42u8; 32];
        let secret = "enable_banking_session_12345";
        let encrypted = encrypt_secret(&key, secret).expect("encrypt");
        let decrypted = decrypt_secret(&key, &encrypted).expect("decrypt");
        assert_eq!(decrypted, secret);

        // Tamper with ciphertext bytes
        let mut raw = BASE64.decode(&encrypted).expect("decode");
        let last = raw.len() - 1;
        raw[last] ^= 0xff;
        let tampered = BASE64.encode(raw);
        assert!(decrypt_secret(&key, &tampered).is_err());
    }

    #[test]
    fn generates_6_digit_numeric_code() {
        for _ in 0..20 {
            let code = generate_numeric_code_6();
            assert_eq!(code.len(), 6);
            assert!(code.bytes().all(|b| b.is_ascii_digit()));
        }
    }
}
