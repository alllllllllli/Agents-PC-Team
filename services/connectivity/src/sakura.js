import { requestJson } from './https-json.js';

const apiBase = new URL('https://api.natfrp.com/v4/');

function positiveInteger(value, name, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(number) || number < 1 || number > max) {
    throw new Error(`${name} must be an integer from 1 to ${max}`);
  }
  return number;
}

function localFields({ localIp, localPort, note, extra }) {
  return {
    local_ip: localIp,
    local_port: localPort === undefined ? undefined : positiveInteger(localPort, 'Local port', 65535),
    note,
    extra,
  };
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function publicFields(record, fields) {
  return Object.fromEntries(fields.filter((field) => Object.hasOwn(record, field))
    .map((field) => [field, record[field]]));
}

export function createSakuraClient(apiToken, send = requestJson) {
  const token = apiToken?.trim();
  if (!token || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) {
    throw new Error('Set a valid AGENTS_PC_TEAM_SAKURA_API_TOKEN in the process environment');
  }

  async function call(path, body) {
    const method = body === undefined ? 'GET' : 'POST';
    const result = await send(new URL(path, apiBase), { method, token, body });
    return body === undefined ? result : safeOutput(result);
  }

  function safeOutput(result) {
    if (result != null && JSON.stringify(result).includes(token)) {
      throw new Error('Sakura FRP response contains authentication material');
    }
    return result;
  }

  return {
    async account() {
      const account = await call('user/info');
      if (!isObject(account)) throw new Error('Invalid Sakura FRP account response');
      const details = publicFields(account, ['id', 'name', 'avatar', 'speed', 'tunnels', 'traffic']);
      if (isObject(account.group)) details.group = publicFields(account.group, ['name', 'level', 'expires']);
      if (isObject(account.ban)) details.ban = publicFields(account.ban, ['title', 'reason']);
      return safeOutput(details);
    },
    async nodes() {
      const nodes = await call('nodes');
      if (!isObject(nodes)) throw new Error('Invalid Sakura FRP node response');
      const fields = ['id', 'name', 'host', 'description', 'flag', 'vip'];
      return safeOutput(Object.fromEntries(Object.entries(nodes).filter(([, node]) => isObject(node))
        .map(([key, node]) => [key, publicFields(node, fields)])));
    },
    async tunnels() {
      const tunnels = await call('tunnels');
      if (!Array.isArray(tunnels) || !tunnels.every(isObject)) {
        throw new Error('Invalid Sakura FRP tunnel response');
      }
      const fields = ['id', 'name', 'node', 'type', 'online', 'status', 'status_reason',
        'note', 'extra', 'remote', 'local_ip', 'local_port'];
      const details = tunnels.map((tunnel) => {
        const details = publicFields(tunnel, fields);
        if (isObject(tunnel.locks)) details.locks = publicFields(tunnel.locks, ['edit', 'delete', 'migrate']);
        return details;
      });
      return safeOutput(details);
    },
    createTunnel({ name, type, node, localIp = '127.0.0.1', localPort, note, extra, remote }) {
      if (!name?.trim()) throw new Error('Tunnel name is required');
      if (!['tcp', 'https'].includes(type)) throw new Error('Tunnel type must be tcp or https');
      return call('tunnels', {
        name,
        type,
        node: positiveInteger(node, 'Node ID'),
        local_ip: localIp,
        local_port: positiveInteger(localPort, 'Local port', 65535),
        note,
        extra,
        remote,
      });
    },
    editTunnel({ id, localIp, localPort, note, extra }) {
      const fields = localFields({ localIp, localPort, note, extra });
      if (Object.values(fields).every((field) => field === undefined)) {
        throw new Error('Supply at least one tunnel field to edit');
      }
      return call('tunnel/edit', { id: positiveInteger(id, 'Tunnel ID'), ...fields });
    },
    migrateTunnel({ id, node }) {
      return call('tunnel/migrate', {
        id: positiveInteger(id, 'Tunnel ID'),
        node: positiveInteger(node, 'Node ID'),
      });
    },
    deleteTunnel({ id }) {
      return call('tunnel/delete', { ids: String(positiveInteger(id, 'Tunnel ID')) });
    },
  };
}
