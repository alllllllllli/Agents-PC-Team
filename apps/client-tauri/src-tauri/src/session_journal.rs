use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    path::Path,
    time::Duration,
};

use fs2::FileExt;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use super::session_scan::{MAX_SAFE_INTEGER, Metadata, Scan, Source};

const MAX_BATCH_BYTES: usize = 1024 * 1024;
const MAX_BATCH_RECORDS: usize = 5000;

const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS session_sync_state (
        service_origin TEXT NOT NULL,
        account_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        next_sequence INTEGER NOT NULL,
        PRIMARY KEY (service_origin, account_id, device_id)
    );
    CREATE TABLE IF NOT EXISTS session_sync_pending (
        service_origin TEXT NOT NULL,
        account_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        device_sequence INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        PRIMARY KEY (service_origin, account_id, device_id, device_sequence)
    );
    CREATE TABLE IF NOT EXISTS session_sync_known (
        service_origin TEXT NOT NULL,
        account_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        id TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        PRIMARY KEY (service_origin, account_id, device_id, id)
    );
";

#[derive(Clone)]
pub(super) struct Scope {
    pub(super) service_origin: String,
    pub(super) account_id: String,
    pub(super) device_id: String,
}

#[derive(Deserialize, Serialize)]
struct Record {
    id: String,
    account_id: String,
    device_id: String,
    #[serde(flatten)]
    metadata: Metadata,
    deleted: bool,
}

impl Record {
    fn new(scope: &Scope, metadata: Metadata, deleted: bool) -> Self {
        Self {
            id: format!(
                "{}/{}/{}",
                scope.device_id,
                metadata.source.as_str(),
                metadata.source_session_id
            ),
            account_id: scope.account_id.clone(),
            device_id: scope.device_id.clone(),
            metadata,
            deleted,
        }
    }
}

#[derive(Deserialize, Serialize)]
pub(super) struct Batch {
    batch_id: String,
    device_sequence: u64,
    sessions: Vec<Record>,
}

impl Batch {
    fn new(device_sequence: u64) -> Self {
        Self {
            batch_id: Uuid::new_v4().to_string(),
            device_sequence,
            sessions: Vec::new(),
        }
    }

    pub(super) fn request(&self) -> Result<Value, JournalError> {
        Ok(serde_json::to_value(self)?)
    }
}

#[derive(Deserialize)]
struct Receipt {
    account_id: String,
    device_id: String,
    batch_id: String,
    device_sequence: u64,
    accepted_records: usize,
}

#[derive(Debug)]
pub(super) enum JournalError {
    Busy,
    Storage,
    UnexpectedReceipt,
    Limits,
}

impl From<rusqlite::Error> for JournalError {
    fn from(_: rusqlite::Error) -> Self {
        Self::Storage
    }
}

impl From<serde_json::Error> for JournalError {
    fn from(_: serde_json::Error) -> Self {
        Self::Storage
    }
}

impl From<JournalError> for String {
    fn from(error: JournalError) -> Self {
        match error {
            JournalError::Busy => "另一窗口正在同步会话索引。",
            JournalError::Storage => "无法访问本机会话索引同步记录。",
            JournalError::UnexpectedReceipt => "服务返回的会话索引确认与待发送批次不符。",
            JournalError::Limits => "会话索引超过服务支持的大小或序号范围。",
        }
        .to_owned()
    }
}

pub(super) struct Journal {
    database: Connection,
    scope: Scope,
    // A process-wide file lock prevents a second client from posting the same device sequence
    // while SQLite is between the prepare and acknowledge transactions.
    _lock: File,
}

impl Journal {
    pub(super) fn open(directory: &Path, scope: Scope) -> Result<Self, JournalError> {
        fs::create_dir_all(directory).map_err(|_| JournalError::Storage)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(directory.join("session-index.lock"))
            .map_err(|_| JournalError::Storage)?;
        FileExt::try_lock_exclusive(&lock).map_err(|error| {
            if error.kind() == fs2::lock_contended_error().kind() {
                JournalError::Busy
            } else {
                JournalError::Storage
            }
        })?;

        let database = Connection::open(directory.join("session-index.sqlite"))?;
        database.busy_timeout(Duration::from_secs(5))?;
        database.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;")?;
        database.execute_batch(SCHEMA)?;
        Ok(Self {
            database,
            scope,
            _lock: lock,
        })
    }

