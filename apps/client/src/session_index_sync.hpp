#pragma once

#include "local_sessions.hpp"

#include <QJsonArray>
#include <QJsonObject>
#include <QString>

#include <optional>
#include <QStringList>

struct SessionIndexIdentity {
    QString account_id;
    QString device_id;
};

enum class LegacyOutboxChoice { Undecided, UseForService, KeepSeparate };

struct SessionIndexStorage {
    QString path{};
    QString error{};
    bool needs_service_choice{};
};

SessionIndexStorage session_index_storage(
    const QString& directory, QUrl endpoint,
    LegacyOutboxChoice choice = LegacyOutboxChoice::Undecided);

struct SessionIndexBatch {
    QString batch_id;
    quint64 device_sequence{};
    QJsonArray sessions;

    QJsonObject to_json() const;
};

struct SessionIndexOutboxResult {
    std::optional<SessionIndexBatch> batch;
    QString error;

    bool ok() const { return error.isEmpty(); }
};

struct RemoteSessionIndexRecord {
    QString record_id;
    QString account_id;
    QString device_id;
    QString source;
    QString source_session_id;
    QString index_revision;
    quint64 index_size_bytes{};
    qint64 source_updated_at{};

    bool operator==(const RemoteSessionIndexRecord&) const = default;
};

enum class SessionCacheRead { CursorOnly, WithRecords };

struct SessionIndexCacheResult {
    QVector<RemoteSessionIndexRecord> records;
    quint64 cursor{};
    QString error;

    bool ok() const { return error.isEmpty(); }
};

std::optional<QJsonObject> make_session_index_record(
    const SessionIndexIdentity& identity,
    const LocalSessionSummary& session,
    QString* error = nullptr);

SessionIndexOutboxResult prepare_session_index_batch(
    const QString& database_path,
    const SessionIndexIdentity& identity,
    const QVector<LocalSessionSummary>& sessions,
    const QStringList& complete_sources = {});

bool acknowledge_session_index_batch(
    const QString& database_path,
    const SessionIndexIdentity& identity,
    const SessionIndexBatch& batch,
    QString* error = nullptr);

SessionIndexCacheResult apply_session_index_changes(
    const QString& database_path,
    const QString& account_id,
    const QJsonArray& changes,
    quint64 next_cursor,
    SessionCacheRead mode = SessionCacheRead::WithRecords);

SessionIndexCacheResult read_cached_session_indexes(
    const QString& database_path,
    const QString& account_id,
    SessionCacheRead mode = SessionCacheRead::WithRecords);
