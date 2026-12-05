// Forks and change requests: the fork keeps its own ids, and proposing it back merges item by item against
// the version it was forked from, so changes made meanwhile in the original are kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newCollection, newFolder, newRequest, kv, flattenRequests, findItem } from '../shared/model.js';
import { forkCollection, toOriginalIds, diffCollections, mergeCollections, updateFork, forkStatus, newChangeRequest } from '../shared/review.js';

const original = () => {
  const c = newCollection({ name: 'Shop', variables: [kv('baseUrl', 'https://shop.test')] });
  const items = newFolder({ name: 'Items' });
  items.items.push(
    newRequest({ name: 'List items', url: '{{baseUrl}}/items', headers: [kv('Accept', 'application/json')] }),
    newRequest({ name: 'Create item', method: 'POST', url: '{{baseUrl}}/items', body: { mode: 'raw', raw: '{"name":"Pen"}' }, examples: [{ id: 'ex1', name: 'Created', code: 201, body: '{}' }] }),
    newRequest({ name: 'Delete item', method: 'DELETE', url: '{{baseUrl}}/items/:id' })
  );
  c.items.push(items, newRequest({ name: 'Health', url: '{{baseUrl}}/health' }));
  return c;
};
const byName = (c, name) => flattenRequests(c).find((r) => r.name === name);
const clone = (x) => structuredClone(x);

test('a fork has its own ids, remembers the original, and maps back exactly', () => {
  const c = original();
  const f = forkCollection(c, { workspaceId: 'w1' });
  assert.equal(f.name, 'Shop (fork)');
  assert.notEqual(f.id, c.id);
  assert.notEqual(byName(f, 'Create item').id, byName(c, 'Create item').id);
  assert.notEqual(byName(f, 'Create item').examples[0].id, 'ex1');
  assert.equal(f.forkOf.collectionId, c.id);
  assert.equal(f.forkOf.workspaceId, 'w1');
  assert.deepEqual(f.forkOf.base, c);
  // header rows keep their ids, so they merge row by row
  assert.equal(byName(f, 'List items').headers[0].id, byName(c, 'List items').headers[0].id);
  assert.deepEqual(toOriginalIds(f), c);
  assert.deepEqual(diffCollections(c, toOriginalIds(f)), []);
});

test('the changes of a fork: added, removed, changed (with fields), moved and reordered', () => {
  const c = original();
  const f = forkCollection(c);
  byName(f, 'Create item').body.raw = '{"name":"Pen","price":2}';
  byName(f, 'List items').name = 'List all items';
  const folder = f.items[0];
  folder.items.splice(folder.items.findIndex((r) => r.name === 'Delete item'), 1);
  folder.items.push(newRequest({ name: 'Get item', url: '{{baseUrl}}/items/:id' }));
  const health = f.items.splice(1, 1)[0];
  folder.items.unshift(health); // moved into the folder
  f.description = 'Our shop';
  const d = diffCollections(c, toOriginalIds(f));
  const by = Object.fromEntries(d.map((x) => [x.name, x]));
  assert.deepEqual(by['Create item'].fields, ['body']);
  assert.deepEqual(by['List all items'].fields, ['name']);
  assert.equal(by['Delete item'].change, 'removed');
  assert.equal(by['Get item'].change, 'added');
  assert.equal(by['Get item'].path, 'Items');
  assert.equal(by.Health.change, 'moved');
  assert.deepEqual(by.Health.moved, { from: '(top level)', to: 'Items' });
  assert.deepEqual(by.Shop.fields, ['description']);
  assert.equal(by.Shop.type, 'collection');
});

test('merging a change request keeps what the original changed meanwhile', () => {
  const c = original();
  const f = forkCollection(c);
  // the fork: edits one request, adds one, removes one
  byName(f, 'Create item').body.raw = '{"name":"Pen","price":2}';
  f.items[0].items.push(newRequest({ name: 'Get item', url: '{{baseUrl}}/items/:id' }));
  f.items[0].items = f.items[0].items.filter((r) => r.name !== 'Delete item');
  // meanwhile the original: another field of the same request, another request, a new variable
  const cur = clone(c);
  byName(cur, 'Create item').headers.push(kv('X-Trace', '1'));
  byName(cur, 'Health').url = '{{baseUrl}}/healthz';
  cur.variables.push(kv('token', ''));

  const cr = newChangeRequest(f, { title: 'Prices', author: { name: 'Ann' } });
  assert.equal(cr.target, c.id);
  assert.equal(cr.status, 'open');
  const { value, conflicts } = mergeCollections(cr.base, cur, cr.proposed);
  assert.deepEqual(conflicts, []);
  const create = byName(value, 'Create item');
  assert.equal(create.body.raw, '{"name":"Pen","price":2}', 'the fork change');
  assert.equal(create.headers.at(-1).key, 'X-Trace', 'the original change to the same request');
  assert.equal(byName(value, 'Health').url, '{{baseUrl}}/healthz');
  assert.equal(value.variables.length, 2);
  assert.ok(byName(value, 'Get item'));
  assert.equal(byName(value, 'Delete item'), undefined);
  assert.equal(value.id, c.id);
  assert.equal(value.name, 'Shop', 'the fork name does not come back');
  assert.equal(value.items[0].items.at(-1).name, 'Get item', 'added where the fork has it');
});

