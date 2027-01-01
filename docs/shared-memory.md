# OpenViking task references

The owner or lead attaches read-only OpenViking references when assigning a task. A fixed member can pass a subset of those references to a temporary subagent. Each read requires the paired device's credential, the current task attempt, and an active lease. The subagent also needs an active parent lease. Reassignment drops the original grants. The owner can explicitly include new grants in the reassignment request.

## Configure coordination

Store approved Markdown or text documents in `viking://resources/projects/agents-pc-team/`. Give a dedicated OpenViking user read access to that directory and configure its user API key on the coordination host. The key stays with the coordination service.

```powershell
$env:AGENTS_PC_TEAM_OPENVIKING_ORIGIN = 'http://127.0.0.1:1933'
$env:AGENTS_PC_TEAM_OPENVIKING_API_KEY = Read-Host 'OpenViking project reader key' -MaskInput
bun --cwd services/coordination run start
```

Use HTTPS for a remote OpenViking server. The service accepts up to eight exact document URIs per task. Each document can be up to 16 KiB of UTF-8. The coordination service retrieves the text for the worker at execution time and keeps the URI with the assignment. A worker passes the granted text to the configured runtime as task context, so grant only documents approved for that runtime. Task results and evidence follow the usual review workflow.

## Assign and delegate a document

In the Qt client, open **派发给设备…** on the tasks page or **派发此需求…** on a customer request. Under **授权 OpenViking 文档**, enter the approved document URIs, one per line. Leave the field empty when the task needs no OpenViking context. The task detail shows the saved grants under **设备派发与验收**. Transferring a task in Qt removes its existing grants.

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

## Select documents during automatic dispatch

Set `AGENTS_PC_TEAM_MEMORY_CATALOG` on the coordinator host to a JSON object containing up to eight approved document URIs and short descriptions. Use descriptions of up to 240 characters that help the lead choose relevant documents. Enable OpenViking on the coordination service before adding the catalog.

```powershell
$env:AGENTS_PC_TEAM_MEMORY_CATALOG = '{"viking://resources/projects/agents-pc-team/setup.md":"Project setup and verification steps"}'
node services/worker-control/coordinate.mjs --watch
```

The lead receives the listed URIs and descriptions when it plans a task. It can attach an exact selection from the catalog. The worker receives the selected documents using its active lease. An empty catalog permits dispatch without document grants.

A local integration check used a live OpenViking project document and a real coordination service with temporary data. A paired Windows worker claimed the task, retrieved its granted document, and submitted evidence that the owner accepted. The worker's task callback checked the document text directly. The runtime adapter was covered separately by the memory and subagent integration tests with a test execution callback.

A separate Windows integration run used OpenCode 2.6.7 for the lead, worker, and customer reply. The lead selected the arithmetic reference from a two-document catalog. The paired worker read only the selected document through its lease, submitted evidence, and the coordinator reviewed it and published `42`. This run used a temporary service with an OpenViking-compatible document endpoint and a standalone OpenCode worker session.
