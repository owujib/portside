// Exporting a collection as OpenAPI 3.0: requests become operations, saved examples responses, and a spec
// imported from OpenAPI survives the round trip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as yaml from 'js-yaml';
import { importAny } from '../server/convert/index.js';
import { exportOpenApi, toYaml, pathOf } from '../server/convert/openapi-export.js';
import { newCollection, newFolder, newRequest, kv, flattenRequests } from '../shared/model.js';
import { parseSpec, checkResponse, makeApiSpec } from '../server/contract.js';

const handMade = () => {
  const c = newCollection({ name: 'Todo API', description: 'Todos', auth: { type: 'bearer', token: '{{token}}' }, variables: [kv('baseUrl', 'https://todo.test/api')] });
  const f = newFolder({ name: 'Todos', description: 'The todo list' });
  f.items.push(
    newRequest({
      name: 'List todos',
      url: '{{baseUrl}}/todos?limit=10&done=false',
      params: [kv('limit', '10', { description: 'At most this many' }), kv('done', 'false')],
      headers: [kv('X-Trace', 'abc'), kv('Authorization', 'Bearer x')],
      examples: [
        { id: 'e1', name: 'Some todos', code: 200, status: 'OK', headers: [kv('Content-Type', 'application/json'), kv('X-Total', '2')], body: '[{"id":1,"title":"Milk","done":false,"due":"2026-01-01T10:00:00Z"}]', previewLanguage: 'json' },
        { id: 'e2', name: 'Empty', code: 200, status: 'OK', headers: [kv('Content-Type', 'application/json')], body: '[]', previewLanguage: 'json' },
      ],
    }),
    newRequest({
      name: 'Create todo',
      method: 'POST',
      url: '{{baseUrl}}/todos',
      headers: [kv('Content-Type', 'application/json')],
      body: { mode: 'raw', rawLang: 'json', raw: '{"title":"Milk","done":false}' },
      examples: [{ id: 'e3', name: 'Created', code: 201, status: 'Created', headers: [kv('Content-Type', 'application/json')], body: '{"id":7,"title":"Milk","done":false}', previewLanguage: 'json' }],
    }),
    newRequest({ name: 'Get todo', url: '{{baseUrl}}/todos/:id', pathVars: [kv('id', '7', { description: 'The todo id' })] }),
    newRequest({ name: 'Health', url: '{{baseUrl}}/health', auth: { type: 'noauth' } })
  );
  c.items.push(f, { id: 'w', type: 'ws', name: 'Live updates', url: 'wss://todo.test/live' });
  return c;
};

test('a hand-made collection becomes operations, parameters, bodies and responses', () => {
  const { doc, skipped } = exportOpenApi(handMade());
  assert.equal(doc.openapi, '3.0.3');
  assert.equal(doc.info.title, 'Todo API');
  assert.deepEqual(doc.servers, [{ url: 'https://todo.test/api' }]);
  assert.deepEqual(Object.keys(doc.paths), ['/health', '/todos', '/todos/{id}']);
  assert.deepEqual(doc.tags, [{ name: 'Todos', description: 'The todo list' }]);
  assert.deepEqual(doc.security, [{ bearerAuth: [] }]);
  assert.deepEqual(doc.components.securitySchemes.bearerAuth, { type: 'http', scheme: 'bearer' });
  assert.deepEqual(skipped, [{ name: 'Live updates', type: 'ws' }]);

  const list = doc.paths['/todos'].get;
  assert.equal(list.operationId, 'listTodos');
  assert.deepEqual(list.tags, ['Todos']);
  const limit = list.parameters.find((p) => p.name === 'limit');
  assert.deepEqual(limit, { name: 'limit', in: 'query', schema: { type: 'integer' }, example: 10, description: 'At most this many' });
  assert.equal(list.parameters.find((p) => p.name === 'done').example, false);
  assert.ok(list.parameters.find((p) => p.name === 'X-Trace' && p.in === 'header'));
  assert.ok(!list.parameters.some((p) => p.name === 'Authorization'), 'auth is a security scheme, not a header');
  const ok = list.responses['200'];
  assert.equal(ok.content['application/json'].schema.items.properties.due.format, 'date-time');
  assert.deepEqual(Object.keys(ok.content['application/json'].examples), ['some-todos', 'empty']);
  assert.ok(ok.headers['X-Total']);

  const create = doc.paths['/todos'].post;
  assert.deepEqual(create.requestBody.content['application/json'].example, { title: 'Milk', done: false });
  assert.equal(create.requestBody.content['application/json'].schema.properties.done.type, 'boolean');
  assert.deepEqual(create.responses['201'].content['application/json'].example, { id: 7, title: 'Milk', done: false });

  const get = doc.paths['/todos/{id}'].get;
  assert.deepEqual(get.parameters[0], { name: 'id', in: 'path', required: true, schema: { type: 'integer' }, example: 7, description: 'The todo id' });
  assert.deepEqual(get.responses, { 200: { description: 'OK' } });
  assert.deepEqual(doc.paths['/health'].get.security, [], 'a request without auth says so');
});

