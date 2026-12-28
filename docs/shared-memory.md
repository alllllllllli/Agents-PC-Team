# OpenViking task references

The owner or lead attaches read-only OpenViking references when assigning a task. A fixed member can pass a subset of those references to a temporary subagent. Each read requires the paired device's credential, the current task attempt, and an active lease. The subagent also needs an active parent lease. Reassignment drops the original grants. The owner can explicitly include new grants in the reassignment request.

## Configure coordination

Store approved Markdown or text documents in `viking://resources/projects/agents-pc-team/`. Give a dedicated OpenViking user read access to that directory and configure its user API key on the coordination host. The key stays with the coordination service.

```powershell
$env:AGENTS_PC_TEAM_OPENVIKING_ORIGIN = 'http://127.0.0.1:1933'
$env:AGENTS_PC_TEAM_OPENVIKING_API_KEY = Read-Host 'OpenViking project reader key' -MaskInput
npm --prefix services/coordination start
```

Use HTTPS for a remote OpenViking server. The service accepts up to eight exact document URIs per task. Each document can be up to 16 KiB of UTF-8. The coordination service retrieves the text for the worker at execution time and keeps the URI with the assignment. A worker passes the granted text to the configured runtime as task context, so grant only documents approved for that runtime. Task results and evidence follow the usual review workflow.

## Assign and delegate a document

Include `memory_refs` alongside `request_id`, `agent_id`, and `title` in the owner-authenticated `POST /team/tasks/assign` request. The customer-assignment endpoint, `POST /team/requests/assign`, accepts the same field. For example:

```json
{
  "request_id": "verify-project-setup",
  "agent_id": "windows-member",
  "title": "Verify the recorded setup",
  "runtime": "codex",
  "memory_refs": ["viking://resources/projects/agents-pc-team/setup.md"]
}
```

Claimed assignments carry the granted URIs. The worker retrieves each through `POST /worker/tasks/memory` with the task ID, claim attempt, and URI. To delegate a URI, the member includes it in the subtask's `memory_refs`. Omit that field to delegate without OpenViking documents. Use `memory_refs` on `POST /team/tasks/reassign` to grant access to the new assignee.

The API and device worker support task grants. Grant selection in Qt and automatic selection by the coordinator remain pending.

A local integration check used a live OpenViking project document and a real coordination service with temporary data. A paired Windows worker claimed the task, retrieved its granted document, and submitted evidence that the owner accepted. The worker's task callback checked the document text directly. The runtime adapter was covered separately by the memory and subagent integration tests with a test execution callback.
