use serde::{Deserialize, Serialize};

use crate::Milliseconds;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum TaskLifecycle {
    Open,
    Claimed,
    Working,
    Blocked,
    Done,
    Canceled,
}

impl TaskLifecycle {
    pub const fn is_terminal(self) -> bool {
        matches!(self, Self::Done | Self::Canceled)
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum AcknowledgementState {
    #[default]
    None,
    Pending,
    Acked,
    Timeout,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Lease {
    #[serde(rename = "lease_owner")]
    pub owner: Option<String>,
    #[serde(rename = "lease_until")]
    pub expires_at: Option<Milliseconds>,
    #[serde(rename = "lease_pid")]
    pub process_id: Option<i64>,
    #[serde(rename = "lease_start_sec")]
    pub process_start_seconds: Option<i64>,
    #[serde(rename = "lease_host")]
    pub host: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Task {
    pub task_id: String,
    pub title: String,
    pub brief: String,
    pub acceptance: String,
    pub lifecycle: TaskLifecycle,
    pub owner_session: Option<String>,
    pub created_by: String,
    pub request_id: Option<String>,
    pub version: u64,
    pub revision: u64,
    pub created_at: Milliseconds,
    pub updated_at: Milliseconds,
    #[serde(default)]
    pub ack_state: AcknowledgementState,
    pub ack_deadline_at: Option<Milliseconds>,
    pub ack_at: Option<Milliseconds>,
    #[serde(flatten)]
    pub lease: Lease,
    #[serde(default)]
    pub stale: u8,
    pub stale_at: Option<Milliseconds>,
    #[serde(default)]
    pub require_independent_review: u8,
    #[serde(rename = "blockedBy", default)]
    pub blocked_by: Vec<String>,
    #[serde(rename = "writeScopes", default)]
    pub write_scopes: Vec<String>,
    #[serde(rename = "writeScopeWarnings", default)]
    pub write_scope_warnings: Vec<String>,
    pub ready: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum EvidenceOutcome {
    Pass,
    Fail,
    Unknown,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "kebab-case")]
pub enum VerificationMethod {
    DiskHash,
    ManualReview,
    TestRun,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Evidence {
    pub evidence_id: u64,
    pub task_id: String,
    pub actor: String,
    pub executed: u8,
    pub outcome: EvidenceOutcome,
    pub admissible: u8,
    pub reasons: String,
    pub note: String,
    pub evidence_ref: Option<String>,
    pub ref_sha256: Option<String>,
    pub ref_size: Option<u64>,
    pub created_at: Milliseconds,
    pub verified_by: Option<String>,
    pub verified_at: Option<Milliseconds>,
    pub acceptance_ref: Option<String>,
    pub verification_method: Option<VerificationMethod>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct EvidenceDetail {
    #[serde(flatten)]
    pub evidence: Evidence,
    pub content: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Event<Payload = serde_json::Value> {
    pub seq: u64,
    pub kind: String,
    pub task_id: Option<String>,
    pub actor: Option<String>,
    pub payload: Payload,
    pub created_at: Milliseconds,
}

/// The legacy inbox returns the stored JSON text instead of a parsed value.
pub type InboxEvent = Event<String>;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum CollaborationMode {
    #[default]
    Captain,
    Swarm,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum Runtime {
    Codex,
    Opencode,
    Manual,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum AssignmentState {
    Assigned,
    Running,
    Review,
    Accepted,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Assignment {
    pub task_id: String,
    pub device_id: String,
    pub agent_id: String,
    pub runtime: Runtime,
    pub state: AssignmentState,
    pub evidence_id: Option<u64>,
    pub review_note: Option<String>,
    pub task: Task,
    #[serde(default)]
    pub collaboration_mode: CollaborationMode,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub memory_refs: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_task_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_agent_id: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AssignmentDetail {
    pub assignment: Assignment,
    pub evidence: Option<EvidenceDetail>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct WorkerAssignments {
    pub assignments: Vec<Assignment>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PlanTask {
    pub id: String,
    pub agent_id: String,
    pub expected_device_id: String,
    pub runtime: Runtime,
    pub title: String,
    pub brief: String,
    pub acceptance: String,
    pub depends_on: Vec<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ReviewDecision {
    Accept,
    Return,
}
