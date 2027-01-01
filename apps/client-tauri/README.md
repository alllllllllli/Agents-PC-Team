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
2. In the Tauri client, open **连接设置** and enter the service address. In **为设备生成配对码**, enter the owner key shown when that service started and select **生成配对码**. The code is valid for ten minutes and one pairing. The owner key is cleared from the form on submission.
3. Enter the code in **配对此设备** with the Windows device name, or open **Settings → Agents-PC Team** in Eta and pair with the same coordination service. Use a trusted HTTPS address reachable from the device you are pairing.

Windows Credential Manager saves the pairing for your Windows account. Reopening the app restores the same device identity. Choose **连接设置 → 断开连接** to clear this client's saved pairing. To revoke the device on the service, use **团队 → 撤销设备配对…** in the Qt client. Pair again with a fresh code after disconnecting or revoking the device.

Use the existing Qt client for owner administration and Windows local session scanning. The Eta-based Android client is developed separately with Eta's Kotlin and Compose UI.
