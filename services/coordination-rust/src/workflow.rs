mod customer;
mod subagents;
mod swarm;

use std::collections::{HashMap, HashSet};

use agents_pc_team_contracts::{
    AgentRole, AgentStatus, Assignment, AssignmentDetail, AssignmentState, DevicePresence,
    Evidence, EvidenceDetail, EvidenceOutcome, Lease, ReviewDecision, Roster, RosterAgent, Runtime,
    Task, TaskLifecycle, WorkerAssignments,
};
use axum::http::StatusCode;
use rusqlite::{
    Connection, OptionalExtension, Params, Row, TransactionBehavior, params,
    types::{Type, ValueRef},
};
use serde::{Deserialize, de::value::StrDeserializer};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::api::{ApiError, Result};
use crate::db::{required_unsigned, stored_enum, unsigned};

const LEASE_MS: i64 = 90_000;
const MAX_EVIDENCE_BYTES: usize = 80_000;

pub fn migrate(db: &Connection) -> Result<()> {
    db.execute_batch(include_str!("workflow/schema.sql"))?;
    for (table, fields) in [
        (
            "task",
            &[
                ("ack_state", "TEXT NOT NULL DEFAULT 'none'"),
                ("ack_deadline_at", "INTEGER"),
                ("ack_at", "INTEGER"),
                ("lease_owner", "TEXT"),
                ("lease_until", "INTEGER"),
                ("stale", "INTEGER NOT NULL DEFAULT 0"),
                ("stale_at", "INTEGER"),
                ("lease_pid", "INTEGER"),
                ("lease_start_sec", "INTEGER"),
                ("lease_host", "TEXT"),
                ("require_independent_review", "INTEGER NOT NULL DEFAULT 0"),
                ("blocked_by", "TEXT NOT NULL DEFAULT '[]'"),
                ("write_scopes", "TEXT NOT NULL DEFAULT '[]'"),
            ][..],
        ),
        (
            "dispatch",
            &[("created_session", "INTEGER NOT NULL DEFAULT 0")][..],
        ),
        (
            "evidence",
            &[
                ("verified_by", "TEXT"),
                ("verified_at", "INTEGER"),
                ("acceptance_ref", "TEXT"),
                ("verification_method", "TEXT"),
            ][..],
        ),
        (
            "product_customer_request",
            &[(
                "collaboration_mode",
                "TEXT NOT NULL DEFAULT 'captain' CHECK (collaboration_mode IN ('captain', 'swarm'))",
            )][..],
        ),
    ] {
        let mut statement = db.prepare(&format!("PRAGMA table_info({table})"))?;
        let existing = statement
            .query_map([], |row| row.get::<_, String>(1))?
            .collect::<rusqlite::Result<HashSet<_>>>()?;
        for (field, declaration) in fields {
            if !existing.contains(*field) {
                db.execute_batch(&format!(
                    "ALTER TABLE {table} ADD COLUMN {field} {declaration}"
                ))?;
            }
        }
    }
    db.execute(
        "INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', '5')",
        [],
    )?;
    db.execute(
        "UPDATE meta SET value = '5' WHERE key = 'schema_version' AND CAST(value AS INTEGER) < 5",
        [],
    )?;
    Ok(())
}

fn error(status: StatusCode, code: &'static str, message: impl Into<String>) -> ApiError {
    ApiError::new(status, code, message)
}

fn invalid(message: impl Into<String>) -> ApiError {
    error(StatusCode::BAD_REQUEST, "INVALID_FIELD", message)
}

fn conflict(message: impl Into<String>) -> ApiError {
    error(StatusCode::CONFLICT, "CONFLICT", message)
}

fn not_found() -> ApiError {
    error(
        StatusCode::NOT_FOUND,
        "TASK_NOT_FOUND",
        "Task assignment or task was not found",
    )
}

fn unauthorized() -> ApiError {
    error(
        StatusCode::UNAUTHORIZED,
        "UNAUTHORIZED",
        "The authenticated device does not own this assignment",
    )
}

fn text(value: &Value, field: &str, max: usize) -> Result<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty() && value.encode_utf16().count() <= max)
        .map(str::to_owned)
        .ok_or_else(|| {
            invalid(format!(
                "{field} must be a nonempty string of at most {max} characters"
            ))
        })
}

fn id(body: &Value, field: &str) -> Result<String> {
    text(&body[field], field, 128)
}

fn query_id(query: &HashMap<String, String>, field: &str) -> Result<String> {
    text(&json!(query.get(field)), field, 128)
}

fn optional_text(value: &Value, field: &str, max: usize) -> Result<String> {
    if value.is_null() || value.as_str() == Some("") {
        return Ok(String::new());
    }
    text(value, field, max)
}

fn now() -> i64 {
    crate::db::now_ms()
}

fn row_object(row: &Row<'_>) -> rusqlite::Result<Value> {
    let statement = row.as_ref();
    let mut result = serde_json::Map::new();
    for index in 0..statement.column_count() {
        let value = match row.get_ref(index)? {
            ValueRef::Null => Value::Null,
            ValueRef::Integer(value) => json!(value),
            ValueRef::Real(value) => json!(value),
            ValueRef::Text(_) => json!(row.get::<_, String>(index)?),
            ValueRef::Blob(_) => return Err(rusqlite::Error::InvalidQuery),
        };
        result.insert(statement.column_name(index)?.to_owned(), value);
    }
    Ok(Value::Object(result))
}

