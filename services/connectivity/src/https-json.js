import { request } from 'node:https';

const maxBodyBytes = 1024 * 1024;

export function requestJson(url, { method = 'GET', token, body, ca, timeoutMs = 15000 } = {}) {
  const headers = { accept: 'application/json' };
  const payload = body === undefined ? undefined : JSON.stringify(body);
  if (token) headers.authorization = `Bearer ${token}`;
  if (payload !== undefined) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = Buffer.byteLength(payload);
  }

  return new Promise((resolve, reject) => {
    const requestHandle = request(url, {
      method,
      headers,
      ca,
      rejectUnauthorized: true,
      signal: AbortSignal.timeout(timeoutMs),
    }, (response) => {
      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.destroy();
        reject(new Error(`HTTP ${response.statusCode}`));
        return;
      }

      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBodyBytes) {
          response.destroy(new Error('HTTPS response exceeds 1 MiB'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('error', (error) => {
        const message = error.message === 'HTTPS response exceeds 1 MiB'
          ? error.message
          : 'HTTPS response interrupted';
        reject(new Error(message));
      });
      response.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf8').trim();
          resolve(text ? JSON.parse(text) : null);
        } catch {
          reject(new Error('HTTPS response is not valid JSON'));
        }
      });
    });
    requestHandle.on('error', (error) => {
      const code = /^[A-Z][A-Z0-9_]*$/.test(error.code ?? '') ? ` (${error.code})` : '';
      reject(new Error(`HTTPS request failed${code}`));
    });
    requestHandle.end(payload);
  });
}
