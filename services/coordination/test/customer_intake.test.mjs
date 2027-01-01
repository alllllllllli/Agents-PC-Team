import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createCustomerIntakeRoutes } from '../src/customer_intake.js';
import { createProductTaskWorkflow } from '../src/product_task_workflow.js';
import { Board } from '../src/store.js';
import { TeamRegistry } from '../src/team_registry.js';

test('customer requests survive restart and show only the explicitly relayed accepted result', async (t) => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'agents-pc-team-customer-'));
  const accountId = 'personal-owner';
  const customer = { accountId, deviceId: 'customer-phone' };
  let board;
  let directory;
  let routes;

  function open() {
    board = new Board(path.join(dataDirectory, 'board.sqlite'));
    directory = new TeamRegistry(path.join(dataDirectory, 'registry.sqlite'), { accountId });
    const workflow = createProductTaskWorkflow({ board, directory });
    const intake = createCustomerIntakeRoutes({ board, directory, assignTask: workflow.assign,
      closeTaskChildren: workflow.closeTaskChildren });
    workflow.connectCustomerIntake(intake);
    routes = { ...workflow.routes, ...intake.routes };
  }

  function close() {
    directory?.close();
    directory = undefined;
    board?.close();
    board = undefined;
  }

  t.after(async () => {
    close();
    await rm(dataDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  open();

  const call = (route, body, identity = customer, params = {}) => routes[route].handle({ body, identity, params });
  const requestId = 'request-1';
  const submission = { request_id: requestId, message: 'Calculate 6 times 7.' };
  const readCustomer = (identity = customer) => call('GET /customer/requests/detail', undefined, identity, {
    request_id: requestId,
  }).request;
  const link = (taskId) => call('POST /team/requests/link', { request_id: requestId, task_id: taskId });
  const reply = (message) => call('POST /team/requests/relay', { request_id: requestId, message });
  const acceptedResult = 'The result is 42.';

  assert.equal(routes['POST /customer/requests'].auth, 'device');
  assert.equal(routes['POST /team/requests/link'].auth, 'owner');
  assert.equal(routes['POST /team/requests/relay'].auth, 'owner');
  assert.throws(() => readCustomer(), { code: 'REQUEST_NOT_FOUND' });
  const submitted = call('POST /customer/requests', submission).request;
  assert.deepEqual(submitted, {
    request_id: requestId,
    message: submission.message,
    collaboration_mode: 'captain',
    created_at: submitted.created_at,
    status: 'received',
    result: null,
    relayed_at: null,
  });
  assert.deepEqual(call('POST /customer/requests', submission).request, submitted);
  assert.throws(() => call('POST /customer/requests', { ...submission, collaboration_mode: 'swarm' }), { code: 'CONFLICT' });
  assert.throws(() => call('POST /customer/requests', { ...submission, collaboration_mode: 'other' }), { code: 'INVALID_FIELD' });
  assert.throws(() => call('POST /customer/requests', { ...submission, message: 'Different request.' }), { code: 'CONFLICT' });
  const otherAccount = { ...customer, accountId: 'another-owner' };
  assert.throws(() => readCustomer(otherAccount), { code: 'UNAUTHORIZED' });
  assert.throws(() => call('POST /customer/requests', submission, otherAccount), { code: 'UNAUTHORIZED' });
  assert.throws(() => link('invalid-task'), { code: 'TASK_NOT_FOUND' });
  assert.throws(() => reply(acceptedResult), { code: 'CONFLICT' });
  assert.equal(call('GET /team/requests').requests[0].status, 'received');

  const { code } = directory.issuePairingCode({});
  const workerDevice = directory.pair({ code, name: 'Member PC', platform: 'windows' });
  const worker = { accountId, deviceId: workerDevice.device_id };
  directory.upsertAgent({ agent_id: 'lead', name: 'Lead', role: 'lead' });
  directory.upsertAgent({
    agent_id: 'member', name: 'Member', role: 'member', parent_agent_id: 'lead', device_id: worker.deviceId,
  });
  const { assignment } = call('POST /team/tasks/assign', {
    request_id: 'assignment-1', agent_id: 'member', runtime: 'codex',
    title: 'Arithmetic', brief: 'Calculate 6 times 7.', acceptance: 'Verified result has 42.',
  });
  const taskId = assignment.task_id;
  const linked = link(taskId);
  assert.equal(linked.request.task_id, taskId);
  assert.deepEqual(link(taskId), linked);
  const secondRequest = { request_id: 'request-2', message: 'Second customer request.' };
  call('POST /customer/requests', secondRequest);
  assert.throws(() => call('POST /team/requests/link', { request_id: secondRequest.request_id, task_id: taskId }), {
    code: 'CONFLICT',
  });
  assert.deepEqual(readCustomer(worker), { ...submitted, status: 'in_progress' });

  const { attempt } = call('POST /worker/tasks/claim', { task_id: taskId }, worker);
  assert.throws(() => call('POST /worker/tasks/inbox', { task_id: taskId, attempt }, worker), { code: 'CONFLICT' });
  assert.throws(() => call('POST /worker/tasks/message', {
    task_id: taskId, attempt, to_task_id: taskId, message_id: 'captain-message', message: 'Hello.',
  }, worker), { code: 'CONFLICT' });
  const { assignment: review } = call('POST /worker/tasks/submit', {
    task_id: taskId, attempt, outcome: 'pass', evidence: 'Private runtime detail and verified result.',
  }, worker);
  assert.throws(() => reply(acceptedResult), { code: 'CONFLICT' });
  assert.deepEqual(readCustomer(), { ...submitted, status: 'in_progress' });
  call('POST /team/tasks/review', {
    task_id: taskId, decision: 'accept', evidence_id: review.evidence_id, note: 'Private lead review.',
  });
  const leadRequests = call('GET /team/requests').requests;
  assert.equal(leadRequests.find((request) => request.request_id === requestId).task_state, 'accepted');
  assert.deepEqual(readCustomer(), { ...submitted, status: 'in_progress' });
  const relayed = reply(acceptedResult);
  assert.deepEqual(reply(acceptedResult), relayed);
  assert.throws(() => reply('Changed reply.'), { code: 'CONFLICT' });

  close();
  open();
  assert.deepEqual(readCustomer(), {
    ...submitted, status: 'completed', result: acceptedResult, relayed_at: relayed.request.relayed_at,
  });
  assert.deepEqual(call('POST /customer/requests', submission).request, readCustomer());
  assert.deepEqual(reply(acceptedResult), relayed);

  for (let index = 1; index <= 30; index++) {
    call('POST /customer/requests', { request_id: `padded-${index}`, message: 'Populate history.' });
  }
  const page = call('GET /customer/requests');
  assert.equal(page.requests.length, 30);
  assert.equal(page.requests[0].request_id, 'padded-30');
  const nextPage = call('GET /customer/requests', undefined, worker, { cursor: String(page.next_cursor) });
  assert.deepEqual(nextPage.requests.map((request) => request.request_id), [secondRequest.request_id, requestId]);
  assert.equal(nextPage.next_cursor, null);
  assert.throws(() => call('GET /customer/requests', undefined, customer, { cursor: '4.5' }), { code: 'INVALID_FIELD' });
});

test('swarm messages are isolated by customer request, paired device and current execution attempt', async (t) => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'agents-pc-team-swarm-access-'));
  const accountId = 'personal-owner';
  const board = new Board(path.join(dataDirectory, 'board.sqlite'));
  const directory = new TeamRegistry(path.join(dataDirectory, 'registry.sqlite'), { accountId });
  t.after(async () => {
    directory.close();
    board.close();
    await rm(dataDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const workflow = createProductTaskWorkflow({ board, directory });
  const intake = createCustomerIntakeRoutes({ board, directory, assignTask: workflow.assign,
    closeTaskChildren: workflow.closeTaskChildren });
  workflow.connectCustomerIntake(intake);
  const routes = { ...workflow.routes, ...intake.routes };
  function call(route, body, identity = first) {
    return routes[route].handle({ body, identity });
  }
  function pair(agentId) {
    const { code } = directory.issuePairingCode({});
    const { device_id: deviceId } = directory.pair({ code, name: agentId, platform: 'windows' });
    directory.upsertAgent({ agent_id: agentId, name: agentId, role: 'member', parent_agent_id: 'lead', device_id: deviceId });
    return { accountId, deviceId, agentId };
  }
  directory.upsertAgent({ agent_id: 'lead', name: 'Lead', role: 'lead' });
  const first = pair('first');
  const second = pair('second');
  const third = pair('third');
  function createRequest(id, devices) {
    call('POST /customer/requests', { request_id: id, message: 'Compare calculations.', collaboration_mode: 'swarm' });
    return call('POST /team/requests/plan', {
      customer_request_id: id,
      tasks: devices.map(({ deviceId, agentId }) => ({ id: agentId, agent_id: agentId, expected_device_id: deviceId,
        title: `${agentId} calculation`, brief: 'Calculate 6 × 7.', acceptance: 'Give a result.' })),
    }).request.task_ids;
  }
  const [source, destination] = createRequest('same-request', [first, second]);
  const [, unrelated] = createRequest('other-request', [second, third]);
  const { attempt: sourceAttempt } = call('POST /worker/tasks/claim', { task_id: source });
  const inbox = (taskId, attempt, identity) => call('POST /worker/tasks/inbox', { task_id: taskId, attempt }, identity);
  const send = (target, changes = {}) => call('POST /worker/tasks/message', {
    task_id: source, attempt: sourceAttempt, to_task_id: target, message_id: 'peer-note', message: 'The result is 42.',
    ...changes,
  });
  assert.deepEqual(inbox(source, sourceAttempt).peers.map(({ task_id }) => task_id), [destination]);
  assert.throws(() => send(unrelated), { code: 'CONFLICT' });
  const sent = send(destination);
  assert.deepEqual(send(destination), sent);
  assert.throws(() => send(destination, { message: 'Different result.' }), { code: 'CONFLICT' });

  const { attempt: destinationAttempt } = call('POST /worker/tasks/claim', { task_id: destination }, second);
  assert.throws(() => inbox(destination, destinationAttempt), { code: 'UNAUTHORIZED' });
  assert.deepEqual(inbox(destination, destinationAttempt, second).messages.map((message) => ({ ...message })), [{
    id: sent.id, from_task_id: source, from_agent_id: first.agentId, message: 'The result is 42.',
  }]);
  board.db.prepare('UPDATE task SET lease_until = ? WHERE task_id = ?').run(Date.now() - 1, destination);
  assert.throws(() => inbox(destination, destinationAttempt, second), { code: 'CONFLICT' });
  assert.throws(() => send(destination, { message_id: 'after-expiry' }), { code: 'CONFLICT' });
  const { attempt: nextAttempt } = call('POST /worker/tasks/claim', { task_id: destination }, second);
  assert.notEqual(nextAttempt, destinationAttempt);
  assert.deepEqual(inbox(destination, nextAttempt, second).messages, []);
  assert.throws(() => inbox(destination, destinationAttempt, second), { code: 'CONFLICT' });
});
