// Generated from the Rust coordination schema by tools/generate-coordination-bindings.mjs.
package io.github.mangi.eta.team

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
internal data class WireRoster(
    @SerialName("account_id") val accountId: String,
    val agents: List<WireRosterAgent>,
    val devices: List<WireRosterDevice>,
)

@Serializable
internal data class WireRosterAgent(
    @SerialName("agent_id") val agentId: String,
    @SerialName("current_task_id") val currentTaskId: String? = null,
    @SerialName("device_id") val deviceId: String? = null,
    val name: String,
    @SerialName("parent_agent_id") val parentAgentId: String? = null,
    @SerialName("parent_task_id") val parentTaskId: String? = null,
    val role: WireAgentRole,
    val status: WireAgentStatus,
    val temporary: Boolean? = null,
)

@Serializable
internal enum class WireAgentRole(val wireValue: String) {
    @SerialName("lead") LEAD("lead"),
    @SerialName("member") MEMBER("member"),
    @SerialName("subagent") SUBAGENT("subagent"),
}

@Serializable
internal enum class WireAgentStatus(val wireValue: String) {
    @SerialName("idle") IDLE("idle"),
    @SerialName("working") WORKING("working"),
    @SerialName("waiting") WAITING("waiting"),
    @SerialName("blocked") BLOCKED("blocked"),
    @SerialName("offline") OFFLINE("offline"),
    @SerialName("unknown") UNKNOWN("unknown"),
}

@Serializable
internal data class WireRosterDevice(
    @SerialName("device_id") val deviceId: String,
    @SerialName("last_seen_at") val lastSeenAt: Long? = null,
    val name: String,
    val platform: String,
    val presence: WireDevicePresence,
)

@Serializable
internal enum class WireDevicePresence(val wireValue: String) {
    @SerialName("online") ONLINE("online"),
    @SerialName("offline") OFFLINE("offline"),
    @SerialName("unknown") UNKNOWN("unknown"),
}

@Serializable
internal data class WireWorkerAssignments(
    val assignments: List<WireAssignment>,
)

@Serializable
internal data class WireAssignment(
    @SerialName("agent_id") val agentId: String,
    @SerialName("collaboration_mode") val collaborationMode: WireCollaborationMode = WireCollaborationMode.CAPTAIN,
    @SerialName("device_id") val deviceId: String,
    @SerialName("evidence_id") val evidenceId: Long? = null,
    @SerialName("memory_refs") val memoryRefs: List<String>? = null,
    @SerialName("parent_agent_id") val parentAgentId: String? = null,
    @SerialName("parent_task_id") val parentTaskId: String? = null,
    @SerialName("review_note") val reviewNote: String? = null,
    val runtime: WireRuntime,
    val state: WireAssignmentState,
    val task: WireTask,
    @SerialName("task_id") val taskId: String,
)

@Serializable
internal enum class WireCollaborationMode(val wireValue: String) {
    @SerialName("captain") CAPTAIN("captain"),
    @SerialName("swarm") SWARM("swarm"),
}

@Serializable
internal enum class WireRuntime(val wireValue: String) {
    @SerialName("codex") CODEX("codex"),
    @SerialName("opencode") OPENCODE("opencode"),
    @SerialName("manual") MANUAL("manual"),
}

@Serializable
internal enum class WireAssignmentState(val wireValue: String) {
    @SerialName("assigned") ASSIGNED("assigned"),
    @SerialName("running") RUNNING("running"),
    @SerialName("review") REVIEW("review"),
    @SerialName("accepted") ACCEPTED("accepted"),
}

@Serializable
internal data class WireTask(
    val acceptance: String,
    @SerialName("ack_at") val ackAt: Long? = null,
    @SerialName("ack_deadline_at") val ackDeadlineAt: Long? = null,
    @SerialName("ack_state") val ackState: WireAcknowledgementState = WireAcknowledgementState.NONE,
    val blockedBy: List<String> = emptyList(),
    val brief: String,
    @SerialName("created_at") val createdAt: Long,
    @SerialName("created_by") val createdBy: String,
    @SerialName("lease_host") val leaseHost: String? = null,
    @SerialName("lease_owner") val leaseOwner: String? = null,
    @SerialName("lease_pid") val leasePid: Long? = null,
    @SerialName("lease_start_sec") val leaseStartSec: Long? = null,
    @SerialName("lease_until") val leaseUntil: Long? = null,
    val lifecycle: WireTaskLifecycle,
    @SerialName("owner_session") val ownerSession: String? = null,
    val ready: Boolean,
    @SerialName("request_id") val requestId: String? = null,
    @SerialName("require_independent_review") val requireIndependentReview: Long = 0,
    val revision: Long,
    val stale: Long = 0,
    @SerialName("stale_at") val staleAt: Long? = null,
    @SerialName("task_id") val taskId: String,
    val title: String,
    @SerialName("updated_at") val updatedAt: Long,
    val version: Long,
    val writeScopeWarnings: List<String> = emptyList(),
    val writeScopes: List<String> = emptyList(),
)

@Serializable
internal enum class WireAcknowledgementState(val wireValue: String) {
    @SerialName("none") NONE("none"),
    @SerialName("pending") PENDING("pending"),
    @SerialName("acked") ACKED("acked"),
    @SerialName("timeout") TIMEOUT("timeout"),
}

@Serializable
internal enum class WireTaskLifecycle(val wireValue: String) {
    @SerialName("open") OPEN("open"),
    @SerialName("claimed") CLAIMED("claimed"),
    @SerialName("working") WORKING("working"),
    @SerialName("blocked") BLOCKED("blocked"),
    @SerialName("done") DONE("done"),
    @SerialName("canceled") CANCELED("canceled"),
}
