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
  task_state: string | null;
  task_lifecycle: string | null;
  task_ids?: string[];
  task_progress?: { total: number; accepted: number };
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
  task: { title: string; lifecycle: string; blockedBy?: string[] };
}

interface TaskDetail {
  assignment: Assignment;
  evidence: { content: string | null; outcome: string } | null;
}

interface Roster {
  agents: { agent_id: string; name: string; role: string; device_id: string | null; status: string }[];
  devices: { device_id: string; name: string; presence: string }[];
}

type Member = { agent: Roster["agents"][number]; device: Roster["devices"][number] };

interface RequestPage {
  requests: OwnerRequest[];
  next_cursor: number | null;
}

interface TaskInput {
  agent_id: string;
  runtime: Runtime;
  title: string;
  brief: string;
  acceptance: string;
}

interface RequestContext {
  customer_request_id: string;
  expected_clarification_id: string | null;
}

interface PlannedTask extends TaskInput {
  id: string;
  expected_device_id: string;
  depends_on: string[];
}

type Operation =
  | { action: "list"; cursor: number | null }
  | { action: "detail"; request_id: string }
  | { action: "clarify"; request_id: string; clarification_id: string; expected_clarification_id: string | null; question: string }
  | ({ action: "assign"; request_id: string } & RequestContext & TaskInput)
  | ({ action: "plan"; tasks: PlannedTask[] } & RequestContext)
  | { action: "cancel_plan"; request_id: string }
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

function requestContext(request: OwnerRequest): RequestContext {
  const clarifications = request.clarifications ?? [];
  return {
    customer_request_id: request.request_id,
    expected_clarification_id: clarifications[clarifications.length - 1]?.clarification_id ?? null,
  };
}

function readTaskInput(form: FormData, prefix = ""): TaskInput {
  const runtime = field(form, prefix + "runtime");
  if (runtime !== "codex" && runtime !== "opencode" && runtime !== "manual") {
    throw new Error("请选择执行方式。");
  }
  const agent_id = field(form, prefix + "agent");
  const title = field(form, prefix + "title");
  if (!agent_id || !title) throw new Error("请选择固定成员并填写任务标题。");
  return {
    agent_id, runtime, title,
    brief: field(form, prefix + "brief"),
    acceptance: field(form, prefix + "acceptance"),
  };
}

function retryId(pending: Map<string, string>, input: string) {
  const prior = pending.get(input);
  if (prior) return prior;
  const id = crypto.randomUUID();
  pending.set(input, id);
  return id;
}

function taskBrief(request: OwnerRequest) {
  const clarification = (request.clarifications ?? []).flatMap(({ question, answer }) =>
    answer ? [`追问：${question}\n答复：${answer}`] : []);
  return [request.message, ...clarification].join("\n\n").slice(0, 4000).replace(/[\uD800-\uDBFF]$/, "");
}

function taskStatus({ task, state }: Assignment) {
  return task.lifecycle === "canceled" ? "已取消" : taskStatuses[state] ?? state;
}

