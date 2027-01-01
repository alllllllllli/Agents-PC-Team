# Agents-PC Team

Agents-PC Team is a multi-device agent team system. A customer-facing AI receives requests and relays them to a lead agent. The lead agent plans work, delegates it to fixed team members, coordinates temporary subagents, and verifies the results. A shared team view shows ownership, device, current task, and status.

The Qt client hosts the HTML interface and handles coordination, device credentials, and local session discovery. The Eta-based Android client uses Kotlin and Jetpack Compose, with the team workspace inside Eta's native settings and navigation.

Use the [quick start](docs/quick-start.md) to pair your devices and run a task. The [contribution guide](CONTRIBUTING.md) covers verification and Git checkpoints.

## Product flow

```mermaid
flowchart LR
    Customer[Customer] --> Entry[Customer AI / entry point]
    Entry --> Lead[Lead agent]
    Lead --> Control[Team control plane]
    Control --> Mobile[Mobile and team view]
    Control --> Mesh[Task coordination]
    Mesh --> DeviceA[Fixed member on device A]
    Mesh --> DeviceB[Fixed member on device B]
    DeviceA --> ChildA[Temporary subagent]
    DeviceB --> ChildB[Temporary subagent]
    DeviceA --> Verify[Evidence and acceptance]
    DeviceB --> Verify
    Verify --> Lead
    Memory[(Shared memory)] <--> Lead
    Memory <--> DeviceA
    Memory <--> DeviceB
```

## Read the design

- [Architecture](docs/architecture.md) describes components, boundaries, and the end-to-end flow.
- [Identity and task contract](docs/identity-and-task-contract.md) defines the shared team identity and task lifecycle.
- [Source inventory](docs/source-inventory.md) maps the current upstream projects to candidate modules.
- [OpenViking task references](docs/shared-memory.md) describes task-level grants and delegation.
- [Windows and Android acceptance](docs/acceptance.md) walks through pairing, bidirectional session sync, and customer result delivery.
- [Roadmap](docs/roadmap.md) records the staged path from design to an integrated product.

## Repository shape

```text
apps/
  client/              Qt client with an HTML interface
  client-eta/          Eta-based Android client
services/
  coordination/        Task dispatch, handoff, leases, and acceptance
  coordination-rust/   Standalone coordination preview
  worker-control/      Device worker for assigned Codex and OpenCode tasks
  connectivity/        Sakura FRP administration and HTTPS endpoint probe
packages/
  contracts/           Shared agent, device, task, and event schemas
  core/                Platform-neutral C++ behavior and local session catalog
docs/
```

The client pairs devices, updates presence, and shows the live team roster and task board. The Windows client discovers session indexes from OpenCode, Codex, DeepSeek Harness, and WorkBuddy. Its durable local cache tracks uploads and downloads account-scoped changes. The coordination service supports assignment, worker execution, and evidence review. Both Codex and OpenCode have completed the worker workflow against the local coordination service using their installed CLIs. See the [roadmap](docs/roadmap.md) for the remaining Windows and Android acceptance work.

## License and acknowledgments

Agents-PC Team's original modules are available under the [MIT License](LICENSE). The [Eta-based Android client](apps/client-eta) uses [GPL-3.0](apps/client-eta/LICENSE). Imported coordination code retains the [original MIT license and copyright notice](services/coordination/LICENSE).

