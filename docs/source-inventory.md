# Source inventory

The projects below are source references for implementation work. Their responsibilities come from the supplied project overview and a source-level review. Imported code must retain its provenance, license, tests, and adapter boundary.

| Upstream project | Candidate product area | Existing strengths | Integration work |
| --- | --- | --- | --- |
| [dsh-Go fork](https://github.com/alllllllllli/dsh-Go/tree/codex/sakura-frp-relay) | Client behaviors, device pairing, and SakuraFrp reference | Flutter/Dart client and a SakuraFrp/relay implementation | Port behavior through the new C++ product contracts. The verified fork branch `codex/sakura-frp-relay` points to commit `9d4a3379fa1aac9875b070ac6a5143d9f081dc87`. Its code is a reference source and has not been imported. |
| [dsh-team-mesh](https://github.com/alllllllllli/dsh-team-mesh) | `services/coordination` | Node ESM task board, dispatch, handoff, leases, concurrency checks, evidence, and transport support | Revision `7bda7160` is imported under `services/coordination` with its MIT license. The product contract adapter and account/device service boundary remain pending. |
| [dsh-html-panel](https://github.com/alllllllllli/dsh-html-panel) | `apps/client` and control-plane adapter references | Lead-session and cross-device control-panel prototype, task hierarchy, and integration entry points | Use its behavior and API mapping as references for native C++ surfaces. Verify behavior and version from package metadata and current code. |
| [dsh-hive-lite](https://github.com/alllllllllli/dsh-hive-lite) | `services/worker-control` | Device pairing, polling workers, Codex/OpenCode execution, and OpenViking integration | Align task delivery and device identities with shared contracts. Address durable leases, idempotency, and crash recovery as part of integration. |
| [Living-Dream-DSH](https://github.com/alllllllllli/Living-Dream-DSH) | `packages/adapters` or deployment tooling | Desktop configuration, MCP, installer, and phone remote-access setup | Select reusable adapters and setup assets after checking their host and license assumptions. It is not the core cross-device coordinator. |

## Boundary observations

- The mobile client and task coordination service have overlapping but different agent, device, and task models. The shared contract and adapters are a prerequisite for a coherent product.
- The lead-agent console has host integration assumptions that need to be isolated from the product-level control-plane model.
- Device pairing and worker execution are a distinct lifecycle from team membership. Pairing a device must not create an implicit team role.
- Shared memory should be integrated through a stable interface. Task contracts should carry references rather than depend directly on one memory server's internal representation.
- The source overview identified version drift between the panel README and package metadata. Migration inventory should record versions from current source metadata and code.
- The Sakura-enabled dsh-Go reference is available locally at `F:\dsh-go` on branch `codex/sakura-frp-relay`, commit `9d4a3379fa1aac9875b070ac6a5143d9f081dc87`. Its working tree contains user changes and remains untouched by this repository's work.

## Import and provenance requirements

When code migration starts, record the upstream URL, branch or tag, source commit, import date, license, and local changes for every module. Keep upstream notices and applicable license files beside imported code. Preserve tests and fixtures with their implementation during the first migration. Do not present an upstream capability as part of Agents-PC Team until the corresponding adapter and end-to-end path work in this repository.

## Local session-source findings

- DeepSeek Harness index files are in `%USERPROFILE%\.dsh\storages\session_projcache\sessions` and use `session-*.json` names. Conversation content is stored separately as zstd-compressed v4 JSONL.
- Codex rollout files are date-sharded beneath `%USERPROFILE%\.codex\sessions` and use `rollout-*.jsonl` names.
- The C++ scanner enumerates these files and records local file metadata without parsing conversation contents. It emits a path-free account/device snapshot. Remote sync and DeepSeek Harness transcript reference resolution are pending.
- The OpenCode installation at `%APPDATA%\rune-opencode.stable\opencode.sqlite` has a confirmed `search_meta` session metadata table. The Windows Qt client now reads session IDs, update timestamps, and archive status through a read-only SQLite connection. Android database paths and QSQLITE deployment remain unverified.
- The OpenCode drafts database at `%APPDATA%\ai.opencode.desktop\drafts.sqlite` has application-state and draft tables. It has not been identified as the session index source.
- WorkBuddy session metadata is in `%USERPROFILE%\.workbuddy\workbuddy.db`, table `sessions`. The Windows Qt client now reads local, non-deleted session IDs, statuses, and timestamps through a read-only SQLite connection. It does not export paths, titles, model identifiers, or prompt-related fields. Android database paths and QSQLITE deployment remain unverified.
