// End-to-end tests against a real server process with a throwaway data directory.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';

const PORT = 4300 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'portside-test-'));
const TOKEN = 'test-token-' + Math.random().toString(36).slice(2);
// every API call made by these tests carries the session token, like the desktop app window does
const rawFetch = globalThis.fetch;
globalThis.fetch = (url, opts = {}) =>
  String(url).includes('/api/') ? rawFetch(url, { ...opts, headers: { ...(opts.headers || {}), 'x-portside-token': TOKEN } }) : rawFetch(url, opts);
let proc;
let wid;
let wsEcho;
let wsPort;

const json = async (method, url, body) => {
  const r = await fetch(BASE + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return r.json();
};
const req = (partial) => ({
  id: 'r-' + Math.random(),
  type: 'request',
  name: 'T',
  method: 'GET',
  url: '',
  params: [],
  pathVars: [],
  headers: [],
  body: { mode: 'none' },
  auth: { type: 'noauth' },
  scripts: { pre: '', test: '' },
  settings: {},
  ...partial,
});

before(async () => {
  proc = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT), PORTSIDE_DATA: dataDir, PORTSIDE_TOKEN: TOKEN, PORTSIDE_NO_DPAPI: '1' }, stdio: 'pipe' });
  for (let i = 0; i < 300; i++) { // up to 30 s: a cold start on a busy machine can be slow
    try {
      if ((await fetch(BASE + '/api/health')).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  wid = (await json('GET', '/api/workspaces'))[0].id;
  wsEcho = new WebSocketServer({ port: 0 });
  wsEcho.on('connection', (s, r) => {
    s.send('hello ' + (r.headers['x-who'] || ''));
    s.on('message', (m) => s.send('echo:' + m));
  });
  await new Promise((r) => wsEcho.on('listening', r));
  wsPort = wsEcho.address().port;
});

after(async () => {
  if (proc && proc.exitCode === null) await new Promise((r) => (proc.once('exit', r), proc.kill()));
  wsEcho?.close();
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('send: variables from environment, scripts persist env changes, cookies round trip', async () => {
  const env = { id: 'env1', name: 'E', values: [{ key: 'base', value: BASE, enabled: true }] };
  await json('PUT', `/api/ws/${wid}/environments/env1`, env);
  const r1 = await json('POST', `/api/ws/${wid}/send`, {
    environmentId: 'env1',
    request: req({ url: '{{base}}/echo/a?set_cookie=sid=xyz', scripts: { pre: '', test: "pm.environment.set('seen', pm.response.json().path)" } }),
  });
  assert.equal(r1.result.response.status, 200);
  assert.equal(r1.changed.environment.values.find((v) => v.key === 'seen').value, '/a');
  const r2 = await json('POST', `/api/ws/${wid}/send`, { environmentId: 'env1', request: req({ url: '{{base}}/echo/b' }) });
  const body = JSON.parse(Buffer.from(r2.result.response.bodyBase64, 'base64').toString());
  assert.equal(body.cookies.sid, 'xyz');
  const cookies = await json('GET', `/api/ws/${wid}/cookies`);
  assert.ok(cookies.some((c) => c.key === 'sid'));
});

test('send: multipart with uploaded file, graphql body, digest-less basic auth', async () => {
  const up = await (await fetch(BASE + '/api/files', { method: 'POST', headers: { 'x-filename': 'a.txt', 'content-type': 'text/plain' }, body: 'file-content' })).json();
  const r = await json('POST', `/api/ws/${wid}/send`, {
    request: req({
      method: 'POST',
      url: BASE + '/echo/up',
      body: { mode: 'formdata', formdata: [{ key: 'f', type: 'file', fileId: up.id, enabled: true }, { key: 't', value: 'v', type: 'text', enabled: true }] },
      auth: { type: 'basic', username: 'a', password: 'b' },
    }),
  });
  const echoed = JSON.parse(Buffer.from(r.result.response.bodyBase64, 'base64').toString());
  assert.match(echoed.headers['content-type'], /^multipart\/form-data; boundary=/);
  assert.equal(echoed.headers.authorization, 'Basic ' + Buffer.from('a:b').toString('base64'));
  assert.match(r.result.request.body, /f: \[file a.txt\]/);

  const g = await json('POST', `/api/ws/${wid}/send`, { request: req({ method: 'POST', url: BASE + '/echo/gql', body: { mode: 'graphql', graphql: { query: '{ me }', variables: '{"a":1}' } } }) });
  const gb = JSON.parse(Buffer.from(g.result.response.bodyBase64, 'base64').toString()).body;
  assert.deepEqual(gb, { query: '{ me }', variables: { a: 1 } });
});

test('send: redirects are followed and recorded; unresolved variables give a clear error', async () => {
  const srv = http.createServer((q, s) => {
    if (q.url === '/start') s.writeHead(302, { Location: '/end' }).end();
    else s.end('done');
  });
  await new Promise((r) => srv.listen(0, r));
  const port = srv.address().port;
  const r = await json('POST', `/api/ws/${wid}/send`, { request: req({ url: `http://127.0.0.1:${port}/start` }) });
  assert.equal(r.result.response.status, 200);
  assert.equal(r.result.response.redirects.length, 1);
  srv.closeAllConnections();
  srv.close();
  const bad = await json('POST', `/api/ws/${wid}/send`, { request: req({ url: '{{nope}}/x' }) });
  assert.equal(bad.result.error.code, 'UNRESOLVED_VARIABLE');
});

test('import Postman collection, run it via SSE runner, and serve examples from a mock', async () => {
  const text = fs.readFileSync('examples/demo.postman_collection.json', 'utf8');
  const imp = await json('POST', `/api/ws/${wid}/import`, { text });
  const colId = imp.collections[0].id;
  await json('PUT', `/api/ws/${wid}/environments/env2`, { id: 'env2', name: 'E2', values: [{ key: 'baseUrl', value: BASE, enabled: true }] });

  const res = await fetch(`${BASE}/api/ws/${wid}/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ collectionId: colId, environmentId: 'env2', persist: false }) });
  const events = (await res.text())
    .split('\n\n')
    .filter((x) => x.startsWith('data: '))
    .map((x) => JSON.parse(x.slice(6)));
  const done = events.find((e) => e.type === 'done').summary;
  assert.equal(done.requests, 8);
  assert.equal(done.tests.failed, 1, 'only the intentional failure');

  await json('PUT', `/api/ws/${wid}/mocks/m1`, { id: 'm1', name: 'M', collectionId: colId, delay: 0 });
  const mock = await fetch(`${BASE}/mock/m1/items`);
  assert.equal(mock.status, 200);
  assert.equal((await mock.json()).page, 2);
  assert.equal((await fetch(`${BASE}/mock/m1/nothing-here`)).status, 404);

  const exp = await json('GET', `/api/ws/${wid}/export/collection/${colId}`);
  assert.equal(exp.info.name, 'Portside Demo');
  assert.match(exp.info.schema, /v2\.1\.0/);
});

test('form-data: JSON file upload works and several files can share one key', async () => {
  const up = async (name, type, body) => (await fetch(BASE + '/api/files', { method: 'POST', headers: { 'x-filename': name, 'content-type': type }, body })).json();
  const a = await up('data.json', 'application/json', '{"a":1}');
  const b = await up('broken.json', 'application/json', '{not json');
  const c = await up('two.txt', 'text/plain', 'second');
  assert.equal(a.size, 7);
  assert.equal(b.size, 9, 'invalid JSON must still upload as raw bytes');
  const srv = http.createServer((q, s2) => {
    const chunks = [];
    q.on('data', (d) => chunks.push(d));
    q.on('end', () => s2.end(Buffer.concat(chunks)));
  });
  await new Promise((r) => srv.listen(0, r));
  const r = await json('POST', `/api/ws/${wid}/send`, {
    request: req({
      method: 'POST',
      url: `http://127.0.0.1:${srv.address().port}/`,
      body: { mode: 'formdata', formdata: [{ key: 'docs', type: 'file', enabled: true, files: [{ fileId: a.id, fileName: 'data.json' }, { fileId: b.id, fileName: 'broken.json' }, { fileId: c.id, fileName: 'two.txt' }] }] },
    }),
  });
  srv.closeAllConnections();
  srv.close();
  const raw = Buffer.from(r.result.response.bodyBase64, 'base64').toString();
  assert.equal((raw.match(/name="docs"/g) || []).length, 3);
  assert.ok(raw.includes('filename="data.json"\r\nContent-Type: application/json\r\n\r\n{"a":1}'), 'json file part');
  assert.ok(raw.includes('filename="broken.json"\r\nContent-Type: application/json\r\n\r\n{not json'), 'invalid json file part');
  assert.match(raw, /filename="two.txt"[\s\S]*second/);
});

