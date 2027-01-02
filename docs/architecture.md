# Architecture

Agents-PC Team coordinates a personal, self-hosted team across devices. The customer chat records requests and relays progress. The lead agent plans work, assigns it to fixed members, and reviews evidence. Members run on paired devices and can delegate scoped work to temporary subagents. The team roster records who owns the work and where it runs.

## Clients

| Client | Stack | Role |
| --- | --- | --- |
| [Windows Tauri](../apps/client-tauri/README.md) | Tauri 2, React and TypeScript, Rust, Microsoft Edge WebView2 | Customer chat, setup and pairing, team administration, task plans, evidence review, and local session index discovery and sync. The React interface calls Rust through Tauri commands. The Rust backend handles the service connection and Windows credentials. |
| [Android Eta](../apps/client-eta/docs/AGENTS_PC_TEAM.md) | Kotlin, Jetpack Compose, Miuix | Adds a native Agents-PC Team workspace inside Eta for pairing, chat, team and device status, assigned tasks, and account session indexes. Eta's existing screens and runtime are part of the app. |
| [Qt compatibility client](../README.md#build-the-windows-qt-client) | C++ and Qt, bundled HTML interface | Provides an existing Windows client for pairing, team and task management, and session index sync. The earlier Qt Android build is documented in the [Qt Android package guide](android-release.md). |

## Coordination and execution

The clients use one account-scoped HTTP/JSON API. The coordination service owns pairing, presence, the roster, task assignments and dependencies, leases, evidence, review decisions, and synchronized session index records.

- [Standalone Rust service](../services/coordination-rust/README.md) implements the common coordination workflow with SQLite. Start its Windows preview with `start-coordination-preview.cmd` on loopback port `13091`. Use a trusted HTTPS proxy for connections from other devices.
- [JavaScript service](../services/coordination/README.md) runs on Bun by default through `start-coordination.cmd` on loopback port `13090`. Pass `-Node` to use the Node.js fallback. This implementation provides task-scoped [OpenViking reference grants](shared-memory.md) and can terminate HTTPS directly.
- [Device workers](../services/worker-control) run separately on the assigned devices. A worker pairs with the service, claims work under a lease, executes through a runtime adapter such as Codex or OpenCode, and submits evidence. The [automated coordinator](customer-intake.md#run-the-customer-service-and-lead-agents) can manage the customer and lead workflow through the same service.

Rust and the JavaScript service have separate data directories. Use the documented [backup import](../services/coordination-rust/README.md#import-a-stopped-node-backup) when rehearsing a migration from the JavaScript service.

## Shared coordination contracts

[`packages/contracts-rs`](../packages/contracts-rs) defines the covered HTTP wire models in Rust with Serde. It owns the shapes for the roster, tasks and assignments, leases, evidence and reviews, events, and plan task inputs. Use the [wire contract guide](identity-and-task-contract.md) when changing a JSON field or enum.

| Consumer | How it uses the contract |
| --- | --- |
| Rust service and Tauri Rust backend | Depend directly on the crate. |
| Tauri React frontend | Uses TypeScript types generated from the exported JSON Schema. |
| Qt client | Uses generated validators for the coordination roster and task details. Local C++ types live in [`packages/contracts`](../packages/contracts) and [`packages/core`](../packages/core). |
| Eta Android | Uses generated Kotlin models for the team roster and worker assignments. |
| JavaScript service (Bun and Node.js) | Validates agent roles, collaboration modes, worker runtimes, task lifecycles, evidence outcomes, verification methods, and review decisions with [enums generated from the JSON Schema](../services/coordination/src/wire_enums.generated.js). Existing handlers still parse and assemble JSON. The [shared acceptance suite](../services/coordination-rust/README.md#check-compatibility-and-recovery) exercises the API across all three runtimes. |

Pairing and session index APIs have their own endpoint contracts. Service authorization, task state transitions, and SQLite migrations live in the service. [Regenerate and check the schema and client bindings](../CONTRIBUTING.md#update-coordination-contracts) when editing the crate.

## Device connectivity and session indexes

Windows Tauri and Android Eta use the same configured HTTPS origin for a remote service. [Sakura FRP](connectivity.md) can expose that origin. After pairing, each client can prefer an advertised address on an active local subnet once it validates the TLS hostname and the coordination instance. The configured origin is available for fallback when the local route drops.

Windows Tauri indexes local sessions from Codex, OpenCode, DeepSeek Harness, and WorkBuddy. Eta can publish its local session index from the team workspace. The service shares IDs, sources, device IDs, timestamps, and revision metadata across the paired clients. Titles, local paths, and transcripts stay on the source device. See [session index synchronization](session-index-sync.md).

## Request lifecycle

1. A paired Windows or Android client submits a request in customer chat.
2. The lead clarifies the request if needed, then assigns work to fixed members. Work with dependencies waits for accepted prerequisite evidence.
3. A worker claims the assignment under a lease. A fixed member may delegate tasks to temporary subagents with bounded leases and recorded parentage.
4. The worker submits evidence. The lead accepts it or returns the task for changes.
5. The customer chat shows the result when the lead publishes the reply.

See the [acceptance guide](acceptance.md) for verified package and device combinations. The [source inventory](source-inventory.md) lists upstream projects and imported code.
