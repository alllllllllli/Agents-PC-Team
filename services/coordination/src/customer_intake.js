import { assertNonEmptyString, TeamError, TERMINAL } from './domain.js';
import { normalizeMemoryRefs } from './openviking_memory.js';
import { CollaborationMode } from './coordination_contracts.generated.js';

const PAGE_SIZE = 30;
const MAX_CLARIFICATIONS = 8;
const MAX_PLAN_TASKS = 4;

function readPlan(tasks) {
  if (!Array.isArray(tasks) || tasks.length < 2 || tasks.length > MAX_PLAN_TASKS) {
    throw new TeamError('INVALID_FIELD', 'A request plan must contain two to four tasks');
  }
  const ids = new Set();
  const devices = new Set();
  const result = tasks.map((task) => {
    const id = assertNonEmptyString(task?.id, 'id', 64);
    const deviceId = assertNonEmptyString(task.expected_device_id, 'expected_device_id', 128);
    const dependencies = task.depends_on ?? [];
    if (ids.has(id) || !Array.isArray(dependencies) || new Set(dependencies).size !== dependencies.length
        || dependencies.some((dependency) => !ids.has(dependency))) {
      throw new TeamError('INVALID_FIELD', 'Plan task IDs must be unique and dependencies must refer to earlier tasks');
    }
    ids.add(id);
    devices.add(deviceId);
    return {
      id,
      depends_on: dependencies,
      expected_device_id: deviceId,
      agent_id: assertNonEmptyString(task.agent_id, 'agent_id', 128),
      runtime: task.runtime ?? 'manual',
      title: assertNonEmptyString(task.title, 'title', 200),
      brief: assertNonEmptyString(task.brief, 'brief', 4000),
      acceptance: assertNonEmptyString(task.acceptance, 'acceptance', 4000),
      memory_refs: normalizeMemoryRefs(task.memory_refs),
    };
  });
  if (devices.size < 2) {
    throw new TeamError('INVALID_FIELD', 'A request plan must use at least two devices');
  }
  return result;
}

