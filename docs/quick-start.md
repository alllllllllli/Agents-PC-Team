# Quick start

Start a personal team on a Windows PC, then pair your Android client to the same coordination service. You can use either client to see the roster and session indexes and send requests to the team. The coordinator and device worker run as separate processes from the repository.

The Windows Tauri client places navigation in a sidebar on wide windows and along the bottom on narrow screens. In Qt, set the appearance under **设置 → 外观**. The Android team workspace opens from **设置 → Agents-PC Team** and follows Eta's appearance settings.

In the Windows clients, open **客服 → 配置助手** for the built-in setup guide. It opens automatically on an unpaired device and works without a model account. Use it to check the coordination service, open pairing, configure your team roster, and find the session index. Enter your owner key and one-time pairing codes in connection settings. For a public connection through Sakura FRP, see the [Sakura FRP setup](connectivity.md).

## Start the service and pair Windows

1. On the PC with the repository, install Bun 1.5.0 or later and make `bun` available on `PATH`.
2. Double-click `start-coordination.cmd` in the repository root and leave the window open while the service runs. The launcher generates a new owner token on every run and prints it in the window for pairing and team administration. Existing device pairings continue to work when the service restarts with the same data directory. On a checkout on `F:`, the launcher defaults to `F:\Agents-PC-Team-data`. For an existing deployment, set `AGENTS_PC_TEAM_DATA_DIR` to its current data directory before launching.

   To use a fixed owner token, start the service directly from the repository root in PowerShell 7. Enter a token of at least 32 bytes.

   ```powershell
   $env:AGENTS_PC_TEAM_BOARD_TOKEN = Read-Host 'Coordination owner token' -MaskInput
   bun --cwd services/coordination run start
   ```

   To use Node.js 22.5 or later, run `start-coordination.cmd -Node`.

3. Install the Microsoft Edge WebView2 Runtime if the PC does not have it. Run the Windows x64 Tauri installer from the [preview packages](https://github.com/alllllllllli/Agents-PC-Team/releases) and open **Agents-PC Team Preview**. If you use the Qt ZIP, extract the full ZIP and open `bin/agents_pc_team_client.exe`.
4. In Tauri **连接设置**, enter `http://127.0.0.1:13090`. Under **为设备生成配对码**, enter the owner token and generate a code. Under **配对此设备**, enter the device name and that code. Open **团队** and refresh to check that Windows appears. In Qt, the same pairing controls are in **团队**.

## Pair Android and sync indexes

1. Set up a trusted [HTTPS endpoint for coordination](connectivity.md) before connecting the phone. Enter the new address in Windows **连接设置**, generate a fresh pairing code, and pair Windows to the new origin. Generate a separate code for Android.
2. Install the [Eta Android 12 preview APK](../apps/client-eta/docs/AGENTS_PC_TEAM.md) on an ARM64 device running Android 12 or later. In Eta, open **设置 → Agents-PC Team** and enter the HTTPS address, device name, and Android pairing code.
3. In Tauri **会话索引**, choose **扫描并同步本机会话** to publish indexes from Codex, OpenCode, DeepSeek Harness, and WorkBuddy. In Eta, open **会话索引** and choose **刷新** to see the Windows entries. Choose **同步 Eta 会话索引**, then refresh the Windows index to see Eta entries. See [source support and data that syncs](session-index-sync.md).

## Run a member and complete a request

1. Create a lead in the Qt client's **团队** page using **添加团队成员…**. Pair the device-worker process using a separate code, then use **添加团队成员…** again to bind a fixed member to that worker device. Start a Codex or OpenCode worker using the [worker setup](../README.md#run-a-local-team).
2. In Eta's **客服对话**, send a request for a result the lead can verify, such as `Calculate 8 × 9 and report the result.` Use the **蜂群模式** switch to choose between captain and swarm modes. In Tauri, open **客服 → 处理需求**, unlock with the current owner token, open the request, and select a member and runtime under **派发任务**.
3. When the evidence arrives, choose **刷新需求**. Inspect the evidence and choose **通过验收**. Enter the reply and select **转达验收结果**. Refresh **客服对话** in Eta and open the request to see the reply.

To run the customer and lead workflow continuously with Codex or OpenCode, set up the [automated coordinator](customer-intake.md#run-the-customer-service-and-lead-agents). Use the [acceptance guide](acceptance.md) to check both devices after deploying or upgrading the service.
