#include "agents_pc_team/team_model.hpp"

#include <cassert>
#include <type_traits>

using namespace agents_pc_team::contracts;

int main() {
    static_assert(std::is_same_v<decltype(Task{}.revision()), std::uint64_t>);

    Agent member;
    member.id = "agent-member-1";
    member.role = AgentRole::member;
    member.device_id = "device-windows";

    Agent child;
    child.id = "agent-child-1";
    child.role = AgentRole::subagent;
    child.parent_agent_id = member.id;

    Task task;
    task.id = "t-a1b2c3d4";
    task.created_by = "lead-session";
    task.created_by_agent_id = "agent-lead";
    task.owner_session = "member-session";
    task.assigned_agent_id = member.id;
    task.assigned_device_id = member.device_id;
    task.version = 4;
    task.lifecycle = TaskLifecycle::working;

    assert(task.revision() == 4);
    assert(!is_terminal(task.lifecycle));

    task.lifecycle = TaskLifecycle::done;
    assert(is_terminal(task.lifecycle));
    task.lifecycle = TaskLifecycle::canceled;
    assert(is_terminal(task.lifecycle));

    SessionIndexSnapshot snapshot;
    snapshot.account_id = "account-main";
    snapshot.device_id = "device-windows";
    snapshot.generated_at = 1000;
    snapshot.sessions.push_back(SessionIndexRecord{
        .id = "session-index-deepseek-session-a",
        .account_id = snapshot.account_id,
        .device_id = snapshot.device_id,
        .source = SessionSource::deepseek_harness,
        .source_session_id = "session-a",
        .index_revision = "sha256:example",
        .index_size_bytes = 256,
        .source_updated_at = 900,
        .synced_at = 1000,
    });
    assert(snapshot.sessions.front().device_id == "device-windows");
    assert(snapshot.sessions.front().source_session_id == "session-a");
}