function TaskFields({ prefix = "", brief, members, disabled, plan = false }: {
  prefix?: string;
  brief: string;
  members: Member[];
  disabled: boolean;
  plan?: boolean;
}) {
  return <>
    <label>固定成员
      <select name={prefix + "agent"} required defaultValue="" disabled={disabled}>
        <option value="" disabled>选择成员</option>
        {members.map(({ agent, device }) => (
          <option key={agent.agent_id} value={agent.agent_id}
            disabled={plan && (device.presence !== "online" || agent.status !== "idle")}>
            {agent.name} · {device.name} · {devicePresence[device.presence] ?? device.presence}
            {plan && device.presence === "online" && agent.status !== "idle" ? " · 不空闲" : ""}
          </option>
        ))}
      </select>
    </label>
    <label>执行方式
      <select name={prefix + "runtime"} defaultValue="codex" disabled={disabled}>
        <option value="codex">Codex</option>
        <option value="opencode">OpenCode</option>
        <option value="manual">手动</option>
      </select>
    </label>
    <label>任务标题<input name={prefix + "title"} maxLength={200} required disabled={disabled} /></label>
    <label>任务描述
      <textarea name={prefix + "brief"} rows={4} maxLength={4000} defaultValue={brief} required={plan} disabled={disabled} />
    </label>
    <label>验收标准
      <textarea name={prefix + "acceptance"} rows={2} maxLength={4000} required={plan} disabled={disabled} />
    </label>
  </>;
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
  const pendingClarification = useRef(new Map<string, string>());
  const pendingPlans = useRef(new Map<string, string>());
  const [unlocked, setUnlocked] = useState(false);
  const [requests, setRequests] = useState<OwnerRequest[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [selected, setSelected] = useState<OwnerRequest>();
  const [tasks, setTasks] = useState<TaskDetail[]>([]);
  const [activeTaskId, setActiveTaskId] = useState<string>();
  const [showPlan, setShowPlan] = useState(false);
  const [planSize, setPlanSize] = useState(2);
  const [confirmCancel, setConfirmCancel] = useState(false);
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
    pendingClarification.current.clear();
    pendingPlans.current.clear();
    setUnlocked(false);
    setRequests([]);
    setCursor(null);
    setSelected(undefined);
    setTasks([]);
    setActiveTaskId(undefined);
    setShowPlan(false);
    setPlanSize(2);
    setConfirmCancel(false);
    setRoster(undefined);
    setError("");
  }

  function updateRequest(request: OwnerRequest) {
    setSelected(request);
    setRequests((prior) => prior.map((item) => item.request_id === request.request_id ? request : item));
  }

  async function loadTasks(request: OwnerRequest, preferredTaskId?: string) {
    const taskIds = request.task_ids?.length ? request.task_ids : request.task_id ? [request.task_id] : [];
    setTasks([]);
    setActiveTaskId(taskIds.includes(preferredTaskId ?? "") ? preferredTaskId : taskIds[0]);
    setTasks(await Promise.all(taskIds.map((task_id) => ownerRequest<TaskDetail>({ action: "task", task_id }))));
  }

  async function openRequest(id: string) {
    const { request } = await ownerRequest<{ request: OwnerRequest }>({ action: "detail", request_id: id });
    const sameRequest = selected?.request_id === id;
    if (!sameRequest) {
      setShowPlan(false);
      setPlanSize(2);
      setConfirmCancel(false);
    }
    updateRequest(request);
    await loadTasks(request, sameRequest ? activeTaskId : undefined);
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
    await run(async () => {
      const payload = { ...requestContext(request), ...readTaskInput(form) };
      const input = JSON.stringify(payload);
      const result = await ownerRequest<{ request: OwnerRequest; assignment: Assignment }>({
        action: "assign",
        request_id: retryId(pendingDispatch.current, input),
        ...payload,
      });
      pendingDispatch.current.delete(input);
      updateRequest(result.request);
      setTasks([{ assignment: result.assignment, evidence: null }]);
      setActiveTaskId(result.assignment.task_id);
    });
  }

  async function clarify(event: FormEvent<HTMLFormElement>, request: OwnerRequest) {
    event.preventDefault();
    const question = field(new FormData(event.currentTarget), "question");
    await run(async () => {
      if (!question) throw new Error("请填写要询问的内容。");
      const expected_clarification_id = requestContext(request).expected_clarification_id;
      const input = JSON.stringify([request.request_id, expected_clarification_id, question]);
      const { request: updated } = await ownerRequest<{ request: OwnerRequest }>({
        action: "clarify", request_id: request.request_id, question, expected_clarification_id,
        clarification_id: retryId(pendingClarification.current, input),
      });
      pendingClarification.current.delete(input);
      updateRequest(updated);
    });
  }

  async function dispatchPlan(event: FormEvent<HTMLFormElement>, request: OwnerRequest) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await run(async () => {
      const context = requestContext(request);
      const draft = Array.from({ length: planSize }, (_, index) => {
        const prefix = `task-${index}-`;
        const input = readTaskInput(form, prefix);
        const target = members.find(({ agent }) => agent.agent_id === input.agent_id);
        if (!target || !input.brief || !input.acceptance) {
          throw new Error("请为每项任务选择固定成员，并填写描述和验收标准。");
        }
        return {
          ...input, expected_device_id: target.device.device_id,
          dependencies: form.getAll(prefix + "depends-on").map(Number),
        };
      });
      if (new Set(draft.map(({ expected_device_id }) => expected_device_id)).size < 2) {
        throw new Error("多任务计划至少要使用两台不同的设备。");
      }
      const input = JSON.stringify([context, draft]);
      const planId = retryId(pendingPlans.current, input);
      const planTasks = draft.map(({ dependencies, ...task }, index) => ({
        ...task, id: `${planId}-${index}`, depends_on: dependencies.map((prior) => `${planId}-${prior}`),
      }));
      const { request: updated } = await ownerRequest<{ request: OwnerRequest }>({
        action: "plan", ...context, tasks: planTasks,
      });
      pendingPlans.current.delete(input);
      updateRequest(updated);
      await loadTasks(updated);
    });
  }

  async function cancelPlan(requestId: string) {
    await run(async () => {
      const { request } = await ownerRequest<{ request: OwnerRequest }>({ action: "cancel_plan", request_id: requestId });
      setConfirmCancel(false);
      updateRequest(request);
      await loadTasks(request, activeTaskId);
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
      setTasks((prior) => prior.map((item) => item.assignment.task_id === task_id
        ? { ...detail, assignment: result.assignment } : item));
      if (selected) {
        const { request } = await ownerRequest<{ request: OwnerRequest }>({ action: "detail", request_id: selected.request_id });
        updateRequest(request);
      }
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
  const task = tasks.find(({ assignment }) => assignment.task_id === activeTaskId);
  const assignment = task?.assignment;
  const clarifications = selected?.clarifications ?? [];
  const latestClarificationId = selected ? requestContext(selected).expected_clarification_id ?? "" : "";
  const planIds = selected?.task_ids ?? [];
  const canDispatch = selected?.status === "received" && !selected.task_id && !planIds.length;
  const canRelay = selected?.status === "in_progress" && selected.task_state === "accepted"
    && selected.task_lifecycle === "done";
  const waitingForPredecessors = (item: Assignment) => item.task.lifecycle === "open" && item.state === "assigned"
    && item.task.blockedBy?.some((id) => tasks.some(({ assignment }) => assignment.task_id === id
      && (assignment.state !== "accepted" || assignment.task.lifecycle !== "done")));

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
          {canDispatch && clarifications.length < 8 &&
            <form className="owner-form" key={`clarify:${selected.request_id}:${latestClarificationId}`}
              onSubmit={(event) => void clarify(event, selected)}>
              <label>请需求方补充<textarea name="question" rows={2} maxLength={2000} required disabled={busy} /></label>
              <div><button className="secondary" type="submit" disabled={busy}>发送追问</button></div>
            </form>}
          {canDispatch && (!members.length ? <p className="muted">请先在团队中配置已配对的固定成员。</p> : <>
            <div className="owner-actions" role="group" aria-label="派发方式">
              <button className={showPlan ? "secondary" : "primary"} type="button" disabled={busy}
                aria-pressed={!showPlan} onClick={() => setShowPlan(false)}>单任务</button>
              <button className={showPlan ? "primary" : "secondary"} type="button" disabled={busy}
                aria-pressed={showPlan} onClick={() => setShowPlan(true)}>多任务计划</button>
            </div>
            {showPlan ? <form className="owner-form" key={`plan:${selected.request_id}:${latestClarificationId}`}
              onSubmit={(event) => void dispatchPlan(event, selected)}>
              <label>任务数量
                <select value={planSize} disabled={busy} onChange={(event) => setPlanSize(Number(event.target.value))}>
                  {[2, 3, 4].map((count) => <option key={count} value={count}>{count} 项</option>)}
                </select>
              </label>
              <p className="muted">选择分布在至少两台在线设备上的空闲成员。后续任务可以等待前序任务通过验收。</p>
              {Array.from({ length: planSize }, (_, index) => (
                <fieldset className="owner-plan-task" key={index} disabled={busy}>
                  <legend>任务 {index + 1}</legend>
                  <TaskFields prefix={`task-${index}-`} brief={taskBrief(selected)} members={members} disabled={busy} plan />
                  {index > 0 && <div className="owner-plan-dependencies">
                    <p className="muted">等待通过验收的任务</p>
                    {Array.from({ length: index }, (_, prior) => (
                      <label key={prior}>
                        <input name={`task-${index}-depends-on`} type="checkbox" value={prior} />任务 {prior + 1}
                      </label>
                    ))}
                  </div>}
                </fieldset>
              ))}
              <div><button className="primary" type="submit" disabled={busy}>派发计划</button></div>
            </form> : <form className="owner-form" key={`assign:${selected.request_id}:${latestClarificationId}`}
              onSubmit={(event) => void assign(event, selected)}>
              <TaskFields brief={taskBrief(selected)} members={members} disabled={busy} />
              <div><button className="primary" type="submit" disabled={busy}>派发任务</button></div>
            </form>}
          </>)}
          {planIds.length > 0 && <section className="owner-task" aria-label="计划进度">
            <h2>任务计划</h2>
            {selected.task_progress && <p className="muted">
              已验收 {selected.task_progress.accepted} / {selected.task_progress.total} 项
            </p>}
            <div className="owner-actions">
              {tasks.map(({ assignment: item }) => (
                <button key={item.task_id} type="button" className={item.task_id === activeTaskId ? "primary" : "secondary"}
                  aria-pressed={item.task_id === activeTaskId} disabled={busy} onClick={() => setActiveTaskId(item.task_id)}>
                  {item.task.title} · {waitingForPredecessors(item) ? "等待前序任务" : taskStatus(item)}
                </button>
              ))}
            </div>
            {selected.status === "in_progress" && selected.task_lifecycle === "open" && (confirmCancel
              ? <div className="owner-clarification">
                <p>取消计划会停止所有未完成的任务，已验收的证据会保留。</p>
                <div className="owner-actions">
                  <button className="secondary" type="button" disabled={busy}
                    onClick={() => void cancelPlan(selected.request_id)}>确认取消计划</button>
                  <button className="text-button" type="button" disabled={busy} onClick={() => setConfirmCancel(false)}>继续执行</button>
                </div>
              </div>
              : <div><button className="text-button" type="button" disabled={busy}
                  onClick={() => setConfirmCancel(true)}>取消任务计划</button></div>)}
          </section>}
          {assignment && <section className="owner-task" key={assignment.task_id} aria-label="任务详情">
            <h2>{assignment.task.title}</h2>
            <p className="muted">
              {waitingForPredecessors(assignment) ? "等待前序任务" : taskStatus(assignment)}
              {" · "}{roster?.agents.find(({ agent_id }) => agent_id === assignment.agent_id)?.name ?? assignment.agent_id}
              {" · "}{roster?.devices.find(({ device_id }) => device_id === assignment.device_id)?.name ?? assignment.device_id}
              {" · "}{assignment.runtime}
            </p>
            {Boolean(assignment.task.blockedBy?.length) && <p className="owner-text">
              依赖任务：{assignment.task.blockedBy?.map((id) => tasks.find(({ assignment }) => assignment.task_id === id)
                ?.assignment.task.title ?? id).join("、")}
            </p>}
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
          </section>}
          {canRelay && <form className="owner-form" key={`relay:${selected.request_id}`}
              onSubmit={(event) => void relay(event, selected.request_id)}>
                <label>给需求方的回复
                  <textarea name="message" rows={3} maxLength={8000} required disabled={busy} />
                </label>
                <div><button className="primary" type="submit" disabled={busy}>转达验收结果</button></div>
              </form>}
          {selected.result && <section className="owner-task" aria-label="已转达结果">
            <h2>已转达结果</h2>
            <p className="owner-text">{selected.result}</p>
          </section>}
        </>}
      </section>
    </div>
  );
}
