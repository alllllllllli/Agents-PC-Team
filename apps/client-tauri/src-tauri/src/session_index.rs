use std::path::PathBuf;

use serde::Serialize;
use tauri::Manager;

use super::session_journal::{Journal, JournalError, Scope};
use super::session_scan::{self, Source};
use super::{Authorization, Connection as PairedConnection, Coordination, Reply};

#[derive(Serialize)]
pub(super) struct SyncResult {
    published: usize,
    complete_sources: Vec<Source>,
    incomplete_sources: Vec<Source>,
}

pub(super) async fn sync_local_sessions(
    app: tauri::AppHandle,
    client: &Coordination,
) -> Reply<SyncResult> {
    let paired = client.paired_connection()?;
    let scope = Scope {
        service_origin: paired.endpoint.origin().ascii_serialization(),
        account_id: paired.device.account_id.clone(),
        device_id: paired.device.device_id.clone(),
    };
    let directory = journal_directory(&app)?;
    let mut journal =
        tauri::async_runtime::spawn_blocking(move || Journal::open(&directory, scope))
            .await
            .map_err(|_| JournalError::Storage)??;
    // The journal lock lives until both pending uploads and the new snapshot finish.
    let resumed = drain_pending(&mut journal, client, &paired).await?;
    let (mut journal, scan) = tauri::async_runtime::spawn_blocking(move || {
        let scan = session_scan::scan_windows();
        journal.prepare(&scan)?;
        Ok::<_, JournalError>((journal, scan))
    })
    .await
    .map_err(|_| JournalError::Storage)??;
    let published = resumed + drain_pending(&mut journal, client, &paired).await?;
    Ok(SyncResult {
        published,
        complete_sources: scan.complete_sources.into_iter().collect(),
        incomplete_sources: scan.incomplete_sources.into_iter().collect(),
    })
}

fn journal_directory(app: &tauri::AppHandle) -> Result<PathBuf, JournalError> {
    if let Ok(directory) = app.path().app_local_data_dir() {
        return Ok(directory);
    }
    #[cfg(windows)]
    if let Some(directory) = unverified_local_app_data() {
        return Ok(directory.join(&app.config().identifier));
    }
    Err(JournalError::Storage)
}

#[cfg(windows)]
fn unverified_local_app_data() -> Option<PathBuf> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt, ptr, slice};
    use windows_sys::Win32::{
        Globalization::lstrlenW,
        System::Com::CoTaskMemFree,
        UI::Shell::{FOLDERID_LocalAppData, KF_FLAG_DONT_VERIFY, SHGetKnownFolderPath},
    };

    // Windows can supply the configured AppData path before it exists. Journal::open creates it.
    let mut raw_path = ptr::null_mut();
    // SAFETY: The call writes a task-allocator path pointer to raw_path. On success the path
    // is NUL terminated and remains valid through the copy. Windows requires freeing it even on failure.
    unsafe {
        let status = SHGetKnownFolderPath(
            &FOLDERID_LocalAppData,
            KF_FLAG_DONT_VERIFY as u32,
            ptr::null_mut(),
            &mut raw_path,
        );
        let directory = if status == 0 && !raw_path.is_null() {
            let length = lstrlenW(raw_path) as usize;
            let path = OsString::from_wide(slice::from_raw_parts(raw_path, length));
            Some(PathBuf::from(path))
        } else {
            None
        };
        CoTaskMemFree(raw_path.cast());
        directory
    }
}

async fn drain_pending(
    journal: &mut Journal,
    client: &Coordination,
    paired: &PairedConnection,
) -> Reply<usize> {
    let mut published = 0;
    while let Some(batch) = journal.pending()? {
        let response = client
            .request(
                &paired.endpoint,
                "/session-index/sync",
                Authorization::Device(&paired.token),
                Some(batch.request()?),
            )
            .await?;
        published += journal.acknowledge(&batch, response)?;
    }
    Ok(published)
}
