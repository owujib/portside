import '../shared/legacy-env.js'; // must stay first: store.js reads PORTSIDE_DATA when it loads
import http from 'node:http';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Store } from './store.js';
import { findPath } from '../shared/model.js';
import { snapshotValues, persistChanged, initialOf } from '../shared/variables.js';
import { mapSecrets } from './secrets.js';
import { createScopes } from './sandbox.js';
import { executeRequest, sendSimple, applyAuthUpdate } from './executor.js';
import { runCollection } from './runner.js';
import { mockHandler } from './mock.js';
import { MonitorScheduler } from './monitors.js';
import { attachWsRelay } from './ws-relay.js';
import { importAny, importOpenApi } from './convert/index.js';
import { mergeSpecImport } from './convert/spec-merge.js';
import { parseSpec, makeApiSpec } from './contract.js';
import { exportPostmanCollection, exportPostmanEnvironment } from './convert/postman.js';
import { exportOpenApi, toYaml } from './convert/openapi-export.js';
import { fetchOAuth2Token, pkcePair } from './auth.js';
import { uid } from '../shared/model.js';
import { createGuard } from './guard.js';
import { SyncEngine } from './sync/engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VERSION =
  process.env.PORTSIDE_VERSION_INFO ||
  (() => {
    try {
      return JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')).version;
    } catch {
      return 'dev';
    }
  })();
const PORT = Number(process.env.PORT) || 4000;
const HOST = process.env.HOST || '127.0.0.1';
const BASIC = process.env.PORTSIDE_AUTH || ''; // "user:pass" to require HTTP basic auth

const store = new Store();
const monitors = new MonitorScheduler(store);
// optional sync add-on: idle unless the user connects to a sync server and links a workspace
const sync = new SyncEngine(store);
sync.startAuto();
const app = express();
const inflight = new Map(); // execId -> AbortController

app.disable('x-powered-by');
const LOOPBACK = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
// With PORTSIDE_AUTH every request must carry the team password, so the server may also answer under another
// host name, as it does behind a reverse proxy on the same machine (HOST=127.0.0.1, proxy for portside.corp.example).
const guard = createGuard({ token: process.env.PORTSIDE_TOKEN || '', loopbackOnly: LOOPBACK && !BASIC, port: () => server.address()?.port || PORT });

if (BASIC) {
  app.use((req, res, next) => {
    if (req.path.startsWith('/mock/')) return next();
    const h = req.headers.authorization || '';
    if (h === 'Basic ' + Buffer.from(BASIC).toString('base64')) return next();
    res.set('WWW-Authenticate', 'Basic realm="Portside"').status(401).send('Authentication required');
  });
}

// Mock servers accept any method/body, mount before body parsers.
app.use('/mock/:mockId', express.raw({ type: '*/*', limit: '20mb' }), mockHandler(store));

// Built-in echo endpoint for trying things out offline (like postman-echo).
// Options via query: ?status=404  ?delay=500  ?set_cookie=name=value
app.use('/echo', express.raw({ type: '*/*', limit: '20mb' }), (req, res) => {
  const text = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  const ct = req.get('content-type') || '';
  let json = null;
  let form = null;
  if (/json/i.test(ct)) {
    try {
      json = JSON.parse(text);
    } catch {}
  } else if (/x-www-form-urlencoded/i.test(ct)) form = Object.fromEntries(new URLSearchParams(text));
  const out = {
    method: req.method,
    path: req.path,
    url: req.originalUrl,
    query: req.query,
    headers: req.headers,
    cookies: Object.fromEntries((req.get('cookie') || '').split(';').filter(Boolean).map((c) => c.trim().split('=').map(decodeURIComponent))),
    body: json || form || (/multipart/i.test(ct) ? `[multipart ${text.length} bytes]` : text),
  };
  if (req.query.set_cookie) res.setHeader('Set-Cookie', `${req.query.set_cookie}; Path=/`);
  const status = Number(req.query.status) || 200;
  setTimeout(() => res.status(status).json(out), Math.min(30000, Number(req.query.delay) || 0));
});

app.get('/api/health', (req, res) => res.json({ ok: true, version: VERSION }));
app.use('/api', guard.api);
app.use(guard.login);

