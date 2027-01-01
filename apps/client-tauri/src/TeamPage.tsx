import { invoke } from "@tauri-apps/api/core";
import { useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";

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

export interface Roster {
  devices: TeamDevice[];
  agents: TeamAgent[];
  connection_route?: "lan" | "local" | "configured";
}

type TeamResult = { action: "agent_created" } | {
  action: "device_revoked";
  current_device: boolean;
  credential_error?: string | null;
};

interface Props {
  roster?: Roster;
  deviceId: string;
  refresh: () => Promise<void>;
  onCurrentRevoked: (error?: string | null) => void;
  icon: (role: string) => ReactNode;
  statusLabel: (status: string) => string;
  messageForError: (error: unknown) => string;
}

const roles: Record<string, string> = {
  lead: "队长",
  member: "固定成员",
  subagent: "临时成员",
  temporary_subagent: "临时成员",
};

const routes = { lan: "局域网直连", local: "本机连接", configured: "使用已配置的服务地址" };

interface TeamBranch {
  agent: TeamAgent;
  children: TeamBranch[];
}

function teamBranches(agents: TeamAgent[]) {
  const byId = new Map(agents.map((agent) => [agent.agent_id, agent]));
  const byParent = new Map<string, TeamAgent[]>();
  for (const agent of agents) {
    if (!agent.parent_agent_id) continue;
    const children = byParent.get(agent.parent_agent_id) ?? [];
    children.push(agent);
    byParent.set(agent.parent_agent_id, children);
  }

  const seen = new Set<string>();
  function branch(agent: TeamAgent): TeamBranch {
    seen.add(agent.agent_id);
    const children: TeamBranch[] = [];
    for (const child of byParent.get(agent.agent_id) ?? []) {
      if (!seen.has(child.agent_id)) children.push(branch(child));
    }
    return { agent, children };
  }

  const roots: TeamBranch[] = [];
  for (const agent of agents) {
    if ((!agent.parent_agent_id || !byId.has(agent.parent_agent_id)) && !seen.has(agent.agent_id)) {
      roots.push(branch(agent));
    }
  }
  for (const agent of agents) {
    if (!seen.has(agent.agent_id)) roots.push(branch(agent));
  }
  return roots;
}

export function TeamPage({ roster, deviceId, refresh, onCurrentRevoked, icon, statusLabel, messageForError }: Props) {
  const [managing, setManaging] = useState(false);
  const [ownerKey, setOwnerKey] = useState("");
  const [agentName, setAgentName] = useState("");
  const [agentDevice, setAgentDevice] = useState("");
  const [revokeTarget, setRevokeTarget] = useState<TeamDevice>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const operationInFlight = useRef(false);
  const pendingAgent = useRef<{ input: string; id: string } | undefined>(undefined);
  if (!roster) return <div className="page-content team-page" />;

  const lead = roster.agents.find((agent) => agent.role === "lead");
  const devices = new Map(roster.devices.map((item) => [item.device_id, item]));
  const agents = new Map(roster.agents.map((item) => [item.agent_id, item]));
  const role = lead ? "固定成员" : "队长";

  function toggleManagement() {
    setManaging(!managing);
    setError("");
    setNotice("");
    if (managing) {
      setOwnerKey("");
      setAgentName("");
      setAgentDevice("");
      setRevokeTarget(undefined);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>, confirmedDevice?: TeamDevice) {
    event.preventDefault();
    if (operationInFlight.current || !ownerKey.trim()) return;
    const name = agentName.trim();
    if (!confirmedDevice && (!name || (lead && !devices.has(agentDevice)))) return;

    operationInFlight.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      let operation;
      if (confirmedDevice) {
        operation = { action: "revoke_device", target_device_id: confirmedDevice.device_id };
      } else {
        const input = JSON.stringify([name, lead?.agent_id, agentDevice]);
        if (pendingAgent.current?.input !== input) {
          pendingAgent.current = { input, id: crypto.randomUUID() };
        }
        const agent = { agent_id: pendingAgent.current.id, name, device_id: agentDevice || null };
        operation = lead
          ? { ...agent, action: "create_member", parent_agent_id: lead.agent_id }
          : { ...agent, action: "create_lead" };
      }
      const result = await invoke<TeamResult>("owner_team", { deviceId, ownerKey: ownerKey.trim(), operation });
      if (result.action === "device_revoked") {
        setRevokeTarget(undefined);
        if (result.current_device) {
          onCurrentRevoked(result.credential_error);
          return;
        }
        if (agentDevice === confirmedDevice?.device_id) setAgentDevice("");
        setNotice(`已撤销「${confirmedDevice?.name}」的配对。`);
      } else {
        pendingAgent.current = undefined;
        setAgentName("");
        setAgentDevice("");
        setNotice(`已创建${role}「${name}」。`);
      }
      await refresh();
    } catch (failure) {
      setError(messageForError(failure));
    } finally {
      operationInFlight.current = false;
      setBusy(false);
    }
  }

  function showBranches(branches: TeamBranch[]) {
    return <ul className="team-tree">
      {branches.map(({ agent, children }) => {
        const parent = agent.parent_agent_id ? agents.get(agent.parent_agent_id) : undefined;
        const device = agent.device_id ? devices.get(agent.device_id) : undefined;
        const deviceName = device?.name ?? (agent.device_id ? "设备不可用" : "未绑定设备");
        return <li key={agent.agent_id}>
          <div className="team-node">
            <span className="row-icon">{icon(agent.role)}</span>
            <div className="team-node-info">
              <strong>{agent.name}</strong>
              <small>{roles[agent.role] ?? agent.role}{parent ? ` · 归属 ${parent.name}` : agent.parent_agent_id ? " · 上级不可用" : ""}</small>
              <small>{deviceName}{device ? ` · ${statusLabel(device.presence)}` : ""}</small>
              <small>{agent.current_task_id ? `任务 ${agent.current_task_id}` : "无当前任务"}</small>
            </div>
            <span className="status-tag">{statusLabel(agent.status)}</span>
          </div>
          {children.length > 0 && showBranches(children)}
        </li>;
      })}
    </ul>;
  }

  return <div className="page-content team-page">
    <div className="team-toolbar">
      {roster.connection_route && <p className="muted">{routes[roster.connection_route]}</p>}
      <button className="secondary" type="button" onClick={toggleManagement} disabled={busy}
        aria-expanded={managing} aria-controls="team-management">
        {managing ? "关闭管理" : "管理团队"}
      </button>
    </div>
    {managing && <section className="team-management" id="team-management">
      <div className="owner-form">
        <label>拥有者密钥
          <input type="password" value={ownerKey} onChange={(event) => setOwnerKey(event.target.value)}
            autoComplete="off" spellCheck={false} disabled={busy} />
        </label>
      </div>
      {notice && <p role="status" className="muted">{notice}</p>}
      {error && <p role="alert" className="notice">{error}</p>}
      {revokeTarget ? <form className="owner-form team-management-form" onSubmit={(event) => void submit(event, revokeTarget)}>
        <h3>撤销「{revokeTarget.name}」的配对？</h3>
        <p className="muted">{revokeTarget.device_id === deviceId
          ? "撤销后，本机会断开连接。重新使用时需要新的配对码。"
          : "这台设备将断开团队连接。重新使用时需要新的配对码。"}</p>
        <div className="owner-actions">
          <button className="secondary" type="button" onClick={() => { setRevokeTarget(undefined); setError(""); }} disabled={busy}>取消</button>
          <button className="secondary team-revoke-confirm" type="submit" disabled={busy || !ownerKey.trim()}>确认撤销</button>
        </div>
      </form> : <form className="owner-form team-management-form" onSubmit={(event) => void submit(event)}>
        <h3>创建{role}</h3>
        {lead && <p className="muted">归属「{lead.name}」</p>}
        <label>成员名称
          <input maxLength={120} value={agentName} onChange={(event) => setAgentName(event.target.value)} required disabled={busy} />
        </label>
        <label>{lead ? "执行设备" : "执行设备（可选）"}
          <select value={devices.has(agentDevice) ? agentDevice : ""} onChange={(event) => setAgentDevice(event.target.value)}
            disabled={busy} required={Boolean(lead)}>
            <option value="">{lead ? "选择配对设备" : "暂不绑定设备"}</option>
            {roster.devices.map((item) => <option value={item.device_id} key={item.device_id}>
              {item.name}{item.device_id === deviceId ? "（本机）" : ""} · {item.platform}
            </option>)}
          </select>
        </label>
        <div className="owner-actions">
          <button className="secondary" type="submit" disabled={busy || !ownerKey.trim() || !agentName.trim() || Boolean(lead && !devices.has(agentDevice))}>
            {busy ? "正在提交" : `创建${role}`}
          </button>
        </div>
      </form>}
    </section>}
    <section>
      <h2>成员 <span>{roster.agents.length}</span></h2>
      {roster.agents.length ? showBranches(teamBranches(roster.agents)) : <p className="muted">团队还没有成员。</p>}
    </section>
    <section>
      <h2>设备 <span>{roster.devices.length}</span></h2>
      {roster.devices.length ? <ul className="data-list team-devices">
        {roster.devices.map((item) => <li key={item.device_id}>
          <span className={`status-dot ${item.presence === "online" ? "online" : ""}`} />
          <div><strong>{item.name}</strong><small>{item.platform}{item.device_id === deviceId ? " · 本机" : ""}</small></div>
          <span className="status-tag">{statusLabel(item.presence)}</span>
          {managing && <button className="secondary" type="button" disabled={busy}
            aria-label={`撤销${item.name}的配对`} onClick={() => {
              setError("");
              setNotice("");
              setRevokeTarget(item);
              document.getElementById("team-management")?.scrollIntoView({ block: "nearest" });
            }}>撤销配对</button>}
        </li>)}
      </ul> : <p className="muted">暂无配对设备。</p>}
    </section>
  </div>;
}
