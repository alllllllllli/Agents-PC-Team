import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import { TeamError } from './domain.js';
import { AgentRole } from './coordination_contracts.generated.js';

const PAIR_CODE_BYTES = 16;
const DEVICE_TOKEN_BYTES = 32;
const DEFAULT_PAIRING_SECONDS = 600;
const MAX_PAIRING_SECONDS = 3600;
const ONLINE_WINDOW_MS = 60_000;
const AGENT_STATUSES = new Set(['idle', 'working', 'waiting', 'blocked']);

function invalid(message) {
  throw new TeamError('INVALID_INPUT', message);
}

function digest(value) {
  return createHash('sha256').update(value, 'utf8').digest();
}

function bodyObject(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    invalid('Request body must be an object');
  }
  return body;
}

function validText(value, field, maxLength) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLength
      || /[\u0000-\u001f\u007f]/.test(value)) {
    invalid(field + ' must be non-empty text of at most ' + maxLength + ' characters');
  }
  return value.trim();
}

function identifier(value, field) {
  const text = validText(value, field, 160);
  if (text.includes('/') || text.includes('\\') || text !== value) {
    invalid(field + ' must be an identifier without surrounding whitespace or path separators');
  }
  return text;
}

function nullableIdentifier(value, field) {
  return value == null ? null : identifier(value, field);
}

function pairingRejected() {
  throw new TeamError('UNAUTHORIZED', 'Pairing code is invalid, expired, or already used');
}

export class TeamRegistry {
  constructor(dbPath, { accountId, now = Date.now } = {}) {
    this.accountId = identifier(accountId, 'Owner account ID');
    this.now = now;
    const databasePath = path.resolve(dbPath);
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    this.db = new DatabaseSync(databasePath);
    try {
      this.db.exec('PRAGMA busy_timeout = 5000;');
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA synchronous = FULL;');
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS product_owner ('
        + '  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),'
        + '  account_id TEXT NOT NULL'
        + ');'
        + 'CREATE TABLE IF NOT EXISTS product_pairing_code ('
        + '  code_digest BLOB PRIMARY KEY,'
        + '  expires_at INTEGER NOT NULL'
        + ');'
        + 'CREATE TABLE IF NOT EXISTS product_device ('
        + '  account_id TEXT NOT NULL,'
        + '  device_id TEXT NOT NULL,'
        + '  token_digest BLOB UNIQUE,'
        + '  name TEXT NOT NULL,'
        + '  platform TEXT NOT NULL,'
        + '  last_seen_at INTEGER,'
        + '  revoked_at INTEGER,'
        + '  PRIMARY KEY (account_id, device_id)'
        + ');'
        + 'CREATE TABLE IF NOT EXISTS product_agent ('
        + '  account_id TEXT NOT NULL,'
        + '  agent_id TEXT NOT NULL,'
        + '  name TEXT NOT NULL,'
        + "  role TEXT NOT NULL CHECK (role IN ('lead', 'member', 'subagent')),"
        + '  parent_agent_id TEXT,'
        + '  device_id TEXT,'
        + "  status TEXT NOT NULL DEFAULT 'idle',"
        + '  current_task_id TEXT,'
        + '  PRIMARY KEY (account_id, agent_id)'
        + ');'
        + 'CREATE UNIQUE INDEX IF NOT EXISTS product_one_lead_per_account '
        + "ON product_agent(account_id) WHERE role = 'lead';",
      );
      this.db.prepare('INSERT OR IGNORE INTO product_owner VALUES (1, ?)').run(this.accountId);
      const persisted = this.db.prepare('SELECT account_id FROM product_owner WHERE singleton = 1').get();
      if (persisted.account_id !== this.accountId) {
        throw new Error('AGENTS_PC_TEAM_OWNER_ACCOUNT_ID does not match this coordination data directory');
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close() {
    this.db.close();
  }

  transaction(action) {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = action();
      this.db.exec('COMMIT;');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK;');
      throw error;
    }
  }

  issuePairingCode(body) {
    const { ttl_seconds: ttlSeconds = DEFAULT_PAIRING_SECONDS } = bodyObject(body);
    if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MAX_PAIRING_SECONDS) {
      invalid('ttl_seconds must be an integer between 1 and ' + MAX_PAIRING_SECONDS);
    }
    const code = randomBytes(PAIR_CODE_BYTES).toString('base64url');
    return this.transaction(() => {
      const now = this.now();
      const expiresAt = now + 1000 * ttlSeconds;
      this.db.prepare('DELETE FROM product_pairing_code WHERE expires_at <= ?').run(now);
      this.db.prepare('INSERT INTO product_pairing_code VALUES (?, ?)').run(digest(code), expiresAt);
      return { account_id: this.accountId, code, expires_at: expiresAt };
    });
  }

  pair(body) {
    const { code, name, platform } = bodyObject(body);
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(code)) pairingRejected();
    const deviceName = validText(name, 'name', 120);
    const devicePlatform = validText(platform, 'platform', 48).toLowerCase();
    const deviceId = randomUUID();
    const token = randomBytes(DEVICE_TOKEN_BYTES).toString('base64url');
    return this.transaction(() => {
      const now = this.now();
      const used = this.db.prepare(
        'DELETE FROM product_pairing_code WHERE code_digest = ? AND expires_at > ?',
      ).run(digest(code), now);
      if (used.changes !== 1) pairingRejected();
      this.db.prepare(
        'INSERT INTO product_device (account_id, device_id, token_digest, name, platform, last_seen_at)'
        + ' VALUES (?, ?, ?, ?, ?, ?)',
      ).run(this.accountId, deviceId, digest(token), deviceName, devicePlatform, now);
      return { account_id: this.accountId, device_id: deviceId, token };
    });
  }

