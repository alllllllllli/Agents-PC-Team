import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../../../', import.meta.url));
const [mode, executablePath] = process.argv.slice(2);
assert.ok(
  (mode === '--node' && executablePath === undefined)
    || (['--bun', '--rust', '--reject-legacy'].includes(mode) && executablePath),
  'Usage: node services/coordination-rust/tests/acceptance.mjs --node | --bun <bun-executable> | --rust <rust-executable> | --reject-legacy <rust-executable>',
);

const buildDirectory = path.join(repository, 'build', 'coordination-rust-tests');
await mkdir(buildDirectory, { recursive: true });
const workDirectory = await realpath(buildDirectory);
const root = await mkdtemp(path.join(workDirectory, 'acceptance-'));
const source = path.join(root, 'source');
const backup = path.join(root, 'backup');
const accountId = 'acceptance-owner';
const ownerToken = randomBytes(32).toString('hex');
const ownerHeaders = { 'x-team-token': ownerToken };
let service;

async function availablePort() {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve, reject) => {
    listener.close((error) => { if (error) reject(error); else resolve(); });
  });
  return port;
}

async function startService(implementation, directory) {
  assert.equal(service, undefined);
  const jsService = path.join(repository, 'services/coordination/src/agents_pc_team_service.js');
  const command = implementation === 'node' ? process.execPath : path.resolve(executablePath);
  const args = {
    bun: ['--no-env-file', '--no-install', jsService],
    node: [jsService],
    rust: [],
  }[implementation];
  const port = await availablePort();
  // Inherit executable/tool search paths, but discard live project configuration.
  const cleanEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.toUpperCase().startsWith('AGENTS_PC_TEAM_') && !key.toUpperCase().startsWith('DSH_TEAM_')));
  const child = spawn(command, args, {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...cleanEnvironment,
      AGENTS_PC_TEAM_HOST: '127.0.0.1',
      AGENTS_PC_TEAM_PORT: String(port),
      AGENTS_PC_TEAM_DATA_DIR: directory,
      AGENTS_PC_TEAM_OWNER_ACCOUNT_ID: accountId,
      AGENTS_PC_TEAM_BOARD_TOKEN: ownerToken,
    },
  });
  let output = '';
  let spawnError;
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => { output = (output + chunk).slice(-8192); });
  }
  child.on('error', (error) => { spawnError = error; });
  service = { child, implementation, origin: `http://127.0.0.1:${port}` };
  const deadline = Date.now() + 10000;
  let lastProbe;
  while (!spawnError && child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    try {
      const response = await fetch(`${service.origin}/health`, { signal: AbortSignal.timeout(500) });
      const health = await response.json();
      const validImplementation = implementation === 'rust'
        ? health.implementation === 'rust-preview'
        : health.implementation === undefined;
      if (response.ok && health.ok === true && health.service === 'Agents-PC Team coordination'
          && validImplementation && health.listen_port === port) return;
      lastProbe = `Unexpected health response (HTTP ${response.status}).`;
    } catch (error) {
      lastProbe = error.cause?.code ?? error.message;
    }
    await delay(100);
  }
  const failure = spawnError?.message ?? [
    child.exitCode === null ? null : `Exit code ${child.exitCode}.`,
    child.signalCode === null ? null : `Signal ${child.signalCode}.`,
    lastProbe,
    output.trim(),
  ].filter(Boolean).join(' ');
  throw new Error(`${implementation} service failed to start: ${failure}`);
}

async function killService() {
  if (!service) return;
  const { child, implementation } = service;
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit', { signal: AbortSignal.timeout(15000) });
    child.kill('SIGKILL');
    try {
      await exited;
    } catch (error) {
      throw new Error(`Could not stop the ${implementation} service (PID ${child.pid})`, { cause: error });
    }
  }
  service = undefined;
}

async function request(route, { headers = ownerHeaders, body, rawBody, status = 200, origin = service.origin } = {}) {
  const payload = rawBody ?? (body === undefined ? undefined : JSON.stringify(body));
  const response = await fetch(`${origin}${route}`, {
    method: payload === undefined ? 'GET' : 'POST',
    headers: payload === undefined ? headers : { ...headers, 'content-type': 'application/json' },
    body: payload,
    signal: AbortSignal.timeout(3000),
  });
  const result = await response.json();
  assert.equal(response.status, status, `${route}: ${result.error?.code ?? ''} ${result.error?.message ?? ''}`);
  assert.equal(result.ok, status === 200, `${route}: response envelope`);
  return result;
}

