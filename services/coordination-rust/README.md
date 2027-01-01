# Rust coordination preview

`agents-pc-team-coordination` provides a standalone coordination process for a personal team. It uses the same HTTP endpoints as the existing service for device pairing, the roster, session indexes, and the customer-to-worker task flow. The binary includes SQLite. Building the binary requires Rust and a C compiler for SQLite. Node.js is used by the compatibility tests.

## Start a local preview

On Windows, extract the complete coordination preview ZIP and double-click `start-coordination-preview.cmd`. It starts the service at `http://127.0.0.1:13091` and prints a new owner key on every launch. Keep that window open while you use the service. The launcher uses `F:\Agents-PC-Team-rust-preview` for packages extracted to `F:` and `%LOCALAPPDATA%\Agents-PC-Team-rust-preview` elsewhere. Set `AGENTS_PC_TEAM_DATA_DIR` to use a different location. The packaged executable runs without Node.js or a Rust SDK.

To make the preview ZIP, run `tools/package-windows.ps1 -IncludeCoordinationPreview` with the [Windows build prerequisites](../../README.md#build-the-c-client) and Rust in an x64 MSVC developer terminal. Set `AGENTS_PC_TEAM_QT_ROOT` or supply `-QtRoot`. Add `-CargoOffline` if Cargo has cached the locked dependencies.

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

## Check compatibility and recovery

From the repository root, run the same test harness against Node and Rust. Replace the executable path if `CARGO_TARGET_DIR` is set.

```powershell
node services/coordination-rust/tests/acceptance.mjs --node
node services/coordination-rust/tests/acceptance.mjs --rust services/coordination-rust/target/release/agents-pc-team-coordination.exe
```

Preview state lives in the `coordination` subdirectory of the selected data directory. Stop the process before copying the entire directory. Use one Rust process per directory. The preview refuses a directory containing the Node task database `team.db`. Keep Node running for general use until the Rust migration and remaining features are verified. Existing task and evidence migration, built-in TLS and LAN discovery, and installation as an automatically restarted service are outside this preview.
