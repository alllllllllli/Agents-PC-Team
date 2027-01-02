#pragma once
// Generated from the Rust coordination schema by tools/generate-roster-bindings.mjs.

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

inline bool isRoster(const QJsonValue& value) {
    if (!value.isObject()) return false;
    const auto object = value.toObject();
    const auto accountId = object.value(QLatin1StringView("account_id"));
    const auto agents = object.value(QLatin1StringView("agents"));
    const auto devices = object.value(QLatin1StringView("devices"));
    return accountId.isString()
        && isArrayOf(agents, isRosterAgent)
        && isArrayOf(devices, isRosterDevice);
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

} // namespace detail

inline bool matchesRoster(const QJsonObject& body) {
    return detail::isRoster(QJsonValue(body));
}

} // namespace coordination_wire
