#pragma once

#include <QString>
#include <QStringList>
#include <QVector>

struct LocalSessionSummary {
    QString source;
    QString session_id;
    QString status;
    qint64 updated_at{};
    quint64 index_size_bytes{};
    QString index_revision;
};

struct LocalSessionReadResult {
    QVector<LocalSessionSummary> sessions;
    QStringList warnings;
    QStringList available_sources;
};

LocalSessionReadResult read_local_sessions();