// JSON bodies for the API, except uploads: /api/files takes the raw bytes of any file (including .json files)
app.use('/api', express.json({ limit: '100mb', type: (req) => !req.url.startsWith('/files') && /json/i.test(req.headers['content-type'] || '') }));

const wrap = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch((e) => {
    console.error(e);
    if (!res.headersSent) res.status(e.status || 500).json({ error: e.message, ...(e.code ? { code: e.code } : {}) });
  });

// ---------------- workspaces ----------------
app.get('/api/workspaces', (req, res) => res.json(store.listWorkspaces()));
app.post('/api/workspaces', (req, res) => res.json(store.createWorkspace(req.body.name)));
app.patch('/api/workspaces/:id', (req, res) => res.json(store.renameWorkspace(req.params.id, req.body.name)));
app.delete('/api/workspaces/:id', wrap((req, res) => {
  store.deleteWorkspace(req.params.id);
  res.json({ ok: true });
}));

app.get('/api/ws/:wid/state', wrap((req, res) => {
  const st = store.ws(req.params.wid);
  res.json({ collections: st.collections, environments: st.environments, globals: st.globals, mocks: st.mocks, monitors: st.monitors, reviews: st.reviews });
}));

app.put('/api/ws/:wid/globals', wrap((req, res) => {
  store.setGlobals(req.params.wid, req.body.values || []);
  res.json({ ok: true });
}));

const KINDS = ['collections', 'environments', 'mocks', 'monitors', 'reviews'];

// ---------------- collection roles (linked workspaces, see docs/SYNC.md) ----------------
const ROLE_ACTIONS = { send: 'send its requests', edit: 'change it', delete: 'delete it', manage: 'change who has access' };
const ROLE_HINT = { send: 'Tester', edit: 'Editor', delete: 'Admin', manage: 'Admin' };
/** Throws 403 when your role on a synced collection does not allow the action. */
function requireCollection(wid, collectionId, action) {
  if (!collectionId || sync.can(wid, collectionId, action)) return;
  const role = sync.collectionRole(wid, collectionId);
  const name = store.get(wid, 'collections', collectionId)?.name || 'this collection';
  throw Object.assign(new Error(`You are a ${role} of “${name}”, so you cannot ${ROLE_ACTIONS[action]}. Ask an admin of the collection for the ${ROLE_HINT[action]} role.`), { status: 403, code: 'COLLECTION_ROLE' });
}
monitors.allowed = (wid, collectionId) => sync.can(wid, collectionId, 'send');

// ---------------- change requests (see shared/review.js) ----------------
/** You, as the author of change requests and comments: your sync account, or this computer's user. */
function me() {
  const u = sync.publicAccount()?.user;
  if (u) return { id: u.id, name: u.name || u.username };
  try {
    return { name: os.userInfo().username };
  } catch {
    return { name: 'You' };
  }
}
/** Who did what on a change request is recorded here, not taken from the app. Merging needs the Editor role. */
function reviewUpdate(wid, prev, next) {
  if (!next.target) throw Object.assign(new Error('A change request needs a target collection'), { status: 400 });
  const out = {};
  const who = me();
  out.author = prev ? prev.author : who;
  out.target = prev ? prev.target : next.target;
  out.updatedAt = Date.now();
  out.comments = (next.comments || []).map((c) => (c.author ? c : { ...c, author: who, at: c.at || Date.now() }));
  if (next.status !== (prev?.status || 'open')) {
    const isAuthor = !prev || (prev.author?.id ? prev.author.id === who.id : prev.author?.name === who.name);
    // merging needs the Editor role; closing or reopening someone else's request too
    if (next.status === 'merged' || !isAuthor) requireCollection(wid, out.target, 'edit');
    if (next.status === 'merged') out.merged = { by: who, at: Date.now() };
    else if (next.status === 'declined') out.closed = { by: who, at: Date.now() };
  }
  return out;
}
app.get('/api/me', (req, res) => res.json(me()));
app.post('/api/ws/:wid/:kind/reorder', wrap((req, res, next) => {
  if (!KINDS.includes(req.params.kind)) return next();
  store.reorder(req.params.wid, req.params.kind, req.body.ids || []);
  res.json({ ok: true });
}));
app.put('/api/ws/:wid/:kind/:id', wrap((req, res, next) => {
  const { wid, kind, id } = req.params;
  if (!KINDS.includes(kind)) return next();
  const obj = { ...req.body, id };
  if (kind === 'collections' && store.get(wid, kind, id)) requireCollection(wid, id, 'edit');
  if (kind === 'monitors') requireCollection(wid, obj.collectionId, 'send');
  if (kind === 'reviews') Object.assign(obj, reviewUpdate(wid, store.get(wid, kind, id), obj));
  store.put(wid, kind, obj);
  if (kind === 'monitors') monitors.schedule(wid, obj);
  res.json(obj);
}));
app.delete('/api/ws/:wid/:kind/:id', wrap((req, res, next) => {
  const { wid, kind, id } = req.params;
  if (!KINDS.includes(kind)) return next();
  if (kind === 'collections') requireCollection(wid, id, 'delete');
  store.remove(wid, kind, id);
  if (kind === 'monitors') monitors.unschedule(wid, id);
  res.json({ ok: true });
}));