- [dsh-team-mesh](https://github.com/alllllllllli/dsh-team-mesh) and the dsh-team contributors provided the original coordination code imported at `7bda7160`, including task dispatch, leases, handoff, and evidence review.
- [dsh-Go](https://github.com/ccch1mneyyy/dsh-Go) and its [Sakura FRP fork branch](https://github.com/alllllllllli/dsh-Go/tree/codex/sakura-frp-relay) informed the client, device pairing, and relay design.
- [dsh-html-panel](https://github.com/alllllllllli/dsh-html-panel), [dsh-hive-lite](https://github.com/alllllllllli/dsh-hive-lite), and [Living-Dream-DSH](https://github.com/alllllllllli/Living-Dream-DSH) informed the lead console, polling workers, and remote-access setup, respectively.
- [Emil Kowalski's UI skills](https://github.com/emilkowalski/skills) informed the workspace appearance and interaction design.
- [Eta](https://github.com/Mangi-11/Eta) by Mangi-11 and the Eta contributors provides the Android app, agent runtime, and native UI. This client is based on Eta v4.0.5 (`4142c5f`).
- [Microsoft Research Freehand](https://github.com/microsoft/FreeHand) informed the minimal design of the built-in setup assistant.
- The client uses [Qt](https://www.qt.io/) for its C++ host, [Microsoft Edge WebView2](https://learn.microsoft.com/microsoft-edge/webview2/) on Windows, and [Android WebView](https://developer.android.com/reference/android/webkit/WebView) on Android. The Android client also uses [OpenSSL](https://openssl-library.org/) for HTTPS. The Windows ZIP carries the Qt and WebView2 notices under `licenses/`. The Android APK carries the Qt and OpenSSL notices under `assets/licenses/`.
- The project integrates [OpenViking](https://github.com/volcengine/OpenViking) for shared memory and [Sakura FRP](https://www.natfrp.com/) for remote connectivity.

See the [source inventory](docs/source-inventory.md) for upstream revisions and the [Qt](licenses/Qt/NOTICE.md) and [OpenSSL](licenses/OpenSSL/NOTICE.md) notices for their license and source details.

## Design principles

1. The lead agent owns planning, delegation, coordination, and acceptance.
2. Fixed agents have stable identities and belong to a team. They may run on different devices and create temporary subagents for scoped work.
3. Every task uses one shared identity, ownership, state, and evidence model across the mobile view, control plane, and execution services.
4. A device is an execution location. It does not define an agent's identity or leadership role.
5. Shared memory is accessed through a documented boundary so that agents can use consistent team context.
6. UI and service modules communicate through contracts and adapters rather than relying on each other's internal data models.

## Build the C++ client

The shared team contracts and read-only session index scanner build with MSVC and CMake.

```powershell
./tools/build-core.ps1
```

Session index synchronization sends source, device, session, and revision metadata. Titles, local paths, and transcripts stay on the source device. The service accepts paired tokens and credentials preconfigured with AGENTS_PC_TEAM_DEVICE_CREDENTIALS.

Build the client with Qt 6.12.1. The presets use the MSVC 2022 x64 kit on Windows and the Android arm64-v8a kit, NDK 27.2.12479018, and JDK 21 for Android. [Qt for Android](https://doc.qt.io/qt-6/android.html)

Windows builds download a pinned WebView2 SDK. To use an extracted local copy, pass `-DAGENTS_PC_TEAM_WEBVIEW2_SDK=F:/tools/webview2-sdk/1.0.3537.50` when configuring. Install the Evergreen WebView2 Runtime on the target Windows machine. The Android client uses the device's WebView provider. [WebView2 Runtime distribution](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution)

Run `npm run smoke` from `services/coordination` to verify local health, cross-device index synchronization, account isolation, and recovery of paired devices, task evidence, and customer replies. The smoke test uses temporary credentials and storage. The [connectivity guide](docs/connectivity.md#back-up-and-restore-the-coordination-service) covers backing up a running deployment's data after a clean shutdown.

Configure and build the Windows client and Android package with the project presets:

```powershell
$env:AGENTS_PC_TEAM_QT_ROOT = 'F:\Qt\6.12.1'
$env:AGENTS_PC_TEAM_NINJA = 'F:\tools\VS2022BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja\ninja.exe'
$env:ANDROID_SDK_ROOT = 'F:\android'
$env:ANDROID_NDK_ROOT = 'F:\android\ndk\27.2.12479018'
$cmake = 'F:\tools\cmake\4.5.2\bin\cmake.exe'

& $cmake --preset windows-debug
& $cmake --build --preset windows-debug --parallel 4
& (Join-Path (Split-Path -Parent $cmake) 'ctest.exe') --preset windows-debug

& $cmake --preset android-arm64-debug -DOPENSSL_ROOT_DIR=F:/android-openssl/ssl_3
& $cmake --build --preset android-arm64-debug --parallel 4
```

For Android, point `OPENSSL_ROOT_DIR` at the directory containing the Qt-compatible OpenSSL 3 shared libraries for your target ABI, or its parent directory with an `arm64-v8a` subdirectory. The APK packages `libcrypto_3.so` and `libssl_3.so` for Qt Network HTTPS support. Use artifact builds from a maintained OpenSSL release. [Qt OpenSSL deployment for Android](https://doc.qt.io/qt-6/android-openssl-support.html)

The preset definitions live in [CMakePresets.json](CMakePresets.json). The Android Debug APK is written to `build/android-arm64-debug/apps/client/android-build/build/outputs/apk/debug/android-build-debug.apk`. If Gradle's distribution download times out on a new machine, change the generated wrapper's `distributionUrl` to a reachable Gradle mirror and keep its `distributionSha256Sum` intact. The task page keeps the service URL in application settings and holds the read token in memory for the current process.

Use the [Android release guide](docs/android-release.md) to build, sign, and verify an ARM64 Release APK for a physical device.

## Run a local team

Start the coordination service with Node.js 22.5 or later and an owner token of at least 32 bytes. In PowerShell 7, use a masked prompt to enter the token.

```powershell
$env:AGENTS_PC_TEAM_BOARD_TOKEN = Read-Host 'Coordination owner token' -MaskInput
npm --prefix services/coordination start
```

The default endpoint is `http://127.0.0.1:13090`. Use the [connectivity guide](docs/connectivity.md) when the client and service run on different devices. In the Qt client, set the coordination address in **团队**, select **生成配对码…**, and enter the owner token. Use **配对此设备…** on each device with a fresh code. The team page can also create the lead agent and bind a fixed member to a paired device.

For command-line setup, enter the same owner token in a separate PowerShell terminal and create a one-time pairing code.

```powershell
$origin = 'http://127.0.0.1:13090'
$ownerHeaders = @{ 'x-team-token' = Read-Host 'Coordination owner token' -MaskInput }
$pairing = Invoke-RestMethod -Uri "$origin/devices/pair-code" -Method Post `
    -Headers $ownerHeaders -ContentType 'application/json' -Body '{}'
$pairing.code
```

Create one lead agent and bind a fixed member to the device running the worker. The roster response lists each paired device's ID and display name.

```powershell
(Invoke-RestMethod -Uri "$origin/team/roster" -Headers $ownerHeaders).devices
$lead = @{ agent_id = 'lead'; name = 'Lead'; role = 'lead' }
$member = @{ agent_id = 'desktop-member'; name = 'Desktop member'; role = 'member'
    parent_agent_id = 'lead'; device_id = '<paired device ID>' }
foreach ($agent in @($lead, $member)) {
    Invoke-RestMethod -Uri "$origin/team/agents/upsert" -Method Post `
        -Headers $ownerHeaders -ContentType 'application/json' -Body ($agent | ConvertTo-Json -Compress)
}
```

For a dedicated worker, exchange a fresh pairing code using `POST /devices/pair` with a JSON body containing `code`, `name`, and `platform` (for example `windows`). Set the returned `token` in the worker's process environment and use its `device_id` for the member binding.

To run a worker on a paired computer, provide these settings in its process environment and run `node services/worker-control/worker.mjs`. Add `--once` for a single poll.

| Setting | Value |
| --- | --- |
| `AGENTS_PC_TEAM_ENDPOINT` | The coordination origin, using HTTPS or HTTP on loopback |
| `AGENTS_PC_TEAM_DEVICE_TOKEN` | The paired worker's device token |
| `AGENTS_PC_TEAM_WORKER_RUNTIME` | `codex` or `opencode` |
| `AGENTS_PC_TEAM_RUNTIME_BIN` | Path to the authenticated runtime executable |
| `AGENTS_PC_TEAM_WORKSPACE` | Absolute path to the directory the runtime uses |

On Windows, an installed OpenCode desktop client can provide `opencode-cli.exe`. Point `AGENTS_PC_TEAM_RUNTIME_BIN` to that executable and use its configured model provider. See [Customer intake](docs/customer-intake.md) for submitting requests and publishing accepted results.

Codex and OpenCode workers can delegate work to [temporary subagents](docs/temporary-subagents.md) on the same device and review their evidence before submitting the parent task.

Run `tools/package-windows.ps1 -CMakeExecutable $cmake -QtRoot $env:AGENTS_PC_TEAM_QT_ROOT` to build the Windows client ZIP with its Qt dependencies. Add `-IncludeCoordinationPreview` from an x64 MSVC developer terminal to also bundle the standalone Rust service and its launcher. The existing Node coordination service and worker run from this repository.

The [Rust coordination preview](services/coordination-rust/README.md) has its own build, startup, and recovery instructions.

## Back up a Git checkpoint

Commit each independently verified change. Run `./tools/backup-git.ps1` to back up the current commit, or pass `-Revision` with a commit or tag. The script stores a full bundle beside the repository, clones into a new directory under `build`, checks the restored commit hash, and runs `git fsck --full`. Repeating the command verifies the existing bundle and leaves earlier backups in place. Use the [coordination recovery guide](docs/connectivity.md#back-up-and-restore-the-coordination-service) for runtime data.
