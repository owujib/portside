import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCurl } from '../shared/curl.js';
import { syncParamsFromUrl, urlWithParams, extractPathVarNames, applyPathVars } from '../shared/url.js';
import { interpolate, layeredLookup } from '../shared/variables.js';
import { generators, generate } from '../shared/codegen.js';
import { importAny } from '../server/convert/index.js';
import { exportPostmanCollection, importPostmanCollection } from '../server/convert/postman.js';
import { runScript, createScopes } from '../server/sandbox.js';
import { signJwt, digestAuthorization, applyAuth } from '../server/auth.js';
import { newRequest } from '../shared/model.js';

test('cURL: headers, JSON body, basic auth, method inference', () => {
  const r = parseCurl(`curl 'https://api.example.com/v1/users?limit=5' -H 'Content-Type: application/json' -H "X-Api-Key: abc" -u bob:pw --data-raw '{"name":"x"}'`);
  assert.equal(r.method, 'POST');
  assert.equal(r.url, 'https://api.example.com/v1/users?limit=5');
  assert.deepEqual(r.params.map((p) => [p.key, p.value]), [['limit', '5']]);
  assert.equal(r.body.mode, 'raw');
  assert.equal(r.body.rawLang, 'json');
  assert.equal(r.body.raw, '{"name":"x"}', 'body kept exactly as given');
  assert.deepEqual({ ...r.auth }, { type: 'basic', username: 'bob', password: 'pw' });
  assert.equal(r.headers.find((h) => h.key === 'X-Api-Key').value, 'abc');
});

test('cURL: form fields, urlencoded data, -X and line continuations', () => {
  const f = parseCurl(`curl -X PUT https://x.test/up \\\n  -F 'file=@/tmp/a.png' \\\n  -F 'note="hi"'`);
  assert.equal(f.method, 'PUT');
  assert.equal(f.body.mode, 'formdata');
  assert.equal(f.body.formdata[0].type, 'file');
  assert.equal(f.body.formdata[1].value, 'hi');
  const u = parseCurl(`curl https://x.test/login -d 'user=a%20b&pass=1'`);
  assert.equal(u.body.mode, 'urlencoded');
  assert.equal(u.body.urlencoded[0].value, 'a b');
});

test('URL helpers keep disabled params and substitute path variables', () => {
  const params = syncParamsFromUrl('http://h/x?a=1&b=2', [
    { id: '1', key: 'a', value: '0', enabled: true },
    { id: 'd', key: 'off', value: 'z', enabled: false },
  ]);
  assert.deepEqual(params.map((p) => [p.key, p.value, p.enabled]), [['a', '1', true], ['off', 'z', false], ['b', '2', true]]);
  assert.equal(urlWithParams('http://h/x?a=1#frag', params), 'http://h/x?a=1&b=2#frag');
  assert.deepEqual(extractPathVarNames('{{base}}/users/:id/posts/:postId?x=:notvar'), ['id', 'postId']);
  assert.equal(applyPathVars('http://h:8080/users/:id?q=1', [{ key: 'id', value: '7' }]), 'http://h:8080/users/7?q=1');
});

test('variables: precedence, nesting and dynamic variables', () => {
  const lookup = layeredLookup([[{ key: 'host', value: 'env.test', enabled: true }], [{ key: 'host', value: 'col.test' }, { key: 'url', value: 'https://{{host}}' }]]);
  assert.equal(interpolate('{{url}}/x', lookup), 'https://env.test/x');
  assert.equal(interpolate('{{nope}}', lookup), '{{nope}}');
  assert.match(interpolate('{{$guid}}', lookup), /^[0-9a-f-]{36}$/);
  assert.match(interpolate('{{$timestamp}}', lookup), /^\d{10}$/);
});

test('code generators all produce output', () => {
  const req = { method: 'POST', url: 'https://x.test/a?b=1', headers: [{ key: 'Content-Type', value: 'application/json' }], body: { mode: 'raw', rawLang: 'json', raw: '{"a":1}' } };
  for (const g of generators) {
    const out = generate(g.id, req);
    assert.ok(out.length > 20, g.id);
    assert.ok(out.includes('x.test'), g.id);
  }
  assert.match(generate('curl', req), /--data-raw '\{"a":1\}'/);
});

