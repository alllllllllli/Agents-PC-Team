import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { startAgentsPcTeamService } from '../src/agents_pc_team_service.js';

const ownerToken = 'owner-test-token'.padEnd(32, 'a');
const readToken = 'read-test-token'.padEnd(32, 'b');
const configuredLocalToken = 'device-local-token'.padEnd(32, 'c');
const configuredOtherToken = 'device-other-token'.padEnd(32, 'd');
const ownerHeader = { 'x-team-token': ownerToken };
const readHeader = { 'x-team-token': readToken };
const deviceHeader = (token) => ({ 'x-team-device-token': token });

async function fixture(t, clock = Date.now, extraConfig = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'agents-pc-team-registry-'));
  const env = {
    AGENTS_PC_TEAM_BOARD_TOKEN: ownerToken,
    AGENTS_PC_TEAM_READ_TOKEN: readToken,
    AGENTS_PC_TEAM_OWNER_ACCOUNT_ID: 'private-team',
    AGENTS_PC_TEAM_DATA_DIR: directory,
    ...extraConfig,
  };
  const options = { port: 0, audit: false, sweep: false, teamRegistryClock: clock };
  let service;
  async function start(config = {}) {
    service = await startAgentsPcTeamService({ ...env, ...config }, options);
  }
  async function close() {
    if (service === undefined) return;
    const current = service;
    service = undefined;
    await current.close();
  }
  t.after(async () => {
    await close();
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await start();
  return {
    start,
    close,
    dbPath: path.join(directory, 'coordination', 'team.db.team.sqlite'),
    async request(route, headers, body) {
      const isPost = body !== undefined;
      const response = await fetch('http://127.0.0.1:' + service.port + route, {
        method: isPost ? 'POST' : 'GET',
        headers: isPost ? { ...headers, 'content-type': 'application/json' } : headers,
        body: isPost ? JSON.stringify(body) : undefined,
      });
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return { status: response.status, data: await response.json() };
    },
  };
}

async function issueCode(f, options = {}) {
  const response = await f.request('/devices/pair-code', ownerHeader, options);
  assert.equal(response.status, 200);
  return response.data;
}

async function pair(f, name, platform) {
  const issued = await issueCode(f);
  const response = await f.request('/devices/pair', {}, { name, platform, code: issued.code });
  assert.equal(response.status, 200);
  return response.data;
}

test('owner controls device pairing, and concurrent redemption consumes the code only once', async (t) => {
  const start = 1_800_000_000_000;
  let now = start;
  const f = await fixture(t, () => now);
  const denied = await f.request('/devices/pair-code', readHeader, {});
  assert.equal(denied.status, 401);

  const expired = await issueCode(f, { ttl_seconds: 1 });
  assert.equal(expired.expires_at, start + 1000);
  now = expired.expires_at;
  const late = await f.request('/devices/pair', {}, { code: expired.code, name: 'Late', platform: 'Android' });
  assert.equal(late.status, 401);

  const fresh = await issueCode(f);
  assert.equal(fresh.account_id, 'private-team');
  const code = fresh.code;
  const malformed = await f.request('/devices/pair', {}, { code, name: '', platform: 'Android' });
  assert.equal(malformed.status, 400);
  const attempts = await Promise.all([
    f.request('/devices/pair', {}, { code, name: 'Phone', platform: 'Android' }),
    f.request('/devices/pair', {}, { code, name: 'PC', platform: 'Windows' }),
  ]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 401]);
  const result = attempts.find(({ status }) => status === 200).data;
  assert.equal(result.account_id, 'private-team');
  assert.match(result.token, /^[A-Za-z0-9_-]{43}$/);
  const roster = await f.request('/team/roster', deviceHeader(result.token));
  assert.equal(roster.status, 200);
  assert.equal(roster.data.devices.length, 1);
  assert.equal(roster.data.devices[0].device_id, result.device_id);
  assert.deepEqual(roster.data.agents, []);

  const inUseCode = await issueCode(f);
  const reader = new DatabaseSync(f.dbPath, { readOnly: true });
  try {
    const pairingDigest = reader.prepare('SELECT hex(code_digest) AS digest FROM product_pairing_code').get().digest;
    const tokenDigest = reader.prepare('SELECT hex(token_digest) AS digest FROM product_device').get().digest;
    assert.match(pairingDigest, /^[0-9A-F]{64}$/);
    assert.match(tokenDigest, /^[0-9A-F]{64}$/);
    assert.ok(!pairingDigest.includes(inUseCode.code));
    assert.ok(!tokenDigest.includes(result.token));
  } finally {
    reader.close();
  }
});

