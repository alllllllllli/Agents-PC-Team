use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::State;
use uuid::Uuid;

use crate::{Authorization, Coordination, Reply};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(crate) enum TeamAction {
    CreateLead {
        agent_id: String,
        name: String,
        device_id: Option<String>,
    },
    CreateMember {
        agent_id: String,
        name: String,
        parent_agent_id: String,
        device_id: String,
    },
    RevokeDevice {
        target_device_id: String,
    },
}

#[derive(Serialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(crate) enum TeamResult {
    AgentCreated,
    DeviceRevoked {
        current_device: bool,
        credential_error: Option<String>,
    },
}

#[derive(Deserialize)]
struct TeamRoster {
    agents: Vec<RosterAgent>,
    devices: Vec<RosterDevice>,
}

#[derive(Deserialize)]
struct RosterAgent {
    agent_id: String,
    role: String,
    name: String,
    parent_agent_id: Option<String>,
    device_id: Option<String>,
}

#[derive(Deserialize)]
struct RosterDevice {
    device_id: String,
}

struct NewAgent {
    agent_id: String,
    name: String,
    role: &'static str,
    parent_agent_id: Option<String>,
    device_id: Option<String>,
}

impl NewAgent {
    fn registration(&self, roster: &TeamRoster) -> Reply<Value> {
        let name = self.name.trim();
        if Uuid::parse_str(&self.agent_id).is_err()
            || name.is_empty()
            || name.encode_utf16().count() > 120
            || name.chars().any(char::is_control)
        {
            return Err("请输入有效的成员名称。".to_owned());
        }
        let parent_id = self.parent_agent_id.as_deref();
        let device_id = self.device_id.as_deref();
        if let Some(existing) = roster
            .agents
            .iter()
            .find(|agent| agent.agent_id == self.agent_id)
        {
            if existing.name != name
                || existing.role != self.role
                || existing.parent_agent_id.as_deref() != parent_id
                || existing.device_id.as_deref() != device_id
            {
                return Err("成员已变更，请刷新团队后重新提交。".to_owned());
            }
        }
        if let Some(device_id) = device_id
            && !roster
                .devices
                .iter()
                .any(|device| device.device_id == device_id)
        {
            return Err("该设备已不在团队中，请选择一台已配对设备。".to_owned());
        }
        if let Some(parent_id) = parent_id
            && !roster
                .agents
                .iter()
                .any(|agent| agent.agent_id == parent_id && agent.role == "lead")
        {
            return Err("团队队长已变更，请刷新团队后重试。".to_owned());
        }
        Ok(json!({
            "agent_id": self.agent_id,
            "name": name,
            "role": self.role,
            "parent_agent_id": parent_id,
            "device_id": device_id,
        }))
    }
}

#[tauri::command]
pub(crate) async fn owner_team(
    state: State<'_, Coordination>,
    device_id: String,
    owner_key: String,
    operation: TeamAction,
) -> Reply<TeamResult> {
    let session = state.paired_connection()?;
    if session.device.device_id != device_id {
        return Err("设备连接已变更，请重新打开团队管理。".to_owned());
    }
    let owner_key = owner_key.trim();
    if owner_key.is_empty() {
        return Err("请输入当前服务的拥有者密钥。".to_owned());
    }

    let authorization = Authorization::Owner(owner_key);
    if let TeamAction::RevokeDevice { target_device_id } = operation {
        if target_device_id.is_empty() {
            return Err("请选择要撤销配对的设备。".to_owned());
        }
        let response = state
            .request_paired(
                &session,
                "/devices/revoke",
                authorization,
                Some(json!({"device_id": target_device_id})),
            )
            .await?;
        if response["device_id"].as_str() != Some(&target_device_id)
            || response["revoked"].as_bool() != Some(true)
        {
            return Err("服务未确认撤销配对，请刷新设备列表。".to_owned());
        }

        let mut current_device = false;
        let mut credential_error = None;
        if target_device_id == device_id {
            let mut stored = state.connection.lock().map_err(|_| "无法读取配对状态。")?;
            if stored
                .as_ref()
                .ok()
                .and_then(Option::as_ref)
                .is_some_and(|current| {
                    current.token == session.token && current.endpoint == session.endpoint
                })
            {
                current_device = true;
                credential_error = delete_saved_pairing();
                *stored = Ok(None);
            }
        }
        return Ok(TeamResult::DeviceRevoked {
            current_device,
            credential_error,
        });
    }

    let agent = match operation {
        TeamAction::CreateLead {
            agent_id,
            name,
            device_id,
        } => NewAgent {
            agent_id,
            name,
            role: "lead",
            parent_agent_id: None,
            device_id,
        },
        TeamAction::CreateMember {
            agent_id,
            name,
            parent_agent_id,
            device_id,
        } => NewAgent {
            agent_id,
            name,
            role: "member",
            parent_agent_id: Some(parent_agent_id),
            device_id: Some(device_id),
        },
        TeamAction::RevokeDevice { .. } => unreachable!(),
    };
    let roster = state
        .request_paired(
            &session,
            "/team/roster",
            Authorization::Device(&session.token),
            None,
        )
        .await?;
    let roster: TeamRoster = serde_json::from_value(roster).map_err(|_| "无法读取团队列表。")?;
    let body = agent.registration(&roster)?;
    let response = state
        .request_paired(&session, "/team/agents/upsert", authorization, Some(body))
        .await?;
    if response["agent_id"].as_str() != Some(agent.agent_id.as_str()) {
        return Err("服务未确认创建成员，请刷新团队后重试。".to_owned());
    }
    Ok(TeamResult::AgentCreated)
}

fn delete_saved_pairing() -> Option<String> {
    #[cfg(windows)]
    return crate::credential_store::delete(crate::credential_store::TARGET).err();
    #[cfg(not(windows))]
    None
}
