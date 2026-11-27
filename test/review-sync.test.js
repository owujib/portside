// Forks and change requests in a team: a tester forks a shared collection into a workspace of their own,
// proposes the changes, and an admin of the collection reviews and merges them. Checked through the sync server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createSyncServer } from '../sync-server/server.js';
import { Store } from '../server/store.js';
import { SyncEngine } from '../server/sync/engine.js';
import { forkCollection, newChangeRequest, mergeCollections } from '../shared/review.js';
import { flattenRequests } from '../shared/model.js';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const dirs = [];
const computers = [];
let srv, url, syncDir, remoteId, alice, bob, orgId;

before(async () => {
  syncDir = tmp('dispatch-review-sync-');
  srv = createSyncServer({ dataDir: syncDir });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${srv.server.address().port}`;
});
after(async () => {
  for (const c of computers) c.store.close();
  await srv.close();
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
  const dir = tmp('dispatch-review-' + name + '-');
  dirs.push(dir);
  const store = new Store(dir, { key: crypto.randomBytes(32) });
  const c = { name, store, engine: new SyncEngine(store, { device: name }), wid: store.listWorkspaces()[0].id };
  computers.push(c);
  return c;
}
const token = (c) => c.engine.account().token;
const me = (c) => ({ id: c.engine.account().user.id, name: c.engine.account().user.name || c.engine.account().user.username });
const req = (id, name, extra = {}) => ({ id, type: 'request', name, method: 'GET', url: 'https://shop.test/' + id, params: [], headers: [], body: { mode: 'none', raw: '' }, auth: { type: 'inherit' }, examples: [], ...extra });
/** Pushes one change straight to the server, as a client that ignores the app's own checks would. */
async function push(c, kind, id, data, op = 'put') {
  const feed = await api('GET', `/workspaces/${remoteId}/changes?since=0`, { token: token(c) });
  const cur = feed.body.docs.find((d) => d.kind === kind && d.id === id);
  const r = await api('POST', `/workspaces/${remoteId}/push`, { token: token(c), body: { changes: [{ kind, id, op, baseRev: cur?.rev || 0, data }] } });
  return r.body.results[0];
}
const serverDoc = async (c, kind, id) => (await api('GET', `/workspaces/${remoteId}/changes?since=0`, { token: token(c) })).body.docs.find((d) => d.kind === kind && d.id === id);

test('setup: Alice shares a workspace; Bob can only view it, so he tests its open collection', async () => {
  alice = computer('alice');
  const acct = await alice.engine.connect({ server: url, username: 'alice', password: 'alice-pass-1', setup: true, org: 'Acme' });
  orgId = acct.orgs[0].id;
  await api('POST', `/orgs/${orgId}/members`, { token: token(alice), body: { username: 'bob', password: 'bob-pass-12' } });
  alice.store.put(alice.wid, 'collections', { id: 'shop', type: 'collection', name: 'Shop', variables: [], auth: { type: 'noauth' }, items: [req('list', 'List items'), req('create', 'Create item', { method: 'POST', body: { mode: 'raw', raw: '{"name":"Pen"}' } })] });
  alice.store.put(alice.wid, 'collections', { id: 'secret', type: 'collection', name: 'Payroll', variables: [], auth: { type: 'noauth' }, items: [req('pay', 'Pay')] });
  await alice.engine.linkWorkspace(alice.wid, { name: 'Acme shared' });
  remoteId = alice.engine.link(alice.wid).remoteId;
  const bobUser = (await api('GET', `/orgs/${orgId}`, { token: token(alice) })).body.members.find((m) => m.username === 'bob');
  await api('PUT', `/workspaces/${remoteId}/access`, { token: token(alice), body: { grants: [{ type: 'user', principal: bobUser.id, role: 'viewer' }] } });
  await api('PUT', `/workspaces/${remoteId}/collections/shop/access`, { token: token(alice), body: { mode: 'open', grants: [] } });
  bob = computer('bob');
  await bob.engine.connect({ server: url, username: 'bob', password: 'bob-pass-12' });
  bob.shared = (await bob.engine.cloneWorkspace(remoteId)).id;
  assert.equal(bob.engine.collectionRole(bob.shared, 'shop'), 'tester');
  assert.deepEqual(bob.store.list(bob.shared, 'collections').map((c) => c.name), ['Shop']);
});

test('Bob forks the collection into his own workspace and proposes his changes; the request syncs to Alice', async () => {
  const original = bob.store.get(bob.shared, 'collections', 'shop');
  const fork = forkCollection(original, { workspaceId: bob.shared });
  const create = flattenRequests(fork).find((r) => r.name === 'Create item');
  create.body.raw = '{"name":"Pen","price":2}';
  fork.items.push(req('get-' + Date.now(), 'Get item', { url: 'https://shop.test/items/:id' }));
  bob.store.put(bob.wid, 'collections', fork); // his own local workspace: nothing is pushed from it
  bob.fork = fork;

  const cr = newChangeRequest(fork, { title: 'Prices and Get item', description: 'Adds the price', author: me(bob), workspaceId: bob.wid });
  bob.store.put(bob.shared, 'reviews', cr);
  bob.cr = cr.id;
  const r = await bob.engine.sync(bob.shared);
  assert.equal(r.pushed, 1, 'a tester can propose a change');
  const onServer = await serverDoc(alice, 'reviews', cr.id);
  assert.equal(onServer.data.author.name, 'bob');
  assert.equal(onServer.data.target, 'shop');

  await alice.engine.sync(alice.wid);
  const got = alice.store.get(alice.wid, 'reviews', cr.id);
  assert.equal(got.title, 'Prices and Get item');
  assert.equal(got.status, 'open');
});

test('only the author changes what is proposed, only editors merge, and comments keep their authors', async () => {
  const cr = alice.store.get(alice.wid, 'reviews', bob.cr);
  assert.equal((await push(alice, 'reviews', cr.id, { ...cr, title: 'Rewritten by Alice' })).status, 'forbidden');
  assert.equal((await push(bob, 'reviews', cr.id, { ...cr, status: 'merged' })).status, 'forbidden', 'a tester cannot merge');
  assert.match((await push(bob, 'reviews', cr.id, { ...cr, status: 'merged' })).message, /only editors can merge/);
  assert.equal((await push(alice, 'reviews', cr.id, { ...cr, target: 'secret' })).status, 'forbidden');

  // Alice comments (claiming to be Bob does not work: the server records who pushed)
  const comment = { id: 'c1', text: 'Price should be a number of cents', author: { id: 'not-me', name: 'bob' }, at: Date.now() };
  assert.equal((await push(alice, 'reviews', cr.id, { ...cr, comments: [comment] })).status, 'ok');
  const withComment = (await serverDoc(bob, 'reviews', cr.id)).data;
  assert.equal(withComment.comments[0].author.name, 'alice');
  // Bob cannot remove or change Alice's comment, but can answer it
  assert.equal((await push(bob, 'reviews', cr.id, { ...withComment, comments: [] })).status, 'forbidden');
  const answer = { id: 'c2', text: 'Done', at: Date.now() };
  assert.equal((await push(bob, 'reviews', cr.id, { ...withComment, comments: [...withComment.comments, answer] })).status, 'ok');
  assert.deepEqual((await serverDoc(alice, 'reviews', cr.id)).data.comments.map((c) => c.author.name), ['alice', 'bob']);
});

test('Alice merges: the collection gets the changes, the request is marked merged by her, and Bob receives both', async () => {
  await alice.engine.sync(alice.wid);
  const cr = alice.store.get(alice.wid, 'reviews', bob.cr);
  const current = alice.store.get(alice.wid, 'collections', 'shop');
  const { value, conflicts } = mergeCollections(cr.base, current, cr.proposed);
  assert.deepEqual(conflicts, []);
  alice.store.put(alice.wid, 'collections', value);
  alice.store.put(alice.wid, 'reviews', { ...cr, status: 'merged' });
  await alice.engine.sync(alice.wid);
  const merged = (await serverDoc(alice, 'reviews', cr.id)).data;
  assert.equal(merged.status, 'merged');
  assert.equal(merged.merged.by.name, 'alice');

  await bob.engine.sync(bob.shared);
  const shop = bob.store.get(bob.shared, 'collections', 'shop');
  assert.equal(flattenRequests(shop).find((r) => r.name === 'Create item').body.raw, '{"name":"Pen","price":2}');
  assert.ok(flattenRequests(shop).find((r) => r.name === 'Get item'));
  assert.equal(bob.store.get(bob.shared, 'reviews', cr.id).status, 'merged');
});

test('a change request of a collection you cannot see never reaches you; only its author or an admin deletes one', async () => {
  const payroll = alice.store.get(alice.wid, 'collections', 'secret');
  const fork = forkCollection(payroll);
  alice.store.put(alice.wid, 'reviews', newChangeRequest(fork, { title: 'Payroll change', author: me(alice) }));
  await alice.engine.sync(alice.wid);
  await bob.engine.sync(bob.shared);
  assert.deepEqual(bob.store.list(bob.shared, 'reviews').map((r) => r.title), ['Prices and Get item']);
  const hidden = (await api('GET', `/workspaces/${remoteId}/changes?since=0`, { token: token(bob) })).body.docs.filter((d) => d.kind === 'reviews' && d.hidden);
  assert.equal(hidden.length, 1);
  assert.equal(hidden[0].data, null);

  const own = alice.store.list(alice.wid, 'reviews').find((r) => r.title === 'Payroll change');
  assert.equal((await push(bob, 'reviews', own.id, null, 'delete')).status, 'forbidden');
  assert.equal((await push(bob, 'reviews', bob.cr, null, 'delete')).status, 'ok', 'the author deletes their own');
});
