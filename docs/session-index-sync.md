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
| OpenCode | `%APPDATA%\rune-opencode.stable\opencode.sqlite`; `search_meta` contains session IDs, update timestamps, archive status, and private metadata | Windows Qt client reads IDs, update timestamps, and archive status through a read-only SQLite connection. It omits `project_dir`, titles, snippets, and preview blobs. Android database paths and QSQLITE deployment are unverified. |
| WorkBuddy | `%USERPROFILE%\.workbuddy\workbuddy.db`; `sessions` table | Windows Qt client reads local, non-deleted session IDs, status, and timestamps through a read-only SQLite connection. It omits `cwd`, titles, model, and prompt-related fields. Android database paths and QSQLITE deployment are unverified. |

The local OpenCode installation also has an `ai.opencode.desktop\drafts.sqlite` database. Its observed schema contains draft and application state tables. It has not been identified as the session index source. The prior inspection of `%APPDATA%\WorkBuddy` did not find the actual WorkBuddy database under `%USERPROFILE%\.workbuddy`. WorkBuddy's database had 61 rows when inspected, including nine records with no deletion timestamp. No conversation field values were read.

The Windows client uses Qt's SQL module and QSQLITE driver. The ARM64 Android target compiles and its APK includes the QSQLITE plugin. Android local database paths and on-device SQLite access remain unverified.

## Revision and incremental sync

The C++ client uses source file size and last-modified time as a revision hint for file-backed indexes. SQLite-backed sources use their session update time and state as the revision, with size `0` because the source does not expose per-session index size. It does not hash conversation files. A SQLite outbox stores one pending batch per account and device, reuses its batch ID and sequence after a failure, and advances the sequence only after the matching service acknowledgement. Upload batches contain up to 5000 records. A successful full batch is followed by another local scan and upload. Successfully scanned sources are recorded separately so an unavailable source cannot cause false tombstones. A source that is present and scanned successfully with no sessions can emit tombstones for its previously synchronized sessions.

The service route accepts an injected account/device authenticator, rejects a snapshot claiming another device ID, and isolates reads by account. The product entry point can now configure registered credentials with `AGENTS_PC_TEAM_DEVICE_CREDENTIALS`. This is deployment-time preconfiguration. Interactive registration and pairing are not implemented. The Qt client accepts the service URL from coordination settings, account and device IDs, and the registered device token. It persists the endpoint and non-secret IDs while keeping the token in memory. It uploads changed local metadata and pulls account-scoped remote changes with a persisted cursor. A device-local path can be resolved only by the originating device. Remote index views can show source, device, and update time without exposing transcript content.

The implemented route surface is `POST /session-index/sync` for ordered, idempotent device batches and `GET /session-index/changes?cursor=...&limit=...` for account-scoped pages. The service stores indexes in a dedicated SQLite database beside the coordination database. Account cursors and tombstones are tested. The route tests use an injected authenticator and do not establish a production login or device pairing mechanism.

## Implemented boundary

`scan_session_metadata` enumerates supported files without opening their contents and omits local paths from its warnings. `make_session_index_snapshot` adds the caller-provided account and device IDs and emits path-free contract records. `SessionIndexStore` validates account/device ownership, persists versioned records and tombstones, deduplicates retries, and serves account-scoped cursor pages. The product entry point can authenticate preconfigured device credentials. The Windows client reads OpenCode and WorkBuddy metadata locally, converts records to the service schema, durably retries uploads, and advances its sequence after acknowledgement. The client validates each remote page and atomically stores its records, tombstones, and cursor. Android local-session discovery and interactive pairing remain pending.
