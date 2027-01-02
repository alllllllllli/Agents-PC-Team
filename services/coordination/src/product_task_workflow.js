import { randomUUID } from 'node:crypto';

import { assertNonEmptyString, OUTCOMES, taskReady, TeamError, TERMINAL } from './domain.js';
import { normalizeMemoryRefs } from './openviking_memory.js';
import { blobRef } from './refs.js';
import { isAssignmentDetail, isRoster, isWorkerAssignments, ReviewDecision, Runtime } from './coordination_contracts.generated.js';

const leaseMs = 90_000;
const MAX_EVIDENCE_BYTES = 80_000;
const MAX_SUBAGENTS_PER_ATTEMPT = 4;
const MAX_DEPENDENCY_EVIDENCE_CHARS = 4000;
const MAX_DIRECT_MESSAGES_PER_ATTEMPT = 12;
const MAX_DIRECT_MESSAGE_LENGTH = 1000;

function identifier(value, field) {
  return assertNonEmptyString(value, field, 128);
}

function conflict(message) {
  throw new TeamError('CONFLICT', message);
}

function unauthorized() {
  throw new TeamError('UNAUTHORIZED', 'The authenticated device does not own this assignment');
}

export function createProductTaskWorkflow({ board, directory, readMemory }) {
  const db = board.db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS product_task_assignment (
      task_id TEXT PRIMARY KEY REFERENCES task(task_id),
      device_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      runtime TEXT NOT NULL CHECK (runtime IN ('codex', 'opencode', 'manual')),
      state TEXT NOT NULL CHECK (state IN ('assigned', 'running', 'review', 'accepted')),
      attempt TEXT,
      evidence_id INTEGER,
      review_note TEXT,
      UNIQUE (attempt)
    );
    CREATE INDEX IF NOT EXISTS product_task_device ON product_task_assignment(device_id, state);
    CREATE TABLE IF NOT EXISTS product_subagent_task (
      task_id TEXT PRIMARY KEY REFERENCES product_task_assignment(task_id),
      parent_task_id TEXT NOT NULL REFERENCES product_task_assignment(task_id),
      parent_agent_id TEXT NOT NULL,
      parent_attempt TEXT NOT NULL,
      request_id TEXT NOT NULL,
      name TEXT NOT NULL,
      UNIQUE (parent_task_id, parent_attempt, request_id)
    );
    CREATE TABLE IF NOT EXISTS product_task_memory (
      task_id TEXT NOT NULL REFERENCES product_task_assignment(task_id),
      uri TEXT NOT NULL,
      PRIMARY KEY (task_id, uri)
    );
    CREATE TABLE IF NOT EXISTS product_task_evidence_input (
      task_id TEXT NOT NULL REFERENCES product_task_assignment(task_id),
      dependency_id TEXT NOT NULL REFERENCES product_task_assignment(task_id),
      PRIMARY KEY (task_id, dependency_id)
    );
    CREATE TABLE IF NOT EXISTS product_swarm_message (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_task_id TEXT NOT NULL REFERENCES product_task_assignment(task_id),
      from_agent_id TEXT NOT NULL,
      from_attempt TEXT NOT NULL,
      message_id TEXT NOT NULL,
      to_task_id TEXT NOT NULL REFERENCES product_task_assignment(task_id),
      to_agent_id TEXT NOT NULL,
      to_device_id TEXT NOT NULL,
      to_attempt TEXT,
      message TEXT NOT NULL,
      UNIQUE (from_attempt, message_id)
    );
    CREATE INDEX IF NOT EXISTS product_swarm_inbox ON product_swarm_message (to_task_id, to_attempt, id);
  `);
  let customerIntake;
  const assignmentById = db.prepare('SELECT * FROM product_task_assignment WHERE task_id = ?');
  const insertAssignment = db.prepare(`
    INSERT INTO product_task_assignment (task_id, device_id, agent_id, runtime, state) VALUES (?, ?, ?, ?, 'assigned')
  `);
  const subagentByTask = db.prepare('SELECT * FROM product_subagent_task WHERE task_id = ?');
  const childTasks = db.prepare(`
    SELECT s.*, t.lifecycle
    FROM product_subagent_task s JOIN task t ON t.task_id = s.task_id
    WHERE s.parent_task_id = ? ORDER BY t.created_at, s.task_id
  `);
  const activeSubagents = db.prepare(`
    SELECT s.name, s.parent_agent_id, s.parent_task_id, s.parent_attempt, a.task_id,
           a.device_id, a.agent_id, a.state, t.lease_until
    FROM product_subagent_task s JOIN product_task_assignment a ON a.task_id = s.task_id
    JOIN task t ON t.task_id = s.task_id
    WHERE t.lifecycle NOT IN ('done', 'canceled')
    ORDER BY s.name, a.agent_id
  `);
  const assignmentsForDevice = db.prepare(`
    SELECT a.* FROM product_task_assignment a JOIN task t ON t.task_id = a.task_id
    WHERE a.device_id = ? AND a.state IN ('assigned', 'running')
      AND t.lifecycle NOT IN ('done', 'canceled') ORDER BY t.created_at, a.task_id
  `);
  const activeWork = db.prepare(`
    SELECT a.agent_id, a.device_id, a.task_id
    FROM product_task_assignment a JOIN task t ON t.task_id = a.task_id
    WHERE a.state = 'running' AND t.lifecycle = 'working'
      AND t.lease_owner = a.agent_id AND t.lease_until > ?
    ORDER BY t.created_at, a.task_id
  `);
  const memoryForTask = db.prepare('SELECT uri FROM product_task_memory WHERE task_id = ?');
  const grantMemory = db.prepare('INSERT INTO product_task_memory (task_id, uri) VALUES (?, ?)');
  const clearMemory = db.prepare('DELETE FROM product_task_memory WHERE task_id = ?');
  const grantEvidence = db.prepare('INSERT INTO product_task_evidence_input (task_id, dependency_id) VALUES (?, ?)');
  const evidenceInputs = db.prepare('SELECT dependency_id FROM product_task_evidence_input WHERE task_id = ?');
  const priorMessage = db.prepare(`SELECT id, to_task_id, message FROM product_swarm_message
    WHERE from_attempt = ? AND message_id = ?`);
  const messagesSent = db.prepare('SELECT count(*) AS total FROM product_swarm_message WHERE from_attempt = ?');
  const insertMessage = db.prepare(`INSERT INTO product_swarm_message
    (from_task_id, from_agent_id, from_attempt, message_id, to_task_id, to_agent_id, to_device_id, to_attempt, message)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const deliverPendingMessages = db.prepare(`UPDATE product_swarm_message SET to_attempt = ?
    WHERE to_task_id = ? AND to_attempt IS NULL AND to_agent_id = ? AND to_device_id = ?`);
  // Keep the idempotency record while making pending messages undeliverable after reassignment.
  const discardPendingMessages = db.prepare(`UPDATE product_swarm_message SET to_attempt = ''
    WHERE to_task_id = ? AND to_attempt IS NULL`);
  const attemptInbox = db.prepare(`SELECT id, from_task_id, from_agent_id, message FROM product_swarm_message
    WHERE to_task_id = ? AND to_attempt = ? ORDER BY id`);

  function memoryRefs(taskId) {
    return memoryForTask.all(taskId).map(({ uri }) => uri).sort();
  }

  function configuredRefs(value) {
    const refs = normalizeMemoryRefs(value);
    if (refs.length && !readMemory) throw new TeamError('MEMORY_UNAVAILABLE', 'OpenViking is not configured');
    return refs;
  }

  function assertMemoryScope(taskId, refs) {
    const current = memoryRefs(taskId);
    if (refs.some((uri) => !current.includes(uri))) {
      throw new TeamError('UNAUTHORIZED', 'The task does not grant access to this memory reference');
    }
  }

  function view(record) {
    const { attempt, ...assignment } = record;
    const task = board.getTaskView(assignment.task_id);
    const refs = memoryRefs(assignment.task_id);
    if (refs.length) assignment.memory_refs = refs;
    const child = subagentByTask.get(assignment.task_id);
    assignment.collaboration_mode = taskScope(assignment.task_id)?.collaboration_mode ?? 'captain';
    if (child) {
      return { ...assignment, task, parent_task_id: child.parent_task_id, parent_agent_id: child.parent_agent_id };
    }
    return { ...assignment, task };
  }

  function readAssignment(taskId) {
    const row = assignmentById.get(identifier(taskId, 'task_id'));
    if (!row) throw new TeamError('TASK_NOT_FOUND', 'Task assignment was not found');
    return row;
  }

  function deviceAssignment(identity, taskId) {
    const row = readAssignment(taskId);
    if (identity.accountId !== directory.accountId || identity.deviceId !== row.device_id) unauthorized();
    const child = subagentByTask.get(taskId);
    if (child) {
      requireParent(identity, child.parent_task_id, child.parent_attempt);
      return row;
    }
    const roster = directory.roster(identity);
    if (!roster.agents.some((agent) => agent.agent_id === row.agent_id && agent.device_id === row.device_id
        && (agent.role === 'member' || agent.role === 'subagent'))) unauthorized();
    return row;
  }

  function activeAttempt(identity, body) {
    const row = deviceAssignment(identity, body.task_id);
    if (row.attempt === null || row.attempt !== body.attempt) conflict('This execution attempt is no longer current');
    return row;
  }

  function requireParent(identity, parentTaskId, attempt) {
    const parent = readAssignment(parentTaskId);
    if (subagentByTask.get(parent.task_id)) unauthorized();
    deviceAssignment(identity, parent.task_id);
    const actor = directory.roster(identity).agents.find((agent) => agent.agent_id === parent.agent_id);
    if (actor?.role !== 'member') unauthorized();
    if (parent.attempt !== attempt || !leaseIsCurrent(parent, Date.now())) {
      conflict('The creating member must hold the current parent task lease');
    }
    return parent;
  }

  function leaseIsCurrent(assignment, now) {
    const task = board.getTask(assignment.task_id);
    return assignment.state === 'running' && task.lifecycle === 'working'
      && task.lease_owner === assignment.agent_id && task.lease_until > now;
  }

  function taskScope(taskId) {
    const child = subagentByTask.get(taskId);
    return customerIntake?.collaborationScope(child?.parent_task_id ?? taskId);
  }

  function swarmAttempt(identity, body) {
    const row = activeAttempt(identity, body);
    if (!leaseIsCurrent(row, Date.now())) conflict('The execution lease has expired');
    const scope = taskScope(row.task_id);
    if (scope?.collaboration_mode !== 'swarm') conflict('Direct messages are available only in swarm mode');
    return { row, scope };
  }

  function eligibleSwarmPeers(row, scope) {
    const planned = customerIntake.collaborationTasks(scope.sequence);
    const roots = planned.length ? planned : [scope.task_id];
    const roster = directory.roster({ accountId: directory.accountId });
    const devices = new Set(roster.devices.map(({ device_id }) => device_id));
    const agents = new Map(roster.agents.filter(({ role }) => role !== 'lead').map((agent) => [agent.agent_id, agent]));
    const tasks = board.readAllTasks();
    const now = Date.now();
    const candidates = [];
    for (const rootId of roots) {
      const parent = assignmentById.get(rootId);
      const agent = agents.get(parent.agent_id);
      if (agent?.device_id !== parent.device_id || !devices.has(parent.device_id)) continue;
      candidates.push(parent);
      if (agent.role === 'member' && leaseIsCurrent(parent, now)) {
        for (const child of openChildren(rootId)) {
          if (child.parent_attempt === parent.attempt) candidates.push(assignmentById.get(child.task_id));
        }
      }
    }
    return candidates.filter((candidate) => candidate.task_id !== row.task_id).flatMap((candidate) => {
      const task = board.getTask(candidate.task_id);
      const canStart = candidate.state === 'assigned' && !TERMINAL.has(task.lifecycle) && taskReady(tasks, task)
        && (task.lease_until === null || task.lease_until <= now || task.lease_owner === candidate.agent_id);
      if (canStart || leaseIsCurrent(candidate, now)) return [{ candidate, title: task.title }];
      return [];
    });
  }

  function readSwarmInbox(identity, body) {
    const { row, scope } = swarmAttempt(identity, body);
    const peers = eligibleSwarmPeers(row, scope).map(({ candidate, title }) => ({
      task_id: candidate.task_id, agent_id: candidate.agent_id, title,
    }));
    return { peers, messages: attemptInbox.all(row.task_id, row.attempt) };
  }

  function sendSwarmMessage(identity, body) {
    const target = identifier(body.to_task_id, 'to_task_id');
    const messageId = identifier(body.message_id, 'message_id');
    const message = assertNonEmptyString(body.message, 'message', MAX_DIRECT_MESSAGE_LENGTH);
    return board.tx(() => {
      const { row, scope } = swarmAttempt(identity, body);
      const prior = priorMessage.get(row.attempt, messageId);
      if (prior) {
        if (prior.to_task_id !== target || prior.message !== message) conflict('This message ID already has different content');
        return { id: prior.id };
      }
      const peer = eligibleSwarmPeers(row, scope).find(({ candidate }) => candidate.task_id === target)?.candidate;
      if (!peer) conflict('The destination is not an eligible peer on this request');
      if (messagesSent.get(row.attempt).total >= MAX_DIRECT_MESSAGES_PER_ATTEMPT) conflict('The message limit has been reached');
      const result = insertMessage.run(row.task_id, row.agent_id, row.attempt, messageId,
        peer.task_id, peer.agent_id, peer.device_id, peer.attempt, message);
      return { id: result.lastInsertRowid };
    });
  }

  function teamRoster(identity) {
    const roster = directory.roster(identity);
    const online = new Set(roster.devices.filter((device) => device.presence === 'online').map((device) => device.device_id));
    const reported = new Map(roster.agents.filter((agent) => online.has(agent.device_id))
      .map((agent) => [agent.agent_id, agent]));
    const activeTasks = new Map();
    for (const task of activeWork.all(Date.now())) {
      const agent = reported.get(task.agent_id);
      if (agent?.device_id === task.device_id
          && (!activeTasks.has(agent.agent_id) || agent.current_task_id === task.task_id)) {
        activeTasks.set(agent.agent_id, task.task_id);
      }
    }
    const agents = roster.agents.map((agent) => {
      const taskId = activeTasks.get(agent.agent_id);
      if (taskId !== undefined) return { ...agent, status: 'working', current_task_id: taskId };
      if (agent.status !== 'working' || agent.current_task_id === null) return agent;
      // A device may report activity for work outside the product task board.
      if (!assignmentById.get(agent.current_task_id)) return agent;
      return { ...agent, status: 'idle', current_task_id: null };
    });
    return { ...roster, agents };
  }

  function openChildren(taskId) {
    return childTasks.all(taskId).filter((child) => !TERMINAL.has(child.lifecycle));
  }

  function closeChildren(parent, reason) {
    for (const child of openChildren(parent.task_id)) {
      board.cancelTask(child.task_id, parent.agent_id, reason);
    }
  }

  function createSubagent(identity, body) {
    const requestId = identifier(body.request_id, 'request_id');
    const name = assertNonEmptyString(body.name, 'name', 120);
    const title = assertNonEmptyString(body.title, 'title', 200);
    const brief = body.brief == null || body.brief === '' ? '' : assertNonEmptyString(body.brief, 'brief', 4000);
    const acceptance = body.acceptance == null || body.acceptance === ''
      ? '' : assertNonEmptyString(body.acceptance, 'acceptance', 4000);
    const refs = configuredRefs(body.memory_refs);
    return board.tx(() => {
      const parent = requireParent(identity, body.parent_task_id, body.parent_attempt);
      assertMemoryScope(parent.task_id, refs);
      const runtime = body.runtime ?? parent.runtime;
      if (!Runtime.includes(runtime)) {
        throw new TeamError('INVALID_FIELD', 'runtime must be codex, opencode, or manual');
      }
      const children = childTasks.all(parent.task_id).filter((child) => child.parent_attempt === parent.attempt);
      const prior = children.find((child) => child.request_id === requestId);
      if (prior) {
        const assignment = view(readAssignment(prior.task_id));
        if (prior.name !== name || assignment.runtime !== runtime || assignment.task.title !== title
            || assignment.task.brief !== brief || assignment.task.acceptance !== acceptance
            || JSON.stringify(memoryRefs(prior.task_id)) !== JSON.stringify(refs)) {
          conflict('This request ID is already used by a different subagent');
        }
        return { assignment };
      }
      if (children.length >= MAX_SUBAGENTS_PER_ATTEMPT) conflict('The parent attempt has reached its subagent limit');
      const { task } = board.createTask({ title, brief, acceptance, requestId: null }, parent.agent_id);
      const agentId = `subagent-${randomUUID()}`;
      insertAssignment.run(task.task_id, parent.device_id, agentId, runtime);
      for (const uri of refs) grantMemory.run(task.task_id, uri);
      db.prepare(`INSERT INTO product_subagent_task
        (task_id, parent_task_id, parent_agent_id, parent_attempt, request_id, name) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(task.task_id, parent.task_id, parent.agent_id, parent.attempt, requestId, name);
      board.appendEvent('product.subagent.created', task.task_id, parent.agent_id, {
        agent_id: agentId, parent_task_id: parent.task_id, device_id: parent.device_id,
      });
      return { assignment: view(readAssignment(task.task_id)) };
    });
  }

  function assign(body, customerRequestId = null, { plan = false } = {}) {
    const requestId = identifier(body.request_id, 'request_id');
    const agentId = identifier(body.agent_id, 'agent_id');
    const title = assertNonEmptyString(body.title, 'title', 200);
    const brief = body.brief == null || body.brief === '' ? '' : assertNonEmptyString(body.brief, 'brief', 4000);
    const acceptance = body.acceptance == null || body.acceptance === ''
      ? '' : assertNonEmptyString(body.acceptance, 'acceptance', 4000);
    const runtime = body.runtime ?? 'manual';
    const refs = configuredRefs(body.memory_refs);
    if (!Runtime.includes(runtime)) {
      throw new TeamError('INVALID_FIELD', 'runtime must be codex, opencode, or manual');
    }
    const roster = teamRoster({ accountId: directory.accountId });
    const lead = roster.agents.find((agent) => agent.role === 'lead');
    const target = roster.agents.find((agent) => agent.agent_id === agentId
      && (plan ? agent.role === 'member' : agent.role !== 'lead'));
    if (!lead || !target?.device_id || !roster.devices.some((device) => device.device_id === target.device_id)) {
      throw new TeamError('INVALID_FIELD', 'A lead and a member on a paired device are required');
    }
    const taskRequestId = plan ? `product-customer-plan:${JSON.stringify([customerRequestId, requestId])}`
      : customerRequestId === null ? `product:${requestId}`
        : `product-customer:${JSON.stringify([customerRequestId, requestId])}`;
    return board.tx(() => {
      const { task, deduped } = board.createTask({
        title, brief, acceptance,
        blockedBy: body.blocked_by ?? [],
        requestId: taskRequestId,
      }, lead.agent_id);
      const prior = assignmentById.get(task.task_id);
      if (prior) {
        if (prior.agent_id !== agentId || prior.runtime !== runtime || task.title !== title
            || task.brief !== brief || task.acceptance !== acceptance
            || JSON.stringify(task.blockedBy) !== JSON.stringify(body.blocked_by ?? [])
            || JSON.stringify(memoryRefs(task.task_id)) !== JSON.stringify(refs)) {
          conflict('This request ID is already used by a different assignment');
        }
        return { assignment: view(prior) };
      }
      if (deduped) conflict('This request ID is already used by another task');
      if (Object.hasOwn(body, 'expected_device_id')
          && (target.device_id !== body.expected_device_id || target.status !== 'idle'
            || (plan && !roster.devices.some((device) => device.device_id === target.device_id && device.presence === 'online')))) {
        conflict('The scheduled member is no longer available on the expected device');
      }
      insertAssignment.run(task.task_id, target.device_id, agentId, runtime);
      for (const uri of refs) grantMemory.run(task.task_id, uri);
      if (plan) {
        for (const dependencyId of task.blockedBy) grantEvidence.run(task.task_id, dependencyId);
      }
      board.appendEvent('product.task.assigned', task.task_id, lead.agent_id, { agent_id: agentId, device_id: target.device_id });
      return { assignment: view(readAssignment(task.task_id)) };
    });
  }

  function dependencyEvidence(task) {
    return evidenceInputs.all(task.task_id)
      .filter(({ dependency_id }) => task.blockedBy.includes(dependency_id))
      .map(({ dependency_id }) => {
        const { assignment, evidence } = details(dependency_id);
        if (assignment.state !== 'accepted' || !evidence?.content) {
          conflict('A planned dependency is missing accepted evidence');
        }
        return {
          task_id: dependency_id,
          title: assignment.task.title,
          content: evidence.content.slice(0, MAX_DEPENDENCY_EVIDENCE_CHARS),
          truncated: evidence.content.length > MAX_DEPENDENCY_EVIDENCE_CHARS,
        };
      });
  }

  function claim(identity, body) {
    return board.tx(() => {
      const row = deviceAssignment(identity, body.task_id);
      const task = board.getTaskView(row.task_id);
      if (row.state === 'review' || row.state === 'accepted'
          || (row.state === 'running' && task.lease_until > Date.now())) conflict('This assignment is already claimed or closed');
      if (!taskReady(board.readAllTasks(), task)) {
        throw new TeamError('BLOCKED_BY_DEPS', 'This assignment has unfinished task dependencies');
      }
      const dependencies = dependencyEvidence(task);
      if (row.state === 'running') closeChildren(row, 'Parent execution was reclaimed');
      const attempt = randomUUID();
      board.claimTask(row.task_id, row.agent_id, { leaseMs, identity: null, expectedRevision: task.version });
      db.prepare(`UPDATE product_task_assignment SET state = 'running', attempt = ?, evidence_id = NULL
        WHERE task_id = ?`).run(attempt, row.task_id);
      deliverPendingMessages.run(attempt, row.task_id, row.agent_id, row.device_id);
      return {
        assignment: view(readAssignment(row.task_id)), attempt, lease_ms: leaseMs,
        ...(dependencies.length ? { dependency_evidence: dependencies } : {}),
      };
    });
  }

  function renew(identity, body) {
    return board.tx(() => {
      const row = activeAttempt(identity, body);
      if (row.state !== 'running' || board.getTaskView(row.task_id).lease_until <= Date.now()) {
        conflict('The execution lease has expired');
      }
      board.heartbeat(row.task_id, row.agent_id, { leaseMs, identity: null });
      return { lease_ms: leaseMs };
    });
  }

  async function readTaskMemory(identity, body) {
    const [uri] = configuredRefs([body.uri]);
    const authorize = () => {
      const row = activeAttempt(identity, body);
      if (!leaseIsCurrent(row, Date.now())) conflict('The execution lease has expired');
      assertMemoryScope(row.task_id, [uri]);
    };
    authorize();
    const content = await readMemory(uri);
    directory.assertActive(identity);
    authorize();
    return { uri, content };
  }

  function submit(identity, body) {
    const output = Buffer.from(assertNonEmptyString(body.evidence, 'evidence', MAX_EVIDENCE_BYTES), 'utf8');
    if (output.length > MAX_EVIDENCE_BYTES || !OUTCOMES.includes(body.outcome)) {
      throw new TeamError('INVALID_FIELD', 'Evidence is too large or the outcome is unsupported');
    }
    return board.tx(() => {
      const row = activeAttempt(identity, body);
      const task = board.getTask(row.task_id);
      if (task.lifecycle === 'canceled') conflict('This assignment was canceled');
      if (row.state === 'review' || row.state === 'accepted') return { assignment: view(row) };
      if (row.state !== 'running' || task.lease_until <= Date.now()) {
        conflict('The execution lease has expired');
      }
      if (openChildren(row.task_id).length > 0) conflict('Review or cancel outstanding subagent tasks before submitting');
      const evidence = board.reportEvidence(row.task_id, {
        executed: true,
        outcome: body.outcome,
        note: body.note ?? 'Device execution evidence',
        evidenceRef: blobRef(board.backend.putBlob(output).sha256),
      }, row.agent_id);
      db.prepare(`UPDATE product_task_assignment SET state = 'review', evidence_id = ? WHERE task_id = ?`)
        .run(evidence.evidence_id, row.task_id);
      return { assignment: view(readAssignment(row.task_id)) };
    });
  }

  function reviewEvidence(row, body, reviewerId) {
    if (!ReviewDecision.includes(body.decision)) {
      throw new TeamError('INVALID_FIELD', 'decision must be accept or return');
    }
    if (row.state === 'accepted' && body.decision === 'accept' && body.evidence_id === row.evidence_id) {
      return { assignment: view(row) };
    }
    if (board.getTask(row.task_id).lifecycle === 'canceled') conflict('This assignment was canceled');
    if (row.state !== 'review' || body.evidence_id !== row.evidence_id) conflict('Evidence has changed or is not ready');
    const note = body.note == null ? null : assertNonEmptyString(body.note, 'note', 2000);
    if (body.decision === 'accept') {
      const current = board.listEvidence(row.task_id).filter((entry) => entry.admissible === 1).at(-1);
      if (current?.evidence_id !== row.evidence_id) conflict('The current evidence must be reviewed');
      board.completeTask(row.task_id, reviewerId);
      db.prepare(`UPDATE product_task_assignment SET state = 'accepted', review_note = ? WHERE task_id = ?`)
        .run(note, row.task_id);
    } else {
      db.prepare(`UPDATE product_task_assignment SET state = 'assigned', attempt = NULL, review_note = ? WHERE task_id = ?`)
        .run(note, row.task_id);
      board.appendEvent('product.task.returned', row.task_id, reviewerId, { evidence_id: row.evidence_id, note });
    }
    return { assignment: view(readAssignment(row.task_id)) };
  }

  function review(body) {
    const lead = directory.roster({ accountId: directory.accountId }).agents.find((agent) => agent.role === 'lead');
    if (!lead) throw new TeamError('INVALID_FIELD', 'No lead agent is configured');
    return board.tx(() => {
      const row = readAssignment(body.task_id);
      if (subagentByTask.get(row.task_id)) conflict('The creating member reviews subagent evidence');
      return reviewEvidence(row, body, lead.agent_id);
    });
  }

  function ownedChild(identity, body) {
    const row = readAssignment(body.task_id);
    const child = subagentByTask.get(row.task_id);
    if (!child) unauthorized();
    const parent = requireParent(identity, child.parent_task_id, body.parent_attempt);
    if (parent.attempt !== child.parent_attempt) conflict('This subagent belongs to an earlier parent execution');
    return { row, parent };
  }

  function listSubagents(identity, body) {
    const parent = requireParent(identity, body.parent_task_id, body.parent_attempt);
    return { assignments: childTasks.all(parent.task_id).filter((child) => child.parent_attempt === parent.attempt)
      .map((child) => ({ ...details(child.task_id), name: child.name })) };
  }

  function reviewSubagent(identity, body) {
    return board.tx(() => {
      const { row, parent } = ownedChild(identity, body);
      return reviewEvidence(row, body, parent.agent_id);
    });
  }

  function cancelSubagent(identity, body) {
    const reason = body.note == null ? 'Creating member canceled the subagent task'
      : assertNonEmptyString(body.note, 'note', 2000);
    return board.tx(() => {
      const { row, parent } = ownedChild(identity, body);
      const task = board.getTaskView(row.task_id);
      if (task.lifecycle !== 'canceled') {
        board.cancelTask(row.task_id, parent.agent_id, reason);
      }
      return { assignment: view(row) };
    });
  }

  function details(taskId) {
    const row = readAssignment(taskId);
    const evidence = board.listEvidence(row.task_id).find((entry) => entry.evidence_id === row.evidence_id);
    const content = evidence?.ref_sha256 ? board.backend.getBlob(evidence.ref_sha256)?.bytes.toString('utf8') : null;
    return { assignment: view(row), evidence: evidence ? { ...evidence, content: content ?? null } : null };
  }

  function reassign(body) {
    const agentId = identifier(body.agent_id, 'agent_id');
    const refs = configuredRefs(body.memory_refs);
    const roster = directory.roster({ accountId: directory.accountId });
    const lead = roster.agents.find((agent) => agent.role === 'lead');
    const target = roster.agents.find((agent) => agent.agent_id === agentId && agent.role !== 'lead');
    if (!lead || !target?.device_id || !roster.devices.some((device) => device.device_id === target.device_id)) {
      throw new TeamError('INVALID_FIELD', 'A lead and a member on a paired device are required');
    }
    return board.tx(() => {
      const row = readAssignment(body.task_id);
      if (subagentByTask.get(row.task_id)) conflict('A subagent task belongs to its creating member');
      const task = board.getTaskView(row.task_id);
      if (row.state === 'accepted' || row.state === 'review' || ['done', 'canceled'].includes(task.lifecycle)) {
        conflict('Only a task awaiting execution can be reassigned');
      }
      if (row.state === 'assigned' && row.agent_id === agentId && row.device_id === target.device_id) {
        if (Object.hasOwn(body, 'memory_refs') && JSON.stringify(memoryRefs(row.task_id)) !== JSON.stringify(refs)) {
          conflict('This assignment has already been transferred with different memory references');
        }
        return { assignment: view(row) };
      }
      if (task.lease_until > Date.now()) conflict('The previous execution lease is still active');
      closeChildren(row, 'Parent task was reassigned');
      clearMemory.run(row.task_id);
      discardPendingMessages.run(row.task_id);
      db.prepare(`UPDATE product_task_assignment SET agent_id = ?, device_id = ?, state = 'assigned',
        attempt = NULL, evidence_id = NULL WHERE task_id = ?`).run(agentId, target.device_id, row.task_id);
      for (const uri of refs) grantMemory.run(row.task_id, uri);
      board.appendEvent('product.task.reassigned', row.task_id, lead.agent_id, {
        previous_agent_id: row.agent_id, previous_device_id: row.device_id, agent_id: agentId, device_id: target.device_id,
      });
      return { assignment: view(readAssignment(row.task_id)) };
    });
  }

  function availableAssignments(identity) {
    if (identity.accountId !== directory.accountId) unauthorized();
    const allowedAgents = new Map(directory.roster(identity).agents
      .filter((agent) => agent.device_id === identity.deviceId && agent.role !== 'lead')
      .map((agent) => [agent.agent_id, agent.role]));
    const tasks = board.readAllTasks();
    const now = Date.now();
    return assignmentsForDevice.all(identity.deviceId)
      .filter((item) => {
        const child = subagentByTask.get(item.task_id);
        if (!child) return allowedAgents.has(item.agent_id);
        const parent = assignmentById.get(child.parent_task_id);
        return parent.device_id === identity.deviceId && allowedAgents.get(parent.agent_id) === 'member'
          && parent.attempt === child.parent_attempt && leaseIsCurrent(parent, now);
      })
      .map(view)
      .filter(({ state, agent_id: agentId, task }) => taskReady(tasks, task)
        && (task.lease_until === null || task.lease_until <= now
          || (state === 'assigned' && task.lease_owner === agentId)));
  }

  function subagentsForRoster(roster) {
    const now = Date.now();
    const devices = new Map(roster.devices.map((device) => [device.device_id, device.presence]));
    const members = new Map(roster.agents.filter((agent) => agent.role === 'member')
      .map((agent) => [agent.agent_id, agent.device_id]));
    const agents = [];
    for (const child of activeSubagents.all()) {
      const parent = assignmentById.get(child.parent_task_id);
      if (members.get(child.parent_agent_id) !== child.device_id || parent.attempt !== child.parent_attempt
          || !leaseIsCurrent(parent, now) || !devices.has(child.device_id)) continue;
      let status = 'idle';
      if (devices.get(child.device_id) !== 'online') status = 'offline';
      else if (child.state === 'review') status = 'waiting';
      else if (child.state === 'running' && child.lease_until > now) status = 'working';
      agents.push({
        agent_id: child.agent_id, name: child.name, role: 'subagent', parent_agent_id: child.parent_agent_id,
        device_id: child.device_id, status, current_task_id: child.task_id, parent_task_id: child.parent_task_id,
        temporary: true,
      });
    }
    return agents;
  }

  function teamRosterResponse(identity, { includeSubagents = false } = {}) {
    const roster = teamRoster(identity);
    if (includeSubagents) roster.agents = [...roster.agents, ...subagentsForRoster(roster)];
    if (!isRoster(roster)) throw new Error('Team roster response does not match the coordination contract');
    return roster;
  }

  function taskDetailResponse(taskId) {
    const response = details(taskId);
    if (!isAssignmentDetail(response)) throw new Error('Task detail response does not match the coordination contract');
    return response;
  }

  function workerAssignmentsResponse(identity) {
    const response = { assignments: availableAssignments(identity) };
    if (!isWorkerAssignments(response)) throw new Error('Worker assignments response does not match the coordination contract');
    return response;
  }

  const routes = {
    'GET /team/agents': { auth: 'owner', handle: () => teamRosterResponse({ accountId: directory.accountId }) },
    'POST /team/tasks/assign': { auth: 'owner', handle: ({ body }) => assign(body) },
    'POST /team/tasks/reassign': { auth: 'owner', handle: ({ body }) => reassign(body) },
    'GET /team/tasks/detail': { auth: 'owner', handle: ({ params }) => taskDetailResponse(params.task_id) },
    'POST /team/tasks/review': { auth: 'owner', handle: ({ body }) => review(body) },
    'GET /worker/tasks': { auth: 'device', handle: ({ identity }) => workerAssignmentsResponse(identity) },
    'POST /worker/tasks/claim': { auth: 'device', handle: ({ identity, body }) => claim(identity, body) },
    'POST /worker/tasks/heartbeat': { auth: 'device', handle: ({ identity, body }) => renew(identity, body) },
    'POST /worker/tasks/memory': { auth: 'device', handle: ({ identity, body }) => readTaskMemory(identity, body) },
    'POST /worker/tasks/inbox': { auth: 'device', handle: ({ identity, body }) => readSwarmInbox(identity, body) },
    'POST /worker/tasks/message': { auth: 'device', handle: ({ identity, body }) => sendSwarmMessage(identity, body) },
    'POST /worker/tasks/submit': { auth: 'device', handle: ({ identity, body }) => submit(identity, body) },
    'POST /worker/subagents/list': { auth: 'device', handle: ({ identity, body }) => listSubagents(identity, body) },
    'POST /worker/subagents/create': { auth: 'device', handle: ({ identity, body }) => createSubagent(identity, body) },
    'POST /worker/subagents/review': { auth: 'device', handle: ({ identity, body }) => reviewSubagent(identity, body) },
    'POST /worker/subagents/cancel': { auth: 'device', handle: ({ identity, body }) => cancelSubagent(identity, body) },
  };
  return { assign, routes, teamRosterResponse,
    connectCustomerIntake: (intake) => { customerIntake = intake; },
    closeTaskChildren: (taskId, reason) => closeChildren(readAssignment(taskId), reason) };
}
