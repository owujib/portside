// OpenAPI / Swagger import: every response in the spec becomes a saved example, with the right status, headers, content
// type and body, and the examples are usable by the mock server and survive a Postman export.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importAny } from '../server/convert/index.js';
import { exportPostmanCollection, importPostmanCollection } from '../server/convert/postman.js';
import { mockHandler } from '../server/mock.js';

const OPENAPI3 = {
  openapi: '3.0.3',
  info: { title: 'Petstore', version: '1.0.0' },
  servers: [{ url: 'https://petstore.test/v1' }],
  components: {
    schemas: {
      Pet: {
        type: 'object',
        xml: { name: 'pet' },
        required: ['name'],
        properties: {
          id: { type: 'integer', readOnly: true, example: 10 },
          name: { type: 'string', example: 'Rex' },
          secret: { type: 'string', writeOnly: true, example: 'hunter2' },
          tags: { type: 'array', items: { type: 'string', example: 'good' } },
        },
      },
      Error: { type: 'object', properties: { code: { type: 'integer', example: 404 }, message: { type: 'string', example: 'not found' } } },
    },
    headers: { RateLimit: { description: 'Requests left', schema: { type: 'integer', example: 99 } } },
    examples: { rex: { summary: 'A dog', value: { id: 1, name: 'Rex' } } },
    responses: { NotFound: { description: 'Pet not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } } },
  },
  paths: {
    '/pets': {
      get: {
        tags: ['pets'],
        summary: 'List pets',
        parameters: [{ name: 'status', in: 'query', schema: { type: 'string' }, examples: { available: { value: 'available' }, sold: { value: 'sold' } } }],
        responses: {
          200: {
            description: 'A page of pets',
            headers: { 'X-RateLimit-Remaining': { $ref: '#/components/headers/RateLimit' }, 'Content-Type': { schema: { type: 'string' } } },
            content: {
              'application/json': {
                schema: { type: 'array', items: { $ref: '#/components/schemas/Pet' } },
                examples: {
                  available: { summary: 'Available pets', value: [{ id: 1, name: 'Rex' }] },
                  sold: { summary: 'Sold pets', value: [] },
                },
              },
            },
          },
          '4XX': { description: 'Client error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          default: { description: 'Unexpected error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        },
      },
      post: {
        tags: ['pets'],
        summary: 'Add pet',
        requestBody: {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Pet' },
              examples: { rex: { $ref: '#/components/examples/rex' }, tom: { value: { name: 'Tom' } } },
            },
          },
        },
        responses: {
          201: {
            description: 'Created',
            headers: { Location: { schema: { type: 'string' }, example: '/pets/1' } },
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' }, examples: { rex: { $ref: '#/components/examples/rex' }, tom: { value: { id: 2, name: 'Tom' } } } } },
          },
        },
      },
    },
    '/pets/{petId}': {
      get: {
        tags: ['pets'],
        summary: 'Get pet',
        parameters: [{ name: 'petId', in: 'path', required: true, schema: { type: 'integer', example: 7 } }],
        responses: {
          200: {
            description: 'The pet',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } }, 'application/xml': { schema: { $ref: '#/components/schemas/Pet' } } },
          },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
      delete: {
        tags: ['pets'],
        summary: 'Delete pet',
        responses: { 204: { description: 'Deleted' }, 410: { description: 'Gone', content: { 'application/json': { examples: { big: { externalValue: 'https://petstore.test/gone.json' } } } } } },
      },
    },
  },
};

const find = (c, name) => c.items.flatMap((f) => f.items || [f]).find((r) => r.name === name);
const header = (ex, key) => ex.headers.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;

test('OpenAPI 3: one saved example per named response example, with status text and headers', () => {
  const c = importAny(JSON.stringify(OPENAPI3)).collections[0];
  const list = find(c, 'List pets');
  assert.deepEqual(
    list.examples.map((e) => [e.name, e.code, e.status]),
    [
      ['A page of pets: Available pets', 200, 'OK'],
      ['A page of pets: Sold pets', 200, 'OK'],
      ['Client error', 400, 'Bad Request'],
      ['Default (Unexpected error)', 500, 'Internal Server Error'],
    ]
  );
  const [available, sold] = list.examples;
  assert.deepEqual(JSON.parse(available.body), [{ id: 1, name: 'Rex' }]);
  assert.deepEqual(JSON.parse(sold.body), []);
  assert.equal(header(available, 'Content-Type'), 'application/json');
  assert.equal(header(available, 'X-RateLimit-Remaining'), '99', 'declared response headers are kept, $ref resolved');
  assert.equal(available.headers.filter((h) => /content-type/i.test(h.key)).length, 1, 'a declared Content-Type is not doubled');
  assert.notEqual(available.headers[1].id, sold.headers[1].id, 'each example has its own header rows');
  assert.equal(available.previewLanguage, 'json');
  assert.deepEqual(JSON.parse(list.examples[2].body), { code: 404, message: 'not found' });
});

