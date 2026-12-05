// Local-first persistence: one SQLite database (Node's built-in node:sqlite) under DATA_DIR.
// - WAL journal + synchronous=FULL: a crash mid-write never leaves a half-written document.
// - Every multi-row change runs in a single transaction.
// - Schema versioned with ordered migrations (meta.schema_version).
// - Secrets (auth credentials, variables of type "secret") are encrypted at rest (see secrets.js).
// - Each workspace's rows are keyed by workspace id; nothing is shared across workspaces except app settings.
// - A `changes` log records every document write/delete (used by the optional sync add-on).
// Legacy JSON data (v0.1/v0.2) is imported automatically on first start and kept as a backup folder.
import { loadOrgDefaults, mergeDefaults } from './org-defaults.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync, backup } from 'node:sqlite';
import { CookieJar } from 'tough-cookie';
import { uid, newEnvironment } from '../shared/model.js';
import { Cipher, loadKey, mapSecrets } from './secrets.js';

export const DATA_DIR = path.resolve(process.env.PORTSIDE_DATA || 'data');
export const KINDS = ['collections', 'environments', 'mocks', 'monitors', 'reviews']; // reviews: change requests (shared/review.js)
const HISTORY_CAP = 1000;
const RESPONSE_CAP = 10;
const RUNS_CAP = 50;
const BACKUPS_KEPT = 5;

const defaultSettings = () => ({
  requestTimeout: 0,
  maxResponseSize: 50, // MB
  followRedirects: true,
  verifySSL: true,
  sendNoCacheHeader: true,
  autoUserAgent: true,
  proxy: { enabled: false, url: '', bypass: 'localhost,127.0.0.1', auth: { username: '', password: '' } },
  certificates: { ca: null, clients: [] }, // clients: [{host, cert:{fileId}, key:{fileId}, pfx:{fileId}, passphrase}]
  historyEnabled: true,
  persistVariables: false, // copy script-set current values into initial values
  vaultInScripts: false, // pm.vault in scripts (off by default, like Postman)
});

// Ordered schema migrations. Never edit a shipped migration; append a new one.
const MIGRATIONS = [
  // 1: initial schema
  `CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL);
   CREATE TABLE documents (
     wid TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
     kind TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL,
     data TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, updated INTEGER NOT NULL,
     PRIMARY KEY (wid, kind, id));
   CREATE TABLE workspace_state (wid TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE, globals TEXT NOT NULL, extra TEXT NOT NULL DEFAULT '{}');
   CREATE TABLE history (id TEXT PRIMARY KEY, wid TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, ts INTEGER NOT NULL, data TEXT NOT NULL);
   CREATE INDEX history_wid_ts ON history (wid, ts DESC);
   CREATE TABLE responses (id TEXT PRIMARY KEY, wid TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, req_id TEXT NOT NULL, ts INTEGER NOT NULL, data TEXT NOT NULL);
   CREATE INDEX responses_req ON responses (wid, req_id, ts DESC);
   CREATE TABLE cookies (wid TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE, data TEXT NOT NULL);
   CREATE TABLE settings (key TEXT PRIMARY KEY, data TEXT NOT NULL);
   CREATE TABLE files (id TEXT PRIMARY KEY, name TEXT NOT NULL, size INTEGER NOT NULL, content_type TEXT NOT NULL, created INTEGER NOT NULL);
   CREATE TABLE changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, wid TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, op TEXT NOT NULL, rev INTEGER NOT NULL, ts INTEGER NOT NULL);
   CREATE INDEX changes_wid ON changes (wid, seq);`,
  // 2: collection run history (Runs tab)
  `CREATE TABLE runs (id TEXT PRIMARY KEY, wid TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, collection_id TEXT NOT NULL, ts INTEGER NOT NULL, data TEXT NOT NULL);
   CREATE INDEX runs_col ON runs (wid, collection_id, ts DESC);`,
  // 3: history, saved responses and run results are encrypted as whole records (they hold sent
  //    Authorization headers and response bodies, not just fields marked secret)
  (store) => {
    for (const table of ['history', 'responses', 'runs']) {
      const upd = store.db.prepare(`UPDATE ${table} SET data = ? WHERE id = ?`);
      for (const r of store.db.prepare(`SELECT id, data FROM ${table}`).all()) if (!r.data.startsWith(RECORD_PREFIX)) upd.run(store.encRecord(store.dec(r.data)), r.id);
    }
  },
  // 4: orphaned change-log rows from deleted workspaces
  `DELETE FROM changes WHERE wid NOT IN (SELECT id FROM workspaces);`,
  // 5: optional sync (server/sync): which workspaces are linked to a sync server, and the last synced
  //    copy of each document (the base for three-way merges). Both encrypted as whole records.
  `CREATE TABLE IF NOT EXISTS sync_links (wid TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE, data TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS sync_base (wid TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, kind TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, data TEXT, PRIMARY KEY (wid, kind, id));
   CREATE TABLE IF NOT EXISTS sync_log (id INTEGER PRIMARY KEY AUTOINCREMENT, wid TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, ts INTEGER NOT NULL, data TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS sync_log_wid ON sync_log (wid, id DESC);`,
];
const RECORD_PREFIX = 'enc:v1:';

