import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../lib/service.js';
import { detectProvider } from '../lib/detect.js';
import { isPublicHttpUrl, kindOf, Fail } from '../lib/common.js';
import * as m2l from '../lib/providers/move2link.js';
import * as bico from '../lib/providers/bicolink.js';
import * as sfl from '../lib/providers/sflgl.js';
import * as s2u from '../lib/providers/sub2unlock.js';
import handler from '../api/resolve.js';

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const b64u = (s) => b64(s).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = (step, max) => `${b64u('{"alg":"HS256","typ":"JWT"}')}.${b64u(JSON.stringify({ step, max_step: max }))}.sig`;

function mockFetch(routes) {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ url: String(url), method });
    for (const [match, fn] of routes) {
      if (match(String(url), method)) return fn(String(url), init);
    }
    return new Response('not mocked', { status: 599 });
  };
  return { calls, restore: () => (globalThis.fetch = orig) };
}

test('detectProvider', () => {
  assert.equal(detectProvider('https://sfl.gl/PdKKCb'), 'sflgl');
  assert.equal(detectProvider('https://bicolink.com/ik2B'), 'bicolink');
  assert.equal(detectProvider('https://sub2unlock.io/NDuQy'), 'sub2unlock');
  assert.equal(detectProvider('https://move2link.co/8dfe44c'), 'move2link');
  assert.equal(detectProvider(`https://siendu.com/blog/x?token=${jwt(0, 1)}`), 'move2link');
  assert.equal(detectProvider(jwt(0, 1)), 'move2link');
  assert.equal(detectProvider('https://example.com/x'), null);
  assert.equal(detectProvider('abc123'), null);
  assert.equal(detectProvider('javascript:alert(1)'), null);
});

test('isPublicHttpUrl memblokir alamat internal', () => {
  assert.equal(isPublicHttpUrl('https://example.com/a'), true);
  for (const u of ['http://localhost/x', 'http://127.0.0.1/', 'http://10.0.0.5/', 'http://192.168.1.1/', 'http://169.254.169.254/latest', 'http://[::1]/', 'file:///etc/passwd', 'ftp://a.b/c']) {
    assert.equal(isPublicHttpUrl(u), false, u);
  }
});

test('move2link: parser murni', () => {
  assert.equal(m2l.fromTo(b64('https://example.com/file.zip')), 'https://example.com/file.zip');
  assert.equal(m2l.fromTo(b64('https://mega.nz/file/x#k')), 'https://mega.nz/file/x#k');
  assert.equal(m2l.fromTo(b64('ftp://example.com/x')), null);
  assert.equal(m2l.fromTo('!!!'), null);
  const t = jwt(2, 9);
  assert.deepEqual([m2l.jwtPayload(t).step, m2l.jwtPayload(t).max_step], [2, 9]);
  assert.equal(m2l.parseMintLocation(`https://siendu.com/en/r?token=${t}&x=1`).token, t);
  assert.equal(m2l.parseMintLocation('https://move2link.com/link-not-found?b=x').notFound, true);
  assert.equal(m2l.parseInput('abc123XY').url, 'https://move2link.co/abc123XY');
  const chain = [];
  const nested = `https://go.move2link.co/?to=${b64(`https://go.move2link.co/?to=${b64('https://host.example/g.bin')}`)}`;
  assert.equal(m2l.unwrapDest(nested, chain), 'https://host.example/g.bin');
  assert.equal(chain.length, 2);
  assert.equal(m2l.waitFor({ step: 0, max_step: 1 }), m2l.GAP_SINGLE);
  assert.equal(m2l.waitFor({ step: 0, max_step: 3 }), m2l.GAP_MULTI);
});

test('move2link: ?to= selesai tanpa request', async () => {
  const mf = mockFetch([]);
  try {
    const out = await run({ input: `https://go.move2link.co/?to=${b64('https://example.com/f')}` });
    assert.equal(out.ok, true);
    assert.equal(out.done, true);
    assert.equal(out.result.destination_url, 'https://example.com/f');
    assert.equal(mf.calls.length, 0);
  } finally {
    mf.restore();
  }
});