async function checkRouting() {
  const health = await request('/health/', { headers: {} });
  assert.equal(health.service, 'Agents-PC Team coordination');
  const missing = await request('/unknown-coordination-route', { headers: {}, rawBody: '{', status: 404 });
  assert.equal(missing.error.code, 'NO_ROUTE');
  assert.equal(missing.error.detail, null);
  assert.equal(missing.error.retryable, false);
  assert.ok(typeof missing.error.message === 'string' && missing.error.message.length > 0);

  const deniedPairingCode = await request('/devices/pair-code', { headers: {}, rawBody: '{', status: 401 });
  assert.equal(deniedPairingCode.error.code, 'UNAUTHORIZED');
  const malformedPairingCode = await request('/devices/pair-code', { rawBody: '{', status: 400 });
  assert.equal(malformedPairingCode.error.code, 'INVALID_JSON');
  const deniedAnswer = await request('/customer/requests/answer', { rawBody: '{', status: 401 });
  assert.equal(deniedAnswer.error.code, 'UNAUTHORIZED');
}

async function dispatchThenDropResponse(body) {
  const route = '/team/requests/assign';
  const committed = Promise.withResolvers();
  const relay = createHttpServer(async (incoming, outgoing) => {
    try {
      assert.equal(incoming.method, 'POST');
      assert.equal(incoming.url, route);
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const assignment = await request(route, {
        headers: { 'x-team-token': incoming.headers['x-team-token'] },
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      });
      // Observe the durable assignment upstream. Leave the caller waiting for its response.
      committed.resolve(assignment);
    } catch (error) {
      committed.reject(error);
      outgoing.destroy();
    }
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  try {
    const origin = `http://127.0.0.1:${relay.address().port}`;
    const clientRequest = request(route, { body, origin }).then(
      () => true,
      () => false,
    );
    let deadline;
    try {
      const assignment = await Promise.race([
        committed.promise,
        new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('Dispatch timed out')), 5000); }),
      ]);
      await killService();
      relay.closeAllConnections();
      assert.equal(await clientRequest, false, 'Caller unexpectedly received an assignment response');
      return assignment;
    } finally {
      clearTimeout(deadline);
    }
  } finally {
    await new Promise((resolve) => {
      relay.close(resolve);
      relay.closeAllConnections();
    });
  }
}

const deviceHeaders = ({ token }) => ({ 'x-team-device-token': token });
const taskDetail = (taskId) => request(`/team/tasks/detail?${new URLSearchParams({ task_id: taskId })}`);
const customerDetail = (requestId, phone) => request(`/customer/requests/detail?${
  new URLSearchParams({ request_id: requestId })}`, { headers: deviceHeaders(phone) });

async function pair(name, platform) {
  const beforeIssue = Date.now();
  const { account_id: pairedAccount, code, expires_at: expiresAt } = await request('/devices/pair-code', {
    body: {},
  });
  assert.equal(pairedAccount, accountId);
  assert.ok(Number.isSafeInteger(expiresAt));
  assert.ok(expiresAt >= beforeIssue + 600_000 && expiresAt <= Date.now() + 600_000);
  assert.match(code, /^[A-Za-z0-9_-]{22}$/);
  const body = { code, name, platform };
  const device = await request('/devices/pair', { headers: {}, body });
  assert.equal(device.account_id, accountId);
  assert.ok(typeof device.device_id === 'string' && device.device_id.length > 0);
  assert.match(device.token, /^[A-Za-z0-9_-]{43}$/);
  const reused = await request('/devices/pair', { headers: {}, body, status: 401 });
  assert.equal(reused.error.code, 'UNAUTHORIZED');
  return device;
}

async function assertDeviceRestored(device, name) {
  const headers = deviceHeaders(device);
  const heartbeat = await request('/devices/heartbeat', { headers, body: {} });
  assert.equal(heartbeat.device_id, device.device_id);
  const roster = await request('/team/roster', { headers });
  const identity = roster.devices.find(({ device_id }) => device_id === device.device_id);
  assert.ok(identity, `Restored roster is missing ${name}`);
  assert.equal(identity.name, name);
  assert.equal(identity.presence, 'online');
}

