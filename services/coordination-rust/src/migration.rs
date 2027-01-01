use std::{
    error::Error,
    fs::{self, DirBuilder, File, Metadata},
    io,
    path::{Path, PathBuf},
    time::SystemTime,
};

use rusqlite::{Connection, OpenFlags};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{devices::Devices, sessions::Sessions, workflow::Workflow};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

const WORKFLOW_DB: &str = "team.db";
const RUST_WORKFLOW_DB: &str = "rust-workflow.sqlite";
const DEVICES_DB: &str = "team.db.team.sqlite";
const SESSIONS_DB: &str = "team.db.session-index.sqlite";
const DATABASES: [(&str, &str); 3] = [
    (WORKFLOW_DB, RUST_WORKFLOW_DB),
    (DEVICES_DB, DEVICES_DB),
    (SESSIONS_DB, SESSIONS_DB),
];

struct SnapshotFile {
    source: PathBuf,
    staged: PathBuf,
    modified: SystemTime,
    length: u64,
}

impl SnapshotFile {
    fn new(source: PathBuf, staged: PathBuf) -> Result<Self> {
        let metadata = fs::symlink_metadata(&source)?;
        require_regular_file(&source, &metadata)?;
        Ok(Self {
            source,
            staged,
            modified: metadata.modified()?,
            length: metadata.len(),
        })
    }

    fn copy(&self) -> Result<()> {
        let mut source = File::open(&self.source)?;
        let mut staged = File::create_new(&self.staged)?;
        io::copy(&mut source, &mut staged)?;
        staged.sync_all()?;
        Ok(())
    }

    fn verify_copy(&self) -> Result<()> {
        let metadata = fs::symlink_metadata(&self.source)?;
        require_regular_file(&self.source, &metadata)?;
        if metadata.len() != self.length
            || metadata.modified()? != self.modified
            || digest(&self.source)? != digest(&self.staged)?
        {
            return Err(format!(
                "Backup changed while being copied: {}",
                self.source.display()
            )
            .into());
        }
        Ok(())
    }
}

fn require_regular_file(path: &Path, metadata: &Metadata) -> Result<()> {
    if !metadata.file_type().is_file() {
        return Err(format!(
            "The migration input must be a regular file: {}",
            path.display()
        )
        .into());
    }
    Ok(())
}

fn digest(path: &Path) -> Result<[u8; 32]> {
    let mut hash = Sha256::new();
    io::copy(&mut File::open(path)?, &mut hash)?;
    Ok(hash.finalize().into())
}

fn optional_metadata(path: &Path) -> io::Result<Option<Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn require_clean_snapshot(source: &Path) -> Result<()> {
    for (database, _) in DATABASES {
        for suffix in ["-wal", "-shm", "-journal"] {
            if optional_metadata(&source.join(format!("{database}{suffix}")))?.is_some() {
                return Err(format!(
                    "Found {database}{suffix}. Start and cleanly stop Node with a disposable copy, then make a new stopped backup"
                ).into());
            }
        }
    }
    if optional_metadata(&source.join(RUST_WORKFLOW_DB))?.is_some() {
        return Err("The source already contains Rust coordination data".into());
    }
    Ok(())
}

fn audit_copies(source: &Path, staged: &Path) -> Result<Vec<SnapshotFile>> {
    let audit = source.join("audit");
    let Some(metadata) = optional_metadata(&audit)? else {
        return Ok(Vec::new());
    };
    if !metadata.file_type().is_dir() {
        return Err("The Node audit directory must be a regular directory".into());
    }
    let staged_audit = staged.join("audit");
    create_private_directory(&staged_audit)?;
    fs::read_dir(audit)?
        .map(|entry| {
            let entry = entry?;
            SnapshotFile::new(entry.path(), staged_audit.join(entry.file_name()))
        })
        .collect()
}

fn create_private_directory(path: &Path) -> io::Result<()> {
    let mut builder = DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.recursive(false).create(path)
}

struct StagingDirectory(PathBuf);

impl Drop for StagingDirectory {
    fn drop(&mut self) {
        // The unique directory beside the target is the only tree this importer removes.
        if let (Ok(resolved), Ok(metadata)) = (self.0.canonicalize(), fs::symlink_metadata(&self.0))
            && resolved == self.0
            && metadata.file_type().is_dir()
        {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

fn open_checked(path: &Path, required_tables: &[&str]) -> Result<Connection> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.execute_batch("PRAGMA trusted_schema = OFF;")?;
    let integrity: String = db.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
    if integrity != "ok" {
        return Err(format!("SQLite integrity check failed for {}", path.display()).into());
    }
    if db
        .prepare("PRAGMA foreign_key_check")?
        .query([])?
        .next()?
        .is_some()
    {
        return Err(format!("SQLite foreign key check failed for {}", path.display()).into());
    }
    for table in required_tables {
        let found: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1)",
            [table],
            |row| row.get(0),
        )?;
        if !found {
            return Err(format!("Missing Node table {table} in {}", path.display()).into());
        }
    }
    Ok(db)
}

fn require_owner_account(db: &Connection, sql: &str, account: &str) -> Result<()> {
    if db.query_row(sql, [account], |row| row.get::<_, bool>(0))? {
        return Err("The snapshot contains records outside its owner account".into());
    }
    Ok(())
}

