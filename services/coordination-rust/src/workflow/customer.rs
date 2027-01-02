use agents_pc_team_contracts::{CollaborationMode, PlanTask, Runtime};
use serde::Deserialize;

use super::{
    Connection, HashMap, OptionalExtension, Result, StatusCode, Value, assign, cancel_task,
    conflict, error, id, invalid, json, lead, now, params, parse_runtime, query_id, row_object,
    rows, text,
};

const PAGE_SIZE: usize = 30;
const MAX_CLARIFICATIONS: usize = 8;

const PROJECTION: &str = "SELECT r.*, a.state AS task_state, t.lifecycle AS task_lifecycle
       FROM product_customer_request r
       LEFT JOIN product_task_assignment a ON a.task_id = r.task_id
       LEFT JOIN task t ON t.task_id = a.task_id";

fn missing_request() -> super::ApiError {
    error(
        StatusCode::NOT_FOUND,
        "REQUEST_NOT_FOUND",
        "Customer request or clarification was not found",
    )
}

fn find(db: &Connection, account: &str, request: &str) -> Result<Value> {
    db.query_row(
        &format!("{PROJECTION} WHERE r.account_id = ?1 AND r.request_id = ?2"),
        params![account, request],
        row_object,
    )
    .optional()?
    .ok_or_else(missing_request)
}

fn clarifications(db: &Connection, request: &Value) -> Result<Vec<Value>> {
    rows(
        db,
        "SELECT clarification_id, question, asked_at, answer, answered_at
        FROM product_customer_clarification WHERE request_sequence = ?1 ORDER BY position",
        [request["sequence"].as_i64()],
    )
}

fn plan_tasks(db: &Connection, request: &Value) -> Result<Vec<Value>> {
    rows(
        db,
        "SELECT a.task_id, a.state, a.evidence_id, t.lifecycle, t.version
        FROM product_customer_plan_task p JOIN product_task_assignment a ON a.task_id = p.task_id
        JOIN task t ON t.task_id = p.task_id WHERE p.request_sequence = ?1 ORDER BY p.position",
        [request["sequence"].as_i64()],
    )
}

fn aggregate<'a>(request: &'a Value, tasks: &[Value]) -> (Option<&'a str>, Option<&'a str>) {
    if tasks.is_empty() {
        return (
            request["task_state"].as_str(),
            request["task_lifecycle"].as_str(),
        );
    }
    if tasks.iter().any(|task| task["lifecycle"] == "canceled") {
        return (None, Some("canceled"));
    }
    if tasks.iter().all(accepted) {
        return (Some("accepted"), Some("done"));
    }
    (
        ["review", "running", "assigned"]
            .into_iter()
            .find(|state| tasks.iter().any(|task| task["state"] == *state)),
        Some("open"),
    )
}

fn accepted(task: &Value) -> bool {
    task["state"] == "accepted" && task["lifecycle"] == "done"
}

fn view(db: &Connection, request: &Value, owner: bool) -> Result<Value> {
    let questions = clarifications(db, request)?;
    let tasks = plan_tasks(db, request)?;
    let (state, lifecycle) = aggregate(request, &tasks);
    let status = if !request["reply"].is_null() {
        "completed"
    } else if lifecycle == Some("canceled") {
        "canceled"
    } else if !request["task_id"].is_null() {
        "in_progress"
    } else if questions
        .last()
        .is_some_and(|question| question["answer"].is_null())
    {
        "needs_clarification"
    } else {
        "received"
    };
    let mut view = json!({
        "request_id": request["request_id"],
        "message": request["message"],
        "collaboration_mode": request["collaboration_mode"],
        "created_at": request["created_at"],
        "status": status,
        "result": request["reply"],
        "relayed_at": request["relayed_at"],
    });
    if !questions.is_empty() {
        view["clarifications"] = json!(questions);
    }
    if owner {
        view["task_id"] = request["task_id"].clone();
        view["task_state"] = json!(state);
        view["task_lifecycle"] = json!(lifecycle);
        if !tasks.is_empty() {
            view["task_ids"] = json!(
                tasks
                    .iter()
                    .map(|task| &task["task_id"])
                    .collect::<Vec<_>>()
            );
            view["task_progress"] = json!({"total": tasks.len(), "accepted": tasks.iter().filter(|task| accepted(task)).count()});
        }
    }
    Ok(view)
}