async function checkClarification(intake, phone) {
  const headers = deviceHeaders(phone);
  const clarification = {
    request_id: intake.request_id,
    clarification_id: 'answer-format',
    question: 'What format should the answer use?',
  };
  const { question, ...answerIdentity } = clarification;
  const body = { ...answerIdentity, answer: 'Use a decimal integer.' };
  const nonOwner = await request('/team/requests/clarify', { headers, body: clarification, status: 401 });
  assert.equal(nonOwner.error.code, 'UNAUTHORIZED');
  const { request: asked } = await request('/team/requests/clarify', { body: clarification });
  assert.equal(asked.status, 'needs_clarification');
  const { request: pending } = await customerDetail(intake.request_id, phone);
  assert.equal(pending.request_id, intake.request_id);
  assert.equal(pending.status, asked.status);
  assert.deepEqual(pending.clarifications, asked.clarifications);
  const [round] = pending.clarifications;
  assert.deepEqual(round, {
    clarification_id: clarification.clarification_id,
    question,
    asked_at: round.asked_at,
    answer: null,
    answered_at: null,
  });
  assert.ok(Number.isSafeInteger(round.asked_at) && round.asked_at > 0);

  const noDevice = await request('/customer/requests/answer', { body, status: 401 });
  assert.equal(noDevice.error.code, 'UNAUTHORIZED');
  const missing = await request('/customer/requests/answer', {
    headers, body: { ...body, clarification_id: 'missing' }, status: 404,
  });
  assert.equal(missing.error.code, 'REQUEST_NOT_FOUND');
  const answered = await request('/customer/requests/answer', { headers, body });
  assert.equal(answered.request.request_id, intake.request_id);
  assert.equal(answered.request.status, 'received');
  const [{ answered_at: answeredAt }] = answered.request.clarifications;
  assert.ok(Number.isSafeInteger(answeredAt) && answeredAt >= round.asked_at);
  assert.deepEqual(answered.request.clarifications, [{ ...round, answer: body.answer, answered_at: answeredAt }]);
  assert.deepEqual(await request('/customer/requests/answer', { headers, body }), answered);
  const conflict = await request('/customer/requests/answer', {
    headers, body: { ...body, answer: 'Use a fraction.' }, status: 409,
  });
  assert.equal(conflict.error.code, 'CONFLICT');
  assert.equal(conflict.error.retryable, true);
  assert.deepEqual(await customerDetail(intake.request_id, phone), answered);
  return answered.request.clarifications;
}

function sessionBatch(device, source, sourceSessionId) {
  return {
    batch_id: `batch-${source}`,
    device_sequence: 1,
    sessions: [{
      id: `${device.device_id}/${source}/${sourceSessionId}`,
      account_id: accountId,
      device_id: device.device_id,
      source,
      source_session_id: sourceSessionId,
      index_revision: '120:1700000000123',
      index_size_bytes: 120,
      source_updated_at: 1700000000123,
    }],
  };
}

