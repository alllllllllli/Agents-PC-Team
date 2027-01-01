import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer, request as httpsRequest } from 'node:https';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [executable, openssl, lanAddress] = process.argv.slice(2);
assert.ok(executable && openssl && lanAddress,
  'Usage: node lan-proxy.mjs <Rust executable> <OpenSSL executable> <local private IP>');

const build = fileURLToPath(new URL('../../../build/coordination-rust-tests/', import.meta.url));
await mkdir(build, { recursive: true });
const root = await mkdtemp(path.join(build, 'lan-'));
const sni = 'coordination.test';
const ownerHeaders = { 'x-team-token': randomBytes(32).toString('hex') };
const listeners = [];
let backend;
let service;
let exited;

async function startProxy(host, credentials) {
  const server = createServer(credentials, (incoming, outgoing) => {
    const upstream = httpRequest({
      hostname: '127.0.0.1', port: backend, path: incoming.url,
      method: incoming.method, headers: incoming.headers,
    }, (response) => {
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    });
    upstream.on('error', () => outgoing.destroy());
    incoming.pipe(upstream);
  });
  listeners.push(server);
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}

function query(hostname, port, route, ca, { headers = {}, body, servername = sni } = {}) {
  return new Promise((resolve, reject) => {
    const request = httpsRequest({
      hostname, port, path: route, servername, ca, agent: false,
      method: body === undefined ? 'GET' : 'POST',
      headers: { host: sni, 'content-type': 'application/json', ...headers },
      signal: AbortSignal.timeout(3000),
    }, async (response) => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        resolve({ status: response.statusCode, value: JSON.parse(Buffer.concat(chunks)) });
      } catch (error) {
        reject(error);
      }
    });
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

try {
  const config = path.join(root, 'openssl.cnf');
  const key = path.join(root, 'key.pem');
  const cert = path.join(root, 'cert.pem');
  await writeFile(config, `[req]\nprompt=no\ndistinguished_name=subject\nx509_extensions=extensions\n`
    + `[subject]\nCN=${sni}\n[extensions]\nsubjectAltName=DNS:${sni}\n`);
  execFileSync(path.resolve(openssl), [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-config', config, '-keyout', key, '-out', cert,
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, timeout: 10000 });
  const credentials = { key: await readFile(key), cert: await readFile(cert) };
  const publicPort = await startProxy('127.0.0.1', credentials);
  const lanPort = await startProxy(lanAddress, credentials);
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => !/^(AGENTS_PC_TEAM_|DSH_TEAM_)/i.test(name)));
  service = spawn(path.resolve(executable), [], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...env,
      AGENTS_PC_TEAM_HOST: '127.0.0.1',
      AGENTS_PC_TEAM_PORT: '0',
      AGENTS_PC_TEAM_DATA_DIR: path.join(root, 'data'),
      AGENTS_PC_TEAM_BOARD_TOKEN: ownerHeaders['x-team-token'],
      AGENTS_PC_TEAM_LAN_ADDRESSES: lanAddress,
      AGENTS_PC_TEAM_LAN_PORT: String(lanPort),
    },
  });
  let output = '';
  for (const stream of [service.stdout, service.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => { output = (output + chunk).slice(-8192); });
  }
  let spawnError;
  service.on('error', (error) => { spawnError = error; });
  exited = new Promise((resolve) => service.once('close', resolve));
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline && !spawnError && service.exitCode === null) {
    const port = output.match(/listening at http:\/\/127\.0\.0\.1:(\d+)/)?.[1];
    if (port) {
      backend = Number(port);
      break;
    }
    await delay(50);
  }
  assert.ok(backend, `Rust coordination did not start: ${spawnError?.message ?? output}`);

  const onPublic = (route, options) => query('127.0.0.1', publicPort, route, credentials.cert, options);
  const onLan = (route, options) => query(lanAddress, lanPort, route, credentials.cert, options);
  const initial = await onPublic('/health');
  assert.equal(initial.status, 200);
  assert.equal(initial.value.service, 'Agents-PC Team coordination');
  assert.equal(initial.value.listen_host, '127.0.0.1');
  assert.match(initial.value.lan_instance, /^[a-f0-9-]{36}$/);
  const discovery = await onPublic('/network/local', { headers: ownerHeaders });
  assert.equal(discovery.status, 200);
  assert.deepEqual(discovery.value, {
    ok: true, instance: initial.value.lan_instance,
    candidates: [{ address: lanAddress, port: lanPort }],
  });
  assert.equal((await onPublic('/network/local')).status, 401);
  await assert.rejects(onLan('/health', { servername: 'other.test' }), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });

  const issued = await onPublic('/devices/pair-code', { headers: ownerHeaders, body: {} });
  assert.equal(issued.status, 200);
  const pairing = await onLan('/devices/pair', {
    body: { code: issued.value.code, name: 'Trusted LAN test', platform: 'windows' },
  });
  assert.equal(pairing.status, 200);
  assert.ok(pairing.value.token);
  assert.equal((await onLan('/health')).value.lan_instance, discovery.value.instance);
  const device = { 'x-team-device-token': pairing.value.token };
  const localDiscovery = await onLan('/network/local', { headers: device });
  assert.equal(localDiscovery.status, 200);
  assert.deepEqual(localDiscovery.value, discovery.value);
  const revocation = await onPublic('/devices/revoke', {
    headers: ownerHeaders, body: { device_id: pairing.value.device_id },
  });
  assert.equal(revocation.status, 200);
  assert.equal((await onLan('/network/local', { headers: device })).status, 401);
  console.log('Trusted HTTPS hostname verification, authenticated LAN discovery, and shared Rust state passed.');
} finally {
  if (service?.pid && service.exitCode === null) service.kill();
  await exited;
  for (const listener of listeners) {
    await new Promise((resolve) => {
      listener.close(resolve);
      listener.closeAllConnections();
    });
  }
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
