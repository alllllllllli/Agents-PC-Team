import { invoke } from "@tauri-apps/api/core";
import { useRef, useState } from "react";
import type { FormEvent } from "react";

type Runtime = "codex" | "opencode" | "manual";
type ReviewDecision = "accept" | "return";

interface OwnerRequest {
  request_id: string;
  message: string;
  collaboration_mode: "captain" | "swarm";
  status: string;
  result: string | null;
  task_id: string | null;
  task_ids?: string[];
  clarifications?: { clarification_id: string; question: string; answer: string | null }[];
}

interface Assignment {
  task_id: string;
  agent_id: string;
  device_id: string;
  runtime: Runtime;
  state: string;
  evidence_id: number | null;
  review_note: string | null;
  task: { title: string; lifecycle: string };
}

interface TaskDetail {
  assignment: Assignment;
  evidence: { content: string | null; outcome: string } | null;
}

interface Roster {
  agents: { agent_id: string; name: string; role: string; device_id: string | null }[];
  devices: { device_id: string; name: string; presence: string }[];
}

interface RequestPage {
  requests: OwnerRequest[];
  next_cursor: number | null;
}

interface AssignmentInput {
  customer_request_id: string;
  expected_clarification_id: string | null;
  agent_id: string;
  runtime: Runtime;
  title: string;
  brief: string;
  acceptance: string;
}

type Operation =
  | { action: "list"; cursor: number | null }
  | { action: "detail"; request_id: string }
  | ({ action: "assign"; request_id: string } & AssignmentInput)
  | { action: "task"; task_id: string }
  | { action: "review"; task_id: string; evidence_id: number; decision: ReviewDecision; note: string | null }
  | { action: "relay"; request_id: string; message: string };

const requestStatuses: Record<string, string> = {
  received: "待派发",
  needs_clarification: "等待补充",
  in_progress: "进行中",
  completed: "已转达",
  canceled: "已取消",
};

const evidenceOutcomes: Record<string, string> = { pass: "通过", fail: "失败", unknown: "未确认" };
const devicePresence: Record<string, string> = { online: "在线", offline: "离线", unknown: "未知" };

const taskStatuses: Record<string, string> = {
  assigned: "待执行",
  running: "执行中",
  review: "待验收",
  accepted: "已验收",
};

function field(form: FormData, name: string) {
  return String(form.get(name) ?? "").trim();
}

function taskBrief(request: OwnerRequest) {
  const clarification = (request.clarifications ?? []).flatMap(({ question, answer }) =>
    answer ? [`追问：${question}\n答复：${answer}`] : []);
  return [request.message, ...clarification].join("\n\n").slice(0, 4000).replace(/[\uD800-\uDBFF]$/, "");
}

