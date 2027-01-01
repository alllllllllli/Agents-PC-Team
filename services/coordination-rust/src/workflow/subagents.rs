use super::{
    Connection, Result, Uuid, Value, agent_on_device, assert_no_memory, assignment_row,
    assignment_view, cancel_task, child_parent, conflict, create_task, details, event, get_task,
    id, invalid, json, lease_current, memory_refs, optional_text, params, review, rows, text,
    unauthorized,
};

pub(super) fn parent_lease(
    db: &Connection,
    directory: &Connection,
    account: &str,
    device: &str,
    parent_id: &str,
    attempt: &Value,
) -> Result<Value> {
    let parent = assignment_row(db, parent_id)?;
    if parent["device_id"] != device
        || child_parent(db, parent_id)?.is_some()
        || !agent_on_device(
            directory,
            account,
            device,
            parent["agent_id"].as_str().expect("agent ID"),
            true,
        )?
    {
        return Err(unauthorized());
    }
    if &parent["attempt"] != attempt || !lease_current(&parent, &get_task(db, parent_id)?) {
        return Err(conflict(
            "The creating member must hold the current parent task lease",
        ));
    }
    Ok(parent)
}

fn children(db: &Connection, parent: &Value) -> Result<Vec<Value>> {
    rows(db, "SELECT s.task_id, s.name, s.request_id FROM product_subagent_task s JOIN task t ON t.task_id = s.task_id
        WHERE s.parent_task_id = ?1 AND s.parent_attempt = ?2 ORDER BY t.created_at, s.task_id",
        params![parent["task_id"].as_str(), parent["attempt"].as_str()])
}

pub(super) fn list(
    db: &Connection,
    directory: &Connection,
    account: &str,
    device: &str,
    body: &Value,
) -> Result<Value> {
    let parent = parent_lease(
        db,
        directory,
        account,
        device,
        &id(body, "parent_task_id")?,
        &body["parent_attempt"],
    )?;
    let mut assignments = Vec::new();
    for child in children(db, &parent)? {
        let mut detail = details(db, child["task_id"].as_str().expect("child ID"))?;
        detail["name"] = child["name"].clone();
        assignments.push(detail);
    }
    Ok(json!({"assignments": assignments}))
}

pub(super) fn create(
    db: &Connection,
    directory: &Connection,
    account: &str,
    device: &str,
    body: &Value,
) -> Result<Value> {
    let request = id(body, "request_id")?;
    let name = text(&body["name"], "name", 120)?;
    let title = text(&body["title"], "title", 200)?;
    let brief = optional_text(&body["brief"], "brief", 4000)?;
    let acceptance = optional_text(&body["acceptance"], "acceptance", 4000)?;
    assert_no_memory(&body["memory_refs"])?;
    let parent_id = id(body, "parent_task_id")?;
    let parent = parent_lease(
        db,
        directory,
        account,
        device,
        &parent_id,
        &body["parent_attempt"],
    )?;
    let parent_agent = parent["agent_id"].as_str().expect("agent ID");
    let runtime = if body["runtime"].is_null() {
        parent["runtime"].as_str().expect("parent runtime")
    } else {
        body["runtime"]
            .as_str()
            .filter(|runtime| matches!(*runtime, "codex" | "opencode" | "manual"))
            .ok_or_else(|| invalid("runtime must be codex, opencode, or manual"))?
    };
    let children = children(db, &parent)?;
    if let Some(prior) = children.iter().find(|child| child["request_id"] == request) {
        let task_id = prior["task_id"].as_str().expect("child task ID");
        let assignment = assignment_view(db, assignment_row(db, task_id)?)?;
        if prior["name"] != name
            || assignment["runtime"] != runtime
            || assignment["task"]["title"] != title
            || assignment["task"]["brief"] != brief
            || assignment["task"]["acceptance"] != acceptance
            || !memory_refs(db, task_id)?.is_empty()
        {
            return Err(conflict(
                "This request ID is already used by a different subagent",
            ));
        }
        return Ok(json!({"assignment": assignment}));
    }
    if children.len() >= 4 {
        return Err(conflict(
            "The parent attempt has reached its subagent limit",
        ));
    }
    let task = create_task(
        db,
        &json!({"title": title, "brief": brief, "acceptance": acceptance}),
        None,
        parent_agent,
    )?;
    let task_id = task["task_id"].as_str().expect("child task ID");
    let agent = format!("subagent-{}", Uuid::new_v4());
    db.execute(
        "INSERT INTO product_task_assignment (task_id, device_id, agent_id, runtime, state)
        VALUES (?1, ?2, ?3, ?4, 'assigned')",
        params![task_id, device, agent, runtime],
    )?;
    db.execute("INSERT INTO product_subagent_task (task_id, parent_task_id, parent_agent_id, parent_attempt, request_id, name)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6)", params![task_id, parent_id, parent_agent, parent["attempt"].as_str(), request, name])?;
    event(
        db,
        "product.subagent.created",
        task_id,
        parent_agent,
        json!({
            "agent_id": agent, "parent_task_id": parent_id, "device_id": device,
        }),
    )?;
    Ok(json!({"assignment": assignment_view(db, assignment_row(db, task_id)?)?}))
}

pub(super) fn finish(
    db: &Connection,
    directory: &Connection,
    account: &str,
    device: &str,
    body: &Value,
    cancel: bool,
) -> Result<Value> {
    let task_id = id(body, "task_id")?;
    let child = child_parent(db, &task_id)?.ok_or_else(unauthorized)?;
    let parent_id = child["parent_task_id"].as_str().expect("parent ID");
    let parent = parent_lease(
        db,
        directory,
        account,
        device,
        parent_id,
        &body["parent_attempt"],
    )?;
    if child["parent_attempt"] != parent["attempt"] {
        return Err(conflict(
            "This subagent belongs to an earlier parent execution",
        ));
    }
    let actor = parent["agent_id"].as_str().expect("parent agent ID");
    if !cancel {
        return review(db, &task_id, body, actor);
    }
    let note = if body["note"].is_null() {
        "Creating member canceled the subagent task".to_owned()
    } else {
        text(&body["note"], "note", 2000)?
    };
    if get_task(db, &task_id)?["lifecycle"] == "done" {
        return Err(conflict("This subagent task has already been accepted"));
    }
    cancel_task(db, &task_id, actor, &note)?;
    Ok(json!({"assignment": assignment_view(db, assignment_row(db, &task_id)?)?}))
}
