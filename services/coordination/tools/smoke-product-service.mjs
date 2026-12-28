import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { startAgentsPcTeamService } from '../src/agents_pc_team_service.js';

const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'agents-pc-team-smoke-'));
const boardToken = randomBytes(32).toString('hex');
const windowsToken = randomBytes(32).toString('hex');
const androidToken = randomBytes(32).toString('hex');
const otherAccountToken = randomBytes(32).toString('hex');

const credentials = [
  { account_id: 'smoke-account', device_id: 'windows-smoke', token: windowsToken },
  { account_id: 'smoke-account', device_id: 'android-smoke', token: androidToken },
  { account_id: 'isolated-account', device_id: 'other-smoke', token: otherAccountToken },
];

let service;
try {
  service = await startAgentsPcTeamService({
    AGENTS_PC_TEAM_BOARD_TOKEN: boardToken,
    AGENTS_PC_TEAM_DEVICE_CREDENTIALS: JSON.stringify(credentials),
    AGENTS_PC_TEAM_DATA_DIR: dataDirectory,
    AGENTS_PC_TEAM_HOST: '127.0.0.1',
  }, { port: 0, host: '127.0.0.1' });

  const endpoint = `http://127.0.0.1:${service.port}`;
  const healthResponse = await fetch(`${endpoint}/health`);
  assert.equal(healthResponse.status, 200, 'health endpoint should respond');
  const health = await healthResponse.json();
  assert.equal(health.service, 'Agents-PC Team coordination');

  const batch = {
    batch_id: 'local-smoke-batch-1',
    device_sequence: 1,
    sessions: [{
      id: 'windows-smoke/codex/session-smoke-1',
      account_id: 'smoke-account',
      device_id: 'windows-smoke',
      source: 'codex',
      source_session_id: 'session-smoke-1',
      index_revision: '120:1700000000123',
      index_size_bytes: 120,
      source_updated_at: 1700000000123,
    }],
  };
  const syncResponse = await fetch(`${endpoint}/session-index/sync`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-team-device-token': windowsToken,
    },
    body: JSON.stringify(batch),
  });
  assert.equal(syncResponse.status, 200, 'registered Windows device should sync its batch');
  const synced = await syncResponse.json();
  assert.equal(synced.batch_id, batch.batch_id);
  assert.equal(synced.device_sequence, batch.device_sequence);
  assert.equal(synced.account_id, 'smoke-account');
  assert.equal(synced.device_id, 'windows-smoke');

  const androidResponse = await fetch(`${endpoint}/session-index/changes`, {
    headers: { 'x-team-device-token': androidToken },
  });
  assert.equal(androidResponse.status, 200, 'second registered device should pull changes');
  const androidChanges = await androidResponse.json();
  assert.equal(androidChanges.account_id, 'smoke-account');
  assert.equal(androidChanges.changes.length, 1);
  assert.equal(androidChanges.changes[0].record.device_id, 'windows-smoke');
  assert.equal(androidChanges.changes[0].record.source_session_id, 'session-smoke-1');

  const isolatedResponse = await fetch(`${endpoint}/session-index/changes`, {
    headers: { 'x-team-device-token': otherAccountToken },
  });
  assert.equal(isolatedResponse.status, 200, 'other registered account should remain accessible');
  const isolatedChanges = await isolatedResponse.json();
  assert.equal(isolatedChanges.account_id, 'isolated-account');
  assert.deepEqual(isolatedChanges.changes, [], 'session indexes must not cross account boundaries');

  console.log('Local product service smoke test passed: health, device auth, sync, cross-device pull, and account isolation.');
} finally {
  if (service) await service.close();
  await rm(dataDirectory, { recursive: true, force: true });
}