test('conflicts: both changed the same field, removed on one side and changed on the other; resolved per item', () => {
  const c = original();
  const f = forkCollection(c);
  byName(f, 'Create item').body.raw = '{"from":"fork"}';
  byName(f, 'Delete item').description = 'careful';
  f.items[0].items = f.items[0].items.filter((r) => r.name !== 'List items');
  const cur = clone(c);
  byName(cur, 'Create item').body.raw = '{"from":"original"}';
  cur.items[0].items = cur.items[0].items.filter((r) => r.name !== 'Delete item');
  byName(cur, 'List items').url += '?page=1';

  const p = toOriginalIds(f);
  let m = mergeCollections(c, cur, p);
  const by = Object.fromEntries(m.conflicts.map((x) => [x.name, x]));
  assert.deepEqual(Object.keys(by).sort(), ['Create item', 'Delete item', 'List items']);
  assert.equal(by['Create item'].reason, 'both-changed');
  assert.deepEqual(by['Create item'].fields, ['body']);
  assert.equal(by['Delete item'].reason, 'removed-here');
  assert.equal(by['List items'].reason, 'removed-there');
  // by default the original's version stays
  assert.equal(byName(m.value, 'Create item').body.raw, '{"from":"original"}');
  assert.equal(byName(m.value, 'Delete item'), undefined);
  assert.ok(byName(m.value, 'List items'));

  const ids = Object.fromEntries(m.conflicts.map((x) => [x.id, 'proposed']));
  m = mergeCollections(c, cur, p, ids);
  assert.equal(byName(m.value, 'Create item').body.raw, '{"from":"fork"}');
  assert.equal(byName(m.value, 'Delete item').description, 'careful');
  assert.equal(byName(m.value, 'List items'), undefined);
});

test('a removed folder goes with its requests, unless the original added or changed something in it', () => {
  const c = original();
  const f = forkCollection(c);
  f.items.splice(0, 1);
  let m = mergeCollections(c, clone(c), toOriginalIds(f));
  assert.deepEqual(m.conflicts, []);
  assert.deepEqual(flattenRequests(m.value).map((r) => r.name), ['Health']);
  assert.deepEqual(diffCollections(c, toOriginalIds(f)).map((x) => x.name), ['Items'], 'one change: the folder');

  const cur = clone(c);
  cur.items[0].items.push(newRequest({ name: 'New in the original' }));
  m = mergeCollections(c, cur, toOriginalIds(f));
  assert.equal(m.conflicts[0].name, 'Items');
  assert.ok(byName(m.value, 'New in the original'));
});

test('a folder added in the fork comes with its requests, in order', () => {
  const c = original();
  const f = forkCollection(c);
  const orders = newFolder({ name: 'Orders' });
  orders.items.push(newRequest({ name: 'List orders' }), newRequest({ name: 'Create order' }));
  f.items.splice(1, 0, orders);
  const { value } = mergeCollections(c, clone(c), toOriginalIds(f));
  assert.deepEqual(value.items.map((x) => x.name), ['Items', 'Orders', 'Health']);
  assert.deepEqual(value.items[1].items.map((x) => x.name), ['List orders', 'Create order']);
});

test('updating a fork from the original brings its changes in and keeps the fork own; proposing again is clean', () => {
  const c = original();
  let f = forkCollection(c);
  byName(f, 'Create item').body.raw = '{"mine":1}';
  const cur = clone(c);
  byName(cur, 'Health').url = '{{baseUrl}}/healthz';
  cur.items.push(newRequest({ name: 'Ping' }));

  assert.equal(forkStatus(f, cur).behind, true);
  assert.equal(forkStatus(f, cur).ours.length, 1);
  const u = updateFork(f, cur);
  f = u.fork;
  assert.deepEqual(u.conflicts, []);
  assert.equal(byName(f, 'Health').url, '{{baseUrl}}/healthz');
  assert.equal(byName(f, 'Create item').body.raw, '{"mine":1}');
  assert.notEqual(byName(f, 'Ping').id, byName(cur, 'Ping').id, 'new items get fork ids');
  assert.equal(f.forkOf.ids[byName(f, 'Ping').id], byName(cur, 'Ping').id);
  assert.deepEqual(f.forkOf.base, cur);
  assert.equal(forkStatus(f, cur).behind, false);
  // what the fork proposes now is only its own change
  assert.deepEqual(diffCollections(f.forkOf.base, toOriginalIds(f)).map((x) => x.name), ['Create item']);
  const { value } = mergeCollections(f.forkOf.base, cur, toOriginalIds(f));
  assert.equal(byName(value, 'Create item').body.raw, '{"mine":1}');
  assert.equal(findItem(value, byName(cur, 'Ping').id).name, 'Ping');
});
