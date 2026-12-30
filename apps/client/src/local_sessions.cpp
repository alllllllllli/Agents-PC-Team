#include "local_sessions.hpp"

#include "agents_pc_team/core/session_catalog.hpp"

#include <QDir>
#include <QFileInfo>
#include <QSqlDatabase>
#include <QSqlError>
#include <QSqlQuery>
#include <QVariant>

#include <algorithm>

#ifdef Q_OS_ANDROID
#include <QCoreApplication>
#include <QJniObject>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#endif

#ifdef Q_OS_WIN
#include <QProcess>
#include <QRegularExpression>
#include <QStandardPaths>
#include <qt_windows.h>
#endif

namespace {

#ifdef Q_OS_ANDROID
constexpr char dsh_import_class[] = "team/agentspc/DshSessionImport";

void read_dsh_import(LocalSessionReadResult& result) {
    const auto context = QNativeInterface::QAndroidApplication::context();
    const auto data = QJniObject::callStaticObjectMethod(dsh_import_class, "read",
        "(Landroid/content/Context;)Ljava/lang/String;", context.object());
    const auto document = QJsonDocument::fromJson(data.toString().toUtf8());
    if (!document.isArray()) {
        result.warnings.push_back("无法读取已导入的 DeepSeek Harness 索引。");
        return;
    }

    // A workspace export may contain only a subset of sessions. It cannot authorize tombstones.
    for (const auto value : document.array()) {
        const auto row = value.toObject();
        const auto time = row.value("updated_at").toInteger();
        result.sessions.push_back({
            .source = "deepseek-harness",
            .session_id = row.value("id").toString(),
            .status = "已导入索引",
            .updated_at = time,
            .index_revision = QString("dsh-export:%1").arg(time),
        });
    }
}
#else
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
#endif

}  // namespace

LocalSessionReadResult read_local_sessions() {
    LocalSessionReadResult result;
#ifdef Q_OS_ANDROID
    read_dsh_import(result);
#else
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
#endif

    std::sort(result.sessions.begin(), result.sessions.end(), [](const auto& left, const auto& right) {
        return left.updated_at > right.updated_at;
    });
    return result;
}

#ifdef Q_OS_ANDROID
int import_dsh_session_backup(const QUrl& document) {
    if (document.scheme() != "content") return -1;
    const auto context = QNativeInterface::QAndroidApplication::context();
    const auto uri = QJniObject::fromString(document.toString(QUrl::FullyEncoded));
    return QJniObject::callStaticMethod<jint>(dsh_import_class, "importBackup",
        "(Landroid/content/Context;Ljava/lang/String;)I", context.object(), uri.object<jstring>());
}
#endif

#ifdef Q_OS_WIN
QString local_codex_resume_id(const LocalSessionSummary& session) {
    if (session.source != "codex") return {};

    // Keep the rollout name as the synchronized identifier. Only the local CLI needs the UUID.
    static const QRegularExpression rollout_name(
        R"(\Arollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})\z)");
    return rollout_name.match(session.session_id).captured(1);
}

QString start_local_codex_session(const QString& resume_id) {
    QString executable;
    const auto npm_shim = QStandardPaths::findExecutable("codex.cmd");
    if (!npm_shim.isEmpty()) {
        const auto npm_executable = QFileInfo(npm_shim).dir().filePath(
            "node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/"
            "vendor/x86_64-pc-windows-msvc/bin/codex.exe");
        if (QFileInfo(npm_executable).isFile()) executable = npm_executable;
    }
    if (executable.isEmpty()) executable = QStandardPaths::findExecutable("codex.exe");
    if (executable.isEmpty()) return "找不到 Codex CLI。请安装 Codex 并将其加入 PATH。";

    QProcess process;
    process.setProgram(executable);
    process.setArguments({"resume", "--all", resume_id});
    process.setWorkingDirectory(QDir::homePath());
    process.setCreateProcessArgumentsModifier([](QProcess::CreateProcessArguments* args) {
        args->flags &= ~(CREATE_NO_WINDOW | DETACHED_PROCESS);
        args->flags |= CREATE_NEW_CONSOLE;
        args->inheritHandles = false;
        args->startupInfo->dwFlags &= ~(STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW);
    });
    if (!process.startDetached()) return "无法在 Windows 终端启动 Codex。";
    return {};
}

QUrl local_desktop_session_url(const LocalSessionSummary& session) {
    static const QRegularExpression opencode_id(R"(\Ases_[A-Za-z0-9_-]{1,252}\z)");
    static const QRegularExpression workbuddy_id(
        R"(\A[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\z)");
    if (session.source == "OpenCode" && opencode_id.match(session.session_id).hasMatch()) {
        return QUrl("opencode://session/" + session.session_id);
    }
    if (session.source == "WorkBuddy" && workbuddy_id.match(session.session_id).hasMatch()) {
        return QUrl("workbuddy://chat/" + session.session_id);
    }
    return {};
}
#endif
