import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import { OwnerDesk } from "./OwnerDesk";
import { SetupGuide } from "./SetupGuide";
import "./App.css";

type Page = "chat" | "team" | "sessions" | "connection";
type Mode = "captain" | "swarm";
type IconName = Page | Mode | "refresh" | "plus" | "send" | "check" | "arrow";

interface Service {
  service: string;
  implementation?: string;
  version?: string;
}

interface Device {
  accountId: string;
  deviceId: string;
  name: string;
}

interface PairedDevice {
  endpoint: string;
  device: Device;
}

interface PairingCode {
  code: string;
  expires_at: number;
}

interface Clarification {
  clarification_id: string;
  question: string;
  answer?: string | null;
}

interface CustomerRequest {
  request_id: string;
  message: string;
  collaboration_mode: Mode;
  created_at: number;
  status: string;
  result?: string | null;
  clarifications?: Clarification[];
}

interface CustomerPage {
  requests: CustomerRequest[];
  next_cursor: number | null;
}

interface TeamDevice {
  device_id: string;
  name: string;
  platform: string;
  presence: string;
}

interface TeamAgent {
  agent_id: string;
  name: string;
  role: string;
  parent_agent_id?: string | null;
  device_id?: string | null;
  status: string;
  current_task_id?: string | null;
}

interface Roster {
  devices: TeamDevice[];
  agents: TeamAgent[];
  connection_route?: "lan" | "local" | "configured";
}

interface SessionRecord {
  id: string;
  account_id: string;
  device_id: string;
  source: string;
  source_session_id: string;
  source_updated_at: number;
  deleted: boolean;
}

interface SessionPage {
  account_id: string;
  changes: { cursor: number; record: SessionRecord }[];
  cursor: number;
  has_more: boolean;
}

interface SessionSyncResult {
  published: number;
  complete_sources: string[];
  incomplete_sources: string[];
}

const navigation = [
  { id: "chat", label: "客服" },
  { id: "team", label: "团队" },
  { id: "sessions", label: "会话索引" },
  { id: "connection", label: "连接设置" },
] as const;

const modeLabels = { captain: "队长模式", swarm: "蜂群模式" };

const statuses: Record<string, string> = {
  received: "已收到",
  needs_clarification: "等待补充",
  in_progress: "进行中",
  completed: "已完成",
  canceled: "已取消",
  online: "在线",
  offline: "离线",
  unknown: "未知",
  idle: "空闲",
  working: "工作中",
  busy: "忙碌",
  active: "活动中",
  awaiting_review: "等待审核",
  blocked: "阻塞",
};

const roles: Record<string, string> = {
  lead: "队长",
  member: "固定成员",
  subagent: "临时成员",
  temporary_subagent: "临时成员",
};

const sourceLabels: Record<string, string> = {
  codex: "Codex",
  opencode: "OpenCode",
  "deepseek-harness": "DeepSeek Harness",
  workbuddy: "WorkBuddy",
  eta: "Eta",
};

const formatTimestamp = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
});

function Icon({ name }: { name: IconName }) {
  const paths: Record<IconName, ReactNode> = {
    chat: <path d="M20 11a7 7 0 0 1-7 7H9l-4 3v-5a7 7 0 0 1-2-5 7 7 0 0 1 7-7h3a7 7 0 0 1 7 7ZM8 11h8m-8 3h4" />,
    team: <><circle cx="9" cy="8" r="3" /><path d="M3 19v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 5a3 3 0 0 1 0 6m1 2a4 4 0 0 1 4 4v2" /></>,
    sessions: <path d="M4 7h16M6 7V4h12v3m2 0v13H4V7m6 5h4" />,
    connection: <path d="M9 15l6-6m-5 6-2 2a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m0 6a3.5 3.5 0 0 0 5 0l4-4a3.5 3.5 0 0 0-5-5l-2 2" />,
    captain: <><path d="m3 10 4 3 5-6 5 6 4-3-2 7H5l-2-7Zm3 10h12" /></>,
    swarm: <><circle cx="12" cy="6" r="3" /><circle cx="6" cy="17" r="3" /><circle cx="18" cy="17" r="3" /><path d="m7.5 14.4 3-5.8m6 5.8-3-5.8M9 17h6" /></>,
    refresh: <path d="M20 7v5h-5m4.7-3A8 8 0 1 0 20 15m0-3-2-2" />,
    plus: <path d="M12 5v14M5 12h14" />,
    send: <path d="M12 19V5m-6 6 6-6 6 6" />,
    check: <path d="m5 12 5 5 9-10" />,
    arrow: <path d="m9 6 6 6-6 6" />,
  };

  return (
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  );
}

