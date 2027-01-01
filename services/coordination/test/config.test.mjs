import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { startAgentsPcTeamService } from '../src/agents_pc_team_service.js';
import { serviceOptionsFromEnvironment } from '../src/config.js';
import { createDeviceTokenAuthenticator } from '../src/device_auth.js';

const token = 'a'.repeat(32);

test('Windows defaults use an Agents-PC Team data directory and loopback listener', () => {
  const options = serviceOptionsFromEnvironment(
    { AGENTS_PC_TEAM_BOARD_TOKEN: token, LOCALAPPDATA: 'C:\\Users\\person\\AppData\\Local' },
    { platform: 'win32', homeDirectory: 'C:\\Users\\person' },
  );

  assert.equal(options.host, '127.0.0.1');
  assert.equal(options.port, 13090);
  assert.equal(
    options.boardPath,
    'C:\\Users\\person\\AppData\\Local\\Agents-PC-Team\\coordination\\team.db',
  );
  assert.equal(options.token, token);
});

test('explicit service configuration overrides the local defaults', () => {
  const options = serviceOptionsFromEnvironment({
    AGENTS_PC_TEAM_BOARD_TOKEN: token,
    AGENTS_PC_TEAM_READ_TOKEN: 'read-token-is-optional-and-independent',
    AGENTS_PC_TEAM_DATA_DIR: 'E:\\team-data',
    AGENTS_PC_TEAM_HOST: '127.0.0.2',
    AGENTS_PC_TEAM_PORT: '14090',
  }, { platform: 'win32', homeDirectory: 'C:\\Users\\person' });

  assert.equal(options.host, '127.0.0.2');
  assert.equal(options.port, 14090);
  assert.equal(options.boardPath, 'E:\\team-data\\coordination\\team.db');
  assert.equal(options.readToken, 'read-token-is-optional-and-independent');
});

test('service startup config rejects a missing or short board token', () => {
  assert.throws(
    () => serviceOptionsFromEnvironment({}, { platform: 'win32', homeDirectory: 'C:\\Users\\person' }),
    /at least 32 bytes/,
  );
  assert.throws(
    () => serviceOptionsFromEnvironment(
      { AGENTS_PC_TEAM_BOARD_TOKEN: 'too-short' },
      { platform: 'win32', homeDirectory: 'C:\\Users\\person' },
    ),
    /at least 32 bytes/,
  );
});

test('service startup config rejects an invalid listen port', () => {
  assert.throws(
    () => serviceOptionsFromEnvironment(
      { AGENTS_PC_TEAM_BOARD_TOKEN: token, AGENTS_PC_TEAM_PORT: '70000' },
      { platform: 'win32', homeDirectory: 'C:\\Users\\person' },
    ),
    /AGENTS_PC_TEAM_PORT/,
  );
});

test('HTTPS requires both a certificate file and a key file', () => {
  const env = { AGENTS_PC_TEAM_BOARD_TOKEN: token, AGENTS_PC_TEAM_TLS_CERT_FILE: ' server.pem ' };
  assert.throws(() => serviceOptionsFromEnvironment(env), /Set both/);
  assert.deepEqual(serviceOptionsFromEnvironment({
    ...env, AGENTS_PC_TEAM_TLS_KEY_FILE: 'key.pem',
  }).tlsFiles, { cert: 'server.pem', key: 'key.pem' });
});

test('network listeners require TLS and validate the local reverse proxy port', () => {
  const env = { AGENTS_PC_TEAM_BOARD_TOKEN: token };
  assert.throws(() => serviceOptionsFromEnvironment({
    ...env, AGENTS_PC_TEAM_HOST: '0.0.0.0',
  }), /requires TLS/);
  assert.throws(() => serviceOptionsFromEnvironment({
    ...env, AGENTS_PC_TEAM_LAN_PORT: '65536',
  }), /AGENTS_PC_TEAM_LAN_PORT/);
  assert.equal(serviceOptionsFromEnvironment({
    ...env, AGENTS_PC_TEAM_LAN_PORT: '8443',
  }).lanPort, 8443);
  assert.equal(serviceOptionsFromEnvironment({
    ...env, AGENTS_PC_TEAM_HOST: '0.0.0.0',
    AGENTS_PC_TEAM_TLS_CERT_FILE: 'cert.pem', AGENTS_PC_TEAM_TLS_KEY_FILE: 'key.pem',
  }).host, '0.0.0.0');
});

test('invalid TLS files fail startup before creating the service data directory', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'agents-pc-team-invalid-tls-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const invalidPem = path.join(directory, 'invalid.pem');
  const dataDirectory = path.join(directory, 'state');
  await fs.writeFile(invalidPem, 'invalid certificate and key');
  await assert.rejects(startAgentsPcTeamService({
    AGENTS_PC_TEAM_BOARD_TOKEN: token,
    AGENTS_PC_TEAM_DATA_DIR: dataDirectory,
    AGENTS_PC_TEAM_TLS_CERT_FILE: invalidPem,
    AGENTS_PC_TEAM_TLS_KEY_FILE: invalidPem,
  }), /Cannot load coordination TLS certificate and key/);
  await assert.rejects(fs.stat(dataDirectory), { code: 'ENOENT' });
});

