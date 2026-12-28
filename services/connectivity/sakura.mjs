import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { probeCoordinationService } from './src/probe.js';
import { createSakuraClient } from './src/sakura.js';

const usage = `Usage: node services/connectivity/sakura.mjs <command> [options]

  account
  nodes
  tunnels
  create --name NAME --type tcp|https --node ID --local-port PORT
         [--local-ip HOST] [--remote VALUE] [--note TEXT] [--extra TEXT]
  edit --id ID [--local-ip HOST] [--local-port PORT] [--note TEXT] [--extra TEXT]
  migrate --id ID --node ID
  delete --id ID
  probe --origin https://HOST[:PORT] [--ca-file PATH]

Set AGENTS_PC_TEAM_SAKURA_API_TOKEN in the process environment for Sakura API commands.
The probe checks the public coordination health endpoint without any token.`;

const localFields = ['local-ip', 'local-port', 'note', 'extra'];
const commandOptions = new Map([
  ['account', []],
  ['nodes', []],
  ['tunnels', []],
  ['create', ['name', 'type', 'node', 'remote', ...localFields]],
  ['edit', ['id', ...localFields]],
  ['migrate', ['id', 'node']],
  ['delete', ['id']],
  ['probe', ['origin', 'ca-file']],
]);

async function run([command, ...args]) {
  if (!command || command === '--help' || command === '-h') {
    console.log(usage);
    return;
  }

  const optionNames = commandOptions.get(command);
  if (!optionNames) throw new Error('Unknown command. Use --help for usage');
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usage);
    return;
  }

  const options = Object.fromEntries(optionNames.map((name) => [name, { type: 'string' }]));
  let values;
  try {
    ({ values } = parseArgs({ args, options }));
  } catch {
    throw new Error('Invalid command options. Use --help for usage');
  }
  if (command === 'probe') {
    let ca;
    if (values['ca-file']) {
      try {
        ca = await readFile(values['ca-file']);
      } catch {
        throw new Error('Unable to read the certificate file');
      }
      if (!ca.toString().includes('-----BEGIN CERTIFICATE-----')) {
        throw new Error('The certificate file must contain a PEM certificate');
      }
    }
    console.log(JSON.stringify(await probeCoordinationService(values.origin, { ca }), null, 2));
    return;
  }

  const client = createSakuraClient(process.env.AGENTS_PC_TEAM_SAKURA_API_TOKEN);
  const fields = { ...values, localIp: values['local-ip'], localPort: values['local-port'] };
  const json = (value) => console.log(JSON.stringify(value, null, 2));
  switch (command) {
    case 'account': json(await client.account()); break;
    case 'nodes': json(await client.nodes()); break;
    case 'tunnels': json(await client.tunnels()); break;
    case 'create': await client.createTunnel(fields); console.log('Tunnel created.'); break;
    case 'edit': await client.editTunnel(fields); console.log('Tunnel updated.'); break;
    case 'migrate': await client.migrateTunnel(fields); console.log('Tunnel migrated.'); break;
    case 'delete': await client.deleteTunnel(fields); console.log('Tunnel deleted.'); break;
  }
}

try {
  await run(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
