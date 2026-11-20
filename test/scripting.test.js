// Scripting: pm API coverage, structured errors with line numbers, vault (through the isolated script host).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { runScript as runInHost, stopScriptHost } from '../server/script-runner.js';
import { runScript, createScopes, describeError, formatScriptError } from '../server/sandbox.js';
import { hostAllowed } from '../server/executor.js';

after(() => stopScriptHost());

const res = { status: 201, statusText: 'Created', headers: [['Content-Type', 'application/json; charset=utf-8'], ['Content-Disposition', 'attachment; filename="report.json"']], body: Buffer.from('{"id":7}'), timings: { total: 5 } };
const work = () => ({ id: 'r1', name: 'Create', method: 'POST', url: 'https://api.example.com:8443/v1/users/:id?limit=5#top', headers: [], body: { mode: 'raw', raw: '{}' }, pathVars: [{ key: 'id', value: '42' }] });
const run = (code, extra = {}) => runScript(code, { event: 'test', scopes: createScopes({}), work: work(), response: res, info: { requestName: 'Create', requestId: 'r1', collectionName: 'Col' }, timeoutMs: 3000, ...extra });

test('pm.request.url, pm.response and pm.execution helpers', async () => {
  const out = await run(`
    pm.test('url', () => {
      pm.expect(pm.request.url.getPathWithQuery()).to.equal('/v1/users/:id?limit=5');
      pm.expect(pm.request.url.port).to.equal('8443');
      pm.expect(pm.request.url.hash).to.equal('top');
      pm.expect(pm.request.url.getRemote()).to.equal('api.example.com:8443');
      pm.expect(pm.request.url.variables.get('id')).to.equal('42');
      pm.request.url.addQueryParams(['a=1']);
      pm.request.url.removeQueryParams('limit');
      pm.expect(pm.request.url.toString()).to.equal('https://api.example.com:8443/v1/users/:id?a=1#top');
    });
    pm.test('response', () => {
      const size = pm.response.size();
      pm.expect(size.body).to.equal(8);
      pm.expect(size.total).to.be.above(size.body);
      const info = pm.response.contentInfo();
      pm.expect([info.mimeType, info.charset, info.fileName, info.fileExtension]).to.eql(['application/json', 'utf-8', 'report.json', 'json']);
      pm.expect(pm.response.dataURI()).to.match(/^data:application\\/json;base64,/);
    });
    pm.test('execution', () => {
      pm.expect(pm.execution.location.current).to.equal('Create');
      pm.expect([...pm.execution.location]).to.eql(['Col', 'Create']);
    });
    pm.test('modules', () => {
      const parse = require('csv-parse/lib/sync');
      pm.expect(parse('a,b\\n1,2', { columns: true })).to.eql([{ a: '1', b: '2' }]);
      const tv4 = require('tv4');
      pm.expect(tv4.validate({ id: 1 }, { type: 'object', required: ['id'] })).to.equal(true);
      pm.expect(tv4.validate({}, { type: 'object', required: ['id'] })).to.equal(false);
      pm.expect(tv4.error.message).to.include('id');
      pm.expect(require('path').basename('/a/b.txt')).to.equal('b.txt');
      pm.expect(() => require('moment')).to.throw(/not bundled/);
      pm.expect(() => pm.require('@team/pkg')).to.throw(/not available in Dispatch/);
    });
  `);
  assert.deepEqual(out.errors, []);
  for (const t of out.tests) assert.ok(t.passed, `${t.name}: ${t.error}`);
  assert.equal(out.tests.length, 4);
});

test('script errors are records with the line inside the user script, never internal paths', async () => {
  const syntax = await run('const a = 1;\nconst b = ;');
  assert.deepEqual(syntax.errors[0], { name: 'SyntaxError', message: "Unexpected token ';'", line: 2, column: null });
  const runtime = await run('const x = 1;\n\nnope();');
  assert.equal(runtime.errors[0].name, 'ReferenceError');
  assert.equal(runtime.errors[0].line, 3);
  const timer = await run('setTimeout(() => { missingFn() }, 1)');
  assert.equal(timer.errors[0].line, 1);
  assert.ok(!JSON.stringify(timer.errors).includes('sandbox.js'));
  assert.equal(formatScriptError({ name: 'TypeError', message: 'x', line: 4, column: 2 }), 'TypeError: x (line 4, column 2)');
  assert.deepEqual(describeError('plain'), { name: 'Error', message: 'plain', line: null, column: null });
});

test('pm.vault works through the isolated script host only when allowed', async () => {
  const store = { k: 's3cret' };
  const vault = { get: (k) => store[k], set: (k, v) => void (store[k] = v), unset: (k) => void delete store[k] };
  const base = { event: 'prerequest', scopes: createScopes({}), work: work(), info: { requestName: 'Create' }, timeoutMs: 5000 };
  const on = await runInHost(`const v = await pm.vault.get('k'); await pm.vault.set('n', v + '!'); pm.environment.set('seen', v);`, { ...base, vault });
  assert.deepEqual(on.errors, []);
  assert.equal(store.n, 's3cret!');
  const off = await runInHost(`await pm.vault.get('k');`, { ...base, scopes: createScopes({}) });
  assert.match(off.errors[0].message, /Vault access from scripts is turned off/);
});

test('vault allowed domains match hosts and wildcard subdomains', () => {
  assert.equal(hostAllowed('', 'any.host'), true);
  assert.equal(hostAllowed('api.example.com', 'api.example.com'), true);
  assert.equal(hostAllowed('https://api.example.com/path', 'api.example.com'), true);
  assert.equal(hostAllowed('api.example.com', 'evil.com'), false);
  assert.equal(hostAllowed('*.example.org', 'a.b.example.org'), true);
  assert.equal(hostAllowed('*.example.org', 'example.org'), true);
  assert.equal(hostAllowed('*.example.org', 'example.org.evil.com'), false);
  assert.equal(hostAllowed('api.example.com', null), false);
});
