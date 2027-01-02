# Contributing to Agents-PC Team

Use a Git checkpoint you can build and test. The [architecture guide](docs/architecture.md) explains how the Windows and Android clients, coordination services, device workers, and shared contracts fit together. When adapting a previous implementation, record its provenance and applicable license in the relevant module.

## Check your change

- For Windows client and C++ contract changes, use the [Windows Qt preset](README.md#build-the-windows-qt-client) and run `ctest --preset windows-debug` after building.
- For service, worker, and shared service contract changes, run `npm --prefix services/coordination test`. Run `npm --prefix services/coordination run smoke` for changes that affect pairing, cross-device indexes, or service-data recovery.
- For Sakura FRP and HTTPS probe changes, run `npm --prefix services/connectivity test`.
- For Windows Tauri or Android Eta changes, use the [Tauri build guide](apps/client-tauri/README.md) or the [Eta build guide](apps/client-eta/docs/AGENTS_PC_TEAM.md) and verify the affected client flow. For changes that cross the client and service, start with the [Windows and Android acceptance guide](docs/acceptance.md).

Commit each verified change with its purpose in the commit message. In a shared worktree, select the paths that belong to your change, and review `git diff --cached` before committing. Run `./tools/backup-git.ps1 -Revision <commit>` at the verified checkpoint. The script creates or verifies a full bundle beside the repository and restores an independent checkout for a Git integrity check. Service runtime data has its own [backup procedure](docs/connectivity.md#back-up-and-restore-the-coordination-service).

## Update coordination contracts

Edit the Serde types under `packages/contracts-rs/src/` and check compatibility with the [coordination wire contract](docs/identity-and-task-contract.md). From the repository root, install the Tauri frontend dependencies with `npm --prefix apps/client-tauri ci`, then regenerate the schema and bindings in order.

```sh
cargo run --locked --manifest-path packages/contracts-rs/Cargo.toml --features schema --example export_schema
npm --prefix apps/client-tauri run contracts:generate
node tools/generate-coordination-bindings.mjs
```

Commit the generated JSON Schema, TypeScript types, Qt validators, Eta Kotlin models, and JavaScript service bindings with the Rust change. Check all three generation steps and run the wire compatibility tests before publishing. If an enum changes, update any service state transitions and SQLite constraints that use it in the same change.

```sh
cargo test --locked --manifest-path packages/contracts-rs/Cargo.toml --features schema
cargo run --locked --manifest-path packages/contracts-rs/Cargo.toml --features schema --example export_schema -- --check
npm --prefix apps/client-tauri run contracts:check
node tools/generate-coordination-bindings.mjs --check
```
