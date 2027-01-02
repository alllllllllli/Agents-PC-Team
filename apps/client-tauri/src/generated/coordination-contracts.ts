// Generated from the Rust coordination schema. Run npm run contracts:generate to update.

/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "CollaborationMode".
 */
export type CollaborationMode = "captain" | "swarm";
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "Runtime".
 */
export type Runtime = "codex" | "opencode" | "manual";
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "AssignmentState".
 */
export type AssignmentState = "assigned" | "running" | "review" | "accepted";
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "AcknowledgementState".
 */
export type AcknowledgementState = "none" | "pending" | "acked" | "timeout";
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "TaskLifecycle".
 */
export type TaskLifecycle = "open" | "claimed" | "working" | "blocked" | "done" | "canceled";
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "EvidenceOutcome".
 */
export type EvidenceOutcome = "pass" | "fail" | "unknown";
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "VerificationMethod".
 */
export type VerificationMethod = "disk-hash" | "manual-review" | "test-run";
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "ReviewDecision".
 */
export type ReviewDecision = "accept" | "return";
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "AgentRole".
 */
export type AgentRole = "lead" | "member" | "subagent";
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "AgentStatus".
 */
export type AgentStatus = "idle" | "working" | "waiting" | "blocked" | "offline" | "unknown";
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "DevicePresence".
 */
export type DevicePresence = "online" | "offline" | "unknown";

export interface CoordinationContracts {
  assignment_detail: AssignmentDetail;
  event: EventFor_AnyValue;
  inbox_event: EventFor_String;
  lease: Lease;
  plan_task: PlanTask;
  review_decision: ReviewDecision;
  roster: Roster;
  worker_assignments: WorkerAssignments;
}
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "AssignmentDetail".
 */
export interface AssignmentDetail {
  assignment: Assignment;
  evidence?: EvidenceDetail | null;
}
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "Assignment".
 */
export interface Assignment {
  agent_id: string;
  collaboration_mode?: CollaborationMode & string;
  device_id: string;
  evidence_id?: number | null;
  memory_refs?: string[];
  parent_agent_id?: string | null;
  parent_task_id?: string | null;
  review_note?: string | null;
  runtime: Runtime;
  state: AssignmentState;
  task: Task;
  task_id: string;
}
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "Task".
 */
export interface Task {
  acceptance: string;
  ack_at?: number | null;
  ack_deadline_at?: number | null;
  ack_state?: AcknowledgementState & string;
  blockedBy?: string[];
  brief: string;
  created_at: number;
  created_by: string;
  lease_host?: string | null;
  lease_owner?: string | null;
  lease_pid?: number | null;
  lease_start_sec?: number | null;
  lease_until?: number | null;
  lifecycle: TaskLifecycle;
  owner_session?: string | null;
  ready: boolean;
  request_id?: string | null;
  require_independent_review?: number;
  revision: number;
  stale?: number;
  stale_at?: number | null;
  task_id: string;
  title: string;
  updated_at: number;
  version: number;
  writeScopeWarnings?: string[];
  writeScopes?: string[];
}
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "EvidenceDetail".
 */
export interface EvidenceDetail {
  acceptance_ref?: string | null;
  actor: string;
  admissible: number;
  content?: string | null;
  created_at: number;
  evidence_id: number;
  evidence_ref?: string | null;
  executed: number;
  note: string;
  outcome: EvidenceOutcome;
  reasons: string;
  ref_sha256?: string | null;
  ref_size?: number | null;
  task_id: string;
  verification_method?: VerificationMethod | null;
  verified_at?: number | null;
  verified_by?: string | null;
}
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "Event_for_AnyValue".
 */
export interface EventFor_AnyValue {
  actor?: string | null;
  created_at: number;
  kind: string;
  payload: unknown;
  seq: number;
  task_id?: string | null;
}
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "Event_for_String".
 */
export interface EventFor_String {
  actor?: string | null;
  created_at: number;
  kind: string;
  payload: string;
  seq: number;
  task_id?: string | null;
}
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "Lease".
 */
export interface Lease {
  lease_host?: string | null;
  lease_owner?: string | null;
  lease_pid?: number | null;
  lease_start_sec?: number | null;
  lease_until?: number | null;
}
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "PlanTask".
 */
export interface PlanTask {
  acceptance: string;
  agent_id: string;
  brief: string;
  depends_on: string[];
  expected_device_id: string;
  id: string;
  runtime: Runtime;
  title: string;
}
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "Roster".
 */
export interface Roster {
  account_id: string;
  agents: RosterAgent[];
  devices: RosterDevice[];
}
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "RosterAgent".
 */
export interface RosterAgent {
  agent_id: string;
  current_task_id?: string | null;
  device_id?: string | null;
  name: string;
  parent_agent_id?: string | null;
  parent_task_id?: string | null;
  role: AgentRole;
  status: AgentStatus;
  temporary?: boolean;
}
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "RosterDevice".
 */
export interface RosterDevice {
  device_id: string;
  last_seen_at?: number | null;
  name: string;
  platform: string;
  presence: DevicePresence;
}
/**
 * This interface was referenced by `CoordinationContracts`'s JSON-Schema
 * via the `definition` "WorkerAssignments".
 */
export interface WorkerAssignments {
  assignments: Assignment[];
}
