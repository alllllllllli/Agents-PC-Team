#include "local_sessions.hpp"
#include "session_index_sync.hpp"

#include <QCoreApplication>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSet>
#include <QDir>
#include <QFileInfo>
#include <QSqlDatabase>
#include <QSqlQuery>
#include <QTemporaryDir>
#include <QVariant>

#include <algorithm>
#include <stdexcept>
#include <string>
#include <iostream>

namespace {

void require(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}

#ifdef Q_OS_WIN
void test_codex_resume_requires_a_local_rollout_id() {
    LocalSessionSummary session;
    session.source = "codex";
    session.session_id = "rollout-2026-12-28T10-00-00-01945678-1234-7567-8123-123456789abc";
    require(local_codex_resume_id(session) == "01945678-1234-7567-8123-123456789abc",
            "Codex should resume by UUID while retaining the original rollout identifier");

    session.source = "OpenCode";
    require(local_codex_resume_id(session).isEmpty(), "Other providers must not launch Codex");
    session.source = "codex";
    session.session_id += " --last";
    require(local_codex_resume_id(session).isEmpty(), "A malformed rollout name must not become a CLI argument");
}

void test_opencode_link_requires_a_session_id() {
    LocalSessionSummary session;
    session.source = "OpenCode";
    session.session_id = "ses_fx0003aaaaaaaaaaaaaaaaaa";
    require(local_desktop_session_url(session).toString() == "opencode://session/ses_fx0003aaaaaaaaaaaaaaaaaa",
            "OpenCode should open the exact session in the desktop app");

    session.source = "WorkBuddy";
    require(local_desktop_session_url(session).isEmpty(), "Other providers must not open OpenCode");
    session.source = "OpenCode";
    session.session_id = "draft_01945678-1234-7567-8123-123456789abc";
    require(local_desktop_session_url(session).isEmpty(), "OpenCode drafts must not become session links");
    session.session_id = "ses_example?directory=elsewhere";
    require(local_desktop_session_url(session).isEmpty(), "An ID must not add URL parameters");
}

void test_workbuddy_link_requires_a_local_session_uuid() {
    LocalSessionSummary session;
    session.source = "WorkBuddy";
    session.session_id = "01945678-1234-7567-8123-123456789abc";
    require(local_desktop_session_url(session).toString() == "workbuddy://chat/01945678-1234-7567-8123-123456789abc",
            "WorkBuddy should open the exact local chat");

    session.source = "OpenCode";
    require(local_desktop_session_url(session).isEmpty(), "Other providers must not open WorkBuddy");
    session.source = "WorkBuddy";
    const auto uuid = session.session_id;
    for (const auto* suffix : {"?query=1", "/other", "#next", "%2Fother", "\n"}) {
        session.session_id = uuid + suffix;
        require(local_desktop_session_url(session).isEmpty(), "Only an unmodified UUID may be opened");
    }
}
#endif

void create_opencode_database(const QString& path) {
    auto database = QSqlDatabase::addDatabase("QSQLITE", "local-session-test-opencode");
    database.setDatabaseName(path);
    require(database.open(), "OpenCode test database should open");
    {
        QSqlQuery query(database);
        require(query.exec(
            "CREATE TABLE search_meta (session_id TEXT, updated_ms INTEGER, archived INTEGER, "
            "title TEXT, project_dir TEXT, snippet_zstd BLOB)"), "OpenCode test schema should be created");
        require(query.exec(
            "INSERT INTO search_meta VALUES "
            "('oc-active', 1700000000000, 0, 'private title', 'private path', X'01'), "
            "('oc-archived', 1700000001000, 1, 'another private title', 'another path', X'02')"),
            "OpenCode test rows should be inserted");
    }
    database.close();
    database = QSqlDatabase();
    QSqlDatabase::removeDatabase("local-session-test-opencode");
}

void create_workbuddy_database(const QString& path) {
    auto database = QSqlDatabase::addDatabase("QSQLITE", "local-session-test-workbuddy");
    database.setDatabaseName(path);
    require(database.open(), "WorkBuddy test database should open");
    {
        QSqlQuery query(database);
        require(query.exec(
            "CREATE TABLE sessions (id TEXT, status TEXT, created_at INTEGER, updated_at INTEGER, "
            "last_activity_at INTEGER, deleted_at INTEGER, transport TEXT, title TEXT, cwd TEXT)"),
            "WorkBuddy test schema should be created");
        require(query.exec(
            "INSERT INTO sessions VALUES "
            "('wb-local', 'active', 100, 200, 300, NULL, 'local', 'private title', 'private cwd'), "
            "('wb-deleted', 'completed', 100, 400, 500, 600, 'local', 'deleted title', 'deleted cwd'), "
            "('wb-cloud', 'completed', 100, 700, 800, NULL, 'cloud', 'cloud title', 'cloud cwd')"),
            "WorkBuddy test rows should be inserted");
    }
    database.close();
    database = QSqlDatabase();
    QSqlDatabase::removeDatabase("local-session-test-workbuddy");
}

QJsonObject remote_record(
    const QString& account_id,
    const QString& device_id,
    const QString& source_session_id,
    const QString& revision,
    bool deleted = false,
    const QString& source = QStringLiteral("codex")) {
    return {
        {"id", device_id + "/" + source + "/" + source_session_id},
        {"account_id", account_id},
        {"device_id", device_id},
        {"source", source},
        {"source_session_id", source_session_id},
        {"index_revision", revision},
        {"index_size_bytes", 32},
        {"source_updated_at", 1700000000000LL},
        {"deleted", deleted},
    };
}

QJsonObject remote_change(quint64 cursor, const QJsonObject& record) {
    return {{"cursor", static_cast<double>(cursor)}, {"record", record}};
}

void test_sources_are_read_metadata_only_and_workbuddy_filters_remote_or_deleted_rows() {
    QTemporaryDir profile;
    require(profile.isValid(), "Temporary profile should be available");
    const auto app_data = QDir(profile.path()).filePath("appdata");
    const auto user_profile = QDir(profile.path()).filePath("profile");
    require(QDir().mkpath(QDir(app_data).filePath("rune-opencode.stable")),
            "OpenCode fixture directory should be created");
    require(QDir().mkpath(QDir(user_profile).filePath(".workbuddy")),
            "WorkBuddy fixture directory should be created");

    create_opencode_database(QDir(app_data).filePath("rune-opencode.stable/opencode.sqlite"));
    create_workbuddy_database(QDir(user_profile).filePath(".workbuddy/workbuddy.db"));
    qputenv("APPDATA", app_data.toUtf8());
    qputenv("USERPROFILE", user_profile.toUtf8());

    const auto result = read_local_sessions();
    require(result.warnings.isEmpty(), "Supported read-only schemas should not create warnings");
    require(result.available_sources.contains("opencode"), "OpenCode source should be marked complete after a successful read");
    require(result.available_sources.contains("workbuddy"), "WorkBuddy source should be marked complete after a successful read");
    require(result.sessions.size() == 3, "Expected two OpenCode and one local WorkBuddy sessions");

    bool saw_open_code_active = false;
    bool saw_open_code_archived = false;
    bool saw_workbuddy_local = false;
    for (const auto& session : result.sessions) {
        require(!session.session_id.contains("private"), "Session IDs must not include private content");
        require(session.updated_at > 0, "Session index timestamps should be present");
        if (session.source == "OpenCode" || session.source == "WorkBuddy") {
            require(session.index_size_bytes == 0,
                    "SQLite source must not use whole-database size as per-session size");
        }
        if (session.session_id == "oc-active") saw_open_code_active = session.status == "可用";
        if (session.session_id == "oc-archived") saw_open_code_archived = session.status == "已归档";
        if (session.session_id == "wb-local") saw_workbuddy_local = session.status == "active";
        require(session.session_id != "wb-deleted", "Deleted WorkBuddy rows must be filtered");
        require(session.session_id != "wb-cloud", "Cloud WorkBuddy rows must be filtered");
    }
    require(saw_open_code_active, "OpenCode active row should be visible");
    require(saw_open_code_archived, "OpenCode archived state should be visible");
    require(saw_workbuddy_local, "Local WorkBuddy row should be visible");
    qunsetenv("APPDATA");
    qunsetenv("USERPROFILE");
}

void test_index_record_conversion_is_path_free_and_uses_service_source_names() {
    const SessionIndexIdentity identity{"account-test", "device-windows"};
    const LocalSessionSummary session{
        .source = "DeepSeek Harness",
        .session_id = "session-123",
        .status = "本机索引",
        .updated_at = 1700000000123,
        .index_size_bytes = 42,
        .index_revision = "42:1700000000123",
    };
    const auto record = make_session_index_record(identity, session);
    require(record.has_value(), "Valid local session should convert to a service record");
    require(record->value("id").toString() == "device-windows/deepseek-harness/session-123",
            "Record ID should use the stable device/source/session structure");
    require(record->value("account_id").toString() == "account-test",
            "Record should be scoped to the configured account");
    require(record->value("device_id").toString() == "device-windows",
            "Record should be scoped to the configured device");
    require(record->value("index_size_bytes").toDouble() == 42,
            "Record should include the local index size");
    require(record->value("source_updated_at").toDouble() == 1700000000123,
            "Record should include source update time");
    const auto serialized = QJsonDocument(*record).toJson(QJsonDocument::Compact);
    require(!serialized.contains("private"), "Record should not include local conversation metadata");
    require(!serialized.contains("path"), "Record should not include local filesystem paths");
}

void test_index_record_conversion_rejects_unknown_sources_and_path_ids() {
    const SessionIndexIdentity identity{"account-test", "device-windows"};
    auto session = LocalSessionSummary{
        .source = "Unknown Tool",
        .session_id = "session-123",
        .status = "active",
        .updated_at = 1700000000123,
        .index_size_bytes = 1,
        .index_revision = "1:1700000000123",
    };
    require(!make_session_index_record(identity, session), "Unknown source should not be synchronized");
    session.source = "Codex";
    session.session_id = "C:\\private\\session.jsonl";
    require(!make_session_index_record(identity, session), "Path-like session ID should be rejected");
}

void test_outbox_retries_pending_batch_until_acknowledged_and_then_sends_changes_only() {
    QTemporaryDir directory;
    require(directory.isValid(), "Temporary outbox directory should be available");
    const auto path = QDir(directory.path()).filePath("sync.sqlite");
    const SessionIndexIdentity identity{"account-test", "device-windows"};
    const QVector<LocalSessionSummary> snapshot{{
        .source = "Codex",
        .session_id = "codex-session-1",
        .status = "本机索引",
        .updated_at = 1700000000123,
        .index_size_bytes = 64,
        .index_revision = "64:1700000000123",
    }};

    const auto first = prepare_session_index_batch(path, identity, snapshot, {"codex"});
    require(first.ok() && first.batch.has_value(), "Changed snapshot should create a pending batch");
    require(first.batch->device_sequence == 1, "First batch should use device sequence one");
    const auto retried = prepare_session_index_batch(path, identity, snapshot, {"codex"});
    require(retried.ok() && retried.batch.has_value(), "Pending batch should be returned on retry");
    require(retried.batch->batch_id == first.batch->batch_id,
            "Retry should preserve the same idempotency key");
    require(retried.batch->device_sequence == first.batch->device_sequence,
            "Retry should preserve the same sequence number");

    QString error;
    require(acknowledge_session_index_batch(path, identity, *first.batch, &error),
            "Acknowledgement should atomically persist accepted records");
    const auto unchanged = prepare_session_index_batch(path, identity, snapshot, {"codex"});
    require(unchanged.ok() && !unchanged.batch.has_value(),
            "Acknowledged unchanged snapshot should not create another batch");

    auto updated_snapshot = snapshot;
    updated_snapshot[0].index_revision = "65:1700000001123";
    updated_snapshot[0].index_size_bytes = 65;
    updated_snapshot[0].updated_at = 1700000001123;
    const auto second = prepare_session_index_batch(path, identity, updated_snapshot, {"codex"});
    require(second.ok() && second.batch.has_value(), "Changed metadata should create another batch");
    require(second.batch->device_sequence == 2, "Acknowledged batch should advance next sequence");
    require(acknowledge_session_index_batch(path, identity, *second.batch, &error),
            "Second acknowledgement should succeed");

    const auto empty_snapshot = QVector<LocalSessionSummary>{};
    const auto tombstone = prepare_session_index_batch(path, identity, empty_snapshot, {"codex"});
    require(tombstone.ok() && tombstone.batch.has_value(), "Removed sessions should create a tombstone batch");
    require(tombstone.batch->sessions.size() == 1
                && tombstone.batch->sessions.first().toObject().value("deleted").toBool(),
            "Removed session should be represented by a tombstone");
}

void test_large_pending_snapshot_survives_retry_and_source_disappearing() {
    QTemporaryDir directory;
    require(directory.isValid(), "Temporary outbox directory should be available");
    const auto path = QDir(directory.path()).filePath("sync.sqlite");
    const SessionIndexIdentity identity{"account-test", "device-android"};
    QVector<LocalSessionSummary> snapshot;
    for (int i = 0; i < 1500; ++i) {
        snapshot.push_back({
            .source = "deepseek-harness",
            .session_id = QString(240, 'a') + QString::number(i),
            .updated_at = 1700000000123,
            .index_revision = "dsh-export:1700000000123",
        });
    }

    auto pending = prepare_session_index_batch(path, identity, snapshot);
    require(pending.ok() && pending.batch.has_value(), "Large scan should queue a batch");
    QSet<QString> sent;
    quint64 sequence = 1;
    while (pending.batch) {
        const auto& batch = *pending.batch;
        const auto body = QJsonDocument(batch.to_json()).toJson(QJsonDocument::Compact);
        require(!batch.sessions.isEmpty() && body.size() <= 1024 * 1024,
                "Each serialized request must fit the service's one MiB JSON limit");
        require(batch.device_sequence == sequence++, "Every acknowledged part advances one sequence");
        const auto retry = prepare_session_index_batch(path, identity, {});
        require(retry.ok() && retry.batch && retry.batch->to_json() == batch.to_json(),
                "Reopening the outbox must replay the same request even with no source");
        for (const auto& value : batch.sessions) {
            const auto id = value.toObject().value("source_session_id").toString();
            require(!sent.contains(id), "Acknowledged records must not be uploaded twice");
            sent.insert(id);
        }
        QString error;
        require(acknowledge_session_index_batch(path, identity, batch, &error),
                "A partial upload should persist its acknowledgement and queue the remainder");
        pending = prepare_session_index_batch(path, identity, {});
        require(pending.ok(), "Pending records must survive reopening the database");
    }
    require(sequence > 2 && sent.size() == snapshot.size(), "All records should arrive across multiple requests");
    const auto repeat = prepare_session_index_batch(path, identity, snapshot);
    require(repeat.ok() && !repeat.batch, "A complete repeat of the snapshot must be a no-op");
}

void test_incomplete_source_does_not_create_false_tombstone() {
    QTemporaryDir directory;
    require(directory.isValid(), "Temporary outbox directory should be available");
    const auto path = QDir(directory.path()).filePath("sync.sqlite");
    const SessionIndexIdentity identity{"account-test", "device-windows"};
    const QVector<LocalSessionSummary> snapshot{{
        .source = "Codex",
        .session_id = "codex-session-1",
        .status = "本机索引",
        .updated_at = 1700000000123,
        .index_size_bytes = 64,
        .index_revision = "64:1700000000123",
    }};
    const auto initial = prepare_session_index_batch(path, identity, snapshot, {"codex"});
    require(initial.ok() && initial.batch.has_value(), "Initial complete source should be queued");
    QString error;
    require(acknowledge_session_index_batch(path, identity, *initial.batch, &error),
            "Initial source snapshot should be acknowledged");

    const auto unavailable = prepare_session_index_batch(path, identity, {}, {});
    require(unavailable.ok() && !unavailable.batch.has_value(),
            "Missing source should not imply its indexed sessions were removed");
    const auto completed_empty_scan = prepare_session_index_batch(path, identity, {}, {"codex"});
    require(completed_empty_scan.ok() && completed_empty_scan.batch.has_value(),
            "Completed empty source scan should create a tombstone");
    require(completed_empty_scan.batch->sessions.size() == 1
                && completed_empty_scan.batch->sessions.first().toObject().value("deleted").toBool(),
            "Tombstone should belong to the source whose scan completed");
}

void test_partial_source_scan_does_not_create_false_tombstone() {
    QTemporaryDir directory;
    require(directory.isValid(), "Temporary outbox directory should be available");
    const auto path = QDir(directory.path()).filePath("sync.sqlite");
    const SessionIndexIdentity identity{"account-test", "device-windows"};
    const QVector<LocalSessionSummary> initial_snapshot{
        {
            .source = "Codex",
            .session_id = "codex-session-visible",
            .status = "本机索引",
            .updated_at = 1700000000123,
            .index_size_bytes = 64,
            .index_revision = "64:1700000000123",
        },
        {
            .source = "Codex",
            .session_id = "codex-session-unreadable",
            .status = "本机索引",
            .updated_at = 1700000000223,
            .index_size_bytes = 72,
            .index_revision = "72:1700000000223",
        },
    };

    const auto initial = prepare_session_index_batch(path, identity, initial_snapshot, {"codex"});
    require(initial.ok() && initial.batch.has_value(), "Initial complete source should be queued");
    QString error;
    require(acknowledge_session_index_batch(path, identity, *initial.batch, &error),
            "Initial source snapshot should be acknowledged");

    const QVector<LocalSessionSummary> partial_snapshot{initial_snapshot.first()};
    const auto partial = prepare_session_index_batch(path, identity, partial_snapshot, {});
    require(partial.ok() && !partial.batch.has_value(),
            "A partial source result must not imply that an omitted session was deleted");
}

void test_switched_services_isolate_the_same_account_and_device() {
    QTemporaryDir directory;
    require(directory.isValid(), "Temporary service storage should be available");
    const QUrl original("https://team.example");
    const QUrl other("https://team.example:8443");
    const SessionIndexIdentity identity{"account-a", "device-a"};
    const QVector<LocalSessionSummary> snapshot{{
        .source = "Codex", .session_id = "session-1", .updated_at = 100, .index_revision = "rev-1",
    }};

    const auto first = session_index_storage(directory.path(), original);
    require(!first.path.isEmpty(), "A clean installation should bind its first service automatically");
    const auto pending = prepare_session_index_batch(first.path, identity, snapshot);
    require(pending.ok() && pending.batch, "The first service should have an unsent batch");
    const auto synced = apply_session_index_changes(first.path, identity.account_id, {
        remote_change(1, remote_record(identity.account_id, "remote-device", "session-2", "rev-1")),
    }, 1);
    require(synced.ok(), "The first service should have an independent cursor");

    const auto second = session_index_storage(directory.path(), other);
    require(!second.path.isEmpty() && second.path != first.path, "Another port should use independent storage");
    const auto empty = read_cached_session_indexes(second.path, identity.account_id);
    require(empty.ok() && empty.cursor == 0 && empty.records.isEmpty(), "Cached sessions must stay on their service");
    const auto upload = prepare_session_index_batch(second.path, identity, snapshot);
    require(upload.ok() && upload.batch && upload.batch->device_sequence == 1
            && upload.batch->batch_id != pending.batch->batch_id, "Another service must start a new batch");
    require(acknowledge_session_index_batch(second.path, identity, *upload.batch),
            "A second service should acknowledge its own batch");

    const auto resumed = session_index_storage(directory.path(), QUrl("https://TEAM.example:443/"));
    require(resumed.path == first.path, "The same service with explicit default port should resume");
    const auto retry = prepare_session_index_batch(resumed.path, identity, {});
    require(retry.ok() && retry.batch && retry.batch->batch_id == pending.batch->batch_id,
            "The other service must not acknowledge this pending batch");
    const auto cache = read_cached_session_indexes(resumed.path, identity.account_id);
    require(cache.ok() && cache.cursor == 1 && cache.records.size() == 1, "Switching back should resume the cache");
}

void test_legacy_session_storage_requires_a_service_before_reuse() {
    QTemporaryDir directory;
    require(directory.isValid(), "Temporary legacy storage should be available");
    const auto legacy = directory.filePath("session-index-outbox.sqlite");
    const QUrl original("http://127.0.0.1:13090");
    const QUrl other("https://team.example");
    require(apply_session_index_changes(legacy, "account-a", {}, 17).ok(), "Create legacy cursor");
    const auto undecided = session_index_storage(directory.path(), other);
    require(undecided.needs_service_choice && undecided.path.isEmpty(), "Legacy data has no known destination");
    const auto separate = session_index_storage(directory.path(), other, LegacyOutboxChoice::KeepSeparate);
    require(!separate.path.isEmpty() && separate.path != legacy, "Keep an unrelated service separate");
    require(session_index_storage(directory.path(), other).path == separate.path, "Remember separate service");
    const auto adopted = session_index_storage(directory.path(), original, LegacyOutboxChoice::UseForService);
    require(adopted.path == legacy && read_cached_session_indexes(adopted.path, "account-a").cursor == 17,
            "Only the selected service should retain the original synchronization progress");
    require(session_index_storage(directory.path(), other, LegacyOutboxChoice::UseForService).path == separate.path,
            "A stale upgrade choice cannot override the existing service binding");
}

void test_remote_session_cursor_only_pages_survive_resume() {
    QTemporaryDir directory;
    require(directory.isValid(), "Temporary remote cache directory should be available");
    const auto path = QDir(directory.path()).filePath("sync.sqlite");

    const auto first_page = apply_session_index_changes(path, "account-a", {
        remote_change(1, remote_record("account-a", "device-a", "session-1", "rev-1")),
    }, 1, SessionCacheRead::CursorOnly);
    require(first_page.ok() && first_page.cursor == 1 && first_page.records.isEmpty(),
            "An intermediate page should commit its cursor without returning the whole cache");

    const auto invalid_page = apply_session_index_changes(path, "account-a", {
        remote_change(2, remote_record("account-a", "device-a", "session-1", "deleted", true)),
        remote_change(3, remote_record("other-account", "device-a", "session-2", "rev-1")),
    }, 3, SessionCacheRead::CursorOnly);
    require(!invalid_page.ok(), "An invalid intermediate page should fail");
    const auto resume = read_cached_session_indexes(path, "account-a", SessionCacheRead::CursorOnly);
    require(resume.ok() && resume.cursor == 1 && resume.records.isEmpty(),
            "A resumed pull should read only the last committed cursor");

    const auto final_page = apply_session_index_changes(path, "account-a", {
        remote_change(2, remote_record("account-a", "device-eta", "session-2", "rev-1", false, "eta")),
    }, 2);
    require(final_page.ok() && final_page.cursor == 2 && final_page.records.size() == 2,
            "The final page should include all committed records after rolling back the invalid deletion");
    const auto cached = read_cached_session_indexes(path, "account-a");
    require(cached.ok() && std::ranges::any_of(cached.records, [](const RemoteSessionIndexRecord& record) {
        return record.record_id == "device-eta/eta/session-2" && record.source == "eta";
    }), "Windows should retain the source and ID of a synchronized Eta session");
}

void test_remote_session_cache_is_account_scoped_and_applies_changes_atomically() {
    QTemporaryDir directory;
    require(directory.isValid(), "Temporary remote cache directory should be available");
    const auto path = QDir(directory.path()).filePath("sync.sqlite");

    const auto first_account = apply_session_index_changes(path, "account-a", {
        remote_change(1, remote_record("account-a", "device-a", "session-1", "rev-1")),
        remote_change(2, remote_record("account-a", "device-a", "session-2", "rev-1")),
    }, 2);
    require(first_account.ok() && first_account.cursor == 2 && first_account.records.size() == 2,
            "First account page should be applied and cached");

    const auto second_account = apply_session_index_changes(path, "account-b", {
        remote_change(1, remote_record("account-b", "device-b", "session-1", "rev-b1")),
    }, 1);
    require(second_account.ok() && second_account.cursor == 1 && second_account.records.size() == 1,
            "Second account should have an independent cache and cursor");
    require(second_account.records.first().account_id == "account-b",
            "Second account cache should contain only its own records");

    const auto updated_and_deleted = apply_session_index_changes(path, "account-a", {
        remote_change(3, remote_record("account-a", "device-a", "session-1", "rev-2")),
        remote_change(4, remote_record("account-a", "device-a", "session-2", "deleted-rev", true)),
    }, 4);
    require(updated_and_deleted.ok() && updated_and_deleted.cursor == 4
                && updated_and_deleted.records.size() == 1,
            "A page should update an existing record and apply its tombstone");
    require(updated_and_deleted.records.first().source_session_id == "session-1"
                && updated_and_deleted.records.first().index_revision == "rev-2",
            "Updated record should replace its previous metadata");

    const auto cursor_regression = apply_session_index_changes(path, "account-a", {}, 3);
    require(!cursor_regression.ok(), "A lower cursor should be rejected");
    const auto first_account_after_regression = read_cached_session_indexes(path, "account-a");
    require(first_account_after_regression.ok() && first_account_after_regression.cursor == 4
                && first_account_after_regression.records.size() == 1,
            "Cursor regression should leave cached records and cursor unchanged");

    const auto cursor_mismatch = apply_session_index_changes(path, "account-a", {
        remote_change(5, remote_record("account-a", "device-a", "session-3", "rev-1")),
    }, 6);
    require(!cursor_mismatch.ok(), "Page cursor must match the last change cursor");
    const auto first_account_after_mismatch = read_cached_session_indexes(path, "account-a");
    require(first_account_after_mismatch.ok() && first_account_after_mismatch.cursor == 4
                && first_account_after_mismatch.records.size() == 1,
            "A mismatched page cursor should not change the cache or stored cursor");

    const auto invalid_later_change = apply_session_index_changes(path, "account-a", {
        remote_change(5, remote_record("account-a", "device-a", "session-3", "rev-1")),
        remote_change(6, remote_record("account-other", "device-a", "session-4", "rev-1")),
    }, 6);
    require(!invalid_later_change.ok(), "A mismatched record account should reject the page");
    const auto first_account_after_rollback = read_cached_session_indexes(path, "account-a");
    require(first_account_after_rollback.ok() && first_account_after_rollback.cursor == 4
                && first_account_after_rollback.records.size() == 1,
            "A malformed later change should roll back earlier writes in the same page");

    const auto empty_advance = apply_session_index_changes(path, "account-a", {}, 8);
    require(empty_advance.ok() && empty_advance.cursor == 8 && empty_advance.records.size() == 1,
            "An empty page should advance to the service high watermark without dropping records");
    const auto second_account_after_first_account_advance = read_cached_session_indexes(path, "account-b");
    require(second_account_after_first_account_advance.ok()
                && second_account_after_first_account_advance.cursor == 1
                && second_account_after_first_account_advance.records.size() == 1,
            "Advancing one account cursor should not affect another account");
}

}  // namespace

int main(int argc, char* argv[]) {
    QCoreApplication application(argc, argv);
    try {
#ifdef Q_OS_WIN
        test_codex_resume_requires_a_local_rollout_id();
        test_opencode_link_requires_a_session_id();
        test_workbuddy_link_requires_a_local_session_uuid();
#endif
        test_sources_are_read_metadata_only_and_workbuddy_filters_remote_or_deleted_rows();
        test_index_record_conversion_is_path_free_and_uses_service_source_names();
        test_index_record_conversion_rejects_unknown_sources_and_path_ids();
        test_outbox_retries_pending_batch_until_acknowledged_and_then_sends_changes_only();
        test_large_pending_snapshot_survives_retry_and_source_disappearing();
        test_incomplete_source_does_not_create_false_tombstone();
        test_partial_source_scan_does_not_create_false_tombstone();
        test_switched_services_isolate_the_same_account_and_device();
        test_legacy_session_storage_requires_a_service_before_reuse();
        test_remote_session_cursor_only_pages_survive_resume();
        test_remote_session_cache_is_account_scoped_and_applies_changes_atomically();
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        qunsetenv("APPDATA");
        qunsetenv("USERPROFILE");
        return 1;
    }
    return 0;
}
