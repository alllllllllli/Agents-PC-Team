# Agents-PC Team Windows preview

This desktop preview uses Tauri 2 with a React and TypeScript interface. It connects to the separately running [Rust coordination service](../../services/coordination-rust/README.md). The WebView invokes specific Rust commands, and device credentials stay in the native process. Pairing in the preview lasts until the client exits.

Use a Windows x64 MSVC developer terminal with Rust, Node.js and npm. From this folder, install the locked frontend dependencies and build the Windows executable. The executable uses the installed WebView2 runtime.

```powershell
$env:CARGO_BUILD_JOBS = '2'
npm ci
npm run tauri build -- --no-bundle -- --locked
```

Start the coordination preview and use a one-time pairing code issued by the team owner. Enter the HTTPS server origin or the loopback address shown in the service window. The client can view the roster, read session indexes, and send customer requests in captain or swarm mode.

Use the existing Qt client for owner administration and Windows local session scanning. The Eta-based Android client is developed separately with Eta's Kotlin and Compose UI.
