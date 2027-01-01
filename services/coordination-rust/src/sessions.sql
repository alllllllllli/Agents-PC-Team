CREATE TABLE IF NOT EXISTS session_index_record (
    account_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    source TEXT NOT NULL,
    source_session_id TEXT NOT NULL,
    record_id TEXT NOT NULL,
    index_revision TEXT NOT NULL,
    index_size_bytes INTEGER NOT NULL,
    source_updated_at INTEGER NOT NULL,
    synced_at INTEGER NOT NULL,
    deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
    PRIMARY KEY (account_id, device_id, source, source_session_id)
);
CREATE TABLE IF NOT EXISTS session_index_event (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL,
    account_seq INTEGER NOT NULL,
    record_id TEXT NOT NULL,
    payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS session_index_batch (
    account_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    device_sequence INTEGER NOT NULL,
    batch_id TEXT NOT NULL,
    response_json TEXT NOT NULL,
    PRIMARY KEY (account_id, device_id, device_sequence),
    UNIQUE (account_id, device_id, batch_id)
);
CREATE TABLE IF NOT EXISTS session_index_device_cursor (
    account_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    last_sequence INTEGER NOT NULL,
    PRIMARY KEY (account_id, device_id)
);
CREATE TABLE IF NOT EXISTS session_index_account_cursor (
    account_id TEXT PRIMARY KEY,
    last_sequence INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_session_index_event_account_cursor
ON session_index_event(account_id, account_seq);
