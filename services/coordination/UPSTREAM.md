# Coordination source provenance

## Imported source

- Project: `alllllllllli/dsh-team-mesh`
- Source revision: `7bda7160339a8db17c82b95d58cedb765f9c16bb`
- Version at import: `0.8.0`
- License: MIT, retained in `LICENSE`
- Imported directories: `src/`, `test/`, and `tools/sweep_once.mjs`
- Source provenance: [dsh-team-mesh](https://github.com/alllllllllli/dsh-team-mesh)

The imported HTTP board service provides task storage, lease and acknowledgement handling, idempotent operations, evidence checks, and remote-device dispatch support. The service has its original compatibility tests in `test/`.

## Product integration status

The service is runnable in this repository through the product-branded `src/agents_pc_team_service.js` entry point. A separate SQLite session-index store and `/session-index/sync` plus `/session-index/changes` routes are implemented. The product entry point accepts deployment-preconfigured device credentials through `AGENTS_PC_TEAM_DEVICE_CREDENTIALS`. There is no interactive device enrollment or pairing flow. The Qt Windows client can upload changed local index metadata through a durable idempotent outbox and keeps device credentials separate from the board token.

`npm test` runs the coordination, persistence, lease, evidence, transport, session-index store, and server tests that run independently of the DSH plugin host. The suite passed 335 tests, skipped one, and failed none on 2026-12-26. Eight focused session-index tests cover two-device aggregation, cross-account isolation, device ownership, input privacy, retry idempotency, tombstones, account-scoped cursors, legacy cursor migration, injected-auth HTTP routes, and the product service auth-integration seam. The retained plugin-host tests also validate tool registration and DSH application lifecycle. They require the host package `@deepseek-ai/dsh-tools`, which is not bundled into this independent product repository.

The source checkout was clean when imported. No changes were made to the reference checkout.
