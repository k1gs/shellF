use std::path::Path;

#[cfg(windows)]
fn dpapi(bytes: &[u8], protect: bool) -> Result<Vec<u8>, String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use std::io::Write;
    use std::process::{Command, Stdio};

    let operation = if protect { "Protect" } else { "Unprotect" };
    let code = format!(
        "Add-Type -AssemblyName System.Security; $ErrorActionPreference=\"Stop\"; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $out=[Security.Cryptography.ProtectedData]::{operation}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write([Convert]::ToBase64String($out))"
    );
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    let ps = Path::new(&system_root)
        .join("System32")
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe");
    let mut child = Command::new(ps)
        .args(["-NoProfile", "-NonInteractive", "-Command", &code])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "DPAPI unavailable".to_string())?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(STANDARD.encode(bytes).as_bytes())
            .map_err(|_| "DPAPI unavailable".to_string())?;
    }
    let out = child
        .wait_with_output()
        .map_err(|_| "DPAPI unavailable".to_string())?;
    if !out.status.success() || out.stdout.is_empty() {
        return Err("DPAPI unavailable".into());
    }
    let b64 = String::from_utf8_lossy(&out.stdout);
    STANDARD
        .decode(b64.trim())
        .map_err(|_| "DPAPI decode failed".to_string())
}

#[cfg(not(windows))]
fn file_key(dir: &Path, create: bool) -> Result<[u8; 32], String> {
    use rand::RngCore;
    use std::fs::OpenOptions;
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;

    let env_path = std::env::var("SHELLF_MASTER_FILE").ok().filter(|s| !s.is_empty());
    let path = env_path
        .as_deref()
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| dir.join(".shellf-master"));
    if create && env_path.is_none() {
        let mut key = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut key);
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)
        {
            Ok(mut f) => {
                f.write_all(&key).map_err(|e| e.to_string())?;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    if bytes.len() != 32 {
        return Err("Invalid master key".into());
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&bytes);
    Ok(key)
}

#[cfg(not(windows))]
pub fn protect_key(value: &str, dir: &Path) -> Result<Vec<u8>, String> {
    use aes_gcm::{Aes256Gcm, KeyInit, Nonce, aead::AeadInPlace};
    use rand::RngCore;

    let key = file_key(dir, true)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let mut iv = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut iv);
    let mut buf = value.as_bytes().to_vec();
    let tag = cipher
        .encrypt_in_place_detached(Nonce::from_slice(&iv), b"", &mut buf)
        .map_err(|e| e.to_string())?;
    // Node format: iv(12) || auth_tag(16) || ciphertext
    let mut out = Vec::with_capacity(12 + 16 + buf.len());
    out.extend_from_slice(&iv);
    out.extend_from_slice(tag.as_slice());
    out.extend_from_slice(&buf);
    Ok(out)
}

#[cfg(not(windows))]
pub fn restore_key(blob: &[u8], dir: &Path) -> Result<String, String> {
    use aes_gcm::{Aes256Gcm, KeyInit, Nonce, Tag, aead::AeadInPlace};

    if blob.len() < 28 {
        return Err("Invalid secret blob".into());
    }
    let key = file_key(dir, false)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let nonce = Nonce::from_slice(&blob[0..12]);
    let tag = Tag::from_slice(&blob[12..28]);
    let mut buf = blob[28..].to_vec();
    cipher
        .decrypt_in_place_detached(nonce, b"", &mut buf, tag)
        .map_err(|_| "Decrypt failed".to_string())?;
    String::from_utf8(buf).map_err(|_| "UTF-8 failed".to_string())
}

#[cfg(windows)]
pub fn protect_key(value: &str, _dir: &Path) -> Result<Vec<u8>, String> {
    dpapi(value.as_bytes(), true)
}

#[cfg(windows)]
pub fn restore_key(blob: &[u8], _dir: &Path) -> Result<String, String> {
    let raw = dpapi(blob, false)?;
    String::from_utf8(raw).map_err(|_| "UTF-8 failed".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_secret() {
        let dir = std::env::temp_dir().join(format!("shellf-vault-{}", rand::random::<u64>()));
        std::fs::create_dir_all(&dir).unwrap();
        let sealed = protect_key("sk-or-v1-test-secret-123456", &dir).unwrap();
        assert_ne!(sealed, b"sk-or-v1-test-secret-123456");
        let restored = restore_key(&sealed, &dir).unwrap();
        assert_eq!(restored, "sk-or-v1-test-secret-123456");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
