import { randomUUID } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';
import { networkInterfaces } from 'node:os';

function privateAddress(address) {
  if (isIPv6(address)) return /^f[cd]/i.test(address);
  if (!isIPv4(address)) return false;
  const [first, second] = address.split('.').map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168) || (first === 100 && second >= 64 && second <= 127);
}

export function createLocalNetwork({ tls, lanPort, listen }) {
  const instance = tls || lanPort ? randomUUID() : null;
  return {
    instance,
    candidates() {
      const port = lanPort ?? (tls ? listen.port : null);
      if (!port) return [];

      const candidates = new Map();
      for (const entries of Object.values(networkInterfaces())) {
        for (const { address, internal } of entries) {
          if (internal || !privateAddress(address)) continue;
          if (!lanPort && address !== listen.host && listen.host !== '::'
              && !(listen.host === '0.0.0.0' && isIPv4(address))) continue;
          candidates.set(address, { address, port });
          if (candidates.size === 64) return [...candidates.values()];
        }
      }
      return [...candidates.values()];
    },
  };
}