async function checkSessionSync(desktop, phone) {
  const desktopHeaders = deviceHeaders(desktop);
  const phoneHeaders = deviceHeaders(phone);
  const windowsBatch = sessionBatch(desktop, 'codex', 'windows-session');
  const androidBatch = sessionBatch(phone, 'eta', 'android-session');
  const denied = await request('/session-index/sync', {
    headers: phoneHeaders, body: windowsBatch, status: 401,
  });
  assert.equal(denied.error.code, 'UNAUTHORIZED');
  const disallowedFields = await request('/session-index/sync', {
    headers: desktopHeaders,
    body: { ...windowsBatch, sessions: [{ ...windowsBatch.sessions[0], title: 'Local-only title' }] },
    status: 400,
  });
  assert.equal(disallowedFields.error.code, 'INVALID_INPUT');
  const windowsSync = await request('/session-index/sync', { headers: desktopHeaders, body: windowsBatch });
  assert.deepEqual(windowsSync, {
    ok: true,
    account_id: accountId,
    device_id: desktop.device_id,
    batch_id: windowsBatch.batch_id,
    device_sequence: windowsBatch.device_sequence,
    accepted_records: 1,
    changed_records: 1,
    cursor: 1,
    replayed: false,
  });
  const replayedSync = await request('/session-index/sync', { headers: desktopHeaders, body: windowsBatch });
  assert.deepEqual(replayedSync, { ...windowsSync, replayed: true });
  const staleSequence = await request('/session-index/sync', {
    headers: desktopHeaders, body: { ...windowsBatch, batch_id: 'other-batch' }, status: 409,
  });
  assert.equal(staleSequence.error.code, 'REVISION_CONFLICT');
  assert.equal(staleSequence.error.retryable, true);
  const androidSync = await request('/session-index/sync', { headers: phoneHeaders, body: androidBatch });
  assert.equal(androidSync.changed_records, 1);
  assert.equal(androidSync.cursor, 2);

  const firstPage = await request('/session-index/changes?cursor=0&limit=1', { headers: phoneHeaders });
  assert.equal(firstPage.account_id, accountId);
  assert.equal(firstPage.has_more, true);
  assert.equal(firstPage.cursor, 1);
  assert.equal(firstPage.high_watermark, 2);
  assert.equal(firstPage.changes.length, 1);
  const [firstChange] = firstPage.changes;
  assert.ok(Number.isSafeInteger(firstChange.record.synced_at) && firstChange.record.synced_at > 0);
  assert.deepEqual(firstChange, {
    cursor: 1,
    record: { ...windowsBatch.sessions[0], synced_at: firstChange.record.synced_at, deleted: false },
  });
  const secondPage = await request('/session-index/changes?cursor=1&limit=1', { headers: desktopHeaders });
  assert.equal(secondPage.has_more, false);
  assert.equal(secondPage.cursor, 2);
  assert.equal(secondPage.changes.length, 1);
  assert.equal(secondPage.changes[0].record.id, androidBatch.sessions[0].id);

  const deletion = {
    batch_id: 'delete-android-session',
    device_sequence: 2,
    sessions: [{ ...androidBatch.sessions[0], deleted: true }],
  };
  await request('/session-index/sync', { headers: phoneHeaders, body: deletion });
  const deletedPage = await request('/session-index/changes?cursor=2', { headers: desktopHeaders });
  assert.equal(deletedPage.cursor, 3);
  assert.equal(deletedPage.changes.length, 1);
  assert.equal(deletedPage.changes[0].record.id, androidBatch.sessions[0].id);
  assert.equal(deletedPage.changes[0].record.deleted, true);
  const futureCursor = await request('/session-index/changes?cursor=4', { headers: desktopHeaders, status: 409 });
  assert.equal(futureCursor.error.code, 'REVISION_CONFLICT');
  return request('/session-index/changes?cursor=0', { headers: phoneHeaders });
}

async function checkCustomerHistory(desktop, phone, oldest) {
  const written = [];
  for (let index = 1; index <= 31; index += 1) {
    const body = { request_id: `history-${index}`, message: `History request ${index}` };
    const { request: created } = await request('/customer/requests', { headers: deviceHeaders(phone), body });
    written.unshift(created.request_id);
  }

  const headers = deviceHeaders(desktop);
  const latest = await request('/customer/requests', { headers });
  assert.deepEqual(latest.requests.map(({ request_id }) => request_id), written.slice(0, 30));
  assert.ok(Number.isSafeInteger(latest.next_cursor) && latest.next_cursor > 0);

  const older = await request(`/customer/requests?cursor=${latest.next_cursor}`, { headers });
  assert.equal(older.requests[0].request_id, written[30]);
  assert.deepEqual(older.requests.at(-1), oldest);
  assert.equal(older.next_cursor, null);
  const ids = [...latest.requests, ...older.requests].map(({ request_id }) => request_id);
  assert.equal(new Set(ids).size, ids.length);
  const invalid = await request('/customer/requests?cursor=0', { headers, status: 400 });
  assert.equal(invalid.error.code, 'INVALID_FIELD');
}

