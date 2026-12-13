process.env.BICOLINK_CURL = '0'; // paksa jalur fetch supaya mock bisa dipakai
import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../lib/service.js';

function mockFetch(handler) {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body });
    return handler(String(url), init.method || 'GET', init);
  };
  return { calls, restore: () => (globalThis.fetch = orig) };
}
const html = (b, extra = {}) => new Response(b, { status: 200, headers: { 'content-type': 'text/html', ...extra } });

const sflRoutes = (opt = {}) => {
  let goCalls = 0;
  return (u, m, init) => {
    if (u === 'https://sfl.gl/PdKKCb') {
      return html('<form action="https://sfl.gl/redirect.php"><input type="hidden" name="ray_id" value="R1"><input type="hidden" name="alias" value="PdKKCb"></form>');
    }
    if (u.startsWith('https://sfl.gl/redirect.php?')) {
      assert.match(u, /ray_id=R1&alias=PdKKCb/);
      return new Response(null, { status: 302, headers: [['location', '/s/abc'], ['set-cookie', 'XSRF-TOKEN=XT%3D1abc; Path=/']] });
    }
    if (u === 'https://sfl.gl/s/abc') return html('<p>halaman sesi</p>');
    if (u.endsWith('/api/session')) return Response.json({ step: 1 });
    if (u.endsWith('/api/verify')) return Response.json({ target: '/redirect.php' });
    if (u === 'https://sfl.gl/redirect.php') {
      return html('<p>ok</p>', { 'set-cookie': 'XSRF-TOKEN=XT2; Path=/' });
    }
    if (u.endsWith('/api/go')) {
      goCalls++;
      if (opt.go419 && goCalls <= opt.go419) return Response.json({ message: 'expired' }, { status: 419 });
      return Response.json({ url: 'https://sfl.gl/ready/go/xyz' });
    }
    if (u === 'https://sfl.gl/ready/go/xyz') {
      return html('<script>window.location.href = "https:\\/\\/files.example\\/app.apk?a=1\\u0026b=2";</script>');
    }
    return new Response('?', { status: 599 });
  };
};

test('sfl.gl: alur penuh (mock)', { timeout: 30000 }, async () => {
  const mf = mockFetch(sflRoutes());
  try {
    const out = await run({ input: 'PdKKCb', provider: 'sflgl' });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.result.destination_url, 'https://files.example/app.apk?a=1&b=2');
    assert.equal(out.result.destination_host, 'files.example');
    assert.equal(out.result.providerName, 'SFL.gl');
    assert.equal(out.result.alias, 'PdKKCb');
    const sessions = mf.calls.filter((c) => c.url.endsWith('/api/session'));
    assert.equal(sessions.length, 2);
    const tok = JSON.parse(sessions[0].body)._token;
    assert.ok(tok.startsWith('XT=1abc#'), tok);
    assert.ok(tok.length <= 128);
    assert.ok(JSON.parse(sessions[1].body)._token.startsWith('XT2#'));
    const go = mf.calls.find((c) => c.url.endsWith('/api/go'));
    assert.equal(go.method, 'POST');
    assert.equal(JSON.parse(go.body).key, 500);
    assert.equal(JSON.parse(go.body).size, '4840.3160');
    const ver = mf.calls.find((c) => c.url.endsWith('/api/verify'));
    assert.deepEqual(JSON.parse(ver.body), { _a: 0, captcha: null, passcode: null });
  } finally {
    mf.restore();
  }
});

test('sfl.gl: 419 berulang di /api/go -> diulang dari awal dan berhasil', { timeout: 30000 }, async () => {
  const mf = mockFetch(sflRoutes({ go419: 2 }));
  try {
    const out = await run({ input: 'https://sfl.gl/PdKKCb' });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.result.destination_url, 'https://files.example/app.apk?a=1&b=2');
    assert.equal(out.result.rounds, 2);
  } finally {
    mf.restore();
  }
});

