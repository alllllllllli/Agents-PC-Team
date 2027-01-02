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

### Update the coordination types

The team roster and task workflow types come from the [shared Rust contract](../../packages/contracts-rs). After updating the exported JSON Schema, run `npm run contracts:generate` from `apps/client-tauri` and commit the generated TypeScript with the schema change. `npm run build` checks that the generated types match the schema.

## Connect and pair

1. Start the coordination service. The default launcher `start-coordination.cmd` uses `http://127.0.0.1:13090`. The local Rust preview uses `http://127.0.0.1:13091`.
2. The Tauri setup assistant opens on first launch. Open **连接设置** and enter the service address. In **为设备生成配对码**, enter the owner key shown when that service started and select **生成配对码**. The code is valid for ten minutes and one pairing. The owner key is cleared from the form on submission.
3. Enter the code in **配对此设备** with the Windows device name, or open **Settings → Agents-PC Team** in Eta and pair with the same coordination service. Use a trusted HTTPS address reachable from the device you are pairing.

Windows Credential Manager saves the pairing for your Windows account. Reopening the app restores the same device identity. Choose **连接设置 → 断开连接** to clear this client's saved pairing. To revoke a device on the service, use **团队 → 管理团队 → 撤销配对**, enter the owner key, and confirm. Pair again with a fresh code after disconnecting or revoking the device.

In **管理团队**, create a lead, then select the lead to add fixed members and bind them to paired devices. The team tree displays the hierarchy, current task, and device status.

When the saved address uses an HTTPS hostname, the client checks for an advertised coordination address on an active local subnet. It switches after validating the TLS hostname and the coordination instance. **团队** shows the route used to load its roster. If the local route drops, reads can continue through the saved address. Check the latest service state before resubmitting a write that lost its connection. Session uploads resume from the same saved batch.

### Verify the LAN transport

From the same MSVC terminal, build the frontend with `npm run build`, then pass a temporary self-signed certificate and PEM key for `team.example.test` to the fixture. The certificate needs a DNS SAN of `team.example.test`. The fixture runs both listeners on loopback and trusts the certificate inside its own Rust test client.

```powershell
node tests/lan-route.mjs <certificate.pem> <key.pem>
```

## Handle a customer request

After pairing, open **客服 → 处理需求** and enter the current owner key. The key stays in memory while this view is open. Choose **锁定** or leave the view to clear it.

1. Open a request and review any previous clarification and its answer. Choose a paired fixed member and the runtime available on that member's device. Enter the task title and acceptance criteria, then select **派发任务**.
2. When the worker submits evidence, select **刷新需求**. Review the evidence and select **通过验收** or **退回修改**. An optional note tells the worker what to change.
3. Enter a reply in **给需求方的回复** and select **转达验收结果**. Paired devices can read the result in the original customer conversation.

Choose **发送追问** to request more detail before dispatch. For work split across devices, choose **多任务计划**, assign tasks to workers on different devices, and set any dependencies. Review each task as evidence arrives. Relay the result after all tasks pass review, or use **取消任务计划** to stop the pending work and keep accepted evidence.

## Sync Windows sessions

After pairing, open **会话索引** and select **扫描并同步本机会话**. The client scans the local indexes for [Codex, OpenCode, DeepSeek Harness and WorkBuddy](../../docs/session-index-sync.md#windows-sources) and publishes IDs, timestamps, and revision metadata. Session titles, transcripts, and local paths remain on Windows. An interrupted upload resumes when you select the same action again. If a source cannot be read completely, the client preserves that source's previously published sessions.

**刷新** retrieves shared indexes, including Eta sessions. Choose **继续加载** if the account has more history to retrieve.