test('response history is stored per request and restorable', async () => {
  const r = req({ id: 'hist-req', url: BASE + '/echo/h?n=1' });
  await json('POST', `/api/ws/${wid}/send`, { request: r });
  await json('POST', `/api/ws/${wid}/send`, { request: { ...r, url: BASE + '/echo/h?n=2&status=201' } });
  const list = await json('GET', `/api/ws/${wid}/responses/hist-req`);
  assert.equal(list.length, 2);
  assert.equal(list[0].status, 201);
  const latest = await json('GET', `/api/ws/${wid}/responses/hist-req/latest`);
  assert.equal(JSON.parse(Buffer.from(latest.response.bodyBase64, 'base64').toString()).query.n, '2');
  const older = await json('GET', `/api/ws/${wid}/responses/hist-req/${list[1].id}`);
  assert.equal(older.response.status, 200);
  await json('DELETE', `/api/ws/${wid}/responses/hist-req`);
  assert.equal((await json('GET', `/api/ws/${wid}/responses/hist-req`)).length, 0);
});

test('websocket relay forwards headers and messages', async () => {
  const relay = new WebSocket(`ws://127.0.0.1:${PORT}/api/ws-relay`, { headers: { 'x-portside-token': TOKEN } });
  const msgs = [];
  await new Promise((r) => relay.on('open', r));
  relay.on('message', (m) => msgs.push(JSON.parse(m.toString())));
  relay.send(JSON.stringify({ type: 'connect', url: `ws://127.0.0.1:${wsPort}`, headers: [{ key: 'X-Who', value: 'tester' }] }));
  const waitFor = async (pred) => {
    for (let i = 0; i < 50 && !msgs.some(pred); i++) await new Promise((r) => setTimeout(r, 50));
    return msgs.find(pred);
  };
  assert.ok(await waitFor((m) => m.type === 'open'));
  assert.equal((await waitFor((m) => m.type === 'message' && m.direction === 'in')).data, 'hello tester');
  relay.send(JSON.stringify({ type: 'send', data: 'ping' }));
  assert.ok(await waitFor((m) => m.direction === 'in' && m.data === 'echo:ping'));
  relay.close();
});