function messageForError(error: unknown) {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") {
    return error.message;
  }
  return "操作失败，请稍后重试。";
}

function timestamp(value?: number) {
  return value && Number.isFinite(value) && value > 0 ? formatTimestamp.format(value) : "—";
}

function EmptyState({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <span className="empty-icon"><Icon name={icon} /></span>
      <h2>{title}</h2>
      {children}
    </div>
  );
}

function ChatMessage({ speaker, label, children }: { speaker: "team" | "user"; label: string; children: string }) {
  return (
    <div className={`chat-message ${speaker}`}>
      <span className="message-label">{label}</span>
      <p>{children}</p>
    </div>
  );
}

function PairingCodeForm({ endpoint, disabled }: { endpoint: string; disabled: boolean }) {
  const [issuedCode, setIssuedCode] = useState<PairingCode>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || disabled || !endpoint.trim()) return;
    const form = event.currentTarget;
    const ownerKey = String(new FormData(form).get("owner-key") ?? "").trim();
    form.reset();
    setError("");
    setIssuedCode(undefined);
    if (!ownerKey) {
      setError("请输入当前服务的拥有者密钥。");
      return;
    }
    setBusy(true);
    try {
      setIssuedCode(await invoke<PairingCode>("issue_pairing_code", { endpoint, ownerKey }));
    } catch (error) {
      setError(messageForError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="connection-card" autoComplete="off" onSubmit={issue}>
      <div>
        <h2>为设备生成配对码</h2>
        <p>填入协调服务启动窗口显示的拥有者密钥，将生成的配对码输入要连接的设备。</p>
      </div>
      <label htmlFor="owner-key">拥有者密钥</label>
      <input id="owner-key" name="owner-key" type="password" autoComplete="off"
        spellCheck={false} required disabled={busy || disabled || !endpoint.trim()} />
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="connection-actions">
        <button className="secondary" type="submit" disabled={busy || disabled || !endpoint.trim()}>
          {busy ? "正在生成" : "生成配对码"}
        </button>
      </div>
      {issuedCode && <div className="pairing-code-result" role="status">
        <code>{issuedCode.code}</code>
        <p>有效期至 {timestamp(issuedCode.expires_at)}，仅可使用一次。</p>
      </div>}
    </form>
  );
}

