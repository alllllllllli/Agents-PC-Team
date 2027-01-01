#include "session_index_sync.hpp"

#include <QCryptographicHash>
#include <QDir>
#include <QDateTime>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSqlDatabase>
#include <QSqlError>
#include <QSqlQuery>
#include <QUuid>
#include <QVariant>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <map>
#include <limits>

namespace {

std::atomic_uint connection_counter{};

QString canonical_source(const QString& source) {
    if (source == "Codex" || source == "codex") return "codex";
    if (source == "OpenCode" || source == "opencode") return "opencode";
    if (source == "DeepSeek Harness" || source == "deepseek-harness") return "deepseek-harness";
    if (source == "WorkBuddy" || source == "workbuddy") return "workbuddy";
    if (source == "Eta" || source == "eta") return "eta";
    return {};
}

bool safe_identifier(const QString& value, qsizetype maximum_length) {
    if (value.isEmpty() || value.size() > maximum_length) return false;
    for (const auto character : value) {
        if (character == '/' || character == '\\' || character.isNull()
            || character.unicode() < 0x20 || character.unicode() == 0x7f) {
            return false;
        }
    }
    return true;
}

void set_error(QString* target, const QString& message) {
    if (target != nullptr) *target = message;
}

class OutboxDatabase {
public:
    explicit OutboxDatabase(const QString& path) {
        const QFileInfo info(path);
        if (!QDir().mkpath(info.absolutePath())) {
            error_ = "无法创建会话同步队列目录。";
            return;
        }

        connection_name_ = QString("agents-pc-session-outbox-%1")
            .arg(connection_counter.fetch_add(1, std::memory_order_relaxed));
        database_ = QSqlDatabase::addDatabase("QSQLITE", connection_name_);
        database_.setDatabaseName(path);
        database_.setConnectOptions("QSQLITE_BUSY_TIMEOUT=5000");
        if (!database_.open()) {
            error_ = QString("无法打开会话同步队列：%1").arg(database_.lastError().text());
            return;
        }

        QSqlQuery query(database_);
        const QStringList schema{
            "PRAGMA journal_mode = WAL",
            "PRAGMA synchronous = FULL",
            R"(CREATE TABLE IF NOT EXISTS session_sync_state (
                account_id TEXT NOT NULL,
                device_id TEXT NOT NULL,
                next_sequence INTEGER NOT NULL,
                PRIMARY KEY (account_id, device_id)
            ))",
            R"(CREATE TABLE IF NOT EXISTS session_sync_pending (
                account_id TEXT NOT NULL,
                device_id TEXT NOT NULL,
                batch_id TEXT NOT NULL,
                device_sequence INTEGER NOT NULL,
                payload_json TEXT NOT NULL,
                PRIMARY KEY (account_id, device_id)
            ))",
            R"(CREATE TABLE IF NOT EXISTS session_sync_known (
                account_id TEXT NOT NULL,
                device_id TEXT NOT NULL,
                record_id TEXT NOT NULL,
                source TEXT NOT NULL,
                source_session_id TEXT NOT NULL,
                index_revision TEXT NOT NULL,
                index_size_bytes INTEGER NOT NULL,
                source_updated_at INTEGER NOT NULL,
                PRIMARY KEY (account_id, device_id, record_id)
            ))",
            R"(CREATE TABLE IF NOT EXISTS session_sync_remote (
                account_id TEXT NOT NULL,
                record_id TEXT NOT NULL,
                device_id TEXT NOT NULL,
                source TEXT NOT NULL,
                source_session_id TEXT NOT NULL,
                index_revision TEXT NOT NULL,
                index_size_bytes INTEGER NOT NULL,
                source_updated_at INTEGER NOT NULL,
                PRIMARY KEY (account_id, record_id)
            ))",
            R"(CREATE TABLE IF NOT EXISTS session_sync_remote_cursor (
                account_id TEXT PRIMARY KEY,
                cursor INTEGER NOT NULL
            ))",
        };
        for (const auto& statement : schema) {
            if (!query.exec(statement)) {
                error_ = QString("无法初始化会话同步队列：%1").arg(query.lastError().text());
                break;
            }
        }
    }

    ~OutboxDatabase() {
        if (database_.isValid()) database_.close();
        database_ = QSqlDatabase();
        if (!connection_name_.isEmpty()) QSqlDatabase::removeDatabase(connection_name_);
    }

    bool is_open() const { return error_.isEmpty() && database_.isOpen(); }
    const QString& error() const { return error_; }
    QSqlDatabase& database() { return database_; }

