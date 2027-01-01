# Windows and Android acceptance

## Windows Tauri and Eta on physical devices

Record the revision and SHA-256 of each package, the Windows and Android versions, the coordination implementation, and whether the connection uses the LAN or the public tunnel.

1. Set up one HTTPS origin that Windows, Android, and any workers can reach and trust. Bun can terminate TLS with the [coordination HTTPS settings](connectivity.md#start-the-https-listener). For the Rust preview, use an HTTPS reverse proxy in front of the loopback HTTP listener on port `13091`. Probe the HTTPS endpoint from another device before pairing.
2. Install the [Windows Tauri client](../apps/client-tauri/README.md) and the [Eta APK](../apps/client-eta/docs/AGENTS_PC_TEAM.md). Check the minimum Android version and ABI of the specific APK. Verify that Eta's original chat and settings open on the phone.
3. In Windows Tauri, enter the HTTPS origin under **连接设置** and use **为设备生成配对码** with the current owner key. Generate separate codes for Tauri, Eta, and each worker. Pair Windows under **连接设置 → 配对此设备** and Eta under **Settings → Agents-PC Team**. Fully exit and reopen each app, then confirm the service sees the same device IDs and refreshed heartbeats.
4. Create a test session in one of the [supported Windows sources](session-index-sync.md#windows-sources) and select **会话索引 → 扫描并同步本机会话** in Tauri. Refresh **Session index** in Eta and verify the Windows session ID and publishing device. Create a session in Eta, select **Sync Eta session index**, and refresh **会话索引** in Tauri to verify the `eta` record and source device. Repeat the sync and check that a record appears once per publishing device. Record IDs and timestamps only.
5. Follow [the worker setup](quick-start.md#run-a-member-and-complete-a-request). Submit a deterministic request in Eta **Customer chat**. In Windows Tauri, open **客服 → 处理需求**, unlock with the current owner key, and dispatch to the named fixed member. Refresh the request after evidence arrives, review it, and relay the accepted result. Confirm Eta and Windows Tauri display the same result. Use the Tauri owner view to verify a follow-up question and [a multi-task plan with two worker devices](#verify-a-lead-plan-across-worker-devices).

Record physical runs separately from service tests that use a simulated Android device or a loopback endpoint.

### S5 Android 12L HTTP loopback result

The Eta ARM64 debug APK built from `61d2135` (SHA-256 `cade0dac3a5066dde539be8a3267b6342aa732d2089c2eb5b1dcca6bdde33785`) installed on a physical S5/H7000 running Android 12L (API 32). Eta's original chat and settings opened. The phone connected to the isolated Bun service over HTTP through ADB reverse on a WideWired wireless debugging connection. After a force-stop and cold launch, the service recorded a new heartbeat for the same device ID, and Eta still displayed the Windows test index entry.

Eta submitted a captain-mode arithmetic request. An independently paired Windows worker used the project's worker flow with a local arithmetic executor, submitted `72` as evidence, and passed review. The owner used the API to dispatch, accept, and relay the result. Eta displayed the completed request and `The result is 72.`.

This run covered a synthetic Windows index published over the service API.

### S5 Android 12L HTTPS loopback result

| Package | Revision | SHA-256 |
| --- | --- | --- |
| Windows Tauri x64 installer | `470d6f8` | `5497685aa32a4c4ff4f4dc5650d33518ca46c362b2b44dbffea0fca40d185cca` |
| Eta ARM64 TLS diagnostic APK | `7f1916c` | `ab59d52cff798c8a8c3ecd1cf0781cb3b2050b0aed0214d5ca3d14668dda27f3` |

On Windows 10 22H2 and a physical S5/H7000 running Android 12L (API 32), Tauri and Eta paired with the same isolated Bun coordination service. Both clients trusted the test CA. Tauri connected to the loopback HTTPS listener directly, and Eta reached it through ADB reverse over WideWired wireless debugging.

Eta submitted a captain-mode arithmetic request. The Windows owner dispatched it from Tauri to a separately paired Windows worker. The worker ran Codex, exited successfully, and submitted `72` as evidence. The owner accepted the evidence and relayed the result from Tauri. The S5 request showed `已完成` and `The verified result is 72.`.

The Eta app created a test chat through its normal chat screen and published its index to Bun. The `91e1654` ARM64 diagnostic APK (SHA-256 `02af82d0828fbbb5608bc1753132789d9a659c880186ed6faa675f7e63a15863`) installed over `7f1916c` on the same phone. After the update and a subsequent force-stop and cold launch, the account still showed the same Eta index. Repeated manual synchronizations reported zero updates. The service database contained one Eta record, one change, and one received batch. The first visit to the index page after updating showed one connection error. It did not recur on a subsequent cold launch and refresh, and its cause was not confirmed.

A separate disconnect test verified that the updated Eta client recovered from a dropped read and replayed a previously accepted upload after a lost response without creating another record.

### WideWired direct HTTPS probe

The S5 reached an isolated HTTPS listener bound to the Windows WideWired interface. The Android probe validated the test CA and the Windows address in the certificate, negotiated TLS 1.3, and received HTTP 200. The listener saw the S5's WideWired address as the TCP peer. ADB launched the probe on the phone, and the HTTPS connection went through the WideWired interface. The listener and test certificates were removed after the probe.

### Coordination contract checks

The same loopback acceptance suite passed against Bun 1.5.0 and the Rust preview at `3b368c3`. It covered pairing and revocation, session index paging and batch replay, task dispatch after a crash, leases, captain and swarm flows, evidence review, customer replies, and backup restoration. The Node-to-Rust migration and rollback test preserved pairing, revocation, indexes, evidence, the customer reply, and an active lease.

### Eta application traffic over WideWired

On the S5, the isolated `a7083a8` Android 12L ARM64 acceptance build paired with the Bun coordination service at its Windows WideWired HTTPS address. The app used the test CA for that address and enforced certificate validation. The service saw the S5's WideWired address as the TCP peer. The customer request returned HTTP 200, appeared as received in Eta, and remained visible after the app was restarted without another pairing operation. The member list and session index page also loaded over the direct address.

Windows Tauri opened the same request from the owner queue and dispatched it to a separately paired Windows worker. The worker executed Codex and submitted `72`. The owner accepted the evidence and sent the result from Tauri. Eta displayed the request as completed over the same WideWired HTTPS connection.

The Eta native chat screen created a session using an isolated test model endpoint. Eta published one session index, and Windows Tauri at `7d2104a` displayed it under the S5 device. Windows scanned and published a genuine local Codex session. Eta refreshed over WideWired HTTPS and displayed that session once under the Windows device. A repeated sync reported zero changes on each client. Windows retained pairing after a cold restart. Public-tunnel access remains a separate acceptance check.

### Eta automatic local route on Android 12L

The isolated ARM64 test build `d5e72ef` paired through a configured HTTPS hostname that reached the saved endpoint through ADB reverse. Authenticated discovery returned a WideWired candidate. Eta validated the original TLS hostname and coordination instance on that candidate before sending a device heartbeat and reading the customer queue directly from the S5's WideWired address.

Closing the direct listener left the configured route available. Eta read the customer queue and refreshed its heartbeat through that route. After reopening the listener and allowing a discovery interval, Eta validated the direct route again and returned to it without pairing again. Each recorded app request returned HTTP 200. The temporary ADB reverse entry was removed after the test.

On the `57d84c9` acceptance APK, the first refresh after stopping the WideWired listener sent the presence heartbeat and read the customer queue successfully through the configured HTTPS endpoint. After restoring the listener and waiting for discovery, the same paired app sent both requests through WideWired again. The temporary ADB reverse entry was removed.

### Windows automatic local route

The Tauri debug build from `52cfcc8` paired against a configured HTTPS hostname using an isolated service and a local test proxy. The application validated the same coordination instance with the original TLS hostname, switched to the WideWired address, and displayed the local route. The server recorded the roster request on that route.

The application refreshed the roster through the configured endpoint when the WideWired listener was stopped and switched back after the listener was restored. The request logs and route label matched during both transitions. This run used the debug client and an isolated network fixture.

### Windows x64 preview package

The unsigned Tauri NSIS installer was built from `b894434` (SHA-256 `416243262ea1595f1df9ed4d08fd91607ddf146661f2527741370318913e8b39`). The native HTTPS regression test verified read fallback after a gateway or malformed response, preservation of authorization errors, and a single attempt for writes. On Windows 10, the installer registered the x64 app on the F drive and launched a window with a separate WebView2 profile. Silent uninstall in update mode removed the test files and registration. The original installation files and registry entries matched their checkpoints. Earlier Tauri installers were used for the Windows and S5 acceptance runs above.

The unsigned installer from `667a1b9` (SHA-256 `0c1b4cdac69a92d7cdeaaa461ac2447b205e2ef8960de1fa7e4939c5be8558cc`) passed the same Windows 10 install, launch, and uninstall check. The installed setup assistant showed the SakuraFrp instructions for Eta. Pairing and session index checks ran separately against an isolated native test build.

### Tauri owner workflow

Native Windows tests exercised the owner customer view from `5879e89` and team management from `631af93` against separate Bun and Rust service instances. The team tests created a lead and a fixed member, showed a temporary child's parent, device, task and status, and revoked a peer and the current device. The customer tests asked for clarification, verified that an answer reached the owner, dispatched a two-device plan, and checked that accepting the first task unblocked the second. The owner sent the final reply after accepting both tasks. A separate cancellation retained the accepted evidence and stopped the pending task. The tests used isolated test credentials and multiple device identities on one Windows host. The test with two independent physical workers remains open.

### Android 12 ARM64 preview package

The Eta APK from `214d633` (SHA-256 `230a102cc0e6ef9185da42a4840fd438d8b1be94d850df847969792487837d94`) has minimum API 31 and includes only ARM64 native libraries. It uses the existing Android debug signing certificate and contains no acceptance CA or test trust configuration. On the S5 running Android 12L, the APK installed over the previous preview, opened Eta and the Agents-PC Team settings, and read an existing Codex test index through its saved pairing.

## Earlier Qt Android builds

Use the Windows Release client and Android ARM64 test APK built from the same Git checkpoint. Record the checkpoint, the SHA-256 of both packages, the two client devices, the worker runtime, and whether the endpoint is a local test service or the dedicated Sakura HTTPS deployment.

## Matched packages for checkpoint `2935da5`

| Package | SHA-256 |
| --- | --- |
| Windows x64 Release ZIP | `6cef54073c1b738803652a0f3fe2bb87d623bc7bbf7cd83f8057a476b27ac987` |
| Android ARM64 internal acceptance APK | `a8f4682335f7ea60cfac0e0382ab3731b899937519c0c96ff8c7899fbe85f4fe` |

The extracted Windows ZIP opened the native window. The Android APK passed the independent manifest, v3 signature, Qt TLS and SQLite dependency, and 16 KiB ZIP and ELF alignment checks. It includes Qt-compatible OpenSSL 3.5.10 and uses a disposable internal signing certificate.

## Physical Android loopback result

The matched ARM64 package installed cleanly and opened the native client on an S5 running Android API 32. The client paired through the Team page against a fresh coordination service using ADB loopback forwarding. After a cold relaunch, the server recorded a new heartbeat for the original device ID without a new pairing code.

The Android customer page submitted an arithmetic request. A separately paired Windows worker ran OpenCode and submitted `72` as evidence. The owner used the coordination API to assign the task, accept the evidence, and publish `The result is 72.`. The service recorded the request as completed. The Android ADB connection dropped before the final reply could be checked in the phone UI.

The physical run used a loopback coordination endpoint. The shared HTTPS endpoint, Windows client pairing and owner workflow, bidirectional indexes with a genuine DeepSeek Harness Mobile export, and the plan across two worker computers remain open acceptance items. The corresponding local logs are `build/physical-s5-2935da5/device-result.log` and `build/physical-s5-2935da5/customer-flow-result.log`.

## Prepare a private-network test endpoint

You can run the physical-device checks on a private network before the Sakura tunnel is available.

1. Put the Windows client, Android phone, and worker computers on the same private network. Pick a coordination hostname that resolves to the server on each device. Use a certificate for that hostname with a chain trusted by the Windows and Android clients and the worker runtime.
2. Follow [Start the HTTPS listener](connectivity.md#start-the-https-listener). In the same terminal, set `AGENTS_PC_TEAM_HOST` to the server's private interface address and `AGENTS_PC_TEAM_DATA_DIR` to a fresh test directory before starting coordination. If using a separate HTTPS reverse proxy, keep the coordination service on loopback and bind the proxy to the private interface.
3. Run the [endpoint probe](connectivity.md#check-a-coordination-endpoint) from another computer on the private network. Use the same HTTPS origin on all clients and workers. Record this run as private-network acceptance and repeat the public checks from mobile data once the Sakura tunnel is ready.

## Check the installation

1. Start coordination with `bun --cwd services/coordination run start` using the selected network settings. See the [local team setup](../README.md#run-a-local-team) for the owner token.
2. Launch the Windows client from the full extracted ZIP. Install the APK on the Android device. Enter the same coordination origin in **团队** on both clients.
3. From **团队**, generate a separate one-time code for each client and pair using **配对此设备…**. Refresh the team roster and verify two device entries. Close and reopen each client, then verify both devices return online with their existing identities.
4. Pair the worker running on a separate computer and give it a distinct device name. Create a lead and a fixed member bound to that worker device. Start the worker using [the setup instructions](../README.md#run-a-local-team) and confirm the roster shows it online.

## Verify genuine session indexes in both directions

1. On Windows, create a test session in Codex, OpenCode, DeepSeek Harness, or WorkBuddy. On the Android device, create a separate session in DeepSeek Harness Mobile and export its workspace to a local ZIP. Record each source and session ID.
2. On Android, open **会话**, choose **导入 DSH Mobile 会话索引…**, and select the [workspace ZIP](session-index-sync.md#import-an-android-workspace). Check that the local card shows the expected ID. The imported update time comes from the session log entry in the ZIP.
3. Choose **扫描并同步索引** in Windows **会话**, then **扫描并同步索引** on Android. After both uploads finish, choose **更新跨设备索引** on both clients.
4. Verify that Android shows the Windows session and Windows shows the Android `deepseek-harness` session. Compare the IDs, source devices, and update times with the local cards. Keep titles, paths, and transcripts out of acceptance logs.
5. Import the same ZIP again and repeat the sync. Check that the IDs remain stable and each record appears once. Restart both clients, refresh the cross-device indexes, and confirm that both records are still visible.
6. Optionally enable **应用在前台时自动同步索引** on both clients. Create or update a source session, keep both apps in the foreground, and verify that the remote device sees the index update on a subsequent sync. Confirm that the current local or remote page stays selected.

## Verify the customer workflow

1. On Android, open **客服** and choose **提交需求…**. Ask for a deterministic result, for example `Calculate 8 × 9 and report the result.`
2. On Windows, open the same request on **客服** and choose **派发此需求…**. Select the paired fixed member and its configured runtime. Confirm the task shows the intended worker device.
3. Wait for the installed worker to execute the task. In the task detail, choose **刷新设备执行状态** and inspect the submitted evidence. To check the return path, ask for a change, verify that the next execution submits updated evidence, and accept the new submission with **通过验收**.
4. In Windows **客服**, choose **转达验收结果…**. Refresh the Android customer page and verify it shows **已收到结果** with the expected result. Reopen the request on both devices and confirm it has the same task and result.

## Verify a lead plan across worker devices

1. Pair a second worker device, register its fixed member under the same lead, and [start the coordinator with both members in its runtime map](customer-intake.md#run-the-customer-service-and-lead-agents).
2. Submit a request that needs the second worker to verify a result produced by the first. If the customer assistant asks for clarification, answer from the Android customer view. Confirm that the owner view shows the tasks, their assigned devices, and the count of accepted items.
3. Check that the dependent task remains unavailable until the lead accepts the first worker's evidence. Verify that the second worker receives that evidence as input. Confirm that the Android customer gets a reply after both tasks have passed review.
4. For the recovery check, repeat with a new request. Once the plan is visible, pause the dependent worker before the first task passes review. After the first task passes, restart coordination with the same data directory and resume the dependent worker. Verify that both task IDs and the worker's pairing survive, then confirm that the Android customer receives one final reply.
5. For cancellation, use a separate request and pause the dependent worker again. After the first task passes review, choose **取消任务计划…** in the owner's customer view and confirm. Resume the dependent worker. Check that the accepted evidence is still available, the pending task cannot be claimed, and Android shows the request as canceled.

The existing [coordination smoke test](connectivity.md#back-up-and-restore-the-coordination-service) checks account isolation, device revocation, and recovery after restoring service data. The [customer workflow record](customer-intake.md#verify-locally) covers the Android emulator and Windows runs. Record the physical-device result separately, including the actual source applications that produced the Android indexes.

## Verify the public HTTPS deployment

1. Start the [dedicated SakuraFrp tunnel](connectivity.md#use-sakura-managed-https) and run the [HTTPS endpoint probe](connectivity.md#check-a-coordination-endpoint) against its public origin. Use that origin on Windows, Android, and the workers.
2. Connect Android from mobile data or another network outside the server's LAN. Repeat installation and pairing, bidirectional session index synchronization, and the customer and lead-plan workflows on the public origin.
3. Disconnect and reconnect Android, then refresh the team and customer views. Confirm the existing pairing still works, its heartbeat resumes, and the accepted tasks and customer reply are still visible. Record the public origin and results with the local run recorded separately.