test('device authenticator binds one unique token to one valid account and device', () => {
  const authenticate = createDeviceTokenAuthenticator(JSON.stringify([
    { account_id: 'account-a', device_id: 'windows-1', token: 'windows-device-token-'.padEnd(32, 'a') },
    { account_id: 'account-a', device_id: 'android-1', token: 'android-device-token-'.padEnd(32, 'b') },
  ]));

  assert.deepEqual(authenticate({
    headers: { 'x-team-device-token': 'windows-device-token-'.padEnd(32, 'a') },
  }), { accountId: 'account-a', deviceId: 'windows-1' });
  assert.deepEqual(authenticate({
    headers: { 'x-team-device-token': 'android-device-token-'.padEnd(32, 'b') },
  }), { accountId: 'account-a', deviceId: 'android-1' });
  assert.throws(
    () => authenticate({ headers: { 'x-team-device-token': 'unregistered-device-token-'.padEnd(32, 'x') } }),
    (error) => error.code === 'UNAUTHORIZED',
  );
  assert.throws(
    () => authenticate({ headers: {} }),
    (error) => error.code === 'UNAUTHORIZED',
  );
});

test('device credential configuration fails closed for malformed or ambiguous entries', () => {
  for (const configuration of ['{', '[]', '[{}]']) {
    assert.throws(() => createDeviceTokenAuthenticator(configuration), /AGENTS_PC_TEAM_DEVICE_CREDENTIALS/);
  }
  assert.throws(() => createDeviceTokenAuthenticator(JSON.stringify([
    { account_id: 'account-a', device_id: 'device-a', token: 'a'.repeat(32) },
    { account_id: 'account-a', device_id: 'device-a', token: 'b'.repeat(32) },
  ])), /repeat an account\/device identity/);
  assert.throws(() => createDeviceTokenAuthenticator(JSON.stringify([
    { account_id: 'account-a', device_id: 'device-a', token: 'a'.repeat(32) },
    { account_id: 'account-b', device_id: 'device-b', token: 'a'.repeat(32) },
  ])), /must not reuse a token/);
});

test('product entry point starts the coordination API with product configuration', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'agents-pc-team-service-'));
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  if (!address || typeof address === 'string') throw new Error('Unable to reserve a test port');
  await new Promise((resolve) => probe.close(resolve));

  let service;
  try {
    service = await startAgentsPcTeamService({
      AGENTS_PC_TEAM_BOARD_TOKEN: token,
      AGENTS_PC_TEAM_DATA_DIR: directory,
      AGENTS_PC_TEAM_HOST: '127.0.0.1',
      AGENTS_PC_TEAM_PORT: String(address.port),
    });
    const response = await fetch(`http://127.0.0.1:${address.port}/health`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).lan_instance, null);
    const discovery = `http://127.0.0.1:${address.port}/network/local`;
    const unauthorized = await fetch(discovery);
    assert.equal(unauthorized.status, 401);
    const authorized = await fetch(discovery, { headers: { 'x-team-token': token } });
    assert.deepEqual(await authorized.json(), { ok: true, instance: null, candidates: [] });
    assert.equal(service.board.dbPath, path.join(directory, 'coordination', 'team.db'));
  } finally {
    if (service) await service.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('product entry point authenticates session-index requests by registered device token', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'agents-pc-team-device-auth-'));
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  if (!address || typeof address === 'string') throw new Error('Unable to reserve a test port');
  await new Promise((resolve) => probe.close(resolve));

  const deviceToken = 'registered-windows-device-token'.padEnd(32, 'w');
  const secondDeviceToken = 'registered-other-account-device'.padEnd(32, 'o');
  let service;
  try {
    service = await startAgentsPcTeamService({
      AGENTS_PC_TEAM_BOARD_TOKEN: token,
      AGENTS_PC_TEAM_LAN_PORT: '8443',
      AGENTS_PC_TEAM_DEVICE_CREDENTIALS: JSON.stringify([
        { account_id: 'account-a', device_id: 'windows-1', token: deviceToken },
        { account_id: 'account-b', device_id: 'android-2', token: secondDeviceToken },
      ]),
      AGENTS_PC_TEAM_DATA_DIR: directory,
      AGENTS_PC_TEAM_HOST: '127.0.0.1',
      AGENTS_PC_TEAM_PORT: String(address.port),
    });

    const endpoint = `http://127.0.0.1:${address.port}`;
    const discovery = await fetch(`${endpoint}/network/local`, {
      headers: { 'x-team-device-token': deviceToken },
    });
    assert.equal(discovery.status, 200);
    const { instance, candidates } = await discovery.json();
    assert.ok(instance);
    assert.ok(candidates.every(({ port }) => port === 8443));
    assert.equal((await (await fetch(`${endpoint}/health`)).json()).lan_instance, instance);

    const syncResponse = await fetch(`http://127.0.0.1:${address.port}/session-index/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-team-device-token': deviceToken },
      body: JSON.stringify({
        batch_id: 'windows-session-index-1',
        device_sequence: 1,
        sessions: [{
          id: 'windows-1/codex/session-one',
          account_id: 'account-a',
          device_id: 'windows-1',
          source: 'codex',
          source_session_id: 'session-one',
          index_revision: '100:200',
          index_size_bytes: 100,
          source_updated_at: 200,
        }],
      }),
    });
    assert.equal(syncResponse.status, 200);
    const synced = await syncResponse.json();
    assert.equal(synced.account_id, 'account-a');
    assert.equal(synced.device_id, 'windows-1');

    const isolated = await fetch(`http://127.0.0.1:${address.port}/session-index/changes`, {
      headers: { 'x-team-device-token': secondDeviceToken },
    });
    assert.equal(isolated.status, 200);
    assert.deepEqual((await isolated.json()).changes, []);

    const unauthorized = await fetch(`http://127.0.0.1:${address.port}/session-index/changes`, {
      headers: { 'x-team-device-token': 'unregistered-device-token-'.padEnd(32, 'x') },
    });
    assert.equal(unauthorized.status, 401);
  } finally {
    if (service) await service.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
