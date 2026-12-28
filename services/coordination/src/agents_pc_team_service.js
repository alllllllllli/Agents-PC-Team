import { readFile } from 'node:fs/promises';
import { createSecureContext } from 'node:tls';
import { pathToFileURL } from 'node:url';

import { serviceOptionsFromEnvironment } from './config.js';
import { createOpenVikingReader } from './openviking_memory.js';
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
  const { tlsFiles, ...options } = serviceOptionsFromEnvironment(env);
  let tls;
  if (tlsFiles) {
    try {
      const [cert, key] = await Promise.all([readFile(tlsFiles.cert), readFile(tlsFiles.key)]);
      tls = { cert, key, minVersion: 'TLSv1.2' };
      createSecureContext(tls);
    } catch (error) {
      throw new Error(`Cannot load coordination TLS certificate and key (${error.code ?? 'invalid PEM'})`);
    }
  }
  const readMemory = createOpenVikingReader(env);
  return startBoardService({ ...options, readMemory, ...serviceOverrides, tls, logger: productLogger() });
}

async function run() {
  const service = await startAgentsPcTeamService();
  const host = service.host.includes(':') ? `[${service.host}]` : service.host;
  console.log(`[Agents-PC Team] coordination service listening at ${service.protocol}://${host}:${service.port}`);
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