async function checkSwarm(phone, worker, secondWorker) {
  const phoneHeaders = deviceHeaders(phone);
  const firstHeaders = deviceHeaders(worker);
  const secondHeaders = deviceHeaders(secondWorker);
  const intake = {
    request_id: 'swarm-acceptance',
    message: 'Compare two independent calculations.',
    collaboration_mode: 'swarm',
  };
  const { request: created } = await request('/customer/requests', { headers: phoneHeaders, body: intake });
  assert.equal(created.collaboration_mode, 'swarm');
  const plan = {
    customer_request_id: intake.request_id,
    tasks: [
      { id: 'first', agent_id: 'worker', expected_device_id: worker.device_id },
      { id: 'second', agent_id: 'second-worker', expected_device_id: secondWorker.device_id },
    ].map((task) => ({
      ...task, runtime: 'codex', title: 'Arithmetic', brief: intake.message, acceptance: 'Evidence contains 42.',
    })),
  };
  const { request: planned } = await request('/team/requests/plan', { body: plan });
  const [firstTask, secondTask] = planned.task_ids;
  assert.ok(firstTask && secondTask);
  assert.deepEqual((await request('/team/requests/plan', { body: plan })).request.task_ids, planned.task_ids);
  const firstClaim = await request('/worker/tasks/claim', { headers: firstHeaders, body: { task_id: firstTask } });
  const firstAction = { task_id: firstTask, attempt: firstClaim.attempt };
  const inbox = await request('/worker/tasks/inbox', { headers: firstHeaders, body: firstAction });
  assert.deepEqual(inbox.peers.map(({ task_id }) => task_id), [secondTask]);

  const message = { ...firstAction, to_task_id: secondTask, message_id: 'compare', message: 'My result is 42.' };
  const sent = await request('/worker/tasks/message', { headers: firstHeaders, body: message });
  assert.deepEqual(await request('/worker/tasks/message', { headers: firstHeaders, body: message }), sent);
  await request('/worker/tasks/message', {
    headers: firstHeaders, body: { ...message, message: 'Different result.' }, status: 409,
  });
  const secondClaim = await request('/worker/tasks/claim', { headers: secondHeaders, body: { task_id: secondTask } });
  const secondAction = { task_id: secondTask, attempt: secondClaim.attempt };
  await request('/worker/tasks/inbox', { headers: firstHeaders, body: secondAction, status: 401 });
  const received = await request('/worker/tasks/inbox', { headers: secondHeaders, body: secondAction });
  assert.deepEqual(received.messages, [{
    id: sent.id, from_task_id: firstTask, from_agent_id: 'worker', message: message.message,
  }]);

  for (const [headers, action] of [[firstHeaders, firstAction], [secondHeaders, secondAction]]) {
    const { assignment } = await request('/worker/tasks/submit', { headers, body: {
      ...action, outcome: 'pass', evidence: '6 * 7 = 42',
    } });
    await request('/team/tasks/review', { body: {
      task_id: action.task_id, decision: 'accept', evidence_id: assignment.evidence_id,
    } });
  }
  const reply = { request_id: intake.request_id, message: 'Both workers found 42.' };
  await request('/team/requests/relay', { body: reply });
  assert.equal((await customerDetail(reply.request_id, phone)).request.result, reply.message);
}

async function readCoordinationFiles(directory) {
  const coordinationDirectory = path.join(directory, 'coordination');
  const files = await readdir(coordinationDirectory, { withFileTypes: true });
  return new Map(await Promise.all(files.filter((file) => file.isFile()).map(async ({ name }) =>
    [name, await readFile(path.join(coordinationDirectory, name))])));
}