  authenticate(request) {
    const token = request.headers['x-team-device-token'];
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
    const device = this.db.prepare(
      'SELECT account_id, device_id FROM product_device WHERE token_digest = ? AND revoked_at IS NULL',
    ).get(digest(token));
    if (device === undefined) return undefined;
    return { accountId: device.account_id, deviceId: device.device_id };
  }

  assertActive({ accountId, deviceId }) {
    const device = this.db.prepare(
      'SELECT revoked_at FROM product_device WHERE account_id = ? AND device_id = ?',
    ).get(accountId, deviceId);
    if (device?.revoked_at != null) {
      throw new TeamError('UNAUTHORIZED', 'Device authentication failed');
    }
  }

  revoke(body) {
    const deviceId = identifier(bodyObject(body).device_id, 'device_id');
    const revokedAt = this.now();
    this.db.prepare(
      'INSERT INTO product_device (account_id, device_id, name, platform, revoked_at)'
      + " VALUES (?, ?, ?, 'unknown', ?)"
      + ' ON CONFLICT (account_id, device_id) DO UPDATE'
      + ' SET revoked_at = COALESCE(product_device.revoked_at, excluded.revoked_at)',
    ).run(this.accountId, deviceId, deviceId, revokedAt);
    return { device_id: deviceId, revoked: true };
  }

  heartbeat(identity, body) {
    const { accountId, deviceId } = identity;
    const { agent_id: requestedAgent, status, current_task_id: currentTask } = bodyObject(body);
    if (status !== undefined && !AGENT_STATUSES.has(status)) invalid('Unsupported agent status');
    const taskId = nullableIdentifier(currentTask, 'current_task_id');
    const agentId = nullableIdentifier(requestedAgent, 'agent_id');
    return this.transaction(() => {
      this.assertActive(identity);
      const now = this.now();
      this.db.prepare(
        'INSERT INTO product_device (account_id, device_id, name, platform, last_seen_at)'
        + " VALUES (?, ?, ?, 'unknown', ?)"
        + ' ON CONFLICT (account_id, device_id) DO UPDATE SET last_seen_at = excluded.last_seen_at',
      ).run(accountId, deviceId, deviceId, now);

      if (agentId !== null || status !== undefined || currentTask !== undefined) {
        const agents = this.db.prepare(
          'SELECT agent_id, status, current_task_id FROM product_agent'
          + ' WHERE account_id = ? AND device_id = ? AND (? IS NULL OR agent_id = ?)',
        ).all(accountId, deviceId, agentId, agentId);
        if (agentId !== null && agents.length === 0) {
          throw new TeamError('UNAUTHORIZED', 'This agent is not assigned to the authenticated device');
        }
        if (agents.length > 1) invalid('agent_id is required when a device hosts multiple agents');
        const agent = agents[0];
        if (agent !== undefined) {
          this.db.prepare(
            'UPDATE product_agent SET status = ?, current_task_id = ? WHERE account_id = ? AND agent_id = ?',
          ).run(status ?? agent.status, currentTask === undefined ? agent.current_task_id : taskId,
            accountId, agent.agent_id);
        }
      }

      return { device_id: deviceId, last_seen_at: now };
    });
  }

