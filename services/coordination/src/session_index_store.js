import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { TeamError } from './domain.js';

const SESSION_SOURCES = new Set(['codex', 'opencode', 'deepseek-harness', 'workbuddy', 'eta']);
const RECORD_FIELDS = new Set([
  'id',
  'account_id',
  'device_id',
  'source',
  'source_session_id',
  'index_revision',
  'index_size_bytes',
  'source_updated_at',
  'synced_at',
  'deleted',
]);

function invalid(message) {
  throw new TeamError('INVALID_INPUT', message);
}

function safeIdentifier(value, field, maxLength = 160) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    invalid(`${field} must be a non-empty string of at most ${maxLength} characters`);
  }
  if (/[\/\\\u0000-\u001f\u007f]/.test(value)) {
    invalid(`${field} contains a path separator or control character`);
  }
  return value;
}

function nonNegativeInteger(value, field) {
  if (!Number.isSafeInteger(value) || value < 0) {
    invalid(`${field} must be a non-negative safe integer`);
  }
  return value;
}

function validateIdentity(identity) {
  if (identity === null || typeof identity !== 'object') {
    throw new TeamError('UNAUTHORIZED', 'Session index authentication did not return an identity');
  }
  return {
    accountId: safeIdentifier(identity.accountId, 'authenticated account ID'),
    deviceId: safeIdentifier(identity.deviceId, 'authenticated device ID'),
  };
}

function validateRecord(input, accountId, deviceId) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    invalid('Each session index record must be an object');
  }
  for (const field of Object.keys(input)) {
    if (!RECORD_FIELDS.has(field)) invalid(`Unsupported session index field: ${field}`);
  }

  const source = input.source;
  if (!SESSION_SOURCES.has(source)) invalid('Unsupported session index source');
  const sourceSessionId = safeIdentifier(input.source_session_id, 'source_session_id', 512);
  if (input.account_id !== accountId) {
    throw new TeamError('UNAUTHORIZED', 'A device may only synchronize indexes owned by its authenticated account');
  }
  if (input.device_id !== deviceId) {
    throw new TeamError('UNAUTHORIZED', 'A device may only synchronize its own session indexes');
  }
  const expectedId = `${deviceId}/${source}/${sourceSessionId}`;
  if (input.id !== expectedId) invalid('Session index ID does not match its device, source, and source session ID');
  if (typeof input.index_revision !== 'string' || input.index_revision.length === 0 || input.index_revision.length > 256) {
    invalid('index_revision must be a non-empty string of at most 256 characters');
  }
  if (/[\/\\\u0000-\u001f\u007f]/.test(input.index_revision)) {
    invalid('index_revision must not contain a path separator or control character');
  }
  if (input.deleted !== undefined && typeof input.deleted !== 'boolean') {
    invalid('deleted must be a boolean when present');
  }

  return {
    id: expectedId,
    device_id: deviceId,
    source,
    source_session_id: sourceSessionId,
    index_revision: input.index_revision,
    index_size_bytes: nonNegativeInteger(input.index_size_bytes, 'index_size_bytes'),
    source_updated_at: nonNegativeInteger(input.source_updated_at, 'source_updated_at'),
    deleted: input.deleted === true,
  };
}

function currentRecord(row) {
  return {
    id: row.record_id,
    account_id: row.account_id,
    device_id: row.device_id,
    source: row.source,
    source_session_id: row.source_session_id,
    index_revision: row.index_revision,
    index_size_bytes: Number(row.index_size_bytes),
    source_updated_at: Number(row.source_updated_at),
    synced_at: Number(row.synced_at),
    deleted: row.deleted === 1,
  };
}

