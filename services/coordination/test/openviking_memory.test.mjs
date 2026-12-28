import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { advanceRequest } from '../../worker-control/coordinate.mjs';
import { coordinationApi, deviceApi, runAssignedTask } from '../../worker-control/worker.mjs';
import { startAgentsPcTeamService } from '../src/agents_pc_team_service.js';

test('OpenViking grants follow the executing lease and only a subset can be delegated', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'agents-pc-team-memory-'));
  const resource = 'viking://resources/projects/agents-pc-team/资料/计划.md';
  const ungranted = 'viking://resources/projects/agents-pc-team/owner.txt';
  const openVikingKey = 'openviking-test-key';
  const ownerToken = 'openviking-test-owner-token-do-not-deploy';
  const calls = [];
  const viking = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    calls.push({ uri: url.searchParams.get('uri'), path: url.pathname,
      raw: url.searchParams.get('raw'), auth: req.headers['x-api-key'] });
    res.end(JSON.stringify({ status: 'ok', result: 'Project fact: 42' }));
  });
  await new Promise((resolve) => viking.listen(0, '127.0.0.1', resolve));
  let service;
  t.after(async () => {
    await service?.close();
    await new Promise((resolve) => viking.close(resolve));
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const env = {
    AGENTS_PC_TEAM_DATA_DIR: dataDir,
    AGENTS_PC_TEAM_BOARD_TOKEN: ownerToken,
    AGENTS_PC_TEAM_OPENVIKING_ORIGIN: `http://127.0.0.1:${viking.address().port}`,
    AGENTS_PC_TEAM_OPENVIKING_API_KEY: openVikingKey,
  };
  const start = () => startAgentsPcTeamService(env, { port: 0, audit: false, sweep: false });
  service = await start();
  const origin = () => `http://127.0.0.1:${service.port}`;
  const owner = async (route, body, status = 200) => {
    const response = await fetch(origin() + route, {
      method: 'POST', headers: { 'x-team-token': ownerToken, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };
  const pair = async (name) => {
    const { code } = await owner('/devices/pair-code', {});
    return owner('/devices/pair', { code, name, platform: 'windows' });
  };
  const member = await pair('First PC');
  const other = await pair('Second PC');
  await owner('/team/agents/upsert', { agent_id: 'lead', name: 'Lead', role: 'lead' });
  for (const [agentId, device] of [['member', member], ['other', other]]) {
    await owner('/team/agents/upsert', { agent_id: agentId, name: agentId, role: 'member',
      parent_agent_id: 'lead', device_id: device.device_id });
  }
  const proposal = { request_id: 'memory-task', agent_id: 'member', title: 'Read a scoped document' };
  await owner('/team/tasks/assign', { ...proposal, memory_refs: [resource.replace('资料/', '../')] }, 400);
  await owner('/team/tasks/assign', { ...proposal, memory_refs: [resource.replace('资料/', '%2e%2e/')] }, 400);
  const { assignment: parent } = await owner('/team/tasks/assign', { ...proposal, memory_refs: [resource] });
  await owner('/team/tasks/assign', { ...proposal, memory_refs: [ungranted] }, 409);

  await service.close();
  service = await start();
  const memberApi = deviceApi(origin(), member.token);
  const otherApi = deviceApi(origin(), other.token);
  const { assignment, attempt } = await memberApi('/worker/tasks/claim', { task_id: parent.task_id });
  assert.deepEqual(assignment.memory_refs, [resource]);
  const read = { task_id: parent.task_id, attempt, uri: resource };
  await assert.rejects(otherApi('/worker/tasks/memory', read), { status: 401 });
  await assert.rejects(memberApi('/worker/tasks/memory', { ...read, attempt: 'stale' }), { status: 409 });
  await assert.rejects(memberApi('/worker/tasks/memory', { ...read, uri: ungranted }), { status: 401 });
  assert.deepEqual(calls, []);

  assert.equal((await memberApi('/worker/tasks/memory', read)).content, 'Project fact: 42');
  const spec = { parent_task_id: parent.task_id, parent_attempt: attempt,
    request_id: 'child', name: 'Child', title: 'Check the scoped fact' };
  await assert.rejects(memberApi('/worker/subagents/create', { ...spec, memory_refs: [ungranted] }), { status: 401 });
  const { assignment: child } = await memberApi('/worker/subagents/create', { ...spec, memory_refs: [resource] });
  const childClaim = await memberApi('/worker/tasks/claim', { task_id: child.task_id });
  const childRead = { task_id: child.task_id, attempt: childClaim.attempt, uri: resource };
  assert.equal((await memberApi('/worker/tasks/memory', childRead)).content, 'Project fact: 42');
  assert.deepEqual(calls, Array(2).fill({ uri: resource, path: '/api/v1/content/read', raw: 'true', auth: openVikingKey }));

  service.board.db.prepare('UPDATE task SET lease_until = 0 WHERE task_id = ?').run(parent.task_id);
  await assert.rejects(memberApi('/worker/tasks/memory', childRead), { status: 409 });
  await owner('/team/tasks/reassign', { task_id: parent.task_id, agent_id: 'other' });
  const newClaim = await otherApi('/worker/tasks/claim', { task_id: parent.task_id });
  assert.equal(newClaim.assignment.memory_refs, undefined);
  await assert.rejects(otherApi('/worker/tasks/memory', { ...read, attempt: newClaim.attempt }), { status: 401 });
  assert.equal(calls.length, 2);

  await owner('/team/tasks/assign', { ...proposal, request_id: 'worker-memory', runtime: 'codex',
    memory_refs: [resource, ungranted] });
  const prompts = [];
  let childTaskId;
  const result = await runAssignedTask({ request: memberApi, runtime: 'codex', delegate: true,
    execute: async ({ assignment: work, memory, instructions }) => {
      prompts.push(memory.map(({ uri }) => uri));
      let output;
      if (work.parent_task_id) {
        childTaskId = work.task_id;
        output = 'Reviewed project fact: 42.';
      } else if (instructions.includes('"delegate"')) {
        output = JSON.stringify({ delegate: [{ name: 'Verifier', title: 'Verify fact', brief: 'Use the reference.',
          acceptance: 'State the fact.', memory_refs: [resource] }] });
      } else {
        output = JSON.stringify({ reviews: [{ task_id: childTaskId, decision: 'accept', note: 'Matches the request.' }],
          outcome: 'pass', evidence: 'Verified project fact: 42.' });
      }
      return { outcome: 'pass', evidence: JSON.stringify({ result: output }) };
    },
  });
  assert.equal(result.state, 'review');
  assert.deepEqual(prompts, [[ungranted, resource], [resource], [ungranted, resource]]);

  const { assignment: transferable } = await owner('/team/tasks/assign', {
    ...proposal, request_id: 'transfer-memory-task', memory_refs: [ungranted],
  });
  const transfer = { task_id: transferable.task_id, agent_id: 'other', memory_refs: [resource] };
  await owner('/team/tasks/reassign', transfer);
  await owner('/team/tasks/reassign', transfer);
  await owner('/team/tasks/reassign', { ...transfer, memory_refs: [ungranted] }, 409);
  const transferred = await otherApi('/worker/tasks/claim', { task_id: transferable.task_id });
  assert.deepEqual(transferred.assignment.memory_refs, [resource]);
  assert.equal((await otherApi('/worker/tasks/memory', {
    task_id: transferable.task_id, attempt: transferred.attempt, uri: resource,
  })).content, 'Project fact: 42');

  const customerId = 'customer-memory-request';
  await otherApi('/customer/requests', { request_id: customerId, message: 'Tell me the recorded project fact.' });
  await memberApi('/devices/heartbeat', { agent_id: 'member', status: 'idle' });
  const memoryCatalog = [{ uri: resource, description: 'The project plan and its recorded fact.' },
    { uri: ungranted, description: 'Owner notes on installation.' }];
  const select = (uri) => advanceRequest({
    request: coordinationApi(origin(), ownerToken, 'x-team-token'), requestId: customerId,
    memberRuntimes: new Map([['member', 'codex']]), memoryCatalog,
    decide: async (role, context) => {
      if (!context.members) {
        assert.equal(context.available_memory, undefined);
        return { decision: 'ready' };
      }
      assert.match(role, /memory_refs/);
      assert.deepEqual(context.available_memory, memoryCatalog);
      return { decision: 'assign', agent_id: 'member', title: 'Read the project fact',
        brief: 'Read the supplied project plan.', acceptance: 'Report the fact from the plan.', memory_refs: [uri] };
    },
  });
  const beforeDispatch = service.board.readAllTasks().length;
  await assert.rejects(select('viking://resources/projects/agents-pc-team/unlisted.md'), /outside the approved catalog/);
  assert.equal(service.board.readAllTasks().length, beforeDispatch);
  const { task_id: coordinated } = await select(resource);
  const resultWithMemory = await runAssignedTask({ request: memberApi, runtime: 'codex',
    execute: async ({ assignment: work, memory }) => {
      assert.equal(work.task_id, coordinated);
      assert.deepEqual(memory, [{ uri: resource, content: 'Project fact: 42' }]);
      return { outcome: 'pass', evidence: 'The project fact is 42.' };
    },
  });
  assert.equal(resultWithMemory.state, 'review');
});
