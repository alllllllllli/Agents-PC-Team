#pragma once

#include <QString>
#include <QStringList>
#include <QUrl>
#include <QVector>

struct LocalSessionSummary {
    QString source;
    QString session_id;
    QString status;
    qint64 updated_at{};
    quint64 index_size_bytes{};
    QString index_revision;

    bool operator==(const LocalSessionSummary&) const = default;
};

struct LocalSessionReadResult {
    QVector<LocalSessionSummary> sessions;
    QStringList warnings;
    QStringList available_sources;
};

LocalSessionReadResult read_local_sessions();

#ifdef Q_OS_ANDROID
int import_dsh_session_backup(const QUrl& document);
#endif

#ifdef Q_OS_WIN
QString local_codex_resume_id(const LocalSessionSummary& session);
QString start_local_codex_session(const QString& resume_id);
QUrl local_desktop_session_url(const LocalSessionSummary& session);
#endif