test('the export is a spec Dispatch reads back: same operations, and responses pass its contract checks', () => {
  const c = handMade();
  const text = toYaml(exportOpenApi(c).doc);
  const doc = parseSpec(text);
  const back = importAny(text, 'todo.yaml').collections[0];
  const ops = (col) => flattenRequests(col).map((r) => `${r.method} ${r.url.split('?')[0].replace(/:\w+/g, ':x')}`).sort();
  assert.deepEqual(ops(back), ops({ items: c.items.filter((x) => x.type !== 'ws') }));
  assert.equal(back.auth.type, 'bearer');
  const spec = makeApiSpec(doc);
  const res = checkResponse(spec, { method: 'GET', url: 'https://todo.test/api/todos?limit=1', status: 200, headers: [['Content-Type', 'application/json']], body: '[{"id":2,"title":"Eggs","done":true,"due":"2026-02-01T00:00:00Z"}]' });
  assert.ok(res.length > 1 && res.every((r) => r.passed && !r.skipped), JSON.stringify(res));
});

test('a collection imported from OpenAPI keeps the spec response schemas on export', () => {
  const spec = {
    openapi: '3.0.3',
    info: { title: 'Pets', version: '4.2.0' },
    servers: [{ url: 'https://pets.test' }],
    paths: {
      '/pets/{petId}': {
        get: {
          summary: 'Get pet',
          parameters: [{ name: 'petId', in: 'path', required: true, schema: { type: 'integer' } }],
          responses: {
            200: { description: 'A pet', content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } } },
            404: { description: 'No such pet' },
          },
        },
      },
    },
    components: { schemas: { Pet: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'integer' }, name: { type: 'string' } } } } },
  };
  const c = importAny(JSON.stringify(spec)).collections[0];
  // the user adds a request of their own
  c.items.push(newRequest({ name: 'Ping', url: '{{baseUrl}}/ping' }));
  const { doc } = exportOpenApi(c);
  assert.equal(doc.info.version, '4.2.0');
  const get = doc.paths['/pets/{petId}'].get;
  assert.deepEqual(get.responses['200'].content['application/json'].schema, { $ref: '#/components/schemas/Pet' });
  assert.ok(get.responses['200'].content['application/json'].example, 'the example from the collection is added');
  assert.equal(get.responses['404'].description, 'No such pet');
  assert.deepEqual(doc.components.schemas.Pet.required, ['id', 'name']);
  assert.ok(doc.paths['/ping'].get);
});

test('paths: :vars, {{vars}} and literal hosts', () => {
  assert.deepEqual(pathOf('{{baseUrl}}/users/:id/posts?x=1', ['{{baseUrl}}']), { path: '/users/{id}/posts', names: ['id'] });
  assert.deepEqual(pathOf('https://api.test/v1/users/{{userId}}', []), { path: '/v1/users/{userId}', names: ['userId'] });
  assert.deepEqual(pathOf('{{host}}', []), { path: '/', names: [] });
});

test('dispatch openapi writes the spec from the command line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-oas-'));
  try {
    const file = path.join(dir, 'todo.dispatch.json');
    fs.writeFileSync(file, JSON.stringify({ dispatch: 1, collections: [handMade()], environments: [] }));
    const out = path.join(dir, 'openapi.json');
    execFileSync(process.execPath, ['bin/cli.js', 'openapi', file, '-o', out], { stdio: 'pipe' });
    const doc = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(Object.keys(doc.paths).length, 3);
    const stdout = execFileSync(process.execPath, ['bin/cli.js', 'openapi', file]).toString();
    assert.equal(yaml.load(stdout).info.title, 'Todo API');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  }
});
