#pragma once

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace agents_pc_team::contracts {

using Milliseconds = std::int64_t;

enum class AgentRole {
    lead,
    member,
    subagent,
};

enum class AgentStatus {
    idle,
    working,
    waiting,
    blocked,
    offline,
    unknown,
};

enum class DevicePresence {
    online,
    offline,
    unknown,
};

enum class TaskLifecycle {
    open,
    claimed,
    working,
    blocked,
    done,
    canceled,
};

enum class AcknowledgementState {
    none,
    pending,
    acked,
    timeout,
};

enum class EvidenceOutcome {
    pass,
    fail,
    unknown,
};

enum class VerificationMethod {
    disk_hash,
    manual_review,
    test_run,
};

enum class SessionSource {
    codex,
    opencode,
    deepseek_harness,
    workbuddy,
    eta,
};

struct SessionIndexRecord {
    std::string id;
    std::string account_id;
    std::string device_id;
    SessionSource source{SessionSource::codex};
    std::string source_session_id;
    std::string index_revision;
    std::uint64_t index_size_bytes{};
    Milliseconds source_updated_at{};
    Milliseconds synced_at{};
    bool deleted{};
};

struct SessionIndexSnapshot {
    std::uint32_t schema_version{1};
    std::string account_id;
    std::string device_id;
    Milliseconds generated_at{};
    std::vector<SessionIndexRecord> sessions;
};

struct Agent {
    std::string id;
    std::string team_id;
    std::string display_name;
    AgentRole role{AgentRole::member};
    std::optional<std::string> parent_agent_id;
    std::optional<std::string> device_id;
    std::optional<std::string> runtime_id;
    AgentStatus status{AgentStatus::unknown};
    std::vector<std::string> capabilities;
};

struct Device {
    std::string id;
    std::string team_id;
    std::string display_name;
    std::string platform;
    DevicePresence presence{DevicePresence::unknown};
    std::optional<Milliseconds> last_seen_at;
    std::vector<std::string> runtime_ids;
    std::vector<std::string> agent_ids;
};

struct Lease {
    std::optional<std::string> owner;
    std::optional<Milliseconds> expires_at;
    std::optional<std::string> host;
    std::optional<std::int64_t> process_id;
    std::optional<Milliseconds> process_start_at;
};

struct Evidence {
    std::int64_t id{};
    std::string task_id;
    std::string actor;
    bool executed{};
    EvidenceOutcome outcome{EvidenceOutcome::unknown};
    bool admissible{};
    std::string note;
    std::optional<std::string> content_ref;
    std::optional<std::string> sha256;
    std::optional<std::uint64_t> size_bytes;
    Milliseconds created_at{};
    std::optional<std::string> verified_by;
    std::optional<Milliseconds> verified_at;
    std::optional<std::string> acceptance_ref;
    std::optional<VerificationMethod> verification_method;
};

struct Task {
    std::string id;
    std::string team_id;
    std::optional<std::string> parent_task_id;
    std::string title;
    std::string brief;
    std::string acceptance;
    TaskLifecycle lifecycle{TaskLifecycle::open};

    // Mesh currently identifies task actors by runtime session strings. Agent IDs
    // are product identities and are kept alongside those source-compatible fields.
    std::string created_by;
    std::optional<std::string> created_by_agent_id;
    std::optional<std::string> owner_session;
    std::optional<std::string> assigned_agent_id;
    std::optional<std::string> assigned_device_id;
    std::optional<std::string> request_id;

    std::uint64_t version{1};
    AcknowledgementState acknowledgement{AcknowledgementState::none};
    std::optional<Milliseconds> acknowledgement_deadline_at;
    std::optional<Milliseconds> acknowledged_at;
    Lease lease;
    bool stale{};
    std::optional<Milliseconds> stale_at;
    bool requires_independent_review{};
    std::vector<std::string> blocked_by;
    std::vector<std::string> write_scopes;
    std::vector<std::string> memory_refs;
    std::vector<Evidence> evidence;
    Milliseconds created_at{};
    Milliseconds updated_at{};

    // The current mesh API exposes both `version` and its `revision` alias.
    [[nodiscard]] std::uint64_t revision() const noexcept { return version; }
};

struct EventEnvelope {
    std::string event_id;
    std::uint32_t schema_version{1};
    std::string team_id;
    std::string kind;
    Milliseconds occurred_at{};
    std::string actor_id;
    std::string entity_id;
    std::optional<std::uint64_t> entity_version;
};

[[nodiscard]] constexpr bool is_terminal(TaskLifecycle lifecycle) noexcept {
    return lifecycle == TaskLifecycle::done || lifecycle == TaskLifecycle::canceled;
}

}  // namespace agents_pc_team::contracts
