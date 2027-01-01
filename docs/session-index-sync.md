# Session index synchronization

## User-visible outcome

One account shows the session indexes discovered on its Windows and Android devices. Each record identifies the source application and the device that owns the local session. Opening a session stays on a device that can access its source data.

## Record and ownership

The account service stores the account ID, stable device ID, source kind, source session ID, metadata revision, source update time, and last synchronization time. Record IDs are derived from the device ID, canonical source name, and source session ID. The C++ snapshot converter currently uses this format:

```text
<device-id>/<source-name>/<source-session-id>
```

Local file paths remain in the device-local catalog. A record with the same ID from a new sync updates that record. Removed local sessions use explicit tombstones. The store retains the deleted record and emits it as an account-scoped change.

## Windows sources

| Product | Confirmed local source | Index adapter state |
| --- | --- | --- |
| DeepSeek Harness | `%USERPROFILE%\.dsh\storages\session_projcache\sessions\session-*.json` | File metadata scan implemented. Conversation content is stored separately as zstd-compressed v4 JSONL. |
| Codex | `%USERPROFILE%\.codex\sessions\**\rollout-*.jsonl` | File metadata scan implemented. Rollout content is not opened. |
| OpenCode | `%APPDATA%\rune-opencode.stable\opencode.sqlite`, `search_meta` table | The read-only SQLite adapter reads session IDs, update timestamps, and archive status. It omits `project_dir`, titles, snippets, and preview blobs. |
| WorkBuddy | `%USERPROFILE%\.workbuddy\workbuddy.db`, `sessions` table | The read-only SQLite adapter reads IDs, status, and timestamps for local, non-deleted sessions. It omits `cwd`, titles, model, and prompt-related fields. |

The local OpenCode installation also has an `ai.opencode.desktop\drafts.sqlite` database. Its observed schema contains draft and application state tables. It has not been identified as the session index source. The prior inspection of `%APPDATA%\WorkBuddy` did not find the actual WorkBuddy database under `%USERPROFILE%\.workbuddy`. WorkBuddy's database had 61 rows when inspected, including nine records with no deletion timestamp. No conversation field values were read.

## Sync Eta sessions on Android

In the Eta-based Android client, open **Settings → Agents-PC Team → Session index** and select **Sync Eta session index** after pairing. The upload sends Eta session IDs and timestamps under the `eta` source. The same account's Windows and Android clients can read the resulting index. Eta titles and conversation content stay on Android. Repeating a sync reuses the saved batch after an interrupted upload, and a later sync marks previously published sessions that were deleted on the phone.

## Import an Android workspace with the Qt client

1. Export a workspace from DeepSeek Harness Mobile and save the ZIP locally on Android.
2. In Android **会话**, choose **导入 DSH Mobile 会话索引…** and select the ZIP. Check the imported session IDs on the local cards.
3. After pairing both devices to the same account, choose **扫描并同步索引** on Android and then **更新跨设备索引** on Windows. Look for `deepseek-harness` records owned by the Android device.

Repeat the import after exporting newer sessions. The Android client reads the version 2 `manifest.json` and ZIP directory entries matching `sessions/<id>/session.v4.jsonl` or `sessions/<workspace>/<id>/session.v4.jsonl`. Both layouts also support the `.zstd` suffix. The importer leaves the conversation files in the archive and records each ID with its ZIP entry modification time.

The client atomically saves up to 20,000 distinct IDs and timestamps in its private `no_backup/dsh-session-index.json`. Repeated IDs keep the newest timestamp. A partial export preserves previously imported IDs and never triggers deletions. Android currently receives Codex, OpenCode, and WorkBuddy indexes from paired Windows devices.

## Cross-device verification

The Windows and Android clients use Qt's SQL module and QSQLITE driver. The ARM64 Debug APK from `c480c5d` ran on a Google APIs Android 14 x86-64 emulator with ARM64 translation. The native Android client paired against a temporary Windows-hosted coordination service through `adb reverse`, then displayed the Android device and a synthetic Windows device in the team roster. Refreshing the cross-device index showed the synthetic Windows device's Codex record. A read-only query of the emulator's SQLite cache confirmed the record and the account cursor at `1`.

In a later run, the native Windows client at `1664725` used **扫描并同步索引** to scan and upload four synthetic local sessions, one from each supported source. The temporary coordination service returned all four index records under the originating Windows device. The test checked that the service response excluded the fixture titles, transcripts, and local paths. A paired Android 14 emulator running the native ARM64 Debug client at `2c67217` used **更新跨设备索引** against the same account over `adb reverse`. Its session page showed four records and cursor `4`. A read-only query of the Android SQLite cache confirmed all four source identifiers, Windows device ownership, and the persisted cursor. Physical Android, Android-originated sessions, and a live Sakura tunnel remain to be verified.

In the Windows Qt test at `edfb293`, a single scan included 1,500 synthetic OpenCode sessions with long IDs and an unsupported WorkBuddy database. The service accepted two batches of 998 and 502 records. The local SQLite cache contained all 1,500 records at cursor `1500`, with an empty outbox and next device sequence `3`.

## Revision and incremental sync

