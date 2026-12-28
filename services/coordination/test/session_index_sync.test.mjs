import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { SessionIndexStore } from '../src/session_index_store.js';
import { TeamError } from '../src/domain.js';
import { startAgentsPcTeamService } from '../src/agents_pc_team_service.js';
import { startBoardService } from '../src/server.js';

const tempDirectories = [];
function newDirectory() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-pc-session-index-'));
  tempDirectories.push(directory);
  return directory;
}

function record(deviceId, sourceSessionId, overrides = {}) {
  const source = 'codex';
  return {
    id: `${deviceId}/${source}/${sourceSessionId}`,
    account_id: 'account-a',
    device_id: deviceId,
    source,
    source_session_id: sourceSessionId,
    index_revision: '10:2000',
    index_size_bytes: 10,
    source_updated_at: 2000,
    ...overrides,
  };
}

function batch(deviceSequence, sessions, batchId = `batch-${deviceSequence}`) {
  return { batch_id: batchId, device_sequence: deviceSequence, sessions };
}

function makeStore() {
  return new SessionIndexStore(path.join(newDirectory(), 'session-index.sqlite'));
}

async function freePort() {
  const probe = await import('node:net').then(({ default: net }) => net.createServer());
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

test('session indexes from multiple devices are visible within the same account only', (t) => {
  const store = makeStore();
  t.after(() => store.close());

  store.syncBatch({ accountId: 'account-a', deviceId: 'windows-1' }, batch(1, [record('windows-1', 'session-win')]));
  store.syncBatch({ accountId: 'account-a', deviceId: 'android-1' }, batch(1, [record('android-1', 'session-android')]));
  store.syncBatch(
    { accountId: 'account-b', deviceId: 'android-2' },
    batch(1, [record('android-2', 'private-session', { account_id: 'account-b' })]),
  );

  const accountA = store.readChanges({ accountId: 'account-a', deviceId: 'android-1' });
  assert.deepEqual(accountA.changes.map((change) => change.record.id), [
    'windows-1/codex/session-win',
    'android-1/codex/session-android',
  ]);
  assert.ok(accountA.changes.every((change) => change.record.account_id === 'account-a'));
  assert.equal(JSON.stringify(accountA).includes('private-session'), false);

  const accountB = store.readChanges({ accountId: 'account-b', deviceId: 'android-2' });
  assert.deepEqual(accountB.changes.map((change) => change.record.id), ['android-2/codex/private-session']);
});

test('device ownership, source validation, and path-free record fields are enforced', (t) => {
  const store = makeStore();
  t.after(() => store.close());

  assert.throws(
    () => store.syncBatch({ accountId: 'account-a', deviceId: 'device-a' }, batch(1, [record('device-b', 'other-device')])),
    (error) => error.code === 'UNAUTHORIZED',
  );
  assert.throws(
    () => store.syncBatch(
      { accountId: 'account-a', deviceId: 'device-a' },
      batch(1, [{ ...record('device-a', 'private'), title: 'must not sync' }]),
    ),
    /Unsupported session index field: title/,
  );
  assert.throws(
    () => store.syncBatch(
      { accountId: 'account-a', deviceId: 'device-a' },
      batch(1, [record('device-a', 'session', { source: 'unknown-runtime' })]),
    ),
    /Unsupported session index source/,
  );
  assert.throws(
    () => store.syncBatch(
      { accountId: 'account-a', deviceId: 'device-a' },
      batch(1, [record('device-a', 'session', { account_id: 'account-b' })]),
    ),
    (error) => error.code === 'UNAUTHORIZED',
  );
  assert.throws(
    () => store.syncBatch(
      { accountId: 'account-a', deviceId: 'device-a' },
      batch(1, [record('device-a', 'session', { index_revision: 'path\\private' })]),
    ),
    /path separator or control character/,
  );
});

test('retries are idempotent and a device sequence cannot be reused by another batch', (t) => {
  const store = makeStore();
  t.after(() => store.close());
  const identity = { accountId: 'account-a', deviceId: 'device-a' };
  const firstBatch = batch(1, [record('device-a', 'session-a')], 'stable-retry-key');

  const first = store.syncBatch(identity, firstBatch);
  const replay = store.syncBatch(identity, firstBatch);
  assert.equal(first.changed_records, 1);
  assert.equal(replay.replayed, true);
  assert.equal(store.readChanges(identity).changes.length, 1);

  assert.throws(
    () => store.syncBatch(identity, batch(1, [record('device-a', 'session-b')], 'different-batch-key')),
    (error) => error.code === 'REVISION_CONFLICT',
  );
});

test('updates and tombstones appear as versioned account changes', (t) => {
  const store = makeStore();
  t.after(() => store.close());
  const identity = { accountId: 'account-a', deviceId: 'device-a' };

  store.syncBatch(identity, batch(1, [record('device-a', 'session-a')]));
  store.syncBatch(identity, batch(2, [record('device-a', 'session-a', {
    index_revision: '12:3000',
    index_size_bytes: 12,
    source_updated_at: 3000,
  })]));
  const deleted = record('device-a', 'session-a', {
    index_revision: '12:3000',
    index_size_bytes: 12,
    source_updated_at: 3000,
    deleted: true,
  });
  store.syncBatch(identity, batch(3, [deleted]));

  const result = store.readChanges(identity);
  assert.equal(result.changes.length, 3);
  assert.equal(result.changes[1].record.index_revision, '12:3000');
  assert.equal(result.changes[2].record.deleted, true);
});

test('account cursor pages only that account and advances without leaking other account volume', (t) => {
  const store = makeStore();
  t.after(() => store.close());
  const accountA = { accountId: 'account-a', deviceId: 'device-a' };
  const accountB = { accountId: 'account-b', deviceId: 'device-b' };

  store.syncBatch(accountB, batch(1, [
    record('device-b', 'private-one', { account_id: 'account-b' }),
    record('device-b', 'private-two', { account_id: 'account-b' }),
  ]));
  store.syncBatch(accountA, batch(1, [record('device-a', 'session-one'), record('device-a', 'session-two')]));

  const firstPage = store.readChanges(accountA, { limit: 1 });
  assert.equal(firstPage.changes.length, 1);
  assert.equal(firstPage.has_more, true);
  assert.equal(firstPage.high_watermark, 2);
  const secondPage = store.readChanges(accountA, { cursor: firstPage.cursor, limit: 1 });
  assert.equal(secondPage.changes.length, 1);
  assert.equal(secondPage.has_more, false);
  assert.equal(secondPage.high_watermark, 2);
  assert.equal(JSON.stringify(firstPage).includes('private-'), false);
  assert.throws(
    () => store.readChanges(accountA, { cursor: 3, limit: 1 }),
    (error) => error.code === 'REVISION_CONFLICT',
  );
});

test('opening a store migrates prior global events to account-scoped cursors', (t) => {
  const directory = newDirectory();
  const dbPath = path.join(directory, 'legacy-session-index.sqlite');
  const legacyDb = new DatabaseSync(dbPath);
  legacyDb.exec(`
    CREATE TABLE session_index_event (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      payload TEXT NOT NULL
    );
    INSERT INTO session_index_event(account_id, record_id, payload)
    VALUES ('account-a', 'a-one', '{}'), ('account-b', 'b-one', '{}'), ('account-a', 'a-two', '{}');
  `);
  legacyDb.close();

  const store = new SessionIndexStore(dbPath);
  t.after(() => store.close());
  const identity = { accountId: 'account-a', deviceId: 'device-a' };
  const firstPage = store.readChanges(identity, { limit: 1 });
  assert.equal(firstPage.cursor, 1);
  assert.equal(firstPage.high_watermark, 2);
  const secondPage = store.readChanges(identity, { cursor: firstPage.cursor, limit: 1 });
  assert.equal(secondPage.cursor, 2);
  assert.equal(secondPage.high_watermark, 2);
  store.syncBatch(identity, batch(1, [record('device-a', 'new-session')]));
  const afterMigration = store.readChanges(identity, { cursor: 2 });
  assert.equal(afterMigration.changes[0].cursor, 3);
});

test('HTTP session routes use the account/device authenticator and isolate sync operations', async (t) => {
  const directory = newDirectory();
  const service = await startBoardService({
    boardPath: path.join(directory, 'team.db'),
    host: '127.0.0.1',
    port: 0,
    logger: { info() {}, warn() {}, error() {} },
    sessionIndexAuthenticator(request) {
      if (request.headers['x-test-identity'] === 'account-a:device-a') {
        return { accountId: 'account-a', deviceId: 'device-a' };
      }
      throw new TeamError('UNAUTHORIZED', 'Device authentication failed');
    },
  });
  t.after(async () => service.close());

  const endpoint = `http://127.0.0.1:${service.port}`;
  const headers = {
    'content-type': 'application/json',
    'x-test-identity': 'account-a:device-a',
  };
  const syncResponse = await fetch(`${endpoint}/session-index/sync`, {
    method: 'POST',
    headers,
    body: JSON.stringify(batch(1, [record('device-a', 'http-session')])),
  });
  assert.equal(syncResponse.status, 200);
  assert.equal((await syncResponse.json()).changed_records, 1);

  const changesResponse = await fetch(`${endpoint}/session-index/changes`, { headers });
  assert.equal(changesResponse.status, 200);
  const changes = await changesResponse.json();
  assert.equal(changes.changes[0].record.id, 'device-a/codex/http-session');

  const unauthorizedResponse = await fetch(`${endpoint}/session-index/changes`);
  assert.equal(unauthorizedResponse.status, 401);
});

test('session-index rate limits are partitioned by device token', async (t) => {
  const directory = newDirectory();
  const identities = new Map([
    ['device-token-a', { accountId: 'account-a', deviceId: 'windows-1' }],
    ['device-token-b', { accountId: 'account-a', deviceId: 'android-1' }],
  ]);
  const service = await startBoardService({
    boardPath: path.join(directory, 'team.db'),
    host: '127.0.0.1',
    port: 0,
    rateLimit: 1,
    logger: { info() {}, warn() {}, error() {} },
    sessionIndexAuthenticator(request) {
      const identity = identities.get(request.headers['x-team-device-token']);
      if (identity === undefined) throw new TeamError('UNAUTHORIZED', 'Device authentication failed');
      return identity;
    },
  });
  t.after(async () => service.close());

  const endpoint = `http://127.0.0.1:${service.port}/session-index/changes`;
  const firstDevice = await fetch(endpoint, { headers: { 'x-team-device-token': 'device-token-a' } });
  assert.equal(firstDevice.status, 200);
  const firstDeviceAgain = await fetch(endpoint, { headers: { 'x-team-device-token': 'device-token-a' } });
  assert.equal(firstDeviceAgain.status, 429);

  const secondDevice = await fetch(endpoint, { headers: { 'x-team-device-token': 'device-token-b' } });
  assert.equal(secondDevice.status, 200, 'one device reaching its limit must not throttle another device');
});

test('product service entry point accepts the account/device auth integration seam', async (t) => {
  const directory = newDirectory();
  const service = await startAgentsPcTeamService({
    AGENTS_PC_TEAM_BOARD_TOKEN: 'a'.repeat(32),
    AGENTS_PC_TEAM_DATA_DIR: directory,
  }, {
    host: '127.0.0.1',
    port: await freePort(),
    logger: { info() {}, warn() {}, error() {} },
    sessionIndexAuthenticator(request) {
      if (request.headers['x-test-identity'] === 'account-a:device-a') {
        return { accountId: 'account-a', deviceId: 'device-a' };
      }
      throw new TeamError('UNAUTHORIZED', 'Device authentication failed');
    },
  });
  t.after(async () => service.close());

  const response = await fetch(`http://127.0.0.1:${service.port}/session-index/changes`, {
    headers: { 'x-test-identity': 'account-a:device-a' },
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.account_id, 'account-a');
  assert.deepEqual(result.changes, []);
});

test.after(() => {
  for (const directory of tempDirectories) {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
