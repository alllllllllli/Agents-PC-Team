import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { deviceApi, runAssignedTask } from '../../worker-control/worker.mjs';
import { startAgentsPcTeamService } from '../src/agents_pc_team_service.js';

test('owner assigns to a paired device, reviews its evidence, and retries safely across a restart', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agents-pc-team-workflow-'));
  const ownerToken = 'owner-workflow-test-token-do-not-deploy';
  const config = {
    AGENTS_PC_TEAM_DATA_DIR: dir, AGENTS_PC_TEAM_OWNER_ACCOUNT_ID: 'workflow-test',
    AGENTS_PC_TEAM_BOARD_TOKEN: ownerToken,
  };
  const start = () => startAgentsPcTeamService(config, { port: 0, audit: false, sweep: false });
  let server = await start();
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const endpoint = () => `http://127.0.0.1:${server.port}`;

  async function call(route, body, headers = { 'x-team-token': ownerToken }, expected = 200) {
    const response = await fetch(`${endpoint()}${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }

  async function pair(name) {
    const { code } = await call('/devices/pair-code', {});
    return call('/devices/pair', { code, name, platform: 'windows' }, {});
  }
  const worker = await pair('Member PC');
  const other = await pair('Other PC');
  const customer = await pair('Customer Android');
  const customerHeaders = { 'x-team-device-token': customer.token };
  const intake = { request_id: 'customer-arithmetic', message: 'Please calculate 6 times 7.' };
  const customerDetail = `/customer/requests/detail?request_id=${intake.request_id}`;
  await call(customerDetail, undefined, customerHeaders, 404);
  await call('/customer/requests', intake, {}, 401);
  assert.equal((await call('/customer/requests', intake, customerHeaders)).request.status, 'received');
  await call('/team/requests', undefined, customerHeaders, 401);
  const lead = { agent_id: 'lead', name: 'Lead', role: 'lead' };
  const workAgent = { agent_id: 'member', name: 'Member', role: 'member', parent_agent_id: 'lead', device_id: worker.device_id };
  await call('/team/agents/upsert', lead);
  await call('/team/agents/upsert', workAgent);
  await call('/team/agents', undefined, customerHeaders, 401);
  assert.deepEqual((await call('/team/agents')).agents.map((agent) => agent.agent_id), ['lead', 'member']);
  const spec = { request_id: 'first-task', agent_id: 'member', runtime: 'codex', title: 'Record arithmetic',
    brief: 'Compute 6 times 7', acceptance: 'Evidence contains 42' };
  const assignRoute = '/team/requests/assign';
  const customerAssignment = { ...spec, customer_request_id: intake.request_id };
  await call(assignRoute, customerAssignment, customerHeaders, 401);
  await call(assignRoute, { ...customerAssignment, customer_request_id: 'missing' }, undefined, 404);
  await call(assignRoute, { ...customerAssignment, agent_id: 'unknown' }, undefined, 400);
  assert.deepEqual(server.board.readAllTasks(), []);
  assert.equal((await call(customerDetail, undefined, customerHeaders)).request.status, 'received');
  const ownerDetail = `/team/requests/detail?request_id=${intake.request_id}`;
  await call(ownerDetail, undefined, customerHeaders, 401);
  assert.equal((await call(ownerDetail)).request.task_id, null);
  const question = { request_id: intake.request_id, clarification_id: 'format',
    question: 'How should we report the answer?', expected_clarification_id: null };
  await call('/team/requests/clarify', question, customerHeaders, 401);
  const asked = await call('/team/requests/clarify', question);
  assert.equal(asked.request.status, 'needs_clarification');
  assert.deepEqual(await call('/team/requests/clarify', question), asked);
  await call('/team/requests/clarify', { ...question, question: 'Changed?' }, undefined, 409);
  await call('/team/requests/clarify', { ...question, clarification_id: 'overlap' }, undefined, 409);
  await call(assignRoute, customerAssignment, undefined, 409);
  await call('/team/requests/link', { request_id: intake.request_id, task_id: 'any-task' }, undefined, 409);
  assert.deepEqual(server.board.readAllTasks(), []);
  const answer = { request_id: intake.request_id, clarification_id: question.clarification_id, answer: 'Use one line.' };
  await call('/customer/requests/answer', answer, undefined, 401);
  await call('/customer/requests/answer', { ...answer, clarification_id: 'missing' }, customerHeaders, 404);
  const answered = await call('/customer/requests/answer', answer, { 'x-team-device-token': other.token });
  assert.equal(answered.request.status, 'received');
  assert.equal(answered.request.clarifications[0].answer, answer.answer);
  assert.deepEqual(await call('/customer/requests/answer', answer, customerHeaders), answered);
  await call('/customer/requests/answer', { ...answer, answer: 'Changed.' }, customerHeaders, 409);
  await call('/team/requests/clarify', { ...question, clarification_id: 'stale' }, undefined, 409);
  await call(assignRoute, { ...customerAssignment, expected_clarification_id: null }, undefined, 409);
  assert.deepEqual(server.board.readAllTasks(), []);
  await server.close();
  server = await start();
  assert.deepEqual(await call(customerDetail, undefined, customerHeaders), answered);
  customerAssignment.expected_clarification_id = question.clarification_id;
  const [created, retried] = await Promise.all([call(assignRoute, customerAssignment), call(assignRoute, customerAssignment)]);
  assert.deepEqual(retried, created);
  const { assignment } = created;
  const taskId = assignment.task_id;
  assert.equal(created.request.task_id, taskId);
  assert.equal(created.request.status, 'in_progress');
  await call('/team/requests/clarify', { ...question, clarification_id: 'too-late' }, undefined, 409);
  await call(assignRoute, { ...customerAssignment, title: 'Changed task' }, undefined, 409);
  await call(assignRoute, { ...customerAssignment, request_id: 'competing-assignment' }, undefined, 409);
  assert.deepEqual(server.board.readAllTasks().map((task) => task.task_id), [taskId]);
  const relay = { request_id: intake.request_id, message: 'The result is 42.' };
  await call('/team/requests/relay', relay, undefined, 409);
  assert.equal((await call(customerDetail, undefined, customerHeaders)).request.result, null);
  const otherApi = deviceApi(endpoint(), other.token);
  assert.deepEqual((await otherApi('/worker/tasks')).assignments, []);
  await assert.rejects(otherApi('/worker/tasks/claim', { task_id: taskId }), { status: 401 });

  const workerApi = deviceApi(endpoint(), worker.token);
  assert.deepEqual((await workerApi('/worker/tasks')).assignments.map((item) => item.task_id), [taskId]);
  const expired = await workerApi('/worker/tasks/claim', { task_id: taskId });
  const reportedMember = async (route, headers) => (await call(route, undefined, headers))
    .agents.find((agent) => agent.agent_id === 'member');
  for (const member of [
    await reportedMember('/team/agents'),
    await reportedMember('/team/roster', customerHeaders),
  ]) {
    assert.equal(member.status, 'working');
    assert.equal(member.current_task_id, taskId);
  }
  await workerApi('/devices/heartbeat', { agent_id: 'member', status: 'idle', current_task_id: null });
  assert.equal((await reportedMember('/team/agents')).current_task_id, taskId);
  const nextAssignment = {
    ...spec, request_id: 'dependent-task', blocked_by: [taskId], expected_device_id: worker.device_id,
  };
  await call('/team/tasks/assign', nextAssignment, undefined, 409);
  await workerApi('/devices/heartbeat', { agent_id: 'member', status: 'working', current_task_id: taskId });
  server.board.db.prepare('UPDATE task SET lease_until = ? WHERE task_id = ?').run(Date.now() - 1, taskId);
  await server.close();
  server = await start();
  const reconnectedWorkerApi = deviceApi(endpoint(), worker.token);
  await reconnectedWorkerApi('/devices/heartbeat', {});
  for (const member of [
    await reportedMember('/team/agents'),
    await reportedMember('/team/roster', customerHeaders),
  ]) {
    assert.equal(member.status, 'idle');
    assert.equal(member.current_task_id, null);
  }
  const { assignment: dependent } = await call('/team/tasks/assign', nextAssignment);
  await assert.rejects(reconnectedWorkerApi('/worker/tasks/heartbeat', { task_id: taskId, attempt: expired.attempt }), { status: 409 });
  let executed = 0;
  const firstRun = await runAssignedTask({ request: reconnectedWorkerApi, runtime: 'codex', execute: async () => {
    executed++;
    return { evidence: '6 * 7 = 41', outcome: 'fail' };
  } });
  assert.equal(firstRun.state, 'review');
  await assert.rejects(reconnectedWorkerApi('/worker/tasks/submit', {
    task_id: taskId, attempt: expired.attempt, evidence: 'Stale result', outcome: 'pass',
  }), { status: 409 });
  assert.equal(await runAssignedTask({ request: reconnectedWorkerApi, runtime: 'codex', execute: async () => assert.fail() }), null);
  await call('/team/tasks/review', { task_id: taskId, decision: 'accept', evidence_id: firstRun.evidence_id }, undefined, 409);
  await call('/team/tasks/review', { task_id: taskId, decision: 'return', evidence_id: firstRun.evidence_id, note: 'Recompute.' });

  await server.close();
  server = await start();
  const retriedAfterRestart = await call(assignRoute, customerAssignment);
  assert.equal(retriedAfterRestart.assignment.task_id, taskId);
  assert.equal(retriedAfterRestart.request.task_id, taskId);
  const renewedWorkerApi = deviceApi(endpoint(), worker.token);
  assert.deepEqual((await renewedWorkerApi('/worker/tasks')).assignments.map((item) => item.task_id), [taskId]);
  const claim = await renewedWorkerApi('/worker/tasks/claim', { task_id: taskId });
  assert.equal(claim.assignment.review_note, 'Recompute.');
  await assert.rejects(renewedWorkerApi('/worker/tasks/claim', { task_id: taskId }), { status: 409 });
  const action = { task_id: taskId, attempt: claim.attempt };
  await renewedWorkerApi('/worker/tasks/heartbeat', action);
  const result = { ...action, evidence: '6 * 7 = 42', outcome: 'pass' };
  const submitted = await renewedWorkerApi('/worker/tasks/submit', result);
  assert.deepEqual(await renewedWorkerApi('/worker/tasks/submit', result), submitted);
  const detailRoute = `/team/tasks/detail?task_id=${encodeURIComponent(taskId)}`;
  const detail = await call(detailRoute);
  assert.equal(detail.evidence.content, '6 * 7 = 42');
  assert.equal(detail.evidence.actor, 'member');
  await call(detailRoute, undefined, { 'x-team-device-token': worker.token }, 401);
  const decision = { task_id: taskId, decision: 'accept', evidence_id: detail.evidence.evidence_id };
  const accepted = await call('/team/tasks/review', decision);
  assert.equal(accepted.assignment.state, 'accepted');
  assert.equal(accepted.assignment.task.lifecycle, 'done');
  assert.deepEqual(await call('/team/tasks/review', decision), accepted);
  await call('/team/requests/relay', relay, customerHeaders, 401);
  await call('/team/requests/relay', relay);
  const customerResult = (await call(customerDetail, undefined, customerHeaders)).request;
  assert.equal(customerResult.status, 'completed');
  assert.equal(customerResult.result, relay.message);
  assert.equal(customerResult.task_id, undefined);
  assert.equal((await call(`/task/evidence?taskId=${taskId}`)).evidence.length, 2);
  assert.deepEqual((await renewedWorkerApi('/worker/tasks')).assignments.map((item) => item.task_id), [dependent.task_id]);
  await call('/team/agents/upsert', {
    ...workAgent, agent_id: 'second-member', name: 'Second member', device_id: other.device_id,
  });
  const dependentClaim = await renewedWorkerApi('/worker/tasks/claim', { task_id: dependent.task_id });
  const move = { task_id: dependent.task_id, agent_id: 'second-member' };
  await call('/team/tasks/reassign', move, undefined, 409);
  server.board.db.prepare('UPDATE task SET lease_until = ? WHERE task_id = ?').run(Date.now() - 1, dependent.task_id);
  const reassigned = await call('/team/tasks/reassign', move);
  assert.equal(reassigned.assignment.device_id, other.device_id);
  assert.deepEqual(await call('/team/tasks/reassign', move), reassigned);
  assert.deepEqual((await renewedWorkerApi('/worker/tasks')).assignments, []);
  await assert.rejects(renewedWorkerApi('/worker/tasks/submit', {
    task_id: dependent.task_id, attempt: dependentClaim.attempt, evidence: 'Old worker result', outcome: 'pass',
  }), { status: 401 });
  const newWorker = deviceApi(endpoint(), other.token);
  const newClaim = await newWorker('/worker/tasks/claim', { task_id: dependent.task_id });
  assert.equal(newClaim.assignment.agent_id, 'second-member');
  assert.notEqual(newClaim.attempt, dependentClaim.attempt);
  assert.equal(executed, 1);
});

test('worker retries a dropped lease heartbeat and stops on a rejected lease', async (t) => {
  const cases = [
    { name: 'recovers without rerunning work', failure: new TypeError('fetch failed'), expectedRenewals: 2 },
    { name: 'stops before submitting stale evidence', failure: Object.assign(new Error('Lease has expired'), { status: 409 }),
      expectedRenewals: 1 },
  ];
  for (const { name, failure, expectedRenewals } of cases) await t.test(name, async () => {
    const action = { task_id: 'calculation', attempt: 'first-attempt' };
    const assignment = { task_id: action.task_id, agent_id: 'member', runtime: 'codex' };
    const submitted = { ...assignment, state: 'review' };
    const evidence = { outcome: 'pass', evidence: '6 × 7 = 42' };
    const recovered = Promise.withResolvers();
    let renewals = 0;
    let executions = 0;
    let submissions = 0;
    const request = async (route, body) => {
      switch (route) {
        case '/devices/heartbeat':
          return {};
        case '/worker/tasks':
          return { assignments: [assignment] };
        case '/worker/tasks/claim':
          // Shorten the worker's initial heartbeat wait. The fixture controls lease validity.
          return { assignment, attempt: action.attempt, lease_ms: 4 };
        case '/worker/tasks/heartbeat':
          assert.deepEqual(body, action);
          if (++renewals === 1) throw failure;
          recovered.resolve();
          return { lease_ms: 4 };
        case '/worker/tasks/submit':
          submissions++;
          assert.deepEqual(body, { ...action, ...evidence });
          return { assignment: submitted };
        default:
          assert.fail(`Unexpected route ${route}`);
      }
    };
    const run = runAssignedTask({ request, runtime: 'codex', execute: async ({ signal }) => {
      executions++;
      await Promise.race([recovered.promise, new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      })]);
      return evidence;
    } });
    if (failure.status === 409) {
      await assert.rejects(run, { status: 409 });
      assert.equal(submissions, 0);
    } else {
      assert.deepEqual(await run, submitted);
      assert.equal(submissions, 1);
    }
    assert.equal(renewals, expectedRenewals);
    assert.equal(executions, 1);
  });
});