// ---------------- history ----------------
app.get('/api/ws/:wid/history', wrap((req, res) => res.json(store.history(req.params.wid))));
app.delete('/api/ws/:wid/history', wrap((req, res) => {
  store.deleteHistory(req.params.wid);
  res.json({ ok: true });
}));
app.post('/api/ws/:wid/history/delete', wrap((req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.slice(0, 5000) : [];
  store.deleteHistoryIds(req.params.wid, ids);
  res.json({ ok: true, deleted: ids.length });
}));
app.delete('/api/ws/:wid/history/:id', wrap((req, res) => {
  store.deleteHistory(req.params.wid, req.params.id);
  res.json({ ok: true });
}));

// ---------------- send a single request ----------------
function chainFor(col, request, parentId) {
  if (!col) return [];
  let p = findPath(col, request.id);
  if (p) return p.slice(0, -1);
  if (parentId) p = findPath(col, parentId);
  return p || [col];
}

app.post('/api/ws/:wid/send', wrap(async (req, res) => {
  const { wid } = req.params;
  const { request, collectionId, parentId, environmentId, execId } = req.body;
  if (!request) return res.status(400).json({ error: 'request required' });
  requireCollection(wid, collectionId, 'send');
  const ws = store.ws(wid);
  const col = collectionId ? store.get(wid, 'collections', collectionId) : null;
  const env = environmentId ? store.get(wid, 'environments', environmentId) : null;
  const chain = chainFor(col, request, parentId);

  const globals = structuredClone(ws.globals.values || []);
  const colVars = structuredClone(col?.variables || []);
  const envVals = structuredClone(env?.values || []);
  const scopes = createScopes({ globals, collection: colVars, environment: envVals });
  const snaps = [globals, colVars, envVals].map((v) => [v, snapshotValues(v)]);

  const ac = new AbortController();
  const id = execId || uid();
  inflight.set(id, ac);
  let result;
  try {
    result = await executeRequest({ store, wid, item: request, chain, scopes, environmentName: env?.name, signal: ac.signal });
  } finally {
    inflight.delete(id);
  }

  // persist variable changes made by scripts
  const changed = {};
  if (store.settings.persistVariables) for (const [vals, snap] of snaps) persistChanged(vals, snap);
  if (scopes.globals.changed) {
    store.setGlobals(wid, globals);
    changed.globals = globals;
  }
  if (env && scopes.environment.changed) {
    env.values = envVals;
    store.put(wid, 'environments', env);
    changed.environment = { id: env.id, values: envVals };
  }
  if (col && scopes.collection.changed) {
    col.variables = colVars;
    store.put(wid, 'collections', col);
    changed.collectionVariables = { id: col.id, values: colVars };
  }
  if (result.authUpdate) {
    // token fetched or refreshed while sending: keep it where the auth is defined
    if (applyAuthUpdate(col, result.authUpdate)) store.put(wid, 'collections', col);
    changed.auth = { collectionId: col?.id || null, ...result.authUpdate };
    delete result.authUpdate;
  }

  const saved = store.addResponse(wid, request.id, result);
  if (saved) result.savedId = saved.id;
  store.addHistory(wid, {
    id: uid(),
    ts: Date.now(),
    method: request.method,
    url: request.url,
    name: request.name,
    status: result.response?.status ?? null,
    time: result.response?.time ?? null,
    error: result.error?.message || null,
    collectionId: collectionId || null,
    request,
  });
  res.json({ result, changed });
}));

