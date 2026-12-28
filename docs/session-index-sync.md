# Session index synchronization

## User-visible outcome

One account shows the session indexes discovered on its Windows and Android devices. Each record identifies the source application and the device that owns the local session. Opening a session stays on a device that can access its source data.

## Record and ownership

The account service stores the account ID, stable device ID, source kind, source session ID, metadata revision, source update time, and last synchronization time. Record IDs are derived from the device ID, canonical source name, and source session ID. The C++ snapshot converter currently uses this format:

```text
<device-id>/<source-name>/<source-session-id>
```

Local file paths remain in the device-local catalog. A record with the same ID from a new sync updates that record. Removed local sessions use explicit tombstones. The store retains the deleted record and emits it as an account-scoped change.

## Current source evidence

| Product | Confirmed local source | Index adapter state |
| --- | --- | --- |
| DeepSeek Harness | `%USERPROFILE%\.dsh\storages\session_projcache\sessions\session-*.json` | File metadata scan implemented. Conversation content is stored separately as zstd-compressed v4 JSONL. |
| Codex | `%USERPROFILE%\.codex\sessions\**\rollout-*.jsonl` | File metadata scan implemented. Rollout content is not opened. |
| OpenCode | `%APPDATA%\rune-opencode.stable\opencode.sqlite`; `search_meta` contains session IDs, update timestamps, archive status, and private metadata | Windows Qt client reads IDs, update timestamps, and archive status through a read-only SQLite connection. It omits `project_dir`, titles, snippets, and preview blobs. Android source access remains to be verified. |
| WorkBuddy | `%USERPROFILE%\.workbuddy\workbuddy.db`; `sessions` table | Windows Qt client reads local, non-deleted session IDs, status, and timestamps through a read-only SQLite connection. It omits `cwd`, titles, model, and prompt-related fields. Android source access remains to be verified. |

The local OpenCode installation also has an `ai.opencode.desktop\drafts.sqlite` database. Its observed schema contains draft and application state tables. It has not been identified as the session index source. The prior inspection of `%APPDATA%\WorkBuddy` did not find the actual WorkBuddy database under `%USERPROFILE%\.workbuddy`. WorkBuddy's database had 61 rows when inspected, including nine records with no deletion timestamp. No conversation field values were read.

The Windows and Android clients use Qt's SQL module and QSQLITE driver. The ARM64 Debug APK from `c480c5d` ran on a Google APIs Android 14 x86-64 emulator with ARM64 translation. The native Android client paired against a temporary Windows-hosted coordination service through `adb reverse`, then displayed the Android device and a synthetic Windows device in the team roster. Refreshing the cross-device index showed the synthetic Windows device's Codex record. A read-only query of the emulator's SQLite cache confirmed the record and the account cursor at `1`.

In a later run, the native Windows client at `1664725` used **扫描并同步索引** to scan and upload four synthetic local sessions, one from each supported source. The temporary coordination service returned all four index records under the originating Windows device. The test checked that the service response excluded the fixture titles, transcripts, and local paths. A paired Android 14 emulator running the native ARM64 Debug client at `2c67217` used **更新跨设备索引** against the same account over `adb reverse`. Its session page showed four records and cursor `4`. A read-only query of the Android SQLite cache confirmed all four source identifiers, Windows device ownership, and the persisted cursor. Physical Android, Android-originated sessions, and a live Sakura tunnel remain to be verified.

## Revision and incremental sync

The C++ client uses source file size and last-modified time as a revision hint for file-backed indexes. SQLite-backed sources use their session update time and state as the revision, with size `0` because the source does not expose per-session index size. It does not hash conversation files. A SQLite outbox stores one pending batch per account and device, reuses its batch ID and sequence after a failure, and advances the sequence only after the matching service acknowledgement. Upload batches contain up to 5000 records. A successful full batch is followed by another local scan and upload. Successfully scanned sources are recorded separately so an unavailable source cannot cause false tombstones. A source that is present and scanned successfully with no sessions can emit tombstones for its previously synchronized sessions.

The service rejects a snapshot claiming another device ID and isolates reads by account. The owner issues a one-time pairing code through `POST /devices/pair-code`. A Qt client exchanges that code for its account ID, device ID, and token through `POST /devices/pair`. Deployments can also preconfigure device credentials with `AGENTS_PC_TEAM_DEVICE_CREDENTIALS`. Windows stores paired device credentials in Credential Manager. Android stores them in an app-private file protected by Android Keystore. The client scopes saved credentials to the coordination origin and restores the paired device when it starts. The owner token remains in process memory. On an Android 14 emulator, the ARM64 Debug APK from `ca69ef6` restored the original paired identity after `adb shell am force-stop`. The coordination service recorded an authenticated heartbeat for the same device ID after the new process started. The client did not request another pairing code.

The client uploads changed local metadata and pulls account-scoped remote changes with a persisted cursor. A device-local path can be resolved only by the originating device. Remote index views show source, device, and update time without exposing transcript content.

On Windows, choose **在 Codex 中打开…** on a local Codex card to resume that session with the installed Codex CLI in a new console. The client passes the UUID from the local rollout name to `codex resume --all`. The synchronized identifier remains the rollout name. Windows testing verified that the Qt button starts the CLI with the fixture UUID and that Codex CLI 0.147.0 can reopen and show the history of that fixture.

Choose **在 OpenCode 中打开…** on a local OpenCode session to open it through the installed desktop app's `opencode://session/<id>` handler. This action is available for `ses_` entries. On Windows, the Qt button launched OpenCode with the fixture session link, and OpenCode opened that test session when given the same link in its regular profile. OpenCode drafts and the other sources remain available for index browsing. If the OpenCode desktop process holds the database lock, refresh after closing OpenCode to read new entries.

A Windows check with OpenCode CLI 2.6.7 reproduced a locked desktop index after a seven-second SQLite wait. The app's `GET /api/session` command still worked during that check, but it listed 104 sessions while the desktop index contained 21 of those session IDs. The coordination service retains prior OpenCode records when the SQLite scan fails. Using the CLI as a fallback under the same source would require reconciling both lists before either could safely mark missing sessions as deleted.

The index routes are `POST /session-index/sync` for ordered, idempotent device batches and `GET /session-index/changes?cursor=...&limit=...` for account-scoped pages. The service stores indexes in a dedicated SQLite database beside the coordination database. Route coverage includes account isolation, cursors, and tombstones. The Windows Qt client has also been verified against the local coordination service using device pairing.

## Implemented boundary

`scan_session_metadata` enumerates supported files without opening their contents and omits local paths from its warnings. `make_session_index_snapshot` adds the caller-provided account and device IDs and emits path-free contract records. `SessionIndexStore` validates account/device ownership, persists versioned records and tombstones, deduplicates retries, and serves account-scoped cursor pages. The Windows client reads OpenCode and WorkBuddy metadata locally, converts records to the service schema, durably retries uploads, and advances its sequence after acknowledgement. The client validates each remote page and atomically stores its records, tombstones, and cursor. Android local-session discovery and bidirectional sync with a physical Android device remain pending.