fn rows(db: &Connection, sql: &str, args: impl Params) -> Result<Vec<Value>> {
    let mut statement = db.prepare(sql)?;
    let records = statement.query_map(args, row_object)?;
    Ok(records.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn event(db: &Connection, kind: &str, id: &str, actor: &str, payload: Value) -> Result<()> {
    db.execute(
        "INSERT INTO event(kind, task_id, actor, payload, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![kind, id, actor, payload.to_string(), now()],
    )?;
    Ok(())
}

fn get_task(db: &Connection, id: &str) -> Result<Task> {
    let mut task = db
        .query_row("SELECT * FROM task WHERE task_id = ?1", [id], task_row)
        .optional()?
        .ok_or_else(not_found)?;
    set_task_ready(db, &mut task)?;
    Ok(task)
}

fn task_row(row: &Row<'_>) -> rusqlite::Result<Task> {
    let version = required_unsigned(row, "version")?;
    let dependencies_column = row.as_ref().column_index("blocked_by")?;
    let blocked_by =
        serde_json::from_str(&row.get::<_, String>(dependencies_column)?).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                dependencies_column,
                Type::Text,
                Box::new(error),
            )
        })?;
    let write_scopes =
        serde_json::from_str(&row.get::<_, String>("write_scopes")?).unwrap_or_default();
    Ok(Task {
        task_id: row.get("task_id")?,
        title: row.get("title")?,
        brief: row.get("brief")?,
        acceptance: row.get("acceptance")?,
        lifecycle: stored_enum(row, "lifecycle")?,
        owner_session: row.get("owner_session")?,
        created_by: row.get("created_by")?,
        request_id: row.get("request_id")?,
        version,
        revision: version,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        ack_state: stored_enum(row, "ack_state")?,
        ack_deadline_at: row.get("ack_deadline_at")?,
        ack_at: row.get("ack_at")?,
        lease: Lease {
            owner: row.get("lease_owner")?,
            expires_at: row.get("lease_until")?,
            process_id: row.get("lease_pid")?,
            process_start_seconds: row.get("lease_start_sec")?,
            host: row.get("lease_host")?,
        },
        stale: row.get("stale")?,
        stale_at: row.get("stale_at")?,
        require_independent_review: row.get("require_independent_review")?,
        blocked_by,
        write_scopes,
        write_scope_warnings: Vec::new(),
        ready: true,
    })
}

fn set_task_ready(db: &Connection, task: &mut Task) -> Result<()> {
    for dependency in &task.blocked_by {
        let done: bool = db.query_row(
            "SELECT EXISTS (SELECT 1 FROM task WHERE task_id = ?1 AND lifecycle = 'done')",
            [dependency],
            |row| row.get(0),
        )?;
        if !done {
            task.ready = false;
            break;
        }
    }
    Ok(())
}

struct AssignmentRow {
    task_id: String,
    device_id: String,
    agent_id: String,
    runtime: Runtime,
    state: AssignmentState,
    attempt: Option<String>,
    evidence_id: Option<i64>,
    review_note: Option<String>,
}

impl AssignmentRow {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            task_id: row.get("task_id")?,
            device_id: row.get("device_id")?,
            agent_id: row.get("agent_id")?,
            runtime: stored_enum(row, "runtime")?,
            state: stored_enum(row, "state")?,
            attempt: row.get("attempt")?,
            evidence_id: row.get("evidence_id")?,
            review_note: row.get("review_note")?,
        })
    }
}

fn assignment_row(db: &Connection, id: &str) -> Result<AssignmentRow> {
    db.query_row(
        "SELECT * FROM product_task_assignment WHERE task_id = ?1",
        [id],
        AssignmentRow::read,
    )
    .optional()?
    .ok_or_else(not_found)
}

fn assignment_view(db: &Connection, assignment: AssignmentRow) -> Result<Assignment> {
    let task_id = &assignment.task_id;
    let child = child_parent(db, task_id)?;
    let root_task = child
        .as_ref()
        .and_then(|row| row["parent_task_id"].as_str())
        .unwrap_or(task_id);
    let collaboration_mode = db
        .query_row(
            "SELECT r.collaboration_mode FROM product_customer_request r
         WHERE r.task_id = ?1 OR r.sequence IN (
           SELECT request_sequence FROM product_customer_plan_task WHERE task_id = ?1
         )",
            [root_task],
            |row| stored_enum(row, "collaboration_mode"),
        )
        .optional()?
        .unwrap_or_default();
    Ok(Assignment {
        task: get_task(db, task_id)?,
        memory_refs: memory_refs(db, task_id)?,
        task_id: assignment.task_id,
        device_id: assignment.device_id,
        agent_id: assignment.agent_id,
        runtime: assignment.runtime,
        state: assignment.state,
        evidence_id: assignment
            .evidence_id
            .map(u64::try_from)
            .transpose()
            .map_err(|_| ApiError::internal("Invalid stored assignment evidence ID"))?,
        review_note: assignment.review_note,
        collaboration_mode,
        parent_task_id: child
            .as_ref()
            .and_then(|row| row["parent_task_id"].as_str())
            .map(str::to_owned),
        parent_agent_id: child
            .as_ref()
            .and_then(|row| row["parent_agent_id"].as_str())
            .map(str::to_owned),
    })
}

fn memory_refs(db: &Connection, task_id: &str) -> Result<Vec<String>> {
    let mut statement =
        db.prepare("SELECT uri FROM product_task_memory WHERE task_id = ?1 ORDER BY uri")?;
    let values = statement.query_map([task_id], |row| row.get::<_, String>(0))?;
    Ok(values.collect::<rusqlite::Result<_>>()?)
}

fn assert_no_memory(value: &Value) -> Result<()> {
    if value.is_null() || value.as_array().is_some_and(Vec::is_empty) {
        return Ok(());
    }
    if !value.is_array() {
        return Err(invalid("memory_refs must be an array"));
    }
    Err(error(
        StatusCode::SERVICE_UNAVAILABLE,
        "MEMORY_UNAVAILABLE",
        "OpenViking is not configured for this service",
    ))
}

fn child_parent(db: &Connection, task_id: &str) -> Result<Option<Value>> {
    Ok(db
        .query_row(
            "SELECT * FROM product_subagent_task WHERE task_id = ?1",
            [task_id],
            row_object,
        )
        .optional()?)
}

fn lead(directory: &Connection, account: &str) -> Result<String> {
    directory
        .query_row(
            "SELECT agent_id FROM product_agent WHERE account_id = ?1 AND role = 'lead'",
            [account],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| invalid("No lead agent is configured"))
}