export class SessionIndexStore {
  constructor(dbPath) {
    this.dbPath = path.resolve(dbPath);
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA synchronous = FULL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS session_index_record (
        account_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        source TEXT NOT NULL,
        source_session_id TEXT NOT NULL,
        record_id TEXT NOT NULL,
        index_revision TEXT NOT NULL,
        index_size_bytes INTEGER NOT NULL,
        source_updated_at INTEGER NOT NULL,
        synced_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
        PRIMARY KEY (account_id, device_id, source, source_session_id)
      );
      CREATE TABLE IF NOT EXISTS session_index_event (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT NOT NULL,
        account_seq INTEGER NOT NULL,
        record_id TEXT NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS session_index_batch (
        account_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        device_sequence INTEGER NOT NULL,
        batch_id TEXT NOT NULL,
        response_json TEXT NOT NULL,
        PRIMARY KEY (account_id, device_id, device_sequence),
        UNIQUE (account_id, device_id, batch_id)
      );
      CREATE TABLE IF NOT EXISTS session_index_device_cursor (
        account_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        last_sequence INTEGER NOT NULL,
        PRIMARY KEY (account_id, device_id)
      );
      CREATE TABLE IF NOT EXISTS session_index_account_cursor (
        account_id TEXT PRIMARY KEY,
        last_sequence INTEGER NOT NULL
      );
    `);
    const eventColumns = this.db.prepare('PRAGMA table_info(session_index_event)').all();
    if (!eventColumns.some((column) => column.name === 'account_seq')) {
      this.db.exec('ALTER TABLE session_index_event ADD COLUMN account_seq INTEGER NOT NULL DEFAULT 0;');
      this.db.exec(`
        UPDATE session_index_event
        SET account_seq = (
          SELECT COUNT(*) FROM session_index_event AS prior
          WHERE prior.account_id = session_index_event.account_id
            AND prior.seq <= session_index_event.seq
        );
      `);
    }
    this.db.exec(`
      INSERT INTO session_index_account_cursor(account_id, last_sequence)
      SELECT account_id, MAX(account_seq)
      FROM session_index_event
      GROUP BY account_id
      ON CONFLICT(account_id) DO UPDATE SET last_sequence = excluded.last_sequence;
    `);
    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_session_index_event_account_cursor
      ON session_index_event(account_id, account_seq);
    `);
  }

  close() {
    this.db.close();
  }

