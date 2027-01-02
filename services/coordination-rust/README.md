# Rust coordination preview

`agents-pc-team-coordination` provides a standalone coordination process for a personal team. It uses the same HTTP endpoints as the existing service for device pairing, the roster, session indexes, and the customer-to-worker task flow. The binary includes SQLite. Building the binary requires Rust and a C compiler for SQLite. Node.js is used by the compatibility tests.

## Start a local preview

On Windows, extract the complete coordination preview ZIP and double-click `start-coordination-preview.cmd`. It starts the service at `http://127.0.0.1:13091` and prints a new owner key on every launch. Keep that window open while you use the service. The launcher uses `F:\Agents-PC-Team-rust-preview` for packages extracted to `F:` and `%LOCALAPPDATA%\Agents-PC-Team-rust-preview` elsewhere. Set `AGENTS_PC_TEAM_DATA_DIR` to use a different location. The packaged executable runs without Node.js or a Rust SDK.

To make the preview ZIP, run `tools/package-windows.ps1 -IncludeCoordinationPreview` with the [Windows build prerequisites](../../README.md#build-the-windows-qt-client) and Rust in an x64 MSVC developer terminal. Set `AGENTS_PC_TEAM_QT_ROOT` or supply `-QtRoot`. Add `-CargoOffline` if Cargo has cached the locked dependencies.

For a source-only build, use an x64 MSVC developer terminal on Windows or a C toolchain on Linux.

```powershell
cargo build --locked --release --jobs 2 --manifest-path services/coordination-rust/Cargo.toml
```

Set a fresh data directory, a separate local port, and an owner key. Pass the key to the process without putting it in the command line.

```powershell
$env:AGENTS_PC_TEAM_DATA_DIR = 'F:\Agents-PC-Team-rust-preview'
$env:AGENTS_PC_TEAM_PORT = '13091'
$env:AGENTS_PC_TEAM_BOARD_TOKEN = Read-Host 'Owner key (at least 32 ASCII characters)' -MaskInput
& ./services/coordination-rust/target/release/agents-pc-team-coordination.exe
```

In a separate client profile, connect to `http://127.0.0.1:13091` and use the owner key to issue a pairing code. Pair a worker with a separate code. See the [quick start](../../docs/quick-start.md) for the team setup and dispatch steps. The preview listens on loopback. For a remote device, route trusted HTTPS through a reverse proxy on the server host.

## Advertise the local HTTPS proxy

When the same HTTPS proxy serves both the public origin and the local network, set `AGENTS_PC_TEAM_LAN_ADDRESSES` to its comma-separated private IP addresses and `AGENTS_PC_TEAM_LAN_PORT` to its HTTPS port. Tauri and Eta first authenticate at the configured origin, then check whether an advertised address is on an active local subnet. The local proxy must present a certificate trusted by the device for the configured public hostname. Both routes must forward to the same running Rust process so the instance identifiers match.

## Import a stopped Node backup

Follow the [Node backup procedure](../../docs/connectivity.md#back-up-and-restore-the-coordination-service). Use a disposable copy of the stopped Node data. Pick a new Rust directory outside that copy, with an existing parent directory.

```powershell
& ./bin/agents-pc-team-coordination.exe migrate-node 'F:\Agents-PC-Team-node-backup' 'F:\Agents-PC-Team-rust-import'
```

Start the preview with `AGENTS_PC_TEAM_DATA_DIR` set to the imported directory and `AGENTS_PC_TEAM_OWNER_ACCOUNT_ID` set to the account printed by the importer. The importer keeps paired devices, session indexes, and the task database together. It rejects active legacy board work, active tasks requiring OpenViking, and databases with SQLite journal sidecars. Back up the new directory separately after stopping Rust.

To roll back after a rehearsal, stop Rust and restart Node with its pre-import data and original endpoint. Work written to the Rust dataset after import stays in the Rust dataset.

## Check compatibility and recovery

The JavaScript service on Bun or Node and the Rust preview share the product HTTP contract for device pairing, roster and heartbeat, session indexes, customer requests, and assigned work. Use the paired device token on device routes and the owner key on owner routes. Authentication precedes JSON decoding on protected routes. A trailing slash on a route is accepted.

Successful JSON responses contain `ok: true`. Errors contain `ok: false` and `error.code`, `error.message`, `error.detail` (nullable), and `error.retryable`. An implementation may also return a `hint`. Malformed JSON uses `400 INVALID_JSON`, invalid customer fields use `400 INVALID_FIELD`, and invalid pairing or session-index input uses `400 INVALID_INPUT`. A conflict uses HTTP 409. Refresh state before retrying a conflict, and reuse the original ID and payload when replaying a request after a lost response.

Customer history is ordered newest first. Pass the returned `next_cursor` as `cursor` to load older records, stopping at `null`. Session-index changes use the returned `cursor` and `has_more` to page forward. They contain the published index metadata, and reject session titles, text, or local paths in sync payloads. Timestamps in these responses are Unix milliseconds.

From the repository root, run the same test harness against the default Bun runtime, the Node fallback, and the Rust preview. Replace the Rust executable path if `CARGO_TARGET_DIR` is set.

```powershell
node services/coordination-rust/tests/acceptance.mjs --bun (Get-Command bun -CommandType Application).Source
node services/coordination-rust/tests/acceptance.mjs --node
node services/coordination-rust/tests/acceptance.mjs --rust services/coordination-rust/target/release/agents-pc-team-coordination.exe
```

Preview state lives in the `coordination` subdirectory of the selected data directory. Stop the process before copying the entire directory. Use one Rust process per directory. The preview refuses to start directly on a directory containing the Node task database `team.db`. Continue to use Node for the existing installation while remote-device acceptance and service supervision are in progress.
