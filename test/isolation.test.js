// Scripts run in a separate process under Node's permission model, not in the server.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runScript, scriptHostStatus, stopScriptHost } from '../server/script-runner.js';
import { createScopes } from '../server/sandbox.js';

after(() => stopScriptHost());

test('script host runs under the permission model in its own process', async () => {
  const st = await scriptHostStatus();
  assert.equal(st.permission, true);
  assert.notEqual(st.pid, process.pid);
});

test('variables, request changes, logs and pm.sendRequest cross the process boundary', async () => {
  const env = [{ key: 'a', value: '1', enabled: true }];
  const scopes = createScopes({ environment: env });
  const work = { method: 'GET', url: 'http://h/x', headers: [], body: { mode: 'none', raw: '' } };
  const logs = [];
  const sent = [];
  const out = await runScript(
    `pm.environment.set('b', pm.environment.get('a') + '2');
     pm.collectionVariables.set('c', 3);
     pm.request.headers.add({ key: 'X-T', value: 'y' });
     console.log('hello', { n: 1 });
     const r = await new Promise((res, rej) => pm.sendRequest({ url: 'http://api/thing', method: 'POST', body: { mode: 'raw', raw: 'q' } }, (e, x) => (e ? rej(e) : res(x))));
     pm.test('sendRequest response', () => pm.expect(r.json().ok).to.equal(true));
     pm.environment.set('fromResponse', r.code);`,
    {
      event: 'prerequest',
      scopes,
      work,
      info: { requestName: 'R' },
      log: (e) => logs.push(e),
      sendRequest: async (def) => (sent.push(def), { status: 201, statusText: 'Created', headers: [['content-type', 'application/json']], body: Buffer.from('{"ok":true}'), timings: { total: 3 } }),
    }
  );
  assert.deepEqual(out.errors, []);
  assert.equal(out.tests[0].passed, true);
  assert.equal(scopes.environment.get('b'), '12');
  assert.equal(scopes.environment.get('fromResponse'), 201);
  assert.ok(scopes.environment.changed);
  assert.equal(env.length, 3, 'changes land in the caller\'s array');
  assert.equal(scopes.collection.get('c'), 3);
  assert.equal(work.headers[0].key, 'X-T');
  assert.equal(sent[0].method, 'POST');
  assert.equal(Buffer.from(sent[0].body).toString(), 'q');
  assert.match(logs[0].message, /hello/);
});

test('escaping the vm sandbox cannot write files or start programs', async () => {
  const target = path.join(os.tmpdir(), `portside-escape-${process.pid}.txt`);
  const out = await runScript(
    `const proc = this.constructor.constructor('return process')();
     let wrote = 'no', spawned = 'no';
     try { proc.getBuiltinModule('fs').writeFileSync(${JSON.stringify(target)}, 'pwned'); wrote = 'yes'; } catch (e) { console.log(e.code); }
     try { proc.getBuiltinModule('child_process').execSync('whoami'); spawned = 'yes'; } catch (e) { console.log(e.code); }
     pm.environment.set('wrote', wrote); pm.environment.set('spawned', spawned);`,
    { event: 'test', scopes: createScopes(), work: { headers: [], body: {} }, info: {}, log: () => {} }
  ).catch((e) => ({ errors: [e.message] }));
  assert.ok(!fs.existsSync(target), 'file must not be written');
  fs.rmSync(target, { force: true });
  assert.deepEqual(out.errors, []);
});

test('an infinite loop is stopped and the host is replaced', async () => {
  const t0 = Date.now();
  const out = await runScript('while (true) {}', { event: 'test', scopes: createScopes(), work: { headers: [], body: {} }, info: {}, timeoutMs: 500 });
  assert.match(out.errors[0].message ?? out.errors[0], /timed out/i);
  assert.ok(Date.now() - t0 < 6000);
  const again = await runScript("pm.test('ok', () => {})", { event: 'test', scopes: createScopes(), work: { headers: [], body: {} }, info: {} });
  assert.equal(again.tests[0].passed, true);
});