test('local API refuses requests without the session token, other origins and foreign hosts', async () => {
  const wsList = BASE + '/api/workspaces';
  assert.equal((await rawFetch(wsList)).status, 401);
  assert.equal((await fetch(wsList)).status, 200);
  assert.equal((await rawFetch(wsList, { headers: { 'x-portside-token': TOKEN, origin: 'https://evil.example' } })).status, 403);
  const viaHost = await new Promise((resolve) =>
    http.get({ host: '127.0.0.1', port: PORT, path: '/api/workspaces', headers: { host: 'attacker.example', 'x-portside-token': TOKEN } }, (r) => (r.resume(), resolve(r.statusCode)))
  );
  assert.equal(viaHost, 421);
  assert.equal((await rawFetch(BASE + '/api/health')).status, 200, 'health stays public for the single-instance check');
  // the app window exchanges ?portside_token= for an HttpOnly cookie
  const login = await rawFetch(BASE + '/?portside_token=' + TOKEN, { redirect: 'manual' });
  assert.equal(login.status, 302);
  const cookie = login.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  assert.equal((await rawFetch(wsList, { headers: { cookie: cookie.split(';')[0] } })).status, 200);
  assert.equal((await rawFetch(BASE + '/?portside_token=wrong', { redirect: 'manual' })).status, 401);
  // websocket relay without token is rejected
  await assert.rejects(
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/ws-relay`);
      ws.on('open', resolve);
      ws.on('error', reject);
    })
  );
});

test('auto-generated headers can be turned off per request; locked ones cannot', async () => {
  const wid = (await json('GET', '/api/workspaces'))[0].id;
  const send = async (disabledAutoHeaders) => {
    const r = await json('POST', `/api/ws/${wid}/send`, { request: req({ method: 'POST', url: `${BASE}/echo`, body: { mode: 'raw', rawLang: 'json', raw: '{"a":1}' }, disabledAutoHeaders }) });
    return Object.keys(JSON.parse(Buffer.from(r.result.response.bodyBase64, 'base64')).headers);
  };
  const all = await send([]);
  for (const h of ['user-agent', 'accept', 'accept-encoding', 'cache-control', 'content-type', 'content-length', 'host']) assert.ok(all.includes(h), h);
  const some = await send(['user-agent', 'cache-control', 'content-type', 'content-length', 'host']);
  assert.ok(!some.includes('user-agent') && !some.includes('cache-control') && !some.includes('content-type'));
  assert.ok(some.includes('content-length') && some.includes('host'), 'locked headers are always sent');
});

test('environments: scripts change current values, export keeps initial values, auto-persist setting', async () => {
  const env = { id: 'env-iv', name: 'IV', values: [{ id: 'v1', key: 'base', value: BASE, enabled: true }, { id: 'v2', key: 'token', value: 'initial-token', enabled: true }] };
  await json('PUT', `/api/ws/${wid}/environments/env-iv`, env);
  const send = () => json('POST', `/api/ws/${wid}/send`, { environmentId: 'env-iv', request: req({ url: '{{base}}/echo/x', scripts: { pre: '', test: "pm.environment.set('token', 'from-script')" } }) });
  const r = await send();
  const tok = r.changed.environment.values.find((v) => v.key === 'token');
  assert.deepEqual([tok.value, tok.initial], ['from-script', 'initial-token']);
  const exported = await (await fetch(`${BASE}/api/ws/${wid}/export/environment/env-iv`)).json();
  assert.equal(exported.values.find((v) => v.key === 'token').value, 'initial-token');
  await json('PUT', '/api/settings', { persistVariables: true });
  try {
    await json('PUT', `/api/ws/${wid}/environments/env-iv`, env);
    const r2 = await send();
    const t2 = r2.changed.environment.values.find((v) => v.key === 'token');
    assert.deepEqual([t2.value, t2.initial], ['from-script', 'from-script']);
    assert.equal(r2.changed.environment.values.find((v) => v.key === 'base').initial, undefined, 'untouched variables are left alone');
  } finally {
    await json('PUT', '/api/settings', { persistVariables: false });
  }
});

// Minimal NTLM server: issues a challenge on type 1 and verifies the NTLMv2 proof on type 3,
// requiring the same TCP connection like IIS does.
test('NTLM: handshake on one connection with a verified NTLMv2 response', async () => {
  const { verifyAuthenticate } = await import('../server/ntlm.js');
  const seen = [];
  const srv = http.createServer((q, s) => {
    const h = q.headers.authorization || '';
    const msg = h.startsWith('NTLM ') ? Buffer.from(h.slice(5), 'base64') : null;
    const type = msg && msg.length >= 12 ? msg.readUInt32LE(8) : 0;
    seen.push({ type, port: q.socket.remotePort });
    q.resume();
    if (type === 1) {
      const challenge = Buffer.from('0123456789abcdef', 'hex');
      q.socket.ntlmChallenge = challenge;
      const name = Buffer.from('TESTDOM', 'utf16le');
      const info = Buffer.alloc(4); // MsvAvEOL
      const b = Buffer.alloc(48);
      b.write('NTLMSSP\0', 0, 'latin1');
      b.writeUInt32LE(2, 8);
      b.writeUInt16LE(name.length, 12), b.writeUInt16LE(name.length, 14), b.writeUInt32LE(48, 16);
      b.writeUInt32LE(0x00808201, 20);
      challenge.copy(b, 24);
      b.writeUInt16LE(info.length, 40), b.writeUInt16LE(info.length, 42), b.writeUInt32LE(48 + name.length, 44);
      return s.writeHead(401, { 'WWW-Authenticate': 'NTLM ' + Buffer.concat([b, name, info]).toString('base64') }).end();
    }
    if (type === 3) {
      if (!q.socket.ntlmChallenge) return s.writeHead(401).end('handshake split across connections');
      const v = verifyAuthenticate(h.slice(5), q.socket.ntlmChallenge, 'S3cret!');
      return v.ok ? s.end(`welcome ${v.domain}/${v.user}`) : s.writeHead(401).end('bad proof');
    }
    s.writeHead(401, { 'WWW-Authenticate': 'NTLM' }).end();
  });
  await new Promise((r) => srv.listen(0, r));
  const url = `http://127.0.0.1:${srv.address().port}/secure`;
  try {
    const ok = await json('POST', `/api/ws/${wid}/send`, { request: req({ url, auth: { type: 'ntlm', username: 'CORP\\alice', password: 'S3cret!' } }) });
    assert.equal(ok.result.response.status, 200);
    assert.equal(Buffer.from(ok.result.response.bodyBase64, 'base64').toString(), 'welcome CORP/alice');
    assert.deepEqual(seen.map((x) => x.type), [1, 3]);
    assert.equal(seen[0].port, seen[1].port, 'both legs used the same connection');
    const bad = await json('POST', `/api/ws/${wid}/send`, { request: req({ url, auth: { type: 'ntlm', username: 'alice', domain: 'CORP', password: 'wrong' } }) });
    assert.equal(bad.result.response.status, 401);
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});

test('OAuth 2.0: expired token is refreshed before sending and stored on the collection', async () => {
  let refreshCalls = 0;
  const srv = http.createServer((q, s) => {
    let body = '';
    q.on('data', (c) => (body += c));
    q.on('end', () => {
      if (q.url === '/token') {
        refreshCalls++;
        const p = new URLSearchParams(body);
        if (p.get('grant_type') !== 'refresh_token' || p.get('refresh_token') !== 'R1') return s.writeHead(400).end('{"error":"invalid_grant"}');
        return s.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'NEW-TOKEN', refresh_token: 'R2', expires_in: 3600, token_type: 'Bearer' }));
      }
      s.end(q.headers.authorization || 'none');
    });
  });
  await new Promise((r) => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const r1 = req({ id: 'oauth-req', url: base + '/api', auth: { type: 'inherit' } });
    const col = { id: 'col-oauth', name: 'OAuth', items: [r1], variables: [], auth: { type: 'oauth2', accessToken: 'OLD', refreshToken: 'R1', expiresAt: Date.now() - 1000, accessTokenUrl: base + '/token', clientId: 'c', clientSecret: 's' } };
    await json('PUT', `/api/ws/${wid}/collections/col-oauth`, col);
    const out = await json('POST', `/api/ws/${wid}/send`, { collectionId: 'col-oauth', request: r1 });
    assert.equal(Buffer.from(out.result.response.bodyBase64, 'base64').toString(), 'Bearer NEW-TOKEN');
    assert.equal(out.changed.auth.nodeId, 'col-oauth');
    const saved = await json('GET', `/api/ws/${wid}/collections/col-oauth`).catch(() => null);
    const stored = saved?.auth || (await json('GET', `/api/ws/${wid}/state`)).collections.find((c) => c.id === 'col-oauth').auth;
    assert.deepEqual([stored.accessToken, stored.refreshToken], ['NEW-TOKEN', 'R2']);
    // second send reuses the stored token without refreshing again
    const again = await json('POST', `/api/ws/${wid}/send`, { collectionId: 'col-oauth', request: r1 });
    assert.equal(Buffer.from(again.result.response.bodyBase64, 'base64').toString(), 'Bearer NEW-TOKEN');
    assert.equal(refreshCalls, 1);
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});

