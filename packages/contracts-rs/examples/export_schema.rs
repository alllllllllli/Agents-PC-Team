use std::{env, error::Error, fs, path::Path};

use agents_pc_team_contracts::{
    AssignmentDetail, Event, InboxEvent, Lease, PlanTask, ReviewDecision, Roster, WorkerAssignments,
};
use schemars::{JsonSchema, schema_for};

#[allow(dead_code)]
#[derive(JsonSchema)]
struct CoordinationContracts {
    assignment_detail: AssignmentDetail,
    event: Event,
    inbox_event: InboxEvent,
    lease: Lease,
    plan_task: PlanTask,
    review_decision: ReviewDecision,
    roster: Roster,
    worker_assignments: WorkerAssignments,
}

fn main() -> Result<(), Box<dyn Error>> {
    let schema = schema_for!(CoordinationContracts);
    let generated = serde_json::to_string_pretty(&schema)? + "\n";
    let destination = Path::new(env!("CARGO_MANIFEST_DIR")).join("schema/coordination.schema.json");
    match env::args().skip(1).collect::<Vec<_>>().as_slice() {
        [] => fs::write(destination, generated)?,
        [flag] if flag == "--check" => {
            let current = fs::read_to_string(&destination)?.replace("\r\n", "\n");
            if current != generated {
                return Err(format!(
                    "{} is out of date. Rerun export_schema without --check.",
                    destination.display()
                )
                .into());
            }
        }
        _ => return Err("Usage: export_schema [--check]".into()),
    }
    Ok(())
}