    pub(super) fn pending(&self) -> Result<Option<Batch>, JournalError> {
        let payload: Option<String> = self
            .database
            .query_row(
                "SELECT payload_json FROM session_sync_pending
             WHERE service_origin = ? AND account_id = ? AND device_id = ?
             ORDER BY device_sequence LIMIT 1",
                self.scope_params(),
                |row| row.get(0),
            )
            .optional()?;
        payload
            .map(|payload| serde_json::from_str(&payload).map_err(JournalError::from))
            .transpose()
    }

    pub(super) fn prepare(&mut self, scan: &Scan) -> Result<(), JournalError> {
        if self.pending()?.is_some() {
            return Err(JournalError::Busy);
        }
        let records = self.changes(scan)?;
        if records.is_empty() {
            return Ok(());
        }

        let seq: Option<u64> = self
            .database
            .query_row(
                "SELECT next_sequence FROM session_sync_state
             WHERE service_origin = ? AND account_id = ? AND device_id = ?",
                self.scope_params(),
                |row| {
                    row.get::<_, i64>(0).and_then(|seq| {
                        u64::try_from(seq)
                            .map_err(|_| rusqlite::Error::IntegralValueOutOfRange(0, seq))
                    })
                },
            )
            .optional()?;
        let mut batch = Batch::new(seq.unwrap_or(1));
        let mut body_bytes = serde_json::to_vec(&batch)?.len();
        let tx = self.database.transaction()?;
        {
            let mut write = tx.prepare(
                "INSERT INTO session_sync_pending (
                    service_origin, account_id, device_id, device_sequence, payload_json
                 ) VALUES (?, ?, ?, ?, ?)",
            )?;
            for record in records {
                let size = serde_json::to_vec(&record)?.len();
                let separator = usize::from(!batch.sessions.is_empty());
                if batch.sessions.len() == MAX_BATCH_RECORDS
                    || body_bytes + size + separator > MAX_BATCH_BYTES
                {
                    if batch.sessions.is_empty() {
                        return Err(JournalError::Limits);
                    }
                    write.execute(Self::pending_params(&self.scope, &batch)?)?;
                    batch = Batch::new(batch.device_sequence + 1);
                    body_bytes = serde_json::to_vec(&batch)?.len();
                }
                if body_bytes + size > MAX_BATCH_BYTES {
                    return Err(JournalError::Limits);
                }
                body_bytes += size + usize::from(!batch.sessions.is_empty());
                batch.sessions.push(record);
            }
            write.execute(Self::pending_params(&self.scope, &batch)?)?;
        }
        tx.commit()?;
        Ok(())
    }

    pub(super) fn acknowledge(
        &mut self,
        batch: &Batch,
        response: Value,
    ) -> Result<usize, JournalError> {
        let receipt: Receipt =
            serde_json::from_value(response).map_err(|_| JournalError::UnexpectedReceipt)?;
        if receipt.account_id != self.scope.account_id
            || receipt.device_id != self.scope.device_id
            || receipt.batch_id != batch.batch_id
            || receipt.device_sequence != batch.device_sequence
            || receipt.accepted_records != batch.sessions.len()
        {
            return Err(JournalError::UnexpectedReceipt);
        }

        let origin = &self.scope.service_origin;
        let account = &self.scope.account_id;
        let device = &self.scope.device_id;
        let tx = self.database.transaction()?;
        let removed = tx.execute(
            "DELETE FROM session_sync_pending
             WHERE service_origin = ? AND account_id = ? AND device_id = ?
               AND device_sequence = ?",
            params![origin, account, device, batch.device_sequence as i64],
        )?;
        if removed != 1 {
            return Err(JournalError::Storage);
        }
        {
            let mut upsert = tx.prepare(
                "INSERT INTO session_sync_known VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (service_origin, account_id, device_id, id)
                 DO UPDATE SET metadata_json = excluded.metadata_json",
            )?;
            let mut remove = tx.prepare(
                "DELETE FROM session_sync_known
                 WHERE service_origin = ? AND account_id = ? AND device_id = ? AND id = ?",
            )?;
            for record in &batch.sessions {
                if record.deleted {
                    remove.execute(params![origin, account, device, record.id])?;
                } else {
                    upsert.execute(params![
                        origin,
                        account,
                        device,
                        record.id,
                        serde_json::to_string(&record.metadata)?
                    ])?;
                }
            }
        }
        tx.execute(
            "INSERT INTO session_sync_state VALUES (?, ?, ?, ?)
             ON CONFLICT (service_origin, account_id, device_id)
             DO UPDATE SET next_sequence = excluded.next_sequence",
            params![origin, account, device, (batch.device_sequence + 1) as i64],
        )?;
        tx.commit()?;
        Ok(batch.sessions.len())
    }

    fn changes(&self, scan: &Scan) -> Result<Vec<Record>, JournalError> {
        let mut statement = self.database.prepare(
            "SELECT metadata_json FROM session_sync_known
             WHERE service_origin = ? AND account_id = ? AND device_id = ?",
        )?;
        let mut rows = statement.query(self.scope_params())?;
        let mut known: BTreeMap<(Source, String), Metadata> = BTreeMap::new();
        while let Some(row) = rows.next()? {
            let metadata: Metadata = serde_json::from_str(&row.get::<_, String>(0)?)?;
            known.insert(
                (metadata.source, metadata.source_session_id.clone()),
                metadata,
            );
        }

        let mut changes = Vec::new();
        for (key, record) in &scan.records {
            if known.remove(key).as_ref() != Some(record) {
                changes.push(Record::new(&self.scope, record.clone(), false));
            }
        }
        for record in known.into_values() {
            if scan.complete_sources.contains(&record.source) {
                changes.push(Record::new(&self.scope, record, true));
            }
        }
        Ok(changes)
    }

    fn pending_params<'a>(
        scope: &'a Scope,
        batch: &Batch,
    ) -> Result<(&'a str, &'a str, &'a str, i64, String), JournalError> {
        if !(1..=MAX_SAFE_INTEGER).contains(&batch.device_sequence) {
            return Err(JournalError::Limits);
        }
        Ok((
            &scope.service_origin,
            &scope.account_id,
            &scope.device_id,
            batch.device_sequence as i64,
            serde_json::to_string(batch)?,
        ))
    }

    fn scope_params(&self) -> [&str; 3] {
        [
            &self.scope.service_origin,
            &self.scope.account_id,
            &self.scope.device_id,
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn resume_the_original_batch_and_preserve_missing_records_until_a_complete_scan() {
        let root = std::env::temp_dir().join(format!("agents-pc-session-index-{}", Uuid::new_v4()));
        let scope = Scope {
            service_origin: "http://127.0.0.1:13090".to_owned(),
            account_id: "owner-test".to_owned(),
            device_id: "desktop-test".to_owned(),
        };
        let mut journal = Journal::open(&root, scope.clone()).unwrap();
        assert!(matches!(
            Journal::open(&root, scope.clone()),
            Err(JournalError::Busy)
        ));
        let record = Metadata {
            source: Source::Codex,
            source_session_id: "rollout-fixture".to_owned(),
            index_revision: "10:42".to_owned(),
            index_size_bytes: 10,
            source_updated_at: 42,
        };
        let mut scan = Scan::default();
        scan.records
            .insert((record.source, record.source_session_id.clone()), record);
        journal.prepare(&scan).unwrap();
        let first = journal.pending().unwrap().unwrap();
        let receipt = json!({
            "account_id": scope.account_id,
            "device_id": scope.device_id,
            "batch_id": first.batch_id,
            "device_sequence": 1,
            "accepted_records": 1,
        });
        assert!(matches!(
            journal.acknowledge(&first, json!({})),
            Err(JournalError::UnexpectedReceipt)
        ));
        drop(journal);

        let other_scope = Scope {
            service_origin: "http://127.0.0.1:13091".to_owned(),
            ..scope.clone()
        };
        let other = Journal::open(&root, other_scope).unwrap();
        assert!(other.pending().unwrap().is_none());
        drop(other);

        let mut journal = Journal::open(&root, scope).unwrap();
        let replay = journal.pending().unwrap().unwrap();
        assert_eq!(replay.request().unwrap(), first.request().unwrap());
        assert_eq!(journal.acknowledge(&replay, receipt).unwrap(), 1);
        journal.prepare(&scan).unwrap();
        assert!(journal.pending().unwrap().is_none());

        let mut scan = Scan::default();
        scan.incomplete_sources.insert(Source::Codex);
        journal.prepare(&scan).unwrap();
        assert!(journal.pending().unwrap().is_none());
        scan.incomplete_sources.clear();
        scan.complete_sources.insert(Source::Codex);
        journal.prepare(&scan).unwrap();
        let deletion = journal.pending().unwrap().unwrap();
        assert_eq!(deletion.device_sequence, 2);
        assert_eq!(deletion.sessions.len(), 1);
        assert!(deletion.sessions[0].deleted);
        assert_eq!(
            deletion.sessions[0].id,
            "desktop-test/codex/rollout-fixture"
        );
        drop(journal);
        fs::remove_file(root.join("session-index.lock")).unwrap();
        fs::remove_file(root.join("session-index.sqlite")).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
