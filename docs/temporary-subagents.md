# Temporary subagents

A fixed member can delegate a portion of an assigned task while it holds the parent task lease. Each temporary subagent has its own task, evidence, and lease. It runs on the fixed member's paired device, appears under that member in the team roster, and leaves the live roster when accepted or canceled. The fixed member reviews the child evidence and submits its own evidence for the parent task. The lead then reviews the parent task.

In the Qt client, enter the coordination service key in **任务**, select a member or temporary subagent in **团队**, and choose **查看当前任务…** to inspect its task and evidence. A child awaiting review shows its creator and parent task in the task detail.

## Codex and OpenCode workers

Start the worker as described in the [README](../README.md#run-a-local-team). On its first pass, the member can submit evidence directly or request up to four subtasks. When it requests subtasks, the worker runs them concurrently using the same configured runtime and workspace. The member gets a second invocation with the returned evidence and can accept or discard each result. The worker submits the member's final evidence after applying those decisions. An invalid review causes the worker to cancel unfinished children and submit the parent result as failed. This path supports one round of delegation per parent attempt.

Member and child invocations use the same runtime configuration as normal worker tasks. Codex runs with its read-only sandbox. OpenCode uses the installed runtime's permission configuration. The worker supplies child brief and acceptance criteria explicitly and gives the member a bounded excerpt of each child result for review. The full submitted child evidence is available through the coordination service.

## Coordination API

These routes accept JSON authenticated with the paired device token in `x-team-device-token`. The parent scope consists of `parent_task_id` and the `parent_attempt` returned when the device claims that task.

| Route | Body and effect |
| --- | --- |
| `POST /worker/subagents/create` | Parent scope, `request_id`, `name`, `title`, and optional `brief`, `acceptance`, and `runtime`. The runtime defaults to the parent's runtime. Retrying the same request ID and payload returns the same assignment for that parent attempt. |
| `POST /worker/subagents/list` | Parent scope. Returns each child assignment and its current evidence, including the evidence ID. |
| `POST /worker/subagents/review` | `task_id` for the child, `parent_attempt`, `evidence_id`, `decision` of `accept` or `return`, and optional `note`. Returning releases the child for another execution. |
| `POST /worker/subagents/cancel` | `task_id` for the child, `parent_attempt`, and optional `note`. Cancels an unfinished child. |

The device can poll, claim, renew, and submit child work through the normal `/worker/tasks` routes. Child assignment responses carry `parent_task_id` and `parent_agent_id`. Live entries in `/team/roster` also carry these fields and `temporary: true`. After the parent lease expires, the former attempt cannot authorize further child operations. Reclaiming or reassigning the parent cancels open children from the previous attempt.

Run `node --test test/subagents.test.mjs` from `services/coordination` to check pairing, lease fencing, restart persistence, roster state, evidence review, and concurrent worker execution.

Local runs with the installed Codex and OpenCode CLIs verified the full path. In each run, a member delegated an independent arithmetic check, reviewed and accepted the child's evidence, and submitted its parent evidence. The lead accepted the parent task. The repeatable service test exercises parallel delegation with a test runtime.