/** Data written before the rename to Portside: dispatch.db (+ WAL files) and dispatch-<ts>.db backups get the new names. */
function renameLegacyDb(dir, dbFile) {
  const old = path.join(dir, 'dispatch.db');
  if (fs.existsSync(old) && !fs.existsSync(dbFile)) {
    for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(old + ext)) fs.renameSync(old + ext, dbFile + ext);
  }
  const b = path.join(dir, 'backups');
  if (fs.existsSync(b)) for (const f of fs.readdirSync(b)) if (/^dispatch-\d+(-[\w-]+)?\.db$/.test(f)) fs.renameSync(path.join(b, f), path.join(b, f.replace(/^dispatch-/, 'portside-')));
}

export class Store {
  constructor(dir = DATA_DIR, { key } = {}) {
    this.dir = dir;
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
    this.dbFile = path.join(dir, 'portside.db');
    renameLegacyDb(dir, this.dbFile);
    const fresh = !fs.existsSync(this.dbFile);
    this.cipher = new Cipher(key || loadKey(dir));
    this.cache = new Map(); // wid -> in-memory workspace state (plaintext)
    this.written = new Map(); // `${wid}|${kind}|${id}` -> last JSON written (skip no-op writes)
    this.jars = new Map();
    this.org = loadOrgDefaults(dir);
    this.db = this.open();
    try {
      this.migrate();
      if (fresh) this.importLegacyJson();
      if (!this.listWorkspaces().length) this.createWorkspace('My Workspace');
    } catch (e) {
      this.close();
      throw e;
    }
    this.loadSettings();
  }

