// Generated from the Rust coordination schema by tools/generate-coordination-bindings.mjs.

export const AgentRole = Object.freeze(["lead", "member", "subagent"]);
export const CollaborationMode = Object.freeze(["captain", "swarm"]);
export const EvidenceOutcome = Object.freeze(["pass", "fail", "unknown"]);
export const ReviewDecision = Object.freeze(["accept", "return"]);
export const Runtime = Object.freeze(["codex", "opencode", "manual"]);
export const TaskLifecycle = Object.freeze(["open", "claimed", "working", "blocked", "done", "canceled"]);
export const VerificationMethod = Object.freeze(["disk-hash", "manual-review", "test-run"]);

export function isRoster(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const accountId = value["account_id"];
  const agents = value["agents"];
  const devices = value["devices"];
  return typeof accountId === 'string'
    && Array.isArray(agents) && agents.every((item) => isRosterAgent(item))
    && Array.isArray(devices) && devices.every((item) => isRosterDevice(item));
}

function isRosterAgent(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const agentId = value["agent_id"];
  const currentTaskId = value["current_task_id"];
  const deviceId = value["device_id"];
  const name = value["name"];
  const parentAgentId = value["parent_agent_id"];
  const parentTaskId = value["parent_task_id"];
  const role = value["role"];
  const status = value["status"];
  const temporary = value["temporary"];
  return typeof agentId === 'string'
    && (currentTaskId === undefined || currentTaskId === null || typeof currentTaskId === 'string')
    && (deviceId === undefined || deviceId === null || typeof deviceId === 'string')
    && typeof name === 'string'
    && (parentAgentId === undefined || parentAgentId === null || typeof parentAgentId === 'string')
    && (parentTaskId === undefined || parentTaskId === null || typeof parentTaskId === 'string')
    && isAgentRole(role)
    && isAgentStatus(status)
    && (temporary === undefined || typeof temporary === 'boolean');
}

function isAgentRole(value) {
  return AgentRole.includes(value);
}

function isAgentStatus(value) {
  return ["idle","working","waiting","blocked","offline","unknown"].includes(value);
}

function isRosterDevice(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const deviceId = value["device_id"];
  const lastSeenAt = value["last_seen_at"];
  const name = value["name"];
  const platform = value["platform"];
  const presence = value["presence"];
  return typeof deviceId === 'string'
    && (lastSeenAt === undefined || lastSeenAt === null || Number.isInteger(lastSeenAt))
    && typeof name === 'string'
    && typeof platform === 'string'
    && isDevicePresence(presence);
}

function isDevicePresence(value) {
  return ["online","offline","unknown"].includes(value);
}

export function isAssignmentDetail(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const assignment = value["assignment"];
  const evidence = value["evidence"];
  return isAssignment(assignment)
    && (evidence === undefined || evidence === null || isEvidenceDetail(evidence));
}

function isAssignment(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const agentId = value["agent_id"];
  const collaborationMode = value["collaboration_mode"];
  const deviceId = value["device_id"];
  const evidenceId = value["evidence_id"];
  const memoryRefs = value["memory_refs"];
  const parentAgentId = value["parent_agent_id"];
  const parentTaskId = value["parent_task_id"];
  const reviewNote = value["review_note"];
  const runtime = value["runtime"];
  const state = value["state"];
  const task = value["task"];
  const taskId = value["task_id"];
  return typeof agentId === 'string'
    && (collaborationMode === undefined || isCollaborationMode(collaborationMode))
    && typeof deviceId === 'string'
    && (evidenceId === undefined || evidenceId === null || Number.isInteger(evidenceId) && evidenceId >= 0)
    && (memoryRefs === undefined || Array.isArray(memoryRefs) && memoryRefs.every((item) => typeof item === 'string'))
    && (parentAgentId === undefined || parentAgentId === null || typeof parentAgentId === 'string')
    && (parentTaskId === undefined || parentTaskId === null || typeof parentTaskId === 'string')
    && (reviewNote === undefined || reviewNote === null || typeof reviewNote === 'string')
    && isRuntime(runtime)
    && isAssignmentState(state)
    && isTask(task)
    && typeof taskId === 'string';
}

function isCollaborationMode(value) {
  return CollaborationMode.includes(value);
}

function isRuntime(value) {
  return Runtime.includes(value);
}

function isAssignmentState(value) {
  return ["assigned","running","review","accepted"].includes(value);
}