private:
    QString connection_name_;
    QString error_;
    QSqlDatabase database_;
};

bool bind_and_exec(QSqlQuery& query, const QString& sql, const QVariantList& values, QString* error) {
    query.prepare(sql);
    for (const auto& value : values) query.addBindValue(value);
    if (query.exec()) return true;
    set_error(error, query.lastError().text());
    return false;
}

QString record_id(const QJsonObject& record) {
    return record.value("id").toString();
}

// The service limits both the number of records and the UTF-8 JSON request body.
// Keep the entire snapshot in SQLite until its individual parts are acknowledged.
SessionIndexBatch next_request(const SessionIndexBatch& pending) {
    constexpr qsizetype max_body_bytes = 1024 * 1024;
    constexpr qsizetype max_records = 5000;
    SessionIndexBatch request{pending.batch_id, pending.device_sequence, {}};
    auto bytes = QJsonDocument(request.to_json()).toJson(QJsonDocument::Compact).size();
    for (const auto& record : pending.sessions) {
        const auto size = QJsonDocument(record.toObject()).toJson(QJsonDocument::Compact).size();
        const auto separator = request.sessions.isEmpty() ? 0 : 1;
        if (bytes + size + separator > max_body_bytes || request.sessions.size() == max_records) break;
        request.sessions.push_back(record);
        bytes += size + separator;
    }
    return request;
}

bool save_pending(QSqlQuery& query, const SessionIndexIdentity& identity,
                  const SessionIndexBatch& pending, QString* error) {
    return bind_and_exec(query,
        "INSERT INTO session_sync_pending(account_id, device_id, batch_id, device_sequence, payload_json) "
        "VALUES (?, ?, ?, ?, ?)",
        {identity.account_id, identity.device_id, pending.batch_id,
         static_cast<qulonglong>(pending.device_sequence),
         QJsonDocument(pending.to_json()).toJson(QJsonDocument::Compact)}, error);
}

void load_cached_records(QSqlQuery& query, const QString& account_id, SessionIndexCacheResult& result) {
    if (!bind_and_exec(query,
            "SELECT record_id, account_id, device_id, source, source_session_id, index_revision, "
            "index_size_bytes, source_updated_at FROM session_sync_remote "
            "WHERE account_id = ? ORDER BY source_updated_at DESC, record_id ASC",
            {account_id}, &result.error)) return;
    while (query.next()) {
        result.records.push_back({
            query.value(0).toString(), query.value(1).toString(), query.value(2).toString(),
            query.value(3).toString(), query.value(4).toString(), query.value(5).toString(),
            query.value(6).toULongLong(), query.value(7).toLongLong(),
        });
    }
    if (query.lastError().isValid()) result.error = query.lastError().text();
}

}  // namespace

SessionIndexStorage session_index_storage(
    const QString& directory, QUrl endpoint, LegacyOutboxChoice choice) {
    if (directory.isEmpty() || !endpoint.isValid() || endpoint.host().isEmpty()
        || (endpoint.scheme() != "https" && endpoint.scheme() != "http")) {
        return {.error = "会话索引存储目录或服务地址无效。"};
    }
    if (endpoint.port() == (endpoint.scheme() == "https" ? 443 : 80)) endpoint.setPort(-1);
    const auto origin = endpoint.toEncoded(
        QUrl::RemoveUserInfo | QUrl::RemovePath | QUrl::RemoveQuery | QUrl::RemoveFragment);
    const auto key = QString::fromLatin1(QCryptographicHash::hash(origin, QCryptographicHash::Sha256).toHex());
    const QDir root(directory);
    const auto primary = root.filePath("session-index-outbox.sqlite");
    const auto separate = root.filePath("session-index-" + key + ".sqlite");

    // The original SQLite file has no service identity. Bind its contents once;
    // never guess the destination of a queued batch from editable settings.
    OutboxDatabase outbox(primary);
    if (!outbox.is_open()) return {.error = outbox.error()};
    QSqlQuery query(outbox.database());
    if (!query.exec("CREATE TABLE IF NOT EXISTS session_sync_services ("
                    "service_key TEXT PRIMARY KEY, use_primary INTEGER NOT NULL)")
        || !query.exec("BEGIN IMMEDIATE")) {
        return {.error = query.lastError().text()};
    }
    QString error;
    if (!bind_and_exec(query, "SELECT use_primary FROM session_sync_services WHERE service_key = ?",
                       {key}, &error)) {
        return {.error = error};
    }
    if (query.next()) return {.path = query.value(0).toBool() ? primary : separate};
    if (!query.exec("SELECT EXISTS(SELECT 1 FROM session_sync_services WHERE use_primary = 1), "
                    "EXISTS(SELECT 1 FROM session_sync_state) OR EXISTS(SELECT 1 FROM session_sync_pending) "
                    "OR EXISTS(SELECT 1 FROM session_sync_known) OR EXISTS(SELECT 1 FROM session_sync_remote) "
                    "OR EXISTS(SELECT 1 FROM session_sync_remote_cursor)") || !query.next()) {
        return {.error = query.lastError().text()};
    }
    if (query.value(0).toBool() || QFileInfo::exists(separate)) return {.path = separate};
    if (query.value(1).toBool() && choice == LegacyOutboxChoice::Undecided) {
        return {.needs_service_choice = true};
    }
    query.finish();
    const bool use_primary = choice != LegacyOutboxChoice::KeepSeparate;
    if (!bind_and_exec(query, "INSERT INTO session_sync_services VALUES (?, ?)",
                       {key, use_primary}, &error)) {
        return {.error = error};
    }
    if (!query.exec("COMMIT")) return {.error = query.lastError().text()};
    return {.path = use_primary ? primary : separate};
}

