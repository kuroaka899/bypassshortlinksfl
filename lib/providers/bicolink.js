// bicolink.com: slug -> human gate -> verify -> rantai redirect -> form go -> /links/go.
// Situs menolak TLS ClientHello Node, jadi kalau binary curl tersedia dipakai curl; kalau tidak ada,
// jatuh ke fetch (bisa ditolak situs, dan kalau begitu errornya dijelaskan ke pengguna).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fail, http, hostOf, isPublicHttpUrl, sleep, Jar, UA } from '../common.js';

const execFileP = promisify(execFile);
const BASE = 'https://bicolink.com';
const BICO_HOST = /(^|\.)bicolink\.com$/i;
const T = 25000;
const MAX_HOPS = 24;
const GO_DWELL = 5500;

let curlOk = null; // null = belum dicoba, true/false setelah percobaan pertama

const abs = (u, base) => {
  try {
    return new URL(u, base).toString();
  } catch {
    return '';
  }
};
const unesc = (s) => String(s).replace(/&amp;/g, '&').replace(/&#0?38;/g, '&').replace(/&quot;/g, '"');

export const answer = (nonce) => {
  let sum = 0;
  for (let i = 0; i < nonce.length; i++) sum = (sum * 31 + nonce.charCodeAt(i) + i) % 1000000007;
  return sum.toString(36);
};

export const nextHref = (html) => {
  let m = html.match(/id="wpsafe-link"[\s\S]{0,200}?<a[^>]+href="([^"]+)"/);
  if (m) return unesc(m[1]);
  m = html.match(/window\.location\.replace\("([^"]+)"\)/);
  if (m) {
    try {
      return JSON.parse('"' + m[1] + '"');
    } catch {
      return m[1];
    }
  }
  m = html.match(/http-equiv="refresh"[^>]*url=([^">]+)/i);
  if (m) return unesc(m[1]);
  return '';
};

export const goForm = (html) => {
  const m = html.match(/<form[^>]*id="go-link"[^>]*action="([^"]*)"[^>]*>([\s\S]*?)<\/form>/);
  if (!m) return null;
  const pairs = [];
  for (const inp of m[2].matchAll(/<input[^>]*>/g)) {
    const name = (inp[0].match(/name="([^"]*)"/) || [])[1];
    if (!name) continue;
    pairs.push([unesc(name), unesc((inp[0].match(/value="([^"]*)"/) || [])[1] || '')]);
  }
  return { action: m[1] || '/links/go', body: new URLSearchParams(pairs).toString() };
};

export const toUrl = (raw) => {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return BICO_HOST.test(hostOf(s) || '') ? s : '';
  if (/^[A-Za-z0-9_-]{2,20}$/.test(s)) return `${BASE}/${s}`;
  return '';
};

class Session {
  constructor() {
    this.jar = new Jar();
    this.dir = null;
  }

  async init() {
    if (curlOk === false || process.env.BICOLINK_CURL === '0') return;
    try {
      this.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bico-'));
      await fs.writeFile(path.join(this.dir, 'jar.txt'), '');
    } catch {
      this.dir = null;
    }
  }

  async close() {
    if (this.dir) await fs.rm(this.dir, { recursive: true, force: true }).catch(() => {});
  }

  async req(url, opt = {}) {
    if (!isPublicHttpUrl(url)) fail('bad_input', 'URL dalam rantai redirect tidak diizinkan.', url);
    let r;
    if (this.dir && curlOk !== false) {
      try {
        r = await this.curl(url, opt);
        curlOk = true;
      } catch (e) {
        if (e && e.code === 'ENOENT') curlOk = false;
        else throw e;
      }
    }
    if (!r) r = await this.viaFetch(url, opt);
    if (/Bicolink - Connection Check/.test(r.body)) {
      fail('ip_blocked', 'Bicolink memblokir permintaan ini (Connection Check). Tunggu lalu coba lagi.', `http ${r.status}`);
    }
    return r;
  }

  async viaFetch(url, opt) {
    const r = await http(url, {
      method: opt.method,
      accept: opt.accept || 'text/html,application/xhtml+xml,*/*;q=0.8',
      headers: opt.headers,
      body: opt.body,
      contentType: 'application/x-www-form-urlencoded',
      jar: this.jar,
      timeout: T,
      label: 'bicolink',
    });
    return { status: r.status, loc: r.location, body: r.text };
  }

  async curl(url, opt) {
    const jar = path.join(this.dir, 'jar.txt');
    const bodyFile = path.join(this.dir, 'body.html');
    const args = [
      '-sS', '--compressed', '--max-time', String(Math.round(T / 1000)), '-A', UA,
      '-H', 'accept: ' + (opt.accept || 'text/html,application/xhtml+xml,*/*;q=0.8'),
      '-D', '-', '-o', bodyFile, '-w', '\n__CODE__%{http_code}',
      '-b', jar, '-c', jar, '-X', opt.method || 'GET',
    ];
    for (const [k, v] of Object.entries(opt.headers || {})) args.push('-H', `${k}: ${v}`);
    if (opt.body) args.push('--data-binary', opt.body);
    args.push(url);
    let out;
    try {
      ({ stdout: out } = await execFileP('curl', args, { encoding: 'utf8', maxBuffer: 1 << 24 }));
    } catch (e) {
      if (e && e.code === 'ENOENT') throw e;
      fail('network', 'Tidak bisa terhubung ke bicolink.', e && e.message);
    }
    const status = Number((out.match(/__CODE__(\d+)/) || [])[1] || 0);
    const loc = ((out.match(/^location: (.+?)\r?$/im) || [])[1] || '').trim();
    const body = await fs.readFile(bodyFile, 'utf8').catch(() => '');
    return { status, loc, body };
  }

  post(url, form, referer) {
    return this.req(url, {
      method: 'POST',
      body: form,
      accept: 'application/json, text/html;q=0.9, */*;q=0.8',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-requested-with': 'XMLHttpRequest',
        ...(referer ? { referer } : {}),
      },
    });
  }
}

async function run(s, raw) {
  const chain = [];
  let cur = raw;
  let r = await s.req(cur);
  chain.push(cur);
  if (r.status >= 300 && r.status < 400 && r.loc) {
    cur = abs(r.loc, cur);
    r = await s.req(cur);
    chain.push(cur);
  }
  if (r.status === 404) fail('not_found', 'Link bicolink tidak ditemukan.', cur);
  if (r.status >= 500) fail('service_down', `Server bicolink sedang bermasalah (http ${r.status}).`);

  const origin = new URL(cur).origin;
  const slug = new URL(cur).pathname.split('/').filter(Boolean).pop() || '';
  if (!slug) fail('bad_input', 'Link bicolink tidak punya slug.', cur);
  const freeUrl = `${origin}/al/free/${slug}`;

  // human gate
  r = await s.req(freeUrl);
  chain.push(freeUrl);
  const nonce = (r.body.match(/var nonce = "([a-f0-9]+)"/) || [])[1] || '';
  if (nonce) {
    const v = await s.post(`${origin}/al/verify/${slug}`, `nt_fb=${answer(nonce)}&nt_dari=tantangan`, freeUrl);
    let ok = false;
    try {
      ok = !!JSON.parse(v.body).ok;
    } catch {
      /* abaikan */
    }
    if (!ok) fail('ip_blocked', 'Verifikasi human gate bicolink ditolak.', v.body);
    r = await s.req(freeUrl);
    chain.push(freeUrl);
  }

  // rantai redirect -> form go
  let hops = 0;
  let form = goForm(r.body);
  while (!form && hops++ < MAX_HOPS) {
    let next = '';
    if (r.status >= 300 && r.status < 400 && r.loc) next = abs(r.loc, cur);
    else next = abs(nextHref(r.body), cur);
    if (!next) fail('parse_changed', 'Rantai redirect bicolink terputus, halaman berubah.', `${cur} http ${r.status}`);
    cur = next;
    r = await s.req(cur);
    chain.push(cur);
    if (r.status === 404) fail('not_found', 'Link bicolink tidak ditemukan di tengah rantai.', cur);
    form = goForm(r.body);
  }
  if (!form) fail('parse_changed', 'Form go bicolink tidak ditemukan setelah rantai redirect.', cur);

  let g;
  for (let i = 0; i < 3; i++) {
    await sleep(i ? 3000 : GO_DWELL);
    g = await s.post(abs(form.action, cur), form.body, cur);
    if (!/Bad Request/.test(g.body)) break;
  }
  let dest = '';
  let msg = '';
  try {
    const j = JSON.parse(g.body);
    dest = typeof j.url === 'string' ? j.url.replace(/&amp;/g, '&') : '';
    msg = typeof j.message === 'string' ? j.message : '';
  } catch {
    /* abaikan */
  }
  if (!dest) {
    if (/Bad Request/.test(msg)) fail('ip_blocked', 'Bicolink menolak permintaan go (Bad Request).', msg);
    fail('parse_changed', 'Bicolink tidak mengembalikan URL tujuan.', msg || g.body);
  }
  if (!/^https?:\/\//i.test(dest)) fail('parse_changed', 'URL tujuan dari bicolink tidak valid.', dest);

  return { slug, destination_url: dest, destination_host: hostOf(dest) || '', hops, redirect_chain: chain };
}

export async function resolve(input) {
  const url = toUrl(input);
  if (!url) fail('bad_input', 'Input harus berupa link bicolink.com atau slug-nya.');
  const s = new Session();
  await s.init();
  try {
    return { original_url: url, ...(await run(s, url)) };
  } finally {
    await s.close();
  }
}
