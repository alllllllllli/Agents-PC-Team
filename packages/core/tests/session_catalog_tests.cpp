#include "agents_pc_team/core/session_catalog.hpp"

#include <chrono>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

void require(bool condition, const std::string& message) {
    if (!condition) {
        throw std::runtime_error(message);
    }
}

void test_metadata_scan_does_not_require_transcript_reads() {
    const auto unique_part = std::to_string(
        std::chrono::steady_clock::now().time_since_epoch().count());
    const auto root = std::filesystem::temp_directory_path() / ("agents-pc-team-" + unique_part);
    std::filesystem::create_directories(root);
    const auto index_path = root / "session-example.json";
    {
        std::ofstream index(index_path);
        index << "{\"id\":\"example\"}";
    }

    const auto result = agents_pc_team::core::scan_session_metadata(
        {{agents_pc_team::core::SessionSourceKind::deepseek_harness, root}});
    require(result.entries.size() == 1, "Expected one DSH metadata index");
    require(result.entries.front().source_session_id == "session-example",
            "Expected the source filename as metadata session ID");
    require(!result.entries.front().transcript_path.has_value(),
            "Metadata scan must not claim a transcript association it has not parsed");

    std::filesystem::remove_all(root);
}

void test_missing_root_returns_warning() {
    const auto root = std::filesystem::temp_directory_path() /
                      ("agents-pc-team-root-does-not-exist-" +
                       std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
    const auto result = agents_pc_team::core::scan_session_metadata(
        {{agents_pc_team::core::SessionSourceKind::codex, root}});
    require(result.entries.empty(), "Missing root must not create entries");
    require(!result.warnings.empty(), "Missing root must be visible to callers");
    require(result.warnings.front().find(root.string()) == std::string::npos,
            "Session source warnings must not expose local filesystem paths");
}

void test_non_directory_root_returns_warning_and_no_entries() {
    const auto unique_part = std::to_string(
        std::chrono::steady_clock::now().time_since_epoch().count());
    const auto root = std::filesystem::temp_directory_path() /
                      ("agents-pc-team-file-root-" + unique_part);
    {
        std::ofstream file(root);
        file << "not a directory";
    }

    const auto result = agents_pc_team::core::scan_session_metadata(
        {{agents_pc_team::core::SessionSourceKind::codex, root}});
    require(result.entries.empty(), "A file root must not create session entries");
    require(!result.warnings.empty(), "A non-directory source root must be visible to callers");
    require(result.warnings.front().find(root.string()) == std::string::npos,
            "Session source warnings must not expose local filesystem paths");

    std::filesystem::remove(root);
}

void test_failed_root_only_invalidates_completion_for_its_source() {
    using agents_pc_team::core::SessionSourceKind;
    const auto unique_part = std::to_string(
        std::chrono::steady_clock::now().time_since_epoch().count());
    const auto root = std::filesystem::temp_directory_path() / ("agents-pc-team-sources-" + unique_part);
    std::filesystem::create_directory(root);
    const auto result = agents_pc_team::core::scan_session_metadata({
        {SessionSourceKind::codex, root / "missing"},
        {SessionSourceKind::codex, root},
        {SessionSourceKind::deepseek_harness, root},
    });
    std::filesystem::remove(root);

    require(result.entries.empty(), "Empty readable roots should produce no entries");
    require(result.warnings.size() == 1, "Expected a warning for the missing root");
    require(result.complete_sources.size() == 1 &&
            result.complete_sources.contains(SessionSourceKind::deepseek_harness),
            "Only sources with all roots scanned can be used to detect deletions");
}

void test_account_index_snapshot_omits_local_paths_and_keeps_device_ownership() {
    const auto unique_part = std::to_string(
        std::chrono::steady_clock::now().time_since_epoch().count());
    const auto root = std::filesystem::temp_directory_path() / ("agents-pc-team-sync-" + unique_part);
    std::filesystem::create_directories(root);
    const auto index_path = root / "session-example.json";
    {
        std::ofstream index(index_path);
        index << "{\"id\":\"example\"}";
    }

    const auto scan = agents_pc_team::core::scan_session_metadata(
        {{agents_pc_team::core::SessionSourceKind::deepseek_harness, root}});
    const auto snapshot = agents_pc_team::core::make_session_index_snapshot(
        scan, "account-main", "device-windows", 2000);
    require(snapshot.account_id == "account-main", "Expected the authenticated account owner");
    require(snapshot.device_id == "device-windows", "Expected stable device ownership");
    require(snapshot.sessions.size() == 1, "Expected one account-level index record");
    const auto& record = snapshot.sessions.front();
    require(record.source == agents_pc_team::contracts::SessionSource::deepseek_harness,
            "Expected the product-facing DeepSeek Harness source name");
    require(record.id == "device-windows/deepseek-harness/session-example",
            "Expected a stable device-scoped session index ID");
    require(record.index_revision.find(':') != std::string::npos,
            "Expected metadata revision from size and modified time");
    require(record.synced_at == 0,
            "A local snapshot must not claim server acknowledgement before sync");
    require(record.id.find(root.string()) == std::string::npos,
            "Session index IDs must not contain local filesystem paths");

    std::filesystem::remove_all(root);
}

void test_codex_rollout_files_are_discovered_without_reading_content() {
    const auto unique_part = std::to_string(
        std::chrono::steady_clock::now().time_since_epoch().count());
    const auto root = std::filesystem::temp_directory_path() / ("agents-pc-team-codex-" + unique_part);
    std::filesystem::create_directories(root / "2026" / "12" / "26");
    const auto rollout_path = root / "2026" / "12" / "26" /
        "rollout-2026-12-26T10-00-00-00000000-0000-4000-8000-000000000000.jsonl";
    {
        std::ofstream rollout(rollout_path);
        rollout << "transcript content is not parsed by the metadata scanner\n";
    }

    const auto result = agents_pc_team::core::scan_session_metadata(
        {{agents_pc_team::core::SessionSourceKind::codex, root}});
    require(result.entries.size() == 1, "Expected one Codex rollout index");
    require(result.entries.front().source == agents_pc_team::core::SessionSourceKind::codex,
            "Expected Codex source kind");
    require(result.entries.front().source_session_id == rollout_path.stem().string(),
            "Expected rollout filename as metadata session ID");
    require(!result.entries.front().transcript_path.has_value(),
            "Metadata scan must not claim a transcript path it has not parsed");

    std::filesystem::remove_all(root);
}

}  // namespace

int main() {
    try {
        test_metadata_scan_does_not_require_transcript_reads();
        test_missing_root_returns_warning();
        test_non_directory_root_returns_warning_and_no_entries();
        test_failed_root_only_invalidates_completion_for_its_source();
        test_codex_rollout_files_are_discovered_without_reading_content();
        test_account_index_snapshot_omits_local_paths_and_keeps_device_ownership();
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
    return 0;
}