fn target(directory: &Connection, account: &str, agent: &str) -> Result<Value> {
    directory.query_row(
        "SELECT a.device_id, a.status, a.role, a.current_task_id, d.last_seen_at
         FROM product_agent a JOIN product_device d ON d.account_id = a.account_id AND d.device_id = a.device_id
         WHERE a.account_id = ?1 AND a.agent_id = ?2 AND a.role <> 'lead' AND d.revoked_at IS NULL",
        params![account, agent], row_object,
    ).optional()?.ok_or_else(|| invalid("A lead and a member on a paired device are required"))
}

fn task_dependencies(db: &Connection, value: &Value) -> Result<Vec<String>> {
    let dependencies = if value.is_null() {
        &[][..]
    } else {
        value
            .as_array()
            .ok_or_else(|| invalid("blocked_by must be an array"))?
    };
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for dependency in dependencies {
        let dependency = text(dependency, "blocked_by", 200)?;
        if !seen.insert(dependency.clone()) {
            return Err(invalid("Duplicate task dependency"));
        }
        let lifecycle = db
            .query_row(
                "SELECT lifecycle FROM task WHERE task_id = ?1",
                [&dependency],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        if lifecycle
            .as_deref()
            .is_none_or(|lifecycle| lifecycle == "canceled")
        {
            return Err(not_found());
        }
        result.push(dependency);
    }
    Ok(result)
}

fn create_task(db: &Connection, body: &Value, request: Option<&str>, actor: &str) -> Result<Task> {
    let title = text(&body["title"], "title", 200)?;
    let brief = optional_text(&body["brief"], "brief", 4000)?;
    let acceptance = optional_text(&body["acceptance"], "acceptance", 4000)?;
    let blocked_by = task_dependencies(db, &body["blocked_by"])?;
    let prior = db
        .query_row(
            "SELECT task_id FROM task WHERE request_id = ?1",
            [request],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    if let Some(prior) = prior {
        let task = get_task(db, &prior)?;
        if task.title != title
            || task.brief != brief
            || task.acceptance != acceptance
            || task.blocked_by != blocked_by
        {
            return Err(conflict(
                "This request ID is already used by a different task",
            ));
        }
        return Ok(task);
    }
    let task_id = format!("t-{}", Uuid::new_v4().simple());
    db.execute(
        "INSERT INTO task(task_id, title, brief, acceptance, lifecycle, created_by, request_id, created_at, updated_at, blocked_by)
         VALUES (?1, ?2, ?3, ?4, 'open', ?5, ?6, ?7, ?7, ?8)",
        params![task_id, title, brief, acceptance, actor, request, now(), json!(blocked_by).to_string()],
    )?;
    event(
        db,
        "task.created",
        &task_id,
        actor,
        json!({"title": title, "request_id": request, "blocked_by": blocked_by, "write_scopes": [], "require_independent_review": 0}),
    )?;
    get_task(db, &task_id)
}

fn assign(
    db: &Connection,
    directory: &Connection,
    account: &str,
    body: &Value,
    customer: Option<&str>,
    plan: bool,
) -> Result<Assignment> {
    let request_id = id(body, "request_id")?;
    let agent = id(body, "agent_id")?;
    let runtime = parse_runtime(&body["runtime"], Runtime::Manual)?;
    assert_no_memory(&body["memory_refs"])?;
    let lead = lead(directory, account)?;
    let device = target(directory, account, &agent)?;
    let request_key = match customer {
        Some(customer) if plan => {
            format!("product-customer-plan:{}", json!([customer, request_id]))
        }
        Some(customer) => format!("product-customer:{}", json!([customer, request_id])),
        None => format!("product:{request_id}"),
    };
    let prior = db
        .query_row(
            "SELECT task_id FROM task WHERE request_id = ?1",
            [&request_key],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    let task = create_task(db, body, Some(&request_key), &lead)?;
    let task_id = task.task_id.as_str();
    if prior.is_some() {
        let existing = assignment_row(db, task_id)?;
        if existing.agent_id != agent
            || existing.runtime != runtime
            || !memory_refs(db, task_id)?.is_empty()
        {
            return Err(conflict(
                "This request ID is already used by a different assignment",
            ));
        }
        return assignment_view(db, existing);
    }
    if let Some(expected) = body.get("expected_device_id") {
        let active: bool = db.query_row(
            "SELECT EXISTS (SELECT 1 FROM product_task_assignment a JOIN task t ON t.task_id = a.task_id
                WHERE a.agent_id = ?1 AND a.device_id = ?2 AND a.state = 'running'
                  AND t.lifecycle = 'working' AND t.lease_owner = a.agent_id AND t.lease_until > ?3)",
            params![agent, device["device_id"].as_str(), now()], |row| row.get(0),
        )?;
        let stale_report: bool = device["status"] == "working"
            && db.query_row(
                "SELECT EXISTS (SELECT 1 FROM product_task_assignment WHERE task_id = ?1)",
                [device["current_task_id"].as_str()],
                |row| row.get(0),
            )?;
        if expected != &device["device_id"]
            || active
            || (device["status"] != "idle" && !stale_report)
            || plan
                && (device["role"] != "member"
                    || device["last_seen_at"].as_i64().unwrap_or(0) + 60_000 <= now())
        {
            return Err(conflict(
                "The scheduled member is no longer available on the expected device",
            ));
        }
    }
    let device_id = device["device_id"].as_str().expect("device ID");
    db.execute(
        "INSERT INTO product_task_assignment(task_id, device_id, agent_id, runtime, state)
         VALUES (?1, ?2, ?3, ?4, 'assigned')",
        params![task_id, device_id, agent, json!(runtime).as_str()],
    )?;
    if plan {
        for dependency in &task.blocked_by {
            db.execute(
                "INSERT INTO product_task_evidence_input VALUES (?1, ?2)",
                params![task_id, dependency],
            )?;
        }
    }
    event(
        db,
        "product.task.assigned",
        task_id,
        &lead,
        json!({"agent_id": agent, "device_id": device_id}),
    )?;
    assignment_view(db, assignment_row(db, task_id)?)
}

fn parse_wire_enum<'a, T: Deserialize<'a>>(value: &'a Value, message: &str) -> Result<T> {
    value
        .as_str()
        .and_then(|name| T::deserialize(StrDeserializer::<serde::de::value::Error>::new(name)).ok())
        .ok_or_else(|| invalid(message))
}

fn parse_runtime(value: &Value, default: Runtime) -> Result<Runtime> {
    if value.is_null() {
        return Ok(default);
    }
    parse_wire_enum(value, "runtime must be codex, opencode, or manual")
}

fn require_device_assignment(
    db: &Connection,
    directory: &Connection,
    account: &str,
    device: &str,
    assignment: &AssignmentRow,
) -> Result<()> {
    if assignment.device_id != device {
        return Err(unauthorized());
    }
    if let Some(child) = child_parent(db, &assignment.task_id)? {
        subagents::parent_lease(
            db,
            directory,
            account,
            device,
            child["parent_task_id"].as_str().expect("parent ID"),
            &child["parent_attempt"],
        )?;
        return Ok(());
    }
    if !agent_on_device(directory, account, device, &assignment.agent_id, false)? {
        return Err(unauthorized());
    }
    Ok(())
}

fn agent_on_device(
    directory: &Connection,
    account: &str,
    device: &str,
    agent: &str,
    member_only: bool,
) -> Result<bool> {
    Ok(directory.query_row(
        "SELECT EXISTS (SELECT 1 FROM product_agent WHERE account_id = ?1 AND device_id = ?2 AND agent_id = ?3
          AND (role = 'member' OR (NOT ?4 AND role = 'subagent')))",
        params![account, device, agent, member_only], |row| row.get(0),
    )?)
}

fn require_assignment(
    db: &Connection,
    directory: &Connection,
    account: &str,
    device: &str,
    body: &Value,
    attempt: bool,
) -> Result<(String, AssignmentRow, Task)> {
    let task_id = id(body, "task_id")?;
    let assignment = assignment_row(db, &task_id)?;
    require_device_assignment(db, directory, account, device, &assignment)?;
    if attempt
        && (assignment.attempt.is_none()
            || assignment.attempt.as_deref() != body["attempt"].as_str())
    {
        return Err(conflict("This execution attempt is no longer current"));
    }
    let task = get_task(db, &task_id)?;
    Ok((task_id, assignment, task))
}

fn lease_current(assignment: &AssignmentRow, task: &Task) -> bool {
    assignment.state == AssignmentState::Running
        && task.lifecycle == TaskLifecycle::Working
        && task.lease.owner.as_deref() == Some(assignment.agent_id.as_str())
        && task.lease.expires_at.unwrap_or(0) > now()
}

fn list_worker(
    db: &Connection,
    directory: &Connection,
    account: &str,
    device: &str,
) -> Result<Value> {
    let mut statement = db.prepare(
        "SELECT a.* FROM product_task_assignment a JOIN task t ON t.task_id = a.task_id
         WHERE a.device_id = ?1 AND a.state IN ('assigned', 'running')
           AND t.lifecycle NOT IN ('done', 'canceled')
         ORDER BY t.created_at, a.task_id",
    )?;
    let mut available = Vec::new();
    for row in statement.query_map([device], AssignmentRow::read)? {
        let row = row?;
        match require_device_assignment(db, directory, account, device, &row) {
            Ok(()) => (),
            Err(error)
                if matches!(
                    error.status(),
                    StatusCode::UNAUTHORIZED | StatusCode::CONFLICT
                ) =>
            {
                continue;
            }
            Err(error) => return Err(error),
        }
        let assignment = assignment_view(db, row)?;
        let task = &assignment.task;
        if task.ready
            && task.lifecycle != TaskLifecycle::Blocked
            && (task.lease.expires_at.unwrap_or(0) <= now()
                || (assignment.state == AssignmentState::Assigned
                    && task.lease.owner.as_deref() == Some(assignment.agent_id.as_str())))
        {
            available.push(assignment);
        }
    }
    Ok(json!(WorkerAssignments {
        assignments: available,
    }))
}

fn claim(
    db: &Connection,
    directory: &Connection,
    account: &str,
    device: &str,
    body: &Value,
) -> Result<Value> {
    let (task_id, assignment, task) =
        require_assignment(db, directory, account, device, body, false)?;
    if matches!(
        assignment.state,
        AssignmentState::Review | AssignmentState::Accepted
    ) || task.lifecycle.is_terminal()
        || (task.lease.expires_at.unwrap_or(0) > now()
            && (assignment.state == AssignmentState::Running
                || task.lease.owner.as_deref() != Some(assignment.agent_id.as_str())))
    {
        return Err(conflict("This assignment is already claimed or closed"));
    }
    if !task.ready {
        return Err(error(
            StatusCode::CONFLICT,
            "BLOCKED_BY_DEPS",
            "This assignment has unfinished task dependencies",
        ));
    }
    if task.lifecycle == TaskLifecycle::Blocked {
        return Err(error(
            StatusCode::CONFLICT,
            "TASK_NOT_READY",
            "The assignment is blocked",
        ));
    }
    let mut dependencies = Vec::new();
    let mut statement = db.prepare("SELECT dependency_id FROM product_task_evidence_input WHERE task_id = ?1 ORDER BY dependency_id")?;
    for dependency in statement.query_map([&task_id], |row| row.get::<_, String>(0))? {
        let dependency = dependency?;
        let detail = details(db, &dependency)?;
        let content = detail
            .evidence
            .as_ref()
            .and_then(|evidence| evidence.content.as_deref())
            .filter(|_| detail.assignment.state == AssignmentState::Accepted)
            .ok_or_else(|| conflict("A planned dependency is missing accepted evidence"))?;
        let excerpt: String = content.chars().take(4000).collect();
        dependencies.push(json!({"task_id": dependency, "title": detail.assignment.task.title, "truncated": excerpt.len() < content.len(), "content": excerpt}));
    }
    if assignment.state == AssignmentState::Running {
        close_children(
            db,
            &task_id,
            &assignment.agent_id,
            "Parent execution was reclaimed",
        )?;
    }
    let attempt = Uuid::new_v4().to_string();
    let agent = &assignment.agent_id;
    let time = now();
    db.execute(
        "UPDATE task SET lifecycle = 'working', owner_session = ?2, lease_owner = ?2, lease_until = ?3,
           updated_at = ?4, version = version + 1, lease_pid = NULL, lease_start_sec = NULL,
           lease_host = NULL, stale = 0, stale_at = NULL WHERE task_id = ?1",
        params![task_id, agent, time + LEASE_MS, time],
    )?;
    db.execute(
        "UPDATE product_task_assignment SET state = 'running', attempt = ?2, evidence_id = NULL WHERE task_id = ?1",
        params![task_id, attempt],
    )?;
    db.execute(
        "UPDATE product_swarm_message SET to_attempt = ?2
         WHERE to_task_id = ?1 AND to_attempt IS NULL AND to_agent_id = ?3 AND to_device_id = ?4",
        params![task_id, attempt, agent, device],
    )?;
    event(
        db,
        "task.claimed",
        &task_id,
        agent,
        json!({"lease_until": time + LEASE_MS}),
    )?;
    let mut result = json!({"assignment": assignment_view(db, assignment_row(db, &task_id)?)?, "attempt": attempt, "lease_ms": LEASE_MS});
    if !dependencies.is_empty() {
        result["dependency_evidence"] = json!(dependencies);
    }
    Ok(result)
}

fn renew(
    db: &Connection,
    directory: &Connection,
    account: &str,
    device: &str,
    body: &Value,
) -> Result<Value> {
    let (task_id, assignment, task) =
        require_assignment(db, directory, account, device, body, true)?;
    if !lease_current(&assignment, &task) {
        return Err(conflict("The execution lease has expired"));
    }
    let time = now();
    db.execute("UPDATE task SET lease_until = ?2, updated_at = ?3, version = version + 1 WHERE task_id = ?1",
        params![task_id, time + LEASE_MS, time])?;
    event(
        db,
        "lease.renewed",
        &task_id,
        &assignment.agent_id,
        json!({"lease_until": time + LEASE_MS}),
    )?;
    Ok(json!({"lease_ms": LEASE_MS}))
}

fn submit(
    db: &Connection,
    directory: &Connection,
    account: &str,
    device: &str,
    body: &Value,
) -> Result<Value> {
    let (task_id, assignment, task) =
        require_assignment(db, directory, account, device, body, true)?;
    if task.lifecycle == TaskLifecycle::Canceled {
        return Err(conflict("This assignment was canceled"));
    }
    let content = text(&body["evidence"], "evidence", MAX_EVIDENCE_BYTES)?;
    let invalid_evidence = || invalid("Evidence is too large or the outcome is unsupported");
    let outcome: EvidenceOutcome = parse_wire_enum(
        &body["outcome"],
        "Evidence is too large or the outcome is unsupported",
    )?;
    if content.len() > MAX_EVIDENCE_BYTES {
        return Err(invalid_evidence());
    }
    let note = if body["note"].is_null() {
        "Device execution evidence".to_owned()
    } else {
        text(&body["note"], "note", 2000)?
    };
    let hash = format!("{:x}", Sha256::digest(content.as_bytes()));
    if matches!(
        assignment.state,
        AssignmentState::Review | AssignmentState::Accepted
    ) {
        let detail = details(db, &task_id)?;
        if !detail.evidence.is_some_and(|detail| {
            let evidence = detail.evidence;
            evidence.ref_sha256.as_deref() == Some(hash.as_str())
                && evidence.outcome == outcome
                && evidence.note == note
        }) {
            return Err(conflict(
                "This execution attempt already submitted different evidence",
            ));
        }
        return Ok(json!({"assignment": assignment_view(db, assignment)?}));
    }
    if !lease_current(&assignment, &task) {
        return Err(conflict("The execution lease has expired"));
    }
    let children: bool = db.query_row(
        "SELECT EXISTS (SELECT 1 FROM product_subagent_task s JOIN task t ON t.task_id = s.task_id
         WHERE s.parent_task_id = ?1 AND t.lifecycle NOT IN ('done', 'canceled'))",
        [&task_id],
        |row| row.get(0),
    )?;
    if children {
        return Err(conflict(
            "Review or cancel outstanding subagent tasks before submitting",
        ));
    }
    let actor = &assignment.agent_id;
    let time = now();
    db.execute(
        "INSERT OR IGNORE INTO blob (sha256, size, bytes, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![hash, content.len() as i64, content.as_bytes(), time],
    )?;
    db.execute(
        "INSERT INTO evidence(task_id, actor, executed, outcome, admissible, note, evidence_ref, ref_sha256, ref_size, created_at)
         VALUES (?1, ?2, 1, ?3, 1, ?4, ?5, ?6, ?7, ?8)",
        params![task_id, actor, json!(outcome).as_str(), note, format!("blob://sha256:{hash}"), hash, content.len() as i64, time],
    )?;
    let evidence_id = db.last_insert_rowid();
    db.execute(
        "UPDATE product_task_assignment SET state = 'review', evidence_id = ?2 WHERE task_id = ?1",
        params![task_id, evidence_id],
    )?;
    event(
        db,
        "evidence.recorded",
        &task_id,
        actor,
        json!({"evidence_id": evidence_id, "outcome": outcome, "admissible": true, "ref_sha256": hash}),
    )?;
    Ok(json!({"assignment": assignment_view(db, assignment_row(db, &task_id)?)?}))
}