QJsonObject SessionIndexBatch::to_json() const {
    return {
        {"batch_id", batch_id},
        {"device_sequence", static_cast<double>(device_sequence)},
        {"sessions", sessions},
    };
}

std::optional<QJsonObject> make_session_index_record(
    const SessionIndexIdentity& identity,
    const LocalSessionSummary& session,
    QString* error) {
    const auto source = canonical_source(session.source);
    if (!safe_identifier(identity.account_id, 160)) {
        set_error(error, "账号标识格式无效。 ");
        return std::nullopt;
    }
    if (!safe_identifier(identity.device_id, 160)) {
        set_error(error, "设备标识格式无效。 ");
        return std::nullopt;
    }
    if (source.isEmpty()) {
        set_error(error, "会话来源尚未支持同步。 ");
        return std::nullopt;
    }
    if (!safe_identifier(session.session_id, 512)) {
        set_error(error, "会话标识包含不支持的字符。 ");
        return std::nullopt;
    }
    if (session.index_revision.isEmpty() || session.index_revision.size() > 256
        || session.index_revision.contains('/') || session.index_revision.contains('\\')) {
        set_error(error, "会话索引修订值格式无效。 ");
        return std::nullopt;
    }
    if (session.updated_at < 0
        || static_cast<quint64>(session.updated_at) > 9007199254740991ULL
        || session.index_size_bytes > 9007199254740991ULL) {
        set_error(error, "会话索引元数据超出支持范围。 ");
        return std::nullopt;
    }

    return QJsonObject{
        {"id", identity.device_id + "/" + source + "/" + session.session_id},
        {"account_id", identity.account_id},
        {"device_id", identity.device_id},
        {"source", source},
        {"source_session_id", session.session_id},
        {"index_revision", session.index_revision},
        {"index_size_bytes", static_cast<double>(session.index_size_bytes)},
        {"source_updated_at", static_cast<double>(session.updated_at)},
        {"deleted", false},
    };
}

