use super::{
    Connection, OptionalExtension, Result, Value, agent_on_device, assignment_row, child_parent,
    conflict, get_task, id, json, lease_current, now, params, require_assignment, row_object, rows,
    text,
};

fn sender(
    db: &Connection,
    directory: &Connection,
    account: &str,
    device: &str,
    body: &Value,
) -> Result<(Value, Value)> {
    let (task_id, assignment, task) =
        require_assignment(db, directory, account, device, body, true)?;
    if !lease_current(&assignment, &task) {
        return Err(conflict("The execution lease has expired"));
    }
    let child = child_parent(db, &task_id)?;
    let root = child
        .as_ref()
        .and_then(|child| child["parent_task_id"].as_str())
        .unwrap_or(&task_id);
    let scope = db.query_row(
        "SELECT r.sequence, r.task_id FROM product_customer_request r
         WHERE r.account_id = ?2 AND r.collaboration_mode = 'swarm' AND
           (r.task_id = ?1 OR r.sequence IN (SELECT request_sequence FROM product_customer_plan_task WHERE task_id = ?1))",
        params![root, account], row_object,
    ).optional()?.ok_or_else(|| conflict("Direct messages are available only in swarm mode"))?;
    Ok((assignment, scope))
}

fn peers(
    db: &Connection,
    directory: &Connection,
    account: &str,
    sender: &Value,
    scope: &Value,
) -> Result<Vec<(Value, Value)>> {
    let roots = rows(
        db,
        "SELECT task_id FROM product_customer_plan_task WHERE request_sequence = ?1 ORDER BY position",
        [scope["sequence"].as_i64()],
    )?;
    let root_ids = if roots.is_empty() {
        vec![scope["task_id"].as_str().expect("swarm root")]
    } else {
        roots
            .iter()
            .map(|row| row["task_id"].as_str().expect("plan task ID"))
            .collect()
    };
    let mut candidates = Vec::new();
    for root in root_ids {
        let parent = assignment_row(db, root)?;
        let parent_task = get_task(db, root)?;
        let agent = parent["agent_id"].as_str().expect("agent ID");
        let device = parent["device_id"].as_str().expect("device ID");
        let active: bool = directory.query_row(
            "SELECT EXISTS (SELECT 1 FROM product_device WHERE account_id = ?1 AND device_id = ?2 AND revoked_at IS NULL)",
            params![account, device], |row| row.get(0),
        )?;
        if !active || !agent_on_device(directory, account, device, agent, false)? {
            continue;
        }
        if lease_current(&parent, &parent_task)
            && agent_on_device(directory, account, device, agent, true)?
        {
            let children = rows(db, "SELECT a.* FROM product_subagent_task s JOIN product_task_assignment a ON a.task_id = s.task_id
                WHERE s.parent_task_id = ?1 AND s.parent_attempt = ?2", params![root, parent["attempt"].as_str()])?;
            for child in children {
                let task = get_task(db, child["task_id"].as_str().expect("child task ID"))?;
                candidates.push((child, task));
            }
        }
        candidates.push((parent, parent_task));
    }
    Ok(candidates
        .into_iter()
        .filter(|(assignment, task)| {
            assignment["task_id"] != sender["task_id"]
                && (lease_current(assignment, task)
                    || (assignment["state"] == "assigned"
                        && !matches!(
                            task["lifecycle"].as_str(),
                            Some("done" | "canceled" | "blocked")
                        )
                        && task["ready"] == true
                        && (task["lease_until"].as_i64().unwrap_or(0) <= now()
                            || task["lease_owner"] == assignment["agent_id"])))
        })
        .collect())
}

pub(super) fn inbox(
    db: &Connection,
    directory: &Connection,
    account: &str,
    device: &str,
    body: &Value,
) -> Result<Value> {
    let (sender, scope) = sender(db, directory, account, device, body)?;
    let peers = peers(db, directory, account, &sender, &scope)?.into_iter().map(|(assignment, task)| {
        json!({"task_id": assignment["task_id"], "agent_id": assignment["agent_id"], "title": task["title"]})
    }).collect::<Vec<_>>();
    let messages = rows(
        db,
        "SELECT id, from_task_id, from_agent_id, message FROM product_swarm_message
        WHERE to_task_id = ?1 AND to_attempt = ?2 ORDER BY id",
        params![sender["task_id"].as_str(), sender["attempt"].as_str()],
    )?;
    Ok(json!({"peers": peers, "messages": messages}))
}

pub(super) fn send(
    db: &Connection,
    directory: &Connection,
    account: &str,
    device: &str,
    body: &Value,
) -> Result<Value> {
    let target_id = id(body, "to_task_id")?;
    let message_id = id(body, "message_id")?;
    let message = text(&body["message"], "message", 1000)?;
    let (sender, scope) = sender(db, directory, account, device, body)?;
    let attempt = sender["attempt"].as_str().expect("sending attempt");
    let prior = db
        .query_row(
            "SELECT id, to_task_id, message FROM product_swarm_message
        WHERE from_attempt = ?1 AND message_id = ?2",
            params![attempt, message_id],
            row_object,
        )
        .optional()?;
    if let Some(prior) = prior {
        if prior["to_task_id"] != target_id || prior["message"] != message {
            return Err(conflict("This message ID already has different content"));
        }
        return Ok(json!({"id": prior["id"]}));
    }
    let peer = peers(db, directory, account, &sender, &scope)?
        .into_iter()
        .map(|(assignment, _)| assignment)
        .find(|assignment| assignment["task_id"] == target_id)
        .ok_or_else(|| conflict("The destination is not an eligible peer on this request"))?;
    let sent: i64 = db.query_row(
        "SELECT count(*) FROM product_swarm_message WHERE from_attempt = ?1",
        [attempt],
        |row| row.get(0),
    )?;
    if sent >= 12 {
        return Err(conflict("The message limit has been reached"));
    }
    db.execute("INSERT INTO product_swarm_message (from_task_id, from_agent_id, from_attempt, message_id, to_task_id,
        to_agent_id, to_device_id, to_attempt, message) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![sender["task_id"].as_str(), sender["agent_id"].as_str(), attempt, message_id, target_id,
            peer["agent_id"].as_str(), peer["device_id"].as_str(), peer["attempt"].as_str(), message])?;
    Ok(json!({"id": db.last_insert_rowid()}))
}
