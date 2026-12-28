import { assertNonEmptyString, TeamError } from './domain.js';

const PAGE_SIZE = 30;
const MAX_CLARIFICATIONS = 8;

export function createCustomerIntakeRoutes({ board, directory, assignTask }) {
  const { accountId } = directory;
  const db = board.db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS product_customer_request (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      message TEXT NOT NULL,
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
  `);
  const requestProjection = `
    SELECT r.sequence, r.request_id, r.message, r.created_at, r.task_id, r.reply, r.relayed_at,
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
      OR (a.state IN ('review', 'accepted') AND t.lifecycle <> 'canceled')
    )
    ORDER BY r.sequence LIMIT ?
  `);
  const insertRequest = db.prepare(`
    INSERT INTO product_customer_request (account_id, request_id, message, created_at)
    VALUES (?, ?, ?, ?) ON CONFLICT (account_id, request_id) DO NOTHING
  `);
  const linkRequest = db.prepare(`
    UPDATE product_customer_request SET task_id = ? WHERE account_id = ? AND request_id = ?
  `);
  const relayReply = db.prepare(`
    UPDATE product_customer_request SET reply = ?, relayed_at = ? WHERE account_id = ? AND request_id = ?
  `);
  const currentTask = db.prepare('SELECT task_id FROM product_task_assignment WHERE task_id = ?');
  const linkedRequest = db.prepare('SELECT 1 FROM product_customer_request WHERE task_id = ?');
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
      created_at: row.created_at,
      status,
      result: row.reply,
      relayed_at: row.relayed_at,
      ...(clarifications.length ? { clarifications } : {}),
    };
  }

  function ownerView(row) {
    return {
      ...customerView(row),
      task_id: row.task_id,
      task_state: row.task_state,
      task_lifecycle: row.task_lifecycle,
    };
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
      requests: visible.map(({ sequence, ...candidate }) => candidate),
      next_cursor: rows.length > PAGE_SIZE ? visible.at(-1).sequence : null,
    };
  }

  function submit(identity, body) {
    requireAccount(identity);
    const requestId = assertNonEmptyString(body.request_id, 'request_id', 128);
    const message = assertNonEmptyString(body.message, 'message', 4000);
    return board.tx(() => {
      insertRequest.run(accountId, requestId, message, Date.now());
      const row = readRequest(requestId);
      if (row.message !== message) {
        throw new TeamError('CONFLICT', 'This request ID already has a different message');
      }
      return { request: customerView(row) };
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
      if (round.answer === text) return { request: customerView(row) };
      if (round.answer !== null || row.task_id !== null) {
        throw new TeamError('CONFLICT', 'This clarification is already closed');
      }
      updateClarification.run(text, Date.now(), row.sequence, clarificationId);
      return { request: customerView(row) };
    });
  }

  function link(row, taskId) {
    if (row.task_id === taskId) return ownerView(row);
    if (row.task_id !== null || linkedRequest.get(taskId)) {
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
      if (row.task_id === null && Object.hasOwn(body, 'expected_clarification_id')) {
        requireCurrentClarification(body, readClarifications.all(row.sequence).at(-1));
      }
      const { assignment } = assignTask(body, row.request_id);
      return { request: link(row, assignment.task_id), assignment };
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
      if (row.task_state !== 'accepted' || row.task_lifecycle !== 'done') {
        throw new TeamError('CONFLICT', 'The lead must accept the linked task before relaying a result');
      }
      relayReply.run(message, Date.now(), accountId, row.request_id);
      return { request: ownerView(readRequest(row.request_id)) };
    });
  }

  return {
    'POST /customer/requests': { auth: 'device', handle: ({ identity, body }) => submit(identity, body) },
    'POST /customer/requests/answer': { auth: 'device', handle: ({ identity, body }) => answer(identity, body) },
    'GET /customer/requests': { auth: 'device', handle: ({ identity, params }) => {
      requireAccount(identity);
      return list(params, customerView);
    } },
    'GET /customer/requests/detail': { auth: 'device', handle: ({ identity, params }) => {
      requireAccount(identity);
      return { request: customerView(readRequest(params.request_id)) };
    } },
    'GET /team/requests': { auth: 'owner', handle: ({ params }) => list(params, ownerView) },
    'GET /team/requests/queue': { auth: 'owner', handle: ({ params }) => coordinationQueue(params) },
    'GET /team/requests/detail': { auth: 'owner', handle: ({ params }) => ({
      request: ownerView(readRequest(params.request_id)),
    }) },
    'POST /team/requests/clarify': { auth: 'owner', handle: ({ body }) => ask(body) },
    'POST /team/requests/assign': { auth: 'owner', handle: ({ body }) => assign(body) },
    'POST /team/requests/link': { auth: 'owner', handle: ({ body }) => {
      const taskId = assertNonEmptyString(body.task_id, 'task_id', 128);
      return board.tx(() => ({ request: link(readRequest(body.request_id), taskId) }));
    } },
    'POST /team/requests/relay': { auth: 'owner', handle: ({ body }) => relay(body) },
  };
}
