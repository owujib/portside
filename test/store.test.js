// SQLite store: migrations, secret encryption at rest, legacy JSON import, transactions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Store } from '../server/store.js';
import { loadKey, Cipher, mapSecrets } from '../server/secrets.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'portside-store-'));
const key = crypto.randomBytes(32);
const rm = (d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });

test('fresh store migrates to the latest schema and seeds a workspace', () => {
  const dir = tmp();
  const s = new Store(dir, { key });
  assert.equal(s.schemaVersion, 5);
  const [w] = s.listWorkspaces();
  assert.equal(w.name, 'My Workspace');
  assert.equal(s.list(w.id, 'environments')[0].name, 'Local');
  s.close();
  // reopening does not re-seed or re-migrate
  const s2 = new Store(dir, { key });
  assert.equal(s2.listWorkspaces().length, 1);
  assert.equal(s2.list(w.id, 'environments').length, 1);
  s2.close();
  rm(dir);
});

test('secrets are encrypted on disk and decrypted in memory', () => {
  const dir = tmp();
  const s = new Store(dir, { key });
  const wid = s.listWorkspaces()[0].id;
  s.put(wid, 'environments', { id: 'e1', name: 'Prod', values: [{ key: 'token', value: 'TOP-SECRET-1', initial: 'INITIAL-SECRET-5', type: 'secret', enabled: true }, { key: 'host', value: 'example.com', type: 'default' }] });
  s.put(wid, 'collections', { id: 'c1', name: 'C', auth: { type: 'bearer', token: 'BEARER-SECRET-2' }, items: [{ id: 'r1', type: 'request', auth: { type: 'basic', username: 'u', password: 'PW-SECRET-3' } }], variables: [] });
  s.setGlobals(wid, [{ key: 'g', value: 'GLOBAL-SECRET-4', type: 'secret' }]);
  s.close();
  const raw = fs.readFileSync(path.join(dir, 'portside.db')).toString('latin1') + (fs.existsSync(path.join(dir, 'portside.db-wal')) ? fs.readFileSync(path.join(dir, 'portside.db-wal')).toString('latin1') : '');
  for (const secret of ['TOP-SECRET-1', 'BEARER-SECRET-2', 'PW-SECRET-3', 'GLOBAL-SECRET-4', 'INITIAL-SECRET-5']) assert.ok(!raw.includes(secret), `${secret} must not be stored in plain text`);
  assert.ok(raw.includes('example.com'), 'non-secret values stay readable');
  const s2 = new Store(dir, { key });
  assert.equal(s2.get(wid, 'environments', 'e1').values[0].value, 'TOP-SECRET-1');
  assert.equal(s2.get(wid, 'environments', 'e1').values[0].initial, 'INITIAL-SECRET-5');
  assert.equal(s2.get(wid, 'collections', 'c1').items[0].auth.password, 'PW-SECRET-3');
  assert.equal(s2.ws(wid).globals.values[0].value, 'GLOBAL-SECRET-4');
  s2.close();
  // wrong key: secrets come back empty, never as ciphertext
  const s3 = new Store(dir, { key: crypto.randomBytes(32) });
  assert.equal(s3.get(wid, 'environments', 'e1').values[0].value, '');
  s3.close();
  rm(dir);
});