fn latest_matches(body: &Value, latest: Option<&Value>) -> Result<()> {
    if body
        .get("expected_clarification_id")
        .is_some_and(|expected| {
            expected
                != latest
                    .map(|item| &item["clarification_id"])
                    .unwrap_or(&Value::Null)
        })
    {
        return Err(conflict(
            "Clarifications changed since this request was read",
        ));
    }
    Ok(())
}

fn check_no_pending(latest: Option<&Value>) -> Result<()> {
    if latest.is_some_and(|latest| latest["answer"].is_null()) {
        return Err(conflict(
            "The customer must answer the pending clarification before dispatch",
        ));
    }
    Ok(())
}

fn request_view(db: &Connection, request: &Value, owner: bool) -> Result<Value> {
    Ok(json!({"request": view(db, request, owner)?}))
}

pub(super) fn submit(db: &Connection, account: &str, body: &Value) -> Result<Value> {
    let request = id(body, "request_id")?;
    let message = text(&body["message"], "message", 4000)?;
    let mode = match body.get("collaboration_mode") {
        None => CollaborationMode::default(),
        Some(mode) => CollaborationMode::deserialize(mode)
            .map_err(|_| invalid("collaboration_mode must be captain or swarm"))?,
    };
    let mode = json!(mode);
    db.execute(
        "INSERT INTO product_customer_request (account_id, request_id, message, collaboration_mode, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (account_id, request_id) DO NOTHING",
        params![account, request, message, mode.as_str(), now()],
    )?;
    let row = find(db, account, &request)?;
    if row["message"] != message || row["collaboration_mode"] != mode {
        return Err(conflict(
            "This request ID already has a different message or collaboration mode",
        ));
    }
    request_view(db, &row, false)
}

pub(super) fn detail(
    db: &Connection,
    account: &str,
    query: &HashMap<String, String>,
    owner: bool,
) -> Result<Value> {
    let request_id = query_id(query, "request_id")?;
    request_view(db, &find(db, account, &request_id)?, owner)
}

pub(super) fn list(
    db: &Connection,
    account: &str,
    query: &HashMap<String, String>,
    owner: bool,
) -> Result<Value> {
    let cursor = cursor(query, 9_007_199_254_740_991, 1)?;
    let records = rows(
        db,
        &format!(
            "{PROJECTION} WHERE r.account_id = ?1 AND r.sequence < ?2 ORDER BY r.sequence DESC LIMIT ?3"
        ),
        params![account, cursor, (PAGE_SIZE + 1) as i64],
    )?;
    page(&records, |row| view(db, row, owner))
}

fn cursor(query: &HashMap<String, String>, default: i64, minimum: i64) -> Result<i64> {
    match query.get("cursor") {
        None => Ok(default),
        Some(raw) => raw
            .parse::<i64>()
            .ok()
            .filter(|cursor| {
                raw.bytes().all(|byte| byte.is_ascii_digit())
                    && (minimum..=9_007_199_254_740_991).contains(cursor)
            })
            .ok_or_else(|| invalid("cursor is not a valid integer")),
    }
}

fn page(records: &[Value], project: impl Fn(&Value) -> Result<Value>) -> Result<Value> {
    let items = records
        .iter()
        .take(PAGE_SIZE)
        .map(project)
        .collect::<Result<Vec<_>>>()?;
    let next = (records.len() > PAGE_SIZE).then(|| &records[PAGE_SIZE - 1]["sequence"]);
    Ok(json!({"requests": items, "next_cursor": next}))
}

