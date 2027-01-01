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
    let directory = app
        .path()
        .app_local_data_dir()
        .map_err(|_| JournalError::Storage)?;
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
