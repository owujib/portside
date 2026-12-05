// Contract tests: responses checked against the collection's OpenAPI / Swagger spec.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { makeApiSpec, parseSpec, checkResponse, matchOperation } from '../server/contract.js';
import { importAny } from '../server/convert/index.js';
import { exportPostmanCollection } from '../server/convert/postman.js';

const PETS = {
  openapi: '3.0.3',
  info: { title: 'Pets', version: '1' },
  servers: [{ url: 'https://pets.test/v1' }],
  components: {
    schemas: {
      Pet: {
        type: 'object',
        required: ['id', 'name'],
        properties: {
          id: { type: 'integer', format: 'int32' },
          name: { type: 'string', minLength: 1 },
          tag: { type: 'string', nullable: true },
          status: { type: 'string', enum: ['available', 'sold'] },
          born: { type: 'string', format: 'date' },
          weight: { type: 'number', minimum: 0, exclusiveMinimum: true },
        },
        additionalProperties: false,
      },
      Error: { type: 'object', required: ['message'], properties: { message: { type: 'string' } } },
    },
    responses: { NotFound: { description: 'not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } } },
  },
  paths: {
    '/pets': {
      get: { responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Pet' } } } } } } },
      post: { responses: { 201: { description: 'created', headers: { Location: { required: true, schema: { type: 'string' } } }, content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } } } } },
    },
    '/pets/mine': { get: { responses: { 200: { description: 'mine', content: { 'application/json': { schema: { type: 'array' } } } } } } },
    '/pets/{petId}': {
      get: {
        responses: {
          200: { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } }, 'application/xml': { schema: { $ref: '#/components/schemas/Pet' } } } },
          404: { $ref: '#/components/responses/NotFound' },
          '5XX': { description: 'server error' },
        },
      },
      delete: { responses: { 204: { description: 'deleted' } } },
    },
    '/files/{name}.json': { get: { responses: { 200: { description: 'file', content: { '*/*': {} } } } } },
  },
};

const spec = makeApiSpec(PETS, 'pets.json');
const json = (v) => Buffer.from(JSON.stringify(v));
const JSONCT = [['Content-Type', 'application/json; charset=utf-8']];
const run = (o) => checkResponse(spec, { method: 'GET', headers: JSONCT, ...o });
const failures = (tests) => tests.filter((t) => !t.passed).map((t) => t.error);

test('the stored spec keeps what checking needs and drops the rest', () => {
  assert.equal(spec.title, 'Pets');
  assert.equal(spec.version, '3.0.3');
  assert.equal(spec.operations, 6);
  assert.equal(spec.validate, true);
  assert.deepEqual(Object.keys(spec.spec.paths['/pets'].get), ['responses']);
  assert.throws(() => parseSpec('{"name":"not a spec"}'), /not an OpenAPI/);
  assert.throws(() => parseSpec('openapi: 3.0.0\ninfo: {}'), /no paths/);
});

test('requests are matched to operations: base path, literal over template, gateway prefix, templated segments', () => {
  const m = (method, url) => matchOperation(spec.spec, method, url)?.path ?? null;
  assert.equal(m('GET', 'https://pets.test/v1/pets/7'), '/pets/{petId}');
  assert.equal(m('GET', 'https://pets.test/v1/pets/mine'), '/pets/mine', 'a literal path wins over a template');
  assert.equal(m('GET', 'http://localhost:8080/pets'), '/pets', 'without the base path');
  assert.equal(m('GET', 'https://gw.test/team/api/v1/pets/7?x=1'), '/pets/{petId}', 'behind another prefix');
  assert.equal(m('GET', 'https://pets.test/v1/files/report.json'), '/files/{name}.json');
  assert.equal(m('PATCH', 'https://pets.test/v1/pets/7'), null, 'method not in the spec');
  assert.equal(m('GET', 'https://pets.test/v1/owners/7'), null);
});

test('a response that follows the spec passes every check', () => {
  const tests = run({ url: 'https://pets.test/v1/pets/1', status: 200, body: json({ id: 1, name: 'Rex', tag: null, status: 'sold', born: '2020-02-29', weight: 3.5 }) });
  assert.deepEqual(
    tests.map((t) => [t.name, t.passed, t.source]),
    [
      ['Contract: status 200 is documented for GET /pets/{petId}', true, 'contract'],
      ['Contract: Content-Type application/json is documented', true, 'contract'],
      ['Contract: body matches the schema', true, 'contract'],
    ]
  );
});

