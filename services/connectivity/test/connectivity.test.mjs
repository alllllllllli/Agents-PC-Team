import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { probeCoordinationService } from '../src/probe.js';
import { createSakuraClient } from '../src/sakura.js';

const apiToken = 'test-sakura-credential';

test('Sakura API v4 request shapes and displayed fields match the client contract', async () => {
  const calls = [];
  const { account, nodes, tunnels, createTunnel, editTunnel, migrateTunnel, deleteTunnel } =
    createSakuraClient(apiToken, async (url, { method, token, body }) => {
      assert.equal(url.origin, 'https://api.natfrp.com');
      assert.equal(token, apiToken);
      calls.push([method, url.pathname, body === undefined ? null : JSON.parse(JSON.stringify(body))]);
      if (method !== 'GET') return null;
      switch (url.pathname) {
        case '/v4/user/info':
          return { id: 7, name: 'test', token: apiToken, group: { name: 'Basic' } };
        case '/v4/nodes':
          return { 1: { name: 'Node', flag: 7, token: 'node-credential' } };
        case '/v4/tunnels':
          return [{ id: 9, online: true, export: 'launcher-material', locks: { edit: false } }];
      }
    });

  assert.deepEqual(await account(), { id: 7, name: 'test', group: { name: 'Basic' } });
  assert.deepEqual(await nodes(), { 1: { name: 'Node', flag: 7 } });
  assert.deepEqual(await tunnels(), [{ id: 9, online: true, locks: { edit: false } }]);
  await createTunnel({ name: 'Agents-PC Team', type: 'tcp', node: '1', localPort: '8443' });
  await editTunnel({ id: '9', note: '', localIp: '127.0.0.1', localPort: '9000' });
  await migrateTunnel({ id: '9', node: '2' });
  await deleteTunnel({ id: '9' });

  assert.deepEqual(calls, [
    ['GET', '/v4/user/info', null],
    ['GET', '/v4/nodes', null],
    ['GET', '/v4/tunnels', null],
    ['POST', '/v4/tunnels', { name: 'Agents-PC Team', type: 'tcp', node: 1, local_ip: '127.0.0.1', local_port: 8443 }],
    ['POST', '/v4/tunnel/edit', { id: 9, note: '', local_ip: '127.0.0.1', local_port: 9000 }],
    ['POST', '/v4/tunnel/migrate', { id: 9, node: 2 }],
    ['POST', '/v4/tunnel/delete', { ids: '9' }],
  ]);
});

test('invalid Sakura inputs fail before a request and echoed credentials stay out of output', async () => {
  assert.throws(() => createSakuraClient('bad\r\nheader'), /AGENTS_PC_TEAM_SAKURA_API_TOKEN/);
  const client = createSakuraClient(apiToken, async () => assert.fail('Unexpected request'));
  assert.throws(() => client.createTunnel({ name: 'Team', type: 'tcp', node: 1, localPort: 65536 }), /Local port/);
  assert.throws(() => client.editTunnel({ id: 9 }), /field to edit/);
  assert.throws(() => client.deleteTunnel({ id: 0 }), /Tunnel ID/);
  const echo = createSakuraClient(apiToken, async () => ({ name: apiToken }));
  await assert.rejects(echo.account(), /^Error: Sakura FRP response contains authentication material$/);
  await assert.rejects(echo.deleteTunnel({ id: 9 }), /^Error: Sakura FRP response contains authentication material$/);
  const invalid = createSakuraClient(apiToken, async () => [false]);
  await assert.rejects(invalid.tunnels(), /Invalid Sakura FRP tunnel response/);
});

test('probe sends only a health request to the supplied HTTPS origin', async () => {
  const ca = Buffer.from('test-ca');
  const send = async (url, options) => {
    assert.equal(url.href, 'https://team.example:8443/health');
    assert.deepEqual(options, { ca });
    return { service: 'Agents-PC Team coordination', details: 'other fields' };
  };
  assert.deepEqual(await probeCoordinationService('https://team.example:8443', { ca, send }), {
    endpoint: 'https://team.example:8443/health',
    service: 'Agents-PC Team coordination',
  });
  await assert.rejects(probeCoordinationService('https://team.example', {
    send: async () => ({ service: 'Other service' }),
  }), /did not identify itself/);
  for (const origin of ['http://team.example', 'https://user:pass@team.example',
    'https://team.example/path', 'https://team.example/?', 'https://team.example/#']) {
    await assert.rejects(probeCoordinationService(origin, { ca, send }), /Provide an HTTPS origin/);
  }
});

test('CLI rejects a token argument without echoing it', () => {
  const cli = fileURLToPath(new URL('../sakura.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 'account', '--token', apiToken], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid command options/);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(apiToken));
});
