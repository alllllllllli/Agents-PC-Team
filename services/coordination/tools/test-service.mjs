import { spawnSync } from 'node:child_process';

const serviceTestFiles = [
  'test/ack_lease_inbox.test.mjs',
  'test/ack_window.test.mjs',
  'test/adoption.test.mjs',
  'test/board_hardening.test.mjs',
  'test/config.test.mjs',
  'test/dispatcher.test.mjs',
  'test/domain.test.mjs',
  'test/inbox_filter.test.mjs',
  'test/iroh_link.test.mjs',
  'test/iroh_link_integration.test.mjs',
  'test/lifecycle.test.mjs',
  'test/new_session.test.mjs',
  'test/notify_local.test.mjs',
  'test/peer_event_recorder.test.mjs',
  'test/peer_probe.test.mjs',
  'test/store.test.mjs',
  'test/session_index_sync.test.mjs',
  'test/team_registry.test.mjs',
  'test/product_task_workflow.test.mjs',
  'test/subagents.test.mjs',
  'test/customer_intake.test.mjs',
  'test/swarm_worker_runtime.test.mjs',
  'test/automated_coordination.test.mjs',
  'test/openviking_memory.test.mjs',
  'test/v4_evidence_review.test.mjs',
  'test/v4_health_schema.test.mjs',
  'test/v4_lease_identity.test.mjs',
  'test/v4_remote_identity.test.mjs',
  'test/v5_remote_compat.test.mjs',
  'test/v5_task_graph.test.mjs',
  'test/wake_guard.test.mjs',
];

const result = spawnSync(process.execPath, ['--test', ...serviceTestFiles], {
  stdio: 'inherit',
});

if (result.error) {
  throw result.error;
}

process.exitCode = result.status ?? 1;
