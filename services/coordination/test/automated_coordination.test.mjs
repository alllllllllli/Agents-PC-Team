import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { advanceRequest, createCoordinationCycle, readCodexProvider, runtimeDecision } from '../../worker-control/coordinate.mjs';
import { coordinationApi, deviceApi, runAssignedTask } from '../../worker-control/worker.mjs';
import { startAgentsPcTeamService } from '../src/agents_pc_team_service.js';

test('Codex decisions start with configuration overrides accepted by the CLI', async (t) => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'agents-pc-team-codex-decision-'));
  t.after(() => rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  // The Node executable runs the fixture named exec with the same arguments as Codex.
  await writeFile(path.join(workspace, 'exec'), `
    const assert = require('node:assert/strict');
    const args = process.argv.slice(2);
    const valuesFor = (option) => args.flatMap((arg, index) => arg === option ? [args[index + 1]] : []);
    const hasProvider = args.includes('model_provider="team_decision"');
    const overrides = ['approval_policy="never"', 'web_search="disabled"'];
    if (hasProvider) {
      overrides.push(
        'model="test-model"',
        'model_provider="team_decision"',
        'model_providers.team_decision.name="Team decision provider"',
        'model_providers.team_decision.base_url="https://provider.example.test/v1"',
        'model_providers.team_decision.wire_api="responses"',
        'model_providers.team_decision.env_key="TEAM_PROVIDER_TOKEN"',
        'model_providers.team_decision.env_http_headers."X-Provider-Scope"="TEAM_PROVIDER_SCOPE"',
      );
      assert.equal(process.env.TEAM_PROVIDER_TOKEN, 'fixture-token');
      assert.equal(process.env.TEAM_PROVIDER_SCOPE, 'fixture-scope');
      assert.equal(process.env.AGENTS_PC_TEAM_BOARD_TOKEN, undefined);
    }
    assert.deepEqual(valuesFor('-c'), overrides);
    for (const feature of ['memories', 'multi_agent', 'shell_tool', 'apps', 'plugins']) {
      assert.ok(valuesFor('--disable').includes(feature));
    }
    for (const unsupported of ['--web-search', '--no-read-memories', '--no-subagents']) {
      assert.ok(!args.includes(unsupported));
    }
    assert.ok(args.includes('--ignore-user-config'));
    assert.ok(args.includes('--ignore-rules'));
    assert.equal(args.at(-1), '-');
    process.stdin.resume();
    process.stdin.on('end', () => {
      console.log(JSON.stringify({ type: 'item.completed', item: {
        type: 'agent_message', text: JSON.stringify({ decision: 'ready', provider: hasProvider }),
      } }));
    });
  `);
  const settings = { runtime: 'codex', role: 'Customer service', context: {}, executable: process.execPath, workspace };
  assert.deepEqual(await runtimeDecision(settings), { decision: 'ready', provider: false });
  const provider = {
    model: 'test-model', base_url: 'https://provider.example.test/v1',
    token_env: 'TEAM_PROVIDER_TOKEN', header_env: { 'X-Provider-Scope': 'TEAM_PROVIDER_SCOPE' },
  };
  for (const fields of [
    { token_env: 'AGENTS_PC_TEAM_BOARD_TOKEN' },
    { header_env: { 'X-Provider-Scope': 'AGENTS_PC_TEAM_BOARD_TOKEN' } },
    { base_url: 'https://user:password@provider.example.test/v1' },
    { mcp_servers: {} },
  ]) {
    assert.throws(() => readCodexProvider(JSON.stringify({ ...provider, ...fields })), /AGENTS_PC_TEAM_CODEX_PROVIDER/);
  }
  const fixtures = {
    TEAM_PROVIDER_TOKEN: 'fixture-token', TEAM_PROVIDER_SCOPE: 'fixture-scope', AGENTS_PC_TEAM_BOARD_TOKEN: 'fixture-board',
  };
  for (const [name, value] of Object.entries(fixtures)) {
    const saved = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (saved === undefined) delete process.env[name];
      else process.env[name] = saved;
    });
  }
  const codexProvider = readCodexProvider(JSON.stringify(provider));
  assert.deepEqual(await runtimeDecision({ ...settings, codexProvider }), { decision: 'ready', provider: true });
});

