// Storage for the Dispatch sync server: one SQLite file (node:sqlite), no other dependencies.
// The server stores what clients push and nothing else. Clients never push secret values in clear text
// (see ../docs/SYNC.md), so this database holds no API keys, passwords or tokens of Dispatch users' APIs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = [
  `CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, pass TEXT NOT NULL, created INTEGER NOT NULL, disabled INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE tokens (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, device TEXT NOT NULL, created INTEGER NOT NULL, last_used INTEGER NOT NULL);
   CREATE TABLE orgs (id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL);
   CREATE TABLE org_members (org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL, PRIMARY KEY (org_id, user_id));
   CREATE TABLE teams (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, name TEXT NOT NULL);
   CREATE TABLE team_members (team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY (team_id, user_id));
   CREATE TABLE workspaces (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, owner_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL);
   CREATE TABLE grants (wid TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, type TEXT NOT NULL, principal TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY (wid, type, principal));
   CREATE TABLE docs (wid TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, kind TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, data TEXT, seq INTEGER NOT NULL, updated INTEGER NOT NULL, updated_by TEXT, PRIMARY KEY (wid, kind, id));
   CREATE INDEX docs_seq ON docs (wid, seq);
   CREATE TABLE revisions (wid TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, kind TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL, deleted INTEGER NOT NULL, data TEXT, ts INTEGER NOT NULL, user_id TEXT, device TEXT, PRIMARY KEY (wid, kind, id, rev));
   CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, wid TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, ts INTEGER NOT NULL, user_id TEXT, device TEXT, kind TEXT NOT NULL, id TEXT NOT NULL, rev INTEGER NOT NULL, op TEXT NOT NULL, name TEXT);
   CREATE INDEX events_wid ON events (wid, seq);`,
];
export const REVISIONS_KEPT = 50;
export const ORG_ROLES = ['member', 'admin', 'owner'];
export const WS_ROLES = ['viewer', 'editor', 'admin'];
export const SYNC_KINDS = ['collections', 'environments', 'globals'];
const rank = (list, r) => list.indexOf(r);
export const id = () => crypto.randomBytes(9).toString('base64url');

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(pw), salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${h.toString('base64')}`;
}
export function checkPassword(pw, stored) {
  const [alg, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const h = crypto.scryptSync(String(pw), Buffer.from(salt, 'base64'), 32, { N: 16384, r: 8, p: 1 });
  const want = Buffer.from(hash, 'base64');
  return want.length === h.length && crypto.timingSafeEqual(h, want);
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export class SyncDb {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(path.join(dir, 'sync.db'));
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const v = Number(this.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value || 0);
    if (v > MIGRATIONS.length) throw new Error('This database was written by a newer sync server');
    for (let i = v; i < MIGRATIONS.length; i++)
      this.tx(() => {
        this.db.exec(MIGRATIONS[i]);
        this.db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(i + 1));
      });
  }
  close() {
    this.db.close();
  }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  q(sql) {
    return this.db.prepare(sql);
  }

  // ---------------- users and sessions ----------------
  userCount() {
    return this.q('SELECT COUNT(*) AS n FROM users').get().n;
  }
  createUser({ username, name, password }) {
    if (!/^[\w.@-]{2,64}$/.test(username || '')) throw httpError(400, 'Usernames are 2-64 letters, digits or . _ - @');
    if (String(password || '').length < 8) throw httpError(400, 'Passwords need at least 8 characters');
    if (this.q('SELECT 1 FROM users WHERE username = ?').get(username)) throw httpError(409, 'That username is taken');
    const u = { id: id(), username, name: name || username };
    this.q('INSERT INTO users (id, username, name, pass, created) VALUES (?, ?, ?, ?, ?)').run(u.id, username, u.name, hashPassword(password), Date.now());
    return u;
  }
  userByName(username) {
    return this.q('SELECT * FROM users WHERE username = ?').get(username);
  }
  setPassword(userId, password) {
    if (String(password || '').length < 8) throw httpError(400, 'Passwords need at least 8 characters');
    this.q('UPDATE users SET pass = ? WHERE id = ?').run(hashPassword(password), userId);
    this.q('DELETE FROM tokens WHERE user_id = ?').run(userId); // sign out every device
  }
  issueToken(userId, device) {
    const token = 'dsy_' + crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    this.q('INSERT INTO tokens (hash, user_id, device, created, last_used) VALUES (?, ?, ?, ?, ?)').run(sha(token), userId, String(device || 'device').slice(0, 80), now, now);
    return token;
  }
  userForToken(token) {
    if (!token || !token.startsWith('dsy_')) return null;
    const r = this.q('SELECT u.id, u.username, u.name, u.disabled, t.device, t.hash FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.hash = ?').get(sha(token));
    if (!r || r.disabled) return null;
    this.q('UPDATE tokens SET last_used = ? WHERE hash = ?').run(Date.now(), r.hash);
    return r;
  }
  revokeToken(token) {
    this.q('DELETE FROM tokens WHERE hash = ?').run(sha(token));
  }

  // ---------------- organisations and teams ----------------
  createOrg(name, ownerId) {
    const o = { id: id(), name: String(name || 'Organization').slice(0, 100) };
    this.tx(() => {
      this.q('INSERT INTO orgs (id, name, created) VALUES (?, ?, ?)').run(o.id, o.name, Date.now());
      this.q('INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, ?)').run(o.id, ownerId, 'owner');
    });
    return o;
  }
  orgRole(orgId, userId) {
    return this.q('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?').get(orgId, userId)?.role || null;
  }
  requireOrgRole(orgId, userId, min) {
    const r = this.orgRole(orgId, userId);
    if (!r) throw httpError(404, 'Organization not found');
    if (rank(ORG_ROLES, r) < rank(ORG_ROLES, min)) throw httpError(403, `Needs the ${min} role in this organization`);
    return r;
  }
  orgsFor(userId) {
    return this.q('SELECT o.id, o.name, m.role FROM orgs o JOIN org_members m ON m.org_id = o.id WHERE m.user_id = ? ORDER BY o.created').all(userId);
  }
  members(orgId) {
    return this.q('SELECT u.id, u.username, u.name, m.role FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? ORDER BY u.username').all(orgId);
  }
  teams(orgId) {
    return this.q('SELECT id, name FROM teams WHERE org_id = ? ORDER BY name')
      .all(orgId)
      .map((t) => ({ ...t, members: this.q('SELECT user_id FROM team_members WHERE team_id = ?').all(t.id).map((r) => r.user_id) }));
  }
  team(teamId) {
    return this.q('SELECT * FROM teams WHERE id = ?').get(teamId);
  }

  // ---------------- workspaces and access ----------------
  /** Effective role of a user in a workspace: owner > explicit grants (user, team, organization). */
  wsRole(wid, userId) {
    const w = this.q('SELECT * FROM workspaces WHERE id = ?').get(wid);
    if (!w) return null;
    if (w.owner_id === userId) return 'admin';
    if (!this.orgRole(w.org_id, userId)) return null; // removed from the organization: no access at all
    let best = null;
    const consider = (r) => r && (!best || rank(WS_ROLES, r) > rank(WS_ROLES, best)) && (best = r);
    consider(this.q("SELECT role FROM grants WHERE wid = ? AND type = 'user' AND principal = ?").get(wid, userId)?.role);
    for (const g of this.q("SELECT g.role FROM grants g JOIN teams t ON t.id = g.principal AND t.org_id = ? JOIN team_members tm ON tm.team_id = t.id WHERE g.wid = ? AND g.type = 'team' AND tm.user_id = ?").all(w.org_id, wid, userId)) consider(g.role);
    consider(this.q("SELECT role FROM grants WHERE wid = ? AND type = 'org' AND principal = ?").get(wid, w.org_id)?.role);
    return best;
  }
  /** 404 rather than 403 when there is no access at all, so private workspaces are not even revealed. */
  requireWs(wid, userId, min = 'viewer') {
    const r = this.wsRole(wid, userId);
    if (!r) throw httpError(404, 'Workspace not found');
    if (rank(WS_ROLES, r) < rank(WS_ROLES, min)) throw httpError(403, min === 'editor' ? 'You can view this workspace but not change it' : 'Needs the admin role on this workspace');
    return r;
  }
  createWorkspace({ orgId, ownerId, name }) {
    const w = { id: id(), name: String(name || 'Workspace').slice(0, 200) };
    const now = Date.now();
    this.q('INSERT INTO workspaces (id, org_id, owner_id, name, created, updated) VALUES (?, ?, ?, ?, ?, ?)').run(w.id, orgId, ownerId, w.name, now, now);
    return w; // private: no grants until the owner shares it
  }
  workspaceInfo(wid, userId) {
    const w = this.q('SELECT w.*, u.username AS owner FROM workspaces w JOIN users u ON u.id = w.owner_id WHERE w.id = ?').get(wid);
    const grants = this.q('SELECT type, principal, role FROM grants WHERE wid = ?').all(wid);
    return {
      id: w.id,
      name: w.name,
      orgId: w.org_id,
      owner: w.owner,
      ownerId: w.owner_id,
      role: this.wsRole(wid, userId),
      visibility: grants.length ? 'shared' : 'private',
      grants,
      cursor: this.q('SELECT COALESCE(MAX(seq), 0) AS s FROM events WHERE wid = ?').get(wid).s,
      updated: w.updated,
    };
  }
  visibleWorkspaces(userId) {
    const ids = new Set();
    for (const r of this.q('SELECT id FROM workspaces WHERE owner_id = ?').all(userId)) ids.add(r.id);
    for (const r of this.q("SELECT wid FROM grants WHERE type = 'user' AND principal = ?").all(userId)) ids.add(r.wid);
    for (const r of this.q("SELECT g.wid FROM grants g JOIN team_members tm ON tm.team_id = g.principal WHERE g.type = 'team' AND tm.user_id = ?").all(userId)) ids.add(r.wid);
    for (const r of this.q("SELECT g.wid FROM grants g JOIN org_members m ON m.org_id = g.principal WHERE g.type = 'org' AND m.user_id = ?").all(userId)) ids.add(r.wid);
    return [...ids].filter((w) => this.wsRole(w, userId)).map((w) => this.workspaceInfo(w, userId));
  }
  setGrants(wid, grants) {
    const w = this.q('SELECT org_id FROM workspaces WHERE id = ?').get(wid);
    const clean = [];
    for (const g of grants || []) {
      if (!WS_ROLES.includes(g.role)) throw httpError(400, 'Unknown role ' + g.role);
      if (g.type === 'org') {
        if (g.principal !== w.org_id) throw httpError(400, 'A workspace can only be shared with its own organization');
      } else if (g.type === 'team') {
        if (this.team(g.principal)?.org_id !== w.org_id) throw httpError(400, 'Unknown team');
      } else if (g.type === 'user') {
        if (!this.orgRole(w.org_id, g.principal)) throw httpError(400, 'That user is not in this organization');
      } else throw httpError(400, 'Unknown grant type');
      clean.push(g);
    }
    this.tx(() => {
      this.q('DELETE FROM grants WHERE wid = ?').run(wid);
      for (const g of clean) this.q('INSERT INTO grants (wid, type, principal, role) VALUES (?, ?, ?, ?)').run(wid, g.type, g.principal, g.role);
    });
  }

  // ---------------- documents ----------------
  /** Current state of every document changed after `since` (an event sequence number). */
  changesSince(wid, since = 0) {
    const docs = this.q('SELECT kind, id, rev, deleted, data, seq, updated FROM docs WHERE wid = ? AND seq > ? ORDER BY seq').all(wid, Number(since) || 0);
    const cursor = this.q('SELECT COALESCE(MAX(seq), 0) AS s FROM events WHERE wid = ?').get(wid).s;
    return { cursor, docs: docs.map((d) => ({ kind: d.kind, id: d.id, rev: d.rev, deleted: !!d.deleted, data: d.data ? JSON.parse(d.data) : null, updated: d.updated })) };
  }
  /**
   * Applies pushed changes. Each one names the revision it was based on; if the document moved on since
   * (someone else pushed first) it is refused as a conflict and the current version is returned instead.
   */
  push(wid, user, device, changes) {
    return this.tx(() => {
      const out = [];
      for (const c of changes) {
        const cur = this.q('SELECT rev, deleted, data FROM docs WHERE wid = ? AND kind = ? AND id = ?').get(wid, c.kind, c.id);
        const curRev = cur?.rev || 0;
        if ((Number(c.baseRev) || 0) !== curRev) {
          out.push({ kind: c.kind, id: c.id, status: 'conflict', rev: curRev, deleted: !!cur?.deleted, data: cur?.data ? JSON.parse(cur.data) : null });
          continue;
        }
        if (c.op === 'delete' && (!cur || cur.deleted)) {
          out.push({ kind: c.kind, id: c.id, status: 'ok', rev: curRev });
          continue;
        }
        const rev = curRev + 1;
        const del = c.op === 'delete' ? 1 : 0;
        const data = del ? null : JSON.stringify(c.data);
        const now = Date.now();
        const name = del ? JSON.parse(cur?.data || '{}').name || null : c.data?.name || null;
        const seq = Number(this.q('INSERT INTO events (wid, ts, user_id, device, kind, id, rev, op, name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(wid, now, user.id, device, c.kind, c.id, rev, del ? 'delete' : cur && !cur.deleted ? 'update' : 'create', name).lastInsertRowid);
        this.q(
          `INSERT INTO docs (wid, kind, id, rev, deleted, data, seq, updated, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(wid, kind, id) DO UPDATE SET rev = excluded.rev, deleted = excluded.deleted, data = excluded.data, seq = excluded.seq, updated = excluded.updated, updated_by = excluded.updated_by`
        ).run(wid, c.kind, c.id, rev, del, data, seq, now, user.id);
        this.q('INSERT INTO revisions (wid, kind, id, rev, deleted, data, ts, user_id, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(wid, c.kind, c.id, rev, del, data, now, user.id, device);
        this.q('DELETE FROM revisions WHERE wid = ? AND kind = ? AND id = ? AND rev <= ?').run(wid, c.kind, c.id, rev - REVISIONS_KEPT);
        out.push({ kind: c.kind, id: c.id, status: 'ok', rev });
      }
      if (out.some((r) => r.status === 'ok')) this.q('UPDATE workspaces SET updated = ? WHERE id = ?').run(Date.now(), wid);
      return out;
    });
  }
  history(wid, { limit = 100, kind, id: docId } = {}) {
    const where = ['e.wid = ?'];
    const args = [wid];
    if (kind && docId) {
      where.push('e.kind = ? AND e.id = ?');
      args.push(kind, docId);
    }
    args.push(Math.min(500, Number(limit) || 100));
    return this.q(`SELECT e.seq, e.ts, e.kind, e.id, e.rev, e.op, e.name, e.device, u.username AS user FROM events e LEFT JOIN users u ON u.id = e.user_id WHERE ${where.join(' AND ')} ORDER BY e.seq DESC LIMIT ?`).all(...args);
  }
  revision(wid, kind, docId, rev) {
    const r = this.q('SELECT r.rev, r.deleted, r.data, r.ts, r.device, u.username AS user FROM revisions r LEFT JOIN users u ON u.id = r.user_id WHERE r.wid = ? AND r.kind = ? AND r.id = ? AND r.rev = ?').get(wid, kind, docId, Number(rev));
    return r ? { ...r, deleted: !!r.deleted, data: r.data ? JSON.parse(r.data) : null } : null;
  }
}

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}
