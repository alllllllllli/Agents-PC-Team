import { TeamError } from './domain.js';

const resourceRoot = 'viking://resources/projects/agents-pc-team/';
const maxRefs = 8;
const maxResponseBytes = 65_536;
const maxContentBytes = 16_384;

export function normalizeMemoryRefs(value = []) {
  if (!Array.isArray(value) || value.length > maxRefs) {
    throw new TeamError('INVALID_FIELD', `memory_refs must contain at most ${maxRefs} documents`);
  }
  const limited = value.map((uri) => {
    if (typeof uri !== 'string' || uri.length > 512 || !uri.startsWith(resourceRoot)) {
      throw new TeamError('INVALID_FIELD', 'Use a shared Agents-PC Team resource document URI');
    }
    const relativePath = uri.slice(resourceRoot.length);
    if (!/\.(?:md|txt)$/u.test(relativePath) || relativePath.split('/').some((part) =>
      !part || part.startsWith('.') || !/^[\p{L}\p{M}\p{N} _().-]+$/u.test(part))) {
      throw new TeamError('INVALID_FIELD', 'Use a shared Agents-PC Team resource document URI');
    }
    return uri;
  });
  return [...new Set(limited)].sort();
}

export function createOpenVikingReader(env = process.env) {
  const origin = env.AGENTS_PC_TEAM_OPENVIKING_ORIGIN?.trim();
  const apiKey = env.AGENTS_PC_TEAM_OPENVIKING_API_KEY?.trim();
  if (!origin && !apiKey) return undefined;
  let base;
  try {
    base = new URL(origin);
  } catch {
    throw new Error('Set a valid AGENTS_PC_TEAM_OPENVIKING_ORIGIN');
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
  if (base.href !== `${base.origin}/` || base.username || base.password
      || !(base.protocol === 'https:' || (base.protocol === 'http:' && loopback))) {
    throw new Error('Use an OpenViking HTTPS origin or HTTP on loopback');
  }
  if (!apiKey || /[\r\n]/u.test(apiKey)) throw new Error('Set AGENTS_PC_TEAM_OPENVIKING_API_KEY');

  return async (uri) => {
    const [reference] = normalizeMemoryRefs([uri]);
    const url = new URL('/api/v1/content/read', base);
    url.searchParams.set('uri', reference);
    url.searchParams.set('raw', 'true');
    try {
      const response = await fetch(url, {
        headers: { 'x-api-key': apiKey, accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error('Resource unavailable');
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > maxResponseBytes) throw new Error('Response too large');
        chunks.push(chunk);
      }
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (data?.status !== 'ok' || typeof data.result !== 'string'
          || Buffer.byteLength(data.result, 'utf8') > maxContentBytes) {
        throw new Error('Invalid resource response');
      }
      return data.result;
    } catch {
      throw new TeamError('MEMORY_UNAVAILABLE', 'Unable to read the authorized OpenViking resource');
    }
  };
}