test('Postman v2.1 round trip preserves structure, auth, scripts and examples', () => {
  const src = {
    info: { name: 'RT', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{t}}' }] },
    variable: [{ key: 'base', value: 'http://h' }],
    item: [
      {
        name: 'F',
        item: [
          {
            name: 'R',
            event: [{ listen: 'test', script: { exec: ['pm.test("a", () => {});'] } }],
            request: {
              method: 'POST',
              header: [{ key: 'A', value: '1', disabled: true }],
              url: { raw: '{{base}}/u/:id?q=1', variable: [{ key: 'id', value: '9' }] },
              body: { mode: 'urlencoded', urlencoded: [{ key: 'k', value: 'v' }] },
            },
            response: [{ name: 'ok', code: 200, status: 'OK', header: [], body: '{}' }],
          },
        ],
      },
    ],
  };
  const c = importPostmanCollection(src);
  const r = c.items[0].items[0];
  assert.equal(c.auth.type, 'bearer');
  assert.equal(c.auth.token, '{{t}}');
  assert.equal(r.headers[0].enabled, false);
  assert.equal(r.pathVars[0].value, '9');
  assert.equal(r.examples.length, 1);
  const back = exportPostmanCollection(c);
  const r2 = importPostmanCollection(back).items[0].items[0];
  assert.equal(r2.method, 'POST');
  assert.equal(r2.url, '{{base}}/u/:id?q=1');
  assert.equal(r2.scripts.test, r.scripts.test);
  assert.equal(r2.body.urlencoded[0].value, 'v');
  assert.equal(r2.pathVars[0].value, '9');
});

test('OpenAPI 3 import creates folders by tag, path vars, bodies and examples', () => {
  const spec = `openapi: 3.0.0
info: { title: Pets, version: '1' }
servers: [{ url: 'https://pets.test/v1' }]
components:
  securitySchemes: { key: { type: apiKey, in: header, name: X-Key } }
  schemas:
    Pet: { type: object, properties: { id: { type: integer }, name: { type: string, example: Rex } } }
security: [{ key: [] }]
paths:
  /pets/{petId}:
    get:
      tags: [pets]
      summary: Get pet
      parameters: [{ name: petId, in: path, required: true, schema: { type: integer }, example: 3 }]
      responses: { '200': { description: ok, content: { application/json: { schema: { $ref: '#/components/schemas/Pet' } } } } }
  /pets:
    post:
      tags: [pets]
      summary: Add pet
      requestBody: { content: { application/json: { schema: { $ref: '#/components/schemas/Pet' } } } }
      responses: { '201': { description: created } }
`;
  const { collections } = importAny(spec, 'pets.yaml');
  const c = collections[0];
  assert.equal(c.variables[0].value, 'https://pets.test/v1');
  assert.equal(c.auth.type, 'apikey');
  const f = c.items[0];
  assert.equal(f.name, 'pets');
  const get = f.items.find((x) => x.method === 'GET');
  assert.equal(get.url, '{{baseUrl}}/pets/:petId');
  assert.equal(get.pathVars[0].value, '3');
  assert.equal(JSON.parse(get.examples[0].body).name, 'Rex');
  const post = f.items.find((x) => x.method === 'POST');
  assert.deepEqual(JSON.parse(post.body.raw), { id: 0, name: 'Rex' });
});

test('sandbox: variables, tests, response assertions, legacy API', async () => {
  const env = [];
  const scopes = createScopes({ environment: env });
  const res = { status: 201, statusText: 'Created', headers: [['Content-Type', 'application/json'], ['Set-Cookie', 'sid=1; Path=/']], body: Buffer.from('{"a":{"b":[1,2]}}'), timings: { total: 12 } };
  const out = await runScript(
    `
    pm.environment.set('x', 5);
    pm.test('status', () => pm.response.to.have.status(201));
    pm.test('success class', () => pm.response.to.be.success);
    pm.test('header', () => pm.response.to.have.header('content-type'));
    pm.test('jsonBody path', () => pm.response.to.have.jsonBody('a.b[1]', 2));
    pm.test('cookie', () => pm.expect(pm.cookies.get('sid')).to.eql('1'));
    pm.test('fails', () => pm.expect(1).to.equal(2));
    pm.test('async', async () => { await new Promise(r => setTimeout(r, 5)); pm.expect(true).to.be.true; });
    pm.test('done cb', (done) => setTimeout(done, 5));
    tests['legacy'] = responseCode.code === 201;
    pm.execution.setNextRequest('Other');
    `,
    { event: 'test', scopes, work: { headers: [], body: { mode: 'none' }, url: 'http://x', method: 'GET' }, response: res, info: {} }
  );
  assert.equal(env[0].value, 5);
  const byName = Object.fromEntries(out.tests.map((t) => [t.name, t.passed]));
  assert.deepEqual(byName, { status: true, 'success class': true, header: true, 'jsonBody path': true, cookie: true, fails: false, async: true, 'done cb': true, legacy: true });
  assert.equal(out.nextRequest, 'Other');
  assert.deepEqual(out.errors, []);
});