pub(super) fn queue(
    db: &Connection,
    account: &str,
    query: &HashMap<String, String>,
) -> Result<Value> {
    let cursor = cursor(query, 0, 0)?;
    let records = rows(db, "SELECT r.sequence, r.request_id, r.task_id, a.state AS task_state, a.evidence_id,
      (SELECT clarification_id FROM product_customer_clarification
        WHERE request_sequence = r.sequence ORDER BY position DESC LIMIT 1) AS clarification_id
    FROM product_customer_request r
    LEFT JOIN product_task_assignment a ON a.task_id = r.task_id
    LEFT JOIN task t ON t.task_id = a.task_id
    WHERE r.account_id = ?1 AND r.sequence > ?2 AND r.reply IS NULL AND (
      (r.task_id IS NULL AND NOT EXISTS (SELECT 1 FROM product_customer_clarification
        WHERE request_sequence = r.sequence AND answer IS NULL))
      OR (
        NOT EXISTS (SELECT 1 FROM product_customer_plan WHERE request_sequence = r.sequence)
        AND a.state IN ('review', 'accepted') AND t.lifecycle <> 'canceled'
      )
      OR EXISTS (
        SELECT 1 FROM product_customer_plan_task p
        JOIN product_task_assignment pa ON pa.task_id = p.task_id JOIN task pt ON pt.task_id = p.task_id
        WHERE p.request_sequence = r.sequence
        GROUP BY p.request_sequence
        HAVING sum(pt.lifecycle = 'canceled') = 0
          AND (sum(pa.state = 'review') > 0 OR sum(pa.state = 'accepted' AND pt.lifecycle = 'done') = count(*))
      )
    ) ORDER BY r.sequence LIMIT ?3", params![account, cursor, (PAGE_SIZE + 1) as i64])?;
    page(&records, |row| {
        let mut item = row.clone();
        let tasks = plan_tasks(db, row)?;
        item.as_object_mut().expect("queue row").remove("sequence");
        if !tasks.is_empty() {
            item["plan_state"] = json!(tasks);
        }
        Ok(item)
    })
}

pub(super) fn clarify(db: &Connection, account: &str, body: &Value) -> Result<Value> {
    let request = find(db, account, &id(body, "request_id")?)?;
    let clarification = id(body, "clarification_id")?;
    let question = text(&body["question"], "question", 2000)?;
    let questions = clarifications(db, &request)?;
    if let Some(prior) = questions
        .iter()
        .find(|prior| prior["clarification_id"] == clarification)
    {
        if prior["question"] != question {
            return Err(conflict("This clarification ID has a different question"));
        }
        return request_view(db, &request, true);
    }
    latest_matches(body, questions.last())?;
    if !request["task_id"].is_null()
        || questions
            .last()
            .is_some_and(|latest| latest["answer"].is_null())
    {
        return Err(conflict(
            "Only an unassigned request without a pending question can be clarified",
        ));
    }
    if questions.len() >= MAX_CLARIFICATIONS {
        return Err(conflict("This request has reached the clarification limit"));
    }
    db.execute("INSERT INTO product_customer_clarification
      (request_sequence, clarification_id, position, question, asked_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![request["sequence"].as_i64(), clarification, (questions.len() + 1) as i64, question, now()])?;
    request_view(db, &request, true)
}

pub(super) fn answer(db: &Connection, account: &str, body: &Value) -> Result<Value> {
    let request = find(db, account, &id(body, "request_id")?)?;
    let clarification = id(body, "clarification_id")?;
    let answer = text(&body["answer"], "answer", 2000)?;
    let questions = clarifications(db, &request)?;
    let item = questions
        .iter()
        .find(|item| item["clarification_id"] == clarification)
        .ok_or_else(missing_request)?;
    if item["answer"] == answer {
        return request_view(db, &request, false);
    }
    if !item["answer"].is_null() || !request["task_id"].is_null() {
        return Err(conflict("This clarification is already closed"));
    }
    db.execute(
        "UPDATE product_customer_clarification SET answer = ?3, answered_at = ?4
        WHERE request_sequence = ?1 AND clarification_id = ?2",
        params![request["sequence"].as_i64(), clarification, answer, now()],
    )?;
    request_view(db, &request, false)
}

fn link(db: &Connection, request: &Value, task_id: &str) -> Result<()> {
    if request["task_id"] == task_id {
        return Ok(());
    }
    let existing: bool = db.query_row(
        "SELECT EXISTS (SELECT 1 FROM product_customer_request WHERE task_id = ?1
        UNION ALL SELECT 1 FROM product_customer_plan_task WHERE task_id = ?1)",
        [task_id],
        |row| row.get(0),
    )?;
    if !request["task_id"].is_null() || existing {
        return Err(conflict("This request or task is already linked"));
    }
    check_no_pending(clarifications(db, request)?.last())?;
    super::assignment_row(db, task_id)?;
    db.execute(
        "UPDATE product_customer_request SET task_id = ?2 WHERE sequence = ?1",
        params![request["sequence"].as_i64(), task_id],
    )?;
    Ok(())
}

pub(super) fn link_request(db: &Connection, account: &str, body: &Value) -> Result<Value> {
    let request_id = id(body, "request_id")?;
    let request = find(db, account, &request_id)?;
    link(db, &request, &id(body, "task_id")?)?;
    request_view(db, &find(db, account, &request_id)?, true)
}

pub(super) fn dispatch(
    db: &Connection,
    directory: &Connection,
    account: &str,
    body: &Value,
) -> Result<Value> {
    let request_id = id(body, "customer_request_id")?;
    let request = find(db, account, &request_id)?;
    if !plan_tasks(db, &request)?.is_empty() {
        return Err(conflict("This request already has a task plan"));
    }
    if request["task_id"].is_null() {
        latest_matches(body, clarifications(db, &request)?.last())?;
    }
    let mut assignment = assign(db, directory, account, body, Some(&request_id), false)?;
    link(db, &request, &assignment.task_id)?;
    assignment.collaboration_mode = CollaborationMode::deserialize(&request["collaboration_mode"])
        .map_err(|error| crate::api::ApiError::internal(error.to_string()))?;
    Ok(
        json!({"request": view(db, &find(db, account, &request_id)?, true)?, "assignment": assignment}),
    )
}

pub(super) fn relay(db: &Connection, account: &str, body: &Value) -> Result<Value> {
    let request_id = id(body, "request_id")?;
    let request = find(db, account, &request_id)?;
    let message = text(&body["message"], "message", 8000)?;
    if request["reply"] == message {
        return request_view(db, &request, true);
    }
    if !request["reply"].is_null() {
        return Err(conflict("A result has already been sent for this request"));
    }
    if aggregate(&request, &plan_tasks(db, &request)?) != (Some("accepted"), Some("done")) {
        return Err(conflict(
            "The lead must accept all linked tasks before relaying a result",
        ));
    }
    db.execute(
        "UPDATE product_customer_request SET reply = ?2, relayed_at = ?3 WHERE sequence = ?1",
        params![request["sequence"].as_i64(), message, now()],
    )?;
    request_view(db, &find(db, account, &request_id)?, true)
}

fn normalize_plan(value: &Value) -> Result<Vec<PlanTask>> {
    let entries = value
        .as_array()
        .filter(|entries| (2..=4).contains(&entries.len()))
        .ok_or_else(|| invalid("A request plan must contain two to four tasks"))?;
    let mut ids = std::collections::HashSet::new();
    let mut devices = std::collections::HashSet::new();
    let mut plan = Vec::new();
    for entry in entries {
        let task_id = text(&entry["id"], "id", 64)?;
        let device = id(entry, "expected_device_id")?;
        let entries = if entry["depends_on"].is_null() {
            &[][..]
        } else {
            entry["depends_on"]
                .as_array()
                .ok_or_else(|| invalid("depends_on must be an array"))?
        };
        let invalid_dependencies =
            || invalid("Plan task IDs must be unique and dependencies must refer to earlier tasks");
        if ids.contains(&task_id) {
            return Err(invalid_dependencies());
        }
        let mut dependencies = std::collections::HashSet::new();
        let mut depends_on = Vec::new();
        for entry in entries {
            let dependency = entry
                .as_str()
                .filter(|name| ids.contains(*name) && dependencies.insert(*name))
                .ok_or_else(invalid_dependencies)?;
            depends_on.push(dependency.to_owned());
        }
        ids.insert(task_id.clone());
        devices.insert(device.clone());
        super::assert_no_memory(&entry["memory_refs"])?;
        let runtime = parse_runtime(&entry["runtime"], Runtime::Manual)?;
        plan.push(PlanTask {
            id: task_id,
            depends_on,
            expected_device_id: device,
            agent_id: id(entry, "agent_id")?,
            runtime,
            title: text(&entry["title"], "title", 200)?,
            brief: text(&entry["brief"], "brief", 4000)?,
            acceptance: text(&entry["acceptance"], "acceptance", 4000)?,
        });
    }
    if devices.len() < 2 {
        return Err(invalid("A request plan must use at least two devices"));
    }
    Ok(plan)
}

pub(super) fn plan(
    db: &Connection,
    directory: &Connection,
    account: &str,
    body: &Value,
) -> Result<Value> {
    let request_id = id(body, "customer_request_id")?;
    let request = find(db, account, &request_id)?;
    let sequence = request["sequence"].as_i64().expect("request sequence");
    let plan = normalize_plan(&body["tasks"])?;
    let payload = Value::Array(
        plan.iter()
            .map(|entry| {
                let mut stored = json!(entry);
                // Older coordinators include this field when comparing a retried plan.
                stored["memory_refs"] = json!([]);
                stored
            })
            .collect(),
    );
    let prior = db
        .query_row(
            "SELECT payload FROM product_customer_plan WHERE request_sequence = ?1",
            [sequence],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    if let Some(prior) = prior {
        if serde_json::from_str::<Value>(&prior).ok().as_ref() != Some(&payload) {
            return Err(conflict("This request already has a different task plan"));
        }
        return request_view(db, &request, true);
    }
    if !request["task_id"].is_null() {
        return Err(conflict("This request already has a linked task"));
    }
    let questions = clarifications(db, &request)?;
    latest_matches(body, questions.last())?;
    check_no_pending(questions.last())?;
    db.execute(
        "INSERT INTO product_customer_plan VALUES (?1, ?2)",
        params![sequence, payload.to_string()],
    )?;
    let mut assigned = HashMap::<String, String>::new();
    let mut first_task = None;
    for (position, entry) in plan.into_iter().enumerate() {
        let dependencies = entry
            .depends_on
            .iter()
            .map(|dependency| &assigned[dependency])
            .collect::<Vec<_>>();
        let mut assignment_body = json!(entry);
        assignment_body["request_id"] = json!(position.to_string());
        assignment_body["blocked_by"] = json!(dependencies);
        let assignment = assign(
            db,
            directory,
            account,
            &assignment_body,
            Some(&request_id),
            true,
        )?;
        let service_id = assignment.task_id;
        db.execute(
            "INSERT INTO product_customer_plan_task VALUES (?1, ?2, ?3)",
            params![sequence, position as i64, service_id],
        )?;
        first_task.get_or_insert_with(|| service_id.clone());
        assigned.insert(entry.id, service_id);
    }
    db.execute(
        "UPDATE product_customer_request SET task_id = ?2 WHERE sequence = ?1",
        params![sequence, first_task],
    )?;
    request_view(db, &find(db, account, &request_id)?, true)
}

pub(super) fn cancel_plan(
    db: &Connection,
    directory: &Connection,
    account: &str,
    body: &Value,
) -> Result<Value> {
    let request_id = id(body, "request_id")?;
    let request = find(db, account, &request_id)?;
    let tasks = plan_tasks(db, &request)?;
    let (_, lifecycle) = aggregate(&request, &tasks);
    if tasks.is_empty() || !request["reply"].is_null() || lifecycle == Some("done") {
        return Err(conflict(
            "Only a request with an unfinished plan can be canceled",
        ));
    }
    if lifecycle != Some("canceled") {
        let owner = lead(directory, account)?;
        for task in tasks {
            cancel_task(
                db,
                task["task_id"].as_str().expect("plan task ID"),
                &owner,
                "Canceled by the team owner",
            )?;
        }
    }
    request_view(db, &find(db, account, &request_id)?, true)
}