test('OpenAPI 3: examples are linked to the request inputs of the same name', () => {
  const c = importAny(JSON.stringify(OPENAPI3)).collections[0];
  const list = find(c, 'List pets');
  assert.equal(list.url, '{{baseUrl}}/pets?status=available', 'the request uses the first parameter example');
  assert.equal(list.examples[0].request.url, '{{baseUrl}}/pets?status=available');
  assert.equal(list.examples[1].request.url, '{{baseUrl}}/pets?status=sold', 'the "sold" response pairs with the "sold" parameter example');
  assert.equal(list.examples[1].request.method, 'GET');

  const add = find(c, 'Add pet');
  assert.deepEqual(JSON.parse(add.body.raw), { id: 1, name: 'Rex' }, 'request body from the first named example ($ref resolved)');
  const [rex, tom] = add.examples;
  assert.equal(rex.name, 'Created: A dog');
  assert.equal(tom.name, 'Created: tom');
  assert.deepEqual(JSON.parse(tom.request.body), { name: 'Tom' }, 'the "tom" response pairs with the "tom" request body');
  assert.deepEqual(JSON.parse(tom.body), { id: 2, name: 'Tom' });
  assert.equal(header(rex, 'Location'), '/pets/1');
});

test('OpenAPI 3: several content types, schema samples, readOnly/writeOnly, empty and external bodies', () => {
  const c = importAny(JSON.stringify(OPENAPI3)).collections[0];
  const get = find(c, 'Get pet');
  assert.equal(get.pathVars[0].value, '7');
  const [json, xml, missing] = get.examples;
  assert.equal(json.name, 'The pet: application/json');
  assert.deepEqual(JSON.parse(json.body), { id: 10, name: 'Rex', tags: ['good'] }, 'writeOnly fields are left out of responses');
  assert.equal(xml.name, 'The pet: application/xml');
  assert.equal(xml.previewLanguage, 'xml');
  assert.equal(header(xml, 'Content-Type'), 'application/xml');
  assert.match(xml.body, /^<\?xml[^>]*>\n<pet>\n {2}<id>10<\/id>\n {2}<name>Rex<\/name>\n {2}<tags>good<\/tags>\n<\/pet>$/);
  assert.equal(missing.code, 404);
  assert.equal(missing.status, 'Not Found');
  assert.equal(missing.name, 'Pet not found');

  const del = find(c, 'Delete pet');
  assert.equal(del.examples[0].code, 204);
  assert.equal(del.examples[0].body, '');
  assert.deepEqual(del.examples[0].headers, [], 'no body, no Content-Type');
  assert.equal(del.examples[1].body, '(example at https://petstore.test/gone.json)');

  const spec = structuredClone(OPENAPI3);
  delete spec.paths['/pets'].post.requestBody.content['application/json'].examples;
  const add = find(importAny(JSON.stringify(spec)).collections[0], 'Add pet');
  assert.deepEqual(JSON.parse(add.body.raw), { name: 'Rex', secret: 'hunter2', tags: ['good'] }, 'readOnly fields are left out of request bodies');
});

