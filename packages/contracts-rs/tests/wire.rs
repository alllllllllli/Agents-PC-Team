use agents_pc_team_contracts::{
    AssignmentDetail, CollaborationMode, Event, EvidenceOutcome, InboxEvent, Roster, TaskLifecycle,
    VerificationMethod,
};
use serde_json::json;

#[test]
fn assignment_detail_preserves_legacy_wire_fields_and_units() {
    let payload = json!({
        "assignment": {
            "task_id": "task-current",
            "device_id": "desktop",
            "agent_id": "worker",
            "runtime": "codex",
            "state": "review",
            "review_note": null,
            "evidence_id": 5,
            "collaboration_mode": "swarm",
            "task": {
                "task_id": "task-current",
                "title": "Check device communication",
                "brief": "Establish a connection",
                "acceptance": "Show the connection status",
                "lifecycle": "working",
                "owner_session": "worker",
                "created_by": "lead",
                "request_id": null,
                "version": 7,
                "revision": 7,
                "created_at": 1700,
                "updated_at": 1800,
                "ack_state": "none",
                "ack_deadline_at": null,
                "ack_at": null,
                "lease_owner": "worker",
                "lease_until": 100_000,
                "lease_pid": 101,
                "lease_start_sec": 1,
                "lease_host": "desktop",
                "stale": 0,
                "stale_at": null,
                "require_independent_review": 1,
                "blockedBy": ["task-previous"],
                "writeScopes": [],
                "writeScopeWarnings": [],
                "ready": true
            }
        },
        "evidence": {
            "evidence_id": 5,
            "task_id": "task-current",
            "actor": "worker",
            "executed": 1,
            "outcome": "pass",
            "admissible": 1,
            "reasons": "[]",
            "note": "",
            "evidence_ref": null,
            "ref_sha256": null,
            "ref_size": null,
            "created_at": 1800,
            "verified_by": "reviewer",
            "verified_at": 2000,
            "acceptance_ref": null,
            "verification_method": "manual-review",
            "content": null
        }
    });

    let detail: AssignmentDetail = serde_json::from_value(payload.clone()).unwrap();
    assert_eq!(
        detail.assignment.collaboration_mode,
        CollaborationMode::Swarm
    );
    assert_eq!(detail.assignment.task.lifecycle, TaskLifecycle::Working);
    assert_eq!(detail.assignment.task.lease.expires_at, Some(100_000));
    assert_eq!(detail.assignment.task.lease.process_start_seconds, Some(1));
    let evidence = &detail.evidence.as_ref().unwrap().evidence;
    assert_eq!(evidence.outcome, EvidenceOutcome::Pass);
    assert_eq!(
        evidence.verification_method,
        Some(VerificationMethod::ManualReview)
    );
    assert_eq!(serde_json::to_value(detail).unwrap(), payload);
}

#[test]
fn fixed_and_temporary_roster_members_preserve_optional_fields() {
    let payload = json!({
        "account_id": "owner",
        "devices": [{
            "device_id": "desktop",
            "name": "Desktop",
            "platform": "windows",
            "presence": "online",
            "last_seen_at": 2000
        }],
        "agents": [{
            "agent_id": "worker",
            "name": "Worker",
            "role": "member",
            "device_id": "desktop",
            "parent_agent_id": "lead",
            "current_task_id": null,
            "status": "idle"
        }, {
            "agent_id": "child",
            "name": "Child",
            "role": "subagent",
            "device_id": "desktop",
            "parent_agent_id": "worker",
            "current_task_id": "task-child",
            "parent_task_id": "task-parent",
            "temporary": true,
            "status": "working"
        }]
    });

    let roster: Roster = serde_json::from_value(payload.clone()).unwrap();
    assert!(!roster.agents[0].temporary);
    assert!(roster.agents[1].temporary);
    assert_eq!(serde_json::to_value(roster).unwrap(), payload);
}

#[test]
fn events_preserve_the_payload_representation_of_each_endpoint() {
    let mut payload = json!({
        "seq": 4,
        "kind": "task.dispatch",
        "task_id": "task-current",
        "actor": null,
        "payload": {"device_id": "desktop"},
        "created_at": 1800
    });
    let event: Event = serde_json::from_value(payload.clone()).unwrap();
    assert_eq!(event.payload["device_id"], "desktop");
    assert_eq!(serde_json::to_value(event).unwrap(), payload);
    assert!(serde_json::from_value::<InboxEvent>(payload.clone()).is_err());

    let payload_text = payload["payload"].to_string();
    payload["payload"] = json!(payload_text);
    let event: InboxEvent = serde_json::from_value(payload.clone()).unwrap();
    assert_eq!(event.payload, payload_text);
    assert_eq!(serde_json::to_value(event).unwrap(), payload);
}