const summarize = (e) => ({
  id: e.id,
  ts: e.ts,
  status: e.result.response?.status ?? null,
  statusText: e.result.response?.statusText ?? '',
  time: e.result.response?.time ?? null,
  size: e.result.response ? e.result.response.size.body + e.result.response.size.headers : null,
  error: e.result.error?.message || null,
  tests: e.result.tests?.length || 0,
  failed: e.result.tests?.filter((t) => !t.passed).length || 0,
});
app.get('/api/ws/:wid/responses/:reqId', wrap((req, res) => res.json(store.responses(req.params.wid, req.params.reqId).map(summarize))));
app.get('/api/ws/:wid/responses/:reqId/:respId', wrap((req, res) => {
  const list = store.responses(req.params.wid, req.params.reqId);
  const e = req.params.respId === 'latest' ? list[0] : list.find((x) => x.id === req.params.respId);
  if (!e) return res.status(404).json({ error: 'not found' });
  res.json({ ...e.result, savedId: e.id, savedAt: e.ts });
}));
app.delete('/api/ws/:wid/responses/:reqId', wrap((req, res) => {
  store.clearResponses(req.params.wid, req.params.reqId);
  res.json({ ok: true });
}));

app.post('/api/cancel/:execId', (req, res) => {
  inflight.get(req.params.execId)?.abort();
  res.json({ ok: true });
});

// ---------------- collection runner (Server-Sent Events) ----------------
app.post('/api/ws/:wid/run', wrap(async (req, res) => {
  requireCollection(req.params.wid, req.body?.collectionId, 'send');
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  const emit = (ev) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(ev)}\n\n`);
  };
  try {
    const summary = await runCollection({ store, wid: req.params.wid, ...req.body }, emit, ac.signal);
    if (summary && req.body.collectionId && req.body.saveRun !== false) {
      // keep the run for the collection's Runs tab (without response bodies)
      const results = summary.results.map(({ response, console: _c, ...r }) => ({ ...r, status: response?.status ?? r.status ?? null }));
      const saved = store.addRun(req.params.wid, req.body.collectionId, { ...summary, folderId: req.body.folderId || null, results });
      emit({ type: 'saved', runId: saved.id });
    }
  } catch (e) {
    emit({ type: 'error', message: e.message });
  }
  res.end();
}));

app.get('/api/ws/:wid/runs', wrap((req, res) => res.json(store.runs(req.params.wid, String(req.query.collectionId || '')))));
app.get('/api/ws/:wid/runs/:id', wrap((req, res) => {
  const r = store.run(req.params.wid, req.params.id);
  if (!r) return res.status(404).json({ error: 'Run not found' });
  res.json(r);
}));
app.delete('/api/ws/:wid/runs', wrap((req, res) => {
  store.deleteRuns(req.params.wid, String(req.query.collectionId || ''), req.query.id);
  res.json({ ok: true });
}));

// ---------------- monitors ----------------
app.post('/api/ws/:wid/monitors/:id/run', wrap(async (req, res) => {
  const run = await monitors.run(req.params.wid, req.params.id);
  res.json({ run, monitor: store.get(req.params.wid, 'monitors', req.params.id) });
}));

// ---------------- cookies ----------------
app.get('/api/ws/:wid/cookies', wrap((req, res) => {
  const data = store.jar(req.params.wid).serializeSync();
  res.json(data.cookies || []);
}));
app.post('/api/ws/:wid/cookies', wrap(async (req, res) => {
  const { domain, path: p = '/', name, value = '', expires, httpOnly, secure } = req.body;
  if (!domain || !name) return res.status(400).json({ error: 'domain and name required' });
  const d = domain.replace(/^\./, '');
  let str = `${name}=${value}; Domain=${d}; Path=${p}`;
  if (expires) str += `; Expires=${new Date(expires).toUTCString()}`;
  if (httpOnly) str += '; HttpOnly';
  if (secure) str += '; Secure';
  await store.jar(req.params.wid).setCookie(str, `${secure ? 'https' : 'http'}://${d}${p}`);
  store.saveJar(req.params.wid);
  res.json({ ok: true });
}));
app.delete('/api/ws/:wid/cookies', wrap(async (req, res) => {
  const jar = store.jar(req.params.wid);
  const { domain, path: p, name } = req.query;
  if (!domain) await jar.removeAllCookies();
  else if (name) await jar.store.removeCookie(domain, p || '/', name);
  else await jar.store.removeCookies(domain, null);
  store.saveJar(req.params.wid);
  res.json({ ok: true });
}));

