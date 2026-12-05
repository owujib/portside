// Roles and permissions on collections: a collection is only seen, run or changed by the people an admin added.
// Checked at the sync server's API (what a non-member can get or change) and in the app's local server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createSyncServer } from '../sync-server/server.js';
import { SyncDb } from '../sync-server/db.js';
import { Store } from '../server/store.js';
import { SyncEngine } from '../server/sync/engine.js';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const dirs = [];
let srv, url, syncDir;
let alice, bob, carol, orgId, teamId, bobId, carolId, remoteId;
const computers = [];

before(async () => {
  syncDir = tmp('portside-acl-sync-');
  srv = createSyncServer({ dataDir: syncDir });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${srv.server.address().port}`;
});
after(async () => {
  for (const c of computers) c.store.close();
  await srv.close();
  // the app started by the last test can still hold its data folder for a moment on Windows: cleaning up temp files never fails the run
  for (const d of [syncDir, ...dirs]) {
    try {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    } catch {}
  }
});

const api = async (method, p, { token, body } = {}) => {
  const r = await fetch(url + '/v1' + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
function computer(name) {
  const dir = tmp('portside-acl-' + name + '-');
  dirs.push(dir);
  const store = new Store(dir, { key: crypto.randomBytes(32) });
  const c = { name, store, engine: new SyncEngine(store, { device: name }), wid: store.listWorkspaces()[0].id };
  computers.push(c);
  return c;
}
const token = (c) => c.engine.account().token;
const collection = (id, name) => ({ id, type: 'collection', name, variables: [], auth: { type: 'bearer', token: '{{key}}' }, items: [{ id: id + '-r1', type: 'request', name: 'Ping', method: 'GET', url: 'https://api.test/' + id, params: [], headers: [], body: { mode: 'none' }, auth: { type: 'inherit' } }] });
const access = (c, id, body) => api('PUT', `/workspaces/${remoteId}/collections/${id}/access`, { token: token(c), body });
const names = (c, wid = c.wid) => c.store.list(wid, 'collections').map((x) => x.name).sort();

test('setup: Alice owns a shared workspace; Bob is an editor of it through a team; Carol is only in the organization', async () => {
  alice = computer('alice');
  const acct = await alice.engine.connect({ server: url, username: 'alice', password: 'alice-pass-1', setup: true, org: 'Acme' });
  orgId = acct.orgs[0].id;
  bobId = (await api('POST', `/orgs/${orgId}/members`, { token: token(alice), body: { username: 'bob', password: 'bob-pass-12' } })).body.id;
  carolId = (await api('POST', `/orgs/${orgId}/members`, { token: token(alice), body: { username: 'carol', password: 'carol-pass-1' } })).body.id;
  teamId = (await api('POST', `/orgs/${orgId}/teams`, { token: token(alice), body: { name: 'Payments' } })).body.id;
  await api('PUT', `/teams/${teamId}/members/${bobId}`, { token: token(alice) });
  alice.store.put(alice.wid, 'collections', collection('pay', 'Payments API'));
  alice.store.put(alice.wid, 'collections', collection('hr', 'HR API'));
  await alice.engine.linkWorkspace(alice.wid, { name: 'Acme APIs' });
  remoteId = alice.engine.link(alice.wid).remoteId;
  await api('PUT', `/workspaces/${remoteId}/access`, { token: token(alice), body: { grants: [{ type: 'team', principal: teamId, role: 'editor' }] } });
  assert.equal(alice.engine.collectionRole(alice.wid, 'pay'), 'admin', 'the creator administers a new collection');
  bob = computer('bob');
  await bob.engine.connect({ server: url, username: 'bob', password: 'bob-pass-12' });
  carol = computer('carol');
  await carol.engine.connect({ server: url, username: 'carol', password: 'carol-pass-1' });
});

test('new collections are closed: a workspace editor who was not added gets nothing about them', async () => {
  const ws = await bob.engine.cloneWorkspace(remoteId);
  bob.wid = ws.id;
  assert.deepEqual(names(bob), [], 'no collection arrived');
  const raw = await api('GET', `/workspaces/${remoteId}/changes?since=0`, { token: token(bob) });
  const cols = raw.body.docs.filter((d) => d.kind === 'collections');
  assert.ok(cols.length >= 2 && cols.every((d) => d.hidden && d.data === null), 'only opaque markers, no names or contents');
  assert.ok(!JSON.stringify(raw.body).includes('Payments API') && !JSON.stringify(raw.body).includes('api.test/pay'));
  const hist = await api('GET', `/workspaces/${remoteId}/history`, { token: token(bob) });
  assert.ok(!hist.body.some((h) => h.kind === 'collections'), 'history hides them too');
  assert.equal((await api('GET', `/workspaces/${remoteId}/docs/collections/pay/revisions/1`, { token: token(bob) })).status, 404);
  assert.equal((await api('GET', `/workspaces/${remoteId}/collections/pay/access`, { token: token(bob) })).status, 404);
  const push = await api('POST', `/workspaces/${remoteId}/push`, { token: token(bob), body: { changes: [{ kind: 'collections', id: 'pay', op: 'put', baseRev: 1, data: { id: 'pay', name: 'hacked' } }] } });
  assert.deepEqual([push.body.results[0].status, push.body.results[0].data], ['forbidden', undefined], 'refused without revealing the current version');
  assert.equal((await api('PUT', `/workspaces/${remoteId}/collections/pay/access`, { token: token(bob), body: { mode: 'open', grants: [] } })).status, 404);
});

test('viewer: the collection arrives, but it cannot be sent, changed or deleted', async () => {
  const r = await access(alice, 'pay', { mode: 'closed', grants: [{ type: 'user', principal: bobId, role: 'viewer' }] });
  assert.equal(r.status, 200);
  await bob.engine.sync(bob.wid);
  assert.deepEqual(names(bob), ['Payments API'], 'only the collection Bob was added to');
  assert.equal(bob.engine.collectionRole(bob.wid, 'pay'), 'viewer');
  assert.deepEqual(['read', 'send', 'edit', 'delete', 'manage'].map((a) => bob.engine.can(bob.wid, 'pay', a)), [true, false, false, false, false]);
  const col = bob.store.get(bob.wid, 'collections', 'pay');
  bob.store.put(bob.wid, 'collections', { ...col, name: 'Renamed by a viewer' });
  const s = await bob.engine.sync(bob.wid);
  assert.equal(s.pushed, 0);
  assert.match(bob.engine.status(bob.wid).notSent[0].reason, /viewer/);
  bob.store.put(bob.wid, 'collections', col);
  const push = await api('POST', `/workspaces/${remoteId}/push`, { token: token(bob), body: { changes: [{ kind: 'collections', id: 'pay', op: 'put', baseRev: 1, data: { ...col, name: 'x' } }] } });
  assert.equal(push.body.results[0].status, 'forbidden');
  const access2 = await api('GET', `/workspaces/${remoteId}/collections/pay/access`, { token: token(bob) });
  assert.equal(access2.body.role, 'viewer', 'members can see who else has access');
});

test('tester can send and run; editor can change; only admins delete or manage access', async () => {
  await access(alice, 'pay', { mode: 'closed', grants: [{ type: 'user', principal: bobId, role: 'tester' }] });
  await bob.engine.sync(bob.wid);
  assert.deepEqual(['send', 'edit'].map((a) => bob.engine.can(bob.wid, 'pay', a)), [true, false]);
  await access(alice, 'pay', { mode: 'closed', grants: [{ type: 'user', principal: bobId, role: 'editor' }] });
  await bob.engine.sync(bob.wid);
  const col = bob.store.get(bob.wid, 'collections', 'pay');
  bob.store.put(bob.wid, 'collections', { ...col, items: [...col.items, { ...col.items[0], id: 'pay-r2', name: 'Refund' }] });
  assert.equal((await bob.engine.sync(bob.wid)).pushed, 1, 'an editor’s change is sent');
  await alice.engine.sync(alice.wid);
  assert.ok(alice.store.get(alice.wid, 'collections', 'pay').items.some((i) => i.name === 'Refund'));
  const del = await api('POST', `/workspaces/${remoteId}/push`, { token: token(bob), body: { changes: [{ kind: 'collections', id: 'pay', op: 'delete', baseRev: 99 }] } });
  assert.match(del.body.results[0].message, /Only admins/);
  assert.equal((await access(bob, 'pay', { mode: 'open', grants: [] })).status, 403, 'an editor cannot change who has access');
});

test('removing someone deletes their copy at the next sync; opening a collection gives it to the whole workspace', async () => {
  await access(alice, 'pay', { mode: 'closed', grants: [] });
  const s = await bob.engine.sync(bob.wid);
  assert.equal(s.revoked, 1);
  assert.deepEqual(names(bob), [], 'the local copy is gone');
  await access(alice, 'hr', { mode: 'open', grants: [] });
  await bob.engine.sync(bob.wid);
  assert.deepEqual(names(bob), ['HR API']);
  assert.equal(bob.engine.collectionRole(bob.wid, 'hr'), 'editor', 'open collections follow the workspace role');
  const hist = await api('GET', `/workspaces/${remoteId}/history`, { token: token(alice) });
  assert.ok(hist.body.some((h) => h.op === 'access' && h.name === 'Payments API' && h.user === 'alice'), 'access changes are recorded');
});

test('team grants follow team membership', async () => {
  await access(alice, 'pay', { mode: 'closed', grants: [{ type: 'team', principal: teamId, role: 'tester' }] });
  await bob.engine.sync(bob.wid);
  assert.equal(bob.engine.collectionRole(bob.wid, 'pay'), 'tester');
  await api('DELETE', `/teams/${teamId}/members/${bobId}`, { token: token(alice) });
  // the workspace itself was shared with the team: Bob loses all of it
  await assert.rejects(bob.engine.sync(bob.wid), /no longer have access/);
  assert.ok(!names(bob).includes('Payments API'), 'the collection he could only test is removed');
  assert.ok(names(bob).includes('HR API'), 'what he could edit stays on his computer, like when someone leaves an organization');
  await api('PUT', `/teams/${teamId}/members/${bobId}`, { token: token(alice) });
  await bob.engine.sync(bob.wid);
  assert.ok(names(bob).includes('Payments API'), 'back in the team: back in the collection');
});

test('guest: added to one collection only, Carol sees that workspace with just that collection, read only otherwise', async () => {
  assert.equal((await api('GET', '/workspaces', { token: token(carol) })).body.length, 0);
  await access(alice, 'hr', { mode: 'open', grants: [{ type: 'user', principal: carolId, role: 'tester' }] });
  const list = (await api('GET', '/workspaces', { token: token(carol) })).body;
  assert.deepEqual([list.length, list[0]?.role], [1, 'guest']);
  const ws = await carol.engine.cloneWorkspace(remoteId);
  carol.wid = ws.id;
  assert.deepEqual(names(carol), ['HR API'], 'open collections are for workspace members, not guests');
  assert.equal(carol.engine.collectionRole(carol.wid, 'hr'), 'tester');
  const env = await api('POST', `/workspaces/${remoteId}/push`, { token: token(carol), body: { changes: [{ kind: 'environments', id: 'e1', op: 'put', baseRev: 0, data: { id: 'e1', name: 'mine', values: [] } }] } });
  assert.equal(env.body.results[0].status, 'forbidden', 'a guest cannot add environments');
  const add = await api('POST', `/workspaces/${remoteId}/push`, { token: token(carol), body: { changes: [{ kind: 'collections', id: 'new1', op: 'put', baseRev: 0, data: collection('new1', 'Mine') }] } });
  assert.equal(add.body.results[0].status, 'forbidden', 'or collections');
});

test('unlinking removes collections you could only view or test', () => {
  carol.engine.unlink(carol.wid);
  assert.deepEqual(names(carol), []);
});

test('upgrading a sync server keeps existing collections open to the workspace', () => {
  const dir = tmp('portside-acl-upgrade-');
  dirs.push(dir);
  // a version 1 database: no collection access tables, one shared collection
  new SyncDb(dir).close();
  const raw = new DatabaseSync(path.join(dir, 'sync.db'));
  raw.exec("DROP TABLE coll_access; DROP TABLE coll_grants; UPDATE meta SET value = '1' WHERE key = 'schema_version';");
  raw.exec("INSERT INTO users VALUES ('u1','ann','Ann','x',0,0),('u2','ben','Ben','x',0,0); INSERT INTO orgs VALUES ('o1','Org',0); INSERT INTO org_members VALUES ('o1','u1','owner'),('o1','u2','member');");
  raw.exec("INSERT INTO workspaces VALUES ('w1','o1','u1','W',0,0); INSERT INTO grants VALUES ('w1','user','u2','viewer'); INSERT INTO events (wid, ts, kind, id, rev, op) VALUES ('w1',0,'collections','c1',1,'create'); INSERT INTO docs VALUES ('w1','collections','c1',1,0,'{\"id\":\"c1\",\"name\":\"Old\"}',1,0,'u1');");
  raw.close();
  const db = new SyncDb(dir);
  assert.equal(db.collAccess('w1', 'c1').mode, 'open');
  assert.equal(db.collRole('w1', 'c1', 'u2'), 'tester', 'a workspace viewer keeps sending requests, as before the upgrade');
  assert.equal(db.changesSince('w1', 0, 'u2').docs[0].data.name, 'Old');
  db.close();
});

test('the app itself refuses to send or save for a role that does not allow it', async () => {
  // a real Portside server signed in as Bob, with the Payments API as tester
  await access(alice, 'pay', { mode: 'closed', grants: [{ type: 'user', principal: bobId, role: 'viewer' }] });
  const PORT = 4300 + Math.floor(Math.random() * 400);
  const data = tmp('portside-acl-app-');
  dirs.push(data);
  const proc = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT), PORTSIDE_DATA: data, PORTSIDE_NO_DPAPI: '1' }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${PORT}/api`;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  try {
    for (let i = 0; i < 300 && !(await fetch(base + '/health').then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 100));
    await call('POST', '/sync/connect', { server: url, username: 'bob', password: 'bob-pass-12' });
    const ws = (await call('POST', '/sync/clone', { remoteId })).body;
    const col = (await call('GET', `/ws/${ws.id}/state`)).body.collections.find((c) => c.id === 'pay');
    assert.ok(col, 'the viewer has the collection');
    const send = await call('POST', `/ws/${ws.id}/send`, { request: col.items[0], collectionId: 'pay' });
    assert.deepEqual([send.status, send.body.code], [403, 'COLLECTION_ROLE']);
    assert.match(send.body.error, /viewer of “Payments API”.*Tester/);
    assert.equal((await call('PUT', `/ws/${ws.id}/collections/pay`, { ...col, name: 'x' })).status, 403);
    assert.equal((await call('DELETE', `/ws/${ws.id}/collections/pay`)).status, 403);
    assert.equal((await fetch(`${base}/ws/${ws.id}/export/collection/pay`)).status, 403);
    // a tester may send (the request itself fails here: api.test does not exist, but it is not refused)
    await access(alice, 'pay', { mode: 'closed', grants: [{ type: 'user', principal: bobId, role: 'tester' }] });
    await call('POST', `/ws/${ws.id}/sync/now`);
    const send2 = await call('POST', `/ws/${ws.id}/send`, { request: col.items[0], collectionId: 'pay' });
    assert.equal(send2.status, 200);
    assert.equal((await call('PUT', `/ws/${ws.id}/collections/pay`, { ...col, name: 'x' })).status, 403, 'but not save');
    // workspace status tells the UI the roles
    assert.equal((await call('GET', `/ws/${ws.id}/sync`)).body.access.pay.role, 'tester');
  } finally {
    proc.kill();
  }
});