  syncBatch(authenticatedIdentity, batch) {
    const { accountId, deviceId } = validateIdentity(authenticatedIdentity);
    if (batch === null || typeof batch !== 'object' || Array.isArray(batch)) {
      invalid('Session index sync body must be an object');
    }
    const batchId = safeIdentifier(batch.batch_id, 'batch_id', 200);
    const deviceSequence = batch.device_sequence;
    if (!Number.isSafeInteger(deviceSequence) || deviceSequence < 1) {
      invalid('device_sequence must be a positive safe integer');
    }
    if (!Array.isArray(batch.sessions) || batch.sessions.length > 5000) {
      invalid('sessions must be an array with at most 5000 records');
    }
    const records = batch.sessions.map((record) => validateRecord(record, accountId, deviceId));
    const recordIds = new Set(records.map((record) => record.id));
    if (recordIds.size !== records.length) invalid('A session index record may appear only once per batch');

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const replay = this.db.prepare(`
        SELECT batch_id, response_json FROM session_index_batch
        WHERE account_id = ? AND device_id = ? AND device_sequence = ?
      `).get(accountId, deviceId, deviceSequence);
      if (replay !== undefined) {
        if (replay.batch_id !== batchId) {
          throw new TeamError('REVISION_CONFLICT', 'Device sequence was already used by a different batch');
        }
        this.db.exec('COMMIT');
        return { ...JSON.parse(replay.response_json), replayed: true };
      }

      const existingBatch = this.db.prepare(`
        SELECT device_sequence FROM session_index_batch
        WHERE account_id = ? AND device_id = ? AND batch_id = ?
      `).get(accountId, deviceId, batchId);
      if (existingBatch !== undefined) {
        throw new TeamError('REVISION_CONFLICT', 'Batch ID was already used by a different device sequence');
      }

      const cursor = this.db.prepare(`
        SELECT last_sequence FROM session_index_device_cursor WHERE account_id = ? AND device_id = ?
      `).get(accountId, deviceId);
      const expectedSequence = Number(cursor?.last_sequence ?? 0) + 1;
      if (deviceSequence !== expectedSequence) {
        throw new TeamError('REVISION_CONFLICT', `Expected device sequence ${expectedSequence}`);
      }

      const now = Date.now();
      const upsert = this.db.prepare(`
        INSERT INTO session_index_record (
          account_id, device_id, source, source_session_id, record_id,
          index_revision, index_size_bytes, source_updated_at, synced_at, deleted
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(account_id, device_id, source, source_session_id) DO UPDATE SET
          record_id = excluded.record_id,
          index_revision = excluded.index_revision,
          index_size_bytes = excluded.index_size_bytes,
          source_updated_at = excluded.source_updated_at,
          synced_at = excluded.synced_at,
          deleted = excluded.deleted
      `);
      const readCurrent = this.db.prepare(`
        SELECT * FROM session_index_record
        WHERE account_id = ? AND device_id = ? AND source = ? AND source_session_id = ?
      `);
      const refreshSyncedAt = this.db.prepare(`
        UPDATE session_index_record SET synced_at = ?
        WHERE account_id = ? AND device_id = ? AND source = ? AND source_session_id = ?
      `);
      const nextAccountCursor = this.db.prepare(`
        INSERT INTO session_index_account_cursor(account_id, last_sequence) VALUES (?, 1)
        ON CONFLICT(account_id) DO UPDATE SET last_sequence = last_sequence + 1
        RETURNING last_sequence
      `);
      const appendEvent = this.db.prepare(`
        INSERT INTO session_index_event(account_id, account_seq, record_id, payload) VALUES (?, ?, ?, ?)
      `);
      let changes = 0;
      for (const record of records) {
        const prior = readCurrent.get(accountId, deviceId, record.source, record.source_session_id);
        const nextValues = [
          accountId,
          deviceId,
          record.source,
          record.source_session_id,
          record.id,
          record.index_revision,
          record.index_size_bytes,
          record.source_updated_at,
          now,
          record.deleted ? 1 : 0,
        ];
        const same = prior !== undefined
          && prior.index_revision === record.index_revision
          && Number(prior.index_size_bytes) === record.index_size_bytes
          && Number(prior.source_updated_at) === record.source_updated_at
          && prior.deleted === (record.deleted ? 1 : 0);
        if (same) {
          refreshSyncedAt.run(now, accountId, deviceId, record.source, record.source_session_id);
          continue;
        }

        upsert.run(...nextValues);
        const updated = currentRecord(readCurrent.get(accountId, deviceId, record.source, record.source_session_id));
        const accountCursor = Number(nextAccountCursor.get(accountId).last_sequence);
        appendEvent.run(accountId, accountCursor, record.id, JSON.stringify(updated));
        changes += 1;
      }

      this.db.prepare(`
        INSERT INTO session_index_device_cursor(account_id, device_id, last_sequence)
        VALUES (?, ?, ?)
        ON CONFLICT(account_id, device_id) DO UPDATE SET last_sequence = excluded.last_sequence
      `).run(accountId, deviceId, deviceSequence);
      const highWatermark = Number(this.db.prepare(`
        SELECT COALESCE(MAX(account_seq), 0) AS seq FROM session_index_event WHERE account_id = ?
      `).get(accountId).seq);
      const response = {
        account_id: accountId,
        device_id: deviceId,
        device_sequence: deviceSequence,
        batch_id: batchId,
        accepted_records: records.length,
        changed_records: changes,
        cursor: highWatermark,
        replayed: false,
      };
      this.db.prepare(`
        INSERT INTO session_index_batch(account_id, device_id, device_sequence, batch_id, response_json)
        VALUES (?, ?, ?, ?, ?)
      `).run(accountId, deviceId, deviceSequence, batchId, JSON.stringify(response));
      this.db.exec('COMMIT');
      return response;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  readChanges(authenticatedIdentity, { cursor = 0, limit = 500 } = {}) {
    const { accountId } = validateIdentity(authenticatedIdentity);
    if (!Number.isSafeInteger(cursor) || cursor < 0) invalid('cursor must be a non-negative safe integer');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) invalid('limit must be between 1 and 1000');
    const highWatermark = Number(this.db.prepare(`
      SELECT last_sequence FROM session_index_account_cursor WHERE account_id = ?
    `).get(accountId)?.last_sequence ?? 0);
    if (cursor > highWatermark) {
      throw new TeamError('REVISION_CONFLICT', 'Session index cursor is ahead of the account high watermark');
    }
    const rows = this.db.prepare(`
      SELECT account_seq, payload FROM session_index_event
      WHERE account_id = ? AND account_seq > ? AND account_seq <= ? ORDER BY account_seq ASC LIMIT ?
    `).all(accountId, cursor, highWatermark, limit + 1);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = page.length > 0
      ? Number(page[page.length - 1].account_seq)
      : highWatermark;
    return {
      account_id: accountId,
      changes: page.map((row) => ({ cursor: Number(row.account_seq), record: JSON.parse(row.payload) })),
      cursor: nextCursor,
      high_watermark: highWatermark,
      has_more: hasMore,
    };
  }
}

export { validateIdentity as validateSessionIndexIdentity };
