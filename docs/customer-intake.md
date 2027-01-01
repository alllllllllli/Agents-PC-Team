# Customer requests and result relay

Agents-PC Team has one owner account. A paired device records a customer request, the owner links the request to an assigned task, and the lead accepts the worker's evidence. The owner then publishes a customer-facing reply. The request and reply can be read from another paired device on the same account.

In **客服**, start a new conversation, choose a collaboration mode, and type your request. Press Enter to send or Shift+Enter for a new line. The sidebar shows earlier conversations. Open one to see its messages, progress, and the result. When customer service asks a question, reply from that conversation's composer.

- **队长模式 (Captain)** is the default for new conversations. The lead assigns and reviews work, and workers cannot use direct peer messages. The service can still send lead-approved evidence to a dependent task.
- **蜂群模式 (Swarm)** lets eligible workers on the same request exchange messages while working. The lead still assigns work, reviews the evidence, and publishes results through customer service.

## Send a request

Start the coordination service and pair the customer device using the [local setup guide](../README.md#run-a-local-team). Use the returned device token as the `x-team-device-token` header. For a local smoke check in PowerShell 7, keep it in memory using a masked prompt.

```powershell
$origin = 'http://127.0.0.1:13090'
$deviceHeaders = @{ 'x-team-device-token' = Read-Host 'Paired device token' -MaskInput }
$requestId = [Guid]::NewGuid().ToString()
$submission = @{
    request_id = $requestId
    message = 'Calculate 6 times 7 and report the result.'
    collaboration_mode = 'captain'
} | ConvertTo-Json -Compress
Invoke-RestMethod -Uri "$origin/customer/requests" -Method Post `
    -Headers $deviceHeaders -ContentType 'application/json' -Body $submission
```

Reuse the same request ID, message, and `collaboration_mode` (`captain` or `swarm`) to retry a submission after an uncertain response. Use `GET /customer/requests/detail?request_id=<id>` for one request or `GET /customer/requests` for recent requests. To read older requests, pass the returned `next_cursor` as `?cursor=<value>`.

## Clarify a request before dispatch

In **客服**, select **处理需求**, open an unassigned conversation, and choose **请需求方补充…**. From a paired device, open that conversation and reply in its composer. After the reply reaches the owner's list, the owner can continue with **派发此需求…**. The draft task description includes the questions and replies when they fit within its 4,000-character limit.

While **客服** is visible, recent requests update about every 15 seconds. After loading older requests, the list stays in place until you choose **刷新需求** or reopen the page.

POST `{ "request_id": "…", "clarification_id": "…", "question": "…" }` to `/team/requests/clarify` with the owner token. A pending question sets the request status to `needs_clarification`. The request list and detail include its ordered `clarifications` when present. Assigning or linking a task while a question is pending returns HTTP 409.

Reply from a paired device on the same account. POST `{ "request_id": "…", "clarification_id": "…", "answer": "…" }` to `/customer/requests/answer` using the ID from the question. The request returns to `received` and the owner can dispatch it or ask a further question. Retry with the original IDs and text. One question can be pending at a time, with up to eight rounds per request and 2,000 characters per question or answer.

## Link and complete the work

Use the owner token as the `x-team-token` header. `GET /team/requests` lists incoming requests and shows the state and ID of each linked task. The owner can assign a new task and link it to the request in one call. Use a configured member's `agent_id` and a stable `request_id` for the assignment attempt.

```powershell
$ownerHeaders = @{ 'x-team-token' = Read-Host 'Coordination owner token' -MaskInput }
$assignment = @{
    customer_request_id = $requestId
    request_id = [Guid]::NewGuid().ToString()
    agent_id = '<paired member agent ID>'
    runtime = 'codex'
    title = 'Check the arithmetic result'
    brief = 'Calculate 6 times 7.'
    acceptance = 'Report the verified result.'
} | ConvertTo-Json -Compress
$assigned = Invoke-RestMethod -Uri "$origin/team/requests/assign" -Method Post `
    -Headers $ownerHeaders -ContentType 'application/json' -Body $assignment
$taskId = $assigned.assignment.task_id
```

If the response is interrupted, replay the same assignment body. The service returns the same task ID. A different assignment for an already linked request returns HTTP 409. To connect an existing task from the task view, use `POST /team/requests/link` with `request_id` set to the customer request ID and `task_id` set to the assigned task ID.

After the worker submits evidence, review it in the Qt task detail or through `GET /team/tasks/detail?task_id=<id>`. If the task detail is already open, select **刷新设备执行状态** to load the worker's latest submission. Accept it in the task detail or call `POST /team/tasks/review` with the task ID, the evidence ID, and `decision: "accept"`. An accepted task can carry a separate reply written for the customer.

```powershell
$reply = @{ request_id = $requestId; message = 'The result is 42.' } | ConvertTo-Json -Compress
Invoke-RestMethod -Uri "$origin/team/requests/relay" -Method Post `
    -Headers $ownerHeaders -ContentType 'application/json' -Body $reply

$detail = Invoke-RestMethod -Uri "$origin/customer/requests/detail?request_id=$requestId" -Headers $deviceHeaders
$detail.request
```

The returned request has status `completed` and its `result` contains the published reply. While work is assigned or accepted and awaiting publication, the customer sees `in_progress` and an empty result. Task evidence and review notes are available through the owner task routes.

## Run the customer service and lead agents

Use the coordinator to advance a specific customer request. Set up a lead, a paired fixed member, and a running device worker first. From the repository root, configure the service origin, owner token, and the member IDs and runtimes available for assignment. The coordinator uses an authenticated Codex or OpenCode CLI to make its own decisions. It keeps the owner token in the coordinator process and starts the CLI without the `AGENTS_PC_TEAM_` environment variables.

```powershell
$env:AGENTS_PC_TEAM_ENDPOINT = 'http://127.0.0.1:13090'
$env:AGENTS_PC_TEAM_BOARD_TOKEN = Read-Host 'Coordination owner token' -MaskInput
$env:AGENTS_PC_TEAM_RUNTIME_BIN = (Get-Command codex.exe).Source
$env:AGENTS_PC_TEAM_MEMBER_RUNTIMES = '{"desktop-member":"codex"}'
node services/worker-control/coordinate.mjs $requestId
```

The default decision runtime is Codex. To use OpenCode, set `AGENTS_PC_TEAM_COORDINATOR_RUNTIME` to `opencode` and point `AGENTS_PC_TEAM_RUNTIME_BIN` to the authenticated `opencode-cli.exe`. The OpenCode coordinator runs in a standalone archived session with a temporary configuration directory and a deny-all tool permission setting. Use a provider available through OpenCode's runtime authentication or provider environment. This process skips global OpenCode configuration, including its custom provider definitions and MCP integrations.

For a custom Codex Responses API provider, set `AGENTS_PC_TEAM_CODEX_PROVIDER` with the model, HTTPS base URL, and the names of any credential environment variables. `token_env` and `header_env` are optional. Put bearer and header values in the named variables. The coordinator skips global Codex settings and passes these provider fields alongside its read-only decision settings.

```powershell
$env:TEAM_PROVIDER_TOKEN = Read-Host 'Model provider token' -MaskInput
$env:AGENTS_PC_TEAM_CODEX_PROVIDER = '{"model":"provider-model","base_url":"https://provider.example/v1","token_env":"TEAM_PROVIDER_TOKEN"}'
```

When a provider requires an additional header, add a `header_env` mapping such as `{"X-Provider-Scope":"TEAM_PROVIDER_SCOPE"}` and set the named variable in the coordinator process.

The coordinator gives the customer request and its clarification history to the configured model. If a question is needed, the customer can answer on any paired device. Run the command again after that answer. For a ready request, the lead can dispatch a task to an online, idle member from the configured map. `awaiting_member` means no such member is available. `deferred` means the lead could not assign the request to the available runtimes.

To let the lead split larger requests across devices, start a worker for each fixed member and add the member IDs and runtimes to the coordinator's map. For example, use two independently paired team devices for this configuration.

```powershell
$env:AGENTS_PC_TEAM_MEMBER_RUNTIMES = '{"desktop-member":"codex","laptop-member":"opencode"}'
node services/worker-control/coordinate.mjs $requestId
```

When at least two mapped members are idle on different devices, the lead can create a plan of two to four tasks. A plan can run tasks in parallel or have a task wait for earlier tasks to pass lead review. Each downstream worker receives a bounded excerpt of the accepted evidence for its prerequisites. The service stores the plan in one transaction and keeps task IDs, dependency order, and review progress across restarts. In the owner's Qt customer view, the request shows how many tasks have been accepted, and **查看任务** opens the details of each item. The customer sees the request status and the published reply.

In the owner's Qt customer view, choose **取消任务计划…** on a request whose plan is still running. Confirming cancels its unfinished tasks and their active subagents. Accepted evidence remains available to the owner. The customer request moves to `canceled` and leaves the coordination queue. The service also supports canceling a plan by calling the owner's `POST /task/cancel` for one of its unfinished tasks.

Run the command after a worker has submitted evidence to have the lead review it. The coordinator can return it once with a reason. Later returns or review of large evidence remain available in Qt. When the lead accepts every assigned task, customer service can draft and publish the reply from the accepted evidence. A rerun after an interrupted reply resumes from the accepted results. A completed request is skipped. The manual operations above can be used at any point.

For continuous coordination, start the same command with `--watch` on the team host. It processes new requests, answered clarifications, and submitted or accepted evidence while the process is running. The service persists these stages, so a restarted coordinator can pick them up again. If the queue is temporarily unavailable, the running coordinator reports `queue_unavailable` and retries after 60 seconds. A request waiting for an answer stays out of the queue. When a decision requires owner attention, the running process leaves that request on its current state until the state changes. Use Ctrl+C to stop the coordinator.

```powershell
node services/worker-control/coordinate.mjs --watch
```

## Verify locally

From `services/coordination`, run `node --test --test-concurrency=1 test/customer_intake.test.mjs test/product_task_workflow.test.mjs test/automated_coordination.test.mjs`. The tests use temporary SQLite storage and paired device identities. A test decision runtime exercises the live coordination routes, stale-state checks, evidence review, and recovery before reply publication. The multi-device case uses two paired worker identities on one host, restarts the service after accepting the first task, and checks that the second worker receives its prerequisite evidence before the customer gets `43`.

A Windows integration run with OpenCode 2.6.7 and the local service verified the CLI flow with separate paired customer and worker identities. The coordinator asked for the missing second factor, assigned a task after the customer answered, reviewed the worker's evidence, and sent the customer the result `42`. Rerunning the command kept the completed request and reply.

The continuous coordinator also completed this workflow using one running `--watch` process. It waited for the customer to supply the second factor and for the worker to submit real OpenCode evidence before publishing `42`. The next queue pass preserved the reply and the single assignment.

On revision `895588b`, a Windows OpenCode 2.6.7 `--watch` process issued a clarification and detected an outage when the local coordination service stopped. After the service restarted on the same port with its existing SQLite data, the original paired customer answered the original question. The same coordinator process assigned one task to the original paired worker, accepted its OpenCode evidence, and returned `42`. A further poll preserved the task ID and published reply.

On revision `2935da5`, the installed OpenCode CLI planned two dependent tasks for two separately paired worker identities on one Windows host. The second task stayed unavailable until the lead accepted the first worker's result of `42`. After the local service restarted on the same port, the second worker reconnected under its original pairing after retrying its heartbeat. It received the accepted evidence, verified the product, and returned `43`. The coordinator accepted the second result and published it to the paired test customer. Repeating coordination kept both task IDs and the published reply. The test customer used the API with an Android device identity.

On revision `977dd6b`, the Windows Codex 0.180.0-alpha.5.1 coordinator used an explicitly configured Responses API provider. Against the local service, its CLI asked for the missing factor, assigned the answered request to a separate paired Codex worker, reviewed the worker's passing evidence, and published `42`. Replaying the command preserved the task and reply. The two paired test identities ran on one Windows host.

On revision `f961ca8`, a paired native ARM64 Debug client on an Android 14 emulator submitted `8x9`. The native Windows client dispatched the request to a paired Windows worker. The installed Codex CLI returned `72` and the worker submitted passing evidence. The Windows client accepted that evidence and published `The verified result is 72.`. After a refresh, the Android customer view displayed **已收到结果** and the published reply. The emulator reached the local coordination service through `adb reverse`. A physical Android device and a live Sakura tunnel remain to be verified.