SessionIndexOutboxResult prepare_session_index_batch(
    const QString& database_path,
    const SessionIndexIdentity& identity,
    const QVector<LocalSessionSummary>& sessions,
    const QStringList& complete_sources) {
    SessionIndexOutboxResult result;
    OutboxDatabase outbox(database_path);
    if (!outbox.is_open()) {
        result.error = outbox.error();
        return result;
    }

    auto& database = outbox.database();
    QSqlQuery query(database);
    if (!database.transaction()) {
        result.error = database.lastError().text();
        return result;
    }
    bool committed = false;
    const auto rollback = [&] {
        if (!committed) database.rollback();
    };

    if (!bind_and_exec(query,
            "SELECT batch_id, device_sequence, payload_json FROM session_sync_pending "
            "WHERE account_id = ? AND device_id = ?",
            {identity.account_id, identity.device_id}, &result.error)) {
        rollback();
        return result;
    }
    if (query.next()) {
        QJsonParseError parse_error;
        const auto document = QJsonDocument::fromJson(query.value(2).toByteArray(), &parse_error);
        const auto sessions_to_send = document.object().value("sessions").toArray();
        if (parse_error.error != QJsonParseError::NoError || sessions_to_send.isEmpty()) {
            result.error = "本机待发会话批次损坏，无法安全重试。";
            rollback();
            return result;
        }
        result.batch = next_request({
            .batch_id = query.value(0).toString(),
            .device_sequence = query.value(1).toULongLong(),
            .sessions = sessions_to_send,
        });
        query.finish();
        if (!database.commit()) result.error = database.lastError().text();
        else committed = true;
        rollback();
        return result;
    }

    if (!safe_identifier(identity.account_id, 160) || !safe_identifier(identity.device_id, 160)) {
        result.error = "账号或设备标识格式无效。";
        rollback();
        return result;
    }

    std::map<QString, QJsonObject> current;
    for (const auto& session : sessions) {
        QString conversion_error;
        auto record = make_session_index_record(identity, session, &conversion_error);
        if (!record) {
            result.error = conversion_error.trimmed();
            rollback();
            return result;
        }
        current[record_id(*record)] = *record;
    }

    std::map<QString, QJsonObject> known;
    if (!bind_and_exec(query,
            "SELECT record_id, source, source_session_id, index_revision, index_size_bytes, "
            "source_updated_at FROM session_sync_known WHERE account_id = ? AND device_id = ?",
            {identity.account_id, identity.device_id}, &result.error)) {
        rollback();
        return result;
    }
    while (query.next()) {
        const auto id = query.value(0).toString();
        known.emplace(id, QJsonObject{
            {"id", id},
            {"account_id", identity.account_id},
            {"device_id", identity.device_id},
            {"source", query.value(1).toString()},
            {"source_session_id", query.value(2).toString()},
            {"index_revision", query.value(3).toString()},
            {"index_size_bytes", query.value(4).toDouble()},
            {"source_updated_at", query.value(5).toDouble()},
            {"deleted", false},
        });
    }
    query.finish();

    QJsonArray changed;
    for (const auto& [id, record] : current) {
        const auto prior = known.find(id);
        const bool is_unchanged = prior != known.end()
            && prior->second.value("index_revision") == record.value("index_revision")
            && prior->second.value("index_size_bytes") == record.value("index_size_bytes")
            && prior->second.value("source_updated_at") == record.value("source_updated_at");
        if (!is_unchanged) changed.push_back(record);
    }
    for (const auto& [id, prior] : known) {
        if (current.contains(id) || !complete_sources.contains(prior.value("source").toString())) continue;
        auto tombstone = prior;
        tombstone.insert("index_revision", "deleted:" + QUuid::createUuid().toString(QUuid::WithoutBraces));
        tombstone.insert("source_updated_at", static_cast<double>(QDateTime::currentMSecsSinceEpoch()));
        tombstone.insert("deleted", true);
        changed.push_back(tombstone);
    }

    if (changed.isEmpty()) {
        if (!database.commit()) result.error = database.lastError().text();
        else committed = true;
        rollback();
        return result;
    }

    if (!bind_and_exec(query,
            "INSERT INTO session_sync_state(account_id, device_id, next_sequence) VALUES (?, ?, 1) "
            "ON CONFLICT(account_id, device_id) DO NOTHING",
            {identity.account_id, identity.device_id}, &result.error)
        || !bind_and_exec(query,
            "SELECT next_sequence FROM session_sync_state WHERE account_id = ? AND device_id = ?",
            {identity.account_id, identity.device_id}, &result.error)) {
        rollback();
        return result;
    }
    if (!query.next()) {
        result.error = "无法读取会话同步序号。";
        rollback();
        return result;
    }
    const auto sequence = query.value(0).toULongLong();
    const SessionIndexBatch pending{QUuid::createUuid().toString(QUuid::WithoutBraces), sequence, changed};
    if (!save_pending(query, identity, pending, &result.error)) {
        rollback();
        return result;
    }

    result.batch = next_request(pending);
    if (!database.commit()) result.error = database.lastError().text();
    else committed = true;
    rollback();
    return result;
}