test('move2link: alur bertahap (mint -> track -> finalize)', async () => {
  const mf = mockFetch([
    [(u) => u.startsWith('https://api.move2link.com/8dfe44c'), () => new Response(null, { status: 302, headers: { location: `https://siendu.com/en/r?token=${jwt(0, 2)}` } })],
    [(u, m) => u.endsWith('/views/track') && m === 'PUT', () => Response.json({ status: {}, data: { token: jwt(1, 2) } })],
    [(u, m) => u.endsWith('/views/finalize') && m === 'POST', () => Response.json({ status: {}, data: { redirect_url: `https://go.move2link.co/?to=${b64('https://files.example/real.zip')}` } })],
  ]);
  try {
    let out = await run({ input: 'https://move2link.co/8dfe44c' });
    assert.equal(out.ok, true);
    assert.equal(out.done, false);
    assert.equal(out.pending.waitMs, 12000);
    assert.equal(out.pending.maxStep, 2);

    out = await run({ state: out.state });
    assert.equal(out.done, false);
    assert.equal(out.pending.label, 'Finalisasi');

    out = await run({ state: out.state });
    assert.equal(out.ok, true);
    assert.equal(out.done, true);
    assert.equal(out.result.destination_url, 'https://files.example/real.zip');
    assert.equal(out.result.provider, 'move2link');
    assert.equal(out.result.views, 2);
    assert.deepEqual(mf.calls.map((c) => c.method), ['GET', 'PUT', 'POST']);
  } finally {
    mf.restore();
  }
});

test('move2link: alias tidak ada -> error not_found', async () => {
  const mf = mockFetch([[(u) => u.includes('/gone'), () => new Response(null, { status: 404 })]]);
  try {
    const out = await run({ input: 'https://move2link.co/gone' });
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'not_found');
  } finally {
    mf.restore();
  }
});

test('move2link: state palsu ditolak', async () => {
  assert.equal((await run({ state: { p: 'move2link', s: { t: 'bukan-jwt' } } })).ok, false);
  assert.equal((await run({ state: { p: 'evil', s: {} } })).ok, false);
});

test('bicolink: fungsi murni', () => {
  assert.equal(bico.answer(''), '0');
  assert.equal(bico.answer('abc'), bico.answer('abc'));
  assert.match(bico.answer('6e8ff928ce3a183f'), /^[0-9a-z]+$/);
  assert.equal(bico.nextHref('<div id="wpsafe-link"><a href="https://x/?geo=1" rel="nofollow">'), 'https://x/?geo=1');
  assert.equal(bico.nextHref('<script>window.location.replace("https:\\/\\/a.b\\/c")</script>'), 'https://a.b/c');
  assert.equal(bico.nextHref('<meta http-equiv="refresh" content="0;url=https://a.b/?id=1">'), 'https://a.b/?id=1');
  assert.equal(bico.nextHref('<p>x</p>'), '');
  const f = bico.goForm('<form id="go-link" action="/links/go"><input type="hidden" name="_method" value="POST"/><input type="hidden" name="ad_form_data" value="AAA&amp;BBB"/></form>');
  assert.equal(f.action, '/links/go');
  assert.equal(f.body, '_method=POST&ad_form_data=AAA%26BBB');
  assert.equal(bico.goForm('<div/>'), null);
  assert.equal(bico.toUrl('ik2B'), 'https://bicolink.com/ik2B');
  assert.equal(bico.toUrl('https://bicolink.com/ik2B'), 'https://bicolink.com/ik2B');
  assert.equal(bico.toUrl('https://evil.example/x'), '');
  assert.equal(bico.toUrl('a b c'), '');
});

