# Agents-PC Team Windows preview

This desktop preview uses Tauri 2 with React and TypeScript. It connects to the separately running [coordination service](../../services/coordination/README.md) or the [Rust coordination preview](../../services/coordination-rust/README.md). The client reads the team roster and synced session indexes and sends customer requests in captain or swarm mode.

## Build the Windows x64 installer

Open a Windows x64 MSVC developer terminal with Rust, Node.js and npm. Run these commands from `apps/client-tauri`.

```powershell
$env:CARGO_BUILD_JOBS = '2'
npm ci
npm run tauri build -- --bundles nsis -- --locked
```

Find the installer under `src-tauri/target/release/bundle/nsis/` or under your `CARGO_TARGET_DIR` if set. The installed app uses Microsoft Edge WebView2. To build only the executable, replace `--bundles nsis` with `--no-bundle`.

## Connect and pair

1. Start the coordination service. The default launcher `start-coordination.cmd` uses `http://127.0.0.1:13090`. The local Rust preview uses `http://127.0.0.1:13091`.
2. In the Qt client, use **团队 → 生成配对码…** with the service address and its current owner key to generate a one-time code.
3. In the Tauri client, open **连接设置**. Enter the service address, a device name, and the code, then select **配对设备**. Use a trusted HTTPS address for a remote service.

Windows Credential Manager saves the pairing for your Windows account. Reopening the app restores the same device identity. Choose **连接设置 → 断开连接** to clear this client's saved pairing. To revoke the device on the service, use **团队 → 撤销设备配对…** in the Qt client. Pair again with a fresh code after disconnecting or revoking the device.

Use the existing Qt client for owner administration and Windows local session scanning. The Eta-based Android client is developed separately with Eta's Kotlin and Compose UI.
