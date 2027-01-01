use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::Mutex,
};

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{api::ApiError, db, devices::DeviceIdentity};

const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

pub struct Sessions(Mutex<Connection>);

#[derive(Deserialize)]
struct Batch {
    batch_id: String,
    device_sequence: i64,
    sessions: Vec<Record>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Record {
    id: String,
    account_id: String,
    device_id: String,
    source: String,
    source_session_id: String,
    index_revision: String,
    index_size_bytes: i64,
    source_updated_at: i64,
    #[serde(default)]
    deleted: bool,
    #[serde(default, rename = "synced_at", skip_serializing)]
    _synced_at: Option<serde::de::IgnoredAny>,
}

fn validate_identifier(value: &str, field: &str, limit: usize) -> Result<(), ApiError> {
    if value.is_empty()
        || value.encode_utf16().count() > limit
        || value
            .chars()
            .any(|ch| matches!(ch, '/' | '\\' | '\0'..='\x1f' | '\x7f'))
    {
        return Err(ApiError::invalid(format!("Invalid {field}")));
    }
    Ok(())
}

impl Record {
    fn validate(&self, identity: &DeviceIdentity) -> Result<(), ApiError> {
        if self.account_id != identity.account_id || self.device_id != identity.device_id {
            return Err(ApiError::unauthorized(
                "A device may only synchronize its own session indexes",
            ));
        }
        if !matches!(
            self.source.as_str(),
            "codex" | "opencode" | "deepseek-harness" | "workbuddy" | "eta"
        ) {
            return Err(ApiError::invalid("Unsupported session index source"));
        }
        validate_identifier(&self.source_session_id, "source_session_id", 512)?;
        validate_identifier(&self.index_revision, "index_revision", 256)?;
        if self.id
            != format!(
                "{}/{}/{}",
                self.device_id, self.source, self.source_session_id
            )
        {
            return Err(ApiError::invalid(
                "Session index ID does not match its device, source, and source session ID",
            ));
        }
        if !(0..=MAX_SAFE_INTEGER).contains(&self.index_size_bytes)
            || !(0..=MAX_SAFE_INTEGER).contains(&self.source_updated_at)
        {
            return Err(ApiError::invalid(
                "Session size and update time must be non-negative safe integers",
            ));
        }
        Ok(())
    }
}

impl Sessions {
    pub fn open(path: &Path) -> Result<Self, ApiError> {
        let database = db::open(path)?;
        database.execute_batch(include_str!("sessions.sql"))?;
        Ok(Self(Mutex::new(database)))
    }

    pub fn sync(&self, identity: &DeviceIdentity, input: Value) -> Result<Value, ApiError> {
        let batch: Batch = serde_json::from_value(input)
            .map_err(|_| ApiError::invalid("Invalid session index batch"))?;
        validate_identifier(&batch.batch_id, "batch_id", 200)?;
        if !(1..=MAX_SAFE_INTEGER).contains(&batch.device_sequence) || batch.sessions.len() > 5000 {
            return Err(ApiError::invalid(
                "A batch needs a positive device sequence and at most 5000 sessions",
            ));
        }
        let mut ids = HashSet::new();
        for record in &batch.sessions {
            record.validate(identity)?;
            if !ids.insert(&record.id) {
                return Err(ApiError::invalid(
                    "A session index record may appear only once per batch",
                ));
            }
        }

        let account = &identity.account_id;
        let device = &identity.device_id;
        let sequence = batch.device_sequence;
        let batch_id = &batch.batch_id;
        let mut connection = self
            .0
            .lock()
            .map_err(|_| ApiError::internal("Session index database lock poisoned"))?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let replay = transaction.query_row(
            "SELECT batch_id, response_json FROM session_index_batch WHERE account_id = ? AND device_id = ? AND device_sequence = ?",
            params![account, device, sequence], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        ).optional()?;
        if let Some((saved_id, saved_response)) = replay {
            if &saved_id != batch_id {
                return Err(ApiError::revision_conflict(
                    "Device sequence was already used by a different batch",
                ));
            }
            let mut response: Value = serde_json::from_str(&saved_response)
                .map_err(|error| ApiError::internal(error.to_string()))?;
            response["replayed"] = Value::Bool(true);
            return Ok(response);
        }
        let used = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM session_index_batch WHERE account_id = ? AND device_id = ? AND batch_id = ?)",
            params![account, device, batch_id], |row| row.get::<_, bool>(0),
        )?;
        if used {
            return Err(ApiError::revision_conflict(
                "Batch ID was already used by a different device sequence",
            ));
        }
        let next = transaction.query_row(
            "SELECT last_sequence FROM session_index_device_cursor WHERE account_id = ? AND device_id = ?",
            params![account, device], |row| row.get::<_, i64>(0),
        ).optional()?.unwrap_or(0) + 1;
        if next != sequence {
            return Err(ApiError::revision_conflict(format!(
                "Expected device sequence {next}"
            )));
        }