test('coordinator clarifies, dispatches, reviews, and replies against current service state', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agents-pc-team-automation-test-'));
  const token = 'automated-workflow-test-token-do-not-deploy';
  const service = await startAgentsPcTeamService({
    AGENTS_PC_TEAM_DATA_DIR: directory,
    AGENTS_PC_TEAM_OWNER_ACCOUNT_ID: 'automation-test',
    AGENTS_PC_TEAM_BOARD_TOKEN: token,
  }, { port: 0, audit: false, sweep: false });
  t.after(async () => {
    await service.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const endpoint = `http://127.0.0.1:${service.port}`;
  const owner = coordinationApi(endpoint, token, 'x-team-token');
  async function pair(name, platform) {
    const { code } = await owner('/devices/pair-code', {});
    const response = await fetch(`${endpoint}/devices/pair`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name, platform }),
    });
    assert.equal(response.status, 200);
    return response.json();
  }

  const worker = await pair('Worker', 'windows');
  const customer = await pair('Customer', 'android');
  const workerApi = deviceApi(endpoint, worker.token);
  const customerApi = deviceApi(endpoint, customer.token);
  const lead = { agent_id: 'lead', name: 'Lead', role: 'lead' };
  const member = { agent_id: 'member', name: 'Member', role: 'member', parent_agent_id: 'lead', device_id: worker.device_id };
  await owner('/team/agents/upsert', lead);
  await owner('/team/agents/upsert', member);
  const requestId = 'calculation';
  const customerDetail = `/customer/requests/detail?request_id=${requestId}`;
  const message = 'Calculate the product of 6 and another number.';
  await customerApi('/customer/requests', { request_id: requestId, message });
  const settings = { request: owner, requestId, memberRuntimes: new Map([['member', 'codex']]) };
  const run = (decide) => advanceRequest({ ...settings, decide });
  const ready = { decision: 'ready' };
  const question = 'What is the second number?';
  const queue = '/team/requests/queue';
  await assert.rejects(customerApi(queue), { status: 401 });
  await assert.rejects(owner(`${queue}?cursor=-1`), { status: 400 });
  assert.deepEqual((await owner(queue)).requests.map((entry) => entry.request_id), [requestId]);
  const outcomes = [];
  const cycle = createCoordinationCycle({ ...settings, decide: async (_, context) => {
    assert.deepEqual(context, { message, clarifications: [] });
    return { decision: 'clarify', question };
  }, report: (result) => outcomes.push(result) });
  await cycle();
  await cycle();
  assert.deepEqual(outcomes, [{ request_id: requestId, status: 'needs_clarification' }]);
  assert.deepEqual(await run(() => assert.fail('Pending questions must not call the model')),
    { status: 'needs_clarification', task_id: null });
  const { request: pending } = await customerApi(customerDetail);
  const answer = '7';
  await customerApi('/customer/requests/answer', {
    request_id: requestId, clarification_id: pending.clarifications[0].clarification_id, answer,
  });

  await workerApi('/devices/heartbeat', { agent_id: 'member', status: 'working' });
  assert.deepEqual(await run(async () => ready), { status: 'awaiting_member' });
  await workerApi('/devices/heartbeat', { agent_id: 'member', status: 'idle' });
  await assert.rejects(run(async (_, context) => context.members
    ? { decision: 'assign', agent_id: 'outside-team' } : ready), /valid task/);
  const plan = { decision: 'assign', agent_id: 'member', title: 'Multiply 6 by 7', brief: 'Calculate 6 × 7.',
    acceptance: 'Report the result in one line.' };
  await assert.rejects(run(async (_, context) => {
    if (!context.members) return ready;
    await owner('/team/agents/upsert', { ...member, device_id: customer.device_id });
    return plan;
  }), { status: 409 });
  assert.deepEqual(service.board.readAllTasks(), []);
  await owner('/team/agents/upsert', member);

  const assigned = await run(async (_, context) => {
    assert.deepEqual(context.clarifications, [{ question, answer }]);
    if (!context.members) return ready;
    assert.deepEqual(context.members, [{ agent_id: 'member', name: 'Member', runtime: 'codex' }]);
    return plan;
  });
  assert.equal(assigned.status, 'in_progress');
  assert.deepEqual((await owner(queue)).requests, []);
  assert.deepEqual(await run(() => assert.fail('Assigned requests must not run dispatch twice')), assigned);
  assert.deepEqual(service.board.readAllTasks().map((task) => task.task_id), [assigned.task_id]);
  const runWorker = (outcome, evidence) => runAssignedTask({ request: workerApi, runtime: 'codex', execute: async ({ assignment }) => {
    assert.equal(assignment.task.brief, plan.brief);
    return { outcome, evidence };
  } });
  assert.equal((await runWorker('fail', '6 × 7 = 41')).state, 'review');
  const retryQueue = await owner(queue);
  assert.equal(retryQueue.requests[0].task_state, 'review');
  const accept = { decision: 'accept', note: 'The arithmetic and requested format are correct.' };
  const correction = { decision: 'return', note: 'Recalculate the result.' };
  assert.deepEqual(await run(async () => accept), { ...assigned, status: 'awaiting_owner_review' });
  assert.deepEqual(await run(async () => correction), { ...assigned, status: 'returned' });
  assert.equal((await runWorker('fail', '6 × 7 = 47')).state, 'review');
  let reviewCalls = 0;
  const reviewCycle = createCoordinationCycle({ ...settings, decide: async () => {
    reviewCalls++;
    return correction;
  }, report: (result) => outcomes.push(result) });
  await reviewCycle();
  await reviewCycle();
  assert.equal(reviewCalls, 1);
  assert.deepEqual(outcomes.at(-1), { ...assigned, request_id: requestId, status: 'awaiting_owner_review' });
  assert.equal((await customerApi(customerDetail)).request.result, null);

  const taskDetail = `/team/tasks/detail?task_id=${assigned.task_id}`;
  const { evidence } = await owner(taskDetail);
  await owner('/team/tasks/review', {
    task_id: assigned.task_id, evidence_id: evidence.evidence_id, decision: 'return', note: 'Confirm with repeated addition.',
  });
  const proof = '6 × 7 = 42, confirmed by adding seven sixes.';
  assert.equal((await runWorker('pass', proof)).state, 'review');
  await assert.rejects(run(async (_, context) => {
    assert.deepEqual(context.evidence, { outcome: 'pass', content: proof });
    if (Object.hasOwn(context, 'previous_review')) return accept;
    throw new Error('The model is temporarily unavailable.');
  }), /temporarily unavailable/);
  assert.equal((await owner(taskDetail)).assignment.state, 'accepted');
  assert.equal((await customerApi(customerDetail)).request.result, null);
  const reply = 'The product is 42.';
  const replyCycle = createCoordinationCycle({ ...settings, decide: async (_, context) => {
    assert.equal(Object.hasOwn(context, 'previous_review'), false);
    return { reply };
  }, report: (result) => outcomes.push(result) });
  await replyCycle();
  assert.deepEqual(outcomes.at(-1), { ...assigned, request_id: requestId, status: 'completed' });
  assert.equal((await customerApi(customerDetail)).request.result, reply);
  assert.deepEqual((await owner(queue)).requests, []);
  assert.deepEqual(await run(() => assert.fail('Completed requests must not generate another reply')),
    { ...assigned, status: 'completed' });
});