test('Swagger 2: examples per mime type, XML from schema, headers, default and x-example', () => {
  const spec = {
    swagger: '2.0',
    info: { title: 'Legacy', version: '1' },
    host: 'legacy.test',
    basePath: '/api',
    schemes: ['https'],
    produces: ['application/xml', 'application/json'],
    definitions: { User: { type: 'object', xml: { name: 'user' }, properties: { id: { type: 'integer', example: 5 }, name: { type: 'string', example: 'Ada' } } } },
    paths: {
      '/users/{id}': {
        get: {
          summary: 'Get user',
          parameters: [
            { name: 'id', in: 'path', type: 'integer', required: true, 'x-example': 5 },
            { name: 'X-Trace', in: 'header', type: 'string', 'x-example': 'abc' },
          ],
          responses: {
            200: {
              description: 'The user',
              schema: { $ref: '#/definitions/User' },
              headers: { 'X-Rate-Limit': { type: 'integer', description: 'calls left' } },
              examples: { 'application/json': { id: 5, name: 'Ada' }, 'text/plain': 'Ada (5)' },
            },
            default: { description: 'Error' },
          },
        },
      },
      '/users': { get: { summary: 'List users', responses: { 200: { description: 'Users', schema: { type: 'array', items: { $ref: '#/definitions/User' } } } } } },
    },
  };
  const c = importAny(JSON.stringify(spec)).collections[0];
  assert.equal(c.variables[0].value, 'https://legacy.test/api');
  const get = find(c, 'Get user');
  assert.equal(get.pathVars[0].value, '5');
  assert.equal(header(get, 'X-Trace'), 'abc');
  const [json, text, error] = get.examples;
  assert.equal(json.name, 'The user: application/json');
  assert.deepEqual(JSON.parse(json.body), { id: 5, name: 'Ada' });
  assert.equal(header(json, 'X-Rate-Limit'), '0');
  assert.equal(text.body, 'Ada (5)');
  assert.equal(text.previewLanguage, 'text');
  assert.deepEqual([error.name, error.code, error.status], ['Default (Error)', 500, 'Internal Server Error']);

  const list = find(c, 'List users');
  assert.equal(header(list.examples[0], 'Content-Type'), 'application/xml', 'first of `produces`');
  assert.match(list.examples[0].body, /<user>\n {2}<id>5<\/id>\n {2}<name>Ada<\/name>\n<\/user>/);
});

test('imported examples drive the mock server, including the paired named example', () => {
  const c = importAny(JSON.stringify(OPENAPI3)).collections[0];
  const store = { listWorkspaces: () => [{ id: 'w' }], get: (w, kind) => (kind === 'mocks' ? { collectionId: c.id } : c) };
  const call = (method, path, headers = {}) => {
    const out = { headers: {} };
    const res = {
      status: (s) => ((out.status = s), res),
      setHeader: (k, v) => (out.headers[k.toLowerCase()] = v),
      send: (b) => (out.body = b),
      json: (b) => ((out.body = JSON.stringify(b)), res),
    };
    mockHandler(store)({ params: { mockId: 'm' }, path, method, get: (h) => headers[h.toLowerCase()] }, res);
    return out;
  };
  const pet = call('GET', '/pets/3');
  assert.equal(pet.status, 200);
  assert.equal(pet.headers['content-type'], 'application/json');
  assert.equal(JSON.parse(pet.body).name, 'Rex');
  const missing = call('GET', '/pets/3', { 'x-mock-response-code': '404' });
  assert.equal(missing.status, 404);
  const sold = call('GET', '/pets', { 'x-mock-response-name': 'A page of pets: Sold pets' });
  assert.deepEqual(JSON.parse(sold.body), []);
  assert.equal(sold.headers['x-ratelimit-remaining'], '99');
});

test('Postman export keeps imported examples with their original request', () => {
  const c = importAny(JSON.stringify(OPENAPI3)).collections[0];
  const out = exportPostmanCollection(c);
  const list = out.item.find((f) => f.name === 'pets').item.find((r) => r.name === 'List pets');
  assert.equal(list.response.length, 4);
  const sold = list.response[1];
  assert.equal(sold.status, 'OK');
  assert.equal(sold.originalRequest.method, 'GET');
  assert.equal(sold.originalRequest.url.raw, '{{baseUrl}}/pets?status=sold');
  const add = out.item.find((f) => f.name === 'pets').item.find((r) => r.name === 'Add pet');
  assert.equal(add.response[1].originalRequest.header.find((h) => h.key === 'Content-Type').value, 'application/json', 'headers of the request are kept');
  assert.deepEqual(JSON.parse(add.response[1].originalRequest.body.raw), { name: 'Tom' });
  const back = importPostmanCollection(out).items.find((f) => f.name === 'pets').items.find((r) => r.name === 'List pets');
  assert.equal(back.examples[1].request.url, '{{baseUrl}}/pets?status=sold');
});
