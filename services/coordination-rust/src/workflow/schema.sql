-- Schema shared with the Node coordination service. See services/coordination/LICENSE.

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task (
  task_id       TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  brief         TEXT NOT NULL DEFAULT '',
  acceptance    TEXT NOT NULL DEFAULT '',
  lifecycle     TEXT NOT NULL CHECK (lifecycle IN
    ('open','claimed','working','blocked','done','canceled')),
  owner_session TEXT,
  created_by    TEXT NOT NULL,
  request_id    TEXT UNIQUE,
  version       INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  -- v4：租约身份（防 PID 复用）。三个都可空 —— 老数据为 NULL 时行为与 v3 完全一致。
  lease_pid               INTEGER,
  lease_start_sec         INTEGER,
  lease_host              TEXT,
  -- v4：可选「独立复核」门禁。默认 0 = 关闭，老任务行为完全不变。
  require_independent_review INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS evidence (
  evidence_id  INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id      TEXT NOT NULL REFERENCES task(task_id),
  actor        TEXT NOT NULL,
  executed     INTEGER NOT NULL CHECK (executed IN (0,1)),
  outcome      TEXT NOT NULL CHECK (outcome IN ('pass','fail','unknown')),
  admissible   INTEGER NOT NULL CHECK (admissible IN (0,1)),
  reasons      TEXT NOT NULL DEFAULT '[]',
  note         TEXT NOT NULL DEFAULT '',
  evidence_ref TEXT,
  ref_sha256   TEXT,
  ref_size     INTEGER,
  created_at   INTEGER NOT NULL,
  -- v4：结构化复核信息。四个都可空 —— 老数据为 NULL，老逻辑不读它们。
  verified_by          TEXT,
  verified_at          INTEGER,
  acceptance_ref       TEXT,
  verification_method  TEXT
);

CREATE INDEX IF NOT EXISTS idx_evidence_task ON evidence(task_id, evidence_id);

CREATE TABLE IF NOT EXISTS dispatch (
  dispatch_id   INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id       TEXT NOT NULL REFERENCES task(task_id),
  peer_instance TEXT NOT NULL,
  peer_session  TEXT NOT NULL,
  delivered     INTEGER NOT NULL CHECK (delivered IN (0,1)),
  reason        TEXT,
  created_session INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS event (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,
  task_id    TEXT,
  actor      TEXT,
  payload    TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_event_task ON event(task_id, seq);

-- 跨机证据：内容寻址的对象存储。key 是内容的 sha256，值是字节本身。
-- 只增不改：同一个 key 重复上传是幂等的，且上传方无法决定 key（服务端算）。
CREATE TABLE IF NOT EXISTS blob (
  sha256     TEXT PRIMARY KEY,
  size       INTEGER NOT NULL,
  bytes      BLOB NOT NULL,
  created_at INTEGER NOT NULL
);

-- ── v2：ack / 租约 / 收件箱游标 ──────────────────────────────────────────
-- 投递回执：每次派发一行。acked_at 为 NULL 表示"还没人认领这封信"。
-- 为什么单独一张表而不是只靠 event：需要被"超时扫描"高效查询，
-- 且要能回答"这封信到底送到了没 / 送到了但没人理"两个不同问题。
CREATE TABLE IF NOT EXISTS ack (
  ack_id        INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id       TEXT NOT NULL,
  dispatch_id   INTEGER,
  peer_instance TEXT NOT NULL,
  peer_session  TEXT NOT NULL,
  delivered     INTEGER NOT NULL CHECK (delivered IN (0,1)),
  delivery_reason TEXT,
  dispatched_at INTEGER NOT NULL,
  deadline_at   INTEGER NOT NULL,
  acked_at      INTEGER,
  acker         TEXT,
  timed_out     INTEGER NOT NULL DEFAULT 0 CHECK (timed_out IN (0,1)),
  timed_out_at  INTEGER
);

CREATE INDEX IF NOT EXISTS idx_ack_task ON ack(task_id, ack_id);
CREATE INDEX IF NOT EXISTS idx_ack_pending ON ack(acked_at, timed_out, deadline_at);

-- 收件箱游标：每个客户端（instance+session）一条，记"已读到哪个 seq"。
-- 主键是 (instance_id, session_id)，所以天然按客户端隔离，不会互相串。
CREATE TABLE IF NOT EXISTS cursor (
  instance_id TEXT NOT NULL,
  session_id  TEXT NOT NULL,
  last_seq    INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (instance_id, session_id)
);

-- ── v3：远端建会话请求（newSession） ─────────────────────────────────────
-- 病根：interconnect 只有 list/send，没有 create，于是派发方只能挑现成会话；
-- 对端只有一个活会话时，所有任务全堵进那一个（2026-11-08 凌晨实测 4 次全 ACK_TIMEOUT）。
--
-- 解法不用改 interconnect 协议：借**共享板**当信箱。
--   派发方 createSessionRequest() 写一行 pending → 对端 team-mesh 的收件箱轮询看到
--   → 它在本机调 Host 的 sessionController.create() **真正新建会话**
--   → 再 claimSessionRequest() 把结果写回（sessionId 或拒绝原因）
--   → 派发方 waitSessionRequest() 读到结果，拿新 sessionId 做正常的 interconnect.send。
--
-- 为什么在板上而不是在 interconnect 帧里：板本来就是两端都能读写的共享介质，
-- 而且 boardToken 已经鉴权。改帧要全集群升同一版插件，改板不用。
CREATE TABLE IF NOT EXISTS session_request (
  request_id    TEXT PRIMARY KEY,
  -- 谁请求的：用于对端判断"这条是不是给我的"
  target_instance TEXT NOT NULL,
  requester_instance TEXT NOT NULL,
  requester_session  TEXT,
  -- 想要什么（全部可空，由接收端补默认值）
  cwd           TEXT,
  title         TEXT,
  agent_preset  TEXT,
  prompt        TEXT,
  -- 生命周期：pending → claimed(已建/已拒) ；expired 由清扫写
  state         TEXT NOT NULL DEFAULT 'pending'
                CHECK (state IN ('pending','claimed','expired')),
  -- 结果：成功给 session_id，失败给 reject_reason + reject_message
  session_id    TEXT,
  reject_reason TEXT,
  reject_message TEXT,
  claimed_by    TEXT,
  created_at    INTEGER NOT NULL,
  claimed_at    INTEGER,
  deadline_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_session_request_target
  ON session_request(target_instance, state, created_at);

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