test('multi-device plans are atomic, resume after restart, and require accepted evidence from every task', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agents-pc-team-plan-test-'));
  const token = 'automated-workflow-plan-test-token-do-not-deploy';
  const env = { AGENTS_PC_TEAM_DATA_DIR: directory, AGENTS_PC_TEAM_BOARD_TOKEN: token };
  const start = () => startAgentsPcTeamService(env, { port: 0, audit: false, sweep: false });
  let service = await start();
  t.after(async () => {
    await service?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  let endpoint = `http://127.0.0.1:${service.port}`;
  let owner = coordinationApi(endpoint, token, 'x-team-token');
  async function pair(name, platform) {
    const { code } = await owner('/devices/pair-code', {});
    const response = await fetch(`${endpoint}/devices/pair`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name, platform }),
    });
    assert.equal(response.status, 200);
    const device = await response.json();
    return { ...device, api: deviceApi(endpoint, device.token) };
  }
  const source = await pair('Source worker', 'windows');
  const downstream = await pair('Dependent worker', 'windows');
  const customer = await pair('Customer', 'android');
  await owner('/team/agents/upsert', { agent_id: 'lead', name: 'Lead', role: 'lead' });
  for (const [agentId, device] of [['source', source], ['downstream', downstream]]) {
    await owner('/team/agents/upsert', { agent_id: agentId, name: agentId, role: 'member',
      parent_agent_id: 'lead', device_id: device.device_id });
    await device.api('/devices/heartbeat', { agent_id: agentId, status: 'idle' });
  }
  const requestId = 'planned-calculation';
  const message = 'Use one device to calculate 6 × 7 and a second device to verify the result and add 1.';
  await customer.api('/customer/requests', { request_id: requestId, message });
  const planRoute = '/team/requests/plan';
  const ownerDetail = `/team/requests/detail?request_id=${requestId}`;
  const customerDetail = `/customer/requests/detail?request_id=${requestId}`;
  const tasks = [
    { id: 'source', agent_id: 'source', expected_device_id: source.device_id, runtime: 'codex',
      title: 'Calculate product', brief: 'Calculate 6 × 7.', acceptance: 'Return the product.', depends_on: [] },
    { id: 'verify', agent_id: 'downstream', expected_device_id: downstream.device_id, runtime: 'opencode',
      title: 'Verify and increment', brief: 'Verify the source result and add one.',
      acceptance: 'Return the checked and incremented result.', depends_on: ['source'] },
  ];
  const payload = { customer_request_id: requestId, expected_clarification_id: null, tasks };
  await assert.rejects(customer.api(planRoute, payload), { status: 401 });
  await assert.rejects(owner(planRoute, { ...payload, tasks: [tasks[0], { ...tasks[1], depends_on: ['verify'] }] }),
    { status: 400 });
  // The first work item would be valid alone. A stale second assignment rolls back the whole plan.
  await assert.rejects(owner(planRoute, { ...payload, tasks: [tasks[0], { ...tasks[1], expected_device_id: customer.device_id }] }),
    { status: 409 });
  assert.deepEqual(service.board.readAllTasks(), []);
  assert.equal((await owner(ownerDetail)).request.status, 'received');

  const run = (decide) => advanceRequest({ request: owner, decide, requestId,
    memberRuntimes: new Map([['source', 'codex'], ['downstream', 'opencode']]) });
  const planned = await run(async (_, context) => {
    if (!context.members) return { decision: 'ready' };
    assert.deepEqual(context.members.map((member) => member.device_id).sort(), [source.device_id, downstream.device_id].sort());
    return { decision: 'plan', tasks };
  });
  assert.equal(planned.status, 'in_progress');
  assert.equal(planned.task_ids.length, 2);
  const [sourceId, downstreamId] = planned.task_ids;
  assert.equal(planned.task_id, sourceId);
  assert.deepEqual((await owner(planRoute, payload)).request.task_ids, planned.task_ids);
  assert.deepEqual((await owner(ownerDetail)).request.task_progress, { total: 2, accepted: 0 });
  await assert.rejects(owner(planRoute, { ...payload, tasks: [tasks[0], { ...tasks[1], title: 'Changed' }] }),
    { status: 409 });
  assert.equal(service.board.readAllTasks().length, 2);
  assert.deepEqual((await downstream.api('/worker/tasks')).assignments, []);
  await assert.rejects(downstream.api('/worker/tasks/claim', { task_id: downstreamId }), { status: 409 });
  await assert.rejects(source.api('/worker/tasks/claim', { task_id: downstreamId }), { status: 401 });

  const evidence = 'The product is 42.';
  await runAssignedTask({ request: source.api, runtime: 'codex', execute: async (input) => {
    assert.equal(input.assignment.task_id, sourceId);
    assert.equal(input.dependencyEvidence, undefined);
    return { outcome: 'pass', evidence };
  } });
  assert.deepEqual((await downstream.api('/worker/tasks')).assignments, []);
  const accept = { decision: 'accept', note: 'Verified the evidence.' };
  assert.deepEqual(await run(async (_, context) => {
    assert.equal(context.evidence.content, evidence);
    return accept;
  }), planned);
  assert.deepEqual((await owner(ownerDetail)).request.task_progress, { total: 2, accepted: 1 });
  await assert.rejects(owner('/team/requests/relay', { request_id: requestId, message: 'Premature reply' }), { status: 409 });
  const publicRequest = (await customer.api(customerDetail)).request;
  assert.equal(publicRequest.result, null);
  assert.equal(publicRequest.task_ids, undefined);
  assert.equal(publicRequest.task_progress, undefined);

  await service.close();
  service = null;
  service = await start();
  endpoint = `http://127.0.0.1:${service.port}`;
  owner = coordinationApi(endpoint, token, 'x-team-token');
  downstream.api = deviceApi(endpoint, downstream.token);
  customer.api = deviceApi(endpoint, customer.token);
  const downstreamEvidence = 'The product is correct. The incremented value is 43.';
  await runAssignedTask({ request: downstream.api, runtime: 'opencode', execute: async (input) => {
    assert.equal(input.assignment.task_id, downstreamId);
    assert.deepEqual(input.dependencyEvidence,
      [{ task_id: sourceId, title: tasks[0].title, content: evidence, truncated: false }]);
    return { outcome: 'pass', evidence: downstreamEvidence };
  } });
  assert.deepEqual((await owner('/team/requests/queue')).requests.map(({ request_id }) => request_id), [requestId]);
  const reply = 'The incremented result is 43.';
  const result = await run(async (_, context) => {
    if (context.evidence) {
      assert.equal(context.evidence.content, downstreamEvidence);
      assert.equal(context.accepted_prerequisites[0].evidence.content, evidence);
      return accept;
    }
    assert.deepEqual(context.tasks.map((task) => task.evidence.content), [evidence, downstreamEvidence]);
    return { reply };
  });
  assert.deepEqual(result, { ...planned, status: 'completed' });
  assert.deepEqual((await owner(ownerDetail)).request.task_progress, { total: 2, accepted: 2 });
  assert.equal((await customer.api(customerDetail)).request.result, reply);
  assert.deepEqual(await run(() => assert.fail('A completed plan must not run again')), result);
  assert.deepEqual((await owner('/team/requests/queue')).requests, []);

  const canceledRequestId = 'canceled-plan';
  await customer.api('/customer/requests', { request_id: canceledRequestId, message });
  const cancelRoute = '/team/requests/plan/cancel';
  const cancelPlan = { request_id: canceledRequestId };
  await assert.rejects(owner(cancelRoute, { request_id: requestId }), { status: 409 });
  await assert.rejects(owner(cancelRoute, cancelPlan), { status: 409 });
  const { request: canceledPlan } = await owner(planRoute, { ...payload, customer_request_id: canceledRequestId,
    tasks: [tasks[0], tasks[1], { ...tasks[0], id: 'extra' }, { ...tasks[1], id: 'final' }] });
  const [readyId, activeId, pendingId, cancelId] = canceledPlan.task_ids;
  source.api = deviceApi(endpoint, source.token);
  const ready = await source.api('/worker/tasks/claim', { task_id: readyId });
  const submitted = await source.api('/worker/tasks/submit', {
    task_id: readyId, attempt: ready.attempt, outcome: 'pass', evidence,
  });
  await owner('/team/tasks/review', {
    task_id: readyId, decision: 'accept', evidence_id: submitted.assignment.evidence_id,
  });
  const active = await downstream.api('/worker/tasks/claim', { task_id: activeId });
  const { assignment: child } = await downstream.api('/worker/subagents/create', {
    parent_task_id: activeId, parent_attempt: active.attempt,
    request_id: 'plan-cancellation-child', name: 'Child', title: 'Inspect source evidence', runtime: 'opencode',
  });
  const cancel = { taskId: cancelId, actor: 'lead', reason: 'The customer withdrew this request' };
  await assert.rejects(owner('/task/cancel', { ...cancel,
    expectedRevision: service.board.getTask(cancelId).version + 1 }), { status: 409 });
  await assert.rejects(customer.api(cancelRoute, cancelPlan), { status: 401 });
  assert.equal(service.board.getTask(activeId).lifecycle, 'working');
  const canceled = await owner(cancelRoute, cancelPlan);
  assert.equal(canceled.request.status, 'canceled');
  assert.deepEqual(canceled.request.task_progress, { total: 4, accepted: 1 });
  assert.deepEqual(await owner(cancelRoute, cancelPlan), canceled);
  await owner('/task/cancel', cancel);
  assert.deepEqual([readyId, activeId, pendingId, cancelId, child.task_id]
    .map((id) => service.board.getTask(id).lifecycle), ['done', 'canceled', 'canceled', 'canceled', 'canceled']);
  assert.deepEqual((await source.api('/worker/tasks')).assignments, []);
  await assert.rejects(source.api('/worker/tasks/claim', { task_id: pendingId }), { status: 409 });
  await assert.rejects(downstream.api('/worker/tasks/heartbeat', { task_id: activeId, attempt: active.attempt }),
    { status: 409 });
  await assert.rejects(downstream.api('/worker/tasks/submit', { task_id: activeId, attempt: active.attempt,
    outcome: 'pass', evidence: downstreamEvidence }), { status: 409 });
  assert.equal((await customer.api(`/customer/requests/detail?request_id=${canceledRequestId}`)).request.status, 'canceled');
  assert.deepEqual((await owner('/team/requests/queue')).requests, []);
  await assert.rejects(owner('/team/requests/relay', { request_id: canceledRequestId, message: 'Canceled plan' }),
    { status: 409 });
});

