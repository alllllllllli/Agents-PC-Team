# Agents-PC Team

Agents-PC Team is a multi-device agent team system. A customer-facing AI receives requests and relays them to a lead agent. The lead agent plans work, delegates it to fixed team members, coordinates temporary subagents, and verifies the results. A shared team view shows ownership, device, current task, and status.

The repository is a new product with shared C++20 contracts and a Windows/Android client direction built around one native Qt Widgets application. Existing projects are implementation references. Code migration will keep each component's provenance, license, tests, and adapter boundary visible.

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
- [Roadmap](docs/roadmap.md) records the staged path from design to an integrated product.

## Repository shape

```text
apps/
  client/              Shared Windows and Android C++/Qt Widgets application
services/
  coordination/        Task dispatch, handoff, leases, and acceptance
packages/
  contracts/           Shared agent, device, task, and event schemas
  core/                Platform-neutral C++ behavior and local session catalog
docs/
```

The current implementation includes shared team contracts, a C++ local session catalog, account/device-owned snapshot conversion, a durable HTTP coordination service, a tested account-scoped session-index store, preconfigured device-token authentication, and a native C++ client. The Windows client reads OpenCode and WorkBuddy session metadata through read-only SQLite connections, while Codex and DeepSeek Harness indexes use the existing metadata scanner. The session page uploads durable idempotent batches and applies paged remote index changes to an account-scoped local SQLite cache. Task cards open a detail view with the acceptance criteria, dependency readiness, lease state, and evidence records from the coordination service. Device credentials are entered for the current process and are not persisted. The team roster remains local preview data because no roster endpoint exists yet. Interactive device enrollment and pairing, an Android local-session adapter, a device worker service, and product runtime adapters remain in progress. The shared Android UI target has been cross-compiled and packaged as an ARM64 debug APK, and installation on the Android emulator succeeded. Launch and runtime behavior remain unverified because the emulator's package and activity services became unavailable during the launch check.

## Design principles

1. The lead agent owns planning, delegation, coordination, and acceptance.
2. Fixed agents have stable identities and belong to a team. They may run on different devices and create temporary subagents for scoped work.
3. Every task uses one shared identity, ownership, state, and evidence model across the mobile view, control plane, and execution services.
4. A device is an execution location. It does not define an agent's identity or leadership role.
5. Shared memory is accessed through a documented boundary so that agents can use consistent team context.
6. UI and service modules communicate through contracts and adapters rather than relying on each other's internal data models.

## Build the C++ baseline

The shared team contracts and read-only session index scanner build with MSVC and CMake.

```powershell
./tools/build-core.ps1
```

The scanner currently discovers DeepSeek Harness session index JSON files and Codex rollout JSONL files. Snapshot conversion adds account and stable device identifiers, and omits local paths and transcript content. The Qt Windows client also has read-only OpenCode and WorkBuddy SQLite metadata adapters. The client uploads changed index metadata with an idempotent local outbox and downloads account-scoped pages into a local cache. The service supports account-scoped upload and paged change routes and can authenticate preconfigured device tokens using `AGENTS_PC_TEAM_DEVICE_CREDENTIALS`. Interactive pairing and Android local-session discovery are not implemented.

The client uses Qt Widgets and C++ for the shared Windows and Android UI. Qt 6.12.1 is installed at `F:\Qt\6.12.1` with the MSVC 2022 x64 and Android arm64-v8a kits. Android SDK platforms 34 and 36, NDK 27.2.12479018, and JDK 21 are installed. The Windows Debug build passes all three CTest targets. The latest coordination service run reports 339 passing tests, one skipped, and no failures. The Android ARM64 Debug APK builds and installs on the Android emulator. Launch and runtime behavior are not yet verified because its package and activity services became unavailable during the launch check. [Qt for Android](https://doc.qt.io/qt-6/android.html)

Run a local coordination-service integration check with `npm run smoke` from `services/coordination`. The smoke test starts the product service on loopback with temporary credentials and storage, checks health, synchronizes a Windows-device session index, reads it from a second device on the same account, verifies account isolation, and removes its temporary state.

Configure and build the Windows client and Android package with the project presets:

```powershell
$env:AGENTS_PC_TEAM_QT_ROOT = 'F:\Qt\6.12.1'
$env:AGENTS_PC_TEAM_NINJA = 'F:\tools\VS2022BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja\ninja.exe'
$env:ANDROID_SDK_ROOT = 'F:\android'
$env:ANDROID_NDK_ROOT = 'F:\android\ndk\27.2.12479018'
$cmake = 'F:\tools\cmake\4.5.2\bin\cmake.exe'

& $cmake --preset windows-debug
& $cmake --build --preset windows-debug --parallel 4
& $cmake --test-preset windows-debug

& $cmake --preset android-arm64-debug
& $cmake --build --preset android-arm64-debug --parallel 4
```

The preset definitions live in [CMakePresets.json](CMakePresets.json). The Android Debug APK is written to `build/android-arm64-debug/apps/client/android-build/build/outputs/apk/debug/android-build-debug.apk`. If Gradle's distribution download times out on a new machine, change the generated wrapper's `distributionUrl` to a reachable Gradle mirror and keep its `distributionSha256Sum` intact. The task page keeps the service URL in application settings and holds the read token in memory for the current process.
