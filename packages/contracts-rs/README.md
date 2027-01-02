# Shared Rust coordination contracts

This crate defines the shared HTTP JSON models for the Agents-PC Team coordination API. The Serde definitions cover the [team roster](src/team.rs) and the [task workflow](src/workflow.rs), including assignments, leases, evidence, reviews, events, and task plan inputs.

The [Rust service](../../services/coordination-rust/Cargo.toml) and [Tauri Rust backend](../../apps/client-tauri/src-tauri/Cargo.toml) depend on this crate directly. The [exported JSON Schema](schema/coordination.schema.json) drives the TypeScript models for Tauri, roster and worker assignment models for Eta, roster and task detail validators for Qt, and response validators and wire enums for the Bun and Node.js service. See the [architecture guide](../../docs/architecture.md#shared-coordination-contracts) for coverage by consumer.

Pairing and session indexes have separate API contracts. The service owns authorization, state transitions, and persistence.

## Update the models

Edit the Serde definitions and preserve the JSON keys, enum values, timestamp units, and optional fields expected by released clients. From the repository root, run `npm --prefix apps/client-tauri ci` once to install the frontend generator dependencies. Then regenerate the schema and bindings.

```sh
cargo run --locked --manifest-path packages/contracts-rs/Cargo.toml --features schema --example export_schema
npm --prefix apps/client-tauri run contracts:generate
node tools/generate-coordination-bindings.mjs
```

Follow the [contribution guide](../../CONTRIBUTING.md#update-coordination-contracts) to check generated files and run the wire compatibility tests.
