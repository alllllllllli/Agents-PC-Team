import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { deviceApi, runAssignedTask } from '../../worker-control/worker.mjs';
import { startAgentsPcTeamService } from '../src/agents_pc_team_service.js';

test('fixed members create, inspect, and review subagents within one parent attempt', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'agents-pc-team-subagents-'));
  const ownerToken = 'subagents-test-owner-token-do-not-deploy';
  const env = {
    AGENTS_PC_TEAM_DATA_DIR: dataDir,
    AGENTS_PC_TEAM_BOARD_TOKEN: ownerToken,
    AGENTS_PC_TEAM_OWNER_ACCOUNT_ID: 'subagents-test',
  };
  const start = () => startAgentsPcTeamService(env, { port: 0, audit: false, sweep: false });
  let service = await start();
  t.after(async () => {
    await service.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const origin = () => `http://127.0.0.1:${service.port}`;
  const owner = async (route, body, status = 200) => {
    const response = await fetch(origin() + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'x-team-token': ownerToken, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
  const pair = async (name) => {
    const { code } = await owner('/devices/pair-code', {});
    return owner('/devices/pair', { code, name, platform: 'windows' });
  };
  const member = await pair('Member PC');
  const other = await pair('Other PC');
  let memberApi = deviceApi(origin(), member.token);
  const otherApi = deviceApi(origin(), other.token);
  await owner('/team/agents/upsert', { agent_id: 'lead', name: 'Lead', role: 'lead' });
  const fixedMember = { agent_id: 'member', name: 'Member', role: 'member', parent_agent_id: 'lead',
    device_id: member.device_id };
  await owner('/team/agents/upsert', fixedMember);
  await owner('/team/agents/upsert', { ...fixedMember, agent_id: 'other', device_id: other.device_id });
  const { assignment: parent } = await owner('/team/tasks/assign', {
    request_id: 'parent', agent_id: 'member', title: 'Parent task', runtime: 'codex',
  });
  const parentClaim = await memberApi('/worker/tasks/claim', { task_id: parent.task_id });
  const scope = { parent_task_id: parent.task_id, parent_attempt: parentClaim.attempt };
  const subagent = { ...scope, request_id: 'create-child', name: 'Verifier', title: 'Check arithmetic' };
  await assert.rejects(otherApi('/worker/subagents/create', subagent), { status: 401 });
  await assert.rejects(memberApi('/worker/subagents/create', { ...subagent, parent_attempt: 'stale' }), { status: 409 });
  await owner('/worker/subagents/create', subagent, 401);

  const { assignment: child } = await memberApi('/worker/subagents/create', subagent);
  assert.equal(child.parent_task_id, parent.task_id);
  assert.equal(child.parent_agent_id, 'member');
  assert.equal(child.device_id, member.device_id);
  assert.deepEqual((await memberApi('/worker/subagents/create', subagent)).assignment, child);
  await assert.rejects(memberApi('/worker/subagents/create', { ...subagent, title: 'Different task' }), { status: 409 });
  const roster = await memberApi('/team/roster');
  assert.deepEqual(roster.agents.find((agent) => agent.agent_id === child.agent_id), {
    agent_id: child.agent_id, name: 'Verifier', role: 'subagent', parent_agent_id: 'member', device_id: member.device_id,
    status: 'idle', current_task_id: child.task_id, parent_task_id: parent.task_id, temporary: true,
  });
  const ownerRoster = await owner('/team/agents');
  assert.deepEqual(ownerRoster.agents, roster.agents.filter((agent) => !agent.temporary));
  assert.deepEqual(ownerRoster.devices, roster.devices);
  await assert.rejects(otherApi('/worker/tasks/claim', { task_id: child.task_id }), { status: 401 });
  const submitParent = { task_id: parent.task_id, attempt: parentClaim.attempt, outcome: 'pass', evidence: 'Verified parent.' };
  await assert.rejects(memberApi('/worker/tasks/submit', submitParent), { status: 409 });

  const reviewed = await runAssignedTask({ request: memberApi, runtime: 'codex', execute: async ({ assignment }) => {
    assert.equal(assignment.task_id, child.task_id);
    assert.equal((await memberApi('/team/roster')).agents.find((agent) => agent.agent_id === child.agent_id).status, 'working');
    return { outcome: 'pass', evidence: 'Computed 42.' };
  } });
  const review = { parent_attempt: parentClaim.attempt, task_id: child.task_id, evidence_id: reviewed.evidence_id };
  await assert.rejects(otherApi('/worker/subagents/review', { ...review, decision: 'accept' }), { status: 401 });
  await owner('/team/tasks/review', { ...review, decision: 'accept' }, 409);
  const { assignments } = await memberApi('/worker/subagents/list', scope);
  assert.equal(assignments[0].evidence.content, 'Computed 42.');
  assert.equal(assignments[0].evidence.actor, child.agent_id);
  assert.equal((await memberApi('/team/roster')).agents.find((agent) => agent.agent_id === child.agent_id).status, 'waiting');
  await memberApi('/worker/subagents/review', { ...review, decision: 'return', note: 'Check the calculation again.' });
  const submittedAgain = await runAssignedTask({ request: memberApi, runtime: 'codex', execute: async ({ assignment }) => {
    assert.equal(assignment.review_note, 'Check the calculation again.');
    return { outcome: 'pass', evidence: 'Verified 6 times 7 is 42.' };
  } });

  await service.close();
  service = await start();
  memberApi = deviceApi(origin(), member.token);
  const accept = { ...review, decision: 'accept', evidence_id: submittedAgain.evidence_id };
  const accepted = (await memberApi('/worker/subagents/review', accept)).assignment;
  assert.equal(accepted.task.lifecycle, 'done');
  assert.deepEqual((await memberApi('/worker/subagents/review', accept)).assignment, accepted);
  assert.equal((await memberApi('/team/roster')).agents.some((agent) => agent.agent_id === child.agent_id), false);

  const expiredChild = (await memberApi('/worker/subagents/create', { ...subagent, request_id: 'expired' })).assignment;
  for (const requestId of ['limit-3', 'limit-4']) {
    await memberApi('/worker/subagents/create', { ...subagent, request_id: requestId, runtime: 'manual' });
  }
  await assert.rejects(memberApi('/worker/subagents/create', { ...subagent, request_id: 'limit-5' }), { status: 409 });
  const childClaim = await memberApi('/worker/tasks/claim', { task_id: expiredChild.task_id });
  service.board.db.prepare('UPDATE task SET lease_until = ? WHERE task_id = ?').run(Date.now() - 1, parent.task_id);
  const oldChildAttempt = { task_id: expiredChild.task_id, attempt: childClaim.attempt };
  await assert.rejects(memberApi('/worker/tasks/heartbeat', oldChildAttempt), { status: 409 });
  assert.deepEqual((await memberApi('/worker/tasks')).assignments.map((item) => item.task_id), [parent.task_id]);
  const restartedParent = await memberApi('/worker/tasks/claim', { task_id: parent.task_id });
  assert.notEqual(restartedParent.attempt, parentClaim.attempt);
  assert.equal(service.board.getTask(expiredChild.task_id).lifecycle, 'canceled');
  assert.equal(service.board.getTask(child.task_id).lifecycle, 'done');
  await assert.rejects(memberApi('/worker/tasks/submit', submitParent), { status: 409 });

  const restartScope = { ...scope, parent_attempt: restartedParent.attempt };
  const canceled = (await memberApi('/worker/subagents/create', { ...subagent, ...restartScope })).assignment;
  const cancelSpec = { task_id: canceled.task_id, parent_attempt: restartedParent.attempt };
  assert.equal((await memberApi('/worker/subagents/cancel', cancelSpec)).assignment.task.lifecycle, 'canceled');
  assert.equal((await memberApi('/worker/subagents/cancel', cancelSpec)).assignment.task.lifecycle, 'canceled');
  const verification = await memberApi('/worker/tasks/submit', { ...submitParent, attempt: restartedParent.attempt });
  const done = await owner('/team/tasks/review', {
    task_id: parent.task_id, decision: 'accept', evidence_id: verification.assignment.evidence_id,
  });
  assert.equal(done.assignment.state, 'accepted');

  const { assignment: delegatedParent } = await owner('/team/tasks/assign', {
    request_id: 'delegated-parent', agent_id: 'member', title: 'Independent arithmetic checks', runtime: 'codex',
  });
  const subtaskSpecs = [
    { name: 'Multiply', title: 'Multiply six by seven', brief: 'Find the product', acceptance: 'Explain the product' },
    { name: 'Add', title: 'Add six sevens', brief: 'Find the sum', acceptance: 'Explain the sum' },
  ];
  const memberResult = (result) => ({ outcome: 'pass', evidence: JSON.stringify({ result: JSON.stringify(result) }) });
  const activeChildren = [];
  const bothStarted = Promise.withResolvers();
  const delegated = await runAssignedTask({ request: memberApi, runtime: 'codex', delegate: true,
    execute: async ({ assignment, instructions }) => {
      if (assignment.parent_task_id) {
        activeChildren.push(assignment.task_id);
        if (activeChildren.length === 2) bothStarted.resolve();
        await Promise.race([bothStarted.promise, delay(3000, undefined, { ref: false })]);
        assert.equal(activeChildren.length, 2);
        return { outcome: 'pass', evidence: `${assignment.task.title} equals 42.` };
      }
      assert.equal(assignment.task_id, delegatedParent.task_id);
      if (activeChildren.length === 0) {
        assert.match(instructions, /you may delegate once/);
        return memberResult({ delegate: subtaskSpecs });
      }
      assert.match(instructions, /equals 42/);
      return memberResult({ reviews: activeChildren.map((task_id, index) => ({
        task_id, decision: index === 0 ? 'accept' : 'cancel', note: index === 0 ? 'Correct calculation' : 'Duplicate check',
      })), outcome: 'pass', evidence: 'Verified 42 from the independent calculations.' });
    },
  });
  assert.equal(delegated.state, 'review');
  assert.equal(service.board.getTask(activeChildren[0]).lifecycle, 'done');
  assert.equal(service.board.getTask(activeChildren[1]).lifecycle, 'canceled');
  const parentDetails = await owner(`/team/tasks/detail?task_id=${delegatedParent.task_id}`);
  assert.equal(parentDetails.evidence.actor, 'member');
  assert.match(parentDetails.evidence.content, /Verified 42/);

  const { assignment: invalidReview } = await owner('/team/tasks/assign', {
    request_id: 'invalid-review', agent_id: 'member', title: 'Invalid review cleanup', runtime: 'codex',
  });
  let invalidChildId;
  const failure = await runAssignedTask({ request: memberApi, runtime: 'codex', delegate: true,
    execute: async ({ assignment, instructions }) => {
      if (assignment.parent_task_id) {
        invalidChildId = assignment.task_id;
        return { outcome: 'pass', evidence: 'A valid child result.' };
      }
      if (invalidChildId) return memberResult({ reviews: [] });
      assert.match(instructions, /you may delegate once/);
      return memberResult({ delegate: subtaskSpecs.slice(0, 1) });
    },
  });
  assert.equal(failure.state, 'review');
  assert.equal(failure.task_id, invalidReview.task_id);
  assert.equal(service.board.getTask(invalidChildId).lifecycle, 'canceled');
  assert.equal((await owner(`/team/tasks/detail?task_id=${invalidReview.task_id}`)).evidence.outcome, 'fail');

  const { assignment: rivalParent } = await owner('/team/tasks/assign', {
    request_id: 'concurrent-worker', agent_id: 'member', title: 'Review an existing child execution', runtime: 'codex',
  });
  const competingClaim = Promise.withResolvers();
  const finishCompetingChild = Promise.withResolvers();
  let competingWorker;
  let rivalChildId;
  const racingApi = async (route, body) => {
    const result = await memberApi(route, body);
    if (route === '/worker/subagents/create') {
      rivalChildId = result.assignment.task_id;
      competingWorker = runAssignedTask({ request: memberApi, runtime: 'codex', execute: async ({ assignment }) => {
        assert.equal(assignment.task_id, rivalChildId);
        competingClaim.resolve();
        await finishCompetingChild.promise;
        return { outcome: 'pass', evidence: 'The other worker returned 42.' };
      } });
      await Promise.race([competingClaim.promise, competingWorker]);
    }
    if (route === '/worker/subagents/list' && result.assignments[0].assignment.state === 'running') {
      finishCompetingChild.resolve();
    }
    return result;
  };
  const raceResult = await runAssignedTask({ request: racingApi, runtime: 'codex', delegate: true,
    execute: async ({ assignment, instructions }) => {
      assert.equal(assignment.task_id, rivalParent.task_id);
      if (!rivalChildId) return memberResult({ delegate: subtaskSpecs.slice(0, 1) });
      assert.match(instructions, /other worker returned 42/);
      return memberResult({ reviews: [{ task_id: rivalChildId, decision: 'accept', note: 'Verified the shared result' }],
        outcome: 'pass', evidence: 'Reviewed 42.' });
    },
  });
  assert.equal((await competingWorker).task_id, rivalChildId);
  assert.equal(service.board.getTask(rivalChildId).lifecycle, 'done');
  assert.equal(raceResult.state, 'review');
  assert.equal((await owner(`/team/tasks/detail?task_id=${rivalParent.task_id}`)).evidence.outcome, 'pass');
});
