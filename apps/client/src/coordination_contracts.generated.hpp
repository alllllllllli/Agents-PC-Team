#pragma once
// Generated from the Rust coordination schema by tools/generate-coordination-bindings.mjs.

#include <QJsonArray>
#include <QJsonObject>
#include <QString>

#include <limits>

namespace coordination_wire {
namespace detail {

inline bool isInteger(const QJsonValue& value) {
    // Two different sentinels keep both endpoints of the int64 range valid.
    return value.toInteger(std::numeric_limits<qint64>::min())
        == value.toInteger(std::numeric_limits<qint64>::max());
}

inline bool isArrayOf(const QJsonValue& value, bool (*matches)(const QJsonValue&)) {
    if (!value.isArray()) return false;
    const auto array = value.toArray();
    for (const auto& item : array) {
        if (!matches(item)) return false;
    }
    return true;
}

inline bool isRoster(const QJsonValue& value);
inline bool isRosterAgent(const QJsonValue& value);
inline bool isAgentRole(const QJsonValue& value);
inline bool isAgentStatus(const QJsonValue& value);
inline bool isRosterDevice(const QJsonValue& value);
inline bool isDevicePresence(const QJsonValue& value);
inline bool isAssignmentDetail(const QJsonValue& value);
inline bool isAssignment(const QJsonValue& value);
inline bool isCollaborationMode(const QJsonValue& value);
inline bool isRuntime(const QJsonValue& value);
inline bool isAssignmentState(const QJsonValue& value);
inline bool isTask(const QJsonValue& value);
inline bool isAcknowledgementState(const QJsonValue& value);
inline bool isTaskLifecycle(const QJsonValue& value);
inline bool isEvidenceDetail(const QJsonValue& value);
inline bool isEvidenceOutcome(const QJsonValue& value);
inline bool isVerificationMethod(const QJsonValue& value);

inline bool isRoster(const QJsonValue& value) {
    if (!value.isObject()) return false;
    const auto object = value.toObject();
    const auto accountId = object.value(QLatin1StringView("account_id"));
    const auto agents = object.value(QLatin1StringView("agents"));
    const auto devices = object.value(QLatin1StringView("devices"));
    return accountId.isString()
        && isArrayOf(agents, [](const QJsonValue& item) { return isRosterAgent(item); })
        && isArrayOf(devices, [](const QJsonValue& item) { return isRosterDevice(item); });
}

inline bool isRosterAgent(const QJsonValue& value) {
    if (!value.isObject()) return false;
    const auto object = value.toObject();
    const auto agentId = object.value(QLatin1StringView("agent_id"));
    const auto currentTaskId = object.value(QLatin1StringView("current_task_id"));
    const auto deviceId = object.value(QLatin1StringView("device_id"));
    const auto name = object.value(QLatin1StringView("name"));
    const auto parentAgentId = object.value(QLatin1StringView("parent_agent_id"));
    const auto parentTaskId = object.value(QLatin1StringView("parent_task_id"));
    const auto role = object.value(QLatin1StringView("role"));
    const auto status = object.value(QLatin1StringView("status"));
    const auto temporary = object.value(QLatin1StringView("temporary"));
    return agentId.isString()
        && (currentTaskId.isUndefined() || currentTaskId.isNull() || currentTaskId.isString())
        && (deviceId.isUndefined() || deviceId.isNull() || deviceId.isString())
        && name.isString()
        && (parentAgentId.isUndefined() || parentAgentId.isNull() || parentAgentId.isString())
        && (parentTaskId.isUndefined() || parentTaskId.isNull() || parentTaskId.isString())
        && isAgentRole(role)
        && isAgentStatus(status)
        && (temporary.isUndefined() || temporary.isBool());
}

inline bool isAgentRole(const QJsonValue& value) {
    if (!value.isString()) return false;
    const auto text = value.toString();
    return text == QLatin1StringView("lead")
        || text == QLatin1StringView("member")
        || text == QLatin1StringView("subagent");
}

inline bool isAgentStatus(const QJsonValue& value) {
    if (!value.isString()) return false;
    const auto text = value.toString();
    return text == QLatin1StringView("idle")
        || text == QLatin1StringView("working")
        || text == QLatin1StringView("waiting")
        || text == QLatin1StringView("blocked")
        || text == QLatin1StringView("offline")
        || text == QLatin1StringView("unknown");
}

inline bool isRosterDevice(const QJsonValue& value) {
    if (!value.isObject()) return false;
    const auto object = value.toObject();
    const auto deviceId = object.value(QLatin1StringView("device_id"));
    const auto lastSeenAt = object.value(QLatin1StringView("last_seen_at"));
    const auto name = object.value(QLatin1StringView("name"));
    const auto platform = object.value(QLatin1StringView("platform"));
    const auto presence = object.value(QLatin1StringView("presence"));
    return deviceId.isString()
        && (lastSeenAt.isUndefined() || lastSeenAt.isNull() || isInteger(lastSeenAt))
        && name.isString()
        && platform.isString()
        && isDevicePresence(presence);
}

inline bool isDevicePresence(const QJsonValue& value) {
    if (!value.isString()) return false;
    const auto text = value.toString();
    return text == QLatin1StringView("online")
        || text == QLatin1StringView("offline")
        || text == QLatin1StringView("unknown");
}

inline bool isAssignmentDetail(const QJsonValue& value) {
    if (!value.isObject()) return false;
    const auto object = value.toObject();
    const auto assignment = object.value(QLatin1StringView("assignment"));
    const auto evidence = object.value(QLatin1StringView("evidence"));
    return isAssignment(assignment)
        && (evidence.isUndefined() || evidence.isNull() || isEvidenceDetail(evidence));
}

inline bool isAssignment(const QJsonValue& value) {
    if (!value.isObject()) return false;
    const auto object = value.toObject();
    const auto agentId = object.value(QLatin1StringView("agent_id"));
    const auto collaborationMode = object.value(QLatin1StringView("collaboration_mode"));
    const auto deviceId = object.value(QLatin1StringView("device_id"));
    const auto evidenceId = object.value(QLatin1StringView("evidence_id"));
    const auto memoryRefs = object.value(QLatin1StringView("memory_refs"));
    const auto parentAgentId = object.value(QLatin1StringView("parent_agent_id"));
    const auto parentTaskId = object.value(QLatin1StringView("parent_task_id"));
    const auto reviewNote = object.value(QLatin1StringView("review_note"));
    const auto runtime = object.value(QLatin1StringView("runtime"));
    const auto state = object.value(QLatin1StringView("state"));
    const auto task = object.value(QLatin1StringView("task"));
    const auto taskId = object.value(QLatin1StringView("task_id"));
    return agentId.isString()
        && (collaborationMode.isUndefined() || isCollaborationMode(collaborationMode))
        && deviceId.isString()
        && (evidenceId.isUndefined() || evidenceId.isNull() || isInteger(evidenceId) && evidenceId.toInteger() >= 0)
        && (memoryRefs.isUndefined() || isArrayOf(memoryRefs, [](const QJsonValue& item) { return item.isString(); }))
        && (parentAgentId.isUndefined() || parentAgentId.isNull() || parentAgentId.isString())
        && (parentTaskId.isUndefined() || parentTaskId.isNull() || parentTaskId.isString())
        && (reviewNote.isUndefined() || reviewNote.isNull() || reviewNote.isString())
        && isRuntime(runtime)
        && isAssignmentState(state)
        && isTask(task)
        && taskId.isString();
}

inline bool isCollaborationMode(const QJsonValue& value) {
    if (!value.isString()) return false;
    const auto text = value.toString();
    return text == QLatin1StringView("captain")
        || text == QLatin1StringView("swarm");
}

inline bool isRuntime(const QJsonValue& value) {
    if (!value.isString()) return false;
    const auto text = value.toString();
    return text == QLatin1StringView("codex")
        || text == QLatin1StringView("opencode")
        || text == QLatin1StringView("manual");
}

inline bool isAssignmentState(const QJsonValue& value) {
    if (!value.isString()) return false;
    const auto text = value.toString();
    return text == QLatin1StringView("assigned")
        || text == QLatin1StringView("running")
        || text == QLatin1StringView("review")
        || text == QLatin1StringView("accepted");
}

inline bool isTask(const QJsonValue& value) {
    if (!value.isObject()) return false;
    const auto object = value.toObject();
    const auto acceptance = object.value(QLatin1StringView("acceptance"));
    const auto ackAt = object.value(QLatin1StringView("ack_at"));
    const auto ackDeadlineAt = object.value(QLatin1StringView("ack_deadline_at"));
    const auto ackState = object.value(QLatin1StringView("ack_state"));
    const auto blockedBy = object.value(QLatin1StringView("blockedBy"));
    const auto brief = object.value(QLatin1StringView("brief"));
    const auto createdAt = object.value(QLatin1StringView("created_at"));
    const auto createdBy = object.value(QLatin1StringView("created_by"));
    const auto leaseHost = object.value(QLatin1StringView("lease_host"));
    const auto leaseOwner = object.value(QLatin1StringView("lease_owner"));
    const auto leasePid = object.value(QLatin1StringView("lease_pid"));
    const auto leaseStartSec = object.value(QLatin1StringView("lease_start_sec"));
    const auto leaseUntil = object.value(QLatin1StringView("lease_until"));
    const auto lifecycle = object.value(QLatin1StringView("lifecycle"));
    const auto ownerSession = object.value(QLatin1StringView("owner_session"));
    const auto ready = object.value(QLatin1StringView("ready"));
    const auto requestId = object.value(QLatin1StringView("request_id"));
    const auto requireIndependentReview = object.value(QLatin1StringView("require_independent_review"));
    const auto revision = object.value(QLatin1StringView("revision"));
    const auto stale = object.value(QLatin1StringView("stale"));
    const auto staleAt = object.value(QLatin1StringView("stale_at"));
    const auto taskId = object.value(QLatin1StringView("task_id"));
    const auto title = object.value(QLatin1StringView("title"));
    const auto updatedAt = object.value(QLatin1StringView("updated_at"));
    const auto version = object.value(QLatin1StringView("version"));
    const auto writeScopeWarnings = object.value(QLatin1StringView("writeScopeWarnings"));
    const auto writeScopes = object.value(QLatin1StringView("writeScopes"));
    return acceptance.isString()
        && (ackAt.isUndefined() || ackAt.isNull() || isInteger(ackAt))
        && (ackDeadlineAt.isUndefined() || ackDeadlineAt.isNull() || isInteger(ackDeadlineAt))
        && (ackState.isUndefined() || isAcknowledgementState(ackState))
        && (blockedBy.isUndefined() || isArrayOf(blockedBy, [](const QJsonValue& item) { return item.isString(); }))
        && brief.isString()
        && isInteger(createdAt)
        && createdBy.isString()
        && (leaseHost.isUndefined() || leaseHost.isNull() || leaseHost.isString())
        && (leaseOwner.isUndefined() || leaseOwner.isNull() || leaseOwner.isString())
        && (leasePid.isUndefined() || leasePid.isNull() || isInteger(leasePid))
        && (leaseStartSec.isUndefined() || leaseStartSec.isNull() || isInteger(leaseStartSec))
        && (leaseUntil.isUndefined() || leaseUntil.isNull() || isInteger(leaseUntil))
        && isTaskLifecycle(lifecycle)
        && (ownerSession.isUndefined() || ownerSession.isNull() || ownerSession.isString())
        && ready.isBool()
        && (requestId.isUndefined() || requestId.isNull() || requestId.isString())
        && (requireIndependentReview.isUndefined() || isInteger(requireIndependentReview) && requireIndependentReview.toInteger() >= 0 && requireIndependentReview.toInteger() <= 255)
        && isInteger(revision) && revision.toInteger() >= 0
        && (stale.isUndefined() || isInteger(stale) && stale.toInteger() >= 0 && stale.toInteger() <= 255)
        && (staleAt.isUndefined() || staleAt.isNull() || isInteger(staleAt))
        && taskId.isString()
        && title.isString()
        && isInteger(updatedAt)
        && isInteger(version) && version.toInteger() >= 0
        && (writeScopeWarnings.isUndefined() || isArrayOf(writeScopeWarnings, [](const QJsonValue& item) { return item.isString(); }))
        && (writeScopes.isUndefined() || isArrayOf(writeScopes, [](const QJsonValue& item) { return item.isString(); }));
}

inline bool isAcknowledgementState(const QJsonValue& value) {
    if (!value.isString()) return false;
    const auto text = value.toString();
    return text == QLatin1StringView("none")
        || text == QLatin1StringView("pending")
        || text == QLatin1StringView("acked")
        || text == QLatin1StringView("timeout");
}

inline bool isTaskLifecycle(const QJsonValue& value) {
    if (!value.isString()) return false;
    const auto text = value.toString();
    return text == QLatin1StringView("open")
        || text == QLatin1StringView("claimed")
        || text == QLatin1StringView("working")
        || text == QLatin1StringView("blocked")
        || text == QLatin1StringView("done")
        || text == QLatin1StringView("canceled");
}

inline bool isEvidenceDetail(const QJsonValue& value) {
    if (!value.isObject()) return false;
    const auto object = value.toObject();
    const auto acceptanceRef = object.value(QLatin1StringView("acceptance_ref"));
    const auto actor = object.value(QLatin1StringView("actor"));
    const auto admissible = object.value(QLatin1StringView("admissible"));
    const auto content = object.value(QLatin1StringView("content"));
    const auto createdAt = object.value(QLatin1StringView("created_at"));
    const auto evidenceId = object.value(QLatin1StringView("evidence_id"));
    const auto evidenceRef = object.value(QLatin1StringView("evidence_ref"));
    const auto executed = object.value(QLatin1StringView("executed"));
    const auto note = object.value(QLatin1StringView("note"));
    const auto outcome = object.value(QLatin1StringView("outcome"));
    const auto reasons = object.value(QLatin1StringView("reasons"));
    const auto refSha256 = object.value(QLatin1StringView("ref_sha256"));
    const auto refSize = object.value(QLatin1StringView("ref_size"));
    const auto taskId = object.value(QLatin1StringView("task_id"));
    const auto verificationMethod = object.value(QLatin1StringView("verification_method"));
    const auto verifiedAt = object.value(QLatin1StringView("verified_at"));
    const auto verifiedBy = object.value(QLatin1StringView("verified_by"));
    return (acceptanceRef.isUndefined() || acceptanceRef.isNull() || acceptanceRef.isString())
        && actor.isString()
        && isInteger(admissible) && admissible.toInteger() >= 0 && admissible.toInteger() <= 255
        && (content.isUndefined() || content.isNull() || content.isString())
        && isInteger(createdAt)
        && isInteger(evidenceId) && evidenceId.toInteger() >= 0
        && (evidenceRef.isUndefined() || evidenceRef.isNull() || evidenceRef.isString())
        && isInteger(executed) && executed.toInteger() >= 0 && executed.toInteger() <= 255
        && note.isString()
        && isEvidenceOutcome(outcome)
        && reasons.isString()
        && (refSha256.isUndefined() || refSha256.isNull() || refSha256.isString())
        && (refSize.isUndefined() || refSize.isNull() || isInteger(refSize) && refSize.toInteger() >= 0)
        && taskId.isString()
        && (verificationMethod.isUndefined() || verificationMethod.isNull() || isVerificationMethod(verificationMethod))
        && (verifiedAt.isUndefined() || verifiedAt.isNull() || isInteger(verifiedAt))
        && (verifiedBy.isUndefined() || verifiedBy.isNull() || verifiedBy.isString());
}

inline bool isEvidenceOutcome(const QJsonValue& value) {
    if (!value.isString()) return false;
    const auto text = value.toString();
    return text == QLatin1StringView("pass")
        || text == QLatin1StringView("fail")
        || text == QLatin1StringView("unknown");
}

inline bool isVerificationMethod(const QJsonValue& value) {
    if (!value.isString()) return false;
    const auto text = value.toString();
    return text == QLatin1StringView("disk-hash")
        || text == QLatin1StringView("manual-review")
        || text == QLatin1StringView("test-run");
}

} // namespace detail

inline bool matchesRoster(const QJsonObject& body) {
    return detail::isRoster(QJsonValue(body));
}

inline bool matchesAssignmentDetail(const QJsonObject& body) {
    return detail::isAssignmentDetail(QJsonValue(body));
}

} // namespace coordination_wire
