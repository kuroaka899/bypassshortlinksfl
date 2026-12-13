// Deteksi provider dari input (host link atau token JWT).
export const PROVIDERS = {
  move2link: { name: 'Move2Link', hosts: /(^|\.)(move2link\.(co|com)|siendu\.com)$/i },
  sub2unlock: { name: 'Sub2Unlock', hosts: /(^|\.)sub2unlock\.(io|com)$/i },
  bicolink: { name: 'Bicolink', hosts: /(^|\.)bicolink\.com$/i },
  sflgl: { name: 'SFL.gl', hosts: /(^|\.)sfl\.gl$/i },
};

const JWT = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export function detectProvider(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (JWT.test(s)) return 'move2link';
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
  for (const [key, p] of Object.entries(PROVIDERS)) {
    if (p.hosts.test(host)) return key;
  }
  if (JWT.test(u.searchParams.get('token') || '')) return 'move2link';
  return null;
}
