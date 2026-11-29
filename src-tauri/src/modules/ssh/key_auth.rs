mod rsa;

use std::io::Read;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use russh::{
    client::{AuthResult, Handle, Handler},
    keys::{self, Certificate, HashAlg, PrivateKey, PrivateKeyWithHashAlg},
};
use zeroize::Zeroizing;

use super::{deadline, files};

pub(super) struct Identity {
    key: Arc<PrivateKey>,
    certificate: Option<Certificate>,
}

fn read_identity_file(path: &str, error: &'static str) -> Result<Zeroizing<String>, String> {
    const MAX_BYTES: u64 = 1024 * 1024;
    let path = files::local_path(path)?;
    let metadata = std::fs::metadata(&path).map_err(|_| error)?;
    if !metadata.is_file() || metadata.len() > MAX_BYTES {
        return Err(error.into());
    }
    let mut text = Zeroizing::new(String::new());
    let size = std::fs::File::open(path)
        .and_then(|file| file.take(MAX_BYTES + 1).read_to_string(&mut text))
        .map_err(|_| error)?;
    if size as u64 > MAX_BYTES {
        return Err(error.into());
    }
    Ok(text)
}

impl Identity {
    pub(super) fn load(
        key_path: &str,
        passphrase: Option<&str>,
        certificate_path: Option<&str>,
    ) -> Result<Self, String> {
        let text = read_identity_file(key_path, "无法读取私钥文件，请检查路径和权限")?;
        let key = keys::decode_secret_key(&text, passphrase.filter(|s| !s.is_empty()))
            .map_err(|_| "无法解锁私钥，请检查文件格式和私钥口令")?;
        let certificate = certificate_path
            .map(|path| -> Result<Certificate, String> {
                let text = read_identity_file(path, "无法读取用户证书文件，请检查路径和权限")?;
                let cert = Certificate::from_openssh(text.trim())
                    .map_err(|_| "需要由 SSH CA 签发的 OpenSSH 用户证书（通常为 -cert.pub）")?;
                if !cert.cert_type().is_user() {
                    return Err("请选择 OpenSSH 用户证书".into());
                }
                if cert.public_key() != key.public_key().key_data() {
                    return Err("用户证书与所选私钥不匹配".into());
                }
                let now = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_err(|_| "本机时间无效")?
                    .as_secs();
                if now < cert.valid_after() || now >= cert.valid_before() {
                    return Err("用户证书尚未生效或已过期，请检查证书有效期和本机时间".into());
                }
                Ok(cert)
            })
            .transpose()?;
        Ok(Self {
            key: Arc::new(key),
            certificate,
        })
    }

    pub(super) async fn authenticate<H: Handler>(
        self,
        handle: &mut Handle<H>,
        username: String,
    ) -> Result<AuthResult, String> {
        if self.key.algorithm().is_rsa() {
            let hash = match deadline(handle.best_supported_rsa_hash()).await? {
                Some(Some(hash)) => hash,
                Some(None) => {
                    return Err("服务器只支持旧版 RSA/SHA-1 签名，需要启用 RSA/SHA-2".into())
                }
                None => HashAlg::Sha256,
            };
            let public_key = self.key.public_key().clone();
            let mut signer = rsa::WindowsSigner(self.key);
            return match self.certificate {
                Some(cert) => {
                    deadline(handle.authenticate_certificate_with(
                        username,
                        cert,
                        Some(hash),
                        &mut signer,
                    ))
                    .await
                }
                None => {
                    deadline(handle.authenticate_publickey_with(
                        username,
                        public_key,
                        Some(hash),
                        &mut signer,
                    ))
                    .await
                }
            };
        }
        match self.certificate {
            Some(cert) => {
                deadline(handle.authenticate_openssh_cert(username, self.key, cert)).await
            }
            None => {
                deadline(
                    handle.authenticate_publickey(
                        username,
                        PrivateKeyWithHashAlg::new(self.key, None),
                    ),
                )
                .await
            }
        }
    }
}