fn validate_snapshot(data: &Path) -> Result<String> {
    let device_path = data.join(DEVICES_DB);
    let devices = open_checked(
        &device_path,
        &[
            "product_owner",
            "product_pairing_code",
            "product_device",
            "product_agent",
        ],
    )?;
    let account: String = devices.query_row(
        "SELECT account_id FROM product_owner WHERE singleton = 1",
        [],
        |row| row.get(0),
    )?;
    require_owner_account(
        &devices,
        "SELECT EXISTS(
        SELECT 1 FROM product_device WHERE account_id <> ?1
        UNION ALL SELECT 1 FROM product_agent WHERE account_id <> ?1
    )",
        &account,
    )?;
    drop(devices);

    let sessions_path = data.join(SESSIONS_DB);
    let sessions = open_checked(
        &sessions_path,
        &[
            "session_index_record",
            "session_index_event",
            "session_index_batch",
            "session_index_device_cursor",
            "session_index_account_cursor",
        ],
    )?;
    require_owner_account(
        &sessions,
        "SELECT EXISTS(
        SELECT 1 FROM session_index_record WHERE account_id <> ?1
        UNION ALL SELECT 1 FROM session_index_event WHERE account_id <> ?1
        UNION ALL SELECT 1 FROM session_index_batch WHERE account_id <> ?1
        UNION ALL SELECT 1 FROM session_index_device_cursor WHERE account_id <> ?1
        UNION ALL SELECT 1 FROM session_index_account_cursor WHERE account_id <> ?1
    )",
        &account,
    )?;
    drop(sessions);

    let workflow_path = data.join(RUST_WORKFLOW_DB);
    let workflow = open_checked(
        &workflow_path,
        &[
            "meta",
            "task",
            "evidence",
            "dispatch",
            "event",
            "blob",
            "ack",
            "cursor",
            "session_request",
            "product_task_assignment",
            "product_subagent_task",
            "product_task_memory",
            "product_task_evidence_input",
            "product_swarm_message",
            "product_customer_request",
            "product_customer_clarification",
            "product_customer_plan",
            "product_customer_plan_task",
        ],
    )?;
    let schema_version: String = workflow.query_row(
        "SELECT value FROM meta WHERE key = 'schema_version'",
        [],
        |row| row.get(0),
    )?;
    if schema_version != "5" {
        return Err("This importer requires the current Node product schema (version 5)".into());
    }
    require_owner_account(
        &workflow,
        "SELECT EXISTS(
        SELECT 1 FROM product_customer_request WHERE account_id <> ?1
    )",
        &account,
    )?;
    let legacy_pending: bool = workflow.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM session_request WHERE state = 'pending'
            UNION ALL
            SELECT 1 FROM task t LEFT JOIN product_task_assignment a USING(task_id)
            WHERE a.task_id IS NULL AND t.lifecycle NOT IN ('done', 'canceled')
        )",
        [],
        |row| row.get(0),
    )?;
    if legacy_pending {
        return Err("Resolve active legacy board work in Node before migrating this backup".into());
    }
    let active_memory: bool = workflow.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM product_task_memory m JOIN task t USING(task_id)
            WHERE t.lifecycle NOT IN ('done', 'canceled')
        )",
        [],
        |row| row.get(0),
    )?;
    if active_memory {
        return Err("Finish tasks using OpenViking in Node before migrating this backup".into());
    }
    drop(workflow);

    // Exercise the normal Rust database initialization on the staged copy before publishing it.
    drop(Devices::open(&device_path, &account)?);
    drop(Sessions::open(&sessions_path)?);
    drop(Workflow::open(&workflow_path)?);
    Ok(account)
}

pub(crate) fn migrate(source: &Path, destination: &Path) -> Result<()> {
    let source = source.canonicalize()?;
    let source_data = source.join("coordination");
    if !fs::symlink_metadata(&source_data)?.file_type().is_dir() {
        return Err("The source must contain a regular coordination directory".into());
    }
    let parent = destination
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
        .canonicalize()?;
    let name = destination
        .file_name()
        .ok_or("Specify a name for the new Rust data directory")?;
    let destination = parent.join(name);
    if destination.starts_with(&source) || optional_metadata(&destination)?.is_some() {
        return Err("The Rust data directory must be new and outside the backup".into());
    }

    require_clean_snapshot(&source_data)?;
    let stage = parent.join(format!(".agents-pc-team-import-{}", Uuid::new_v4()));
    create_private_directory(&stage)?;
    let stage = StagingDirectory(stage);
    let staged_data = stage.0.join("coordination");
    create_private_directory(&staged_data)?;
    let mut files = DATABASES
        .iter()
        .map(|(from, to)| SnapshotFile::new(source_data.join(from), staged_data.join(to)))
        .collect::<Result<Vec<_>>>()?;
    files.extend(audit_copies(&source_data, &staged_data)?);
    for file in &files {
        file.copy()?;
    }
    for file in &files {
        file.verify_copy()?;
    }
    require_clean_snapshot(&source_data)?;
    let account = validate_snapshot(&staged_data)?;

    // Create the final root exclusively and expose its coordination directory only after validation.
    create_private_directory(&destination)?;
    if let Err(error) = fs::rename(&staged_data, destination.join("coordination")) {
        let _ = fs::remove_dir(&destination);
        return Err(error.into());
    }
    println!("Imported Node backup into {}", destination.display());
    println!("Use AGENTS_PC_TEAM_OWNER_ACCOUNT_ID={account} when starting Rust.");
    Ok(())
}