test('scripts: a failing pre-request script stops the send and errors say where they came from', async () => {
  const col = { id: 'col-err', type: 'collection', name: 'Errs', variables: [], auth: { type: 'noauth' }, scripts: { pre: '', test: 'const ok = 1;\nundefinedThing.x;' }, items: [] };
  const r1 = req({ id: 'req-err', name: 'Failing', url: BASE + '/echo/e', scripts: { pre: '// line 1\nthrow new Error("boom")', test: '' } });
  col.items.push(r1);
  await json('PUT', `/api/ws/${wid}/collections/col-err`, col);
  const a = await json('POST', `/api/ws/${wid}/send`, { collectionId: 'col-err', request: r1 });
  assert.equal(a.result.response, null, 'request was not sent');
  assert.equal(a.result.error.code, 'PRE_REQUEST_SCRIPT_ERROR');
  assert.deepEqual(
    (({ name, message, line, event, sourceType, sourceId }) => ({ name, message, line, event, sourceType, sourceId }))(a.result.scriptErrors[0]),
    { name: 'Error', message: 'boom', line: 2, event: 'prerequest', sourceType: 'request', sourceId: 'req-err' }
  );
  // collection-level post-response error: request is sent, error points at the collection script
  const r2 = { ...r1, scripts: { pre: '', test: '' } };
  const b = await json('POST', `/api/ws/${wid}/send`, { collectionId: 'col-err', request: r2 });
  assert.equal(b.result.response.status, 200);
  assert.deepEqual([b.result.scriptErrors[0].sourceType, b.result.scriptErrors[0].sourceId, b.result.scriptErrors[0].line, b.result.scriptErrors[0].event], ['collection', 'col-err', 2, 'test']);
});

