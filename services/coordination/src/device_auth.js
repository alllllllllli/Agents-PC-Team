import { createHash, timingSafeEqual } from 'node:crypto';

import { TeamError } from './domain.js';

const DEVICE_TOKEN_HEADER = 'x-team-device-token';
const MINIMUM_TOKEN_BYTES = 32;

function configurationError(detail) {
  throw new Error(`AGENTS_PC_TEAM_DEVICE_CREDENTIALS ${detail}`);
}

function validateCredential(value, index) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    configurationError(`entry ${index + 1} must be an object`);
  }

  const { account_id: accountId, device_id: deviceId, token } = value;
  for (const [field, identifier] of [['account_id', accountId], ['device_id', deviceId]]) {
    if (typeof identifier !== 'string' || identifier.length === 0 || identifier.length > 160) {
      configurationError(`entry ${index + 1} requires a non-empty ${field} of at most 160 characters`);
    }
    if (/[\\/\u0000-\u001f\u007f]/.test(identifier)) {
      configurationError(`entry ${index + 1} has an invalid ${field}`);
    }
  }
  if (typeof token !== 'string' || Buffer.byteLength(token, 'utf8') < MINIMUM_TOKEN_BYTES) {
    configurationError(`entry ${index + 1} token must contain at least ${MINIMUM_TOKEN_BYTES} bytes`);
  }

  return {
    accountId,
    deviceId,
    tokenDigest: createHash('sha256').update(token, 'utf8').digest(),
  };
}

export function createDeviceTokenAuthenticator(configuration) {
  if (configuration === undefined || configuration === null || configuration === '') return undefined;

  let entries;
  try {
    entries = JSON.parse(configuration);
  } catch {
    configurationError('must be valid JSON');
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    configurationError('must be a non-empty JSON array');
  }

  const credentials = entries.map(validateCredential);
  const deviceIds = new Set();
  const tokenDigests = new Set();
  for (const credential of credentials) {
    const deviceKey = `${credential.accountId}\u0000${credential.deviceId}`;
    const tokenKey = credential.tokenDigest.toString('hex');
    if (deviceIds.has(deviceKey)) configurationError('must not repeat an account/device identity');
    if (tokenDigests.has(tokenKey)) configurationError('must not reuse a token');
    deviceIds.add(deviceKey);
    tokenDigests.add(tokenKey);
  }

  return (request) => {
    const suppliedToken = request.headers[DEVICE_TOKEN_HEADER];
    if (typeof suppliedToken !== 'string' || suppliedToken.length === 0) {
      throw new TeamError('UNAUTHORIZED', 'A registered device token is required');
    }

    const suppliedDigest = createHash('sha256').update(suppliedToken, 'utf8').digest();
    let identity;
    for (const credential of credentials) {
      if (timingSafeEqual(suppliedDigest, credential.tokenDigest)) identity = credential;
    }
    if (identity === undefined) {
      throw new TeamError('UNAUTHORIZED', 'Device authentication failed');
    }
    return { accountId: identity.accountId, deviceId: identity.deviceId };
  };
}
