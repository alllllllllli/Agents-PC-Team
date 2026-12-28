#include "local_sessions.hpp"

#include "agents_pc_team/core/session_catalog.hpp"

#include <QDir>
#include <QFileInfo>
#include <QSqlDatabase>
#include <QSqlError>
#include <QSqlQuery>
#include <QVariant>

#include <algorithm>

namespace {

void read_opencode_database(const QString& path, LocalSessionReadResult& result) {
    if (!QFileInfo::exists(path)) return;

    const auto connection_name = QStringLiteral("agents-pc-opencode-%1")
        .arg(reinterpret_cast<quintptr>(&result));
    {
        auto database = QSqlDatabase::addDatabase("QSQLITE", connection_name);
        database.setDatabaseName(path);
        database.setConnectOptions("QSQLITE_OPEN_READONLY;QSQLITE_BUSY_TIMEOUT=1000");
        if (!database.open()) {
            result.warnings.push_back("OpenCode 会话索引暂时无法读取。");
        } else {
            {
                QSqlQuery query(database);
                query.setForwardOnly(true);
                if (!query.exec(
                        "SELECT session_id, MAX(updated_ms), MAX(archived) "
                        "FROM search_meta GROUP BY session_id ORDER BY MAX(updated_ms) DESC")) {
                    result.warnings.push_back("OpenCode 会话索引结构暂不受支持。");
                } else {
                    while (query.next()) {
                        result.sessions.push_back({
                            .source = "OpenCode",
                            .session_id = query.value(0).toString(),
                            .status = query.value(2).toInt() != 0 ? "已归档" : "可用",
                            .updated_at = query.value(1).toLongLong(),
                            .index_size_bytes = 0,
                            .index_revision = QString("sqlite:%1:%2")
                                .arg(query.value(1).toLongLong())
                                .arg(query.value(2).toInt()),
                        });
                    }
                    if (query.lastError().isValid()) {
                        result.warnings.push_back("OpenCode 会话索引未能完整读取。");
                    } else {
                        result.available_sources.push_back("opencode");
                    }
                }
            }
        }
        database.close();
    }
    QSqlDatabase::removeDatabase(connection_name);
}

void read_workbuddy_database(const QString& path, LocalSessionReadResult& result) {
    if (!QFileInfo::exists(path)) return;

    const auto connection_name = QStringLiteral("agents-pc-workbuddy-%1")
        .arg(reinterpret_cast<quintptr>(&result));
    {
        auto database = QSqlDatabase::addDatabase("QSQLITE", connection_name);
        database.setDatabaseName(path);
        database.setConnectOptions("QSQLITE_OPEN_READONLY;QSQLITE_BUSY_TIMEOUT=1000");
        if (!database.open()) {
            result.warnings.push_back("WorkBuddy 会话索引暂时无法读取。");
        } else {
            {
                QSqlQuery query(database);
                query.setForwardOnly(true);
                if (!query.exec(
                        "SELECT id, status, COALESCE(last_activity_at, updated_at, created_at) "
                        "FROM sessions WHERE transport = 'local' AND deleted_at IS NULL "
                        "ORDER BY COALESCE(last_activity_at, updated_at, created_at) DESC")) {
                    result.warnings.push_back("WorkBuddy 会话索引结构暂不受支持。");
                } else {
                    while (query.next()) {
                        result.sessions.push_back({
                            .source = "WorkBuddy",
                            .session_id = query.value(0).toString(),
                            .status = query.value(1).toString(),
                            .updated_at = query.value(2).toLongLong(),
                            .index_size_bytes = 0,
                            .index_revision = QString("sqlite:%1:%2")
                                .arg(query.value(2).toLongLong())
                                .arg(query.value(1).toString().toUtf8().toHex()),
                        });
                    }
                    if (query.lastError().isValid()) {
                        result.warnings.push_back("WorkBuddy 会话索引未能完整读取。");
                    } else {
                        result.available_sources.push_back("workbuddy");
                    }
                }
            }
        }
        database.close();
    }
    QSqlDatabase::removeDatabase(connection_name);
}

}  // namespace

LocalSessionReadResult read_local_sessions() {
    LocalSessionReadResult result;
    const auto app_data = qEnvironmentVariable("APPDATA");
    const auto user_profile = qEnvironmentVariable("USERPROFILE");

    if (!app_data.isEmpty()) {
        read_opencode_database(
            QDir(app_data).filePath("rune-opencode.stable/opencode.sqlite"), result);
    }
    if (!user_profile.isEmpty()) {
        read_workbuddy_database(
            QDir(user_profile).filePath(".workbuddy/workbuddy.db"), result);
    }

    const auto profile = user_profile.isEmpty() ? QDir::homePath() : user_profile;
    const auto roots = agents_pc_team::core::discover_windows_session_roots(profile.toStdWString());
    const auto scan = agents_pc_team::core::scan_session_metadata(roots);
    for (const auto& warning : scan.warnings) {
        result.warnings.append(QString::fromStdString(warning));
    }
    for (const auto kind : scan.complete_sources) {
        result.available_sources.push_back(QString::fromUtf8(agents_pc_team::core::to_string(kind).data()));
    }
    for (const auto& entry : scan.entries) {
        result.sessions.push_back({
            .source = QString::fromUtf8(agents_pc_team::core::to_string(entry.source).data()),
            .session_id = QString::fromStdString(entry.source_session_id),
            .status = "本机索引",
            .updated_at = agents_pc_team::core::to_unix_milliseconds(entry.index_modified_at),
            .index_size_bytes = entry.index_size_bytes,
            .index_revision = QString("%1:%2")
                .arg(entry.index_size_bytes)
                .arg(agents_pc_team::core::to_unix_milliseconds(entry.index_modified_at)),
        });
    }

    std::sort(result.sessions.begin(), result.sessions.end(), [](const auto& left, const auto& right) {
        return left.updated_at > right.updated_at;
    });
    return result;
}
