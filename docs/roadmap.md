# Roadmap

The roadmap turns the product into working end-to-end slices. Each stage includes a visible user outcome and a repeatable check.

## Milestone 1: Product architecture and C++ baseline

The Windows Qt client and coordination service run locally. The client pairs devices, shows the live roster and presence, reads four Windows session sources, and synchronizes their indexes. The project tests cover the client contracts, the coordination service, and session sync and recovery.

- Define the lead-agent organization and customer request flow.
- Define product component boundaries and the shared identity and task model.
- Record candidate upstream sources and integration work.
- Keep each capability labelled as designed, implemented, and verified with evidence.

## Milestone 2: Session adapters and account index synchronization

- Compare the proposed identity, device, task, lease, event, and evidence fields with current upstream source models.
- Resolve conflicts with explicit migration decisions.
- Windows reads file metadata for Codex and DeepSeek Harness and read-only SQLite indexes for OpenCode and WorkBuddy. Android supports [manual import of a DeepSeek Harness Mobile workspace ZIP](session-index-sync.md#import-an-android-workspace-with-the-qt-client). An Android 14 emulator received and persisted all four source types from a Windows fixture scan.
- The service supports one owner, paired devices, and preconfigured device tokens. Cover device revocation and credential recovery in the deployment check.
- Finish versioned snapshot encoding for session-source status. Read session IDs, source status, and timestamps, and keep database paths and session content out of the shared contract.
- Sync tracks scan completeness per source. A partial scan can upload records it found. Deletion markers require a complete scan of the same source. The SQLite outbox saves pending records across retries and splits uploads at 5,000 records or 1 MiB of JSON.
- Sync session ID, source, stable device ID, revision hint, size, and update time. Keep local paths and conversation contents on their source devices.
- Verify that Windows and Android clients signed into one account see both devices' session indexes and that another account sees neither.
- Client-side paged `GET /session-index/changes` support includes account-isolated SQLite caching, cursor checks, and deletion markers. Verify [bidirectional sync with a physical Android device](acceptance.md#verify-genuine-session-indexes-in-both-directions) using a real workspace export.
- The client can optionally scan and synchronize indexes once per minute while in the foreground. The preference is scoped to the service, account, and device. A native Windows regression verified that automatic synchronization preserves the selected list and page.
- A repeatable local service smoke test verifies health, registered device authentication, index upload, same-account cross-device retrieval, and isolation of a second account. Run `npm run smoke` from `services/coordination`.

## Milestone 3: Durable control plane and worker path

- The service assigns work to a paired device, fences worker attempts with a lease, and supports evidence submission, return, and acceptance. Local Windows runs verified this workflow with the actual Codex and OpenCode CLIs. The OpenCode run also linked the task to a customer request and published the accepted result through the customer API.
- Adapt product agent/device/task contracts to the imported coordination service and persist account/device ownership.
- Show agent, device, task, lease, and result state in the team view.
- Verify acceptance with recorded evidence.
- Persist task state and event history across server restart and worker reconnect.
- Document a local development and end-to-end verification path.

The earlier Qt builds ran on Windows, an Android 14 emulator, and an Android API 32 phone. The Windows Tauri and Android Eta clients have separate interfaces. See [Architecture](architecture.md#clients) for the current client map and the [acceptance guide](acceptance.md) for version-specific results.

## Milestone 4: Team clients and multi-device operation

- Eta uses models generated from the Rust contract for the roster and worker assignments. Use the [architecture guide](architecture.md#shared-coordination-contracts) to track which surfaces use the shared schema.
- Extend the task client to product team identity and device ownership after the account and pairing boundary is available.
- Pairing, roster presence, and credential restoration after a client restart were verified in the Windows native UI and Android emulator. The Windows team page also issued a one-time pairing code and created the lead and a device-bound fixed member.
- The Windows task detail can reassign a task after the old worker's lease expires. The same task moves to the new device queue.
- Exercise disconnect, reconnect, lease expiry, retry, and reassignment behavior.
- The Qt client has customer intake, a lead-agent task view, and a team tree with member ancestry, device, task, and presence. The coordinator can run continuously to clarify new requests, dispatch to available members, review evidence, and publish results. See [Customer intake](customer-intake.md).
- The Windows OpenCode coordinator ran continuously through clarification, device execution, review, and reply. The Codex coordinator and worker also completed those steps using separate paired identities on the same Windows host. In a separate run, the Android emulator submitted a request through the native client and received the result after Windows Qt dispatch, execution by the installed Codex CLI, and Windows Qt acceptance.
- The lead can dispatch a plan of two to four tasks across at least two paired devices. Dependent tasks wait for lead acceptance of their prerequisites and receive the accepted evidence. The owner can open each task or cancel the unfinished plan from the customer view. The local service integration covers two device identities, restart, cancellation, and reply delivery. Execution across physical devices remains part of [acceptance](acceptance.md#verify-a-lead-plan-across-worker-devices).

## Milestone 5: Runtime adapters, temporary subagents, and shared memory

- Temporary subagents have bounded execution leases and parent-child lineage. A fixed member can dispatch them, review their evidence, and submit its parent result to the lead. The local OpenCode worker has completed that flow. See [Temporary subagents](temporary-subagents.md).
- Task owners can grant individual OpenViking documents through the assignment API and the Qt dispatch dialogs. The automated coordinator can select exact references from the owner's approved catalog. Fixed members may delegate a subset to temporary subagents, and the service enforces the current execution lease. A paired worker retrieved a live document. See [OpenViking task references](shared-memory.md).
- Display subagent ownership and progress in the same team view.
- Verify a genuine DeepSeek Harness Mobile export and identify supported Android export or API routes for Codex, OpenCode, and WorkBuddy. Verify that WorkBuddy opens the requested chat from its Windows session card.

## Milestone 6: Sakura FRP connectivity and release readiness

- Finish module-level migration and remove duplicate representations where compatibility permits.
- The offline recovery smoke test restores paired identities, revocations, session indexes, accepted task evidence, and customer replies into a new data directory. An isolated upgrade from `7d054e7` to `1416d7e` preserved this state, and the old revision reopened the pre-upgrade backup. Verify upgrade and recovery against the live deployment.
- The [quick start](quick-start.md) covers pairing, session indexes, and the first task. The [contribution guide](../CONTRIBUTING.md) covers testing and Git backups.
- The [legacy Qt Android release script](android-release.md) builds and verifies a signed ARM64 APK. Production signing and installation verification require the deployment's release key, a maintained Qt-compatible OpenSSL build, and a physical device.
- Sakura FRP account and tunnel administration and the service HTTPS probe are available via CLI. The service can terminate HTTPS directly. Local verification covered certificate validation, device pairing, and heartbeat. The development account reported two existing tunnels and a quota of two. Public verification needs a slot for the project or an existing tunnel designated for it.
- Document the deployed endpoint and exercise device health and reconnect through a live tunnel.

## Completion criteria for implementation milestones

- A task created by the lead agent appears with consistent identity and state in each connected surface.
- A fixed member on a separate device can claim and execute the task.
- Progress, handoff, lease, and result events are visible and version-consistent.
- The lead agent can inspect evidence and accept or return the task.
- Retried requests and worker recovery do not create duplicate task ownership or duplicate acceptance.
- Contract and end-to-end checks pass for the supported mobile, service, and runtime adapters.