bool acknowledge_session_index_batch(
    const QString& database_path,
    const SessionIndexIdentity& identity,
    const SessionIndexBatch& batch,
    QString* error) {
    OutboxDatabase outbox(database_path);
    if (!outbox.is_open()) {
        set_error(error, outbox.error());
        return false;
    }

    auto& database = outbox.database();
    if (!database.transaction()) {
        set_error(error, database.lastError().text());
        return false;
    }
    QSqlQuery query(database);
    if (!bind_and_exec(query,
            "SELECT batch_id, device_sequence, payload_json FROM session_sync_pending "
            "WHERE account_id = ? AND device_id = ?",
            {identity.account_id, identity.device_id}, error)) {
        database.rollback();
        return false;
    }
    if (!query.next() || query.value(0).toString() != batch.batch_id
        || query.value(1).toULongLong() != batch.device_sequence) {
        set_error(error, "服务确认的会话批次与本机待发批次不匹配。 ");
        database.rollback();
        return false;
    }
    const auto queued = QJsonDocument::fromJson(query.value(2).toByteArray())
                            .object().value("sessions").toArray();
    query.finish();
    if (batch.sessions.isEmpty()
        || next_request({batch.batch_id, batch.device_sequence, queued}).sessions != batch.sessions) {
        set_error(error, "服务确认的会话记录与本机待发记录不匹配。");
        database.rollback();
        return false;
    }

    for (const auto& value : batch.sessions) {
        const auto record = value.toObject();
        if (record.value("deleted").toBool()) {
            if (!bind_and_exec(query,
                    "DELETE FROM session_sync_known WHERE account_id = ? AND device_id = ? AND record_id = ?",
                    {identity.account_id, identity.device_id, record.value("id").toString()}, error)) {
                database.rollback();
                return false;
            }
            continue;
        }
        if (!bind_and_exec(query,
                "INSERT INTO session_sync_known(account_id, device_id, record_id, source, source_session_id, "
                "index_revision, index_size_bytes, source_updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(account_id, device_id, record_id) DO UPDATE SET "
                "source=excluded.source, source_session_id=excluded.source_session_id, "
                "index_revision=excluded.index_revision, index_size_bytes=excluded.index_size_bytes, "
                "source_updated_at=excluded.source_updated_at",
                {identity.account_id, identity.device_id, record.value("id").toString(),
                 record.value("source").toString(), record.value("source_session_id").toString(),
                 record.value("index_revision").toString(), record.value("index_size_bytes").toDouble(),
                 record.value("source_updated_at").toDouble()}, error)) {
            database.rollback();
            return false;
        }
    }

    if (!bind_and_exec(query,
            "DELETE FROM session_sync_pending WHERE account_id = ? AND device_id = ?",
            {identity.account_id, identity.device_id}, error)
        || !bind_and_exec(query,
            "UPDATE session_sync_state SET next_sequence = ? WHERE account_id = ? AND device_id = ?",
            {static_cast<qulonglong>(batch.device_sequence + 1), identity.account_id, identity.device_id}, error)) {
        database.rollback();
        return false;
    }
    if (queued.size() > batch.sessions.size()) {
        SessionIndexBatch remaining{
            QUuid::createUuid().toString(QUuid::WithoutBraces), batch.device_sequence + 1, {}};
        for (auto i = batch.sessions.size(); i < queued.size(); ++i) {
            remaining.sessions.push_back(queued.at(i));
        }
        if (!save_pending(query, identity, remaining, error)) {
            database.rollback();
            return false;
        }
    }
    if (!database.commit()) {
        set_error(error, database.lastError().text());
        return false;
    }
    return true;
}