  upsertAgent(body) {
    const agent = bodyObject(body);
    const agentId = identifier(agent.agent_id, 'agent_id');
    const name = validText(agent.name, 'name', 120);
    const deviceId = nullableIdentifier(agent.device_id, 'device_id');
    const parentId = nullableIdentifier(agent.parent_agent_id, 'parent_agent_id');
    if (!AgentRole.includes(agent.role)) invalid('Unsupported agent role');
    if (parentId === agentId) invalid('An agent cannot be its own parent');
    if (agent.role === 'lead' && parentId !== null) invalid('The lead agent cannot have a parent');
    if (agent.role === 'subagent' && parentId === null) invalid('A subagent requires a parent agent');

    return this.transaction(() => {
      if (deviceId !== null) {
        const device = this.db.prepare(
          'SELECT 1 FROM product_device WHERE account_id = ? AND device_id = ? AND revoked_at IS NULL',
        ).get(this.accountId, deviceId);
        if (device === undefined) invalid('Device is not active in the owner account');
      }

      if (agent.role === 'lead') {
        const existingLead = this.db.prepare(
          "SELECT 1 FROM product_agent WHERE account_id = ? AND role = 'lead' AND agent_id <> ?",
        ).get(this.accountId, agentId);
        if (existingLead !== undefined) throw new TeamError('CONFLICT', 'The team already has a lead agent');
      }

      const findParent = this.db.prepare(
        'SELECT parent_agent_id FROM product_agent WHERE account_id = ? AND agent_id = ?',
      );
      for (let ancestorId = parentId; ancestorId !== null;) {
        if (ancestorId === agentId) invalid('An agent cannot be its own ancestor');
        const ancestor = findParent.get(this.accountId, ancestorId);
        if (ancestor === undefined) invalid('Parent agent is not in the owner account');
        ancestorId = ancestor.parent_agent_id;
      }

      this.db.prepare(
        'INSERT INTO product_agent (account_id, agent_id, name, role, parent_agent_id, device_id)'
        + ' VALUES (?, ?, ?, ?, ?, ?)'
        + ' ON CONFLICT (account_id, agent_id) DO UPDATE SET'
        + ' name = excluded.name, role = excluded.role, parent_agent_id = excluded.parent_agent_id,'
        + " status = CASE WHEN product_agent.device_id IS excluded.device_id THEN product_agent.status ELSE 'idle' END,"
        + ' current_task_id = CASE WHEN product_agent.device_id IS excluded.device_id'
        + ' THEN product_agent.current_task_id ELSE NULL END, device_id = excluded.device_id',
      ).run(this.accountId, agentId, name, agent.role, parentId, deviceId);
      return { agent_id: agentId };
    });
  }

  roster(identity) {
    const onlineSince = this.now() - ONLINE_WINDOW_MS;
    const devices = this.db.prepare(
      'SELECT device_id, name, platform, last_seen_at FROM product_device'
      + ' WHERE account_id = ? AND revoked_at IS NULL ORDER BY name, device_id',
    ).all(identity.accountId).map((device) => ({
      ...device,
      presence: device.last_seen_at === null ? 'unknown' : device.last_seen_at >= onlineSince ? 'online' : 'offline',
    }));
    const devicesById = new Map(devices.map((device) => [device.device_id, device]));
    const agents = this.db.prepare(
      'SELECT agent_id, name, role, parent_agent_id, device_id, status, current_task_id FROM product_agent'
      + " WHERE account_id = ? ORDER BY CASE role WHEN 'lead' THEN 0 WHEN 'member' THEN 1 ELSE 2 END, name, agent_id",
    ).all(identity.accountId).map((agent) => {
      const presence = devicesById.get(agent.device_id)?.presence;
      if (presence === 'online') return agent;
      return { ...agent, status: agent.device_id === null ? 'unknown' : 'offline' };
    });
    return { account_id: identity.accountId, devices, agents };
  }
}
