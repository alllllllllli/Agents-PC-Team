import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { startAgentsPcTeamService } from '../src/agents_pc_team_service.js';

const root = await mkdtemp(path.join(os.tmpdir(), 'agents-pc-team-smoke-'));
const dataDirectory = path.join(root, 'source');
const restoredDirectory = path.join(root, 'restored');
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
const ownerHeaders = { 'x-team-token': boardToken };
const start = (directory) => startAgentsPcTeamService({
  AGENTS_PC_TEAM_BOARD_TOKEN: boardToken,
  AGENTS_PC_TEAM_DEVICE_CREDENTIALS: JSON.stringify(credentials),
  AGENTS_PC_TEAM_OWNER_ACCOUNT_ID: 'smoke-account',
  AGENTS_PC_TEAM_DATA_DIR: directory,
}, { port: 0, host: '127.0.0.1' });

async function request(route, { headers = ownerHeaders, body, status = 200 } = {}) {
  const response = await fetch(`http://127.0.0.1:${service.port}${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  assert.equal(response.status, status, `${route}: ${JSON.stringify(result)}`);
  return result;
}

async function pair(name, platform) {
  const { code } = await request('/devices/pair-code', { body: {} });
  return request('/devices/pair', { headers: {}, body: { code, name, platform } });
}

try {
  service = await start(dataDirectory);
  const health = await request('/health', { headers: {} });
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
  const synced = await request('/session-index/sync', {
    headers: { 'x-team-device-token': windowsToken },
    body: batch,
  });
  assert.equal(synced.batch_id, batch.batch_id);
  assert.equal(synced.device_sequence, batch.device_sequence);
  assert.equal(synced.account_id, 'smoke-account');
  assert.equal(synced.device_id, 'windows-smoke');

  const androidChanges = await request('/session-index/changes', {
    headers: { 'x-team-device-token': androidToken },
  });
  assert.equal(androidChanges.account_id, 'smoke-account');
  assert.equal(androidChanges.changes.length, 1);
  assert.equal(androidChanges.changes[0].record.device_id, 'windows-smoke');
  assert.equal(androidChanges.changes[0].record.source_session_id, 'session-smoke-1');

  const isolatedChanges = await request('/session-index/changes', {
    headers: { 'x-team-device-token': otherAccountToken },
  });
  assert.equal(isolatedChanges.account_id, 'isolated-account');
  assert.deepEqual(isolatedChanges.changes, [], 'session indexes must not cross account boundaries');

  console.log('Local product service smoke test passed: health, device auth, sync, cross-device pull, and account isolation.');

  const member = await pair('Recovery member', 'windows');
  const phone = await pair('Recovery phone', 'android');
  const memberHeaders = { 'x-team-device-token': member.token };
  const phoneHeaders = { 'x-team-device-token': phone.token };
  const intake = { request_id: 'recovery-request', message: 'Calculate 6 times 7.' };
  const reply = { request_id: intake.request_id, message: 'The result is 42.' };
  await request('/customer/requests', { headers: phoneHeaders, body: intake });
  await request('/team/agents/upsert', { body: { agent_id: 'lead', name: 'Lead', role: 'lead' } });
  await request('/team/agents/upsert', { body: {
    agent_id: 'member', name: 'Member', role: 'member', parent_agent_id: 'lead', device_id: member.device_id,
  } });
  const { assignment } = await request('/team/requests/assign', { body: {
    customer_request_id: intake.request_id, request_id: 'recovery-assignment',
    agent_id: 'member', runtime: 'codex', title: 'Arithmetic',
    brief: intake.message, acceptance: 'Evidence contains 42.',
  } });
  const taskId = assignment.task_id;
  const { attempt } = await request('/worker/tasks/claim', { headers: memberHeaders, body: { task_id: taskId } });
  const evidence = '6 * 7 = 42';
  const { assignment: submitted } = await request('/worker/tasks/submit', { headers: memberHeaders, body: {
    task_id: taskId, attempt, outcome: 'pass', evidence,
  } });
  await request('/team/tasks/review', { body: {
    task_id: taskId, decision: 'accept', evidence_id: submitted.evidence_id,
  } });
  await request('/team/requests/relay', { body: reply });
  const revoked = await pair('Revoked before backup', 'windows');
  await request('/devices/revoke', { body: { device_id: revoked.device_id } });

  await service.close();
  service = undefined;
  await cp(dataDirectory, restoredDirectory, { recursive: true, force: false, errorOnExist: true });
  service = await start(restoredDirectory);

  const heartbeat = await request('/devices/heartbeat', { headers: phoneHeaders, body: {} });
  assert.equal(heartbeat.device_id, phone.device_id);
  await request('/devices/heartbeat', {
    headers: { 'x-team-device-token': revoked.token }, body: {}, status: 401,
  });
  const restoredIndex = await request('/session-index/changes', { headers: phoneHeaders });
  assert.deepEqual(restoredIndex, androidChanges);
  const restoredTask = await request(`/team/tasks/detail?task_id=${encodeURIComponent(taskId)}`);
  assert.equal(restoredTask.assignment.state, 'accepted');
  assert.equal(restoredTask.evidence.content, evidence);
  const restoredRequest = await request(`/customer/requests/detail?request_id=${intake.request_id}`, { headers: phoneHeaders });
  assert.equal(restoredRequest.request.status, 'completed');
  assert.equal(restoredRequest.request.result, reply.message);
  console.log('Offline recovery smoke test passed: paired credentials, revocation, session index, accepted evidence, and customer reply.');
} finally {
  if (service) await service.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