test('vault: {{vault:name}} resolves only for allowed domains and is encrypted at rest', async () => {
  const saved = await json('PUT', '/api/vault', { secrets: [{ key: 'apiKey', value: 'VAULT-SECRET-9', allowedDomains: '127.0.0.1' }, { key: 'other', value: 'O', allowedDomains: 'api.example.com' }] });
  assert.equal(saved.length, 2);
  const ok = await json('POST', `/api/ws/${wid}/send`, { request: req({ url: BASE + '/echo/v', headers: [{ key: 'X-Key', value: '{{vault:apiKey}}', enabled: true }] }) });
  const body = JSON.parse(Buffer.from(ok.result.response.bodyBase64, 'base64').toString());
  assert.equal(body.headers['x-key'], 'VAULT-SECRET-9');
  // not an allowed domain: the reference stays unresolved and a warning is logged
  const blocked = await json('POST', `/api/ws/${wid}/send`, { request: req({ url: BASE + '/echo/v', headers: [{ key: 'X-Key', value: '{{vault:other}}', enabled: true }] }) });
  const body2 = JSON.parse(Buffer.from(blocked.result.response.bodyBase64, 'base64').toString());
  assert.equal(body2.headers['x-key'], '{{vault:other}}');
  assert.ok(blocked.result.console.some((l) => /not one of its allowed domains/.test(l.message)));
  // the database never holds the secret in clear text
  const dbFiles = fs.readdirSync(dataDir).filter((f) => f.startsWith('portside.db'));
  const raw = dbFiles.map((f) => fs.readFileSync(path.join(dataDir, f)).toString('latin1')).join('');
  assert.ok(!raw.includes('VAULT-SECRET-9'));
  await json('PUT', '/api/vault', { secrets: [] });
});

