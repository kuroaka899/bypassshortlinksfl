import { PROVIDERS } from '../lib/detect.js';

export default function handler(req, res) {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(
    JSON.stringify({
      ok: true,
      name: 'MuuiLink',
      providers: Object.entries(PROVIDERS).map(([id, p]) => ({ id, name: p.name })),
    }),
  );
}
