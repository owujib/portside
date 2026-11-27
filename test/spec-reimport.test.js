// Re-importing a newer version of an OpenAPI spec into the collection that came from it: the spec's changes come in,
// the user's edits, scripts, auth and own examples stay, and nothing is duplicated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importAny, importOpenApi } from '../server/convert/index.js';
import { mergeSpecImport } from '../server/convert/spec-merge.js';
import { normalizeRequest, flattenRequests, walk } from '../shared/model.js';

const clone = (x) => structuredClone(x);
const v1 = () => ({
  openapi: '3.0.3',
  info: { title: 'Shop', version: '1.0.0', description: 'The shop API' },
  servers: [{ url: 'https://shop.test/v1' }],
  paths: {
    '/items': {
      get: {
        tags: ['items'],
        summary: 'List items',
        parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', example: 10 } }],
        responses: { 200: { description: 'Items', content: { 'application/json': { example: [{ id: 1, name: 'Pen' }] } } } },
      },
      post: {
        tags: ['items'],
        summary: 'Create item',
        requestBody: { content: { 'application/json': { example: { name: 'Pen' } } } },
        responses: {
          201: { description: 'Created', content: { 'application/json': { example: { id: 2, name: 'Pen' } } } },
          400: { description: 'Invalid', content: { 'application/json': { example: { error: 'name is required' } } } },
        },
      },
    },
    '/items/{id}': {
      get: { tags: ['items'], summary: 'Get item', responses: { 200: { description: 'Item', content: { 'application/json': { example: { id: 1, name: 'Pen' } } } } } },
      delete: { tags: ['items'], summary: 'Delete item', responses: { 204: { description: 'Deleted' } } },
    },
  },
});
const byName = (c, name) => flattenRequests(c).find((r) => r.name === name);
const names = (c) => flattenRequests(c).map((r) => r.name).sort();

test('re-importing the same spec changes nothing and adds nothing', () => {
  const col = importAny(JSON.stringify(v1())).collections[0];
  const { collection, summary } = mergeSpecImport(col, importOpenApi(v1()));
  assert.equal(summary.added.length + summary.updated.length + summary.kept.length + summary.missing.length, 0);
  assert.equal(summary.unchanged, 4);
  assert.deepEqual(names(collection), names(col));
  assert.equal(collection.id, col.id);
  assert.deepEqual(byName(collection, 'Get item').id, byName(col, 'Get item').id);
});

test('spec changes come in where the user has not edited, and user edits stay where they have', () => {
  const col = importAny(JSON.stringify(v1())).collections[0];
  // the user's work, saved through the app (which normalizes requests)
  const create = byName(col, 'Create item');
  create.body.raw = '{"name": "My own pen"}';
  create.scripts.test = 'pm.test("created", () => pm.response.to.have.status(201));';
  create.auth = { type: 'bearer', token: '{{token}}' };
  create.examples.push({ id: 'mine', name: 'My saved response', code: 201, status: 'Created', headers: [], body: '{"id":99}' });
  create.examples.find((e) => e.code === 400).body = '{"error":"edited by me"}';
  Object.assign(create, normalizeRequest(clone(create)));

  const spec = v1();
  const post = spec.paths['/items'].post;
  post.summary = 'Create an item'; // renamed in the spec
  post.requestBody.content['application/json'].example = { name: 'Pen', price: 2 }; // the user edited the body: theirs stays
  post.responses[201].content['application/json'].example = { id: 2, name: 'Pen', price: 2 }; // not edited: updated
  post.responses[400].content['application/json'].example = { error: 'price is required' }; // edited by the user: kept
  post.responses[409] = { description: 'Already exists', content: { 'application/json': { example: { error: 'exists' } } } }; // new
  spec.paths['/items'].get.parameters[0].schema.example = 25; // the URL wasn't edited: updated
  spec.paths['/items/{id}'].put = { tags: ['items'], summary: 'Replace item', responses: { 200: { description: 'Replaced' } } }; // new op
  spec.paths['/orders'] = { get: { tags: ['orders'], summary: 'List orders', responses: { 200: { description: 'Orders' } } } }; // new op, new tag
  delete spec.paths['/items/{id}'].delete; // gone from the spec

  const { collection, summary } = mergeSpecImport(col, importOpenApi(spec));
  const c2 = byName(collection, 'Create an item');
  assert.ok(c2, 'renamed from the spec');
  assert.equal(c2.id, create.id);
  assert.equal(c2.body.raw, '{"name": "My own pen"}', 'the user body stays');
  assert.match(c2.scripts.test, /created/);
  assert.deepEqual(c2.auth, { type: 'bearer', token: '{{token}}' });
  const ex = Object.fromEntries(c2.examples.map((e) => [e.name, e]));
  assert.equal(JSON.parse(ex.Created.body).price, 2, 'unedited example updated');
  assert.equal(ex.Invalid.body, '{"error":"edited by me"}', 'edited example kept');
  assert.ok(ex['Already exists'], 'new example added');
  assert.ok(ex['My saved response'], "the user's own example stays");
  assert.equal(c2.examples.length, 4);
  assert.match(byName(collection, 'List items').url, /limit=25/);

  assert.deepEqual(summary.added.map((a) => a.op).sort(), ['GET /orders', 'PUT /items/{id}']);
  assert.equal(collection.items.find((f) => f.name === 'items').items.filter((r) => r.name === 'Replace item').length, 1, 'added to the folder of its tag');
  assert.ok(collection.items.find((f) => f.name === 'orders'), 'a folder for the new tag');
  assert.deepEqual(summary.kept.map((k) => [k.op, k.fields]), [['POST /items', ['body', 'examples']]]);
  assert.deepEqual(summary.updated.find((u) => u.op === 'POST /items').fields, ['name', 'examples']);
  assert.deepEqual(summary.missing.map((m) => m.op), ['DELETE /items/{id}']);
  assert.ok(byName(collection, 'Delete item'), 'not removed unless asked');
  assert.deepEqual(summary.examples, { added: 1, updated: 2, removed: 0, kept: 1 }); // Created, and List items (its URL)

  const removed = mergeSpecImport(col, importOpenApi(spec), { removeMissing: true });
  assert.equal(byName(removed.collection, 'Delete item'), undefined);
  assert.equal(removed.summary.removed, 1);
  // the input isn't modified
  assert.ok(byName(col, 'Delete item'));
});

