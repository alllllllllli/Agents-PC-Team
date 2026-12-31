# Windows and Android acceptance

Use the Windows Release client and Android ARM64 test APK built from the same Git checkpoint. Record the checkpoint, the two client devices, the worker runtime, and whether the endpoint is a local test service or the dedicated Sakura HTTPS deployment.

## Check the installation

1. Start coordination with `npm --prefix services/coordination start`. See the [local team setup](../README.md#run-a-local-team) for the owner token, or the [connectivity guide](connectivity.md) for a network deployment.
2. Launch the Windows client from the full extracted ZIP. Install the APK on the Android device. Enter the same coordination origin in **团队** on both clients.
3. From **团队**, generate a separate one-time code for each client and pair using **配对此设备…**. Refresh the team roster and verify two device entries. Close and reopen each client, then verify both devices return online with their existing identities.
4. Create a lead and a fixed member on the Windows worker device. Start the worker using [the setup instructions](../README.md#run-a-local-team) and confirm the roster shows it online. If the worker has its own pairing, give it a distinct name so it can be identified in the task detail.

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
5. Repeat on the public HTTPS endpoint to verify pairing, online status, and delivery outside the local test transport. Check that a reconnect resumes with the same device identities.

## Verify a lead plan across worker devices

1. Pair a second worker device, register its fixed member under the same lead, and [start the coordinator with both members in its runtime map](customer-intake.md#run-the-customer-service-and-lead-agents).
2. Submit a request that needs the second worker to verify a result produced by the first. If the customer assistant asks for clarification, answer from the Android customer view. Confirm that the owner view shows the tasks, their assigned devices, and the count of accepted items.
3. Check that the dependent task remains unavailable until the lead accepts the first worker's evidence. Verify that the second worker receives that evidence as input. Confirm that the Android customer gets a reply after both tasks have passed review.

The existing [coordination smoke test](connectivity.md#back-up-and-restore-the-coordination-service) checks account isolation, device revocation, and recovery after restoring service data. The [customer workflow record](customer-intake.md#verify-locally) covers the Android emulator and Windows runs. Record the physical-device result separately, including the actual source applications that produced the Android indexes.
