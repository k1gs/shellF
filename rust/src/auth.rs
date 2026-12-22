use rand::RngCore;
use scrypt::{Params, scrypt};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use subtle::ConstantTimeEq;

pub fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut buf);
    hex::encode(buf)
}

/// Matches Node.js `crypto.scrypt(pass, salt, 64)` defaults: N=16384 (log_n=14), r=8, p=1.
pub fn derive_password(pass: &str, salt: &str) -> Result<Vec<u8>, String> {
    let params = Params::new(14, 8, 1, 64).map_err(|e| e.to_string())?;
    let mut out = vec![0u8; 64];
    scrypt(pass.as_bytes(), salt.as_bytes(), &params, &mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

pub fn eq_hash(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && bool::from(a.ct_eq(b))
}

pub fn valid_username(name: &str) -> bool {
    let count = name.chars().count();
    (2..=32).contains(&count)
        && name
            .chars()
            .all(|c| c.is_alphabetic() || c.is_ascii_digit() || matches!(c, '_' | '.' | '-'))
}

pub fn parse_session_cookie(header: Option<&str>) -> String {
    let Some(raw) = header else {
        return String::new();
    };
    for part in raw.split(';') {
        let trimmed = part.trim();
        if let Some(val) = trimmed.strip_prefix("polka=") {
            if !val.is_empty() && val.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')) {
                return val.to_string();
            }
        }
    }
    String::new()
}

#[derive(Clone, Default)]
pub struct RateLimiter {
    buckets: Arc<Mutex<HashMap<String, (i64, u32)>>>,
}

impl RateLimiter {
    pub fn check(&self, key: &str, max: u32, now_ms: i64) -> bool {
        let mut map = self.buckets.lock().unwrap();
        map.retain(|_, (end, _)| *end >= now_ms);
        let entry = map.entry(key.to_string()).or_insert((now_ms + 60_000, 0));
        entry.1 += 1;
        entry.1 <= max
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrypt_is_deterministic_and_64_bytes() {
        let h1 = derive_password("super-secret-pass", "abcdef123456").unwrap();
        let h2 = derive_password("super-secret-pass", "abcdef123456").unwrap();
        assert_eq!(h1.len(), 64);
        assert!(eq_hash(&h1, &h2));
        assert!(!eq_hash(&h1, &derive_password("wrong-pass", "abcdef123456").unwrap()));
    }

    #[test]
    fn cookie_and_username_validation() {
        assert_eq!(
            parse_session_cookie(Some("foo=1; polka=0123abcd; bar=2")),
            "0123abcd"
        );
        assert_eq!(parse_session_cookie(Some("polka=INVALID!")), "");
        assert!(valid_username("k1gs"));
        assert!(valid_username("владелец_1"));
        assert!(!valid_username("a"));
        assert!(!valid_username("bad user"));
    }
}