test('sandbox: pre-request script mutates the request', async () => {
  const work = { method: 'GET', url: 'http://h/a?x=1', headers: [], body: { mode: 'none', raw: '' } };
  await runScript(
    `pm.request.headers.add({key:'X-A', value:'1'});
     pm.request.url.query.add({key:'y', value:'2'});
     pm.request.method = 'post';
     pm.request.body.update(JSON.stringify({ok:true}));`,
    { event: 'prerequest', scopes: createScopes(), work, info: {} }
  );
  assert.equal(work.method, 'POST');
  assert.equal(work.url, 'http://h/a?x=1&y=2');
  assert.equal(work.headers[0].key, 'X-A');
  assert.equal(work.body.mode, 'raw');
  assert.equal(work.body.raw, '{"ok":true}');
});

test('auth: JWT HS256, digest, apikey in query, oauth1 signature header', () => {
  const jwt = signJwt({ algorithm: 'HS256', secret: 'k', payload: '{"sub":"1"}' });
  assert.equal(jwt.split('.').length, 3);
  const d = digestAuthorization({ username: 'u', password: 'p' }, 'GET', 'http://h/dir/index.html', { realm: 'r', nonce: 'n', qop: 'auth' });
  assert.match(d, /^Digest username="u", realm="r", nonce="n", uri="\/dir\/index.html", algorithm=MD5, response="[0-9a-f]{32}", qop=auth/);
  const q = applyAuth({ type: 'apikey', key: 'k', value: 'v w', in: 'query' }, { method: 'GET', url: 'http://h/?a=1', headers: [] });
  assert.equal(q.url, 'http://h/?a=1&k=v%20w');
  const o = applyAuth({ type: 'oauth1', consumerKey: 'ck', consumerSecret: 'cs', signatureMethod: 'HMAC-SHA1' }, { method: 'GET', url: 'http://h/r?b=2', headers: [] });
  assert.match(o.headers[0][1], /^OAuth oauth_consumer_key="ck".*oauth_signature="[^"]+"/);
});

test('newRequest has complete defaults', () => {
  const r = newRequest();
  assert.equal(r.body.mode, 'none');
  assert.equal(r.settings.followRedirects, true);
  assert.equal(r.auth.type, 'inherit');
});

test('jsonPath: keys, wildcards, recursive descent, slices, filters', async () => {
  const { jsonPath } = await import('../shared/jsonpath.js');
  const d = { store: { book: [{ t: 'A', p: 8 }, { t: 'B', p: 12 }, { t: 'C', p: 22 }], bike: { p: 19 } } };
  assert.deepEqual(jsonPath(d, '$.store.book[*].t'), ['A', 'B', 'C']);
  assert.deepEqual(jsonPath(d, 'store.book[0].t'), ['A']);
  assert.deepEqual(jsonPath(d, '$.store.book[-1].t'), ['C']);
  assert.deepEqual(jsonPath(d, '$..p').sort((a, b) => a - b), [8, 12, 19, 22]);
  assert.deepEqual(jsonPath(d, '$.store.book[0:2].t'), ['A', 'B']);
  assert.deepEqual(jsonPath(d, "$.store.book[?(@.p > 10)].t"), ['B', 'C']);
  assert.deepEqual(jsonPath(d, "$.store.book[?(@.t == 'B')].p"), [12]);
  assert.deepEqual(jsonPath(d, "$.store['bike'].p"), [19]);
  assert.throws(() => jsonPath(d, '$.store.book[0'));
});

