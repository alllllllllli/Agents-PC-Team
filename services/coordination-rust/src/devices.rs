use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use agents_pc_team_contracts::{AgentStatus, DevicePresence, Roster, RosterAgent, RosterDevice};
use axum::http::HeaderMap;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::{RngCore, rngs::OsRng};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::api::ApiError;
use crate::db::{self, now_ms, stored_enum};

const PAIR_CODE_BYTES: usize = 16;
const DEVICE_TOKEN_BYTES: usize = 32;
const DEFAULT_PAIRING_SECONDS: u64 = 600;
const MAX_PAIRING_SECONDS: u64 = 3600;
const PAIRING_ATTEMPTS_PER_MINUTE: u8 = 12;
const PAIRING_ATTEMPT_WINDOW: Duration = Duration::from_secs(60);
const ONLINE_WINDOW_MS: i64 = 60_000;

// These tables also belong to the Node coordinator. Do not change them independently.
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS product_owner (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  account_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS product_pairing_code (
  code_digest BLOB PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS product_device (
  account_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  token_digest BLOB UNIQUE,
  name TEXT NOT NULL,
  platform TEXT NOT NULL,
  last_seen_at INTEGER,
  revoked_at INTEGER,
  PRIMARY KEY (account_id, device_id)
);
CREATE TABLE IF NOT EXISTS product_agent (
  account_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('lead', 'member', 'subagent')),
  parent_agent_id TEXT,
  device_id TEXT,
  status TEXT NOT NULL DEFAULT 'idle',
  current_task_id TEXT,
  PRIMARY KEY (account_id, agent_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS product_one_lead_per_account
  ON product_agent(account_id) WHERE role = 'lead';
";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Identity {
    pub(crate) account_id: String,
    pub(crate) device_id: String,
}

pub(crate) use Identity as DeviceIdentity;

pub(crate) struct Devices {
    db: Mutex<Connection>,
    account_id: String,
    pairing_attempts: Mutex<HashMap<IpAddr, (Instant, u8)>>,
}

impl Devices {
    pub(crate) fn open(path: &Path, account_id: &str) -> Result<Self, ApiError> {
        identifier(
            Some(&Value::String(account_id.to_owned())),
            "Owner account ID",
        )?;
        let db = db::open(path)?;
        db.execute_batch(SCHEMA)?;
        db.execute(
            "INSERT OR IGNORE INTO product_owner VALUES (1, ?1)",
            [account_id],
        )?;
        let persisted: String = db.query_row(
            "SELECT account_id FROM product_owner WHERE singleton = 1",
            [],
            |row| row.get(0),
        )?;
        if persisted != account_id {
            return Err(ApiError::invalid(
                "AGENTS_PC_TEAM_OWNER_ACCOUNT_ID does not match this coordination data directory",
            ));
        }
        Ok(Self {
            db: Mutex::new(db),
            account_id: account_id.to_owned(),
            pairing_attempts: Mutex::default(),
        })
    }

    pub(crate) fn db(&self) -> Result<MutexGuard<'_, Connection>, ApiError> {
        self.db
            .lock()
            .map_err(|_| ApiError::internal("Device database lock poisoned"))
    }

    pub(crate) fn account_id(&self) -> &str {
        &self.account_id
    }

    pub(crate) fn check_pairing_attempt(&self, peer_ip: IpAddr) -> Result<(), ApiError> {
        let mut attempts = self
            .pairing_attempts
            .lock()
            .map_err(|_| ApiError::internal("Pairing attempt lock poisoned"))?;
        let now = Instant::now();
        attempts.retain(|_, (started, _)| now.duration_since(*started) < PAIRING_ATTEMPT_WINDOW);
        let (started, count) = attempts.entry(peer_ip.to_canonical()).or_insert((now, 0));
        if *count >= PAIRING_ATTEMPTS_PER_MINUTE {
            let remaining = PAIRING_ATTEMPT_WINDOW - now.duration_since(*started);
            return Err(ApiError::rate_limited(
                PAIRING_ATTEMPTS_PER_MINUTE,
                PAIRING_ATTEMPT_WINDOW,
                remaining,
            ));
        }
        *count += 1;
        Ok(())
    }

    pub(crate) fn authenticate(&self, headers: &HeaderMap) -> Result<Identity, ApiError> {
        let token = headers
            .get("x-team-device-token")
            .and_then(|value| value.to_str().ok())
            .filter(|token| token_format(token, 43))
            .ok_or_else(authentication_failed)?;
        let supplied = digest(token);
        self.db()?
            .query_row(
                "SELECT account_id, device_id FROM product_device
                 WHERE token_digest = ?1 AND account_id = ?2 AND revoked_at IS NULL",
                params![supplied.as_slice(), self.account_id],
                |row| {
                    Ok(Identity {
                        account_id: row.get(0)?,
                        device_id: row.get(1)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(authentication_failed)
    }

    pub(crate) fn issue_pairing_code(&self, body: Value) -> Result<Value, ApiError> {
        let ttl = match object(&body)?.get("ttl_seconds") {
            None => DEFAULT_PAIRING_SECONDS,
            Some(ttl) => ttl
                .as_f64()
                .filter(|ttl| {
                    ttl.fract() == 0.0 && (1.0..=MAX_PAIRING_SECONDS as f64).contains(ttl)
                })
                .ok_or_else(|| {
                    ApiError::invalid("ttl_seconds must be an integer between 1 and 3600")
                })? as u64,
        };
        let code = random_token::<PAIR_CODE_BYTES>()?;
        let mut db = self.db()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = now_ms();
        let expires_at = now + 1000 * ttl as i64;
        tx.execute(
            "DELETE FROM product_pairing_code WHERE expires_at <= ?1",
            [now],
        )?;
        tx.execute(
            "INSERT INTO product_pairing_code VALUES (?1, ?2)",
            params![digest(&code).as_slice(), expires_at],
        )?;
        tx.commit()?;
        Ok(json!({"account_id": self.account_id, "code": code, "expires_at": expires_at}))
    }

    pub(crate) fn pair(&self, body: Value) -> Result<Value, ApiError> {
        let body = object(&body)?;
        let code = body
            .get("code")
            .and_then(Value::as_str)
            .filter(|code| token_format(code, 22))
            .ok_or_else(pairing_rejected)?;
        let name = valid_text(body.get("name"), "name", 120)?;
        let platform = valid_text(body.get("platform"), "platform", 48)?.to_lowercase();
        let device_id = Uuid::new_v4().to_string();
        let token = random_token::<DEVICE_TOKEN_BYTES>()?;
        let mut db = self.db()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = now_ms();
        let used = tx.execute(
            "DELETE FROM product_pairing_code WHERE code_digest = ?1 AND expires_at > ?2",
            params![digest(code).as_slice(), now],
        )?;
        if used != 1 {
            return Err(pairing_rejected());
        }
        tx.execute(
            "INSERT INTO product_device (account_id, device_id, token_digest, name, platform, last_seen_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![self.account_id, device_id, digest(&token).as_slice(), name, platform, now],
        )?;
        tx.commit()?;
        Ok(json!({"account_id": self.account_id, "device_id": device_id, "token": token}))
    }

    pub(crate) fn revoke(&self, body: Value) -> Result<Value, ApiError> {
        let device_id = identifier(object(&body)?.get("device_id"), "device_id")?;
        self.db()?.execute(
            "INSERT INTO product_device (account_id, device_id, name, platform, revoked_at)
             VALUES (?1, ?2, ?2, 'unknown', ?3)
             ON CONFLICT (account_id, device_id) DO UPDATE
             SET revoked_at = COALESCE(product_device.revoked_at, excluded.revoked_at)",
            params![self.account_id, device_id, now_ms()],
        )?;
        Ok(json!({"device_id": device_id, "revoked": true}))
    }

    pub(crate) fn heartbeat(&self, identity: &Identity, body: Value) -> Result<Value, ApiError> {
        let body = object(&body)?;
        let status = body
            .get("status")
            .map(|value| {
                value
                    .as_str()
                    .filter(|status| matches!(*status, "idle" | "working" | "waiting" | "blocked"))
                    .ok_or_else(|| ApiError::invalid("Unsupported agent status"))
            })
            .transpose()?;
        let task_id = nullable_identifier(body.get("current_task_id"), "current_task_id")?;
        let agent_id = nullable_identifier(body.get("agent_id"), "agent_id")?;
        let updates_task = body.contains_key("current_task_id");
        let mut db = self.db()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        assert_active(&tx, identity)?;
        let now = now_ms();
        tx.execute(
            "INSERT INTO product_device (account_id, device_id, name, platform, last_seen_at)
             VALUES (?1, ?2, ?2, 'unknown', ?3)
             ON CONFLICT (account_id, device_id) DO UPDATE SET last_seen_at = excluded.last_seen_at",
            params![identity.account_id, identity.device_id, now],
        )?;
        if agent_id.is_some() || status.is_some() || updates_task {
            let mut search = tx.prepare(
                "SELECT agent_id FROM product_agent
                 WHERE account_id = ?1 AND device_id = ?2 AND (?3 IS NULL OR agent_id = ?3) LIMIT 2",
            )?;
            let agents = search
                .query_map(
                    params![identity.account_id, identity.device_id, agent_id],
                    |row| row.get::<_, String>(0),
                )?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            match agents.as_slice() {
                [] if agent_id.is_some() => {
                    return Err(ApiError::unauthorized(
                        "This agent is not assigned to the authenticated device",
                    ));
                }
                [assigned] => {
                    tx.execute(
                        "UPDATE product_agent SET status = COALESCE(?1, status),
                         current_task_id = CASE WHEN ?2 THEN ?3 ELSE current_task_id END
                         WHERE account_id = ?4 AND agent_id = ?5",
                        params![status, updates_task, task_id, identity.account_id, assigned],
                    )?;
                }
                [] => {}
                _ => {
                    return Err(ApiError::invalid(
                        "agent_id is required when a device hosts multiple agents",
                    ));
                }
            }
        }
        tx.commit()?;
        Ok(json!({"device_id": identity.device_id, "last_seen_at": now}))
    }

    pub(crate) fn upsert_agent(&self, body: Value) -> Result<Value, ApiError> {
        let body = object(&body)?;
        let agent_id = identifier(body.get("agent_id"), "agent_id")?;
        let name = valid_text(body.get("name"), "name", 120)?;
        let device_id = nullable_identifier(body.get("device_id"), "device_id")?;
        let parent_id = nullable_identifier(body.get("parent_agent_id"), "parent_agent_id")?;
        let role = body
            .get("role")
            .and_then(Value::as_str)
            .filter(|role| matches!(*role, "lead" | "member" | "subagent"))
            .ok_or_else(|| ApiError::invalid("Unsupported agent role"))?;
        if parent_id == Some(agent_id) {
            return Err(ApiError::invalid("An agent cannot be its own parent"));
        }
        if role == "lead" && parent_id.is_some() {
            return Err(ApiError::invalid("The lead agent cannot have a parent"));
        }
        if role == "subagent" && parent_id.is_none() {
            return Err(ApiError::invalid("A subagent requires a parent agent"));
        }

        let mut db = self.db()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(device_id) = device_id {
            let active = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM product_device
                 WHERE account_id = ?1 AND device_id = ?2 AND revoked_at IS NULL)",
                params![self.account_id, device_id],
                |row| row.get::<_, bool>(0),
            )?;
            if !active {
                return Err(ApiError::invalid(
                    "Device is not active in the owner account",
                ));
            }
        }
        if role == "lead" {
            let existing = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM product_agent
                 WHERE account_id = ?1 AND role = 'lead' AND agent_id <> ?2)",
                params![self.account_id, agent_id],
                |row| row.get::<_, bool>(0),
            )?;
            if existing {
                return Err(ApiError::conflict("The team already has a lead agent"));
            }
        }
        {
            let mut find_parent = tx.prepare(
                "SELECT parent_agent_id FROM product_agent WHERE account_id = ?1 AND agent_id = ?2",
            )?;
            let mut visited = HashSet::new();
            let mut ancestor = parent_id.map(str::to_owned);
            while let Some(candidate) = ancestor {
                if candidate == agent_id {
                    return Err(ApiError::invalid("An agent cannot be its own ancestor"));
                }
                if !visited.insert(candidate.clone()) {
                    return Err(ApiError::invalid(
                        "The parent agent hierarchy contains a cycle",
                    ));
                }
                ancestor = find_parent
                    .query_row(params![self.account_id, candidate], |row| {
                        row.get::<_, Option<String>>(0)
                    })
                    .optional()?
                    .ok_or_else(|| ApiError::invalid("Parent agent is not in the owner account"))?;
            }
        }
        tx.execute(
            "INSERT INTO product_agent (account_id, agent_id, name, role, parent_agent_id, device_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT (account_id, agent_id) DO UPDATE SET
               name = excluded.name, role = excluded.role, parent_agent_id = excluded.parent_agent_id,
               status = CASE WHEN product_agent.device_id IS excluded.device_id THEN product_agent.status ELSE 'idle' END,
               current_task_id = CASE WHEN product_agent.device_id IS excluded.device_id
                 THEN product_agent.current_task_id ELSE NULL END, device_id = excluded.device_id",
            params![self.account_id, agent_id, name, role, parent_id, device_id],
        )?;
        tx.commit()?;
        Ok(json!({"agent_id": agent_id}))
    }

    pub(crate) fn roster(&self) -> Result<Roster, ApiError> {
        self.roster_for(self.account_id())
    }

    pub(crate) fn roster_for(&self, account_id: &str) -> Result<Roster, ApiError> {
        let online_since = now_ms() - ONLINE_WINDOW_MS;
        let db = self.db()?;
        let mut query = db.prepare(
            "SELECT device_id, name, platform, last_seen_at FROM product_device
             WHERE account_id = ?1 AND revoked_at IS NULL ORDER BY name, device_id",
        )?;
        let mut devices = Vec::new();
        let mut presence_by_device = HashMap::new();
        let mut rows = query.query([account_id])?;
        while let Some(row) = rows.next()? {
            let device_id: String = row.get(0)?;
            let last_seen_at: Option<i64> = row.get(3)?;
            let presence = match last_seen_at {
                Some(last_seen_at) if last_seen_at >= online_since => DevicePresence::Online,
                Some(_) => DevicePresence::Offline,
                None => DevicePresence::Unknown,
            };
            presence_by_device.insert(device_id.clone(), presence);
            devices.push(RosterDevice {
                device_id,
                name: row.get(1)?,
                platform: row.get(2)?,
                last_seen_at,
                presence,
            });
        }
        let mut query = db.prepare(
            "SELECT agent_id, name, role, parent_agent_id, device_id, status, current_task_id
             FROM product_agent WHERE account_id = ?1
             ORDER BY CASE role WHEN 'lead' THEN 0 WHEN 'member' THEN 1 ELSE 2 END, name, agent_id",
        )?;
        let agents = query
            .query_map([account_id], |row| {
                let device_id: Option<String> = row.get(4)?;
                let status = match device_id.as_deref() {
                    Some(id) if presence_by_device.get(id) == Some(&DevicePresence::Online) => {
                        stored_enum(row, "status")?
                    }
                    Some(_) => AgentStatus::Offline,
                    None => AgentStatus::Unknown,
                };
                Ok(RosterAgent {
                    agent_id: row.get(0)?,
                    name: row.get(1)?,
                    role: stored_enum(row, "role")?,
                    parent_agent_id: row.get(3)?,
                    device_id,
                    status,
                    current_task_id: row.get(6)?,
                    parent_task_id: None,
                    temporary: false,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Roster {
            account_id: account_id.to_owned(),
            devices,
            agents,
        })
    }
}

fn assert_active(db: &Connection, identity: &Identity) -> Result<(), ApiError> {
    let active = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM product_device
         WHERE account_id = ?1 AND device_id = ?2 AND revoked_at IS NULL)",
        params![identity.account_id, identity.device_id],
        |row| row.get::<_, bool>(0),
    )?;
    if !active {
        return Err(authentication_failed());
    }
    Ok(())
}

fn object(body: &Value) -> Result<&Map<String, Value>, ApiError> {
    body.as_object()
        .ok_or_else(|| ApiError::invalid("Request body must be an object"))
}

fn valid_text<'a>(value: Option<&'a Value>, field: &str, max: usize) -> Result<&'a str, ApiError> {
    value
        .and_then(Value::as_str)
        .filter(|text| {
            !text.trim().is_empty() && text.encode_utf16().count() <= max && !has_control(text)
        })
        .map(str::trim)
        .ok_or_else(|| {
            ApiError::invalid(format!(
                "{field} must be non-empty text of at most {max} characters"
            ))
        })
}

