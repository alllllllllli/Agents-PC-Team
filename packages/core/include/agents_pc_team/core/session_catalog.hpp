#pragma once

#include <cstdint>
#include <filesystem>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

#include "agents_pc_team/team_model.hpp"

namespace agents_pc_team::core {

enum class SessionSourceKind {
    codex,
    opencode,
    deepseek_harness,
    workbuddy,
};

struct SessionSourceRoot {
    SessionSourceKind kind;
    std::filesystem::path root;
};

struct SessionIndexEntry {
    SessionSourceKind source;
    std::string source_session_id;
    std::filesystem::path index_path;
    std::optional<std::filesystem::path> transcript_path;
    std::uint64_t index_size_bytes;
    std::filesystem::file_time_type index_modified_at;
};

struct SessionScanResult {
    std::vector<SessionIndexEntry> entries;
    std::vector<std::string> warnings;
    std::set<SessionSourceKind> complete_sources;
};

std::string_view to_string(SessionSourceKind kind) noexcept;

contracts::Milliseconds to_unix_milliseconds(std::filesystem::file_time_type value);

// This first implementation scans known metadata roots without opening transcripts.
// Missing and unreadable roots are returned as warnings so a partial index is explicit.
SessionScanResult scan_session_metadata(const std::vector<SessionSourceRoot>& roots);

// Returns only conventional roots that exist on this device. App-specific roots are
// supplied by the caller after discovery or user configuration.
std::vector<SessionSourceRoot> discover_windows_session_roots(
    const std::filesystem::path& user_profile);

// Converts locally discovered metadata into an account-owned, path-free index
// snapshot. File paths and transcript contents remain on the source device.
contracts::SessionIndexSnapshot make_session_index_snapshot(
    const SessionScanResult& scan,
    std::string account_id,
    std::string device_id,
    contracts::Milliseconds generated_at);

}  // namespace agents_pc_team::core