export function OwnerDesk({
  deviceId,
  endpoint,
  formatError,
}: {
  deviceId: string;
  endpoint: string;
  formatError: (error: unknown) => string;
}) {
  const ownerKey = useRef("");
  const inFlight = useRef(false);
  const pendingDispatch = useRef(new Map<string, string>());
  const [unlocked, setUnlocked] = useState(false);
  const [requests, setRequests] = useState<OwnerRequest[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [selected, setSelected] = useState<OwnerRequest>();
  const [task, setTask] = useState<TaskDetail>();
  const [roster, setRoster] = useState<Roster>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function ownerRequest<T>(operation: Operation, key = ownerKey.current) {
    return invoke<T>("owner_customer", { deviceId, ownerKey: key, operation });
  }

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (error) {
      setError(formatError(error));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const key = field(new FormData(form), "owner-key");
    form.reset();
    if (!key) return;
    await run(async () => {
      const [page, team] = await Promise.all([
        ownerRequest<RequestPage>({ action: "list", cursor: null }, key),
        invoke<Roster>("team_roster"),
      ]);
      ownerKey.current = key;
      setRequests(page.requests);
      setCursor(page.next_cursor);
      setRoster(team);
      setUnlocked(true);
    });
  }

  function lock() {
    ownerKey.current = "";
    pendingDispatch.current.clear();
    setUnlocked(false);
    setRequests([]);
    setCursor(null);
    setSelected(undefined);
    setTask(undefined);
    setRoster(undefined);
    setError("");
  }

  function updateRequest(request: OwnerRequest) {
    setSelected(request);
    setRequests((prior) => prior.map((item) => item.request_id === request.request_id ? request : item));
  }

  async function openRequest(id: string) {
    const { request } = await ownerRequest<{ request: OwnerRequest }>({ action: "detail", request_id: id });
    updateRequest(request);
    setTask(undefined);
    if (request.task_id && !request.task_ids?.length) {
      setTask(await ownerRequest<TaskDetail>({ action: "task", task_id: request.task_id }));
    }
  }

  async function refresh() {
    const [page, team] = await Promise.all([
      ownerRequest<RequestPage>({ action: "list", cursor: null }),
      invoke<Roster>("team_roster"),
    ]);
    setRequests(page.requests);
    setCursor(page.next_cursor);
    setRoster(team);
    if (selected) await openRequest(selected.request_id);
  }

  async function loadOlder(before: number) {
    const page = await ownerRequest<RequestPage>({ action: "list", cursor: before });
    if (page.next_cursor !== null
      && (!Number.isSafeInteger(page.next_cursor) || page.next_cursor <= 0 || page.next_cursor >= before)) {
      throw new Error("需求历史分页没有前进，请重试。");
    }
    setRequests((prior) => {
      const existing = new Set(prior.map(({ request_id }) => request_id));
      return [...prior, ...page.requests.filter(({ request_id }) => !existing.has(request_id))];
    });
    setCursor(page.next_cursor);
  }

  async function assign(event: FormEvent<HTMLFormElement>, request: OwnerRequest) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const clarifications = request.clarifications ?? [];
    const runtime = field(form, "runtime");
    if (runtime !== "codex" && runtime !== "opencode" && runtime !== "manual") return;
    const payload: AssignmentInput = {
      customer_request_id: request.request_id,
      expected_clarification_id: clarifications[clarifications.length - 1]?.clarification_id ?? null,
      agent_id: field(form, "agent"),
      runtime,
      title: field(form, "title"),
      brief: field(form, "brief"),
      acceptance: field(form, "acceptance"),
    };
    await run(async () => {
      if (!payload.agent_id || !payload.title) throw new Error("请选择固定成员并填写任务标题。");
      const input = JSON.stringify(payload);
      let requestId = pendingDispatch.current.get(input);
      if (!requestId) {
        requestId = crypto.randomUUID();
        pendingDispatch.current.set(input, requestId);
      }
      const result = await ownerRequest<{ request: OwnerRequest; assignment: Assignment }>({
        action: "assign",
        request_id: requestId,
        ...payload,
      });
      pendingDispatch.current.delete(input);
      updateRequest(result.request);
      setTask({ assignment: result.assignment, evidence: null });
    });
  }

  async function review(event: FormEvent<HTMLFormElement>, detail: TaskDetail) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    if (!(submitter instanceof HTMLButtonElement)) return;
    const decision = submitter.value;
    if (decision !== "accept" && decision !== "return") return;
    const { task_id, evidence_id } = detail.assignment;
    if (evidence_id === null) return;
    const note = field(new FormData(event.currentTarget), "note");
    await run(async () => {
      const result = await ownerRequest<{ assignment: Assignment }>({
        action: "review", task_id, evidence_id, decision, note: note || null,
      });
      setTask({ ...detail, assignment: result.assignment });
    });
  }

  async function relay(event: FormEvent<HTMLFormElement>, requestId: string) {
    event.preventDefault();
    const message = field(new FormData(event.currentTarget), "message");
    await run(async () => {
      if (!message) throw new Error("请填写给需求方的回复。");
      const { request } = await ownerRequest<{ request: OwnerRequest }>({
        action: "relay", request_id: requestId, message,
      });
      updateRequest(request);
    });
  }

  if (!unlocked) {
    return (
      <div className="page-content">
        <form className="connection-card" onSubmit={unlock} autoComplete="off">
          <div>
            <h2>处理需求</h2>
            <p>{endpoint}</p>
          </div>
          <label htmlFor="desk-owner-key">拥有者密钥</label>
          <input id="desk-owner-key" name="owner-key" type="password" autoComplete="off" spellCheck={false}
            required disabled={busy} />
          {error && <p className="notice" role="alert">{error}</p>}
          <div className="connection-actions">
            <button className="primary" type="submit" disabled={busy}>{busy ? "正在打开" : "打开需求队列"}</button>
          </div>
        </form>
      </div>
    );
  }

  const members = (roster?.agents ?? []).flatMap((agent) => {
    const device = roster?.devices.find(({ device_id }) => device_id === agent.device_id);
    return agent.role === "member" && device ? [{ agent, device }] : [];
  });
  const assignment = task?.assignment;
  const clarifications = selected?.clarifications ?? [];
  const latestClarificationId = clarifications[clarifications.length - 1]?.clarification_id ?? "";

  return (
    <div className="chat-layout owner-layout">
      <section className="history" aria-label="拥有者需求队列">
        <button className="secondary" type="button" disabled={busy} onClick={() => void run(refresh)}>刷新需求</button>
        <div className="history-list">
          {!requests.length && <p>暂无需求</p>}
          {requests.map((request) => (
            <button key={request.request_id} type="button" disabled={busy}
              aria-pressed={selected?.request_id === request.request_id}
              onClick={() => void run(() => openRequest(request.request_id))}>
              <strong>{request.message}</strong>
              <small>{requestStatuses[request.status] ?? request.status}</small>
            </button>
          ))}
          {cursor !== null && <button className="load-older" type="button" disabled={busy}
            onClick={() => void run(() => loadOlder(cursor))}>加载更早的需求</button>}
        </div>
      </section>

      <section className="conversation owner-content" aria-label="需求处理">
        <div className="owner-actions">
          <button className="text-button" type="button" disabled={busy} onClick={lock}>锁定</button>
        </div>
        {error && <p className="notice" role="alert">{error}</p>}
        {!selected && <p className="muted">选择一条需求查看详情。</p>}
        {selected && <>
          <h2>需求内容</h2>
          <p className="muted">
            {requestStatuses[selected.status] ?? selected.status} · {selected.collaboration_mode === "swarm" ? "蜂群模式" : "队长模式"}
          </p>
          <p className="owner-text">{selected.message}</p>
          {clarifications.map(({ clarification_id, question, answer }) => (
            <div key={clarification_id} className="owner-clarification">
              <p className="owner-text">追问：{question}</p>
              <p className="owner-text">{answer ? `答复：${answer}` : "等待需求方答复"}</p>
            </div>
          ))}
          {selected.status === "received" && !selected.task_id && (!members.length
            ? <p className="muted">请先在团队中配置已配对的固定成员。</p>
            : <form className="owner-form" key={selected.request_id + ":" + latestClarificationId}
                onSubmit={(event) => void assign(event, selected)}>
                <h2>派发任务</h2>
                <label>固定成员
                  <select name="agent" required defaultValue="" disabled={busy}>
                    <option value="" disabled>选择成员</option>
                    {members.map(({ agent, device }) => (
                      <option key={agent.agent_id} value={agent.agent_id}>
                        {agent.name} · {device.name} · {devicePresence[device.presence] ?? device.presence}
                      </option>
                    ))}
                  </select>
                </label>
                <label>执行方式
                  <select name="runtime" defaultValue="codex" disabled={busy}>
                    <option value="codex">Codex</option>
                    <option value="opencode">OpenCode</option>
                    <option value="manual">手动</option>
                  </select>
                </label>
                <label>任务标题<input name="title" maxLength={200} required disabled={busy} /></label>
                <label>任务描述
                  <textarea name="brief" rows={4} maxLength={4000} defaultValue={taskBrief(selected)} disabled={busy} />
                </label>
                <label>验收标准<textarea name="acceptance" rows={2} maxLength={4000} disabled={busy} /></label>
                <div><button className="primary" type="submit" disabled={busy}>派发任务</button></div>
              </form>)}
          {selected.task_ids?.length ? <p className="muted">此需求已关联多任务计划，请在 Qt 客户端处理。</p> : null}
          {assignment && <section className="owner-task" key={assignment.task_id} aria-label="任务详情">
            <h2>{assignment.task.title}</h2>
            <p className="muted">
              {assignment.task.lifecycle === "canceled" ? "已取消" : taskStatuses[assignment.state] ?? assignment.state}
              {" · "}{roster?.agents.find(({ agent_id }) => agent_id === assignment.agent_id)?.name ?? assignment.agent_id}
              {" · "}{roster?.devices.find(({ device_id }) => device_id === assignment.device_id)?.name ?? assignment.device_id}
              {" · "}{assignment.runtime}
            </p>
            {assignment.review_note && <p className="owner-text">审核备注：{assignment.review_note}</p>}
            {task?.evidence?.content && <div className="owner-evidence">
              <strong>工作物证 · {evidenceOutcomes[task.evidence.outcome] ?? task.evidence.outcome}</strong>
              <p className="owner-text">{task.evidence.content}</p>
            </div>}
            {task?.evidence && assignment.state === "review" && assignment.task.lifecycle !== "canceled"
              && <form className="owner-form" key={assignment.evidence_id} onSubmit={(event) => void review(event, task)}>
                <label>审核备注<textarea name="note" rows={2} maxLength={2000} disabled={busy} /></label>
                <div className="owner-actions">
                  <button className="primary" type="submit" value="accept" disabled={busy}>通过验收</button>
                  <button className="secondary" type="submit" value="return" disabled={busy}>退回修改</button>
                </div>
              </form>}
            {assignment.state === "accepted" && assignment.task.lifecycle === "done" && selected.status !== "completed"
              && <form className="owner-form" onSubmit={(event) => void relay(event, selected.request_id)}>
                <label>给需求方的回复
                  <textarea name="message" rows={3} maxLength={8000} required disabled={busy} />
                </label>
                <div><button className="primary" type="submit" disabled={busy}>转达验收结果</button></div>
              </form>}
          </section>}
          {selected.result && <section className="owner-task" aria-label="已转达结果">
            <h2>已转达结果</h2>
            <p className="owner-text">{selected.result}</p>
          </section>}
        </>}
      </section>
    </div>
  );
}