test('legacy JSON data is imported once and kept as a backup', () => {
  const dir = tmp();
  const wid = 'w-legacy';
  fs.mkdirSync(path.join(dir, 'workspaces', wid, 'responses'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'workspaces.json'), JSON.stringify({ workspaces: [{ id: wid, name: 'Old' }] }));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ requestTimeout: 1234 }));
  fs.writeFileSync(
    path.join(dir, 'workspaces', wid, 'state.json'),
    JSON.stringify({ collections: [{ id: 'c', name: 'Legacy col', items: [] }], environments: [{ id: 'e', name: 'Env', values: [] }], globals: { values: [{ key: 'a', value: '1' }] }, mocks: [], monitors: [] })
  );
  fs.writeFileSync(path.join(dir, 'workspaces', wid, 'history.json'), JSON.stringify([{ id: 'h1', ts: 5, method: 'GET', url: 'http://x' }]));
  fs.writeFileSync(path.join(dir, 'workspaces', wid, 'responses', 'r1.json'), JSON.stringify([{ id: 'resp1', ts: 6, result: { response: { status: 200 } } }]));
  fs.writeFileSync(path.join(dir, 'files', 'f1'), 'hello');
  fs.writeFileSync(path.join(dir, 'files', 'f1.json'), JSON.stringify({ id: 'f1', name: 'hello.txt', size: 5, contentType: 'text/plain' }));

  const s = new Store(dir, { key });
  assert.deepEqual(s.listWorkspaces(), [{ id: wid, name: 'Old' }]);
  assert.equal(s.get(wid, 'collections', 'c').name, 'Legacy col');
  assert.equal(s.list(wid, 'environments').length, 1, 'no extra Local environment seeded');
  assert.equal(s.ws(wid).globals.values[0].key, 'a');
  assert.equal(s.history(wid)[0].id, 'h1');
  assert.equal(s.responses(wid, 'r1')[0].result.response.status, 200);
  assert.equal(s.settings.requestTimeout, 1234);
  assert.equal(s.readFile('f1').name, 'hello.txt');
  assert.ok(!fs.existsSync(path.join(dir, 'workspaces.json')));
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('legacy-json-')));
  s.close();
  rm(dir);
});

test('transactions roll back on error and saveWs only writes changed documents', () => {
  const dir = tmp();
  const s = new Store(dir, { key });
  const wid = s.listWorkspaces()[0].id;
  s.put(wid, 'collections', { id: 'a', name: 'A' });
  assert.throws(() =>
    s.tx(() => {
      s.db.prepare("UPDATE documents SET data = '{}' WHERE id = 'a'").run();
      throw new Error('boom');
    })
  );
  assert.equal(JSON.parse(s.db.prepare("SELECT data FROM documents WHERE id = 'a'").get().data).name, 'A');
  const before = s.changesSince(wid).length;
  s.saveWs(wid); // nothing changed
  assert.equal(s.changesSince(wid).length, before);
  s.ws(wid).collections[0].name = 'A2';
  s.saveWs(wid);
  const ch = s.changesSince(wid);
  assert.equal(ch.length, before + 1);
  assert.deepEqual([ch.at(-1).id, ch.at(-1).op, ch.at(-1).rev], ['a', 'put', 2]);
  s.remove(wid, 'collections', 'a');
  assert.equal(s.changesSince(wid).at(-1).op, 'delete');
  s.close();
  rm(dir);
});

test('a database from a newer schema is refused instead of being damaged', () => {
  const dir = tmp();
  const s = new Store(dir, { key });
  s.db.prepare("UPDATE meta SET value = '999' WHERE key = 'schema_version'").run();
  s.close();
  assert.throws(() => new Store(dir, { key }), /newer Portside/);
  rm(dir);
});

test('automatic backup copies the database', async () => {
  const dir = tmp();
  const s = new Store(dir, { key });
  const file = await s.backupIfDue();
  assert.ok(file && fs.existsSync(file));
  assert.equal(await s.backupIfDue(), null, 'not due again immediately');
  s.close();
  rm(dir);
});

test('secret key file is created once and reused', () => {
  const dir = tmp();
  const k1 = loadKey(dir);
  const k2 = loadKey(dir);
  assert.ok(k1.equals(k2));
  const rec = JSON.parse(fs.readFileSync(path.join(dir, 'secret.key'), 'utf8'));
  if (process.platform === 'win32') assert.equal(rec.protection, 'dpapi');
  assert.ok(!rec.key.includes(k1.toString('base64')) || rec.protection === 'file');
  const c = new Cipher(k1);
  assert.deepEqual(mapSecrets(mapSecrets({ auth: { type: 'bearer', token: 't' } }, (v) => c.encrypt(v)), (v) => c.decrypt(v)), { auth: { type: 'bearer', token: 't' } });
  rm(dir);
});