export function createCustomerIntakeRoutes({ board, directory, assignTask, closeTaskChildren }) {
  const { accountId } = directory;
  const db = board.db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS product_customer_request (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      message TEXT NOT NULL,
      collaboration_mode TEXT NOT NULL DEFAULT 'captain' CHECK (collaboration_mode IN ('captain', 'swarm')),
      created_at INTEGER NOT NULL,
      task_id TEXT REFERENCES product_task_assignment(task_id),
      reply TEXT,
      relayed_at INTEGER,
      UNIQUE (account_id, request_id),
      UNIQUE (task_id),
      CHECK ((reply IS NULL) = (relayed_at IS NULL)),
      CHECK (reply IS NULL OR task_id IS NOT NULL)
    );
    CREATE TABLE IF NOT EXISTS product_customer_clarification (
      request_sequence INTEGER NOT NULL REFERENCES product_customer_request(sequence),
      clarification_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      question TEXT NOT NULL,
      asked_at INTEGER NOT NULL,
      answer TEXT,
      answered_at INTEGER,
      PRIMARY KEY (request_sequence, clarification_id),
      UNIQUE (request_sequence, position),
      CHECK ((answer IS NULL) = (answered_at IS NULL))
    );
    CREATE TABLE IF NOT EXISTS product_customer_plan (
      request_sequence INTEGER PRIMARY KEY REFERENCES product_customer_request(sequence),
      payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS product_customer_plan_task (
      request_sequence INTEGER NOT NULL REFERENCES product_customer_plan(request_sequence),
      position INTEGER NOT NULL,
      task_id TEXT NOT NULL UNIQUE REFERENCES product_task_assignment(task_id),
      PRIMARY KEY (request_sequence, position)
    );
  `);
  board.tx(() => {
    if (!db.prepare('PRAGMA table_info(product_customer_request)').all().some(({ name }) => name === 'collaboration_mode')) {
      db.exec(`ALTER TABLE product_customer_request ADD COLUMN collaboration_mode TEXT NOT NULL DEFAULT 'captain'
        CHECK (collaboration_mode IN ('captain', 'swarm'))`);
    }
  });
  const requestProjection = `
    SELECT r.sequence, r.request_id, r.message, r.collaboration_mode, r.created_at, r.task_id, r.reply, r.relayed_at,
           a.state AS task_state, t.lifecycle AS task_lifecycle
      FROM product_customer_request r
      LEFT JOIN product_task_assignment a ON a.task_id = r.task_id
      LEFT JOIN task t ON t.task_id = a.task_id
  `;
  const findRequest = db.prepare(`${requestProjection} WHERE r.account_id = ? AND r.request_id = ?`);
  const listRequests = db.prepare(`${requestProjection}
    WHERE r.account_id = ? AND r.sequence < ? ORDER BY r.sequence DESC LIMIT ?
  `);
  const listCoordinationQueue = db.prepare(`
    SELECT r.sequence, r.request_id, r.task_id, a.state AS task_state, a.evidence_id,
      (SELECT clarification_id FROM product_customer_clarification
        WHERE request_sequence = r.sequence ORDER BY position DESC LIMIT 1) AS clarification_id
    FROM product_customer_request r
    LEFT JOIN product_task_assignment a ON a.task_id = r.task_id
    LEFT JOIN task t ON t.task_id = a.task_id
    WHERE r.account_id = ? AND r.sequence > ? AND r.reply IS NULL AND (
      (r.task_id IS NULL AND NOT EXISTS (SELECT 1 FROM product_customer_clarification
        WHERE request_sequence = r.sequence AND answer IS NULL))
      OR (
        NOT EXISTS (SELECT 1 FROM product_customer_plan WHERE request_sequence = r.sequence)
        AND a.state IN ('review', 'accepted') AND t.lifecycle <> 'canceled'
      )
      OR EXISTS (
        SELECT 1 FROM product_customer_plan_task p
        JOIN product_task_assignment pa ON pa.task_id = p.task_id JOIN task pt ON pt.task_id = p.task_id
        WHERE p.request_sequence = r.sequence
        GROUP BY p.request_sequence
        HAVING sum(pt.lifecycle = 'canceled') = 0
          AND (sum(pa.state = 'review') > 0 OR sum(pa.state = 'accepted' AND pt.lifecycle = 'done') = count(*))
      )
    )
    ORDER BY r.sequence LIMIT ?
  `);
  const insertRequest = db.prepare(`
    INSERT INTO product_customer_request (account_id, request_id, message, collaboration_mode, created_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT (account_id, request_id) DO NOTHING
  `);
  const linkRequest = db.prepare(`
    UPDATE product_customer_request SET task_id = ? WHERE account_id = ? AND request_id = ?
  `);
  const relayReply = db.prepare(`
    UPDATE product_customer_request SET reply = ?, relayed_at = ? WHERE account_id = ? AND request_id = ?
  `);
  const currentTask = db.prepare('SELECT task_id FROM product_task_assignment WHERE task_id = ?');
  const linkedRequest = db.prepare(`
    SELECT 1 FROM product_customer_request WHERE task_id = ?
    UNION ALL SELECT 1 FROM product_customer_plan_task WHERE task_id = ?
  `);
  const readPlanPayload = db.prepare('SELECT payload FROM product_customer_plan WHERE request_sequence = ?');
  const insertPlan = db.prepare('INSERT INTO product_customer_plan (request_sequence, payload) VALUES (?, ?)');
  const insertPlanTask = db.prepare(`
    INSERT INTO product_customer_plan_task (request_sequence, position, task_id) VALUES (?, ?, ?)
  `);
  const planForTask = db.prepare('SELECT request_sequence FROM product_customer_plan_task WHERE task_id = ?');
  const collaborationScope = db.prepare(`
    SELECT r.sequence, r.collaboration_mode, r.task_id
    FROM product_customer_plan_task p JOIN product_customer_request r ON r.sequence = p.request_sequence
    WHERE p.task_id = ? AND r.account_id = ?
    UNION
    SELECT sequence, collaboration_mode, task_id FROM product_customer_request WHERE task_id = ? AND account_id = ?
  `);
  const readPlanTasks = db.prepare(`
    SELECT a.task_id, a.state, a.evidence_id, t.lifecycle, t.version
    FROM product_customer_plan_task p JOIN product_task_assignment a ON a.task_id = p.task_id
    JOIN task t ON t.task_id = p.task_id WHERE p.request_sequence = ? ORDER BY p.position
  `);
  const readClarifications = db.prepare(`
    SELECT clarification_id, question, asked_at, answer, answered_at
    FROM product_customer_clarification WHERE request_sequence = ? ORDER BY position
  `);
  const insertClarification = db.prepare(`
    INSERT INTO product_customer_clarification
      (request_sequence, clarification_id, position, question, asked_at) VALUES (?, ?, ?, ?, ?)
  `);
  const updateClarification = db.prepare(`
    UPDATE product_customer_clarification SET answer = ?, answered_at = ?
    WHERE request_sequence = ? AND clarification_id = ?
  `);

  function customerView(row) {
    const clarifications = readClarifications.all(row.sequence);
    let status = 'received';
    if (row.reply !== null) status = 'completed';
    else if (row.task_lifecycle === 'canceled') status = 'canceled';
    else if (row.task_id !== null) status = 'in_progress';
    else if (clarifications.at(-1)?.answer === null) status = 'needs_clarification';
    return {
      request_id: row.request_id,
      message: row.message,
      collaboration_mode: row.collaboration_mode,
      created_at: row.created_at,
      status,
      result: row.reply,
      relayed_at: row.relayed_at,
      ...(clarifications.length ? { clarifications } : {}),
    };
  }

  function ownerView(row) {
    const tasks = readPlanTasks.all(row.sequence);
    const aggregate = aggregatePlan(row, tasks);
    return {
      ...customerView(aggregate),
      task_id: row.task_id,
      task_state: aggregate.task_state,
      task_lifecycle: aggregate.task_lifecycle,
      ...(tasks.length ? {
        task_ids: tasks.map(({ task_id }) => task_id),
        task_progress: { total: tasks.length, accepted: tasks.filter(acceptedPlanTask).length },
      } : {}),
    };
  }

  function acceptedPlanTask({ state, lifecycle }) {
    return state === 'accepted' && lifecycle === 'done';
  }

  function aggregatePlan(row, tasks = readPlanTasks.all(row.sequence)) {
    if (tasks.length === 0) return row;
    if (tasks.some(({ lifecycle }) => lifecycle === 'canceled')) {
      return { ...row, task_state: null, task_lifecycle: 'canceled' };
    }
    if (tasks.every(acceptedPlanTask)) {
      return { ...row, task_state: 'accepted', task_lifecycle: 'done' };
    }
    const state = ['review', 'running', 'assigned'].find((current) => tasks.some((task) => task.state === current));
    return { ...row, task_state: state ?? null, task_lifecycle: 'open' };
  }

  function accountView(row) {
    return customerView(aggregatePlan(row));
  }

  function requireAccount(identity) {
    if (identity?.accountId !== accountId) {
      throw new TeamError('UNAUTHORIZED', 'The device does not belong to the customer account');
    }
  }

  function readRequest(value) {
    const requestId = assertNonEmptyString(value, 'request_id', 128);
    const row = findRequest.get(accountId, requestId);
    if (row === undefined) throw new TeamError('REQUEST_NOT_FOUND', 'Customer request was not found');
    return row;
  }

  function list(params, view) {
    const rawCursor = params.cursor ?? String(Number.MAX_SAFE_INTEGER);
    const cursor = Number(rawCursor);
    if (!/^\d+$/.test(rawCursor) || !Number.isSafeInteger(cursor) || cursor < 1) {
      throw new TeamError('INVALID_FIELD', 'cursor must be a positive integer');
    }
    const rows = listRequests.all(accountId, cursor, PAGE_SIZE + 1);
    const visible = rows.slice(0, PAGE_SIZE);
    return {
      requests: visible.map(view),
      next_cursor: rows.length > PAGE_SIZE ? visible.at(-1).sequence : null,
    };
  }

  function requireCurrentClarification(body, latest) {
    if (Object.hasOwn(body, 'expected_clarification_id')
        && body.expected_clarification_id !== (latest?.clarification_id ?? null)) {
      throw new TeamError('CONFLICT', 'Clarifications changed since this request was read');
    }
  }

  function coordinationQueue(params) {
    const rawCursor = params.cursor ?? '0';
    const cursor = Number(rawCursor);
    if (!/^\d+$/.test(rawCursor) || !Number.isSafeInteger(cursor)) {
      throw new TeamError('INVALID_FIELD', 'cursor must be a nonnegative integer');
    }
    const rows = listCoordinationQueue.all(accountId, cursor, PAGE_SIZE + 1);
    const visible = rows.slice(0, PAGE_SIZE);
    return {
      requests: visible.map(({ sequence, ...candidate }) => {
        const tasks = readPlanTasks.all(sequence);
        return tasks.length ? { ...candidate, plan_state: tasks } : candidate;
      }),
      next_cursor: rows.length > PAGE_SIZE ? visible.at(-1).sequence : null,
    };
  }

  function submit(identity, body) {
    requireAccount(identity);
    const requestId = assertNonEmptyString(body.request_id, 'request_id', 128);
    const message = assertNonEmptyString(body.message, 'message', 4000);
    const mode = Object.hasOwn(body, 'collaboration_mode') ? body.collaboration_mode : 'captain';
    if (!CollaborationMode.includes(mode)) {
      throw new TeamError('INVALID_FIELD', 'collaboration_mode must be captain or swarm');
    }
    return board.tx(() => {
      insertRequest.run(accountId, requestId, message, mode, Date.now());
      const row = readRequest(requestId);
      if (row.message !== message || row.collaboration_mode !== mode) {
        throw new TeamError('CONFLICT', 'This request ID already has a different message or collaboration mode');
      }
      return { request: accountView(row) };
    });
  }

  function ask(body) {
    const clarificationId = assertNonEmptyString(body.clarification_id, 'clarification_id', 128);
    const question = assertNonEmptyString(body.question, 'question', 2000);
    return board.tx(() => {
      const row = readRequest(body.request_id);
      const rounds = readClarifications.all(row.sequence);
      const prior = rounds.find((round) => round.clarification_id === clarificationId);
      if (prior !== undefined) {
        if (prior.question !== question) throw new TeamError('CONFLICT', 'This clarification ID has a different question');
        return { request: ownerView(row) };
      }
      requireCurrentClarification(body, rounds.at(-1));
      if (row.task_id !== null || rounds.at(-1)?.answer === null) {
        throw new TeamError('CONFLICT', 'Only an unassigned request without a pending question can be clarified');
      }
      if (rounds.length >= MAX_CLARIFICATIONS) {
        throw new TeamError('CONFLICT', 'This request has reached the clarification limit');
      }
      insertClarification.run(row.sequence, clarificationId, rounds.length + 1, question, Date.now());
      return { request: ownerView(row) };
    });
  }

  function answer(identity, body) {
    requireAccount(identity);
    const clarificationId = assertNonEmptyString(body.clarification_id, 'clarification_id', 128);
    const text = assertNonEmptyString(body.answer, 'answer', 2000);
    return board.tx(() => {
      const row = readRequest(body.request_id);
      const round = readClarifications.all(row.sequence).find((item) => item.clarification_id === clarificationId);
      if (!round) throw new TeamError('REQUEST_NOT_FOUND', 'Clarification was not found');
      if (round.answer === text) return { request: accountView(row) };
      if (round.answer !== null || row.task_id !== null) {
        throw new TeamError('CONFLICT', 'This clarification is already closed');
      }
      updateClarification.run(text, Date.now(), row.sequence, clarificationId);
      return { request: customerView(row) };
    });
  }

  function link(row, taskId) {
    if (row.task_id === taskId) return ownerView(row);
    if (row.task_id !== null || linkedRequest.get(taskId, taskId)) {
      throw new TeamError('CONFLICT', 'This request or task is already linked');
    }
    if (readClarifications.all(row.sequence).at(-1)?.answer === null) {
      throw new TeamError('CONFLICT', 'The customer must answer the pending clarification before dispatch');
    }
    if (!currentTask.get(taskId)) {
      throw new TeamError('TASK_NOT_FOUND', 'Product task assignment was not found');
    }
    linkRequest.run(taskId, accountId, row.request_id);
    return ownerView(readRequest(row.request_id));
  }

  function assign(body) {
    return board.tx(() => {
      const row = readRequest(body.customer_request_id);
      if (readPlanPayload.get(row.sequence)) {
        throw new TeamError('CONFLICT', 'This request already has a task plan');
      }
      if (row.task_id === null && Object.hasOwn(body, 'expected_clarification_id')) {
        requireCurrentClarification(body, readClarifications.all(row.sequence).at(-1));
      }
      const { assignment } = assignTask(body, row.request_id);
      return { request: link(row, assignment.task_id), assignment: { ...assignment, collaboration_mode: row.collaboration_mode } };
    });
  }

  function assignPlan(body) {
    const tasks = readPlan(body.tasks);
    const payload = JSON.stringify(tasks);
    return board.tx(() => {
      const row = readRequest(body.customer_request_id);
      const prior = readPlanPayload.get(row.sequence);
      if (prior) {
        if (prior.payload !== payload) throw new TeamError('CONFLICT', 'This request already has a different task plan');
        return { request: ownerView(row) };
      }
      if (row.task_id !== null) throw new TeamError('CONFLICT', 'This request already has a linked task');
      const clarification = readClarifications.all(row.sequence).at(-1);
      requireCurrentClarification(body, clarification);
      if (clarification?.answer === null) {
        throw new TeamError('CONFLICT', 'The customer must answer the pending clarification before dispatch');
      }

      insertPlan.run(row.sequence, payload);
      const taskIds = new Map();
      for (const [position, task] of tasks.entries()) {
        const { id, depends_on: dependencies, ...assignment } = task;
        const result = assignTask({
          ...assignment,
          request_id: String(position),
          blocked_by: dependencies.map((dependency) => taskIds.get(dependency)),
        }, row.request_id, { plan: true });
        taskIds.set(id, result.assignment.task_id);
        insertPlanTask.run(row.sequence, position, result.assignment.task_id);
      }
      linkRequest.run(taskIds.get(tasks[0].id), accountId, row.request_id);
      return { request: ownerView(readRequest(row.request_id)) };
    });
  }

  function relay(body) {
    const message = assertNonEmptyString(body.message, 'message', 8000);
    return board.tx(() => {
      const row = readRequest(body.request_id);
      if (row.reply === message) return { request: ownerView(row) };
      if (row.reply !== null) {
        throw new TeamError('CONFLICT', 'A result has already been sent for this request');
      }
      const aggregate = aggregatePlan(row);
      if (aggregate.task_state !== 'accepted' || aggregate.task_lifecycle !== 'done') {
        throw new TeamError('CONFLICT', 'The lead must accept all linked tasks before relaying a result');
      }
      relayReply.run(message, Date.now(), accountId, row.request_id);
      return { request: ownerView(readRequest(row.request_id)) };
    });
  }

  function cancelTask(taskId, actor, reason, options) {
    return board.tx(() => {
      const result = board.cancelTask(taskId, actor, reason, options);
      const plan = planForTask.get(taskId);
      if (!plan) return result;
      closeTaskChildren(taskId, reason);
      for (const task of readPlanTasks.all(plan.request_sequence)) {
        if (TERMINAL.has(task.lifecycle)) continue;
        board.cancelTask(task.task_id, actor, reason);
        closeTaskChildren(task.task_id, reason);
      }
      return result;
    });
  }

  function cancelPlan(body) {
    return board.tx(() => {
      const row = readRequest(body.request_id);
      const tasks = readPlanTasks.all(row.sequence);
      const lifecycle = aggregatePlan(row, tasks).task_lifecycle;
      if (tasks.length === 0 || row.reply !== null || lifecycle === 'done') {
        throw new TeamError('CONFLICT', 'Only a request with an unfinished plan can be canceled');
      }
      if (lifecycle === 'canceled') return { request: ownerView(row) };

      const unfinished = tasks.find((task) => !TERMINAL.has(task.lifecycle));
      if (!unfinished) throw new TeamError('CONFLICT', 'The plan has no unfinished tasks');
      const lead = directory.roster({ accountId }).agents.find((agent) => agent.role === 'lead');
      cancelTask(unfinished.task_id, lead?.agent_id ?? 'owner', 'Canceled by the team owner');
      return { request: ownerView(readRequest(row.request_id)) };
    });
  }

  const routes = {
    'POST /customer/requests': { auth: 'device', handle: ({ identity, body }) => submit(identity, body) },
    'POST /customer/requests/answer': { auth: 'device', handle: ({ identity, body }) => answer(identity, body) },
    'GET /customer/requests': { auth: 'device', handle: ({ identity, params }) => {
      requireAccount(identity);
      return list(params, accountView);
    } },
    'GET /customer/requests/detail': { auth: 'device', handle: ({ identity, params }) => {
      requireAccount(identity);
      return { request: accountView(readRequest(params.request_id)) };
    } },
    'GET /team/requests': { auth: 'owner', handle: ({ params }) => list(params, ownerView) },
    'GET /team/requests/queue': { auth: 'owner', handle: ({ params }) => coordinationQueue(params) },
    'GET /team/requests/detail': { auth: 'owner', handle: ({ params }) => ({
      request: ownerView(readRequest(params.request_id)),
    }) },
    'POST /team/requests/clarify': { auth: 'owner', handle: ({ body }) => ask(body) },
    'POST /team/requests/assign': { auth: 'owner', handle: ({ body }) => assign(body) },
    'POST /team/requests/plan': { auth: 'owner', handle: ({ body }) => assignPlan(body) },
    'POST /team/requests/plan/cancel': { auth: 'owner', handle: ({ body }) => cancelPlan(body) },
    'POST /team/requests/link': { auth: 'owner', handle: ({ body }) => {
      const taskId = assertNonEmptyString(body.task_id, 'task_id', 128);
      return board.tx(() => ({ request: link(readRequest(body.request_id), taskId) }));
    } },
    'POST /team/requests/relay': { auth: 'owner', handle: ({ body }) => relay(body) },
  };
  return { routes, cancelTask,
    collaborationScope: (taskId) => collaborationScope.get(taskId, accountId, taskId, accountId),
    collaborationTasks: (sequence) => readPlanTasks.all(sequence).map(({ task_id }) => task_id),
  };
}