function App() {
  const [page, setPage] = useState<Page>("chat");
  const [ownerDeskOpen, setOwnerDeskOpen] = useState(false);
  const [setupGuideOpen, setSetupGuideOpen] = useState(false);
  const [endpoint, setEndpoint] = useState("http://127.0.0.1:13090");
  const [pairedEndpoint, setPairedEndpoint] = useState("");
  const [device, setDevice] = useState<Device>();
  const [service, setService] = useState<Service>();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [restoringPairing, setRestoringPairing] = useState(true);
  const [savedPairingError, setSavedPairingError] = useState(false);
  const [connectionError, setConnectionError] = useState("");
  const [mode, setMode] = useState<Mode>("captain");
  const [draft, setDraft] = useState("");
  const [answer, setAnswer] = useState("");
  const [requests, setRequests] = useState<CustomerRequest[]>([]);
  const [olderCursor, setOlderCursor] = useState<number | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [requestError, setRequestError] = useState("");
  const [sendBusy, setSendBusy] = useState(false);
  const [roster, setRoster] = useState<Roster>();
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [sessionsCapped, setSessionsCapped] = useState(false);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [syncingSessions, setSyncingSessions] = useState(false);
  const [sessionSyncResult, setSessionSyncResult] = useState<SessionSyncResult>();
  const [sessionSyncError, setSessionSyncError] = useState("");
  const [readErrors, setReadErrors] = useState<Partial<Record<Page, string>>>({});
  const [reading, setReading] = useState<Partial<Record<Page, boolean>>>({});
  const accountGeneration = useRef(0);
  const sessionIndex = useRef({ cursor: 0, records: new Map<string, SessionRecord>() });
  const sessionSyncInFlight = useRef(false);
  const readInFlight = useRef(new Map<Page, number>());
  const olderReadInFlight = useRef<number | null>(null);
  const pagingStarted = useRef(false);
  const sendInFlight = useRef(false);
  const requestVersion = useRef(0);
  const selectedRequestId = useRef("");
  const pendingRequest = useRef<{ id: string; key: string } | undefined>(undefined);
  const chatInput = useRef<HTMLTextAreaElement>(null);

  const selected = requests.find((request) => request.request_id === selectedId);
  const readError = readErrors[page];
  const readBusy = reading[page];
  const showingSetupGuide = page === "chat" && !restoringPairing && (!device || setupGuideOpen);
  const clarifications = selected?.clarifications ?? [];
  const lastClarification = clarifications[clarifications.length - 1];
  const pendingClarification = selected?.status === "needs_clarification" && !lastClarification?.answer
    ? lastClarification
    : undefined;

  function changeEndpoint(value: string) {
    setEndpoint(value);
    setService(undefined);
    setConnectionError("");
  }

  async function checkConnection() {
    if (!endpoint.trim() || connectionBusy || restoringPairing) return;
    setConnectionBusy(true);
    setConnectionError("");
    setService(undefined);
    try {
      setService(await invoke<Service>("check_service", { endpoint: endpoint.trim() }));
    } catch (error) {
      setConnectionError(messageForError(error));
    } finally {
      setConnectionBusy(false);
    }
  }

  function resetWorkspace() {
    accountGeneration.current += 1;
    setOwnerDeskOpen(false);
    setSetupGuideOpen(false);
    pendingRequest.current = undefined;
    olderReadInFlight.current = null;
    pagingStarted.current = false;
    setReading({});
    setReadErrors({});
    setRequestError("");
    setDraft("");
    setAnswer("");
    setSelectedId("");
    selectedRequestId.current = "";
    setRequests([]);
    setOlderCursor(null);
    setLoadingOlder(false);
    setRoster(undefined);
    setSessions([]);
    setSessionsCapped(false);
    setSessionsLoaded(false);
    sessionIndex.current = { cursor: 0, records: new Map() };
    setSessionSyncResult(undefined);
    setSessionSyncError("");
  }

  async function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (connectionBusy || restoringPairing || sendInFlight.current || sessionSyncInFlight.current) return;
    const target = endpoint.trim();
    setConnectionBusy(true);
    setConnectionError("");
    try {
      const paired = await invoke<PairedDevice>("pair_device", { endpoint: target, code: code.trim(), name: name.trim() });
      resetWorkspace();
      setDevice(paired.device);
      setPairedEndpoint(paired.endpoint);
      if (endpoint !== paired.endpoint) setService(undefined);
      setEndpoint(paired.endpoint);
      setName(paired.device.name);
      setSavedPairingError(false);
      setCode("");
      setPage("chat");
    } catch (error) {
      setConnectionError(messageForError(error));
    } finally {
      setConnectionBusy(false);
    }
  }

  async function disconnect() {
    if (connectionBusy || restoringPairing || sendInFlight.current || sessionSyncInFlight.current) return;
    setConnectionBusy(true);
    setConnectionError("");
    try {
      await invoke("disconnect");
      resetWorkspace();
      setDevice(undefined);
      setPairedEndpoint("");
      setCode("");
      setSavedPairingError(false);
    } catch (error) {
      setConnectionError(messageForError(error));
    } finally {
      setConnectionBusy(false);
    }
  }

  async function loadOlderRequests() {
    if (!device || olderCursor === null || olderReadInFlight.current !== null) return;
    const generation = accountGeneration.current;
    const cursor = olderCursor;
    olderReadInFlight.current = generation;
    pagingStarted.current = true;
    setLoadingOlder(true);
    setReadErrors((prior) => ({ ...prior, chat: "" }));
    try {
      const response = await invoke<CustomerPage>("list_requests", { cursor });
      if (accountGeneration.current !== generation) return;
      if (response.next_cursor !== null
          && (!Number.isSafeInteger(response.next_cursor) || response.next_cursor <= 0 || response.next_cursor >= cursor)) {
        throw new Error("客服历史分页没有前进，请重试。");
      }
      setRequests((prior) => {
        const existing = new Set(prior.map((request) => request.request_id));
        return [...prior, ...response.requests.filter((request) => !existing.has(request.request_id))];
      });
      setOlderCursor(response.next_cursor);
    } catch (error) {
      if (accountGeneration.current === generation) {
        setReadErrors((prior) => ({ ...prior, chat: messageForError(error) }));
      }
    } finally {
      if (olderReadInFlight.current === generation) {
        olderReadInFlight.current = null;
        setLoadingOlder(false);
      }
    }
  }

  const refresh = useCallback(async (target: Page, silent = false) => {
    if (!device || target === "connection") return;
    if (target === "sessions" && sessionSyncInFlight.current) return;
    const generation = accountGeneration.current;
    if (readInFlight.current.get(target) === generation) return;
    readInFlight.current.set(target, generation);
    if (!silent) {
      setReading((prior) => ({ ...prior, [target]: true }));
      setReadErrors((prior) => ({ ...prior, [target]: "" }));
    }
    try {
      if (target === "chat") {
        const version = requestVersion.current;
        const response = await invoke<CustomerPage>("list_requests");
        if (accountGeneration.current === generation && requestVersion.current === version) {
          const current = new Set(response.requests.map((request) => request.request_id));
          setRequests((prior) => {
            return [...response.requests, ...prior.filter((request) => !current.has(request.request_id))];
          });
          if (!pagingStarted.current) {
            setOlderCursor((prior) => {
              if (prior === null || response.next_cursor === null) return response.next_cursor ?? prior;
              return Math.min(prior, response.next_cursor);
            });
          }
          const selected = selectedRequestId.current;
          if (selected && !current.has(selected)) {
            const { request } = await invoke<{ request: CustomerRequest }>("get_request", { requestId: selected });
            if (accountGeneration.current === generation && requestVersion.current === version) {
              setRequests((prior) => prior.map((item) => item.request_id === selected ? request : item));
            }
          }
        }
      } else if (target === "team") {
        const response = await invoke<Roster>("team_roster");
        if (accountGeneration.current === generation) setRoster(response);
      } else {
        const { records, cursor: previousCursor } = sessionIndex.current;
        let cursor = previousCursor;
        let hasMore = true;
        for (let turn = 0; turn < 20 && hasMore; turn += 1) {
          const response = await invoke<SessionPage>("list_sessions", { cursor });
          if (accountGeneration.current !== generation) return;
          const last = response.changes[response.changes.length - 1]?.cursor ?? cursor;
          if (response.account_id !== device.accountId
              || !Number.isSafeInteger(response.cursor)
              || last !== response.cursor
              || response.changes.some((change, i) => change.cursor !== cursor + i + 1)
              || response.changes.some(({ record }) => record.account_id !== device.accountId)
              || (response.has_more && response.cursor <= cursor)) {
            throw new Error("服务返回了无效的会话索引页，请重试。");
          }
          for (const { record } of response.changes) {
            if (record.deleted) records.delete(record.id);
            else records.set(record.id, record);
          }
          cursor = response.cursor;
          sessionIndex.current.cursor = cursor;
          hasMore = response.has_more;
        }
        if (accountGeneration.current === generation) {
          setSessions([...records.values()].sort((a, b) => b.source_updated_at - a.source_updated_at));
          setSessionsCapped(hasMore);
          setSessionsLoaded(true);
        }
      }
    } catch (error) {
      if (accountGeneration.current === generation && !silent) {
        if (target === "sessions") {
          setSessions([...sessionIndex.current.records.values()].sort((a, b) => b.source_updated_at - a.source_updated_at));
        }
        setReadErrors((prior) => ({ ...prior, [target]: messageForError(error) }));
      }
    } finally {
      if (readInFlight.current.get(target) === generation) {
        readInFlight.current.delete(target);
        if (!silent && accountGeneration.current === generation) {
          setReading((prior) => ({ ...prior, [target]: false }));
        }
      }
    }
  }, [device]);

  async function syncSessions() {
    if (!device || connectionBusy || readInFlight.current.has("sessions") || sessionSyncInFlight.current) return;
    const generation = accountGeneration.current;
    sessionSyncInFlight.current = true;
    setSyncingSessions(true);
    setSessionSyncResult(undefined);
    setSessionSyncError("");
    try {
      const outcome = await invoke<SessionSyncResult>("sync_local_sessions");
      if (accountGeneration.current !== generation) return;
      setSessionSyncResult(outcome);
    } catch (error) {
      if (accountGeneration.current === generation) setSessionSyncError(messageForError(error));
      return;
    } finally {
      sessionSyncInFlight.current = false;
      setSyncingSessions(false);
    }
    await refresh("sessions");
  }

  useEffect(() => {
    let active = true;
    async function restorePairing() {
      try {
        const paired = await invoke<PairedDevice | null>("paired_device");
        if (!active || !paired) return;
        setDevice(paired.device);
        setPairedEndpoint(paired.endpoint);
        setEndpoint(paired.endpoint);
        setName(paired.device.name);
      } catch (error) {
        if (!active) return;
        setSavedPairingError(true);
        setConnectionError(messageForError(error));
        setPage("connection");
      } finally {
        if (active) setRestoringPairing(false);
      }
    }
    void restorePairing();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    void refresh(page);
    if (page !== "chat" || !device) return;
    const timer = window.setInterval(() => { void refresh("chat", true); }, 8000);
    return () => window.clearInterval(timer);
  }, [device, page, refresh]);

  useEffect(() => {
    if (!device || connectionBusy) return;
    let timer: number;
    let stopped = false;
    const sendHeartbeat = async () => {
      try {
        await invoke("heartbeat");
      } catch {
        // Let the service mark the device offline while the connection is unavailable.
      } finally {
        if (!stopped) timer = window.setTimeout(() => void sendHeartbeat(), 20_000);
      }
    };
    void sendHeartbeat();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [device, connectionBusy]);

  function navigate(target: Page) {
    if (page === target) return;
    setPage(target);
    setOwnerDeskOpen(false);
    setSetupGuideOpen(false);
  }

  function selectRequest(id: string) {
    selectedRequestId.current = id;
    setSelectedId(id);
    setAnswer("");
    setRequestError("");
  }

  function updateRequest(request: CustomerRequest) {
    requestVersion.current += 1;
    setRequests((prior) => {
      const index = prior.findIndex((item) => item.request_id === request.request_id);
      if (index < 0) return [request, ...prior];
      return prior.map((item) => item.request_id === request.request_id ? request : item);
    });
    selectRequest(request.request_id);
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!device || connectionBusy || sendInFlight.current) return;
    const text = (pendingClarification ? answer : draft).trim();
    if (!text) return;
    sendInFlight.current = true;
    setSendBusy(true);
    setRequestError("");
    try {
      if (selected && pendingClarification) {
        const { request } = await invoke<{ request: CustomerRequest }>("answer_request", {
          requestId: selected.request_id, clarificationId: pendingClarification.clarification_id, answer: text,
        });
        updateRequest(request);
      } else {
        const key = JSON.stringify([mode, text]);
        if (pendingRequest.current?.key !== key) {
          pendingRequest.current = { id: crypto.randomUUID(), key };
        }
        const { request } = await invoke<{ request: CustomerRequest }>("send_request", {
          message: text, mode, clientRequestId: pendingRequest.current.id,
        });
        updateRequest(request);
        setDraft("");
        pendingRequest.current = undefined;
      }
    } catch (error) {
      setRequestError(messageForError(error));
    } finally {
      sendInFlight.current = false;
      setSendBusy(false);
    }
  }

  function handleComposerKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.key !== "Enter" || !event.ctrlKey) return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }

  return (
    <div className="workspace">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark"><Icon name="swarm" /></span>
          <span>Agents-PC Team</span>
        </div>
        <nav className="navigation" aria-label="工作区">
          {navigation.map(({ id, label }) => (
            <button key={id} type="button" onClick={() => navigate(id)} aria-label={label} title={label}
              aria-current={page === id ? "page" : undefined}>
              <Icon name={id} /><span>{label}</span>
            </button>
          ))}
        </nav>
        <button className="device-card" type="button" onClick={() => navigate("connection")} aria-label="设备连接设置">
          <span className={`status-dot ${device ? "online" : ""}`} />
          <span><strong>{device ? device.name : restoringPairing ? "正在恢复配对" : "设备未配对"}</strong>
            <small>{device ? (pairedEndpoint || "已配对") : "连接协调服务"}</small></span>
        </button>
      </aside>

      <main className="content">
        <header className="topbar">
          <h1>{navigation.find(({ id }) => id === page)?.label}</h1>
          <div className="owner-actions">
            {device && page === "chat" && !ownerDeskOpen &&
              <button className="text-button" type="button" onClick={() => setSetupGuideOpen(!setupGuideOpen)}>
                {showingSetupGuide ? "返回对话" : "配置助手"}
              </button>}
            {device && page === "chat" && !showingSetupGuide &&
              <button className="text-button" type="button" aria-pressed={ownerDeskOpen}
                onClick={() => setOwnerDeskOpen(!ownerDeskOpen)}>
                {ownerDeskOpen ? "返回对话" : "处理需求"}
              </button>}
            {device && page !== "connection" && !ownerDeskOpen && !showingSetupGuide &&
              <button className="text-button" type="button" onClick={() => void refresh(page)}
                disabled={readBusy || (page === "sessions" && syncingSessions)}>
                <Icon name="refresh" /><span>{readBusy ? "刷新中" : "刷新"}</span>
              </button>}
          </div>
        </header>
        {readError && page !== "connection" && !ownerDeskOpen && !showingSetupGuide &&
          <p className="notice page-notice" role="alert">{readError}</p>}

        {page === "connection" &&
          <div className="page-content connection-page">
            <form className="connection-card" onSubmit={pair}>
              <div>
                <h2>配对此设备</h2>
                <p>从拥有者获取一次性配对码，绑定这台设备。</p>
              </div>
              <label htmlFor="endpoint">服务地址</label>
              <div className="endpoint-row">
                <input id="endpoint" type="url" value={endpoint} onChange={(event) => changeEndpoint(event.currentTarget.value)}
                  placeholder="https://team.example.com" required disabled={connectionBusy || restoringPairing} />
                <button type="button" className="secondary" onClick={() => void checkConnection()}
                  disabled={connectionBusy || restoringPairing || !endpoint.trim()}>检查连接</button>
              </div>
              {service && <p className="success" role="status">
                <Icon name="check" /> 服务可用{service.version ? ` · ${service.version}` : ""}
              </p>}
              <label htmlFor="device-name">设备名称</label>
              <input id="device-name" value={name} onChange={(event) => setName(event.currentTarget.value)}
                placeholder="例如：工作电脑" maxLength={120} required disabled={connectionBusy || restoringPairing} />
              <label htmlFor="pairing-code">一次性配对码</label>
              <input id="pairing-code" type="password" value={code} onChange={(event) => setCode(event.currentTarget.value)}
                autoComplete="one-time-code" maxLength={128} required disabled={connectionBusy || restoringPairing} />
              {connectionError && <p className="notice" role="alert">{connectionError}</p>}
              <div className="connection-actions">
                <button className="primary" type="submit"
                  disabled={connectionBusy || restoringPairing || sendBusy || syncingSessions || !endpoint.trim() || !name.trim() || !code.trim()}>
                  {device ? "重新配对" : "配对设备"}
                </button>
                {(device || savedPairingError) && <button className="secondary" type="button" onClick={() => void disconnect()}
                  disabled={connectionBusy || restoringPairing || sendBusy || syncingSessions}>{device ? "断开连接" : "清除保存的配对"}</button>}
              </div>
            </form>
            <PairingCodeForm key={endpoint} endpoint={endpoint} disabled={connectionBusy || restoringPairing} />
          </div>}

        {page !== "connection" && !device && !showingSetupGuide && <EmptyState icon={page} title={restoringPairing ? "正在恢复配对" : "先配对设备"}>
          {!restoringPairing && <>
            <p>连接协调服务后，就可以提交需求和查看团队。</p>
            <button className="primary" type="button" onClick={() => navigate("connection")}>连接设置 <Icon name="arrow" /></button>
          </>}
        </EmptyState>}

        {showingSetupGuide && <SetupGuide endpoint={endpoint} paired={Boolean(device)} connectionBusy={connectionBusy}
          serviceAvailable={Boolean(service)} connectionError={connectionError} onCheck={() => void checkConnection()}
          onOpenConnection={() => navigate("connection")} onOpenTeam={() => navigate("team")}
          onOpenSessions={() => navigate("sessions")} />}

        {page === "chat" && device && ownerDeskOpen &&
          <OwnerDesk key={device.deviceId} deviceId={device.deviceId} endpoint={pairedEndpoint} formatError={messageForError} />}

        {page === "chat" && device && !ownerDeskOpen && !showingSetupGuide &&
          <div className="chat-layout">
            <section className="history" aria-label="需求历史">
              <button className="secondary" type="button" disabled={sendBusy} onClick={() => { selectRequest(""); chatInput.current?.focus(); }}>
                <Icon name="plus" /> 新建需求
              </button>
              <div className="history-list">
                {requests.length === 0 && <p>暂无历史需求</p>}
                {requests.map((request) => (
                  <button key={request.request_id} type="button" onClick={() => selectRequest(request.request_id)}
                    disabled={sendBusy} aria-pressed={selectedId === request.request_id}>
                    <strong>{request.message}</strong>
                    <small>{statuses[request.status] ?? request.status} · {modeLabels[request.collaboration_mode]}</small>
                  </button>
                ))}
                {olderCursor !== null &&
                  <button className="load-older" type="button" onClick={() => void loadOlderRequests()} disabled={loadingOlder}>
                    {loadingOlder ? "加载中…" : "加载更早的需求"}
                  </button>}
              </div>
            </section>
            <section className="conversation" aria-label="客服对话">
              <div className="messages" aria-live="polite">
                {selected ? <>
                  <div className="thread-heading">
                    <span className="status-tag">{statuses[selected.status] ?? selected.status}</span>
                    <time>{timestamp(selected.created_at)}</time>
                    <span>{modeLabels[selected.collaboration_mode]}</span>
                  </div>
                  <ChatMessage speaker="user" label="你">{selected.message}</ChatMessage>
                  {selected.clarifications?.map(({ clarification_id, question, answer: response }) =>
                    <div className="clarification" key={clarification_id}>
                      <ChatMessage speaker="team" label="客服">{question}</ChatMessage>
                      {response && <ChatMessage speaker="user" label="你">{response}</ChatMessage>}
                    </div>)}
                  {selected.result && <ChatMessage speaker="team" label="团队回复">{selected.result}</ChatMessage>}
                </> : <EmptyState icon="chat" title="今天想让团队做什么？">
                  <p>描述你的需求和预期结果。</p>
                </EmptyState>}
              </div>
              {(!selected || pendingClarification) &&
                <form className="composer" onSubmit={send}>
                  <textarea ref={chatInput} aria-label={pendingClarification ? "补充说明" : "需求内容"}
                    value={pendingClarification ? answer : draft} maxLength={pendingClarification ? 2000 : 4000}
                    onKeyDown={handleComposerKey}
                    placeholder={pendingClarification ? "补充说明…" : "输入需求…"} disabled={sendBusy}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      if (pendingClarification) setAnswer(value);
                      else setDraft(value);
                    }} />
                  {requestError && <p className="notice" role="alert">{requestError}</p>}
                  <div className="composer-actions">
                    {pendingClarification ? <span>等待你的补充</span> :
                      <fieldset className="mode-picker">
                        <legend className="visually-hidden">协作模式</legend>
                        {(["captain", "swarm"] as const).map((option) =>
                          <label key={option} title={option === "captain" ? "由队长协调，成员互不通信" : "成员之间可以交流协作"}>
                            <input type="radio" name="collaboration-mode" value={option} checked={mode === option}
                              disabled={sendBusy} onChange={() => setMode(option)} />
                            <span><Icon name={option} />{modeLabels[option]}</span>
                          </label>)}
                      </fieldset>}
                    <button className="send-button" type="submit" title="发送 (Ctrl+Enter)" aria-label={sendBusy ? "发送中" : "发送"}
                      disabled={sendBusy || !(pendingClarification ? answer : draft).trim()}><Icon name="send" /></button>
                  </div>
                </form>}
            </section>
          </div>}

        {page === "team" && device && <div className="page-content team-page">
          {roster && <>
            {roster.connection_route && <p className="muted">{
              { lan: "局域网直连", local: "本机连接", configured: "使用已配置的服务地址" }[roster.connection_route]
            }</p>}
            <section>
              <h2>成员 <span>{roster.agents.length}</span></h2>
              {roster.agents.length ? <ul className="data-list">
                {roster.agents.map((agent) => {
                  const teamDevice = roster.devices.find(({ device_id }) => device_id === agent.device_id);
                  const leader = roster.agents.find(({ agent_id }) => agent_id === agent.parent_agent_id);
                  return <li key={agent.agent_id}>
                    <span className="row-icon"><Icon name={agent.role === "lead" ? "captain" : "team"} /></span>
                    <div><strong>{agent.name}</strong><small>
                      {[roles[agent.role] ?? agent.role, leader?.name, teamDevice?.name, agent.current_task_id].filter(Boolean).join(" · ")}
                    </small></div>
                    <span className="status-tag">{statuses[agent.status] ?? agent.status}</span>
                  </li>;
                })}
              </ul> : <p className="muted">团队还没有成员。</p>}
            </section>
            <section>
              <h2>设备 <span>{roster.devices.length}</span></h2>
              {roster.devices.length ? <ul className="data-list">
                {roster.devices.map((teamDevice) =>
                  <li key={teamDevice.device_id}>
                    <span className={`status-dot ${teamDevice.presence === "online" ? "online" : ""}`} />
                    <div><strong>{teamDevice.name}</strong><small>{teamDevice.platform}</small></div>
                    <span className="status-tag">{statuses[teamDevice.presence] ?? teamDevice.presence}</span>
                  </li>)}
              </ul> : <p className="muted">暂无配对设备。</p>}
            </section>
          </>}
        </div>}

        {page === "sessions" && device && <div className="page-content sessions-page">
          <div className="session-actions">
            <button className="secondary" type="button" onClick={() => void syncSessions()} disabled={syncingSessions || readBusy}>
              {syncingSessions ? "正在同步" : "扫描并同步本机会话"}
            </button>
            {sessionsCapped && <button className="secondary" type="button" onClick={() => void refresh("sessions")}
              disabled={syncingSessions || readBusy}>继续加载</button>}
            {readError && <button className="secondary" type="button" onClick={() => {
              sessionIndex.current = { cursor: 0, records: new Map() };
              setSessions([]);
              setSessionsLoaded(false);
              setSessionsCapped(false);
              void refresh("sessions");
            }} disabled={syncingSessions || readBusy}>重新载入索引</button>}
          </div>
          {sessionSyncResult && <p role="status" className="muted">
            {sessionSyncResult.published ? `已同步 ${sessionSyncResult.published} 条索引变更。` : "没有新的索引变更。"}
            {!sessionSyncResult.complete_sources.length && !sessionSyncResult.incomplete_sources.length && "未在本机找到支持的会话来源。"}
            {sessionSyncResult.incomplete_sources.length > 0 &&
              `${sessionSyncResult.incomplete_sources.map((source) => sourceLabels[source] ?? source).join("、")} 未能完整读取，已保留以前同步的会话。`}
          </p>}
          {sessionSyncError && <p className="notice" role="alert">{sessionSyncError} 可以再次同步以继续上传。</p>}
          {sessionsLoaded && <>
            {sessions.length ? <ul className="data-list">
              {sessions.map((record) =>
                <li key={record.id}>
                  <span className="row-icon"><Icon name="sessions" /></span>
                  <div><strong>{record.source_session_id}</strong><small>
                    {sourceLabels[record.source] ?? record.source} · {roster?.devices.find(({ device_id }) => device_id === record.device_id)?.name ?? record.device_id}
                  </small></div>
                  <time>{timestamp(record.source_updated_at)}</time>
                </li>)}
            </ul> : <EmptyState icon="sessions" title="暂无同步的会话索引" />}
          </>}
        </div>}
      </main>
    </div>
  );
}

export default App;