test('migration 2 upgrades an existing v1 database and run history is capped per collection', () => {
  const dir = tmp();
  const s = new Store(dir, { key });
  const wid = s.listWorkspaces()[0].id;
  // simulate a database created by the first schema
  s.db.exec("DROP TABLE runs; UPDATE meta SET value = '1' WHERE key = 'schema_version'");
  s.close();
  const s2 = new Store(dir, { key });
  assert.equal(s2.schemaVersion, 5);
  for (let i = 0; i < 55; i++) s2.addRun(wid, 'c1', { startedAt: i, requests: 1, results: [{ name: 'r' }] });
  s2.addRun(wid, 'c2', { startedAt: 1, results: [] });
  const runs = s2.runs(wid, 'c1');
  assert.equal(runs.length, 50);
  assert.equal(runs[0].startedAt, 54);
  assert.equal(runs[0].resultCount, 1);
  assert.equal(s2.run(wid, runs[0].id).results[0].name, 'r');
  s2.deleteRuns(wid, 'c1');
  assert.equal(s2.runs(wid, 'c1').length, 0);
  assert.equal(s2.runs(wid, 'c2').length, 1);
  s2.close();
  rm(dir);
});

test('organization defaults: applied under user changes, and later updates still reach untouched settings', async () => {
  const dir = tmp();
  const key = crypto.randomBytes(32);
  const orgFile = path.join(dir, 'portside-defaults.json');
  const write = (o) => fs.writeFileSync(orgFile, JSON.stringify(o));
  write({ settings: { requestTimeout: 30000, proxy: { enabled: true, url: 'http://proxy.corp:3128' }, certificates: { ca: { path: 'C:/corp/ca.pem', name: 'Corporate CA' } } }, syncServer: 'https://sync.corp' });
  let s = new Store(dir, { key });
  assert.equal(s.org.syncServer, 'https://sync.corp');
  assert.equal(s.settings.requestTimeout, 30000);
  assert.equal(s.settings.proxy.url, 'http://proxy.corp:3128');
  assert.equal(s.settings.proxy.bypass, 'localhost,127.0.0.1', 'nested values not in the file keep their built-in default');
  assert.equal(s.settings.certificates.ca.path, 'C:/corp/ca.pem');
  s.updateSettings({ requestTimeout: 5000 }); // the user changes one setting
  s.close();
  write({ settings: { requestTimeout: 60000, proxy: { enabled: true, url: 'http://proxy2.corp:3128' } } }); // IT updates the file
  s = new Store(dir, { key });
  assert.equal(s.settings.requestTimeout, 5000, "the user's own change wins");
  assert.equal(s.settings.proxy.url, 'http://proxy2.corp:3128', 'untouched settings follow the updated file');
  s.close();
  // a broken file is reported, not fatal
  fs.writeFileSync(orgFile, '{ not json');
  s = new Store(dir, { key });
  assert.match(s.org.error, /Could not read/);
  assert.equal(s.settings.requestTimeout, 5000);
  s.close();
});

test('data from before the rename (dispatch.db and its backups) is picked up under the new name', async () => {
  const dir = tmp();
  const s = new Store(dir, { key });
  const wid = s.listWorkspaces()[0].id;
  s.put(wid, 'environments', { id: 'e-old', name: 'Kept', values: [] });
  await s.backupIfDue(0);
  s.close();
  fs.renameSync(path.join(dir, 'portside.db'), path.join(dir, 'dispatch.db'));
  for (const f of fs.readdirSync(path.join(dir, 'backups'))) fs.renameSync(path.join(dir, 'backups', f), path.join(dir, 'backups', f.replace('portside-', 'dispatch-')));
  const s2 = new Store(dir, { key });
  assert.ok(s2.list(wid, 'environments').some((e) => e.name === 'Kept'));
  assert.ok(!fs.existsSync(path.join(dir, 'dispatch.db')));
  assert.equal(s2.backupInfo().length, 1);
  s2.close();
  rm(dir);
});

test('DISPATCH_* environment variables from before the rename still work', async () => {
  process.env.DISPATCH_LEGACY_CHECK = 'old';
  process.env.DISPATCH_LEGACY_BOTH = 'old';
  process.env.PORTSIDE_LEGACY_BOTH = 'new';
  await import('../shared/legacy-env.js?check');
  assert.equal(process.env.PORTSIDE_LEGACY_CHECK, 'old');
  assert.equal(process.env.PORTSIDE_LEGACY_BOTH, 'new');
  for (const k of ['DISPATCH_LEGACY_CHECK', 'DISPATCH_LEGACY_BOTH', 'PORTSIDE_LEGACY_CHECK', 'PORTSIDE_LEGACY_BOTH']) delete process.env[k];
});