fn evidence_row(row: &Row<'_>) -> rusqlite::Result<Evidence> {
    Ok(Evidence {
        evidence_id: required_unsigned(row, "evidence_id")?,
        task_id: row.get("task_id")?,
        actor: row.get("actor")?,
        executed: row.get("executed")?,
        outcome: stored_enum(row, "outcome")?,
        admissible: row.get("admissible")?,
        reasons: row.get("reasons")?,
        note: row.get("note")?,
        evidence_ref: row.get("evidence_ref")?,
        ref_sha256: row.get("ref_sha256")?,
        ref_size: unsigned(row, "ref_size")?,
        created_at: row.get("created_at")?,
        verified_by: row.get("verified_by")?,
        verified_at: row.get("verified_at")?,
        acceptance_ref: row.get("acceptance_ref")?,
        verification_method: stored_enum(row, "verification_method")?,
    })
}

fn details(db: &Connection, task_id: &str) -> Result<AssignmentDetail> {
    let assignment = assignment_row(db, task_id)?;
    let evidence = if let Some(evidence_id) = assignment.evidence_id {
        db.query_row(
            "SELECT e.*, CAST(b.bytes AS TEXT) AS content FROM evidence e
             LEFT JOIN blob b ON b.sha256 = e.ref_sha256 WHERE e.evidence_id = ?1 AND e.task_id = ?2",
            params![evidence_id, task_id], |row| Ok(EvidenceDetail {
                evidence: evidence_row(row)?,
                content: row.get("content")?,
            }),
        ).optional()?
    } else {
        None
    };
    Ok(AssignmentDetail {
        assignment: assignment_view(db, assignment)?,
        evidence,
    })
}