test('the attached spec is replaced, keeping the check on/off setting, and the baseUrl follows unless edited', () => {
  const col = importAny(JSON.stringify(v1())).collections[0];
  col.apiSpec.validate = false;
  const spec = v1();
  spec.info.version = '2.0.0';
  spec.servers[0].url = 'https://shop.test/v2';
  let { collection, summary } = mergeSpecImport(col, importOpenApi(spec));
  assert.equal(collection.apiSpec.spec.info.version, '2.0.0');
  assert.equal(collection.apiSpec.validate, false);
  assert.equal(collection.variables.find((v) => v.key === 'baseUrl').value, 'https://shop.test/v2');
  assert.deepEqual(summary.collection, ['baseUrl']);

  col.variables.find((v) => v.key === 'baseUrl').value = 'http://localhost:3000';
  ({ collection } = mergeSpecImport(col, importOpenApi(spec)));
  assert.equal(collection.variables.find((v) => v.key === 'baseUrl').value, 'http://localhost:3000');
});

test('the user\'s own requests are never reported missing, and a renamed path parameter still matches', () => {
  const col = importAny(JSON.stringify(v1())).collections[0];
  col.items.push(normalizeRequest({ name: 'Health', method: 'GET', url: '{{baseUrl}}/health' }));
  const spec = v1();
  spec.paths['/items/{itemId}'] = spec.paths['/items/{id}'];
  delete spec.paths['/items/{id}'];
  const { summary } = mergeSpecImport(col, importOpenApi(spec));
  assert.deepEqual(summary.missing, []);
  assert.deepEqual(summary.added, []);
});

test('a collection imported before re-import existed: matched by method and path, nothing of the user is overwritten', () => {
  const col = importAny(JSON.stringify(v1())).collections[0];
  walk(col, (n) => {
    delete n.specOp;
    delete n.specBase;
    for (const e of n.examples || []) delete e.specKey, delete e.specHash;
  });
  delete col.specBase;
  byName(col, 'Get item').description = 'mine';
  const spec = v1();
  spec.paths['/items/{id}'].get.description = 'from the spec';
  spec.paths['/items/{id}'].get.responses[404] = { description: 'Not found' };
  const { collection, summary } = mergeSpecImport(col, importOpenApi(spec));
  assert.equal(byName(collection, 'Get item').description, 'mine');
  assert.equal(byName(collection, 'Get item').examples.length, 2, 'the new example is added, the existing one matched by name');
  assert.equal(summary.added.length, 0);
  assert.ok(byName(collection, 'Get item').specBase, 'from now on it merges field by field');
});
