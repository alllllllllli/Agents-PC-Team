import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { coordinationApi, deviceApi, runAssignedTask, runLocalRuntime } from '../../worker-control/worker.mjs';
import { startAgentsPcTeamService } from '../src/agents_pc_team_service.js';

const buildDir = fileURLToPath(new URL('../../../build/', import.meta.url));

test('swarm workers exchange direct messages and use replies in submitted evidence', async (t) => {
  await mkdir(buildDir, { recursive: true });
  const data = await mkdtemp(path.join(buildDir, 'swarm-worker-test-'));
  const token = 'swarm-worker-test-token-do-not-deploy';
  const service = await startAgentsPcTeamService({
    AGENTS_PC_TEAM_DATA_DIR: data,
    AGENTS_PC_TEAM_OWNER_ACCOUNT_ID: 'swarm-runtime-test',
    AGENTS_PC_TEAM_BOARD_TOKEN: token,
  }, { port: 0, audit: false, sweep: false });
  t.after(async () => {
    await service.close();
    await rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const endpoint = `http://127.0.0.1:${service.port}`;
  const owner = coordinationApi(endpoint, token, 'x-team-token');
  async function pair(name) {
    const { code } = await owner('/devices/pair-code', {});
    const response = await fetch(`${endpoint}/devices/pair`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, name, platform: 'windows' }),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  const [first, second] = await Promise.all([pair('First worker'), pair('Second worker')]);
  await owner('/team/agents/upsert', { agent_id: 'lead', name: 'Lead', role: 'lead' });
  for (const [agentId, device] of [['first', first], ['second', second]]) {
    await owner('/team/agents/upsert', {
      agent_id: agentId, name: agentId, role: 'member', parent_agent_id: 'lead', device_id: device.device_id,
    });
  }
  const firstApi = deviceApi(endpoint, first.token);
  const secondApi = deviceApi(endpoint, second.token);
  const requestId = 'runtime-exchange';
  await firstApi('/customer/requests', {
    request_id: requestId, message: 'Compare two independent calculations.', collaboration_mode: 'swarm',
  });
  const { request: customer } = await owner('/team/requests/plan', {
    customer_request_id: requestId, expected_clarification_id: null,
    tasks: [['first', first], ['second', second]].map(([id, device]) => ({
      id, agent_id: id, expected_device_id: device.device_id, runtime: 'codex',
      title: `Calculate with ${id} method`, brief: 'Calculate 6 × 7.', acceptance: 'Report the cross-check.', depends_on: [],
    })),
  });
  const [firstTask, secondTask] = customer.task_ids;
  const runtimeAction = (toTaskId, message, wait = true) => ({ outcome: 'pass', evidence: JSON.stringify({
    result: JSON.stringify({ collaborate: { messages: [{ to_task_id: toTaskId, message }], wait_for_reply: wait } }),
  }) });
  const counts = { first: 0, second: 0 };
  const start = (request, agent, own, peer, outgoing, incoming) => runAssignedTask({
    request, runtime: 'codex', delegate: true,
    execute: async ({ assignment, instructions }) => {
      assert.equal(assignment.task_id, own);
      assert.match(instructions, /Swarm mode/);
      if (counts[agent]++ === 0) {
        assert.ok(instructions.includes(peer));
        return runtimeAction(peer, outgoing, agent === 'first' && !instructions.includes(incoming));
      }
      if (!instructions.includes(incoming)) {
        return { outcome: 'pass', evidence: JSON.stringify({
          result: JSON.stringify({ collaborate: { messages: [], wait_for_reply: true } }),
        }) };
      }
      return { outcome: 'pass', evidence: JSON.stringify({ result: `Cross-checked with peer: ${incoming}` }) };
    },
  });
  const sum = 'Adding six seven times gives 42.';
  const product = 'Multiplying seven by six gives 42.';
  const sentMessageIds = [];
  const withLostResponse = async (route, body) => {
    const response = await firstApi(route, body);
    if (route === '/worker/tasks/message') {
      sentMessageIds.push(body.message_id);
      if (sentMessageIds.length === 1) throw new TypeError('The connection closed after delivery');
    }
    return response;
  };
  const submitted = await Promise.all([
    start(withLostResponse, 'first', firstTask, secondTask, sum, product),
    start(secondApi, 'second', secondTask, firstTask, product, sum),
  ]);
  assert.deepEqual(submitted.map(({ state }) => state), ['review', 'review']);
  assert.ok(counts.first >= 2 && counts.second >= 2);
  assert.equal(sentMessageIds.length, 2);
  assert.equal(sentMessageIds[0], sentMessageIds[1]);
  const evidence = await Promise.all(customer.task_ids.map((id) => owner(`/team/tasks/detail?task_id=${id}`)));
  assert.deepEqual(evidence.map((item) => JSON.parse(item.evidence.content).result), [
    `Cross-checked with peer: ${product}`, `Cross-checked with peer: ${sum}`,
  ]);
});

test('managed OpenCode tasks retain tool settings while disabling native subagents', async (t) => {
  await mkdir(buildDir, { recursive: true });
  const workspace = await mkdtemp(path.join(buildDir, 'opencode-mode-test-'));
  t.after(() => rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const fixture = `
    const assert = require('node:assert/strict');
    assert.deepEqual(JSON.parse(process.env.OPENCODE_PERMISSION), { read: 'allow', task: 'deny' });
    assert.equal(process.env.AGENTS_PC_TEAM_DEVICE_TOKEN, undefined);
    let prompt = '';
    process.stdin.on('data', (chunk) => { prompt += chunk; });
    process.stdin.on('end', () => {
      assert.match(prompt, /Captain mode/);
      console.log(JSON.stringify({ type: 'text', part: { text: 'Verified locally.' } }));
    });
  `;
  await writeFile(path.join(workspace, 'run'), fixture);
  const overrides = { OPENCODE_PERMISSION: '{"read":"allow","task":"allow"}', AGENTS_PC_TEAM_DEVICE_TOKEN: 'fixture-device' };
  for (const [name, value] of Object.entries(overrides)) {
    const prior = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (prior === undefined) delete process.env[name];
      else process.env[name] = prior;
    });
  }
  const result = await runLocalRuntime({
    assignment: { runtime: 'opencode', collaboration_mode: 'captain', task: { title: 'Test captain mode' } },
    executable: process.execPath, workspace, instructions: 'Return evidence.',
  });
  assert.equal(result.outcome, 'pass');
  assert.equal(JSON.parse(result.evidence).result, 'Verified locally.');
});