fn review(db: &Connection, task_id: &str, body: &Value, reviewer: &str) -> Result<Value> {
    let assignment = assignment_row(db, task_id)?;
    let decision: ReviewDecision =
        parse_wire_enum(&body["decision"], "decision must be accept or return")?;
    let evidence_id = body["evidence_id"].as_i64();
    let evidence_matches = evidence_id.is_some() && evidence_id == assignment.evidence_id;
    if evidence_matches
        && decision == ReviewDecision::Accept
        && assignment.state == AssignmentState::Accepted
    {
        return Ok(json!({"assignment": assignment_view(db, assignment)?}));
    }
    let task = get_task(db, task_id)?;
    if !evidence_matches
        || assignment.state != AssignmentState::Review
        || task.lifecycle == TaskLifecycle::Canceled
    {
        return Err(conflict("Evidence has changed or is not ready"));
    }
    let note = if body["note"].is_null() {
        None
    } else {
        Some(text(&body["note"], "note", 2000)?)
    };
    if decision == ReviewDecision::Return {
        db.execute("UPDATE product_task_assignment SET state = 'assigned', attempt = NULL, review_note = ?2 WHERE task_id = ?1",
            params![task_id, note])?;
        event(
            db,
            "product.task.returned",
            task_id,
            reviewer,
            json!({"evidence_id": evidence_id, "note": note}),
        )?;
    } else {
        let current = db.query_row(
            "SELECT * FROM evidence WHERE task_id = ?1 AND admissible = 1 ORDER BY evidence_id DESC LIMIT 1",
            [task_id], evidence_row,
        ).optional()?;
        let allowed = current.is_some_and(|evidence| {
            i64::try_from(evidence.evidence_id).ok() == evidence_id
                && evidence.outcome == EvidenceOutcome::Pass
                && (task.require_independent_review != 1
                    || evidence.verified_by.as_deref().is_some_and(|verifier| {
                        !verifier.trim().is_empty() && evidence.actor != verifier.trim()
                    }))
        });
        if !allowed
            || !matches!(
                task.lifecycle,
                TaskLifecycle::Claimed | TaskLifecycle::Working
            )
        {
            return Err(error(
                StatusCode::CONFLICT,
                "GATE_REJECTED",
                "The latest evidence must pass the task acceptance gate",
            ));
        }
        db.execute("UPDATE task SET lifecycle = 'done', version = version + 1, updated_at = ?2 WHERE task_id = ?1", params![task_id, now()])?;
        db.execute("UPDATE product_task_assignment SET state = 'accepted', review_note = ?2 WHERE task_id = ?1", params![task_id, note])?;
        event(
            db,
            "task.done",
            task_id,
            reviewer,
            json!({"evidence_id": evidence_id}),
        )?;
    }
    Ok(json!({"assignment": assignment_view(db, assignment_row(db, task_id)?)?}))
}

