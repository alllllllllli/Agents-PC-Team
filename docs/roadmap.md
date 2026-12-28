# Roadmap

The roadmap turns the product into working end-to-end slices. Each stage includes a visible user outcome and a repeatable check.

## Milestone 1: Product architecture and C++ baseline

Status: shared C++ contracts, metadata-only discovery for four Windows session sources, a Qt Widgets client, and the imported durable task coordination service are present. The coordination service `/health` response identifies the product service as `Agents-PC Team coordination`. The Qt task page reads `GET /task/list`, opens per-task details from `GET /task/get` and `GET /task/evidence`, and supports creating and claiming tasks through the service. Task creation persists an idempotency request ID in QSettings so retries after an uncertain response reuse the same request. The detail view shows acceptance criteria, dependency readiness, lease state, and evidence admissibility and references. The Windows client reads OpenCode and WorkBuddy through read-only SQLite connections and scans Codex and DeepSeek Harness metadata. It creates durable idempotent session-index upload batches and applies paged account-scoped index changes to a local SQLite cache. The device token remains in process memory. The product scope is one owner account connecting the owner's Windows and Android devices. Device tokens can be preconfigured by deployment, while interactive device enrollment and pairing remain unimplemented. The team roster remains local preview data. The Windows Debug build passes all three CTest targets. The latest coordination service test run reports 339 passing tests, one skipped, and no failures. The shared Android ARM64 target builds and packages a Debug APK. APK installation and runtime behavior have not been verified, and Android local-session discovery remains outstanding.

- Define the lead-agent organization and customer request flow.
- Define product component boundaries and the shared identity and task model.
- Record candidate upstream sources and integration work.
- Keep each capability labelled as designed, implemented, and verified with evidence.

## Milestone 2: Session adapters and account index synchronization

- Compare the proposed identity, device, task, lease, event, and evidence fields with current upstream source models.
- Resolve conflicts with explicit migration decisions.
- Verify Windows read-only adapters for OpenCode and WorkBuddy session metadata. Android-specific session locations and on-device QSQLITE access remain to be verified.
- The account scope is one owner account connecting the owner's Windows and Android devices. The service supports deployment-preconfigured device-token authentication, and the Windows client uploads session-index batches. Interactive device enrollment and pairing remain unimplemented.
- Finish versioned snapshot encoding for session-source status. Read session IDs, source status, and timestamps, and keep database paths and session content out of the shared contract.
- Keep the tested sync cursors, tombstones, and account ownership behavior behind that identity boundary.
- Sync session ID, source, stable device ID, revision hint, size, and update time. Keep local paths and conversation contents on their source devices.
- Verify that Windows and Android clients signed into one account see both devices' session indexes and that another account sees neither.
- Client-side paged `GET /session-index/changes` support is implemented with account-isolated SQLite caching, cursor checks, and deletion markers. Verify same-account Windows/Android visibility after Android session discovery and the product identity flow are available.
- A repeatable local service smoke test verifies health, registered device authentication, index upload, same-account cross-device retrieval, and isolation of a second account. Run `npm run smoke` from `services/coordination`.

## Milestone 3: Durable control plane and worker path

- Integrate one lead-agent assignment path through the control plane, coordination service, and a worker runtime.
- Adapt product agent/device/task contracts to the imported coordination service and persist account/device ownership.
- Show agent, device, task, lease, and result state in the team view.
- Verify acceptance with recorded evidence.
- Persist task state and event history across server restart and worker reconnect.
- Document a local development and end-to-end verification path.

The selected client direction is Qt Widgets with C++ for Windows and Android. Qt 6.12.1 is installed with the MSVC 2022 x64 and Android arm64-v8a kits. Android SDK platforms 34 and 36, NDK 27.2.12479018, and JDK 21 are present. The Windows client configuration, Debug build, and all three CTest targets pass. The Android ARM64 Debug APK builds successfully. Installation and runtime behavior are not yet verified. The client target stays optional in the core build. [Qt for Android](https://doc.qt.io/qt-6/android.html)

## Milestone 4: Qt team client and multi-device operation

- Connect the mobile client to the shared team and task contracts.
- Extend the task client to product team identity and device ownership after the account and pairing boundary is available.
- Support pairing and presence for multiple devices.
- Exercise disconnect, reconnect, lease expiry, retry, and reassignment behavior.
- Present a customer-service chat entry, a lead-agent task view, and a team graph with member ancestry, device, task, and presence.

## Milestone 5: Runtime adapters, temporary subagents, and shared memory

- Support bounded subagent tasks with parent-child lineage and inherited context references.
- Connect shared-memory references through the memory boundary.
- Display subagent ownership and progress in the same team view.
- Add Codex, OpenCode, DeepSeek Harness, and WorkBuddy source adapters as their local or supported APIs are confirmed.

## Milestone 6: Sakura FRP connectivity and release readiness

- Finish module-level migration and remove duplicate representations where compatibility permits.
- Verify installation, configuration, upgrade, security, and recovery paths.
- Publish a product-level quick start and contribution guide.
- Integrate Sakura FRP account and tunnel management behind a transport interface, keeping credentials out of logs and repository configuration.
- Add the product server's endpoint configuration and device-level health checks over the selected tunnel.

## Completion criteria for implementation milestones

- A task created by the lead agent appears with consistent identity and state in each connected surface.
- A fixed member on a separate device can claim and execute the task.
- Progress, handoff, lease, and result events are visible and version-consistent.
- The lead agent can inspect evidence and accept or return the task.
- Retried requests and worker recovery do not create duplicate task ownership or duplicate acceptance.
- Contract and end-to-end checks pass for the supported mobile, service, and runtime adapters.