// ---------------- import / export ----------------
app.post('/api/ws/:wid/import', wrap(async (req, res) => {
  const { wid } = req.params;
  let { text, filename, url } = req.body;
  if (url) {
    const r = await sendSimple(store, null, { method: 'GET', url, headers: [], body: null });
    if (r.status >= 400) throw new Error(`Fetching ${url} failed with ${r.status}`);
    text = r.body.toString('utf8');
    filename = url.split('/').pop();
  }
  const out = importAny(text || '', filename);
  // a spec that's already in the workspace: ask whether to update that collection (merging) instead of adding a copy
  const fromSpec = out.collections.length === 1 && out.collections[0].apiSpec?.title;
  if (fromSpec && !req.body.asNew) {
    const same = store.list(wid, 'collections').filter((c) => c.apiSpec?.title === fromSpec);
    if (same.length) return res.json({ matches: same.map((c) => ({ id: c.id, name: c.name })), title: fromSpec, collections: [], environments: [], globals: 0 });
  }
  for (const c of out.collections) store.put(wid, 'collections', c);
  for (const e of out.environments) store.put(wid, 'environments', e);
  if (out.globals) {
    const ws = store.ws(wid);
    const merged = [...ws.globals.values];
    for (const g of out.globals) {
      const i = merged.findIndex((x) => x.key === g.key);
      if (i >= 0) merged[i] = g;
      else merged.push(g);
    }
    store.setGlobals(wid, merged);
  }
  res.json({
    collections: out.collections.map((c) => ({ id: c.id, name: c.name })),
    environments: out.environments.map((e) => ({ id: e.id, name: e.name })),
    globals: out.globals ? out.globals.length : 0,
  });
}));

// an OpenAPI / Swagger spec to attach to a collection for contract tests (pasted, uploaded or fetched from a URL)
app.post('/api/spec/parse', wrap(async (req, res) => {
  let { text, filename, url } = req.body || {};
  if (url) {
    const r = await sendSimple(store, null, { method: 'GET', url, headers: [], body: null });
    if (r.status >= 400) throw new Error(`Fetching ${url} failed with ${r.status}`);
    text = r.body.toString('utf8');
    filename = url.split('/').pop();
  }
  let doc;
  try {
    doc = parseSpec(String(text || ''));
  } catch (e) {
    throw Object.assign(e, { status: 400 });
  }
  res.json(makeApiSpec(doc, filename || ''));
}));

// re-import a newer version of a spec into the collection that came from it: returns the merged collection and what changed
// (nothing is saved here; the app shows the summary and saves the collection like any other edit)
app.post('/api/spec/merge', wrap(async (req, res) => {
  let { text, filename, url, collection, removeMissing } = req.body || {};
  if (!collection || collection.type !== 'collection') throw Object.assign(new Error('collection is required'), { status: 400 });
  if (url) {
    const r = await sendSimple(store, null, { method: 'GET', url, headers: [], body: null });
    if (r.status >= 400) throw new Error(`Fetching ${url} failed with ${r.status}`);
    text = r.body.toString('utf8');
    filename = url.split('/').pop();
  }
  let doc;
  try {
    doc = parseSpec(String(text || ''));
  } catch (e) {
    throw Object.assign(e, { status: 400 });
  }
  res.json(mergeSpecImport(collection, importOpenApi(doc, filename || ''), { removeMissing: !!removeMissing }));
}));