test('heartbeats update presence and assigned agent state, with authority assigned by the owner', async (t) => {
  let now = 1_800_000_000_000;
  const f = await fixture(t, () => now);
  const desktop = await pair(f, 'Desk', 'Windows');
  const mobile = await pair(f, 'Phone', 'Android');
  const lead = { agent_id: 'lead-agent', name: 'Lead', role: 'lead', device_id: desktop.device_id };
  const member = {
    agent_id: 'phone-member',
    name: 'Phone member',
    role: 'member',
    parent_agent_id: lead.agent_id,
    device_id: mobile.device_id,
  };
  const mobileHeader = deviceHeader(mobile.token);
  assert.equal((await f.request('/team/agents/upsert', mobileHeader, lead)).status, 401);
  assert.equal((await f.request('/team/agents/upsert', ownerHeader, lead)).status, 200);
  assert.equal((await f.request('/team/agents/upsert', ownerHeader, member)).status, 200);
  assert.equal((await f.request('/team/agents/upsert', ownerHeader, {
    ...lead, agent_id: 'other-lead',
  })).status, 409);
  assert.equal((await f.request('/team/agents/upsert', ownerHeader, {
    ...lead, parent_agent_id: member.agent_id,
  })).status, 400);
  assert.equal((await f.request('/devices/heartbeat', mobileHeader, {
    agent_id: lead.agent_id, status: 'working', current_task_id: 'foreign-task',
  })).status, 401);

  now += 61_000;
  const heartbeat = await f.request('/devices/heartbeat', mobileHeader, {
    agent_id: member.agent_id, status: 'working', current_task_id: 'task-12',
  });
  assert.equal(heartbeat.status, 200);
  assert.equal(heartbeat.data.last_seen_at, now);
  const roster = (await f.request('/team/roster', mobileHeader)).data;
  assert.deepEqual(roster.devices.map(({ platform, presence }) => [platform, presence]), [
    ['windows', 'offline'],
    ['android', 'online'],
  ]);
  assert.deepEqual(roster.agents, [
    { ...lead, parent_agent_id: null, status: 'offline', current_task_id: null },
    { ...member, status: 'working', current_task_id: 'task-12' },
  ]);
  assert.equal((await f.request('/devices/heartbeat', mobileHeader, {
    status: 'idle', current_task_id: null,
  })).status, 200);
  const cleared = (await f.request('/team/roster', mobileHeader)).data.agents[1];
  assert.equal(cleared.status, 'idle');
  assert.equal(cleared.current_task_id, null);
});

test('paired devices gain session-index access, and revocation persists across restart', async (t) => {
  const f = await fixture(t, Date.now, {
    AGENTS_PC_TEAM_DEVICE_CREDENTIALS: JSON.stringify([
      { account_id: 'private-team', device_id: 'configured-local', token: configuredLocalToken },
      { account_id: 'isolated', device_id: 'configured-other', token: configuredOtherToken },
    ]),
  });
  const desktop = await pair(f, 'Desk', 'Windows');
  const mobile = await pair(f, 'Phone', 'Android');
  const desktopHeader = deviceHeader(desktop.token);
  const mobileHeader = deviceHeader(mobile.token);
  const localHeader = deviceHeader(configuredLocalToken);
  const otherHeader = deviceHeader(configuredOtherToken);
  const index = {
    id: desktop.device_id + '/codex/work-item',
    account_id: desktop.account_id,
    device_id: desktop.device_id,
    source: 'codex',
    source_session_id: 'work-item',
    index_revision: '1',
    index_size_bytes: 5,
    source_updated_at: 10,
  };
  assert.equal((await f.request('/devices/heartbeat', otherHeader, {})).status, 200);
  const otherRoster = (await f.request('/team/roster', otherHeader)).data;
  assert.equal(otherRoster.account_id, 'isolated');
  assert.deepEqual(otherRoster.devices.map(({ device_id }) => device_id), ['configured-other']);
  assert.equal((await f.request('/devices/heartbeat', localHeader, {})).status, 200);
  assert.equal((await f.request('/session-index/sync', desktopHeader, {
    batch_id: 'paired-batch', device_sequence: 1, sessions: [index],
  })).status, 200);
  assert.deepEqual((await f.request('/session-index/changes', otherHeader)).data.changes, []);
  assert.equal((await f.request('/session-index/changes', mobileHeader)).data.changes[0].record.id, index.id);

  const pending = await issueCode(f);
  assert.equal((await f.request('/devices/revoke', localHeader, { device_id: desktop.device_id })).status, 401);
  assert.equal((await f.request('/devices/revoke', ownerHeader, { device_id: desktop.device_id })).status, 200);
  assert.equal((await f.request('/devices/revoke', ownerHeader, { device_id: 'configured-local' })).status, 200);
  await f.close();
  await assert.rejects(f.start({ AGENTS_PC_TEAM_OWNER_ACCOUNT_ID: 'wrong-account' }), /does not match/);
  await f.start();

  assert.equal((await f.request('/session-index/changes', desktopHeader)).status, 401);
  assert.equal((await f.request('/session-index/changes', localHeader)).status, 401);
  assert.equal((await f.request('/devices/heartbeat', desktopHeader, {})).status, 401);
  assert.equal((await f.request('/devices/heartbeat', mobileHeader, {})).status, 200);
  assert.equal((await f.request('/devices/pair', {}, {
    code: pending.code, name: 'Second phone', platform: 'Android',
  })).status, 200);
  const remaining = (await f.request('/team/roster', mobileHeader)).data.devices;
  assert.deepEqual(remaining.map(({ name }) => name), ['Phone', 'Second phone']);
  assert.equal((await f.request('/session-index/changes', mobileHeader)).data.changes[0].record.id, index.id);
});

test('public pairing attempts share one source limit regardless of supplied board or device headers', async (t) => {
  const f = await fixture(t);
  for (let count = 0; count < 12; count += 1) {
    const response = await f.request('/devices/pair', {
      'x-team-token': 'arbitrary-' + count,
      'x-team-device-token': 'arbitrary-' + count,
    }, { code: 'invalid' });
    assert.equal(response.status, 401);
  }
  const response = await f.request('/devices/pair', {}, { code: 'invalid' });
  assert.equal(response.status, 429);
});
