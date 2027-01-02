import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { startAgentsPcTeamService } from '../../coordination/src/agents_pc_team_service.js';

assert.equal(process.argv.length, 3, 'Usage: node services/coordination-rust/tests/migration.mjs <Rust executable>');
const executable = path.resolve(process.argv[2]);
const repository = fileURLToPath(new URL('../../../', import.meta.url));
const build = path.join(repository, 'build', 'coordination-rust-tests');
await mkdir(build, { recursive: true });
const buildDirectory = await realpath(build);
const root = await mkdtemp(path.join(buildDirectory, 'migration-'));

const account = 'migration-owner';
const ownerToken = randomBytes(32).toString('hex');
const ownerHeaders = { 'x-team-token': ownerToken };
const original = path.join(root, 'node-original');
const backup = path.join(root, 'node-backup');
const destination = path.join(root, 'rust');
const coordination = path.join(backup, 'coordination');
const cleanEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !key.toUpperCase().startsWith('AGENTS_PC_TEAM_') && !key.toUpperCase().startsWith('DSH_TEAM_')));
let origin;
let node;
let rust;

async function startNode(directory) {
  node = await startAgentsPcTeamService({
    AGENTS_PC_TEAM_DATA_DIR: directory,
    AGENTS_PC_TEAM_OWNER_ACCOUNT_ID: account,
    AGENTS_PC_TEAM_BOARD_TOKEN: ownerToken,
  }, { port: 0, auditDir: path.join(directory, 'coordination', 'audit') });
  origin = `http://127.0.0.1:${node.port}`;
}