const download = (res, name, data) => {
  res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\w.\- ]+/g, '_')}"`);
  res.json(data);
};
app.get('/api/ws/:wid/export/collection/:id', wrap((req, res) => {
  const c = store.get(req.params.wid, 'collections', req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  requireCollection(req.params.wid, c.id, 'edit'); // viewers and testers use it here, they do not take copies away
  download(res, `${c.name}.postman_collection.json`, exportPostmanCollection(c));
}));
// the collection as an OpenAPI 3.0 document (?format=json for JSON, YAML otherwise)
app.get('/api/ws/:wid/export/openapi/:id', wrap((req, res) => {
  const c = store.get(req.params.wid, 'collections', req.params.id);
  if (!c) return res.status(404).json({ error: 'not found' });
  requireCollection(req.params.wid, c.id, 'edit');
  const { doc } = exportOpenApi(c);
  const name = `${c.name}.openapi.${req.query.format === 'json' ? 'json' : 'yaml'}`.replace(/[^\w.\- ]+/g, '_');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  if (req.query.format === 'json') return res.json(doc);
  res.type('application/yaml').send(toYaml(doc));
}));
app.get('/api/ws/:wid/export/environment/:id', wrap((req, res) => {
  const e = store.get(req.params.wid, 'environments', req.params.id);
  if (!e) return res.status(404).json({ error: 'not found' });
  download(res, `${e.name}.postman_environment.json`, exportPostmanEnvironment(e));
}));
app.get('/api/ws/:wid/export/globals', wrap((req, res) => {
  const ws = store.ws(req.params.wid);
  download(res, 'globals.postman_globals.json', exportPostmanEnvironment({ id: 'globals', name: 'Globals', values: ws.globals.values }, 'globals'));
}));
/** Backup without secrets: secret variables and auth credentials blanked, initial values only, no OAuth token lists. */
function withoutSecrets(data) {
  const blank = mapSecrets(structuredClone(data), () => '');
  const vars = (list) => (list || []).map(({ initial, ...v }) => ({ ...v, value: v.type === 'secret' ? '' : initialOf({ ...v, initial }) }));
  const dropTokens = (node) => {
    if (node?.auth?.tokens) delete node.auth.tokens;
    for (const c of node?.items || []) dropTokens(c);
  };
  for (const c of blank.collections) {
    c.variables = vars(c.variables);
    dropTokens(c);
  }
  for (const e of blank.environments) e.values = vars(e.values);
  blank.globals = { ...blank.globals, values: vars(blank.globals?.values) };
  return blank;
}
app.get('/api/ws/:wid/export/workspace', wrap((req, res) => {
  const ws = store.ws(req.params.wid);
  const meta = store.listWorkspaces().find((w) => w.id === req.params.wid);
  // secrets are only exported when asked for explicitly (?secrets=1)
  const withSecrets = req.query.secrets === '1';
  const data = { collections: ws.collections, environments: ws.environments, globals: ws.globals };
  download(res, `${meta?.name || 'workspace'}.portside.json`, {
    portside: 1,
    exportedAt: new Date().toISOString(),
    name: meta?.name,
    includesSecrets: withSecrets,
    ...(withSecrets ? data : withoutSecrets(data)),
  });
}));

// ---------------- files ----------------
app.post('/api/files', express.raw({ type: '*/*', limit: '200mb' }), wrap((req, res) => {
  const name = decodeURIComponent(req.get('x-filename') || 'file');
  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  res.json(store.saveFile(name, body, req.get('content-type')));
}));
app.get('/api/files/:id', wrap((req, res) => {
  const f = store.readFile(req.params.id);
  if (!f) return res.status(404).json({ error: 'not found' });
  res.json({ id: f.id, name: f.name, size: f.size, contentType: f.contentType });
}));

// ---------------- settings ----------------
app.get('/api/settings', (req, res) => res.json(store.settings));
// ---------------- app menu: About, open folders, Quit ----------------
// The desktop entry (desktop/main.js) sets globalThis.__portsideApp = { quit, logsDir } before loading this file.
const desktopApp = () => globalThis.__portsideApp || null;
app.get('/api/app', (req, res) =>
  res.json({
    version: VERSION,
    desktop: !!desktopApp(),
    node: process.versions.node,
    platform: process.platform,
    dataDir: store.dir,
    logsDir: desktopApp()?.logsDir || null,
    canReveal: !!desktopApp() || LOOPBACK, // opening a folder happens on this machine: never for a network-exposed server
    canQuit: typeof desktopApp()?.quit === 'function',
    orgDefaults: { file: store.org.file, error: store.org.error, syncServer: store.org.syncServer, settings: Object.keys(store.org.settings) },
  })
);
app.post('/api/app/reveal', wrap((req, res) => {
  if (!desktopApp() && !LOOPBACK) throw Object.assign(new Error('Folders can only be opened when Portside runs on this computer'), { status: 403 });
  const dir = req.body?.what === 'logs' ? desktopApp()?.logsDir : store.dir; // fixed locations only, never a path from the request
  if (!dir || !fs.existsSync(dir)) throw Object.assign(new Error('That folder is not available'), { status: 404 });
  const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [dir]] : process.platform === 'darwin' ? ['open', [dir]] : ['xdg-open', [dir]];
  spawn(cmd, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  res.json({ ok: true, dir });
}));
app.post('/api/app/quit', (req, res) => {
  const quit = desktopApp()?.quit;
  if (typeof quit !== 'function') return res.status(404).json({ error: 'Quit is only available in the desktop app' });
  res.json({ ok: true });
  setTimeout(quit, 150); // let the response reach the window first
});

// ---------------- storage: status, backups, restore, UI state ----------------
app.get('/api/storage', (req, res) => res.json(store.storageStatus()));
app.post('/api/storage/backup', wrap((req, res) => res.json({ file: path.basename(store.backupNow('manual')) })));
app.post('/api/storage/restore', wrap((req, res) => {
  const out = store.restoreBackup(String(req.body?.file || ''));
  monitors.reload?.();
  res.json(out);
}));
app.delete('/api/storage/legacy/:name', wrap((req, res) => {
  store.deleteLegacy(req.params.name);
  res.json({ ok: true });
}));
app.get('/api/ui-state', (req, res) => res.json(store.uiState()));
app.put('/api/ui-state', express.json({ limit: '50mb' }), wrap((req, res) => res.json({ keys: store.setUiState(req.body || {}) })));
// vault (all workspaces share it; values never leave this machine except to the UI of this app)
app.get('/api/vault', (req, res) => res.json(store.vault()));
app.put('/api/vault', (req, res) => res.json(store.setVault(req.body?.secrets)));
app.put('/api/settings', (req, res) => res.json(store.updateSettings(req.body)));

// ---------------- OAuth 2.0 helpers ----------------
app.get('/api/oauth2/pkce', (req, res) => res.json(pkcePair(req.query.method)));
app.post('/api/oauth2/token', wrap(async (req, res) => {
  try {
    const tok = await fetchOAuth2Token(req.body, (m, u, h, b) => sendSimple(store, null, { method: m, url: u, headers: h, body: b }));
    res.json(tok);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
}));
app.get('/oauth/callback', (req, res) => {
  res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Authorization complete</title>
<body style="font-family:system-ui;padding:2rem;background:#1e1f22;color:#ddd">
<p>Authorization complete. You can close this window.</p>
<script>
  const data = { search: location.search, hash: location.hash };
  if (window.opener) { window.opener.postMessage({ type: 'portside-oauth', ...data }, location.origin); setTimeout(() => window.close(), 300); }
</script></body>`);
});

// ---------------- optional sync (self-hosted sync server, see docs/SYNC.md) ----------------
app.get('/api/sync', (req, res) => res.json({ account: sync.publicAccount(), expired: !!store.readSetting('syncAccount')?.data && !sync.account() }));
app.post('/api/sync/probe', wrap(async (req, res) => res.json(await sync.probe(String(req.body?.server || '')))));
app.post('/api/sync/connect', wrap(async (req, res) => res.json(await sync.connect(req.body || {}))));
app.post('/api/sync/disconnect', wrap(async (req, res) => (await sync.disconnect(), res.json({ ok: true }))));
app.get('/api/sync/workspaces', wrap(async (req, res) => {
  const links = store.syncLinks();
  const list = await sync.remote('GET', '/workspaces');
  res.json(list.map((w) => ({ ...w, linkedHere: links.find((l) => l.remoteId === w.id)?.wid || null })));
}));
app.post('/api/sync/clone', wrap(async (req, res) => res.json(await sync.cloneWorkspace(String(req.body?.remoteId || '')))));
// organization, team and sharing management is passed through to the sync server with the stored token
const REMOTE_PATHS = /^\/(me(\/password)?|workspaces(\/[\w-]+(\/(access|history|docs\/\w+\/[^/]+\/revisions\/\d+|collections\/[\w-]+\/access))?)?|orgs\/[\w-]+(\/(members|teams)(\/[\w-]+)?)?|teams\/[\w-]+(\/members\/[\w-]+)?)$/;
app.use('/api/sync/remote', wrap(async (req, res) => {
  if (!REMOTE_PATHS.test(req.path)) return res.status(404).json({ error: 'Not a sync server path' });
  const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  const out = await sync.remote(req.method, req.path + q, ['POST', 'PUT', 'PATCH'].includes(req.method) ? { ...(req.body || {}), ...(/\/collections\//.test(req.path) ? { device: sync.device } : {}) } : undefined);
  if (req.path === '/me' && req.method === 'GET') await sync.refreshMe().catch(() => {});
  res.json(out);
}));
app.get('/api/ws/:wid/sync', wrap((req, res) => {
  store.ws(req.params.wid);
  res.json(sync.status(req.params.wid));
}));
app.post('/api/ws/:wid/sync/link', wrap(async (req, res) => res.json(await sync.linkWorkspace(req.params.wid, req.body || {}))));
app.delete('/api/ws/:wid/sync/link', wrap((req, res) => (sync.unlink(req.params.wid), res.json({ ok: true }))));
app.put('/api/ws/:wid/sync/settings', wrap((req, res) => res.json(sync.settings(req.params.wid, req.body || {}))));
app.post('/api/ws/:wid/sync/now', wrap(async (req, res) => res.json(await sync.sync(req.params.wid, { reason: 'manual' }))));
app.post('/api/ws/:wid/sync/resolve', wrap(async (req, res) => res.json(await sync.resolve(req.params.wid, req.body || {}))));

// ---------------- UI ----------------
const dist = process.env.PORTSIDE_DIST || path.resolve(__dirname, '../client/dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(dist, 'index.html'));
  });
} else {
  app.get('/', (req, res) => res.type('text').send('UI not built. Run "npm run build" (or "npm run dev" for development on http://localhost:5173).'));
}

const server = http.createServer(app);
attachWsRelay(server, store, guard);

/** Resolves with the actual port once listening (PORT=0 lets the OS pick a free one, used by the desktop app). */
export const ready = new Promise((resolve, reject) => {
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE' && process.env.PORTSIDE_PORT_FALLBACK === '1' && !server.triedFallback) {
      server.triedFallback = true;
      return server.listen(0, HOST);
    }
    if (e.code === 'EADDRINUSE' && !process.env.PORTSIDE_EMBEDDED) {
      console.error(`Port ${PORT} is already in use (is Portside already running?). Stop the other process or start with another port, e.g. PORT=4001.`);
      process.exit(1);
    }
    reject(e);
  });
  server.once('listening', () => {
    const port = server.address().port;
    monitors.start();
    store.backupIfDue().catch((e) => console.warn('Backup failed: ' + e.message));
    console.log(`Portside running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${port}  (data: ${store.dir})`);
    if (!['127.0.0.1', 'localhost', '::1'].includes(HOST) && !BASIC)
      console.warn('WARNING: listening on a non-loopback address without PORTSIDE_AUTH. Anyone who can reach this port can send requests and run scripts as this machine.');
    resolve(port);
  });
  server.listen(process.env.PORT === '0' ? 0 : PORT, HOST);
});

export function shutdown() {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => {
      store.close();
      resolve();
    });
  });
}
