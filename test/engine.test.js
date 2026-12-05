// HTTP engine: request settings from the Settings tab.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { sendHttp, rawPathOf, tlsRange } from '../server/http-engine.js';

let a, b, A, B;
const seen = [];
const server = (handler) =>
  new Promise((r) => {
    const s = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c)).on('end', () => handler(req, res, body));
    });
    s.listen(0, '127.0.0.1', () => r(s));
  });

before(async () => {
  // b: a "different host" that records what it receives
  b = await server((req, res, body) => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || null, referer: req.headers.referer || null, body });
    res.end('ok');
  });
  B = `http://localhost:${b.address().port}`;
  a = await server((req, res, body) => {
    if (req.url.startsWith('/to-b')) return res.writeHead(302, { location: B + '/landed' }).end();
    if (req.url.startsWith('/301-same')) return res.writeHead(301, { location: '/echo' }).end();
    if (req.url.startsWith('/echo')) return res.end(JSON.stringify({ method: req.method, body }));
    res.end(JSON.stringify({ rawUrl: req.url }));
  });
  A = `http://127.0.0.1:${a.address().port}`;
});
after(() => {
  a.close();
  b.close();
});

const send = (o) => sendHttp({ method: 'GET', headers: [], body: null, ...o });

test('Authorization is dropped on cross-host redirect unless "Follow Authorization header" is on', async () => {
  seen.length = 0;
  await send({ url: A + '/to-b', headers: [['Authorization', 'Bearer x']] });
  await send({ url: A + '/to-b', headers: [['Authorization', 'Bearer x']], followAuthHeader: true });
  assert.deepEqual(seen.map((s) => s.auth), [null, 'Bearer x']);
});

test('Referer is set on redirect unless "Remove referer header on redirect" is on', async () => {
  seen.length = 0;
  await send({ url: A + '/to-b' });
  await send({ url: A + '/to-b', removeRefererOnRedirect: true });
  assert.deepEqual(seen.map((s) => s.referer), [A + '/to-b', null]);
});

test('"Follow original HTTP Method" keeps POST and its body across a 301', async () => {
  const def = await send({ url: A + '/301-same', method: 'POST', body: Buffer.from('payload'), headers: [['Content-Type', 'text/plain']] });
  assert.deepEqual(JSON.parse(def.body), { method: 'GET', body: '' });
  const keep = await send({ url: A + '/301-same', method: 'POST', body: Buffer.from('payload'), headers: [['Content-Type', 'text/plain']], followOriginalMethod: true });
  assert.deepEqual(JSON.parse(keep.body), { method: 'POST', body: 'payload' });
});

test('"Encode URL automatically" off sends the path exactly as typed', async () => {
  const typed = A + '/p?q=a b|c';
  const enc = JSON.parse((await send({ url: typed })).body).rawUrl;
  assert.equal(enc, '/p?q=a%20b|c');
  const raw = JSON.parse((await send({ url: A + '/p{x}^?q=1', encodeUrl: false })).body).rawUrl;
  const encoded = JSON.parse((await send({ url: A + '/p{x}^?q=1' })).body).rawUrl;
  assert.equal(raw, '/p{x}^?q=1');
  assert.equal(encoded, '/p%7Bx%7D%5E?q=1');
  await assert.rejects(send({ url: A + '/a b', encodeUrl: false }), /unescaped|space/i);
  assert.equal(rawPathOf('https://h:1/a b?x=1#frag'), '/a b?x=1');
  assert.equal(rawPathOf('h.com'), '/');
});

test('disabled TLS protocols become an enabled version range', () => {
  assert.deepEqual(tlsRange(['TLSv1', 'TLSv1.1']), { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.3' });
  assert.deepEqual(tlsRange(['TLSv1.3']), { minVersion: 'TLSv1', maxVersion: 'TLSv1.2' });
  assert.throws(() => tlsRange(['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3']), /disabled/);
});
