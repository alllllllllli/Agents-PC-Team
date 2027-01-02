#include "coordination_contracts.generated.hpp"

#include <QJsonDocument>

#include <iostream>

int main() {
    const auto roster = QJsonDocument::fromJson(R"json({
        "ok": true,
        "account_id": "team",
        "devices": [{"device_id": "pc", "name": "Desktop", "platform": "windows",
                     "last_seen_at": 1700000000000, "presence": "online"}],
        "agents": [
            {"agent_id": "lead", "name": "Lead", "role": "lead", "status": "unknown",
             "parent_agent_id": null, "device_id": null, "current_task_id": null},
            {"agent_id": "worker", "name": "Worker", "role": "member", "status": "working",
             "parent_agent_id": "lead", "device_id": "pc", "current_task_id": "task"},
            {"agent_id": "child", "name": "Child", "role": "subagent", "status": "waiting",
             "parent_agent_id": "worker", "device_id": "pc", "current_task_id": "child-task",
             "parent_task_id": "task", "temporary": true}
        ],
        "future_field": {}
    })json").object();
    if (!coordination_wire::matchesRoster(roster)) {
        std::cerr << "The roster should accept nullable fields, temporary agents and extensions.\n";
        return 1;
    }

    auto invalid = roster;
    invalid.remove("account_id");
    if (coordination_wire::matchesRoster(invalid)) {
        std::cerr << "The roster should reject a missing account ID.\n";
        return 1;
    }

    invalid = roster;
    auto devices = invalid.value("devices").toArray();
    auto device = devices.first().toObject();
    device.insert("last_seen_at", 0.5);
    devices.replace(0, device);
    invalid.insert("devices", devices);
    if (coordination_wire::matchesRoster(invalid)) {
        std::cerr << "The roster should reject a fractional timestamp.\n";
        return 1;
    }

    auto detail = QJsonDocument::fromJson(R"json({
        "ok": true,
        "assignment": {"task_id": "task", "agent_id": "worker", "device_id": "pc",
            "runtime": "codex", "state": "review", "evidence_id": 5,
            "task": {"task_id": "task", "title": "Check", "brief": "Run the check", "acceptance": "Report",
                "lifecycle": "working", "created_by": "lead", "created_at": 1000, "updated_at": 2000,
                "version": 1, "revision": 1, "ready": true, "lease_until": null, "blockedBy": ["prior"]}},
        "evidence": {"task_id": "task", "evidence_id": 5, "actor": "worker", "executed": 1,
            "admissible": 1, "outcome": "pass", "reasons": "[]", "note": "", "created_at": 2000,
            "verification_method": "manual-review", "content": null}
    })json").object();
    if (!coordination_wire::matchesAssignmentDetail(detail)) {
        std::cerr << "The task detail should accept integer evidence flags and nullable lease fields.\n";
        return 1;
    }
    auto evidence = detail.value("evidence").toObject();
    evidence.insert("executed", true);
    detail.insert("evidence", evidence);
    if (coordination_wire::matchesAssignmentDetail(detail)) {
        std::cerr << "The task detail should reject boolean evidence flags.\n";
        return 1;
    }
    detail.insert("evidence", QJsonValue(QJsonValue::Null));
    if (!coordination_wire::matchesAssignmentDetail(detail)) {
        std::cerr << "The task detail should accept a task without evidence.\n";
        return 1;
    }
    return 0;
}