try {
  const initialImplementation = mode === '--reject-legacy' ? 'node' : mode.slice(2);
  await startService(initialImplementation, source);

  await checkRouting();
  const desktop = await pair('Windows test client', 'windows');
  const phone = await pair('Android test client', 'android');
  const worker = await pair('Windows test worker', 'windows');
  const secondWorker = await pair('Second Windows test worker', 'windows');
  const revoked = await pair('Revoked test device', 'windows');
  await request('/devices/revoke', { body: { device_id: revoked.device_id } });
  const sessions = await checkSessionSync(desktop, phone);

  await request('/team/agents/upsert', { body: { agent_id: 'lead', name: 'Lead', role: 'lead' } });
  await request('/team/agents/upsert', { body: {
    agent_id: 'worker',
    name: 'Worker',
    role: 'member',
    parent_agent_id: 'lead',
    device_id: worker.device_id,
  } });
  await request('/team/agents/upsert', { body: {
    agent_id: 'second-worker',
    name: 'Second worker',
    role: 'member',
    parent_agent_id: 'lead',
    device_id: secondWorker.device_id,
  } });

  const phoneHeaders = deviceHeaders(phone);
  const workerHeaders = deviceHeaders(worker);
  const roster = await request('/team/roster', { headers: phoneHeaders });
  assert.equal(roster.account_id, accountId);
  const lead = roster.agents.find(({ agent_id }) => agent_id === 'lead');
  assert.equal(lead.role, 'lead');
  assert.equal(lead.device_id, null);
  assert.equal(lead.parent_agent_id, null);
  assert.equal(Object.hasOwn(lead, 'temporary'), false);
  assert.equal(roster.agents.find(({ agent_id }) => agent_id === 'worker').parent_agent_id, 'lead');
  const intake = { request_id: 'acceptance-request', message: 'Calculate 6 times 7.' };
  const invalidMode = await request('/customer/requests', {
    headers: phoneHeaders, body: { ...intake, collaboration_mode: 'invalid' }, status: 400,
  });
  assert.equal(invalidMode.error.code, 'INVALID_FIELD');
  await request('/customer/requests', {
    headers: phoneHeaders, body: { ...intake, collaboration_mode: { swarm: null } }, status: 400,
  });
  const submittedRequest = await request('/customer/requests', { headers: phoneHeaders, body: intake });
  const { created_at: createdAt } = submittedRequest.request;
  assert.ok(Number.isSafeInteger(createdAt) && createdAt > 0);
  assert.deepEqual(submittedRequest.request, {
    ...intake,
    collaboration_mode: 'captain',
    created_at: createdAt,
    status: 'received',
    result: null,
    relayed_at: null,
  });
  assert.deepEqual(await request('/customer/requests', { headers: phoneHeaders, body: intake }), submittedRequest);
  const recent = await request('/customer/requests', { headers: deviceHeaders(desktop) });
  assert.deepEqual(recent, { ok: true, requests: [submittedRequest.request], next_cursor: null });
  const duplicateRequest = await request('/customer/requests', {
    headers: phoneHeaders, body: { ...intake, message: 'Different request with the same ID.' }, status: 409,
  });
  assert.equal(duplicateRequest.error.code, 'CONFLICT');
  assert.equal(duplicateRequest.error.retryable, true);
  const clarifications = await checkClarification(intake, phone);
  const assignment = {
    request_id: 'acceptance-assignment',
    customer_request_id: intake.request_id,
    agent_id: 'worker',
    runtime: 'codex',
    title: 'Arithmetic',
    brief: intake.message,
    acceptance: 'Evidence contains 42.',
  };
  await request('/team/requests/assign', {
    body: { ...assignment, runtime: { codex: null } }, status: 400,
  });
  const assigned = await dispatchThenDropResponse(assignment);
  const taskId = assigned.assignment.task_id;
  assert.equal(assigned.assignment.device_id, worker.device_id);
  assert.equal(assigned.request.task_id, taskId);
  assert.equal(assigned.assignment.state, 'assigned');
  assert.equal(assigned.assignment.task.task_id, taskId);
  assert.equal(assigned.assignment.task.version, assigned.assignment.task.revision);
  assert.deepEqual(assigned.assignment.task.blockedBy, []);
  assert.equal(assigned.assignment.task.lease_until, null);
  assert.equal(assigned.assignment.evidence_id, null);
  assert.equal(Object.hasOwn(assigned.assignment, 'attempt'), false);
  assert.equal(Object.hasOwn(assigned.assignment, 'parent_task_id'), false);

  await startService(initialImplementation, source);
  await assertDeviceRestored(desktop, 'Windows test client');
  const concurrentRetries = await Promise.all([
    request('/team/requests/assign', { body: assignment }),
    request('/team/requests/assign', { body: assignment }),
  ]);
  for (const replay of concurrentRetries) assert.equal(replay.assignment.task_id, taskId);
  const { assignments } = await request('/worker/tasks', { headers: workerHeaders });
  assert.deepEqual(assignments.map(({ task_id }) => task_id), [taskId]);
  await request('/worker/tasks/claim', { headers: phoneHeaders, body: { task_id: taskId }, status: 401 });
  const claim = await request('/worker/tasks/claim', { headers: workerHeaders, body: { task_id: taskId } });
  assert.equal(claim.assignment.state, 'running');
  assert.ok(claim.attempt);
  assert.ok(Number.isSafeInteger(claim.lease_ms) && claim.lease_ms > 0);
  assert.ok(Number.isSafeInteger(claim.assignment.task.lease_until));
  assert.equal(claim.assignment.task.lease_owner, 'worker');
  assert.equal(Object.hasOwn(claim.assignment, 'attempt'), false);
  const action = { task_id: taskId, attempt: claim.attempt };
  await killService();
  await startService(initialImplementation, source);
  await request('/worker/tasks/claim', { headers: workerHeaders, body: { task_id: taskId }, status: 409 });
  assert.ok((await request('/worker/tasks/heartbeat', { headers: workerHeaders, body: action })).lease_ms > 0);
  await request('/worker/tasks/inbox', { headers: workerHeaders, body: action, status: 409 });
  const reply = { request_id: intake.request_id, message: 'The result is 42.' };
  await request('/team/requests/relay', { body: reply, status: 409 });
  const evidence = '6 * 7 = 42';
  const submission = { ...action, outcome: 'pass', evidence };
  await request('/worker/tasks/submit', {
    headers: workerHeaders, body: { ...submission, attempt: 'different-attempt' }, status: 409,
  });
  await request('/worker/tasks/submit', {
    headers: workerHeaders, body: { ...submission, outcome: { pass: null } }, status: 400,
  });
  const submitted = await request('/worker/tasks/submit', { headers: workerHeaders, body: submission });
  assert.equal(submitted.assignment.state, 'review');
  assert.ok(submitted.assignment.evidence_id);
  const reported = (await taskDetail(taskId)).evidence;
  assert.equal(reported.evidence_id, submitted.assignment.evidence_id);
  assert.equal(reported.task_id, taskId);
  assert.equal(reported.outcome, 'pass');
  assert.equal(reported.executed, 1);
  assert.equal(reported.admissible, 1);
  assert.equal(reported.content, evidence);
  const replayedEvidence = await request('/worker/tasks/submit', { headers: workerHeaders, body: submission });
  assert.equal(replayedEvidence.assignment.evidence_id, submitted.assignment.evidence_id);

  await request('/team/tasks/review', { body: {
    task_id: taskId, decision: { accept: null }, evidence_id: submitted.assignment.evidence_id,
  }, status: 400 });
  const reviewed = await request('/team/tasks/review', { body: {
    task_id: taskId,
    decision: 'accept',
    evidence_id: submitted.assignment.evidence_id,
  } });
  assert.equal(reviewed.assignment.state, 'accepted');
  await request('/team/requests/relay', { body: reply });
  const repeatedReply = await request('/team/requests/relay', { body: reply });
  assert.equal(repeatedReply.request.result, reply.message);
  const completed = await customerDetail(intake.request_id, phone);
  assert.equal(completed.request.status, 'completed');
  assert.equal(completed.request.result, reply.message);
  assert.deepEqual(completed.request.clarifications, clarifications);
  await checkSwarm(phone, worker, secondWorker);
  console.log(`${initialImplementation}: pairing, session sync, clarification, dispatch after crash, leases, captain and swarm flows passed.`);

  // Keep stopped SQLite databases and WAL files together for recovery.
  await killService();
  await cp(source, backup, { recursive: true, force: false, errorOnExist: true });
  if (mode === '--reject-legacy') {
    const original = await readCoordinationFiles(backup);
    assert.ok(original.has('team.db'));
    await assert.rejects(() => startService('rust', backup), /Node coordination data detected/);
    await killService();
    assert.deepEqual(await readCoordinationFiles(backup), original);
    console.log('rust: refused a stopped Node database copy and preserved its contents.');
  }
  await startService(initialImplementation, backup);
  await assertDeviceRestored(phone, 'Android test client');
  await request('/devices/heartbeat', { headers: deviceHeaders(revoked), body: {}, status: 401 });
  const restoredTask = await taskDetail(taskId);
  assert.equal(restoredTask.assignment.state, 'accepted');
  assert.equal(restoredTask.evidence.content, evidence);
  assert.deepEqual(await customerDetail(intake.request_id, phone), completed);
  assert.deepEqual(await request('/session-index/changes?cursor=0', { headers: phoneHeaders }), sessions);
  console.log(`${initialImplementation}: backup restore kept pairing, revocation, indexes, evidence, and customer reply.`);
  await checkCustomerHistory(desktop, phone, completed.request);
  console.log(`${initialImplementation}: customer history pages returned newest to oldest without duplicates.`);
} finally {
  await killService();
  const createdDirectory = await realpath(root);
  assert.equal(path.dirname(createdDirectory), workDirectory, 'Unexpected test data directory');
  await rm(createdDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