  open() {
    let db;
    try {
      db = new DatabaseSync(this.dbFile);
      const ok = db.prepare('PRAGMA quick_check').get();
      if (ok && Object.values(ok)[0] !== 'ok') throw new Error('integrity check failed: ' + Object.values(ok)[0]);
    } catch (e) {
      // Corrupt database: keep it for inspection and restore the newest automatic backup if there is one.
      try {
        db?.close();
      } catch {}
      const aside = `${this.dbFile}.corrupt-${Date.now()}`;
      console.error(`Database problem (${e.message}); moved to ${aside}`);
      for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(this.dbFile + ext)) fs.renameSync(this.dbFile + ext, aside + ext);
      // newest backup that itself passes the integrity check
      let restored = null;
      for (const b of this.backups()) {
        try {
          const probe = new DatabaseSync(b, { readOnly: true });
          const r = probe.prepare('PRAGMA quick_check').get();
          probe.close();
          if (Object.values(r)[0] !== 'ok') continue;
          fs.copyFileSync(b, this.dbFile);
          restored = b;
          break;
        } catch {}
      }
      if (restored) console.error(`Restored ${restored}`);
      this.recovery = { at: Date.now(), reason: e.message, movedTo: path.basename(aside), restoredFrom: restored ? path.basename(restored) : null };
      db = new DatabaseSync(this.dbFile);
    }
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    return db;
  }

  migrate() {
    this.db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
    const current = row ? Number(row.value) : 0;
    if (current > MIGRATIONS.length) throw new Error(`This data was written by a newer Portside (schema ${current}); please update Portside.`);
    if (current > 0 && current < MIGRATIONS.length) this.backupNow(`pre-v${MIGRATIONS.length}`); // keep the old data before upgrading
    for (let v = current; v < MIGRATIONS.length; v++) {
      this.tx(() => {
        const m = MIGRATIONS[v];
        if (typeof m === 'function') m(this);
        else this.db.exec(m);
        this.db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(v + 1));
      });
    }
  }

  get schemaVersion() {
    return Number(this.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value || 0);
  }

  /** Runs fn inside a transaction (nested calls join the outer one). */
  tx(fn) {
    if (this.inTx) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.inTx = true;
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      try {
        this.db.exec('ROLLBACK');
      } catch {}
      throw e;
    } finally {
      this.inTx = false;
    }
  }

  close() {
    try {
      this.db.close();
    } catch {}
  }

  // ---- automatic backups (data/backups/portside-<ts>.db) ----
  backups() {
    const d = path.join(this.dir, 'backups');
    if (!fs.existsSync(d)) return [];
    return fs
      .readdirSync(d)
      .filter((f) => /^portside-\d+(-[\w-]+)?\.db$/.test(f))
      .sort()
      .reverse()
      .map((f) => path.join(d, f));
  }
  /** Consistent copy of the database right now (VACUUM INTO). label: e.g. "manual", "pre-v4". */
  backupNow(label = 'manual') {
    const d = path.join(this.dir, 'backups');
    fs.mkdirSync(d, { recursive: true });
    const target = path.join(d, `portside-${Date.now()}-${String(label).replace(/[^\w-]/g, '')}.db`);
    this.db.prepare('VACUUM INTO ?').run(target);
    this.pruneBackups();
    return target;
  }
  pruneBackups() {
    // keep the newest BACKUPS_KEPT automatic backups; manual and pre-upgrade copies are kept 10 deep
    const all = this.backups();
    const auto = all.filter((f) => /portside-\d+\.db$/.test(f));
    const labelled = all.filter((f) => !/portside-\d+\.db$/.test(f));
    for (const old of [...auto.slice(BACKUPS_KEPT), ...labelled.slice(10)]) fs.rmSync(old, { force: true });
  }
  backupInfo() {
    return this.backups().map((f) => {
      const m = path.basename(f).match(/^portside-(\d+)(?:-([\w-]+))?\.db$/);
      return { file: path.basename(f), ts: Number(m[1]), kind: m[2] || 'automatic', size: fs.statSync(f).size };
    });
  }
  async backupIfDue(maxAgeMs = 24 * 3600 * 1000) {
    const last = this.backups().find((f) => /portside-\d+\.db$/.test(f));
    const ts = last ? Number(path.basename(last).match(/\d+/)[0]) : 0;
    if (Date.now() - ts < maxAgeMs) return null;
    const d = path.join(this.dir, 'backups');
    fs.mkdirSync(d, { recursive: true });
    const target = path.join(d, `portside-${Date.now()}.db`);
    await backup(this.db, target);
    this.pruneBackups();
    return target;
  }

  // ---- whole-record encryption (history, responses, runs) ----
  encRecord(obj) {
    return this.cipher.encrypt(obj);
  }
  decRecord(text) {
    if (typeof text === 'string' && text.startsWith(RECORD_PREFIX)) {
      const v = this.cipher.decrypt(text);
      if (v === '') throw new Error('record could not be decrypted (wrong key or damaged)');
      return v;
    }
    return this.dec(text); // rows written before migration 3
  }
  /** Decodes rows one by one; a damaged row is reported and skipped instead of failing the whole list. */
  decRows(rows, what, decode = (d) => this.decRecord(d)) {
    const out = [];
    for (const r of rows) {
      try {
        out.push(decode(r.data));
      } catch (e) {
        this.reportProblem(what, r.id, e);
      }
    }
    return out;
  }
  reportProblem(what, id, e) {
    this.problems ||= [];
    if (!this.problems.some((p) => p.what === what && p.id === id)) this.problems.push({ what, id, error: e.message, at: Date.now() });
    console.error(`Skipped damaged ${what} ${id}: ${e.message}`);
  }

  // ---- (de)serialisation with secret encryption ----
  enc(obj) {
    return JSON.stringify(mapSecrets(obj, (v) => this.cipher.encrypt(v)));
  }
  dec(text) {
    return mapSecrets(JSON.parse(text), (v) => this.cipher.decrypt(v));
  }

  // ---- workspaces ----
  listWorkspaces() {
    return this.db.prepare('SELECT id, name FROM workspaces ORDER BY position, created').all().map((r) => ({ id: r.id, name: r.name }));
  }
  createWorkspace(name, id = uid(), { seed = true } = {}) {
    const now = Date.now();
    const pos = this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM workspaces').get().p;
    this.tx(() => {
      this.db.prepare('INSERT INTO workspaces (id, name, position, created, updated) VALUES (?, ?, ?, ?, ?)').run(id, name || 'Workspace', pos, now, now);
      this.db.prepare('INSERT INTO workspace_state (wid, globals, extra) VALUES (?, ?, ?)').run(id, JSON.stringify({ values: [] }), seed ? '{}' : '{"seeded":true}');
    });
    return { id, name: name || 'Workspace' };
  }
  renameWorkspace(id, name) {
    this.db.prepare('UPDATE workspaces SET name = ?, updated = ? WHERE id = ?').run(name, Date.now(), id);
    return this.listWorkspaces().find((w) => w.id === id);
  }
  deleteWorkspace(id) {
    if (this.listWorkspaces().length <= 1) throw new Error('Cannot delete the last workspace');
    this.tx(() => {
      this.db.prepare('DELETE FROM workspaces WHERE id = ?').run(id);
      this.db.prepare('DELETE FROM changes WHERE wid = ?').run(id);
    });
    this.cache.delete(id);
    this.jars.delete(id);
  }
  hasWorkspace(id) {
    return !!this.db.prepare('SELECT 1 FROM workspaces WHERE id = ?').get(id);
  }

  /** In-memory state of a workspace. Mutate it and call saveWs(), or use put/remove. */
  ws(wid) {
    if (!this.hasWorkspace(wid)) throw Object.assign(new Error('Workspace not found'), { status: 404 });
    if (!this.cache.has(wid)) {
      const st = {};
      for (const k of KINDS) st[k] = [];
      for (const r of this.db.prepare('SELECT kind, id, data FROM documents WHERE wid = ? ORDER BY position').all(wid)) {
        if (!st[r.kind]) continue;
        try {
          st[r.kind].push(this.dec(r.data));
        } catch (e) {
          // left untouched in the database (not overwritten or deleted) so it can be recovered from a backup
          this.reportProblem(`${r.kind.replace(/s$/, '')}`, r.id, e);
          continue;
        }
        this.written.set(`${wid}|${r.kind}|${r.id}`, r.data);
      }
      const s = this.db.prepare('SELECT globals, extra FROM workspace_state WHERE wid = ?').get(wid);
      st.globals = s ? this.dec(s.globals) : { values: [] };
      const extra = s ? JSON.parse(s.extra) : {};
      if (!st.environments.length && !extra.seeded) {
        const env = newEnvironment('Local', [{ id: uid(), key: 'baseUrl', value: 'http://localhost:4000', enabled: true, type: 'default' }]);
        st.environments.push(env);
        this.tx(() => {
          this.writeDoc(wid, 'environments', env, 0);
          this.db.prepare("UPDATE workspace_state SET extra = json_set(extra, '$.seeded', json('true')) WHERE wid = ?").run(wid);
        });
      }
      this.cache.set(wid, st);
    }
    return this.cache.get(wid);
  }

  writeDoc(wid, kind, obj, position) {
    const data = this.enc(obj);
    const key = `${wid}|${kind}|${obj.id}`;
    const now = Date.now();
    const prev = this.written.get(key);
    if (prev === data) {
      this.db.prepare('UPDATE documents SET position = ? WHERE wid = ? AND kind = ? AND id = ? AND position != ?').run(position, wid, kind, obj.id, position);
      return;
    }
    const row = this.db
      .prepare(
        `INSERT INTO documents (wid, kind, id, position, data, rev, updated) VALUES (?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(wid, kind, id) DO UPDATE SET data = excluded.data, position = excluded.position, rev = rev + 1, updated = excluded.updated
         RETURNING rev`
      )
      .get(wid, kind, obj.id, position, data, now);
    this.db.prepare('INSERT INTO changes (wid, kind, id, op, rev, ts) VALUES (?, ?, ?, ?, ?, ?)').run(wid, kind, obj.id, 'put', row.rev, now);
    this.written.set(key, data);
  }

  /** Persists the whole in-memory workspace (only rows that changed are written), atomically. */
  saveWs(wid) {
    const st = this.ws(wid);
    this.tx(() => {
      for (const kind of KINDS) {
        const ids = new Set();
        st[kind].forEach((obj, i) => {
          ids.add(obj.id);
          this.writeDoc(wid, kind, obj, i);
        });
        for (const r of this.db.prepare('SELECT id FROM documents WHERE wid = ? AND kind = ?').all(wid, kind)) if (!ids.has(r.id)) this.deleteDoc(wid, kind, r.id);
      }
      this.db.prepare('UPDATE workspace_state SET globals = ? WHERE wid = ?').run(this.enc(st.globals), wid);
    });
  }

  deleteDoc(wid, kind, id) {
    const r = this.db.prepare('DELETE FROM documents WHERE wid = ? AND kind = ? AND id = ? RETURNING rev').get(wid, kind, id);
    if (r) this.db.prepare('INSERT INTO changes (wid, kind, id, op, rev, ts) VALUES (?, ?, ?, ?, ?, ?)').run(wid, kind, id, 'delete', r.rev + 1, Date.now());
    this.written.delete(`${wid}|${kind}|${id}`);
  }

  list(wid, kind) {
    return this.ws(wid)[kind];
  }
  get(wid, kind, id) {
    return this.ws(wid)[kind]?.find((x) => x.id === id) || null;
  }
  put(wid, kind, obj) {
    if (!KINDS.includes(kind)) throw new Error('bad kind');
    const arr = this.ws(wid)[kind];
    let i = arr.findIndex((x) => x.id === obj.id);
    if (i >= 0) arr[i] = obj;
    else i = arr.push(obj) - 1;
    this.tx(() => this.writeDoc(wid, kind, obj, i));
    return obj;
  }
  remove(wid, kind, id) {
    const st = this.ws(wid);
    st[kind] = st[kind].filter((x) => x.id !== id);
    this.tx(() => this.deleteDoc(wid, kind, id));
  }
  reorder(wid, kind, ids) {
    const st = this.ws(wid);
    const map = new Map(st[kind].map((x) => [x.id, x]));
    const out = ids.map((id) => map.get(id)).filter(Boolean);
    for (const x of st[kind]) if (!ids.includes(x.id)) out.push(x);
    st[kind] = out;
    this.tx(() => out.forEach((obj, i) => this.writeDoc(wid, kind, obj, i)));
  }
  setGlobals(wid, values) {
    const st = this.ws(wid);
    st.globals = { values };
    this.db.prepare('UPDATE workspace_state SET globals = ? WHERE wid = ?').run(this.enc(st.globals), wid);
  }

  // ---- sync add-on state (see server/sync/engine.js) ----
  syncLink(wid) {
    const r = this.db.prepare('SELECT data FROM sync_links WHERE wid = ?').get(wid);
    return r ? this.decRecord(r.data) : null;
  }
  syncLinks() {
    return this.db.prepare('SELECT wid, data FROM sync_links').all().map((r) => ({ wid: r.wid, ...this.decRecord(r.data) }));
  }
  setSyncLink(wid, link) {
    if (!link) {
      this.tx(() => {
        this.db.prepare('DELETE FROM sync_links WHERE wid = ?').run(wid);
        this.db.prepare('DELETE FROM sync_base WHERE wid = ?').run(wid);
      });
      return;
    }
    this.db.prepare('INSERT INTO sync_links (wid, data) VALUES (?, ?) ON CONFLICT(wid) DO UPDATE SET data = excluded.data').run(wid, this.encRecord(link));
  }
  syncBase(wid, kind, id) {
    const r = this.db.prepare('SELECT rev, deleted, data FROM sync_base WHERE wid = ? AND kind = ? AND id = ?').get(wid, kind, id);
    return r ? { rev: r.rev, deleted: !!r.deleted, data: r.data ? this.decRecord(r.data) : null } : null;
  }
  syncBases(wid) {
    return this.db.prepare('SELECT kind, id, rev, deleted, data FROM sync_base WHERE wid = ?').all(wid).map((r) => ({ kind: r.kind, id: r.id, rev: r.rev, deleted: !!r.deleted, data: r.data ? this.decRecord(r.data) : null }));
  }
  setSyncBase(wid, kind, id, { rev, deleted = false, data = null }) {
    this.db
      .prepare('INSERT INTO sync_base (wid, kind, id, rev, deleted, data) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(wid, kind, id) DO UPDATE SET rev = excluded.rev, deleted = excluded.deleted, data = excluded.data')
      .run(wid, kind, id, rev, deleted ? 1 : 0, deleted || data == null ? null : this.encRecord(data));
  }
  clearSyncBase(wid) {
    this.db.prepare('DELETE FROM sync_base WHERE wid = ?').run(wid);
  }
  deleteSyncBase(wid, kind, id) {
    this.db.prepare('DELETE FROM sync_base WHERE wid = ? AND kind = ? AND id = ?').run(wid, kind, id);
  }
  addSyncLog(wid, entry) {
    this.db.prepare('INSERT INTO sync_log (wid, ts, data) VALUES (?, ?, ?)').run(wid, entry.ts || Date.now(), this.encRecord(entry));
    this.db.prepare('DELETE FROM sync_log WHERE wid = ? AND id NOT IN (SELECT id FROM sync_log WHERE wid = ? ORDER BY id DESC LIMIT 100)').run(wid, wid);
  }
  syncLog(wid, limit = 30) {
    return this.decRows(this.db.prepare('SELECT id, data FROM sync_log WHERE wid = ? ORDER BY id DESC LIMIT ?').all(wid, limit), 'sync log entry');
  }
  /** Highest change-log sequence number of a workspace (local edits since the last sync). */
  lastChangeSeq(wid) {
    return this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM changes WHERE wid = ?').get(wid).s;
  }

  /** Changes since a sequence number (for sync). */
  changesSince(wid, seq = 0) {
    return this.db.prepare('SELECT seq, kind, id, op, rev, ts FROM changes WHERE wid = ? AND seq > ? ORDER BY seq').all(wid, seq);
  }

  // ---- history ----
  history(wid) {
    this.ws(wid);
    return this.decRows(this.db.prepare('SELECT id, data FROM history WHERE wid = ? ORDER BY ts DESC LIMIT ?').all(wid, HISTORY_CAP), 'history entry');
  }
  addHistory(wid, entry) {
    if (!this.settings.historyEnabled) return;
    this.tx(() => {
      this.db.prepare('INSERT OR REPLACE INTO history (id, wid, ts, data) VALUES (?, ?, ?, ?)').run(entry.id, wid, entry.ts, this.encRecord(entry));
      this.db
        .prepare('DELETE FROM history WHERE wid = ? AND id NOT IN (SELECT id FROM history WHERE wid = ? ORDER BY ts DESC LIMIT ?)')
        .run(wid, wid, HISTORY_CAP);
    });
  }
  deleteHistoryIds(wid, ids) {
    this.tx(() => {
      const st = this.db.prepare('DELETE FROM history WHERE wid = ? AND id = ?');
      for (const id of ids) st.run(wid, String(id));
    });
  }
  deleteHistory(wid, id) {
    if (id) this.db.prepare('DELETE FROM history WHERE wid = ? AND id = ?').run(wid, id);
    else this.db.prepare('DELETE FROM history WHERE wid = ?').run(wid);
  }

  // ---- per-request response history ----
  validReqId(reqId) {
    return typeof reqId === 'string' && /^[\w-]{1,100}$/.test(reqId);
  }
  responses(wid, reqId) {
    if (!this.validReqId(reqId)) return [];
    return this.db
      .prepare('SELECT id, data FROM responses WHERE wid = ? AND req_id = ? ORDER BY ts DESC LIMIT ?')
      .all(wid, reqId, RESPONSE_CAP)
      .reduce((acc, r) => acc.concat(this.decRows([r], 'saved response')), []);
  }
  addResponse(wid, reqId, result) {
    if (!this.validReqId(reqId) || (!result.response && !result.error)) return null;
    const MAX = 2 * 1024 * 1024;
    const r = structuredClone(result);
    if (r.response?.bodyBase64?.length > MAX) {
      r.response.bodyBase64 = r.response.bodyBase64.slice(0, MAX - (MAX % 4));
      r.response.truncated = true;
    }
    const entry = { id: uid(), ts: Date.now(), result: r };
    this.tx(() => {
      this.db.prepare('INSERT INTO responses (id, wid, req_id, ts, data) VALUES (?, ?, ?, ?, ?)').run(entry.id, wid, reqId, entry.ts, this.encRecord(entry));
      this.db
        .prepare('DELETE FROM responses WHERE wid = ? AND req_id = ? AND id NOT IN (SELECT id FROM responses WHERE wid = ? AND req_id = ? ORDER BY ts DESC LIMIT ?)')
        .run(wid, reqId, wid, reqId, RESPONSE_CAP);
    });
    return entry;
  }
  clearResponses(wid, reqId) {
    if (this.validReqId(reqId)) this.db.prepare('DELETE FROM responses WHERE wid = ? AND req_id = ?').run(wid, reqId);
  }

  // ---- collection runs ----
  addRun(wid, collectionId, summary) {
    const id = uid();
    const run = { id, collectionId, ...summary };
    this.tx(() => {
      this.db.prepare('INSERT INTO runs (id, wid, collection_id, ts, data) VALUES (?, ?, ?, ?, ?)').run(id, wid, collectionId, summary.startedAt ?? Date.now(), this.encRecord(run));
      this.db
        .prepare('DELETE FROM runs WHERE wid = ? AND collection_id = ? AND id NOT IN (SELECT id FROM runs WHERE wid = ? AND collection_id = ? ORDER BY ts DESC LIMIT ?)')
        .run(wid, collectionId, wid, collectionId, RUNS_CAP);
    });
    return run;
  }
  runs(wid, collectionId) {
    return this.decRows(this.db.prepare('SELECT id, data FROM runs WHERE wid = ? AND collection_id = ? ORDER BY ts DESC').all(wid, collectionId), 'run').map(({ results, ...rest }) => ({ ...rest, resultCount: results?.length || 0 }));
  }
  run(wid, id) {
    const r = this.db.prepare('SELECT id, data FROM runs WHERE wid = ? AND id = ?').get(wid, id);
    return r ? (this.decRows([r], 'run')[0] ?? null) : null;
  }
  deleteRuns(wid, collectionId, id) {
    if (id) this.db.prepare('DELETE FROM runs WHERE wid = ? AND id = ?').run(wid, id);
    else this.db.prepare('DELETE FROM runs WHERE wid = ? AND collection_id = ?').run(wid, collectionId);
  }

  // ---- cookies ----
  jar(wid) {
    if (!this.jars.has(wid)) {
      const row = this.db.prepare('SELECT data FROM cookies WHERE wid = ?').get(wid);
      let jar;
      try {
        jar = row ? CookieJar.deserializeSync(JSON.parse(this.cipher.decrypt(row.data))) : new CookieJar();
      } catch {
        jar = new CookieJar();
      }
      this.jars.set(wid, jar);
    }
    return this.jars.get(wid);
  }
  saveJar(wid) {
    if (!this.hasWorkspace(wid)) return;
    const data = this.cipher.encrypt(JSON.stringify(this.jar(wid).serializeSync()));
    this.db.prepare('INSERT INTO cookies (wid, data) VALUES (?, ?) ON CONFLICT(wid) DO UPDATE SET data = excluded.data').run(wid, data);
  }

  // ---- vault: secrets for {{vault:name}} and pm.vault, encrypted as one blob, shared by all workspaces ----
  vault() {
    const rec = this.readSetting('vault');
    const list = rec?.data ? this.cipher.decrypt(rec.data) : [];
    return Array.isArray(list) ? list : [];
  }
  setVault(list) {
    const clean = (Array.isArray(list) ? list : [])
      .filter((x) => x && typeof x.key === 'string' && x.key.trim())
      .map((x) => ({ id: x.id || crypto.randomUUID(), key: x.key.trim(), value: String(x.value ?? ''), allowedDomains: String(x.allowedDomains ?? ''), enabled: x.enabled !== false }));
    this.writeSetting('vault', { data: this.cipher.encrypt(clean) });
    return clean;
  }

  // ---- UI state (open tabs with unsaved drafts, layout, preferences), encrypted ----
  // Stored here rather than only in the browser: the desktop app's port (and so the page origin and its
  // localStorage) can change between launches. Values are { v, t } with t = time of the change.
  uiState() {
    const rec = this.readSetting('ui');
    const v = rec?.data ? this.cipher.decrypt(rec.data) : {};
    return v && typeof v === 'object' ? v : {};
  }
  setUiState({ set = {}, remove = [] } = {}) {
    const cur = this.uiState();
    for (const [k, val] of Object.entries(set)) if (!cur[k] || !(cur[k].t > val?.t)) cur[k] = { v: val?.v ?? null, t: Number(val?.t) || Date.now() };
    for (const k of remove) delete cur[k];
    this.writeSetting('ui', { data: this.cipher.encrypt(cur) });
    return Object.keys(cur).length;
  }

  // ---- storage status, restore, old v1 data ----
  legacyFolders() {
    return fs
      .readdirSync(this.dir)
      .filter((f) => /^legacy-json-\d+$/.test(f))
      .map((f) => ({ name: f, ts: Number(f.slice(12)) }));
  }
  deleteLegacy(name) {
    if (!/^legacy-json-\d+$/.test(name)) throw Object.assign(new Error('Not a legacy data folder'), { status: 400 });
    fs.rmSync(path.join(this.dir, name), { recursive: true, force: true });
  }
  storageStatus() {
    const size = (f) => (fs.existsSync(f) ? fs.statSync(f).size : 0);
    return {
      dir: this.dir,
      schemaVersion: this.schemaVersion,
      databaseBytes: size(this.dbFile) + size(this.dbFile + '-wal'),
      encryption: (() => {
        if (process.env.PORTSIDE_SECRET_KEY) return 'key from PORTSIDE_SECRET_KEY';
        try {
          const p = JSON.parse(fs.readFileSync(path.join(this.dir, 'secret.key'), 'utf8')).protection;
          return p === 'dpapi' ? 'AES-256-GCM, key protected by Windows (DPAPI)' : 'AES-256-GCM, key in a file readable only by you';
        } catch {
          return 'AES-256-GCM';
        }
      })(),
      backups: this.backupInfo(),
      recovery: this.recovery || null,
      problems: this.problems || [],
      legacy: this.legacyFolders(),
    };
  }
  /** Replaces the live database with a backup (after checking it), keeping a copy of the current data first. */
  restoreBackup(file) {
    const src = this.backups().find((f) => path.basename(f) === file);
    if (!src) throw Object.assign(new Error('Backup not found'), { status: 404 });
    const probe = new DatabaseSync(src, { readOnly: true });
    let ok;
    try {
      ok = Object.values(probe.prepare('PRAGMA quick_check').get())[0];
      const v = Number(probe.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value || 0);
      if (v > MIGRATIONS.length) throw Object.assign(new Error('That backup was made by a newer Portside'), { status: 400 });
    } finally {
      probe.close();
    }
    if (ok !== 'ok') throw Object.assign(new Error('That backup is damaged: ' + ok), { status: 400 });
    const keep = this.backupNow('before-restore');
    this.db.close();
    for (const ext of ['-wal', '-shm']) fs.rmSync(this.dbFile + ext, { force: true });
    fs.copyFileSync(src, this.dbFile);
    this.db = this.open();
    this.migrate();
    this.cache.clear();
    this.written.clear();
    this.jars.clear();
    this.problems = [];
    this.loadSettings();
    return { restored: file, previousDataSavedAs: path.basename(keep) };
  }

  // ---- settings ----
  readSetting(key) {
    const r = this.db.prepare('SELECT data FROM settings WHERE key = ?').get(key);
    return r ? this.dec(r.data) : null;
  }
  writeSetting(key, value) {
    this.db.prepare('INSERT INTO settings (key, data) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data').run(key, this.enc(value));
  }
  /** Built-in defaults, then the organization defaults file, then this user's own changes. */
  baseSettings() {
    return mergeDefaults(defaultSettings(), this.org?.settings);
  }
  loadSettings() {
    let own = this.readSetting('app') || {};
    if (!own._v) {
      // settings saved before v2.0.0 held every value: keep only those the user actually changed
      const builtIn = defaultSettings();
      own = Object.fromEntries(Object.entries(own).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(builtIn[k])));
    }
    delete own._v;
    this.settings = { ...this.baseSettings(), ...own };
  }
  updateSettings(patch) {
    this.settings = { ...this.settings, ...patch };
    // store only what differs from the defaults, so later changes to the organization defaults still apply
    const base = this.baseSettings();
    const own = Object.fromEntries(Object.entries(this.settings).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(base[k])));
    this.writeSetting('app', { ...own, _v: 2 });
    return this.settings;
  }

  // ---- uploaded files (form-data files, binary bodies, certificates): bytes on disk, metadata in the DB ----
  saveFile(name, buffer, contentType) {
    const id = uid();
    const tmp = path.join(this.dir, 'files', id + '.tmp');
    fs.writeFileSync(tmp, buffer);
    fs.renameSync(tmp, path.join(this.dir, 'files', id));
    this.db.prepare('INSERT INTO files (id, name, size, content_type, created) VALUES (?, ?, ?, ?, ?)').run(id, name, buffer.length, contentType || 'application/octet-stream', Date.now());
    return { id, name, size: buffer.length };
  }
  readFile(id) {
    if (!id || !/^[\w-]+$/.test(id)) return null;
    const p = path.join(this.dir, 'files', id);
    if (!fs.existsSync(p)) return null;
    const m = this.db.prepare('SELECT name, size, content_type FROM files WHERE id = ?').get(id);
    return { id, name: m?.name || id, size: m?.size, contentType: m?.content_type || 'application/octet-stream', buffer: fs.readFileSync(p) };
  }

  // ---- one-time import of the JSON layout used by v0.1/v0.2 ----
  importLegacyJson() {
    const dir = this.dir;
    const read = (f, fb) => {
      try {
        return JSON.parse(fs.readFileSync(f, 'utf8'));
      } catch {
        return fb;
      }
    };
    const meta = read(path.join(dir, 'workspaces.json'), null);
    if (!meta?.workspaces?.length) return false;
    this.tx(() => {
      for (const w of meta.workspaces) {
        this.createWorkspace(w.name, w.id);
        const wd = path.join(dir, 'workspaces', w.id);
        const st = read(path.join(wd, 'state.json'), {});
        for (const kind of KINDS) (st[kind] || []).forEach((obj, i) => this.writeDoc(w.id, kind, obj, i));
        this.db.prepare('UPDATE workspace_state SET globals = ?, extra = ? WHERE wid = ?').run(this.enc(st.globals || { values: [] }), JSON.stringify({ seeded: !!st._seeded || (st.environments || []).length > 0 }), w.id);
        for (const h of read(path.join(wd, 'history.json'), []).slice(0, HISTORY_CAP))
          this.db.prepare('INSERT OR IGNORE INTO history (id, wid, ts, data) VALUES (?, ?, ?, ?)').run(h.id || uid(), w.id, h.ts || 0, this.encRecord(h));
        const rd = path.join(wd, 'responses');
        if (fs.existsSync(rd))
          for (const f of fs.readdirSync(rd).filter((x) => x.endsWith('.json'))) {
            const reqId = f.slice(0, -5);
            for (const e of read(path.join(rd, f), []))
              this.db.prepare('INSERT OR IGNORE INTO responses (id, wid, req_id, ts, data) VALUES (?, ?, ?, ?, ?)').run(e.id, w.id, reqId, e.ts, this.encRecord(e));
          }
        const cookies = read(path.join(wd, 'cookies.json'), null);
        if (cookies) this.db.prepare('INSERT OR REPLACE INTO cookies (wid, data) VALUES (?, ?)').run(w.id, this.cipher.encrypt(JSON.stringify(cookies)));
      }
      const settings = read(path.join(dir, 'settings.json'), null);
      if (settings) this.writeSetting('app', settings);
      const fd = path.join(dir, 'files');
      for (const f of fs.readdirSync(fd).filter((x) => x.endsWith('.json'))) {
        const m = read(path.join(fd, f), null);
        if (m?.id) this.db.prepare('INSERT OR IGNORE INTO files (id, name, size, content_type, created) VALUES (?, ?, ?, ?, ?)').run(m.id, m.name || m.id, m.size || 0, m.contentType || 'application/octet-stream', Date.now());
      }
    });
    // keep the old files, out of the way
    const bak = path.join(dir, `legacy-json-${Date.now()}`);
    fs.mkdirSync(bak);
    for (const f of ['workspaces.json', 'settings.json', 'workspaces']) if (fs.existsSync(path.join(dir, f))) fs.renameSync(path.join(dir, f), path.join(bak, f));
    console.log(`Imported legacy JSON data into ${this.dbFile}; originals kept in ${bak}`);
    return true;
  }
}
