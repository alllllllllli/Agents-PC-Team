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