test('validateRequest: URL, unresolved variables, header names and JSON body', async () => {
  const { validateRequest } = await import('../shared/validate.js');
  const defined = (n) => n === 'baseUrl';
  const msgs = (r) => validateRequest(r, defined).map((x) => `${x.level}:${x.field}`);
  assert.deepEqual(msgs({ url: '' }), ['error:url']);
  assert.deepEqual(msgs({ url: '{{baseUrl}}/users' }), []);
  assert.deepEqual(msgs({ url: '{{nope}}/users' }), ['warning:url']);
  assert.deepEqual(msgs({ url: 'ftp://x.com' }), ['error:url']);
  assert.deepEqual(msgs({ url: 'http://' }), ['error:url']);
  assert.deepEqual(msgs({ url: 'example.com/a', headers: [{ key: 'Bad Header', value: 'x' }, { key: 'X-{{baseUrl}}', value: '1' }, { key: 'Off Key', value: '', enabled: false }] }), ['error:headers']);
  assert.deepEqual(msgs({ url: 'example.com', body: { mode: 'raw', rawLang: 'json', raw: '{"a": {{id}} }' } }), ['warning:url']);
  assert.deepEqual(msgs({ url: 'example.com', body: { mode: 'raw', rawLang: 'json', raw: '{"a": 1, // note\n "b": "x" }' } }), []);
  assert.deepEqual(msgs({ url: 'example.com', body: { mode: 'raw', rawLang: 'json', raw: '{"a": 1,, }' } }), ['warning:body']);
});

test('variables: scripts change current values only; persist/reset; export uses initial values', async () => {
  const { initialOf, isModified, persistValues, resetValues, snapshotValues, persistChanged } = await import('../shared/variables.js');
  const { exportPostmanEnvironment } = await import('../server/convert/postman.js');
  const env = [{ id: 'a', key: 'host', value: 'prod', enabled: true }, { id: 'b', key: 'keep', value: 'k', enabled: true }];
  const snap = snapshotValues(env);
  const scopes = createScopes({ environment: env });
  scopes.environment.set('host', 'staging');
  scopes.environment.set('fresh', 'new');
  assert.equal(env[0].value, 'staging');
  assert.equal(env[0].initial, 'prod', 'initial value pinned before the change');
  assert.ok(isModified(env[0]));
  assert.ok(!isModified(env[1]), 'legacy row without initial is unmodified');
  assert.equal(initialOf(env[1]), 'k');
  assert.equal(env[2].initial, '', 'variables created by scripts have an empty initial value');
  assert.equal(scopes.resolve('{{host}}'), 'staging', 'requests use the current value');
  const out = exportPostmanEnvironment({ id: 'e', name: 'E', values: env });
  assert.deepEqual(out.values.map((v) => v.value), ['prod', 'k', '']);
  // automatic persist only touches what changed
  const copy = structuredClone(env);
  copy[1].value = 'edited-by-user';
  snap.set('keep', 'edited-by-user');
  persistChanged(copy, snap);
  assert.equal(copy[0].initial, 'staging');
  assert.equal(copy[1].initial, undefined);
  assert.equal(copy[2].initial, 'new');
  resetValues(env);
  assert.equal(env[0].value, 'prod');
  env[0].value = 'x';
  persistValues(env, new Set(['a']));
  assert.equal(env[0].initial, 'x');
});

test('guard: a team server on the network accepts its own page but not other sites', async () => {
  const { createGuard } = await import('../server/guard.js');
  const g = createGuard({ loopbackOnly: false });
  const run = (headers) => {
    let status = 200;
    g.api({ headers }, { status: (s) => ((status = s), { json() {} }) }, () => {});
    return status;
  };
  assert.equal(run({ host: '10.0.0.5:4000' }), 200);
  assert.equal(run({ host: '10.0.0.5:4000', origin: 'http://10.0.0.5:4000' }), 200, 'same-origin POST from the app page');
  assert.equal(run({ host: 'dispatch.corp.example', origin: 'https://dispatch.corp.example' }), 200, 'behind a TLS reverse proxy');
  assert.equal(run({ host: '10.0.0.5:4000', origin: 'http://evil.example' }), 403);
  // the default (desktop / loopback) mode is unchanged
  const local = createGuard({ loopbackOnly: true });
  const runLocal = (headers) => {
    let status = 200;
    local.api({ headers }, { status: (s) => ((status = s), { json() {} }) }, () => {});
    return status;
  };
  assert.equal(runLocal({ host: 'evil.example', origin: 'http://evil.example' }), 421, 'DNS rebinding still refused');
  assert.equal(runLocal({ host: '127.0.0.1:4000', origin: 'http://evil.example' }), 403);
  assert.equal(runLocal({ host: '127.0.0.1:4000', origin: 'http://127.0.0.1:4000' }), 200);
});
