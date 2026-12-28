import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { advanceRequest } from '../../worker-control/coordinate.mjs';
import { coordinationApi, deviceApi, runAssignedTask } from '../../worker-control/worker.mjs';
import { startAgentsPcTeamService } from '../src/agents_pc_team_service.js';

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
  assert.deepEqual(await run(async (_, context) => {
    assert.deepEqual(context, { message, clarifications: [] });
    return { decision: 'clarify', question };
  }), { status: 'needs_clarification' });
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
  assert.deepEqual(await run(() => assert.fail('Assigned requests must not run dispatch twice')), assigned);
  assert.deepEqual(service.board.readAllTasks().map((task) => task.task_id), [assigned.task_id]);
  const runWorker = (outcome, evidence) => runAssignedTask({ request: workerApi, runtime: 'codex', execute: async ({ assignment }) => {
    assert.equal(assignment.task.brief, plan.brief);
    return { outcome, evidence };
  } });
  assert.equal((await runWorker('fail', '6 × 7 = 41')).state, 'review');
  const accept = { decision: 'accept', note: 'The arithmetic and requested format are correct.' };
  const correction = { decision: 'return', note: 'Recalculate the result.' };
  assert.deepEqual(await run(async () => accept), { ...assigned, status: 'awaiting_owner_review' });
  assert.deepEqual(await run(async () => correction), { ...assigned, status: 'returned' });
  assert.equal((await runWorker('fail', '6 × 7 = 47')).state, 'review');
  assert.deepEqual(await run(async () => correction), { ...assigned, status: 'awaiting_owner_review' });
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
  assert.deepEqual(await run(async (_, context) => {
    assert.equal(Object.hasOwn(context, 'previous_review'), false);
    return { reply };
  }), { ...assigned, status: 'completed' });
  assert.equal((await customerApi(customerDetail)).request.result, reply);
  assert.deepEqual(await run(() => assert.fail('Completed requests must not generate another reply')),
    { ...assigned, status: 'completed' });
});