The client keeps a separate SQLite cache and upload queue for each coordination service. Switching the scheme, host, or port clears the displayed remote cards. Switching back resumes that service's cursor and pending uploads. An explicit default port and an omitted default port identify the same service.

Older installations may have a queue with no recorded service address. At the first sync, check the address in **确认旧版索引所属服务**. Choose **Yes** to resume those uploads and cached records at that address, **No** to start separately and keep the old data for another address, or **Cancel** to defer the choice. A fresh installation associates the first service automatically.

The C++ client uses file size and modification time as a revision hint for Windows file indexes. SQLite sources use session update time and state, and Android imports use the ZIP entry modification time. Both use size `0`. Titles, local paths, and transcripts stay on the source device.

**扫描并同步索引** takes one local snapshot. The client finishes pending uploads for that account and device, compares the snapshot with acknowledged records, and uploads all changes before pulling account updates. **更新跨设备索引** reads the account cache and fetches changes in pages of up to 500 records. The client commits each validated page and its cursor together.

After pairing, enable **应用在前台时自动同步索引** to run the scan, upload, and pull automatically while the app is active. It checks once per minute and skips the check if a scan or sync is already running. The preference starts off and is saved separately for each service, account, and device. Automatic sync keeps the current local or cross-device view. If a previous version left a cache without a service address, use **扫描并同步索引** once to confirm where it belongs before automatic sync can use it.

The SQLite outbox stores the full set of pending changes. Each request fits both limits of 5,000 records and 1 MiB of compact UTF-8 JSON, including the request envelope. If an upload fails, retrying uses the same batch ID, device sequence, and records. A matching acknowledgement advances the sequence and saves the remaining changes in one transaction. The [client regression test](../apps/client/tests/local_sessions_tests.cpp) exercises retries with 1,500 long session IDs after the source becomes unavailable.

A partial scan can upload records it found. Only a complete scan of a source can mark its missing sessions as deleted. For example, a locked OpenCode database preserves earlier records while other sources sync. A successful scan of an empty OpenCode database can remove those records.

The service rejects a snapshot claiming another device ID and isolates reads by account. The owner issues a one-time pairing code through `POST /devices/pair-code`. A Qt client exchanges that code for its account ID, device ID, and token through `POST /devices/pair`. Deployments can also preconfigure device credentials with `AGENTS_PC_TEAM_DEVICE_CREDENTIALS`. Windows stores paired device credentials in Credential Manager. Android stores them in an app-private file protected by Android Keystore. The client scopes saved credentials to the coordination origin and restores the paired device when it starts. The owner token remains in process memory. On an Android 14 emulator, the ARM64 Debug APK from `ca69ef6` restored the original paired identity after `adb shell am force-stop`. The coordination service recorded an authenticated heartbeat for the same device ID after the new process started. The client did not request another pairing code.

## Open a local session on Windows

Open actions appear on supported local cards. Cross-device cards show the session ID, source, device, and update time.

On Windows, choose **在 Codex 中打开…** on a local Codex card to resume that session with the installed Codex CLI in a new console. The client passes the UUID from the local rollout name to `codex resume --all`. The synchronized identifier remains the rollout name. Windows testing verified that the Qt button starts the CLI with the fixture UUID and that Codex CLI 0.147.0 can reopen and show the history of that fixture.

Choose **在 OpenCode 中打开…** on a local OpenCode session to open it through the installed desktop app's `opencode://session/<id>` handler. This action is available for `ses_` entries. On Windows, the Qt button launched OpenCode with the fixture session link, and OpenCode opened that test session when given the same link in its regular profile. If the OpenCode desktop process holds the database lock, refresh after closing OpenCode to read new entries.

A Windows check with OpenCode CLI 2.6.7 reproduced a locked desktop index after a seven-second SQLite wait. The app's `GET /api/session` command still worked during that check, but it listed 104 sessions while the desktop index contained 21 of those session IDs. The coordination service retains prior OpenCode records when the SQLite scan fails. Using the CLI as a fallback under the same source would require reconciling both lists before either could safely mark missing sessions as deleted.

Choose **在 WorkBuddy 中打开…** on a local WorkBuddy card with a UUID session ID. The Qt client sends `workbuddy://chat/<id>` to the Windows URL handler. Tests checked the exact link and rejected invalid IDs. Opening the intended conversation in the installed WorkBuddy app still needs verification.

## Service routes

The index routes are `POST /session-index/sync` for ordered, idempotent device batches and `GET /session-index/changes?cursor=...&limit=...` for account-scoped pages. The service stores indexes in a dedicated SQLite database beside the coordination database. Route coverage includes account isolation, cursors, and tombstones. The Windows Qt client has also been verified against the local coordination service using device pairing.

## Implemented boundary

`scan_session_metadata` enumerates supported files without opening their contents and omits local paths from its warnings. `make_session_index_snapshot` adds the caller-provided account and device IDs and emits path-free contract records. `SessionIndexStore` validates account/device ownership, persists versioned records and tombstones, deduplicates retries, and serves account-scoped cursor pages. Use the [physical-device acceptance guide](acceptance.md#verify-genuine-session-indexes-in-both-directions) to verify genuine Windows sessions and a DeepSeek Harness Mobile export in both directions.