test('sfl.gl: validasi input dan token', () => {
  assert.equal(sfl.toUrl('PdKKCb'), 'https://sfl.gl/PdKKCb');
  assert.equal(sfl.toUrl('https://sfl.gl/PdKKCb'), 'https://sfl.gl/PdKKCb');
  assert.equal(sfl.toUrl('https://evil.example/PdKKCb'), null);
  assert.equal(sfl.toUrl('a b'), null);
  assert.equal(sfl.isShortlink('https://sfl.gl/abc'), true);
  assert.equal(sfl.isShortlink('https://sfl.gl/ready/go/abc'), false);
  const long = sfl.makeToken(encodeURIComponent('x'.repeat(300)));
  assert.equal(long.length, 128);
  assert.ok(long.includes('#'));
  assert.ok(sfl.makeToken('%E0%A4%A').startsWith('%E0%A4%A#'));
  assert.ok(sfl.makeToken('abc%3D').startsWith('abc=#'));
});

test('sub2unlock: parser dan jalur cepat (mock)', async () => {
  assert.equal(s2u.normalizeUrl('NDuQy'), 'https://sub2unlock.io/NDuQy');
  assert.equal(s2u.normalizeUrl('a b'), null);
  assert.equal(s2u.isChallenge('<title>Just a moment...</title>'), true);
  const page = '<html><a href="https://www.youtube.com/@x">Subscribe</a><a href="https://dl.example/get">Unlock Link</a></html>';
  const mf = mockFetch([
    [(u) => u.startsWith('https://sub2unlock.io/'), () => new Response(page, { status: 200, headers: { 'content-type': 'text/html' } })],
    [(u) => u === 'https://dl.example/get', () => new Response(null, { status: 302, headers: { location: 'https://final.example/file.zip' } })],
    [(u) => u === 'https://final.example/file.zip', () => new Response('x', { status: 200 })],
  ]);
  try {
    const out = await run({ input: 'https://sub2unlock.io/NDuQy' });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.result.destination_url, 'https://final.example/file.zip');
    assert.equal(out.result.provider, 'sub2unlock');
  } finally {
    mf.restore();
  }
});

test('sub2unlock: Cloudflare challenge -> error jelas', async () => {
  const mf = mockFetch([[() => true, () => new Response('<title>Just a moment...</title>', { status: 403 })]]);
  try {
    const out = await run({ input: 'https://sub2unlock.io/NDuQy' });
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'ip_blocked');
  } finally {
    mf.restore();
  }
});

test('service: input kosong, provider tidak terdeteksi, provider salah', async () => {
  assert.equal((await run({ input: '' })).kind, 'bad_input');
  assert.equal((await run({ input: 'https://example.com/x' })).kind, 'bad_input');
  assert.equal((await run({ input: 'abc', provider: 'nope' })).kind, 'bad_input');
  assert.equal((await run({ input: 'https://evil.example/x', provider: 'sflgl' })).kind, 'bad_input');
});

test('kindOf memetakan error', () => {
  assert.equal(kindOf(new Fail('expired')), 'expired');
  assert.equal(kindOf(new Error('cloudflare challenge')), 'ip_blocked');
  assert.equal(kindOf(new Error('fetch failed')), 'network');
});

function fakeRes() {
  return {
    statusCode: 0, headers: {}, body: '',
    setHeader(k, v) { this.headers[k] = v; },
    end(b) { this.body = b; },
  };
}

test('api/resolve: metode, body, dan alur normal', async () => {
  let res = fakeRes();
  await handler({ method: 'GET', headers: {} }, res);
  assert.equal(res.statusCode, 405);

  res = fakeRes();
  await handler({ method: 'POST', headers: {}, body: 'bukan json' }, res);
  assert.equal(res.statusCode, 400);

  res = fakeRes();
  await handler({ method: 'POST', headers: { 'x-forwarded-for': '9.9.9.9' }, body: { input: `https://go.move2link.co/?to=${b64('https://example.com/ok')}` } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).result.destination_url, 'https://example.com/ok');
  assert.match(res.headers['Content-Type'], /application\/json/);
});
