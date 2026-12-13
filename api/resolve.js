import { run } from '../lib/service.js';
import { rateLimit } from '../lib/ratelimit.js';

function send(res, status, obj, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      try {
        return JSON.parse(req.body);
      } catch {
        return null;
      }
    }
    if (Buffer.isBuffer(req.body)) {
      try {
        return JSON.parse(req.body.toString('utf8'));
      } catch {
        return null;
      }
    }
    return req.body;
  }
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 20_000) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
}

export default async function handler(req, res) {
  try {
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOW_ORIGIN || '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      return res.end();
    }
    if (req.method !== 'POST') {
      return send(res, 405, { ok: false, kind: 'bad_input', error: 'Gunakan metode POST.' }, { Allow: 'POST' });
    }
    const body = await readBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return send(res, 400, { ok: false, kind: 'bad_input', error: 'Body harus berupa JSON object.' });
    }
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    const rl = rateLimit(ip);
    if (!rl.ok) {
      return send(
        res,
        429,
        { ok: false, kind: 'ip_blocked', error: 'Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.' },
        { 'Retry-After': String(rl.retryAfter) },
      );
    }
    return send(res, 200, await run(body));
  } catch (e) {
    return send(res, 500, { ok: false, kind: 'unknown', error: 'Kesalahan di server.', detail: String((e && e.message) || e).slice(0, 120) });
  }
}
