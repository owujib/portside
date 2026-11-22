// Phase 10: the optional sync server and the client sync engine, end to end with two "computers"
// (two local stores) talking to a real sync server over HTTP.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createSyncServer } from '../sync-server/server.js';
import { Store } from '../server/store.js';
import { SyncEngine } from '../server/sync/engine.js';
import { merge3 } from '../server/sync/merge.js';
import { toSynced, fromSynced } from '../server/sync/transform.js';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const rm = (d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
const raw = (dir) => ['sync.db', 'sync.db-wal'].map((f) => path.join(dir, f)).filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f).toString('latin1')).join('');

let srv, url, syncDir;
const dirs = [];
before(async () => {
  syncDir = tmp('dispatch-syncsrv-');
  srv = createSyncServer({ dataDir: syncDir, setupToken: 'setup-123' });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${srv.server.address().port}`;
});
after(async () => {
  for (const c of [alice, bob]) c?.store.close();
  await srv.close();
  rm(syncDir);
  for (const d of dirs) rm(d);
});

const api = async (method, p, { token, body } = {}) => {
  const r = await fetch(url + '/v1' + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
/** A Dispatch installation: its own data folder, store and sync engine. */
function computer(name) {
  const dir = tmp('dispatch-sync-' + name + '-');
  dirs.push(dir);
  const store = new Store(dir, { key: crypto.randomBytes(32) });
  const engine = new SyncEngine(store, { device: name });
  return { store, engine, wid: store.listWorkspaces()[0].id };
}
const request = (id, name, extra = {}) => ({ id, type: 'request', name, method: 'GET', url: 'https://api.test/' + id, params: [], headers: [], body: { mode: 'none' }, auth: { type: 'inherit' }, ...extra });

let alice, bob, orgId, aliceToken, bobId, teamId;

test('first-run setup needs the setup token and happens only once', async () => {
  assert.equal((await api('GET', '/health')).body.setupNeeded, true);
  assert.equal((await api('POST', '/setup', { body: { username: 'alice', password: 'alice-pass-1', org: 'Acme' } })).status, 403);
  alice = computer('alice-laptop');
  const acct = await alice.engine.connect({ server: url, username: 'alice', password: 'alice-pass-1', setup: true, org: 'Acme', setupToken: 'setup-123' });
  assert.equal(acct.user.username, 'alice');
  orgId = acct.orgs[0].id;
  assert.equal(acct.orgs[0].role, 'owner');
  assert.equal((await api('POST', '/setup', { body: { username: 'eve', password: 'eve-pass-12', setupToken: 'setup-123' } })).status, 409);
  assert.ok(!JSON.stringify(alice.store.readSetting('syncAccount')).includes('dsy_'), 'sync token stored encrypted');
  aliceToken = alice.engine.account().token;
});

test('admins add members and teams; sign-in failures are throttled', async () => {
  const m = await api('POST', `/orgs/${orgId}/members`, { token: aliceToken, body: { username: 'bob', password: 'bob-pass-12', role: 'member' } });
  assert.equal(m.status, 200);
  bobId = m.body.id;
  const t = await api('POST', `/orgs/${orgId}/teams`, { token: aliceToken, body: { name: 'Backend' } });
  teamId = t.body.id;
  assert.equal((await api('PUT', `/teams/${teamId}/members/${bobId}`, { token: aliceToken })).status, 200);
  for (let i = 0; i < 5; i++) assert.equal((await api('POST', '/auth/login', { body: { username: 'carol', password: 'nope' } })).status, 401);
  assert.equal((await api('POST', '/auth/login', { body: { username: 'carol', password: 'nope' } })).status, 429);
  bob = computer('bob-desktop');
  await bob.engine.connect({ server: url, username: 'bob', password: 'bob-pass-12' });
  // a member cannot manage the organization
  assert.equal((await api('POST', `/orgs/${orgId}/teams`, { token: bob.engine.account().token, body: { name: 'Mine' } })).status, 403);
});

test('linked workspaces are private by default and secrets never reach the server', async () => {
  const { store, engine, wid } = alice;
  store.put(wid, 'collections', {
    id: 'col1',
    type: 'collection',
    name: 'Orders API',
    auth: { type: 'bearer', token: 'ALICE-BEARER-TOKEN' },
    variables: [{ id: 'v1', key: 'region', value: 'eu-local-override', initial: 'eu', enabled: true, type: 'default' }],
    items: [request('r1', 'List orders'), request('r2', 'Create order', { auth: { type: 'oauth2', accessToken: 'ALICE-OAUTH', tokens: [{ name: 't', accessToken: 'ALICE-TOKEN-LIST' }] } })],
  });
  store.put(wid, 'environments', { id: 'env1', name: 'Staging', values: [{ id: 'e1', key: 'apiKey', value: 'ALICE-API-KEY', initial: 'ALICE-API-KEY', type: 'secret', enabled: true }, { id: 'e2', key: 'host', value: 'staging.test', type: 'default', enabled: true }] });
  const r = await engine.linkWorkspace(wid, { name: 'Acme shared' });
  assert.ok(r.pushed >= 2);
  const st = engine.status(wid);
  assert.equal(st.pending.length, 0);
  assert.ok(st.secrets.keptLocal >= 3, 'secret values counted as kept on this computer');
  const db = raw(syncDir);
  for (const s of ['ALICE-BEARER-TOKEN', 'ALICE-OAUTH', 'ALICE-TOKEN-LIST', 'ALICE-API-KEY', 'eu-local-override']) assert.ok(!db.includes(s), s + ' must not be on the server');
  assert.ok(db.includes('Orders API'));
  // bob, in the same organization and team, cannot see it
  const bobList = await api('GET', '/workspaces', { token: bob.engine.account().token });
  assert.equal(bobList.body.length, 0);
  assert.equal((await api('GET', `/workspaces/${engine.link(wid).remoteId}`, { token: bob.engine.account().token })).status, 404);
});

test('sharing as viewer allows pulling but not pushing', async () => {
  const remoteId = alice.engine.link(alice.wid).remoteId;
  await api('PUT', `/workspaces/${remoteId}/access`, { token: aliceToken, body: { grants: [{ type: 'team', principal: teamId, role: 'viewer' }] } });
  // collections start closed (members only): open this one to everyone in the workspace
  await api('PUT', `/workspaces/${remoteId}/collections/col1/access`, { token: aliceToken, body: { mode: 'open', grants: [] } });
  const ws = await bob.engine.cloneWorkspace(remoteId);
  bob.wid = ws.id;
  const col = bob.store.get(bob.wid, 'collections', 'col1');
  assert.equal(col.name, 'Orders API');
  assert.equal(col.auth.token, '', 'no secret arrived');
  assert.equal(col.variables[0].value, 'eu', 'initial value synced, current value stayed with alice');
  assert.equal(bob.store.get(bob.wid, 'environments', 'env1').values[0].value, '');
  assert.equal(bob.store.list(bob.wid, 'environments').length, alice.store.list(alice.wid, 'environments').length, 'no extra seeded Local environment in a cloned workspace');
  bob.store.put(bob.wid, 'collections', { ...col, name: 'Renamed by viewer' });
  const r = await bob.engine.sync(bob.wid);
  assert.equal(r.readOnly, true);
  assert.equal(r.pushed, 0);
  const pushed = await api('POST', `/workspaces/${remoteId}/push`, { token: bob.engine.account().token, body: { changes: [{ kind: 'collections', id: 'col1', baseRev: 99, op: 'put', data: { id: 'col1' } }] } });
  assert.equal(pushed.body.results[0].status, 'forbidden', 'the server refuses it, whatever the client does');
  assert.equal(bob.engine.collectionRole(bob.wid, 'col1'), 'tester', 'a workspace viewer can run an open collection, not change it');
  bob.store.put(bob.wid, 'collections', col); // undo
  await api('PUT', `/workspaces/${remoteId}/access`, { token: aliceToken, body: { grants: [{ type: 'team', principal: teamId, role: 'editor' }] } });
});

test('edits to different requests of one collection merge automatically', async () => {
  const a = alice.store.get(alice.wid, 'collections', 'col1');
  alice.store.put(alice.wid, 'collections', { ...a, items: a.items.map((i) => (i.id === 'r1' ? { ...i, url: 'https://api.test/orders?page=1' } : i)) });
  await alice.engine.sync(alice.wid);
  const b = bob.store.get(bob.wid, 'collections', 'col1');
  bob.store.put(bob.wid, 'collections', { ...b, auth: { type: 'bearer', token: 'BOB-OWN-TOKEN' }, items: [...b.items.map((i) => (i.id === 'r2' ? { ...i, method: 'POST' } : i)), request('r3', 'Cancel order')] });
  const r = await bob.engine.sync(bob.wid);
  assert.equal(r.merged, 1);
  assert.equal(r.conflicts, 0);
  await alice.engine.sync(alice.wid);
  for (const c of [alice, bob]) {
    const col = c.store.get(c.wid, 'collections', 'col1');
    assert.equal(col.items.find((i) => i.id === 'r1').url, 'https://api.test/orders?page=1');
    assert.equal(col.items.find((i) => i.id === 'r2').method, 'POST');
    assert.ok(col.items.some((i) => i.id === 'r3'));
  }
  assert.equal(alice.store.get(alice.wid, 'collections', 'col1').auth.token, 'ALICE-BEARER-TOKEN', 'each keeps their own secret');
  assert.equal(bob.store.get(bob.wid, 'collections', 'col1').auth.token, 'BOB-OWN-TOKEN');
  assert.equal(alice.store.get(alice.wid, 'collections', 'col1').items.find((i) => i.id === 'r2').auth.tokens[0].accessToken, 'ALICE-TOKEN-LIST');
  assert.ok(!raw(syncDir).includes('BOB-OWN-TOKEN'));
  // a local edit after our own push: the push coming back in the feed is not counted as a merge
  for (const description of ['Orders endpoints', 'Orders endpoints (v2)']) {
    alice.store.put(alice.wid, 'collections', { ...alice.store.get(alice.wid, 'collections', 'col1'), description });
    const again = await alice.engine.sync(alice.wid);
    assert.deepEqual([again.pulled, again.merged, again.pushed], [0, 0, 1], description);
  }
  await bob.engine.sync(bob.wid);
});

test('the same field changed on both sides is a conflict until resolved', async () => {
  const edit = (c, url) => {
    const col = c.store.get(c.wid, 'collections', 'col1');
    c.store.put(c.wid, 'collections', { ...col, items: col.items.map((i) => (i.id === 'r1' ? { ...i, url } : i)) });
  };
  edit(alice, 'https://alice.test/');
  await alice.engine.sync(alice.wid);
  edit(bob, 'https://bob.test/');
  const r = await bob.engine.sync(bob.wid);
  assert.equal(r.conflicts, 1);
  const c = bob.engine.status(bob.wid).conflicts[0];
  assert.ok(c.paths.some((p) => p.includes('List orders') && p.endsWith('url')), c.paths.join());
  assert.equal(bob.store.get(bob.wid, 'collections', 'col1').items[0].url, 'https://bob.test/', 'nothing overwritten while unresolved');
  // keep both: bob's version becomes a copy, the shared one takes alice's
  await bob.engine.resolve(bob.wid, { kind: 'collections', id: 'col1', choice: 'both' });
  assert.equal(bob.store.get(bob.wid, 'collections', 'col1').items[0].url, 'https://alice.test/');
  const copy = bob.store.list(bob.wid, 'collections').find((x) => x.name === 'Orders API (my copy)');
  assert.equal(copy.items[0].url, 'https://bob.test/');
  assert.notEqual(copy.items[0].id, 'r1', 'the copy has new ids');
  await alice.engine.sync(alice.wid);
  assert.ok(alice.store.list(alice.wid, 'collections').some((x) => x.name === 'Orders API (my copy)'));
  // keep mine
  edit(alice, 'https://alice2.test/');
  await alice.engine.sync(alice.wid);
  edit(bob, 'https://bob2.test/');
  await bob.engine.sync(bob.wid);
  await bob.engine.resolve(bob.wid, { kind: 'collections', id: 'col1', choice: 'mine' });
  await alice.engine.sync(alice.wid);
  assert.equal(alice.store.get(alice.wid, 'collections', 'col1').items[0].url, 'https://bob2.test/');
  assert.equal(bob.engine.status(bob.wid).conflicts.length, 0);
});

test('deletes propagate and history records who changed what from which device', async () => {
  const copy = alice.store.list(alice.wid, 'collections').find((x) => x.name === 'Orders API (my copy)');
  alice.store.remove(alice.wid, 'collections', copy.id);
  const r = await alice.engine.sync(alice.wid);
  assert.equal(r.pushed, 1);
  const b = await bob.engine.sync(bob.wid);
  assert.equal(b.deleted, 1);
  assert.ok(!bob.store.list(bob.wid, 'collections').some((x) => x.id === copy.id));
  const hist = await bob.engine.remote('GET', `/workspaces/${bob.engine.link(bob.wid).remoteId}/history`);
  const del = hist.find((h) => h.id === copy.id && h.op === 'delete');
  assert.equal(del.user, 'alice');
  assert.equal(del.device, 'alice-laptop');
  assert.ok(hist.some((h) => h.user === 'bob' && h.device === 'bob-desktop'));
  const rev = await bob.engine.remote('GET', `/workspaces/${bob.engine.link(bob.wid).remoteId}/docs/collections/col1/revisions/1`);
  assert.equal(rev.data.name, 'Orders API', 'earlier revisions are kept');
  assert.ok(bob.store.syncLog(bob.wid).some((l) => l.type === 'sync'));
});

test('secrets are shared only when turned on, end-to-end encrypted with a passphrase', async () => {
  const remoteId = alice.engine.link(alice.wid).remoteId;
  assert.throws(() => alice.engine.settings(alice.wid, { shareSecrets: true }), /passphrase/);
  alice.engine.settings(alice.wid, { shareSecrets: true, passphrase: 'correct horse battery' });
  await alice.engine.sync(alice.wid);
  const db = raw(syncDir);
  assert.ok(!db.includes('ALICE-API-KEY') && !db.includes('ALICE-BEARER-TOKEN'));
  assert.ok(db.includes('e2e:v1:'));
  // bob without the passphrase keeps his own values, and pushing does not wipe the shared secret
  await bob.engine.sync(bob.wid);
  assert.equal(bob.store.get(bob.wid, 'collections', 'col1').auth.token, 'BOB-OWN-TOKEN');
  const col = bob.store.get(bob.wid, 'collections', 'col1');
  bob.store.put(bob.wid, 'collections', { ...col, name: 'Orders API v2' });
  await bob.engine.sync(bob.wid);
  const server = (await bob.engine.remote('GET', `/workspaces/${remoteId}/changes?since=0`)).docs.find((d) => d.id === 'col1');
  assert.ok(server.data.auth.token.startsWith('e2e:v1:'));
  // a wrong passphrase never overwrites the shared secret
  bob.engine.settings(bob.wid, { shareSecrets: true, passphrase: 'wrong passphrase!' });
  await bob.engine.sync(bob.wid);
  assert.equal(bob.engine.status(bob.wid).secrets.keyMismatch > 0, true);
  // with the right passphrase bob receives alice's secrets
  bob.engine.settings(bob.wid, { passphrase: 'correct horse battery' });
  await bob.engine.sync(bob.wid);
  assert.equal(bob.store.get(bob.wid, 'environments', 'env1').values[0].initial, 'ALICE-API-KEY');
  await alice.engine.sync(alice.wid);
  assert.equal(alice.store.get(alice.wid, 'collections', 'col1').name, 'Orders API v2');
});

test('unlinking keeps local data; removed members lose access', async () => {
  const remoteId = alice.engine.link(alice.wid).remoteId;
  await api('DELETE', `/orgs/${orgId}/members/${bobId}`, { token: aliceToken });
  await assert.rejects(bob.engine.sync(bob.wid), /no longer have access/);
  assert.match(bob.engine.status(bob.wid).link.lastError, /no longer have access/);
  bob.engine.unlink(bob.wid);
  assert.equal(bob.engine.link(bob.wid), null);
  assert.ok(bob.store.get(bob.wid, 'collections', 'col1'), 'local copy kept');
  assert.equal((await api('GET', `/workspaces/${remoteId}`, { token: aliceToken })).status, 200);
});

test('three-way merge: independent changes merge, overlapping ones conflict', () => {
  const base = { name: 'A', items: [{ id: 1, url: 'x' }, { id: 2, url: 'y' }] };
  const ours = { name: 'A', items: [{ id: 2, url: 'y' }, { id: 1, url: 'x2' }] }; // reordered + edited 1
  const theirs = { name: 'B', items: [{ id: 1, url: 'x' }, { id: 2, url: 'y' }, { id: 3, url: 'z' }] };
  const m = merge3(base, ours, theirs);
  assert.deepEqual(m.conflicts, []);
  assert.deepEqual(m.value, { name: 'B', items: [{ id: 2, url: 'y' }, { id: 1, url: 'x2' }, { id: 3, url: 'z' }] });
  const c = merge3({ v: 1 }, { v: 2 }, { v: 3 });
  assert.deepEqual(c.conflicts.map((x) => x.path), ['v']);
  // deleted on one side, edited on the other
  assert.equal(merge3(base, { ...base, items: [base.items[1]] }, { ...base, items: [{ id: 1, url: 'edited' }, base.items[1]] }).conflicts.length, 1);
});

test('synced form drops secrets and current values; applying it keeps local ones', () => {
  const local = { id: 'c', auth: { type: 'apikey', key: 'X-Key', value: 'LOCAL' }, variables: [{ id: 'v', key: 'k', value: 'cur', initial: 'init', type: 'default' }] };
  const s = toSynced(local);
  assert.equal(s.auth.value, '');
  assert.equal(s.auth.key, 'X-Key');
  assert.deepEqual(s.variables[0], { id: 'v', key: 'k', type: 'default', initial: 'init' });
  const back = fromSynced({ ...s, variables: [{ ...s.variables[0], initial: 'init2' }] }, local);
  assert.equal(back.auth.value, 'LOCAL');
  assert.equal(back.variables[0].value, 'cur', 'modified current value kept');
  assert.equal(back.variables[0].initial, 'init2');
});

test('server admin command: reset a forgotten password, disable and enable an account', async () => {
  const { spawnSync } = await import('node:child_process');
  const admin = (...args) => spawnSync(process.execPath, ['sync-server/admin.js', ...args], { env: { ...process.env, SYNC_DATA: syncDir }, encoding: 'utf8' });
  const list = admin('users');
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /alice .*Acme \(owner\)/);
  const login = (password) => api('POST', '/auth/login', { body: { username: 'bob', password } });
  const reset = admin('reset-password', 'bob', 'bob-new-pass-1');
  assert.equal(reset.status, 0, reset.stderr);
  assert.equal((await login('bob-pass-12')).status, 401, 'old password no longer works');
  const fresh = await login('bob-new-pass-1');
  assert.equal(fresh.status, 200);
  assert.equal(admin('disable', 'bob').status, 0);
  assert.equal((await api('GET', '/me', { token: fresh.body.token })).status, 401, 'sessions end at once');
  assert.equal((await login('bob-new-pass-1')).status, 401);
  assert.equal(admin('enable', 'bob').status, 0);
  assert.equal((await login('bob-new-pass-1')).status, 200);
  assert.notEqual(admin('disable', 'nobody').status, 0);
});