        let now = db::now_ms();
        let mut changed = 0;
        {
            let mut write_record = transaction.prepare(
                "INSERT INTO session_index_record VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)\n                 ON CONFLICT(account_id, device_id, source, source_session_id) DO UPDATE SET\n                   record_id = excluded.record_id, index_revision = excluded.index_revision,\n                   index_size_bytes = excluded.index_size_bytes, source_updated_at = excluded.source_updated_at,\n                   synced_at = excluded.synced_at, deleted = excluded.deleted",
            )?;
            let mut current = transaction.prepare(
                "SELECT index_revision, index_size_bytes, source_updated_at, deleted FROM session_index_record\n                 WHERE account_id = ? AND device_id = ? AND source = ? AND source_session_id = ?",
            )?;
            let mut advance = transaction.prepare(
                "INSERT INTO session_index_account_cursor VALUES (?, 1)\n                 ON CONFLICT(account_id) DO UPDATE SET last_sequence = last_sequence + 1 RETURNING last_sequence",
            )?;
            let mut event = transaction.prepare(
                "INSERT INTO session_index_event(account_id, account_seq, record_id, payload) VALUES (?, ?, ?, ?)",
            )?;
            for record in &batch.sessions {
                let prior = current
                    .query_row(
                        params![account, device, record.source, record.source_session_id],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                row.get::<_, i64>(1)?,
                                row.get::<_, i64>(2)?,
                                row.get::<_, bool>(3)?,
                            ))
                        },
                    )
                    .optional()?;
                write_record.execute(params![
                    account,
                    device,
                    record.source,
                    record.source_session_id,
                    record.id,
                    record.index_revision,
                    record.index_size_bytes,
                    record.source_updated_at,
                    now,
                    record.deleted
                ])?;
                if prior
                    .as_ref()
                    .is_some_and(|(revision, size, updated, deleted)| {
                        (revision, *size, *updated, *deleted)
                            == (
                                &record.index_revision,
                                record.index_size_bytes,
                                record.source_updated_at,
                                record.deleted,
                            )
                    })
                {
                    continue;
                }
                let cursor = advance.query_row([account], |row| row.get::<_, i64>(0))?;
                let mut payload = serde_json::to_value(record)
                    .map_err(|error| ApiError::internal(error.to_string()))?;
                payload["synced_at"] = json!(now);
                event.execute(params![account, cursor, record.id, payload.to_string()])?;
                changed += 1;
            }
        }
        transaction.execute("INSERT INTO session_index_device_cursor VALUES (?, ?, ?)\n            ON CONFLICT(account_id, device_id) DO UPDATE SET last_sequence = excluded.last_sequence", params![account, device, sequence])?;
        let response = json!({"account_id": account, "device_id": device, "device_sequence": sequence,
            "batch_id": batch_id, "accepted_records": batch.sessions.len(), "changed_records": changed,
            "cursor": high_watermark(&transaction, account)?, "replayed": false});
        transaction.execute(
            "INSERT INTO session_index_batch VALUES (?, ?, ?, ?, ?)",
            params![account, device, sequence, batch_id, response.to_string()],
        )?;
        transaction.commit()?;
        Ok(response)
    }

    pub fn changes(
        &self,
        identity: &DeviceIdentity,
        query: &HashMap<String, String>,
    ) -> Result<Value, ApiError> {
        let cursor = parse_query(query, "cursor", 0, 0, MAX_SAFE_INTEGER)?;
        let limit = parse_query(query, "limit", 500, 1, 1000)?;
        let connection = self
            .0
            .lock()
            .map_err(|_| ApiError::internal("Session index database lock poisoned"))?;
        let account = &identity.account_id;
        let high = high_watermark(&connection, account)?;
        if cursor > high {
            return Err(ApiError::revision_conflict(
                "Session index cursor is ahead of the account high watermark",
            ));
        }
        let mut statement = connection.prepare(
            "SELECT account_seq, payload FROM session_index_event\n             WHERE account_id = ? AND account_seq > ? AND account_seq <= ? ORDER BY account_seq LIMIT ?",
        )?;
        let mut rows = statement.query(params![account, cursor, high, limit + 1])?;
        let mut changes = Vec::new();
        let mut next = high;
        while changes.len() < limit as usize {
            let Some(row) = rows.next()? else { break };
            next = row.get(0)?;
            let payload: String = row.get(1)?;
            let record: Value = serde_json::from_str(&payload)
                .map_err(|error| ApiError::internal(error.to_string()))?;
            changes.push(json!({"cursor": next, "record": record}));
        }
        Ok(
            json!({"account_id": account, "changes": changes, "cursor": next, "high_watermark": high,
            "has_more": rows.next()?.is_some()}),
        )
    }
}

fn high_watermark(connection: &Connection, account: &str) -> Result<i64, ApiError> {
    Ok(connection
        .query_row(
            "SELECT last_sequence FROM session_index_account_cursor WHERE account_id = ?",
            [account],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(0))
}

fn parse_query(
    query: &HashMap<String, String>,
    key: &str,
    default: i64,
    min: i64,
    max: i64,
) -> Result<i64, ApiError> {
    match query.get(key) {
        None => Ok(default),
        Some(text) => text
            .parse::<i64>()
            .ok()
            .filter(|value| {
                text.bytes().all(|byte| byte.is_ascii_digit()) && (min..=max).contains(value)
            })
            .ok_or_else(|| {
                ApiError::invalid(format!("{key} must be an integer between {min} and {max}"))
            }),
    }
}