fn close_children(db: &Connection, task_id: &str, actor: &str, reason: &str) -> Result<()> {
    let children = rows(
        db,
        "SELECT t.task_id FROM product_subagent_task s JOIN task t ON t.task_id = s.task_id
        WHERE s.parent_task_id = ?1 AND t.lifecycle NOT IN ('done', 'canceled')",
        [task_id],
    )?;
    for row in children {
        cancel_task(
            db,
            row["task_id"].as_str().expect("child ID"),
            actor,
            reason,
        )?;
    }
    Ok(())
}

fn cancel_task(db: &Connection, task_id: &str, actor: &str, reason: &str) -> Result<()> {
    let changed = db.execute(
        "UPDATE task SET lifecycle = 'canceled', version = version + 1, updated_at = ?2
        WHERE task_id = ?1 AND lifecycle NOT IN ('done', 'canceled')",
        params![task_id, now()],
    )?;
    if changed != 0 {
        event(
            db,
            "task.canceled",
            task_id,
            actor,
            json!({"reason": reason}),
        )?;
        close_children(db, task_id, actor, reason)?;
    }
    Ok(())
}

pub(crate) struct Workflow {
    board: std::sync::Mutex<Connection>,
}

impl Workflow {
    pub(crate) fn open(path: &std::path::Path) -> Result<Self> {
        let mut board = crate::db::open(path)?;
        let migration = board.transaction_with_behavior(TransactionBehavior::Immediate)?;
        migrate(&migration)?;
        migration.commit()?;
        Ok(Self {
            board: std::sync::Mutex::new(board),
        })
    }

