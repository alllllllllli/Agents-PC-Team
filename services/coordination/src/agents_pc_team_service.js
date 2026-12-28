import { pathToFileURL } from 'node:url';

import { serviceOptionsFromEnvironment } from './config.js';
import { startBoardService } from './server.js';

function productLogger() {
  const logger = {};
  for (const level of ['info', 'warn', 'error']) {
    logger[level] = (...values) => {
      const productValues = values.map((value) =>
        typeof value === 'string' ? value.replaceAll('DSH_TEAM_', 'AGENTS_PC_TEAM_') : value);
      console[level]('[Agents-PC Team][coordination]', ...productValues);
    };
  }
  return logger;
}

export async function startAgentsPcTeamService(env = process.env, serviceOverrides = {}) {
  const options = serviceOptionsFromEnvironment(env);
  return startBoardService({ ...options, ...serviceOverrides, logger: productLogger() });
}

async function run() {
  const service = await startAgentsPcTeamService();
  console.log(`[Agents-PC Team] coordination service listening at http://${service.host}:${service.port}`);
  console.log(`[Agents-PC Team] task database at ${service.board.dbPath}`);

  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await service.close();
  };

  process.once('SIGINT', () => void close());
  process.once('SIGTERM', () => void close());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch((error) => {
    console.error(`[Agents-PC Team] service startup failed: ${error.message}`);
    process.exitCode = 1;
  });
}
