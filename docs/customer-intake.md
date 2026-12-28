# Customer requests and result relay

Agents-PC Team has one owner account. A paired device records a customer request, the owner links the request to an assigned task, and the lead accepts the worker's evidence. The owner then publishes a customer-facing reply. The request and reply can be read from another paired device on the same account.

## Send a request

Start the coordination service and pair the customer device using the [local setup guide](../README.md#run-a-local-team). Use the returned device token as the `x-team-device-token` header. For a local smoke check in PowerShell 7, keep it in memory using a masked prompt.

```powershell
$origin = 'http://127.0.0.1:13090'
$deviceHeaders = @{ 'x-team-device-token' = Read-Host 'Paired device token' -MaskInput }
$requestId = [Guid]::NewGuid().ToString()
$submission = @{
    request_id = $requestId
    message = 'Calculate 6 times 7 and report the result.'
} | ConvertTo-Json -Compress
Invoke-RestMethod -Uri "$origin/customer/requests" -Method Post `
    -Headers $deviceHeaders -ContentType 'application/json' -Body $submission
```

Reuse the same request ID and message to retry a submission after an uncertain response. A different message with the same ID is rejected. Use `GET /customer/requests/detail?request_id=<id>` for one request or `GET /customer/requests` for recent requests. To read older requests, pass the returned `next_cursor` as `?cursor=<value>`.

## Clarify a request before dispatch

In the Qt client, open **客服**. In **处理需求**, choose **请需求方补充…** on an unassigned request. The person who submitted the request opens their customer view from a paired device, refreshes the list, and selects **回复补充问题…**. After the reply, the owner refreshes the request list to see the full exchange and can continue with **派发此需求…**. The draft task description includes the questions and replies when they fit within its 4,000-character limit.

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

After the worker submits evidence, review it in the Qt task detail or through `GET /team/tasks/detail?task_id=<id>`. Accept it in the task detail or call `POST /team/tasks/review` with the task ID, the evidence ID, and `decision: "accept"`. An accepted task can carry a separate reply written for the customer.

```powershell
$reply = @{ request_id = $requestId; message = 'The result is 42.' } | ConvertTo-Json -Compress
Invoke-RestMethod -Uri "$origin/team/requests/relay" -Method Post `
    -Headers $ownerHeaders -ContentType 'application/json' -Body $reply

$detail = Invoke-RestMethod -Uri "$origin/customer/requests/detail?request_id=$requestId" -Headers $deviceHeaders
$detail.request
```

The returned request has status `completed` and its `result` contains the published reply. While work is assigned or accepted and awaiting publication, the customer sees `in_progress` and an empty result. Task evidence and review notes are available through the owner task routes.

## Verify locally

From `services/coordination`, run `node --test test/customer_intake.test.mjs test/product_task_workflow.test.mjs`. The tests use temporary SQLite storage and paired device identities, check restart and retry behavior, and verify that only an explicitly published reply appears in the customer view.

On revision `72329dd`, the native ARM64 Debug client on an Android 14 emulator paired with a local coordination service and submitted `Calculate 6 times 7.`. An authenticated Windows test fixture used the service APIs to claim the linked task and submit synthetic evidence. The owner API accepted the evidence and published `The result is 42.`. After a refresh, the Android customer view displayed **已收到结果** and the published reply. This run used API fixtures for Windows execution and owner review. Acceptance with the Windows GUI and a real CLI worker remains pending.