test('coordination cycle paginates, backs off transient failures, and resumes changed requests', async () => {
  const first = { request_id: 'first', clarification_id: null };
  const second = { request_id: 'second', clarification_id: null };
  let now = 100;
  const read = [];
  const reports = [];
  const request = async (route) => {
    if (route.endsWith('queue?cursor=0')) return { requests: [first], next_cursor: 1 };
    if (route.endsWith('queue?cursor=1')) return { requests: [second], next_cursor: null };
    if (route.endsWith('request_id=first')) {
      read.push(first.request_id);
      throw new Error('service unavailable');
    }
    assert.ok(route.endsWith('request_id=second'));
    read.push(second.request_id);
    return { request: { status: 'received', message: 'Calculate 6 × 7.' } };
  };
  const withRoster = (route) => route === '/team/agents'
    ? { agents: [{ role: 'lead' }, { role: 'member', status: 'idle', device_id: 'device', agent_id: 'member' }],
      devices: [{ device_id: 'device', presence: 'online' }] }
    : request(route);
  const cycle = createCoordinationCycle({ request: withRoster, now: () => now, report: (result) => reports.push(result),
    memberRuntimes: new Map([['member', 'codex']]),
    decide: async (_, { members }) => ({ decision: members ? 'defer' : 'ready' }) });
  await cycle();
  await cycle();
  assert.deepEqual(read, ['first', 'second']);
  assert.deepEqual(reports.map(({ status }) => status), ['retry_scheduled', 'deferred']);
  second.clarification_id = 'another-answer';
  now += 60_001;
  await cycle();
  assert.deepEqual(read, ['first', 'second', 'first', 'second']);
});