fn identifier<'a>(value: Option<&'a Value>, field: &str) -> Result<&'a str, ApiError> {
    let text = valid_text(value, field, 160)?;
    if text.contains(['/', '\\']) || value.and_then(Value::as_str) != Some(text) {
        return Err(ApiError::invalid(format!(
            "{field} must be an identifier without surrounding whitespace or path separators"
        )));
    }
    Ok(text)
}

fn nullable_identifier<'a>(
    value: Option<&'a Value>,
    field: &str,
) -> Result<Option<&'a str>, ApiError> {
    match value {
        None | Some(Value::Null) => Ok(None),
        _ => identifier(value, field).map(Some),
    }
}

fn has_control(value: &str) -> bool {
    value.bytes().any(|byte| byte <= 0x1f || byte == 0x7f)
}

fn token_format(token: &str, size: usize) -> bool {
    token.len() == size
        && token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn digest(value: &str) -> [u8; 32] {
    Sha256::digest(value.as_bytes()).into()
}

fn random_token<const N: usize>() -> Result<String, ApiError> {
    let mut bytes = [0; N];
    OsRng.try_fill_bytes(&mut bytes).map_err(|error| {
        ApiError::internal(format!("Could not generate a secure token: {error}"))
    })?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn pairing_rejected() -> ApiError {
    ApiError::unauthorized("Pairing code is invalid, expired, or already used")
}

fn authentication_failed() -> ApiError {
    ApiError::unauthorized("Device authentication failed")
}