test('history: entries can be deleted in bulk', async () => {
  for (let i = 0; i < 3; i++) await json('POST', `/api/ws/${wid}/send`, { request: req({ url: BASE + '/echo/h' + i }) });
  const before = await json('GET', `/api/ws/${wid}/history`);
  const ids = before.slice(0, 2).map((h) => h.id);
  const out = await json('POST', `/api/ws/${wid}/history/delete`, { ids });
  assert.equal(out.deleted, 2);
  const after = await json('GET', `/api/ws/${wid}/history`);
  assert.equal(after.length, before.length - 2);
  assert.ok(!after.some((h) => ids.includes(h.id)));
});

test('workspace export leaves secrets out unless asked for', async () => {
  await json('PUT', `/api/ws/${wid}/environments/env-exp`, { id: 'env-exp', name: 'Exp', values: [{ id: 's', key: 'tok', value: 'CURRENT-SECRET', initial: 'INITIAL-SECRET', type: 'secret', enabled: true }, { id: 'p', key: 'host', value: 'current.example', initial: 'shared.example', enabled: true }] });
  await json('PUT', `/api/ws/${wid}/collections/col-exp`, { id: 'col-exp', type: 'collection', name: 'Exp', variables: [], items: [], auth: { type: 'oauth2', accessToken: 'AT-SECRET', tokens: [{ id: 't', name: 'n', accessToken: 'LIST-SECRET' }] } });
  const plain = await (await fetch(`${BASE}/api/ws/${wid}/export/workspace`)).text();
  for (const s of ['CURRENT-SECRET', 'INITIAL-SECRET', 'AT-SECRET', 'LIST-SECRET', 'current.example']) assert.ok(!plain.includes(s), `${s} must not be exported by default`);
  const doc = JSON.parse(plain);
  assert.equal(doc.includesSecrets, false);
  assert.equal(doc.environments.find((e) => e.id === 'env-exp').values.find((v) => v.key === 'host').value, 'shared.example');
  const full = await (await fetch(`${BASE}/api/ws/${wid}/export/workspace?secrets=1`)).text();
  for (const s of ['CURRENT-SECRET', 'INITIAL-SECRET', 'AT-SECRET', 'LIST-SECRET']) assert.ok(full.includes(s), `${s} is included on request`);
  assert.equal(JSON.parse(full).includesSecrets, true);
});

