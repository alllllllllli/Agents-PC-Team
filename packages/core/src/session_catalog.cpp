#include "agents_pc_team/core/session_catalog.hpp"

#include <algorithm>
#include <chrono>
#include <system_error>
#include <utility>

namespace agents_pc_team::core {
namespace {

std::string path_error(std::string_view prefix, const std::error_code& error) {
    return std::string(prefix) + ": " + error.message();
}

contracts::SessionSource contract_source(SessionSourceKind kind) {
    switch (kind) {
        case SessionSourceKind::deepseek_harness:
            return contracts::SessionSource::deepseek_harness;
        case SessionSourceKind::codex:
            return contracts::SessionSource::codex;
        case SessionSourceKind::opencode:
            return contracts::SessionSource::opencode;
        case SessionSourceKind::workbuddy:
            return contracts::SessionSource::workbuddy;
    }
    return contracts::SessionSource::deepseek_harness;
}

}  // namespace

std::string_view to_string(SessionSourceKind kind) noexcept {
    switch (kind) {
        case SessionSourceKind::codex:
            return "codex";
        case SessionSourceKind::opencode:
            return "opencode";
        case SessionSourceKind::deepseek_harness:
            return "deepseek-harness";
        case SessionSourceKind::workbuddy:
            return "workbuddy";
    }
    return "unknown";
}

contracts::Milliseconds to_unix_milliseconds(std::filesystem::file_time_type value) {
#if defined(_WIN32)
    const auto system_time = std::chrono::clock_cast<std::chrono::system_clock>(value);
#else
    const auto system_time = std::chrono::file_clock::to_sys(value);
#endif
    return std::chrono::duration_cast<std::chrono::milliseconds>(
               system_time.time_since_epoch())
        .count();
}

contracts::SessionIndexSnapshot make_session_index_snapshot(
    const SessionScanResult& scan,
    std::string account_id,
    std::string device_id,
    contracts::Milliseconds generated_at) {
    contracts::SessionIndexSnapshot snapshot;
    snapshot.account_id = std::move(account_id);
    snapshot.device_id = std::move(device_id);
    snapshot.generated_at = generated_at;
    snapshot.sessions.reserve(scan.entries.size());

    for (const auto& entry : scan.entries) {
        const auto source_name = to_string(entry.source);
        const auto session_id = snapshot.device_id + "/" + std::string(source_name) + "/" +
                                entry.source_session_id;
        const auto updated_at = to_unix_milliseconds(entry.index_modified_at);

        snapshot.sessions.push_back(contracts::SessionIndexRecord{
            .id = session_id,
            .account_id = snapshot.account_id,
            .device_id = snapshot.device_id,
            .source = contract_source(entry.source),
            .source_session_id = entry.source_session_id,
            .index_revision = std::to_string(entry.index_size_bytes) + ":" +
                              std::to_string(updated_at),
            .index_size_bytes = entry.index_size_bytes,
            .source_updated_at = updated_at,
            .synced_at = 0,
        });
    }

    return snapshot;
}

SessionScanResult scan_session_metadata(const std::vector<SessionSourceRoot>& roots) {
    SessionScanResult result;
    std::set<SessionSourceKind> incomplete_sources;
    std::error_code error;

    for (const auto& source : roots) {
        result.complete_sources.insert(source.kind);
        const auto warn = [&](std::string message) {
            incomplete_sources.insert(source.kind);
            result.warnings.push_back(std::move(message));
        };
        error.clear();
        if (!std::filesystem::exists(source.root, error)) {
            if (error) {
                warn(path_error("Unable to inspect a session source", error));
            } else {
                warn("A configured session source was not found");
            }
            continue;
        }

        if (!std::filesystem::is_directory(source.root, error)) {
            warn("A configured session source is not a directory");
            continue;
        }

        std::filesystem::recursive_directory_iterator iterator(
            source.root, std::filesystem::directory_options::none, error);
        const std::filesystem::recursive_directory_iterator end;
        if (error) {
            warn(path_error("Unable to scan a session source", error));
            continue;
        }

        while (iterator != end) {
            const bool is_regular_file = iterator->is_regular_file(error);
            if (error) {
                warn(path_error("Unable to inspect a session source entry", error));
                error.clear();
            } else if (is_regular_file) {
                const auto index_path = iterator->path();
                const auto filename = index_path.filename().string();
                const bool is_supported_index =
                    (source.kind == SessionSourceKind::deepseek_harness &&
                     index_path.extension() == ".json" &&
                     filename.rfind("session-", 0) == 0) ||
                    (source.kind == SessionSourceKind::codex &&
                     index_path.extension() == ".jsonl" &&
                     filename.rfind("rollout-", 0) == 0);
                if (is_supported_index) {
                    const auto modified_at = std::filesystem::last_write_time(index_path, error);
                    if (error) {
                        warn(path_error("Unable to read session index metadata", error));
                        error.clear();
                    } else {
                        const auto index_size_bytes = std::filesystem::file_size(index_path, error);
                        if (error) {
                            warn(path_error("Unable to read session index size", error));
                            error.clear();
                        } else {
                            result.entries.push_back(SessionIndexEntry{
                                .source = source.kind,
                                .source_session_id = index_path.stem().string(),
                                .index_path = index_path,
                                .transcript_path = std::nullopt,
                                .index_size_bytes = index_size_bytes,
                                .index_modified_at = modified_at,
                            });
                        }
                    }
                }
            }

            iterator.increment(error);
            if (error) {
                warn(path_error("Unable to scan a session source", error));
                error.clear();
            }
        }
    }

    for (const auto source : incomplete_sources) {
        result.complete_sources.erase(source);
    }
    std::sort(result.entries.begin(), result.entries.end(), [](const auto& left, const auto& right) {
        if (left.index_modified_at != right.index_modified_at) {
            return left.index_modified_at > right.index_modified_at;
        }
        return left.index_path < right.index_path;
    });
    return result;
}

std::vector<SessionSourceRoot> discover_windows_session_roots(const std::filesystem::path& user_profile) {
    std::vector<SessionSourceRoot> roots;
    const auto add_if_exists = [&roots](SessionSourceKind kind, std::filesystem::path path) {
        std::error_code error;
        if (std::filesystem::is_directory(path, error) && !error) {
            roots.push_back(SessionSourceRoot{kind, std::move(path)});
        }
    };

    add_if_exists(SessionSourceKind::deepseek_harness,
                  user_profile / ".dsh" / "storages" / "session_projcache" / "sessions");
    add_if_exists(SessionSourceKind::codex, user_profile / ".codex" / "sessions");
    return roots;
}

}  // namespace agents_pc_team::core