SessionIndexCacheResult apply_session_index_changes(
    const QString& database_path,
    const QString& account_id,
    const QJsonArray& changes,
    quint64 next_cursor,
    SessionCacheRead mode) {
    SessionIndexCacheResult result;
    OutboxDatabase outbox(database_path);
    if (!outbox.is_open()) {
        result.error = outbox.error();
        return result;
    }
    if (!safe_identifier(account_id, 160)
        || next_cursor > 9007199254740991ULL) {
        result.error = "会话索引账号或分页游标无效。";
        return result;
    }

    auto& database = outbox.database();
    if (!database.transaction()) {
        result.error = database.lastError().text();
        return result;
    }
    QSqlQuery query(database);
    const auto rollback = [&] { database.rollback(); };

    if (!bind_and_exec(query,
            "SELECT cursor FROM session_sync_remote_cursor WHERE account_id = ?",
            {account_id}, &result.error)) {
        rollback();
        return result;
    }
    const auto previous_cursor = query.next() ? query.value(0).toULongLong() : 0;
    query.finish();
    if (next_cursor < previous_cursor) {
        result.error = "服务端会话索引游标发生回退，拒绝覆盖本机缓存。";
        rollback();
        return result;
    }
    if (!changes.isEmpty()
        && changes.last().toObject().value("cursor").toDouble(-1)
            != static_cast<double>(next_cursor)) {
        result.error = "服务端分页游标与最后一条变更不匹配。";
        rollback();
        return result;
    }

    quint64 previous_page_cursor = previous_cursor;
    for (const auto& change_value : changes) {
        if (!change_value.isObject()) {
            result.error = "服务端会话索引变更格式无效。";
            rollback();
            return result;
        }
        const auto change = change_value.toObject();
        const auto record = change.value("record").toObject();
        const auto cursor_value = change.value("cursor");
        const auto cursor_number = cursor_value.toDouble(-1);
        if (!change.value("cursor").isDouble() || cursor_number <= 0
            || cursor_number > static_cast<double>(next_cursor)
            || std::floor(cursor_number) != cursor_number
            || static_cast<quint64>(cursor_number) <= previous_page_cursor) {
            result.error = "服务端会话索引变更游标无效或未递增。";
            rollback();
            return result;
        }
        previous_page_cursor = static_cast<quint64>(cursor_number);
        const auto record_account = record.value("account_id").toString();
        const auto record_id_value = record.value("id").toString();
        const auto device_id = record.value("device_id").toString();
        const auto source = record.value("source").toString();
        const auto source_session_id = record.value("source_session_id").toString();
        const auto revision = record.value("index_revision").toString();
        const auto size_value = record.value("index_size_bytes").toDouble(-1);
        const auto updated_value = record.value("source_updated_at").toDouble(-1);
        const auto expected_record_id = device_id + "/" + source + "/" + source_session_id;
        if (record_account != account_id || record_id_value != expected_record_id
            || !safe_identifier(device_id, 160) || canonical_source(source).isEmpty()
            || !safe_identifier(source_session_id, 512) || revision.isEmpty()
            || revision.size() > 256 || revision.contains('/') || revision.contains('\\')
            || size_value < 0 || std::floor(size_value) != size_value
            || size_value > 9007199254740991.0 || updated_value < 0
            || std::floor(updated_value) != updated_value
            || updated_value > 9007199254740991.0 || !record.value("deleted").isBool()) {
            result.error = "服务端会话索引记录字段无效或账号不匹配。";
            rollback();
            return result;
        }

        if (record.value("deleted").toBool()) {
            if (!bind_and_exec(query,
                    "DELETE FROM session_sync_remote WHERE account_id = ? AND record_id = ?",
                    {account_id, record_id_value}, &result.error)) {
                rollback();
                return result;
            }
        } else if (!bind_and_exec(query,
                "INSERT INTO session_sync_remote(account_id, record_id, device_id, source, "
                "source_session_id, index_revision, index_size_bytes, source_updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account_id, record_id) DO UPDATE SET "
                "device_id=excluded.device_id, source=excluded.source, "
                "source_session_id=excluded.source_session_id, index_revision=excluded.index_revision, "
                "index_size_bytes=excluded.index_size_bytes, source_updated_at=excluded.source_updated_at",
                {account_id, record_id_value, device_id, source, source_session_id, revision,
                 static_cast<qulonglong>(size_value), static_cast<qlonglong>(updated_value)},
                &result.error)) {
            rollback();
            return result;
        }
    }

    if (!bind_and_exec(query,
            "INSERT INTO session_sync_remote_cursor(account_id, cursor) VALUES (?, ?) "
            "ON CONFLICT(account_id) DO UPDATE SET cursor=excluded.cursor",
            {account_id, static_cast<qulonglong>(next_cursor)}, &result.error)) {
        rollback();
        return result;
    }
    if (!database.commit()) {
        result.error = database.lastError().text();
        return result;
    }
    result.cursor = next_cursor;
    if (mode == SessionCacheRead::WithRecords) load_cached_records(query, account_id, result);
    return result;
}

SessionIndexCacheResult read_cached_session_indexes(
    const QString& database_path,
    const QString& account_id,
    SessionCacheRead mode) {
    SessionIndexCacheResult result;
    OutboxDatabase outbox(database_path);
    if (!outbox.is_open()) {
        result.error = outbox.error();
        return result;
    }
    if (!safe_identifier(account_id, 160)) {
        result.error = "会话索引账号标识格式无效。";
        return result;
    }
    QSqlQuery query(outbox.database());
    if (!bind_and_exec(query,
            "SELECT cursor FROM session_sync_remote_cursor WHERE account_id = ?",
            {account_id}, &result.error)) return result;
    if (query.next()) result.cursor = query.value(0).toULongLong();
    query.finish();
    if (mode == SessionCacheRead::WithRecords) load_cached_records(query, account_id, result);
    return result;
}
