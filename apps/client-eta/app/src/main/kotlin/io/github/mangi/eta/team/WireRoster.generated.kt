// Generated from the Rust coordination schema by tools/generate-roster-bindings.mjs.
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