test('body problems are reported with a path, the expected and the actual value', () => {
  const tests = run({ url: 'https://pets.test/v1/pets', status: 200, body: json([{ id: 1, name: 'Rex' }, { id: 'two', status: 'lost', born: 'yesterday', weight: 0, extra: true }]) });
  const [err] = failures(tests);
  assert.match(err, /\$\[1\] is missing required property "name"/);
  assert.match(err, /\$\[1\]\.id should be integer, got string/);
  assert.match(err, /and \d+ more$/, 'long lists are cut to three');
  const all = run({ url: 'https://pets.test/v1/pets/1', status: 200, body: json({ id: 1, name: 'Rex', status: 'lost' }) });
  assert.deepEqual(failures(all), ['$.status should be one of "available", "sold", got "lost"']);
  assert.deepEqual(failures(run({ url: 'https://pets.test/v1/pets/1', status: 200, body: json({ id: 1, name: 'Rex', weight: 0 }) })), ['$.weight must be > 0'], 'OpenAPI 3.0 boolean exclusiveMinimum');
  assert.deepEqual(failures(run({ url: 'https://pets.test/v1/pets/1', status: 200, body: json({ id: 1, name: 'Rex', nick: 'R' }) })), ['$ has a property the spec does not allow: "nick"']);
  assert.deepEqual(failures(run({ url: 'https://pets.test/v1/pets/1', status: 200, body: json({ id: 3000000000, name: 'Rex' }) })), ['$.id should be a valid int32, got 3000000000']);
  assert.deepEqual(failures(run({ url: 'https://pets.test/v1/pets/1', status: 200, body: Buffer.from('{oops') })), ['the body is not valid JSON']);
});

test('status codes: exact, ranges, $ref responses and undocumented codes', () => {
  assert.deepEqual(failures(run({ url: 'https://pets.test/v1/pets/9', status: 404, body: json({ message: 'no pet 9' }) })), []);
  assert.deepEqual(failures(run({ url: 'https://pets.test/v1/pets/9', status: 404, body: json({ error: 'gone' }) })), ['$ is missing required property "message"'], 'schema from components/responses');
  assert.deepEqual(failures(run({ url: 'https://pets.test/v1/pets/9', status: 503, headers: [], body: Buffer.from('') })), [], '5XX range, no body documented');
  assert.deepEqual(failures(run({ url: 'https://pets.test/v1/pets/9', status: 418, body: json({}) })), ['GET /pets/{petId} documents 200, 404, 5XX; got 418']);
  assert.deepEqual(failures(checkResponse(spec, { method: 'DELETE', url: 'https://pets.test/v1/pets/9', status: 204, headers: [], body: null })), []);
});

test('Content-Type, required headers, undocumented bodies, wildcards and XML', () => {
  assert.deepEqual(failures(run({ url: 'https://pets.test/v1/pets/1', status: 200, headers: [['Content-Type', 'text/html']], body: Buffer.from('<p>hi') })), ['the spec documents application/json, application/xml for 200']);
  const xml = run({ url: 'https://pets.test/v1/pets/1', status: 200, headers: [['Content-Type', 'application/xml']], body: Buffer.from('<pet/>') });
  assert.equal(xml.length, 2, 'XML bodies are not schema-checked');
  assert.deepEqual(failures(xml), []);
  assert.deepEqual(failures(run({ url: 'https://pets.test/v1/files/a.json', status: 200, headers: [['Content-Type', 'image/png']], body: Buffer.from('x') })), [], '*/* allows any type');
  const post = (headers) => checkResponse(spec, { method: 'POST', url: 'https://pets.test/v1/pets', status: 201, headers, body: json({ id: 1, name: 'Rex' }) });
  assert.deepEqual(failures(post(JSONCT)), ['missing Location']);
  assert.deepEqual(failures(post([...JSONCT, ['location', '/pets/1']])), [], 'header names are case-insensitive');
  assert.deepEqual(failures(checkResponse(spec, { method: 'DELETE', url: 'https://pets.test/v1/pets/9', status: 204, headers: [], body: Buffer.from('surprise') })), []);
  assert.deepEqual(failures(run({ url: 'https://pets.test/v1/pets/9', status: 503, headers: [['Content-Type', 'text/plain']], body: Buffer.from('down') })), ['the spec documents no body for 503, got 4 bytes (text/plain)']);
});

test('requests not in the spec are skipped, and checking can be turned off', () => {
  const [t] = run({ url: 'https://pets.test/v1/owners', status: 200, body: json([]) });
  assert.equal(t.skipped, true);
  assert.equal(t.name, 'Contract: not checked, GET /v1/owners is not in Pets');
  assert.deepEqual(checkResponse({ ...spec, validate: false }, { method: 'GET', url: 'https://pets.test/v1/pets/1', status: 418, headers: [], body: null }), []);
  assert.deepEqual(checkResponse(undefined, { method: 'GET', url: 'https://x', status: 200 }), []);
});

