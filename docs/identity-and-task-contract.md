# Identity and task contract

The [Rust contracts crate](../packages/contracts-rs) defines the coordination wire models for rosters, tasks, leases, evidence, and events. Change the Serde definitions there when changing the wire contract. Keep the existing JSON keys, enum values, timestamp units, and null-versus-absent behavior compatible with released clients. SQLite migrations and state-transition rules belong to the coordination service.

The sections below describe product-level identities and workflow. Use the crate for exact JSON field names and values. For example, the board lifecycle and the worker assignment state are separate fields. A worker submits evidence while an assignment is in `review`, and the board task reaches `done` after acceptance.

## Team membership

Every agent has a stable `agent_id` that is independent of the device where it is currently available. An agent's team membership and leadership relationship are explicit. Fixed members persist across tasks. Temporary subagents have a parent agent and a bounded task scope.

Every device has a stable `device_id`. A device advertises one or more worker runtimes and a presence state. A device can host multiple agents over time, and an agent can reconnect from a different device without changing its identity.

### Agent fields

| Field | Meaning |
| --- | --- |
| `agent_id` | Stable identity for one agent |
| `team_id` | Team the agent belongs to |
| `display_name` | Human-readable team label |
| `role` | `lead`, `member`, or `subagent` |
| `parent_agent_id` | Creator for a subagent, absent for fixed agents |
| `device_id` | Current execution device, absent while unplaced or offline |
| `runtime_id` | Runtime used by the worker, when known |
| `status` | Current presence or lifecycle state |
| `capabilities` | Declared tools or task capabilities |

The lead relationship is modeled in team membership and task authority. A device's availability never changes an agent's role.

## Device fields

| Field | Meaning |
| --- | --- |
| `device_id` | Stable identity for a paired device |
| `display_name` | Human-readable device label |
| `platform` | Operating system or device family |
| `presence` | `online`, `offline`, or `unknown` |
| `last_seen_at` | Last successful worker heartbeat |
| `runtimes` | Runtime identifiers and supported capabilities |
| `agent_ids` | Agents currently hosted on the device |

## Task fields

| Field | Meaning |
| --- | --- |
| `task_id` | Stable identity for a task |
| `team_id` | Team that owns the task |
| `parent_task_id` | Parent task for a decomposed or subagent task |
| `created_by_agent_id` | Agent that created the task |
| `assigned_agent_id` | Current responsible agent |
| `assigned_device_id` | Current execution location, when assigned |
| `title` | Short human-readable task summary |
| `description` | Objective, constraints, and expected output |
| `state` | Task lifecycle state |
| `version` | Monotonic task version for concurrency checks |
| `lease` | Current worker claim and expiry, when active |
| `dependencies` | Tasks that must reach an eligible state first |
| `evidence` | Output references and verification records |
| `memory_refs` | Shared-memory references needed for the task |
| `created_at` | Creation timestamp |
| `updated_at` | Last state-change timestamp |

## Task lifecycle

```mermaid
stateDiagram-v2
    [*] --> proposed
    proposed --> ready: lead approves plan
    ready --> assigned: assign member
    assigned --> claimed: worker acquires lease
    claimed --> running: execution begins
    running --> blocked: dependency or intervention needed
    blocked --> ready: lead or owner unblocks
    running --> review: worker submits result and evidence
    review --> accepted: lead accepts evidence
    review --> changes_requested: lead requests more work
    changes_requested --> ready: task revised
    accepted --> [*]
    assigned --> cancelled: lead cancels
    ready --> cancelled: lead cancels
    blocked --> cancelled: lead cancels
```

The lead agent is the acceptance authority. A worker can report a result, but the task reaches `accepted` only after the lead agent verifies the result or delegates verification under an explicit policy.

## Ownership and concurrency

- `assigned_agent_id` identifies the accountable agent. `assigned_device_id` records the selected execution location.
- A worker claims an assigned task using a lease with an owner, acquisition time, and expiry.
- Every state-changing request includes the task `version` it observed. The service rejects stale writes and returns the latest task state.
- Heartbeats renew a valid lease. Expiry makes the task eligible for recovery or reassignment according to service policy.
- Retries use the same operation idempotency key so that network retries do not create duplicate task transitions or duplicate accepted results.
- A reassignment records the previous owner and the reason in task events.

## Evidence and acceptance

A result submitted for review includes structured evidence records. Evidence may reference a text summary, artifact, test result, commit, or other verifiable output. Each record identifies its producer, timestamp, type, and content reference. The coordination service stores the evidence reference and task transition. The lead agent decides whether the evidence satisfies the task's acceptance criteria.

## Events

The task audit log stores a monotonically increasing `seq`, a `kind`, a nullable `task_id` and `actor`, a `payload`, and a `created_at` timestamp in Unix milliseconds. Both coordination runtimes persist task events with the payload encoded as JSON text. Bun returns the decoded payload through `GET /events` and preserves the text in inbox records. Consumers can use `seq` as a cursor.
