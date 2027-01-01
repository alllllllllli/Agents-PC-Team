# Quick start

Start a personal team on a Windows PC, then pair your Android client to the same coordination service. You can use either client to see the roster and session indexes and send requests to the team. The coordinator and device worker run as separate processes from the repository.

The client places navigation in a sidebar on wide windows and along the bottom on narrow screens. Set the appearance for each device under **设置 → 外观**.

On Windows and Android, open **客服 → 配置助手** for the built-in setup guide. It opens automatically on an unpaired device and works without a model account. Use it to check the coordination service, open pairing, configure your team roster, and find the session index. Enter your owner key and one-time pairing codes in the setup dialogs.

## Start the service and pair Windows

1. On the PC with the repository, install Node.js 22.5 or later.
2. Double-click `start-coordination.cmd` in the repository root and leave the window open while the service runs. The launcher generates a new owner token on every run and prints it in the window for pairing and team administration. Existing device pairings continue to work when the service restarts with the same data directory. On a checkout on `F:`, the launcher defaults to `F:\Agents-PC-Team-data`. For an existing deployment, set `AGENTS_PC_TEAM_DATA_DIR` to its current data directory before launching.

   To use a fixed owner token, start the service directly from the repository root in PowerShell 7. Enter a token of at least 32 bytes.

   ```powershell
   $env:AGENTS_PC_TEAM_BOARD_TOKEN = Read-Host 'Coordination owner token' -MaskInput
   npm --prefix services/coordination start
   ```

3. Install the Microsoft Edge WebView2 Runtime if the PC does not have it. Extract the entire Windows Release ZIP and open `bin/agents_pc_team_client.exe`. See the [client build instructions](../README.md#build-the-c-client).
4. In **团队**, enter `http://127.0.0.1:13090`. Choose **生成配对码…**, enter the owner token, and use the resulting code in **配对此设备…**. Select **刷新团队** and check that your Windows device appears.

## Pair Android and sync indexes

1. Set up an [HTTPS endpoint for coordination](connectivity.md) before connecting the phone. Enter the new address in Windows **团队**, generate a fresh pairing code, and pair Windows to the new origin. Generate a separate code for Android.
2. Install the ARM64 APK on your Android device. For a development APK, connect the device with USB debugging enabled and run `adb install -r <path-to-apk>` from a terminal with Android platform-tools available. In **团队**, set the HTTPS address and choose **配对此设备…** with the Android pairing code.
3. In Windows **会话**, choose **扫描并同步索引**. The scanner looks for local session indexes from Codex, OpenCode, DeepSeek Harness, and WorkBuddy. In Android **会话**, choose **更新跨设备索引** and check that the uploaded sessions show the Windows device as their source. See [source support and data that syncs](session-index-sync.md).

## Run a member and complete a request

1. Create a lead in Windows **团队** using **添加团队成员…**. Pair the device-worker process using a separate code, then use **添加团队成员…** again to bind a fixed member to that worker device. Start a Codex or OpenCode worker using the [worker setup](../README.md#run-a-local-team).
2. In Android **客服**, select **提交需求…** and ask for a result the lead can verify, such as `Calculate 8 × 9 and report the result.` In Windows **客服**, choose **派发此需求…** and select the member and its runtime.
3. Open the task in Windows and choose **刷新设备执行状态** if the worker submission has arrived since opening the task. Inspect the evidence and use **通过验收**. In Windows **客服**, choose **转达验收结果…**. Refresh Android **客服** to see the result.

To run the customer and lead workflow continuously with Codex or OpenCode, set up the [automated coordinator](customer-intake.md#run-the-customer-service-and-lead-agents). Use the [acceptance guide](acceptance.md) to check both devices after deploying or upgrading the service.