    pub(crate) fn roster(&self, mut roster: Roster, include_temporary: bool) -> Result<Roster> {
        let board = self
            .board
            .lock()
            .map_err(|_| ApiError::internal("Task database lock poisoned"))?;
        let online: HashMap<&str, bool> = roster
            .devices
            .iter()
            .map(|device| {
                (
                    device.device_id.as_str(),
                    device.presence == DevicePresence::Online,
                )
            })
            .collect();
        let agents = &mut roster.agents;
        let current = now();
        let active = rows(&board, "SELECT a.agent_id, a.device_id, a.task_id
            FROM product_task_assignment a JOIN task t ON t.task_id = a.task_id
            WHERE a.state = 'running' AND t.lifecycle = 'working' AND t.lease_until > ?1 AND t.lease_owner = a.agent_id
            ORDER BY t.created_at, a.task_id", [current])?;
        for agent in agents.iter_mut() {
            let is_online = agent
                .device_id
                .as_deref()
                .is_some_and(|id| online.get(id) == Some(&true));
            let mut tasks = active.iter().filter(|task| {
                is_online
                    && task["agent_id"] == agent.agent_id
                    && task["device_id"].as_str() == agent.device_id.as_deref()
            });
            let chosen = tasks
                .clone()
                .find(|task| task["task_id"].as_str() == agent.current_task_id.as_deref())
                .or_else(|| tasks.next());
            if let Some(task) = chosen {
                agent.status = AgentStatus::Working;
                agent.current_task_id = task["task_id"].as_str().map(str::to_owned);
            } else if agent.status == AgentStatus::Working
                && let Some(task_id) = agent.current_task_id.as_deref()
            {
                let owned: bool = board.query_row(
                    "SELECT EXISTS (SELECT 1 FROM product_task_assignment WHERE task_id = ?1)",
                    [task_id],
                    |row| row.get(0),
                )?;
                if owned {
                    agent.status = AgentStatus::Idle;
                    agent.current_task_id = None;
                }
            }
        }
        if include_temporary {
            let children = rows(
                &board,
                "SELECT s.*, a.agent_id, a.device_id, a.state, t.lease_until
                FROM product_subagent_task s JOIN product_task_assignment a ON a.task_id = s.task_id
                JOIN task t ON t.task_id = s.task_id
                WHERE t.lifecycle NOT IN ('done', 'canceled') ORDER BY s.name, a.agent_id",
                [],
            )?;
            for child in children {
                let Some(is_online) = child["device_id"]
                    .as_str()
                    .and_then(|id| online.get(id).copied())
                else {
                    continue;
                };
                let parent_id = child["parent_task_id"].as_str().expect("parent task ID");
                let parent = assignment_row(&board, parent_id)?;
                let member = agents.iter().any(|agent| {
                    agent.role == AgentRole::Member
                        && child["parent_agent_id"] == agent.agent_id
                        && child["device_id"].as_str() == agent.device_id.as_deref()
                });
                if !member
                    || parent.attempt.as_deref() != child["parent_attempt"].as_str()
                    || !lease_current(&parent, &get_task(&board, parent_id)?)
                {
                    continue;
                }
                let status = if !is_online {
                    AgentStatus::Offline
                } else if child["state"] == "review" {
                    AgentStatus::Waiting
                } else if child["state"] == "running"
                    && child["lease_until"].as_i64().unwrap_or(0) > current
                {
                    AgentStatus::Working
                } else {
                    AgentStatus::Idle
                };
                agents.push(RosterAgent {
                    agent_id: child["agent_id"].as_str().expect("subagent ID").to_owned(),
                    name: child["name"].as_str().expect("subagent name").to_owned(),
                    role: AgentRole::Subagent,
                    parent_agent_id: child["parent_agent_id"].as_str().map(str::to_owned),
                    device_id: child["device_id"].as_str().map(str::to_owned),
                    status,
                    current_task_id: child["task_id"].as_str().map(str::to_owned),
                    parent_task_id: Some(parent_id.to_owned()),
                    temporary: true,
                });
            }
        }
        Ok(roster)
    }

    pub(crate) fn handle(
        &self,
        devices: &crate::devices::Devices,
        identity: Option<&crate::devices::Identity>,
        method: &str,
        path: &str,
        query: &HashMap<String, String>,
        body: Value,
    ) -> Result<Value> {
        let directory = devices.db()?;
        let account = devices.account_id();
        let device = match identity {
            Some(identity) if identity.account_id == account => Some(identity.device_id.as_str()),
            Some(_) => return Err(unauthorized()),
            None => None,
        };
        if let Some(device) = device {
            // Hold the registry lock through the board transaction, so revoke or
            // an agent move cannot race a write authorized by that registry.
            let active: bool = directory.query_row(
                "SELECT EXISTS (SELECT 1 FROM product_device WHERE account_id = ?1
                    AND device_id = ?2 AND revoked_at IS NULL)",
                params![account, device],
                |row| row.get(0),
            )?;
            if !active {
                return Err(unauthorized());
            }
        }

        let mut board = self
            .board
            .lock()
            .map_err(|_| ApiError::internal("Task database lock poisoned"))?;
        if method == "GET" {
            return match path {
                "/customer/requests" => {
                    require_device(device)?;
                    customer::list(&board, account, query, false)
                }
                "/customer/requests/detail" => {
                    require_device(device)?;
                    customer::detail(&board, account, query, false)
                }
                "/team/requests" => customer::list(&board, account, query, true),
                "/team/requests/detail" => customer::detail(&board, account, query, true),
                "/team/requests/queue" => customer::queue(&board, account, query),
                "/team/tasks/detail" => Ok(json!(details(&board, &query_id(query, "task_id")?)?)),
                "/worker/tasks" => {
                    list_worker(&board, &directory, account, require_device(device)?)
                }
                "/task/list" => list_tasks(&board, query),
                "/task/get" => Ok(json!({"task": get_task(&board, &query_id(query, "taskId")?)?})),
                "/task/evidence" => {
                    let mut statement = board.prepare(
                        "SELECT * FROM evidence WHERE task_id = ?1 ORDER BY evidence_id",
                    )?;
                    let evidence = statement
                        .query_map([query_id(query, "taskId")?], evidence_row)?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    Ok(json!({"evidence": evidence}))
                }
                _ => Err(no_route(method, path)),
            };
        }
        if method != "POST" {
            return Err(no_route(method, path));
        }
        let db = board.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = match path {
            "/customer/requests" => {
                require_device(device)?;
                customer::submit(&db, account, &body)
            }
            "/customer/requests/answer" => {
                require_device(device)?;
                customer::answer(&db, account, &body)
            }
            "/team/requests/clarify" => customer::clarify(&db, account, &body),
            "/team/requests/assign" => customer::dispatch(&db, &directory, account, &body),
            "/team/requests/link" => customer::link_request(&db, account, &body),
            "/team/requests/relay" => customer::relay(&db, account, &body),
            "/team/requests/plan" => customer::plan(&db, &directory, account, &body),
            "/team/requests/plan/cancel" => customer::cancel_plan(&db, &directory, account, &body),
            "/team/tasks/assign" => {
                Ok(json!({"assignment": assign(&db, &directory, account, &body, None, false)?}))
            }
            "/team/tasks/reassign" => reassign(&db, &directory, account, &body),
            "/team/tasks/review" => {
                let task_id = id(&body, "task_id")?;
                if child_parent(&db, &task_id)?.is_some() {
                    return Err(conflict("The creating member reviews subagent evidence"));
                }
                review(&db, &task_id, &body, &lead(&directory, account)?)
            }
            "/worker/tasks/claim" => {
                claim(&db, &directory, account, require_device(device)?, &body)
            }
            "/worker/tasks/heartbeat" => {
                renew(&db, &directory, account, require_device(device)?, &body)
            }
            "/worker/tasks/submit" => {
                submit(&db, &directory, account, require_device(device)?, &body)
            }
            "/worker/tasks/inbox" => {
                swarm::inbox(&db, &directory, account, require_device(device)?, &body)
            }
            "/worker/tasks/message" => {
                swarm::send(&db, &directory, account, require_device(device)?, &body)
            }
            "/worker/tasks/memory" => Err(error(
                StatusCode::SERVICE_UNAVAILABLE,
                "MEMORY_UNAVAILABLE",
                "OpenViking is not configured for this service",
            )),
            "/worker/subagents/list" => {
                subagents::list(&db, &directory, account, require_device(device)?, &body)
            }
            "/worker/subagents/create" => {
                subagents::create(&db, &directory, account, require_device(device)?, &body)
            }
            "/worker/subagents/review" | "/worker/subagents/cancel" => subagents::finish(
                &db,
                &directory,
                account,
                require_device(device)?,
                &body,
                path.ends_with("/cancel"),
            ),
            _ => Err(no_route(method, path)),
        }?;
        db.commit()?;
        Ok(result)
    }
}

