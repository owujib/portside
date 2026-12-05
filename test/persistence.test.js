// Phase 9: crash recovery, upgrade safety, records encrypted at rest, damaged rows, restore, UI state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../server/store.js';

const key = crypto.randomBytes(32);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'portside-persist-'));
const rm = (d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
const rawDb = (dir) => ['portside.db', 'portside.db-wal'].map((f) => path.join(dir, f)).filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f).toString('latin1')).join('');

test('history, saved responses and runs are encrypted as whole records', () => {
  const dir = tmp();
  const s = new Store(dir, { key });
  const wid = s.listWorkspaces()[0].id;
  s.addHistory(wid, { id: 'h1', ts: 1, method: 'GET', url: 'https://api.test/x', request: { headers: [{ key: 'Authorization', value: 'Bearer HISTORY-TOKEN' }] } });
  s.addResponse(wid, 'req1', { response: { status: 200, bodyBase64: Buffer.from('{"token":"BODY-SECRET"}').toString('base64') }, request: { headers: [['Authorization', 'Bearer SENT-HEADER']] } });
  s.addRun(wid, 'c1', { startedAt: 1, results: [{ name: 'RUN-RESULT-NAME', url: 'https://api.test/?key=RUN-SECRET' }] });
  s.close();
  const raw = rawDb(dir);
  for (const secret of ['HISTORY-TOKEN', 'SENT-HEADER', Buffer.from('{"token":"BODY-SECRET"}').toString('base64'), 'RUN-SECRET']) assert.ok(!raw.includes(secret), secret);
  const s2 = new Store(dir, { key });
  assert.equal(s2.history(wid)[0].request.headers[0].value, 'Bearer HISTORY-TOKEN');
  assert.equal(s2.responses(wid, 'req1')[0].result.request.headers[0][1], 'Bearer SENT-HEADER');
  assert.equal(s2.run(wid, s2.runs(wid, 'c1')[0].id).results[0].name, 'RUN-RESULT-NAME');
  s2.close();
  rm(dir);
});

test('upgrading an older database keeps a backup and re-encrypts existing rows', () => {
  const dir = tmp();
  const s = new Store(dir, { key });
  const wid = s.listWorkspaces()[0].id;
  // pretend this is a schema-2 database with a plain JSON history row
  s.db.exec("UPDATE meta SET value = '2' WHERE key = 'schema_version'");
  s.db.prepare('INSERT INTO history (id, wid, ts, data) VALUES (?, ?, ?, ?)').run('old', wid, 5, JSON.stringify({ id: 'old', ts: 5, url: 'https://legacy.test/?k=OLD-PLAIN' }));
  s.close();
  const s2 = new Store(dir, { key });
  assert.equal(s2.schemaVersion, 5);
  assert.ok(s2.backupInfo().some((b) => b.kind === 'pre-v5'), 'backup taken before upgrading');
  assert.equal(s2.history(wid).find((h) => h.id === 'old').url, 'https://legacy.test/?k=OLD-PLAIN');
  s2.close();
  assert.ok(!rawDb(dir).includes('OLD-PLAIN'));
  rm(dir);
});

test('a damaged database is set aside and the newest healthy backup is restored and reported', () => {
  const dir = tmp();
  const s = new Store(dir, { key });
  const wid = s.listWorkspaces()[0].id;
  s.put(wid, 'collections', { id: 'keep', name: 'Saved before the crash', items: [] });
  s.backupNow('manual');
  s.close();
  // overwrite the middle of the file: header intact, pages garbage
  const f = path.join(dir, 'portside.db');
  const buf = fs.readFileSync(f);
  crypto.randomFillSync(buf, 4096, Math.min(buf.length - 4096, 16384));
  fs.writeFileSync(f, buf);
  for (const ext of ['-wal', '-shm']) fs.rmSync(f + ext, { force: true });
  const s2 = new Store(dir, { key });
  assert.equal(s2.get(wid, 'collections', 'keep').name, 'Saved before the crash');
  const st = s2.storageStatus();
  assert.ok(st.recovery?.restoredFrom, 'recovery is reported');
  assert.ok(fs.existsSync(path.join(dir, st.recovery.movedTo)), 'damaged file kept for inspection');
  s2.close();
  rm(dir);
});

test('one damaged document is skipped and reported instead of breaking the workspace', () => {
  const dir = tmp();
  const s = new Store(dir, { key });
  const wid = s.listWorkspaces()[0].id;
  s.put(wid, 'collections', { id: 'good', name: 'Good', items: [] });
  s.put(wid, 'collections', { id: 'bad', name: 'Bad', items: [] });
  s.db.prepare("UPDATE documents SET data = '{not json' WHERE id = 'bad'").run();
  s.cache.clear();
  const cols = s.list(wid, 'collections');
  assert.deepEqual(cols.map((c) => c.id), ['good']);
  assert.equal(s.storageStatus().problems[0].id, 'bad');
  assert.equal(s.db.prepare("SELECT data FROM documents WHERE id = 'bad'").get().data, '{not json', 'damaged row is left as it was');
  s.close();
  rm(dir);
});

test('restoring a backup swaps the data and keeps the current data as a backup', () => {
  const dir = tmp();
  const s = new Store(dir, { key });
  const wid = s.listWorkspaces()[0].id;
  s.put(wid, 'collections', { id: 'v1', name: 'Version one', items: [] });
  const file = path.basename(s.backupNow('manual'));
  s.put(wid, 'collections', { id: 'v1', name: 'Version two', items: [] });
  const out = s.restoreBackup(file);
  assert.equal(s.get(wid, 'collections', 'v1').name, 'Version one');
  assert.ok(s.backupInfo().some((b) => b.file === out.previousDataSavedAs && b.kind === 'before-restore'));
  // a damaged backup is refused
  const bad = path.join(dir, 'backups', 'portside-1-broken.db');
  fs.writeFileSync(bad, 'not a database');
  assert.throws(() => s.restoreBackup('portside-1-broken.db'));
  assert.equal(s.get(wid, 'collections', 'v1').name, 'Version one');
  s.close();
  rm(dir);
});

test('UI state is merged by timestamp and stored encrypted', () => {
  const dir = tmp();
  const s = new Store(dir, { key });
  s.setUiState({ set: { theme: { v: 'light', t: 10 }, 'tabs:w': { v: { tabs: [{ draft: { url: 'https://x.test/?k=DRAFT-SECRET' } }] }, t: 10 } } });
  s.setUiState({ set: { theme: { v: 'dark', t: 5 } } }); // older change does not win
  assert.equal(s.uiState().theme.v, 'light');
  s.setUiState({ remove: ['theme'] });
  assert.equal(s.uiState().theme, undefined);
  s.close();
  assert.ok(!rawDb(dir).includes('DRAFT-SECRET'));
  rm(dir);
});

test('backups keep a bounded number of copies', () => {
  const dir = tmp();
  const s = new Store(dir, { key });
  for (let i = 0; i < 13; i++) s.backupNow('manual');
  assert.ok(s.backupInfo().filter((b) => b.kind === 'manual').length <= 10);
  const probe = new DatabaseSync(path.join(dir, 'backups', s.backupInfo()[0].file), { readOnly: true });
  assert.equal(Object.values(probe.prepare('PRAGMA quick_check').get())[0], 'ok');
  probe.close();
  s.close();
  rm(dir);
});