test('sfl.gl: 419 sekali di /api/go -> langsung pulih di putaran yang sama', { timeout: 30000 }, async () => {
  const mf = mockFetch(sflRoutes({ go419: 1 }));
  try {
    const out = await run({ input: 'PdKKCb', provider: 'sflgl' });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.result.rounds, 1);
  } finally {
    mf.restore();
  }
});

test('sfl.gl: tujuan berupa shortlink sfl.gl lagi -> diikuti', { timeout: 30000 }, async () => {
  const base = sflRoutes();
  const mf = mockFetch((u, m, init) => {
    if (u === 'https://sfl.gl/ready/go/xyz') {
      const second = mf.calls.filter((c) => c.url === 'https://sfl.gl/ready/go/xyz').length > 1;
      return second ? base(u, m, init) : html('<script>window.location.href = "https://sfl.gl/PdKKCb";</script>');
    }
    return base(u, m, init);
  });
  try {
    const out = await run({ input: 'PdKKCb', provider: 'sflgl' });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.result.destination_url, 'https://files.example/app.apk?a=1&b=2');
  } finally {
    mf.restore();
  }
});

test('sfl.gl: form menunjuk alamat privat -> ditolak', async () => {
  const mf = mockFetch(() => html('<form action="http://127.0.0.1/redirect.php"><input name="ray_id" value="R"><input name="alias" value="A"></form>'));
  try {
    const out = await run({ input: 'PdKKCb', provider: 'sflgl' });
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'parse_changed');
    assert.equal(mf.calls.length, 1);
  } finally {
    mf.restore();
  }
});

test('sfl.gl: halaman Cloudflare -> ip_blocked', async () => {
  const mf = mockFetch(() => html('<title>Just a moment...</title>'));
  try {
    const out = await run({ input: 'https://sfl.gl/PdKKCb' });
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'ip_blocked');
  } finally {
    mf.restore();
  }
});

test('sfl.gl: error jaringan tidak melempar, tapi dilaporkan', async () => {
  const mf = mockFetch(() => {
    throw new TypeError('fetch failed');
  });
  try {
    const out = await run({ input: 'https://sfl.gl/PdKKCb' });
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'network');
  } finally {
    mf.restore();
  }
});

test('bicolink: alur penuh (mock)', { timeout: 30000 }, async () => {
  const mf = mockFetch((u, m) => {
    if (u === 'https://bicolink.com/ik2B') return html('');
    if (u === 'https://bicolink.com/al/free/ik2B') {
      const verified = mf.calls.some((c) => c.url.includes('/al/verify/'));
      return html(verified ? '<div id="wpsafe-link"><a href="https://hop.example/step?geo=1">go</a></div>' : '<script>var nonce = "6e8ff928";</script>');
    }
    if (u.includes('/al/verify/')) return Response.json({ ok: true });
    if (u === 'https://hop.example/step?geo=1') {
      return html('<form id="go-link" action="/links/go"><input type="hidden" name="_method" value="POST"><input type="hidden" name="ad_form_data" value="AAA"></form>');
    }
    if (u === 'https://hop.example/links/go') return Response.json({ url: 'https://dest.example/f.zip', message: '' });
    return new Response('?', { status: 599 });
  });
  try {
    const out = await run({ input: 'ik2B', provider: 'bicolink' });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.result.destination_url, 'https://dest.example/f.zip');
    const verify = mf.calls.find((c) => c.url.includes('/al/verify/'));
    assert.match(String(verify.body), /nt_fb=[0-9a-z]+&nt_dari=tantangan/);
  } finally {
    mf.restore();
  }
});

test('bicolink: Connection Check -> ip_blocked', async () => {
  const mf = mockFetch(() => html('<title>Bicolink - Connection Check</title>'));
  try {
    const out = await run({ input: 'https://bicolink.com/ik2B' });
    assert.equal(out.ok, false);
    assert.equal(out.kind, 'ip_blocked');
  } finally {
    mf.restore();
  }
});