async function startRust() {
  rust = spawn(executable, [], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...cleanEnvironment,
      AGENTS_PC_TEAM_PORT: '0',
      AGENTS_PC_TEAM_DATA_DIR: destination,
      AGENTS_PC_TEAM_OWNER_ACCOUNT_ID: account,
      AGENTS_PC_TEAM_BOARD_TOKEN: ownerToken,
    },
  });
  let output = '';
  let error;
  rust.on('error', (cause) => { error = cause; });
  for (const stream of [rust.stdout, rust.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => { output += chunk; });
  }
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline && rust.exitCode === null && !error) {
    const host = output.match(/listening at (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (host) {
      origin = host;
      assert.equal((await request('/health')).implementation, 'rust-preview');
      return;
    }
    await delay(50);
  }
  throw new Error(`Rust startup failed: ${error?.message ?? output}`);
}

async function stopRust() {
  if (!rust?.pid || rust.exitCode !== null || rust.signalCode !== null) return;
  const done = once(rust, 'exit', { signal: AbortSignal.timeout(10000) });
  rust.kill();
  await done;
}

async function request(route, { headers = ownerHeaders, body, status = 200 } = {}) {
  const response = await fetch(`${origin}${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  }).catch((cause) => { throw new Error(`Request failed for ${route} at ${origin}`, { cause }); });
  const payload = await response.json();
  assert.equal(response.status, status, `${route}: ${payload.error?.message ?? ''}`);
  return payload;
}

async function pair(name, platform) {
  const { code } = await request('/devices/pair-code', { body: {} });
  return request('/devices/pair', { headers: {}, body: { code, name, platform } });
}

async function capture(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push([entry.name, await capture(absolute)]);
    else files.push([entry.name, await readFile(absolute)]);
  }
  return new Map(files);
}

function migrate(from, to, status = 0) {
  const result = spawnSync(executable, ['migrate-node', from, to], {
    cwd: root, windowsHide: true, encoding: 'utf8', timeout: 15000, env: cleanEnvironment,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, status, result.stderr || result.stdout);
  return result;
}

try {
  await startNode(original);
  const customer = await pair('Customer test device', 'android');
  const worker = await pair('Worker test device', 'windows');
  const secondWorker = await pair('Second test worker', 'windows');
  const revoked = await pair('Revoked test device', 'windows');
  const customerHeaders = { 'x-team-device-token': customer.token };
  const workerHeaders = { 'x-team-device-token': worker.token };
  const revokedHeaders = { 'x-team-device-token': revoked.token };
  await request('/devices/revoke', { body: { device_id: revoked.device_id } });
  await request('/team/agents/upsert', { body: { agent_id: 'lead', name: 'Lead', role: 'lead' } });
  await request('/team/agents/upsert', { body: {
    agent_id: 'worker', name: 'Worker', role: 'member', parent_agent_id: 'lead', device_id: worker.device_id,
  } });
  await request('/team/agents/upsert', { body: {
    agent_id: 'second-worker', name: 'Second worker', role: 'member', parent_agent_id: 'lead',
    device_id: secondWorker.device_id,
  } });
  await request('/session-index/sync', { headers: workerHeaders, body: {
    batch_id: 'node-before-migration', device_sequence: 1, sessions: [{
      id: `${worker.device_id}/codex/old-session`, account_id: account, device_id: worker.device_id,
      source: 'codex', source_session_id: 'old-session', index_revision: 'old-revision',
      index_size_bytes: 50, source_updated_at: 1700000000000,
    }],
  } });
  const indexesRoute = '/session-index/changes?cursor=0';
  const oldIndexes = await request(indexesRoute, { headers: customerHeaders });

  async function assign(requestId) {
    await request('/customer/requests', { headers: customerHeaders, body: {
      request_id: requestId, message: 'Calculate 8 times 9.',
    } });
    const { assignment } = await request('/team/requests/assign', { body: {
      request_id: `assign-${requestId}`, customer_request_id: requestId, agent_id: 'worker',
      runtime: 'codex', title: 'Arithmetic', brief: 'Calculate 8 times 9.', acceptance: 'Evidence contains 72.',
    } });
    const claim = await request('/worker/tasks/claim', { headers: workerHeaders, body: { task_id: assignment.task_id } });
    return { task_id: assignment.task_id, attempt: claim.attempt };
  }

  const finished = await assign('completed');
  const evidence = '8 * 9 = 72';
  const { assignment: submitted } = await request('/worker/tasks/submit', { headers: workerHeaders, body: {
    ...finished, outcome: 'pass', evidence,
  } });
  await request('/team/tasks/review', { body: {
    task_id: finished.task_id, decision: 'accept', evidence_id: submitted.evidence_id,
  } });
  await request('/team/requests/relay', { body: { request_id: 'completed', message: 'The result is 72.' } });
  const detail = `/team/tasks/detail?${new URLSearchParams({ task_id: finished.task_id })}`;
  const customerDetail = '/customer/requests/detail?request_id=completed';
  const previousReply = await request(customerDetail, { headers: customerHeaders });
  await request('/customer/requests', { headers: customerHeaders, body: {
    request_id: 'existing-plan', message: 'Calculate and verify the result.', collaboration_mode: 'swarm',
  } });
  const plan = {
    customer_request_id: 'existing-plan',
    tasks: [
      { id: 'calculate', agent_id: 'worker', expected_device_id: worker.device_id, depends_on: [] },
      {
        id: 'verify', agent_id: 'second-worker', expected_device_id: secondWorker.device_id,
        depends_on: ['calculate'],
      },
    ].map((item) => ({
      ...item, runtime: 'codex', title: item.id, brief: 'Calculate and verify 8 times 9.',
      acceptance: 'Evidence contains 72.',
    })),
  };
  const planned = (await request('/team/requests/plan', { body: plan })).request;
  const running = await assign('running');
  await node.close();
  node = undefined;
  await cp(original, backup, { recursive: true });

  // An interrupted copy must be rejected without changing or publishing either tree.
  const wal = path.join(coordination, 'team.db-wal');
  await writeFile(wal, '', { flag: 'wx' });
  const interrupted = await capture(backup);
  assert.match(migrate(backup, destination, 1).stderr, /team\.db-wal/);
  assert.deepEqual(await capture(backup), interrupted);
  assert.equal((await readdir(root)).includes(path.basename(destination)), false);
  await rm(wal);
  const backupFiles = await capture(backup);
  const newer = path.join(root, 'newer-schema-backup');
  await cp(backup, newer, { recursive: true });
  const newerWorkflow = new DatabaseSync(path.join(newer, 'coordination', 'team.db'));
  try {
    newerWorkflow.exec("UPDATE meta SET value = '99' WHERE key = 'schema_version'");
  } finally {
    newerWorkflow.close();
  }
  assert.match(migrate(newer, destination, 1).stderr, /schema \(version 5\)/);
  assert.equal((await readdir(root)).includes(path.basename(destination)), false);
  const memoryBackup = path.join(root, 'memory-backup');
  await cp(backup, memoryBackup, { recursive: true });
  const memoryWorkflow = new DatabaseSync(path.join(memoryBackup, 'coordination', 'team.db'));
  try {
    memoryWorkflow.prepare('INSERT INTO product_task_memory (task_id, uri) VALUES (?, ?)')
      .run(running.task_id, 'viking://resources/projects/agents-pc-team/example.md');
  } finally {
    memoryWorkflow.close();
  }
  assert.match(migrate(memoryBackup, destination, 1).stderr, /Finish tasks using OpenViking/);
  assert.equal((await readdir(root)).includes(path.basename(destination)), false);
  assert.match(migrate(backup, destination).stdout, /AGENTS_PC_TEAM_OWNER_ACCOUNT_ID=migration-owner/);
  assert.deepEqual(await capture(backup), backupFiles);
  assert.match(migrate(backup, destination, 1).stderr, /must be new/);
  const migratedFiles = await capture(path.join(destination, 'coordination'));
  assert.equal(migratedFiles.has('rust-workflow.sqlite'), true);
  assert.equal(migratedFiles.has('team.db'), false);
  assert.deepEqual(migratedFiles.get('audit'), backupFiles.get('coordination').get('audit'));

  await startRust();
  const roster = await request('/team/roster', { headers: customerHeaders });
  assert.ok(roster.agents.some((agent) => agent.agent_id === 'worker' && agent.device_id === worker.device_id));
  await request('/devices/heartbeat', { headers: revokedHeaders, body: {}, status: 401 });
  assert.deepEqual(await request(indexesRoute, { headers: customerHeaders }), oldIndexes);
  assert.deepEqual(await request(customerDetail, { headers: customerHeaders }), previousReply);
  const replayedPlan = (await request('/team/requests/plan', { body: plan })).request;
  assert.deepEqual(replayedPlan.task_ids, planned.task_ids);
  assert.equal(replayedPlan.collaboration_mode, 'swarm');
  const dependentTask = await request(`/team/tasks/detail?${new URLSearchParams({ task_id: planned.task_ids[1] })}`);
  assert.deepEqual(dependentTask.assignment.task.blockedBy, [planned.task_ids[0]]);
  const migratedDetail = await request(detail);
  assert.equal(migratedDetail.assignment.state, 'accepted');
  assert.equal(migratedDetail.evidence.content, evidence);
  await request('/worker/tasks/claim', { headers: workerHeaders, body: { task_id: running.task_id }, status: 409 });
  assert.ok((await request('/worker/tasks/heartbeat', { headers: workerHeaders, body: running })).lease_ms > 0);
  const rustOnlyEvidence = 'Result written only after the preview migration.';
  await request('/worker/tasks/submit', { headers: workerHeaders, body: { ...running, outcome: 'pass', evidence: rustOnlyEvidence } });
  await stopRust();
  assert.deepEqual(await capture(backup), backupFiles);

  // Restart the unchanged Node data to verify rollback preserves the pre-import state.
  await startNode(original);
  assert.deepEqual(await request(customerDetail, { headers: customerHeaders }), previousReply);
  const previousTask = await request(`/team/tasks/detail?${new URLSearchParams({ task_id: running.task_id })}`);
  assert.equal(previousTask.assignment.state, 'running');
  assert.equal(previousTask.evidence, null);
  console.log('Node to Rust migration and rollback passed: pairing, revocation, sessions, plan replay, reply, evidence and active lease.');
} finally {
  await stopRust();
  await node?.close();
  const created = await realpath(root);
  assert.equal(path.dirname(created), buildDirectory, 'Unexpected migration test directory');
  await rm(created, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
