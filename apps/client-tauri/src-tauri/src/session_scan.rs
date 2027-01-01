use std::{
    collections::{BTreeMap, BTreeSet, btree_map::Entry},
    env, fs,
    io::ErrorKind,
    path::Path,
    time::{Duration, UNIX_EPOCH},
};

use rusqlite::{Connection, OpenFlags, Row};
use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

pub const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Source {
    Codex,
    DeepseekHarness,
    Opencode,
    Workbuddy,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::DeepseekHarness => "deepseek-harness",
            Self::Opencode => "opencode",
            Self::Workbuddy => "workbuddy",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Metadata {
    pub source: Source,
    pub source_session_id: String,
    pub index_revision: String,
    pub index_size_bytes: u64,
    pub source_updated_at: u64,
}

#[derive(Default)]
pub struct Scan {
    pub records: BTreeMap<(Source, String), Metadata>,
    pub complete_sources: BTreeSet<Source>,
    pub incomplete_sources: BTreeSet<Source>,
}

impl Scan {
    fn insert(&mut self, record: Metadata) -> bool {
        if !valid_identifier(&record.source_session_id, 512)
            || !valid_identifier(&record.index_revision, 256)
            || record.index_size_bytes > MAX_SAFE_INTEGER
            || record.source_updated_at > MAX_SAFE_INTEGER
        {
            return false;
        }
        let key = (record.source, record.source_session_id.clone());
        match self.records.entry(key) {
            Entry::Vacant(entry) => {
                entry.insert(record);
            }
            Entry::Occupied(mut entry) => {
                let previous = entry.get();
                if (record.source_updated_at, record.index_size_bytes)
                    > (previous.source_updated_at, previous.index_size_bytes)
                {
                    entry.insert(record);
                }
            }
        }
        true
    }

    fn finish_source(&mut self, source: Source, complete: bool) {
        if complete {
            self.complete_sources.insert(source);
        } else {
            self.incomplete_sources.insert(source);
        }
    }
}

pub fn valid_identifier(value: &str, limit: usize) -> bool {
    !value.is_empty()
        && value.encode_utf16().count() <= limit
        && !value
            .chars()
            .any(|ch| matches!(ch, '/' | '\\' | '\0'..='\x1f' | '\x7f'))
}

pub fn scan_windows() -> Scan {
    let profile = env::var_os("USERPROFILE").filter(|value| !value.is_empty());
    let app_data = env::var_os("APPDATA").filter(|value| !value.is_empty());
    scan_sources(
        profile.as_deref().map(Path::new),
        app_data.as_deref().map(Path::new),
    )
}

fn scan_sources(profile: Option<&Path>, app_data: Option<&Path>) -> Scan {
    let mut scan = Scan::default();
    if let Some(profile) = profile {
        scan_files(
            &mut scan,
            Source::Codex,
            &profile.join(".codex/sessions"),
            "rollout-",
            "jsonl",
        );
        scan_files(
            &mut scan,
            Source::DeepseekHarness,
            &profile.join(".dsh/storages/session_projcache/sessions"),
            "session-",
            "json",
        );
        scan_sqlite(
            &mut scan,
            Source::Workbuddy,
            &profile.join(".workbuddy/workbuddy.db"),
            "SELECT id, status, COALESCE(last_activity_at, updated_at, created_at)
             FROM sessions WHERE transport = 'local' AND deleted_at IS NULL",
            read_workbuddy_row,
        );
    }
    if let Some(app_data) = app_data {
        scan_sqlite(
            &mut scan,
            Source::Opencode,
            &app_data.join("rune-opencode.stable/opencode.sqlite"),
            "SELECT session_id, MAX(updated_ms), MAX(archived)
             FROM search_meta GROUP BY session_id",
            read_opencode_row,
        );
    }
    scan
}

fn scan_files(scan: &mut Scan, source: Source, root: &Path, prefix: &str, extension: &str) {
    match fs::metadata(root) {
        Ok(meta) if meta.is_dir() => {}
        Err(error) if error.kind() == ErrorKind::NotFound => return,
        _ => {
            scan.finish_source(source, false);
            return;
        }
    }

    let mut complete = true;
    for entry in WalkDir::new(root).min_depth(1) {
        let Ok(entry) = entry else {
            complete = false;
            continue;
        };
        let path = entry.path();
        let Some(id) = path.file_stem().and_then(|stem| stem.to_str()) else {
            if entry.file_type().is_file() || entry.file_type().is_symlink() {
                complete = false;
            }
            continue;
        };
        if !id.starts_with(prefix)
            || path.extension().and_then(|value| value.to_str()) != Some(extension)
        {
            continue;
        }
        // Match the Qt scanner: do not traverse linked directories, but stat linked session files.
        let Ok(metadata) = fs::metadata(path) else {
            complete = false;
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        let Some(updated_at) = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .and_then(|since_epoch| u64::try_from(since_epoch.as_millis()).ok())
        else {
            complete = false;
            continue;
        };
        let size = metadata.len();
        complete &= scan.insert(Metadata {
            source,
            source_session_id: id.to_owned(),
            index_revision: format!("{size}:{updated_at}"),
            index_size_bytes: size,
            source_updated_at: updated_at,
        });
    }
    scan.finish_source(source, complete);
}

fn scan_sqlite(
    scan: &mut Scan,
    source: Source,
    path: &Path,
    query: &str,
    read_record: fn(&Row<'_>) -> rusqlite::Result<Metadata>,
) {
    match fs::metadata(path) {
        Ok(meta) if meta.is_file() => {}
        Err(error) if error.kind() == ErrorKind::NotFound => return,
        _ => {
            scan.finish_source(source, false);
            return;
        }
    }

    let result = (|| -> rusqlite::Result<bool> {
        let database = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        database.busy_timeout(Duration::from_secs(1))?;
        let mut query = database.prepare(query)?;
        let rows = query.query_map([], read_record)?;
        let mut complete = true;
        for row in rows {
            match row {
                Ok(record) => complete &= scan.insert(record),
                Err(_) => complete = false,
            }
        }
        Ok(complete)
    })();
    scan.finish_source(source, result.unwrap_or(false));
}

fn updated_at(row: &Row<'_>, column: usize) -> rusqlite::Result<u64> {
    let value = row.get::<_, Option<i64>>(column)?.unwrap_or(0);
    u64::try_from(value).map_err(|_| rusqlite::Error::IntegralValueOutOfRange(column, value))
}

fn read_opencode_row(row: &Row<'_>) -> rusqlite::Result<Metadata> {
    let updated_at = updated_at(row, 1)?;
    let archived: i64 = row.get::<_, Option<i64>>(2)?.unwrap_or(0);
    Ok(Metadata {
        source: Source::Opencode,
        source_session_id: row.get(0)?,
        index_revision: format!("sqlite:{updated_at}:{archived}"),
        index_size_bytes: 0,
        source_updated_at: updated_at,
    })
}

fn read_workbuddy_row(row: &Row<'_>) -> rusqlite::Result<Metadata> {
    let updated_at = updated_at(row, 2)?;
    let status = row.get::<_, Option<String>>(1)?.unwrap_or_default();
    let status_hex: String = status.bytes().map(|byte| format!("{byte:02x}")).collect();
    Ok(Metadata {
        source: Source::Workbuddy,
        source_session_id: row.get(0)?,
        index_revision: format!("sqlite:{updated_at}:{status_hex}"),
        index_size_bytes: 0,
        source_updated_at: updated_at,
    })
}
