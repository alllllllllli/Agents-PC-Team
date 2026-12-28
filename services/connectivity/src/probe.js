import { requestJson } from './https-json.js';

const serviceName = 'Agents-PC Team coordination';

export async function probeCoordinationService(origin, { ca, send = requestJson } = {}) {
  let url;
  try {
    url = new URL(origin);
  } catch {
    throw new Error('Provide an HTTPS coordination service origin');
  }
  if (url.protocol !== 'https:' || url.username || url.password ||
      url.pathname !== '/' || url.href !== `${url.origin}/`) {
    throw new Error('Provide an HTTPS origin without credentials, a path, query, or fragment');
  }

  const endpoint = new URL('/health', url);
  const health = await send(endpoint, { ca });
  if (health?.service !== serviceName) {
    throw new Error('The endpoint did not identify itself as Agents-PC Team coordination');
  }
  return { endpoint: endpoint.href, service: health.service };
}
