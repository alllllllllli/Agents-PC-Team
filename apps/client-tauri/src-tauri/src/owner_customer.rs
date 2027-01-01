use serde::Deserialize;
use serde_json::{Value, json};
use tauri::State;

use crate::{Authorization, Coordination, Reply};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(crate) enum OwnerAction {
    List {
        cursor: Option<u64>,
    },
    Detail {
        request_id: String,
    },
    Clarify {
        request_id: String,
        clarification_id: String,
        expected_clarification_id: Option<String>,
        question: String,
    },
    Assign {
        customer_request_id: String,
        request_id: String,
        expected_clarification_id: Option<String>,
        agent_id: String,
        runtime: String,
        title: String,
        brief: String,
        acceptance: String,
    },
    Plan {
        customer_request_id: String,
        expected_clarification_id: Option<String>,
        tasks: Vec<PlanTask>,
    },
    CancelPlan {
        request_id: String,
    },
    Task {
        task_id: String,
    },
    Review {
        task_id: String,
        evidence_id: u64,
        decision: ReviewDecision,
        note: Option<String>,
    },
    Relay {
        request_id: String,
        message: String,
    },
}

#[derive(Deserialize, serde::Serialize)]
pub(crate) struct PlanTask {
    id: String,
    agent_id: String,
    expected_device_id: String,
    runtime: String,
    title: String,
    brief: String,
    acceptance: String,
    depends_on: Vec<String>,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ReviewDecision {
    Accept,
    Return,
}

fn query_path(path: &str, field: &str, value: &str) -> String {
    let mut url = reqwest::Url::parse("http://localhost").expect("static URL");
    url.query_pairs_mut().append_pair(field, value);
    format!("{path}?{}", url.query().expect("appended query pair"))
}

#[tauri::command]
pub(crate) async fn owner_customer(
    state: State<'_, Coordination>,
    device_id: String,
    owner_key: String,
    operation: OwnerAction,
) -> Reply<Value> {
    let session = state.paired_connection()?;
    if session.device.device_id != device_id {
        return Err("设备连接已变更，请重新打开需求处理。".to_owned());
    }
    let owner_key = owner_key.trim();
    if owner_key.is_empty() {
        return Err("请输入当前服务的拥有者密钥。".to_owned());
    }

    let (path, body) = match operation {
        OwnerAction::List { cursor } => (
            match cursor {
                Some(cursor) => format!("/team/requests?cursor={cursor}"),
                None => "/team/requests".to_owned(),
            },
            None,
        ),
        OwnerAction::Detail { request_id } => (
            query_path("/team/requests/detail", "request_id", &request_id),
            None,
        ),
        OwnerAction::Clarify {
            request_id,
            clarification_id,
            expected_clarification_id,
            question,
        } => (
            "/team/requests/clarify".to_owned(),
            Some(json!({
                "request_id": request_id,
                "clarification_id": clarification_id,
                "expected_clarification_id": expected_clarification_id,
                "question": question,
            })),
        ),
        OwnerAction::Assign {
            customer_request_id,
            request_id,
            expected_clarification_id,
            agent_id,
            runtime,
            title,
            brief,
            acceptance,
        } => (
            "/team/requests/assign".to_owned(),
            Some(json!({
                "customer_request_id": customer_request_id,
                "request_id": request_id,
                "expected_clarification_id": expected_clarification_id,
                "agent_id": agent_id,
                "runtime": runtime,
                "title": title,
                "brief": brief,
                "acceptance": acceptance,
            })),
        ),
        OwnerAction::Plan {
            customer_request_id,
            expected_clarification_id,
            tasks,
        } => (
            "/team/requests/plan".to_owned(),
            Some(json!({
                "customer_request_id": customer_request_id,
                "expected_clarification_id": expected_clarification_id,
                "tasks": tasks,
            })),
        ),
        OwnerAction::CancelPlan { request_id } => (
            "/team/requests/plan/cancel".to_owned(),
            Some(json!({ "request_id": request_id })),
        ),
        OwnerAction::Task { task_id } => {
            (query_path("/team/tasks/detail", "task_id", &task_id), None)
        }
        OwnerAction::Review {
            task_id,
            evidence_id,
            decision,
            note,
        } => (
            "/team/tasks/review".to_owned(),
            Some(json!({
                "task_id": task_id,
                "evidence_id": evidence_id,
                "decision": decision,
                "note": note,
            })),
        ),
        OwnerAction::Relay {
            request_id,
            message,
        } => (
            "/team/requests/relay".to_owned(),
            Some(json!({ "request_id": request_id, "message": message })),
        ),
    };

    state
        .request_paired(&session, &path, Authorization::Owner(owner_key), body)
        .await
}
