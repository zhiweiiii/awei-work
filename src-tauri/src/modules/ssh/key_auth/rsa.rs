use std::ptr;
use std::sync::Arc;

use russh::{
    keys::{agent::AgentIdentity, ssh_encoding::Encode, HashAlg, PrivateKey},
    SendError, Signer,
};
use sha2::{Digest, Sha256, Sha512};
use windows_sys::Win32::Security::Cryptography::{
    BCryptDestroyKey, BCryptImportKeyPair, BCryptSignHash, BCRYPT_KEY_HANDLE, BCRYPT_PAD_PKCS1,
    BCRYPT_PKCS1_PADDING_INFO, BCRYPT_RSAPRIVATE_BLOB, BCRYPT_RSAPRIVATE_MAGIC,
    BCRYPT_RSA_ALG_HANDLE, BCRYPT_SHA256_ALGORITHM, BCRYPT_SHA512_ALGORITHM,
};
use zeroize::Zeroizing;

pub(super) struct WindowsSigner(pub Arc<PrivateKey>);

pub(super) struct SigningError(String);

impl From<SendError> for SigningError {
    fn from(_: SendError) -> Self {
        Self("SSH 连接在签名前关闭".into())
    }
}

impl std::fmt::Display for SigningError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl Signer for WindowsSigner {
    type Error = SigningError;

    async fn auth_sign(
        &mut self,
        _: &AgentIdentity,
        hash: Option<HashAlg>,
        mut packet: Vec<u8>,
    ) -> Result<Vec<u8>, SigningError> {
        let key = Arc::clone(&self.0);
        crate::modules::fs::blocking(move || {
            let (name, signature) = sign(&key, hash, &packet)?;
            (name.len() + signature.len() + 8)
                .encode(&mut packet)
                .and_then(|()| name.encode(&mut packet))
                .and_then(|()| signature.as_slice().encode(&mut packet))
                .map_err(|_| "无法封装 SSH 签名")?;
            Ok(packet)
        })
        .await
        .map_err(SigningError)
    }
}

struct KeyHandle(BCRYPT_KEY_HANDLE);

impl Drop for KeyHandle {
    fn drop(&mut self) {
        unsafe { BCryptDestroyKey(self.0) };
    }
}

fn sign(
    key: &PrivateKey,
    hash: Option<HashAlg>,
    message: &[u8],
) -> Result<(&'static str, Vec<u8>), String> {
    let pair = key.key_data().rsa().ok_or("不是 RSA 私钥")?;
    let public = pair.public();
    let private = pair.private();
    let invalid = "RSA 私钥参数无效";
    let e = public.e().as_positive_bytes().ok_or(invalid)?;
    let n = public.n().as_positive_bytes().ok_or(invalid)?;
    let p = private.p().as_positive_bytes().ok_or(invalid)?;
    let q = private.q().as_positive_bytes().ok_or(invalid)?;
    let mut blob = Zeroizing::new(Vec::with_capacity(
        24 + e.len() + n.len() + p.len() + q.len(),
    ));
    // CNG expects a little-endian header followed by big-endian RSA components.
    for entry in [
        BCRYPT_RSAPRIVATE_MAGIC,
        (n.len() * 8) as u32,
        e.len() as u32,
        n.len() as u32,
        p.len() as u32,
        q.len() as u32,
    ] {
        blob.extend_from_slice(&entry.to_le_bytes());
    }
    for component in [e, n, p, q] {
        blob.extend_from_slice(component);
    }
    let mut handle = ptr::null_mut();
    let status = unsafe {
        BCryptImportKeyPair(
            BCRYPT_RSA_ALG_HANDLE,
            ptr::null_mut(),
            BCRYPT_RSAPRIVATE_BLOB,
            &mut handle,
            blob.as_ptr(),
            blob.len() as u32,
            0,
        )
    };
    if status < 0 {
        return Err("Windows 无法导入 RSA 私钥".into());
    }
    let handle = KeyHandle(handle);
    let (name, algorithm, digest) = match hash {
        Some(HashAlg::Sha256) => (
            "rsa-sha2-256",
            BCRYPT_SHA256_ALGORITHM,
            Sha256::digest(message).to_vec(),
        ),
        Some(HashAlg::Sha512) => (
            "rsa-sha2-512",
            BCRYPT_SHA512_ALGORITHM,
            Sha512::digest(message).to_vec(),
        ),
        _ => return Err("SSH RSA 签名需要 SHA-2".into()),
    };
    let padding = BCRYPT_PKCS1_PADDING_INFO {
        pszAlgId: algorithm,
    };
    let mut signature = vec![0u8; n.len()];
    let mut written = 0;
    let status = unsafe {
        BCryptSignHash(
            handle.0,
            ptr::from_ref(&padding).cast(),
            digest.as_ptr(),
            digest.len() as u32,
            signature.as_mut_ptr(),
            signature.len() as u32,
            &mut written,
            BCRYPT_PAD_PKCS1,
        )
    };
    if status < 0 || written as usize != signature.len() {
        return Err("Windows 无法生成 RSA 签名".into());
    }
    Ok((name, signature))
}