test('Swagger 2.0 and OpenAPI 3.1', () => {
  const v2 = makeApiSpec({
    swagger: '2.0',
    info: { title: 'Old', version: '1' },
    basePath: '/api',
    produces: ['application/json'],
    definitions: { User: { type: 'object', required: ['id'], properties: { id: { type: 'integer' }, nick: { type: 'string', 'x-nullable': true } } } },
    paths: { '/users/{id}': { get: { responses: { 200: { description: 'ok', schema: { $ref: '#/definitions/User' } }, default: { description: 'error' } } } } },
  });
  const get = (status, body, headers = JSONCT) => checkResponse(v2, { method: 'GET', url: 'http://old.test/api/users/1', status, headers, body: json(body) });
  assert.deepEqual(failures(get(200, { id: 1 })), []);
  assert.deepEqual(failures(get(200, { id: '1' })), ['$.id should be integer, got string']);
  assert.deepEqual(failures(get(200, { id: 1 }, [['Content-Type', 'text/csv']])), ['the spec produces application/json']);
  assert.deepEqual(failures(get(500, { anything: true })), [], 'default response without a schema');

  const v31 = makeApiSpec({
    openapi: '3.1.0',
    info: { title: 'New', version: '1' },
    paths: { '/things': { get: { responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object', properties: { n: { type: ['integer', 'null'] }, items: { type: 'array', prefixItems: [{ type: 'string' }] } } } } } } } } } },
  });
  const t = (body) => failures(checkResponse(v31, { method: 'GET', url: 'http://x/things', status: 200, headers: JSONCT, body: json(body) }));
  assert.deepEqual(t({ n: null, items: ['a', 1] }), []);
  // JSON Schema 2020-12 keywords (prefixItems) are understood
  assert.deepEqual(t({ n: 'x', items: [2] }), ['$.n should be integer,null, got string; $.items[0] should be string, got integer']);
});

test('OpenAPI import keeps the spec on the collection; Postman export leaves it out', () => {
  const c = importAny(JSON.stringify(PETS), 'pets.json').collections[0];
  assert.equal(c.apiSpec.title, 'Pets');
  assert.equal(c.apiSpec.source, 'pets.json');
  assert.equal(c.apiSpec.operations, 6);
  assert.equal(JSON.stringify(exportPostmanCollection(c)).includes('apiSpec'), false);
});

// ---- end to end: the CLI runs an OpenAPI file against a server that breaks its own spec on one endpoint
let server, base, dir;
before(async () => {
  server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/v1/pets/1')) return res.end(JSON.stringify({ id: 1, name: 'Rex' }));
    if (req.url.startsWith('/v1/pets/2')) return res.end(JSON.stringify({ id: '2', name: 'Tom' })); // id should be an integer
    res.statusCode = 404;
    res.end(JSON.stringify({ message: 'nope' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/v1`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portside-contract-'));
});
after(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// async: the test server runs in this process, so the CLI must not block it
const cli = (...args) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, ['bin/cli.js', 'run', ...args]);
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (status) => resolve({ status, stdout, stderr }));
  });

test('CLI: an OpenAPI file run fails on a contract break, --no-contract skips the checks', async () => {
  const doc = structuredClone(PETS);
  doc.servers = [{ url: base }];
  doc.paths = { '/pets/{petId}': { get: { summary: 'Get pet', parameters: [{ name: 'petId', in: 'path', required: true, schema: { type: 'integer', example: 1 } }], responses: doc.paths['/pets/{petId}'].get.responses } } };
  const file = path.join(dir, 'pets.json');
  fs.writeFileSync(file, JSON.stringify(doc));
  const ok = await cli(file);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /Checking responses against Pets \(OpenAPI 3\.0\.3, 1 operations\)/);
  assert.match(ok.stdout, /✓ Contract: body matches the schema/);

  doc.paths['/pets/{petId}'].get.parameters[0].schema.example = 2;
  fs.writeFileSync(file, JSON.stringify(doc));
  const bad = await cli(file, '--reporter-json', path.join(dir, 'report.json'));
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /✗ Contract: body matches the schema\n\s+\$\.id should be integer, got string/);
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
  assert.equal(report.tests.failed, 1);

  const off = await cli(file, '--no-contract');
  assert.equal(off.status, 0);
  assert.doesNotMatch(off.stdout, /Contract:/);
});

test('CLI: --spec checks a Postman collection against a spec', async () => {
  const col = { info: { name: 'Plain', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [{ name: 'Pet 2', request: { method: 'GET', url: `${base}/pets/2` } }] };
  const colFile = path.join(dir, 'plain.postman_collection.json');
  const specFile = path.join(dir, 'pets.yaml');
  fs.writeFileSync(colFile, JSON.stringify(col));
  fs.writeFileSync(specFile, JSON.stringify(PETS));
  assert.equal((await cli(colFile)).status, 0, 'no spec, no contract tests');
  const r = await cli(colFile, '--spec', specFile);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /\$\.id should be integer, got string/);
});
