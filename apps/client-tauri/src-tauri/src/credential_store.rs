use std::{io, ptr, slice};

use serde::{Deserialize, Serialize};
use windows_sys::Win32::{
    Foundation::ERROR_NOT_FOUND,
    Security::Credentials::{
        CRED_MAX_CREDENTIAL_BLOB_SIZE, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW,
        CredDeleteW, CredFree, CredReadW, CredWriteW,
    },
};

use crate::{Connection, Device, Reply, coordination_origin};

const DEFAULT_TARGET: &str = "com.agentspcteam.preview/paired-device";

#[cfg(not(debug_assertions))]
pub const TARGET: &str = DEFAULT_TARGET;

// UI acceptance builds use a separate credential from the installed client.
#[cfg(debug_assertions)]
pub const TARGET: &str = match option_env!("AGENTS_PC_TEAM_TEST_CREDENTIAL_TARGET") {
    Some(target) => target,
    None => DEFAULT_TARGET,
};

#[derive(Serialize, Deserialize)]
struct StoredConnection {
    endpoint: String,
    token: String,
    device: Device,
}

fn target_name(target: &str) -> Vec<u16> {
    target.encode_utf16().chain(std::iter::once(0)).collect()
}

fn credential_absent() -> bool {
    io::Error::last_os_error().raw_os_error() == Some(ERROR_NOT_FOUND as i32)
}

pub fn save(target: &str, connection: &Connection) -> Reply<()> {
    let error = "无法保存配对凭据。请检查 Windows 凭据管理器，然后用新配对码重试。";
    let mut target = target_name(target);
    let mut data = serde_json::to_vec(&StoredConnection {
        endpoint: connection.endpoint.to_string(),
        token: connection.token.clone(),
        device: connection.device.clone(),
    })
    .map_err(|_| error)?;
    if data.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
        return Err(error.to_owned());
    }

    let credential = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: target.as_mut_ptr(),
        CredentialBlob: data.as_mut_ptr(),
        CredentialBlobSize: data.len() as u32,
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..Default::default()
    };
    // The target and blob buffers remain alive until CredWriteW returns.
    if unsafe { CredWriteW(&credential, 0) } == 0 {
        return Err(error.to_owned());
    }
    Ok(())
}

pub fn load(target: &str) -> Reply<Option<Connection>> {
    let mut credential = ptr::null_mut();
    let target = target_name(target);
    // On success CredReadW allocates the returned credential and its blob.
    if unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) } == 0 {
        return if credential_absent() {
            Ok(None)
        } else {
            Err("无法读取 Windows 配对凭据，请检查凭据管理器。".to_owned())
        };
    }

    let stored = unsafe {
        let blob = &*credential;
        let stored = if blob.CredentialBlob.is_null() || blob.CredentialBlobSize == 0 {
            None
        } else {
            let bytes =
                slice::from_raw_parts(blob.CredentialBlob, blob.CredentialBlobSize as usize);
            serde_json::from_slice::<StoredConnection>(bytes).ok()
        };
        CredFree(credential.cast());
        stored
    };
    let invalid = "保存的配对凭据无法使用，请重新配对。";
    let stored = stored.ok_or(invalid)?;
    let endpoint = coordination_origin(&stored.endpoint).map_err(|_| invalid)?;
    if stored.token.is_empty()
        || stored.device.account_id.is_empty()
        || stored.device.device_id.is_empty()
        || stored.device.name.is_empty()
    {
        return Err(invalid.to_owned());
    }
    Ok(Some(Connection {
        endpoint,
        token: stored.token,
        device: stored.device,
        lan: Default::default(),
    }))
}

pub fn delete(target: &str) -> Reply<()> {
    let target = target_name(target);
    if unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) } == 0 && !credential_absent() {
        return Err("无法移除保存的配对凭据，请检查 Windows 凭据管理器。".to_owned());
    }
    Ok(())
}