fn no_route(method: &str, path: &str) -> ApiError {
    error(
        StatusCode::NOT_FOUND,
        "NO_ROUTE",
        format!("No route for {method} {path}"),
    )
}

fn require_device(device: Option<&str>) -> Result<&str> {
    device.ok_or_else(unauthorized)
}

fn list_tasks(db: &Connection, query: &HashMap<String, String>) -> Result<Value> {
    let limit = query
        .get("limit")
        .map(|raw| raw.parse::<i64>())
        .transpose()
        .map_err(|_| invalid("limit must be an integer"))?
        .unwrap_or(20)
        .clamp(1, 100);
    let mut statement = db.prepare(
        "SELECT * FROM task
        WHERE (?1 IS NULL OR lifecycle = ?1) AND (?2 IS NULL OR owner_session = ?2)
        ORDER BY updated_at DESC, task_id LIMIT ?3",
    )?;
    let mut tasks = statement
        .query_map(
            params![
                query.get("lifecycle").filter(|value| !value.is_empty()),
                query.get("ownerSession").filter(|value| !value.is_empty()),
                limit
            ],
            task_row,
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for task in &mut tasks {
        set_task_ready(db, task)?;
    }
    Ok(json!({"tasks": tasks}))
}

fn reassign(db: &Connection, directory: &Connection, account: &str, body: &Value) -> Result<Value> {
    let task_id = id(body, "task_id")?;
    let agent = id(body, "agent_id")?;
    assert_no_memory(&body["memory_refs"])?;
    let lead = lead(directory, account)?;
    let target = target(directory, account, &agent)?;
    let device = target["device_id"].as_str().expect("device ID");
    let assignment = assignment_row(db, &task_id)?;
    let task = get_task(db, &task_id)?;
    if child_parent(db, &task_id)?.is_some() {
        return Err(conflict("A subagent task belongs to its creating member"));
    }
    if task.lifecycle.is_terminal()
        || matches!(
            assignment.state,
            AssignmentState::Accepted | AssignmentState::Review
        )
    {
        return Err(conflict("Only a task awaiting execution can be reassigned"));
    }
    if assignment.state == AssignmentState::Assigned
        && assignment.agent_id == agent
        && assignment.device_id == device
    {
        if body.get("memory_refs").is_some() && !memory_refs(db, &task_id)?.is_empty() {
            return Err(conflict(
                "This assignment has already been transferred with different memory references",
            ));
        }
        return Ok(json!({"assignment": assignment_view(db, assignment)?}));
    }
    if task.lease.expires_at.unwrap_or(0) > now() {
        return Err(conflict("The previous execution lease is still active"));
    }
    close_children(db, &task_id, &lead, "Parent task was reassigned")?;
    db.execute(
        "DELETE FROM product_task_memory WHERE task_id = ?1",
        [&task_id],
    )?;
    db.execute("UPDATE product_swarm_message SET to_attempt = '' WHERE to_task_id = ?1 AND to_attempt IS NULL", [&task_id])?;
    db.execute(
        "UPDATE product_task_assignment SET agent_id = ?2, device_id = ?3, state = 'assigned',
        attempt = NULL, evidence_id = NULL WHERE task_id = ?1",
        params![task_id, agent, device],
    )?;
    event(
        db,
        "product.task.reassigned",
        &task_id,
        &lead,
        json!({
            "previous_agent_id": assignment.agent_id, "previous_device_id": assignment.device_id,
            "agent_id": agent, "device_id": device,
        }),
    )?;
    Ok(json!({"assignment": assignment_view(db, assignment_row(db, &task_id)?)?}))
}