function isTask(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const acceptance = value["acceptance"];
  const ackAt = value["ack_at"];
  const ackDeadlineAt = value["ack_deadline_at"];
  const ackState = value["ack_state"];
  const blockedBy = value["blockedBy"];
  const brief = value["brief"];
  const createdAt = value["created_at"];
  const createdBy = value["created_by"];
  const leaseHost = value["lease_host"];
  const leaseOwner = value["lease_owner"];
  const leasePid = value["lease_pid"];
  const leaseStartSec = value["lease_start_sec"];
  const leaseUntil = value["lease_until"];
  const lifecycle = value["lifecycle"];
  const ownerSession = value["owner_session"];
  const ready = value["ready"];
  const requestId = value["request_id"];
  const requireIndependentReview = value["require_independent_review"];
  const revision = value["revision"];
  const stale = value["stale"];
  const staleAt = value["stale_at"];
  const taskId = value["task_id"];
  const title = value["title"];
  const updatedAt = value["updated_at"];
  const version = value["version"];
  const writeScopeWarnings = value["writeScopeWarnings"];
  const writeScopes = value["writeScopes"];
  return typeof acceptance === 'string'
    && (ackAt === undefined || ackAt === null || Number.isInteger(ackAt))
    && (ackDeadlineAt === undefined || ackDeadlineAt === null || Number.isInteger(ackDeadlineAt))
    && (ackState === undefined || isAcknowledgementState(ackState))
    && (blockedBy === undefined || Array.isArray(blockedBy) && blockedBy.every((item) => typeof item === 'string'))
    && typeof brief === 'string'
    && Number.isInteger(createdAt)
    && typeof createdBy === 'string'
    && (leaseHost === undefined || leaseHost === null || typeof leaseHost === 'string')
    && (leaseOwner === undefined || leaseOwner === null || typeof leaseOwner === 'string')
    && (leasePid === undefined || leasePid === null || Number.isInteger(leasePid))
    && (leaseStartSec === undefined || leaseStartSec === null || Number.isInteger(leaseStartSec))
    && (leaseUntil === undefined || leaseUntil === null || Number.isInteger(leaseUntil))
    && isTaskLifecycle(lifecycle)
    && (ownerSession === undefined || ownerSession === null || typeof ownerSession === 'string')
    && typeof ready === 'boolean'
    && (requestId === undefined || requestId === null || typeof requestId === 'string')
    && (requireIndependentReview === undefined || Number.isInteger(requireIndependentReview) && requireIndependentReview >= 0 && requireIndependentReview <= 255)
    && Number.isInteger(revision) && revision >= 0
    && (stale === undefined || Number.isInteger(stale) && stale >= 0 && stale <= 255)
    && (staleAt === undefined || staleAt === null || Number.isInteger(staleAt))
    && typeof taskId === 'string'
    && typeof title === 'string'
    && Number.isInteger(updatedAt)
    && Number.isInteger(version) && version >= 0
    && (writeScopeWarnings === undefined || Array.isArray(writeScopeWarnings) && writeScopeWarnings.every((item) => typeof item === 'string'))
    && (writeScopes === undefined || Array.isArray(writeScopes) && writeScopes.every((item) => typeof item === 'string'));
}

function isAcknowledgementState(value) {
  return ["none","pending","acked","timeout"].includes(value);
}

function isTaskLifecycle(value) {
  return TaskLifecycle.includes(value);
}

function isEvidenceDetail(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const acceptanceRef = value["acceptance_ref"];
  const actor = value["actor"];
  const admissible = value["admissible"];
  const content = value["content"];
  const createdAt = value["created_at"];
  const evidenceId = value["evidence_id"];
  const evidenceRef = value["evidence_ref"];
  const executed = value["executed"];
  const note = value["note"];
  const outcome = value["outcome"];
  const reasons = value["reasons"];
  const refSha256 = value["ref_sha256"];
  const refSize = value["ref_size"];
  const taskId = value["task_id"];
  const verificationMethod = value["verification_method"];
  const verifiedAt = value["verified_at"];
  const verifiedBy = value["verified_by"];
  return (acceptanceRef === undefined || acceptanceRef === null || typeof acceptanceRef === 'string')
    && typeof actor === 'string'
    && Number.isInteger(admissible) && admissible >= 0 && admissible <= 255
    && (content === undefined || content === null || typeof content === 'string')
    && Number.isInteger(createdAt)
    && Number.isInteger(evidenceId) && evidenceId >= 0
    && (evidenceRef === undefined || evidenceRef === null || typeof evidenceRef === 'string')
    && Number.isInteger(executed) && executed >= 0 && executed <= 255
    && typeof note === 'string'
    && isEvidenceOutcome(outcome)
    && typeof reasons === 'string'
    && (refSha256 === undefined || refSha256 === null || typeof refSha256 === 'string')
    && (refSize === undefined || refSize === null || Number.isInteger(refSize) && refSize >= 0)
    && typeof taskId === 'string'
    && (verificationMethod === undefined || verificationMethod === null || isVerificationMethod(verificationMethod))
    && (verifiedAt === undefined || verifiedAt === null || Number.isInteger(verifiedAt))
    && (verifiedBy === undefined || verifiedBy === null || typeof verifiedBy === 'string');
}

function isEvidenceOutcome(value) {
  return EvidenceOutcome.includes(value);
}

function isVerificationMethod(value) {
  return VerificationMethod.includes(value);
}

export function isWorkerAssignments(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const assignments = value["assignments"];
  return Array.isArray(assignments) && assignments.every((item) => isAssignment(item));
}
