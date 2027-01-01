import os from 'node:os';
import path from 'node:path';
import { isIPv4 } from 'node:net';

import { createDeviceTokenAuthenticator } from './device_auth.js';

const DEFAULT_PORT = 13090;

function configuredTlsFiles(env) {
  const cert = env.AGENTS_PC_TEAM_TLS_CERT_FILE?.trim();
  const key = env.AGENTS_PC_TEAM_TLS_KEY_FILE?.trim();
  if (!cert && !key) return undefined;
  if (!cert || !key) {
    throw new Error('Set both AGENTS_PC_TEAM_TLS_CERT_FILE and AGENTS_PC_TEAM_TLS_KEY_FILE');
  }
  return { cert, key };
}

function configuredPort(value, name, fallback) {
  if (value === undefined || value.trim() === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be an integer between 1 and 65535`);
  }
  return port;
}

export function isLoopbackHost(host) {
  return host.toLowerCase() === 'localhost' || host === '::1'
    || (isIPv4(host) && host.startsWith('127.'));
}

function defaultDataDirectory(env, platform, homeDirectory) {
  if (env.AGENTS_PC_TEAM_DATA_DIR?.trim()) return env.AGENTS_PC_TEAM_DATA_DIR.trim();
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(homeDirectory, 'AppData', 'Local');
    return path.join(localAppData, 'Agents-PC-Team');
  }
  const stateHome = env.XDG_STATE_HOME || path.join(homeDirectory, '.local', 'state');
  return path.join(stateHome, 'agents-pc-team');
}

export function serviceOptionsFromEnvironment(
  env = process.env,
  { platform = process.platform, homeDirectory = os.homedir() } = {},
) {
  const token = env.AGENTS_PC_TEAM_BOARD_TOKEN ?? '';
  if (Buffer.byteLength(token, 'utf8') < 32) {
    throw new Error('AGENTS_PC_TEAM_BOARD_TOKEN must contain at least 32 bytes');
  }
  const readToken = env.AGENTS_PC_TEAM_READ_TOKEN || token;
  if (Buffer.byteLength(readToken, 'utf8') < 32) {
    throw new Error('AGENTS_PC_TEAM_READ_TOKEN must contain at least 32 bytes');
  }

  const dataDirectory = defaultDataDirectory(env, platform, homeDirectory);
  const host = env.AGENTS_PC_TEAM_HOST?.trim() || '127.0.0.1';
  const tlsFiles = configuredTlsFiles(env);
  if (!tlsFiles && !isLoopbackHost(host)) {
    throw new Error('Coordination requires TLS for a non-loopback listener');
  }
  return {
    host,
    port: configuredPort(env.AGENTS_PC_TEAM_PORT, 'AGENTS_PC_TEAM_PORT', DEFAULT_PORT),
    lanPort: configuredPort(env.AGENTS_PC_TEAM_LAN_PORT, 'AGENTS_PC_TEAM_LAN_PORT'),
    tlsFiles,
    boardPath: path.join(dataDirectory, 'coordination', 'team.db'),
    token,
    readToken,
    teamOwnerAccountId: env.AGENTS_PC_TEAM_OWNER_ACCOUNT_ID?.trim() || 'owner',
    sessionIndexAuthenticator: createDeviceTokenAuthenticator(
      env.AGENTS_PC_TEAM_DEVICE_CREDENTIALS,
    ),
  };
}