test('settings: HTTP proxy with authentication and bypass list', async () => {
  const target = http.createServer((q, s) => s.end(JSON.stringify({ path: q.url, via: q.headers['x-via'] || null })));
  await new Promise((r) => target.listen(0, '127.0.0.1', r));
  const seen = [];
  // a minimal forward proxy: absolute-URI requests, Proxy-Authorization required
  const proxy = http.createServer((q, s) => {
    seen.push({ url: q.url, auth: q.headers['proxy-authorization'] || null });
    if (q.headers['proxy-authorization'] !== 'Basic ' + Buffer.from('pu:pp').toString('base64')) return s.writeHead(407, { 'proxy-authenticate': 'Basic' }).end();
    const u = new URL(q.url);
    const headers = { ...q.headers, 'x-via': 'qa-proxy' };
    delete headers['proxy-authorization'];
    const up = http.request({ host: '127.0.0.1', port: target.address().port, path: u.pathname + u.search, method: q.method, headers }, (r) => (s.writeHead(r.statusCode, r.headers), r.pipe(s)));
    q.pipe(up);
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  const url = `http://portside-proxy-test.invalid:${target.address().port}/through?x=1`; // only reachable through the proxy
  try {
    await json('PUT', '/api/settings', { proxy: { enabled: true, url: `http://127.0.0.1:${proxy.address().port}`, bypass: 'localhost', auth: { username: 'pu', password: 'pp' } } });
    const r = await json('POST', `/api/ws/${wid}/send`, { request: req({ url }) });
    assert.equal(r.result.response?.status, 200, r.result.error?.message);
    const body = JSON.parse(Buffer.from(r.result.response.bodyBase64, 'base64').toString());
    assert.deepEqual(body, { path: '/through?x=1', via: 'qa-proxy' });
    assert.equal(seen.at(-1).url, url, 'absolute URI sent to the proxy');
    // hosts on the bypass list go direct
    const before = seen.length;
    await json('PUT', '/api/settings', { proxy: { enabled: true, url: `http://127.0.0.1:${proxy.address().port}`, bypass: 'localhost,127.0.0.1', auth: { username: 'pu', password: 'pp' } } });
    const direct = await json('POST', `/api/ws/${wid}/send`, { request: req({ url: `http://127.0.0.1:${target.address().port}/direct` }) });
    assert.equal(JSON.parse(Buffer.from(direct.result.response.bodyBase64, 'base64').toString()).via, null);
    assert.equal(seen.length, before, 'bypassed host did not touch the proxy');
    // wrong credentials: the proxy's 407 is shown, not hidden
    await json('PUT', '/api/settings', { proxy: { enabled: true, url: `http://127.0.0.1:${proxy.address().port}`, bypass: '', auth: { username: 'pu', password: 'wrong' } } });
    assert.equal((await json('POST', `/api/ws/${wid}/send`, { request: req({ url }) })).result.response?.status, 407);
  } finally {
    await json('PUT', '/api/settings', { proxy: { enabled: false, url: '', bypass: 'localhost,127.0.0.1', auth: { username: '', password: '' } } });
    proxy.close();
    target.close();
  }
});

test('settings: custom CA and client certificate (mutual TLS)', async () => {
  const https = await import('node:https');
  const fx = (f) => fs.readFileSync(path.join('test', 'fixtures', 'tls', f));
  // the server only accepts clients with a certificate issued by the test CA
  const server = https.createServer({ key: fx('server.key'), cert: fx('server.crt'), ca: fx('ca.crt'), requestCert: true, rejectUnauthorized: true }, (q, s) => s.end(JSON.stringify({ client: q.socket.getPeerCertificate().subject?.CN })));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `https://localhost:${server.address().port}/mtls`;
  const upload = async (name) => ({ fileId: (await (await fetch(BASE + '/api/files', { method: 'POST', headers: { 'x-filename': name, 'content-type': 'application/x-pem-file' }, body: fx(name) })).json()).id, name });
  try {
    // without the CA the self-issued server certificate is rejected
    const noCa = await json('POST', `/api/ws/${wid}/send`, { request: req({ url }) });
    assert.ok(noCa.result.error && /certificate|self[- ]signed|issuer/i.test(noCa.result.error.message), noCa.result.error?.message);
    // CA but no client certificate: the server refuses the handshake
    const ca = await upload('ca.crt');
    await json('PUT', '/api/settings', { certificates: { ca, clients: [] } });
    const noClient = await json('POST', `/api/ws/${wid}/send`, { request: req({ url }) });
    assert.ok(noClient.result.error, 'no client certificate: no response');
    // CA and a client certificate for this host
    // the CA given as a file on disk (as organization defaults do), the client certificate uploaded
    await json('PUT', '/api/settings', { certificates: { ca: { path: path.resolve('test', 'fixtures', 'tls', 'ca.crt') }, clients: [{ host: 'localhost', cert: await upload('client.crt'), key: await upload('client.key') }] } });
    const ok = await json('POST', `/api/ws/${wid}/send`, { request: req({ url }) });
    assert.equal(ok.result.response?.status, 200, ok.result.error?.message);
    assert.equal(JSON.parse(Buffer.from(ok.result.response.bodyBase64, 'base64').toString()).client, 'portside-client');
  } finally {
    await json('PUT', '/api/settings', { certificates: { ca: null, clients: [] } });
    server.close();
  }
});

test('app menu: About info; Quit and the logs folder exist only in the desktop app', async () => {
  const info = await json('GET', '/api/app');
  assert.equal(info.version, JSON.parse(fs.readFileSync('package.json', 'utf8')).version);
  assert.equal(info.desktop, false);
  assert.equal(info.canQuit, false);
  assert.equal(info.logsDir, null);
  assert.equal(path.resolve(info.dataDir), path.resolve(dataDir));
  const quit = await fetch(BASE + '/api/app/quit', { method: 'POST' });
  assert.equal(quit.status, 404);
  const logs = await fetch(BASE + '/api/app/reveal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ what: 'logs' }) });
  assert.equal(logs.status, 404);
  assert.equal((await rawFetch(BASE + '/api/app/quit', { method: 'POST' })).status, 401, 'needs the session token like every other call');
});
