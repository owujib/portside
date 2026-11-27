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
  // 2: who may use each collection. Collections that already exist stay "open" (they follow the workspace role),
  //    so upgrading locks nobody out; collections created from now on start "closed" (members only).
  `CREATE TABLE coll_access (wid TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, doc_id TEXT NOT NULL, mode TEXT NOT NULL, PRIMARY KEY (wid, doc_id));
   CREATE TABLE coll_grants (wid TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, doc_id TEXT NOT NULL, type TEXT NOT NULL, principal TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY (wid, doc_id, type, principal));
   INSERT INTO coll_access (wid, doc_id, mode) SELECT wid, id, 'open' FROM docs WHERE kind = 'collections';`,
];
export const REVISIONS_KEPT = 50;
export const ORG_ROLES = ['member', 'admin', 'owner'];
// "guest": no role on the workspace itself, but added to one of its collections (sees only those collections,
// plus the workspace's environments and globals, read only). It is never granted directly.
export const WS_ROLES = ['guest', 'viewer', 'editor', 'admin'];
export const GRANT_WS_ROLES = ['viewer', 'editor', 'admin'];
// collection roles: viewer reads; tester also sends and runs requests; editor also changes; admin also manages access and deletes
export const COLL_ROLES = ['viewer', 'tester', 'editor', 'admin'];
export const COLL_MODES = ['closed', 'open'];
export const SYNC_KINDS = ['collections', 'environments', 'globals', 'reviews'];
// a change request (kind 'reviews') belongs to its target collection: who can see the collection sees it

const stableJson = (v) =>
  Array.isArray(v) ? '[' + v.map(stableJson).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + stableJson(v[k])).join(',') + '}' : JSON.stringify(v ?? null);
const REVIEW_AUTHOR_FIELDS = ['title', 'description', 'proposed', 'base', 'source'];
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
    const role = this.bestGrant('grants', 'wid = ?', [wid], w.org_id, userId, GRANT_WS_ROLES);
    if (role) return role;
    return this.bestGrant('coll_grants', 'wid = ?', [wid], w.org_id, userId, COLL_ROLES) ? 'guest' : null;
  }
  /** Highest role a user gets from grant rows given to them, to one of their teams, or to the whole organization. */
  bestGrant(table, where, args, orgId, userId, roles) {
    let best = null;
    for (const g of this.q(`SELECT type, principal, role FROM ${table} WHERE ${where}`).all(...args)) {
      const applies = g.type === 'user' ? g.principal === userId : g.type === 'org' ? g.principal === orgId : g.type === 'team' && this.inTeam(g.principal, orgId, userId);
      if (applies && roles.includes(g.role) && (!best || rank(roles, g.role) > rank(roles, best))) best = g.role;
    }
    return best;
  }
  inTeam(teamId, orgId, userId) {
    return !!this.q('SELECT 1 FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.team_id = ? AND t.org_id = ? AND tm.user_id = ?').get(teamId, orgId, userId);
  }
  /** 404 rather than 403 when there is no access at all, so private workspaces are not even revealed. */
  requireWs(wid, userId, min = 'viewer') {
    const r = this.wsRole(wid, userId);
    if (!r) throw httpError(404, 'Workspace not found');
    if (rank(WS_ROLES, r) < rank(WS_ROLES, min)) throw httpError(403, min === 'editor' ? 'You can view this workspace but not change it' : min === 'viewer' ? 'You were only added to some collections of this workspace' : 'Needs the admin role on this workspace');
    return r;
  }

  // ---------------- collection access ----------------
  /**
   * Role of a user on one collection. Workspace admins manage every collection. An "open" collection follows the
   * workspace role (viewer -> tester, editor -> editor); a "closed" one only gives access to its members.
   * Explicit collection grants add to either. null = the user may not see it at all.
   */
  collRole(wid, docId, userId, ws = this.wsRole(wid, userId)) {
    if (!ws) return null;
    if (ws === 'admin') return 'admin';
    const w = this.q('SELECT org_id FROM workspaces WHERE id = ?').get(wid);
    const mode = this.q('SELECT mode FROM coll_access WHERE wid = ? AND doc_id = ?').get(wid, docId)?.mode || 'open';
    const granted = this.bestGrant('coll_grants', 'wid = ? AND doc_id = ?', [wid, docId], w.org_id, userId, COLL_ROLES);
    const inherited = mode === 'open' ? { viewer: 'tester', editor: 'editor' }[ws] || null : null;
    return [inherited, granted].filter(Boolean).sort((a, b) => rank(COLL_ROLES, b) - rank(COLL_ROLES, a))[0] || null;
  }
  collAccess(wid, docId) {
    return {
      mode: this.q('SELECT mode FROM coll_access WHERE wid = ? AND doc_id = ?').get(wid, docId)?.mode || 'open',
      grants: this.q('SELECT type, principal, role FROM coll_grants WHERE wid = ? AND doc_id = ? ORDER BY type, principal').all(wid, docId),
    };
  }
  setCollAccess(wid, docId, { mode, grants }, user, device) {
    const w = this.q('SELECT org_id FROM workspaces WHERE id = ?').get(wid);
    if (!COLL_MODES.includes(mode)) throw httpError(400, 'mode is "closed" (members only) or "open" (everyone in the workspace)');
    const clean = this.cleanGrants(w.org_id, grants, COLL_ROLES);
    const doc = this.q("SELECT rev, data FROM docs WHERE wid = ? AND kind = 'collections' AND id = ?").get(wid, docId);
    this.tx(() => {
      this.q('INSERT INTO coll_access (wid, doc_id, mode) VALUES (?, ?, ?) ON CONFLICT(wid, doc_id) DO UPDATE SET mode = excluded.mode').run(wid, docId, mode);
      this.q('DELETE FROM coll_grants WHERE wid = ? AND doc_id = ?').run(wid, docId);
      for (const g of clean) this.q('INSERT INTO coll_grants (wid, doc_id, type, principal, role) VALUES (?, ?, ?, ?, ?)').run(wid, docId, g.type, g.principal, g.role);
      this.touch(wid, [docId], user?.id, device, 'access', doc ? JSON.parse(doc.data || '{}').name : null);
    });
    return this.collAccess(wid, docId);
  }
  cleanGrants(orgId, grants, roles) {
    const clean = [];
    for (const g of grants || []) {
      if (!roles.includes(g.role)) throw httpError(400, 'Unknown role ' + g.role);
      if (g.type === 'org') {
        if (g.principal !== orgId) throw httpError(400, "Only the workspace's own organization can be given access");
      } else if (g.type === 'team') {
        if (this.team(g.principal)?.org_id !== orgId) throw httpError(400, 'Unknown team');
      } else if (g.type === 'user') {
        if (!this.orgRole(orgId, g.principal)) throw httpError(400, 'That user is not in this organization');
      } else throw httpError(400, 'Unknown grant type');
      if (!clean.some((x) => x.type === g.type && x.principal === g.principal)) clean.push({ type: g.type, principal: g.principal, role: g.role });
    }
    return clean;
  }
  /**
   * Who sees which collection changed (sharing, teams, members, collection access): move those collections to the
   * end of the change feed so every client re-reads them, gaining or dropping them. op "touch" is not shown in history.
   */
  touch(wid, docIds, userId = null, device = null, op = 'touch', name = null) {
    const now = Date.now();
    for (const docId of docIds) {
      const d = this.q("SELECT rev, data FROM docs WHERE wid = ? AND kind = 'collections' AND id = ?").get(wid, docId);
      if (!d) continue;
      const seq = Number(this.q("INSERT INTO events (wid, ts, user_id, device, kind, id, rev, op, name) VALUES (?, ?, ?, ?, 'collections', ?, ?, ?, ?)").run(wid, now, userId, device, docId, d.rev, op, name ?? JSON.parse(d.data || '{}').name ?? null).lastInsertRowid);
      this.q("UPDATE docs SET seq = ? WHERE wid = ? AND kind = 'collections' AND id = ?").run(seq, wid, docId);
    }
  }
  touchWorkspace(wid) {
    this.touch(wid, this.q("SELECT id FROM docs WHERE wid = ? AND kind = 'collections'").all(wid).map((r) => r.id));
  }
  touchOrg(orgId) {
    for (const w of this.q('SELECT id FROM workspaces WHERE org_id = ?').all(orgId)) this.touchWorkspace(w.id);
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
    // workspaces where the user was only added to some collections
    for (const r of this.q("SELECT DISTINCT wid FROM coll_grants WHERE type = 'user' AND principal = ?").all(userId)) ids.add(r.wid);
    for (const r of this.q("SELECT DISTINCT g.wid FROM coll_grants g JOIN team_members tm ON tm.team_id = g.principal WHERE g.type = 'team' AND tm.user_id = ?").all(userId)) ids.add(r.wid);
    for (const r of this.q("SELECT DISTINCT g.wid FROM coll_grants g JOIN org_members m ON m.org_id = g.principal WHERE g.type = 'org' AND m.user_id = ?").all(userId)) ids.add(r.wid);
    return [...ids].filter((w) => this.wsRole(w, userId)).map((w) => this.workspaceInfo(w, userId));
  }
  setGrants(wid, grants) {
    const w = this.q('SELECT org_id FROM workspaces WHERE id = ?').get(wid);
    const clean = this.cleanGrants(w.org_id, grants, GRANT_WS_ROLES);
    this.tx(() => {
      this.q('DELETE FROM grants WHERE wid = ?').run(wid);
      for (const g of clean) this.q('INSERT INTO grants (wid, type, principal, role) VALUES (?, ?, ?, ?)').run(wid, g.type, g.principal, g.role);
      this.touchWorkspace(wid); // who sees which collection may have changed
    });
  }

  // ---------------- documents ----------------
  /** Current state of every document changed after `since` (an event sequence number). */
  /**
   * Current state of every document changed after `since` (an event sequence number), as this user may see it.
   * Collections the user may not see come back as { hidden: true } with no name or data: a client that had a copy
   * (access was removed) deletes it, others ignore it.
   */
  changesSince(wid, since = 0, userId = null) {
    const docs = this.q('SELECT kind, id, rev, deleted, data, seq, updated FROM docs WHERE wid = ? AND seq > ? ORDER BY seq').all(wid, Number(since) || 0);
    const cursor = this.q('SELECT COALESCE(MAX(seq), 0) AS s FROM events WHERE wid = ?').get(wid).s;
    const ws = userId ? this.wsRole(wid, userId) : 'admin';
    const out = [];
    for (const d of docs) {
      const doc = { kind: d.kind, id: d.id, rev: d.rev, deleted: !!d.deleted, data: d.data ? JSON.parse(d.data) : null, updated: d.updated };
      if (d.kind === 'reviews') {
        const target = doc.data?.target || this.reviewTarget(wid, d.id);
        const visible = !userId || (target && this.collRole(wid, target, userId, ws));
        out.push(visible ? doc : { kind: d.kind, id: d.id, rev: d.rev, deleted: true, hidden: true, data: null, updated: d.updated });
        continue;
      }
      if (d.kind !== 'collections') {
        out.push(doc);
        continue;
      }
      const role = userId ? this.collRole(wid, d.id, userId, ws) : 'admin';
      out.push(role ? { ...doc, role, mode: this.collAccess(wid, d.id).mode } : { kind: d.kind, id: d.id, rev: d.rev, deleted: true, hidden: true, data: null, updated: d.updated });
    }
    return { cursor, docs: out };
  }
  /** The collection a change request is for (also once it was deleted). */
  reviewTarget(wid, id) {
    const r = this.q("SELECT data FROM revisions WHERE wid = ? AND kind = 'reviews' AND id = ? AND data IS NOT NULL ORDER BY rev DESC LIMIT 1").get(wid, id);
    try {
      return r ? JSON.parse(r.data).target || null : null;
    } catch {
      return null;
    }
  }
  /**
   * Change requests: anyone who can see the collection proposes one and comments; only the author changes what it
   * proposes; editors (and the author, to close or reopen) change its status, and only editors merge. The author
   * and the authors of comments and of a merge are set here, from the account that pushes.
   * Returns why the change is refused, or null (and then stamps c.data).
   */
  reviewDenied(wid, user, ws, c, cur) {
    const prev = cur?.data ? JSON.parse(cur.data) : null;
    const target = prev?.target || c.data?.target || this.reviewTarget(wid, c.id);
    const role = target && this.collRole(wid, target, user.id, ws);
    if (!role) return 'Collection not found';
    const me = { id: user.id, name: user.name || user.username };
    const isAuthor = !prev || prev.author?.id === user.id;
    const editor = rank(COLL_ROLES, role) >= rank(COLL_ROLES, 'editor');
    if (c.op === 'delete') return prev && !isAuthor && role !== 'admin' ? 'Only its author or an admin of the collection can delete a change request' : null;
    const d = c.data;
    if (prev && d.target !== prev.target) return 'A change request cannot move to another collection';
    const changed = (k) => stableJson(prev?.[k]) !== stableJson(d[k]);
    if (prev && !isAuthor && REVIEW_AUTHOR_FIELDS.some(changed)) return 'Only its author can change what a change request proposes';
    const from = prev?.status || 'open';
    const to = d.status || 'open';
    if (to !== from || (!prev && to !== 'open')) {
      if (to === 'merged' && !editor) return `You are a ${role} of this collection: only editors can merge`;
      if (!editor && !isAuthor) return 'Only its author or an editor can close or reopen a change request';
    }
    // comments: others' stay as they were; new ones are yours
    const before = new Map((prev?.comments || []).map((x) => [x.id, x]));
    for (const x of prev?.comments || []) if (x.author?.id !== user.id && !(d.comments || []).some((y) => stableJson(y) === stableJson(x)) && !editor) return "You cannot change or remove other people's comments";
    d.comments = (d.comments || []).map((x) => (before.has(x.id) ? (x.author?.id === user.id || editor ? x : before.get(x.id)) : { ...x, author: me }));
    d.author = prev ? prev.author : me;
    if (to === 'merged' && from !== 'merged') d.merged = { by: me, at: Date.now() };
    if (to === 'declined' && from !== 'declined') d.closed = { by: me, at: Date.now() };
    return null;
  }

  /**
   * Applies pushed changes. Each one names the revision it was based on; if the document moved on since
   * (someone else pushed first) it is refused as a conflict and the current version is returned instead.
   */
  push(wid, user, device, changes) {
    return this.tx(() => {
      const out = [];
      const ws = this.wsRole(wid, user.id);
      const canEditWs = rank(WS_ROLES, ws) >= rank(WS_ROLES, 'editor');
      for (const c of changes) {
        const cur = this.q('SELECT rev, deleted, data FROM docs WHERE wid = ? AND kind = ? AND id = ?').get(wid, c.kind, c.id);
        const curRev = cur?.rev || 0;
        // permissions come first, so a refused change never reveals the current version
        let isNewCollection = false;
        let denied = null;
        if (c.kind === 'reviews') denied = this.reviewDenied(wid, user, ws, c, cur);
        else if (c.kind !== 'collections') {
          if (!canEditWs) denied = "You can view this workspace's environments and globals but not change them";
        } else {
          isNewCollection = !this.q('SELECT 1 FROM coll_access WHERE wid = ? AND doc_id = ?').get(wid, c.id) && !cur;
          if (isNewCollection) {
            if (!canEditWs) denied = 'Only workspace editors can add collections';
          } else {
            const role = this.collRole(wid, c.id, user.id, ws);
            if (!role) denied = 'Collection not found';
            else if (c.op === 'delete' && role !== 'admin') denied = 'Only admins of this collection can delete it';
            else if (rank(COLL_ROLES, role) < rank(COLL_ROLES, 'editor')) denied = `You are a ${role} of this collection: you cannot change it`;
          }
        }
        if (denied) {
          out.push({ kind: c.kind, id: c.id, status: 'forbidden', message: denied });
          continue;
        }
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
        if (isNewCollection) {
          // a new collection is closed: only its creator (as admin) and the workspace admins see it until people are added
          this.q("INSERT INTO coll_access (wid, doc_id, mode) VALUES (?, ?, 'closed')").run(wid, c.id);
          this.q("INSERT INTO coll_grants (wid, doc_id, type, principal, role) VALUES (?, ?, 'user', ?, 'admin')").run(wid, c.id, user.id);
        }
        out.push({ kind: c.kind, id: c.id, status: 'ok', rev, ...(c.kind === 'collections' ? { role: this.collRole(wid, c.id, user.id, ws), mode: this.collAccess(wid, c.id).mode } : {}) });
      }
      if (out.some((r) => r.status === 'ok')) this.q('UPDATE workspaces SET updated = ? WHERE id = ?').run(Date.now(), wid);
      return out;
    });
  }
  history(wid, { limit = 100, kind, id: docId } = {}, userId = null) {
    const where = ["e.wid = ? AND e.op <> 'touch'"];
    const args = [wid];
    if (kind && docId) {
      where.push('e.kind = ? AND e.id = ?');
      args.push(kind, docId);
    }
    const max = Math.min(500, Number(limit) || 100);
    const rows = this.q(`SELECT e.seq, e.ts, e.kind, e.id, e.rev, e.op, e.name, e.device, u.username AS user FROM events e LEFT JOIN users u ON u.id = e.user_id WHERE ${where.join(' AND ')} ORDER BY e.seq DESC LIMIT ?`).all(...args, max * 4);
    if (!userId) return rows.slice(0, max);
    // only changes to things this user may see
    const ws = this.wsRole(wid, userId);
    const seen = new Map();
    const canSee = (collId) => (seen.has(collId) ? seen.get(collId) : seen.set(collId, !!(collId && this.collRole(wid, collId, userId, ws))).get(collId));
    const visible = (r) => (r.kind === 'reviews' ? canSee(this.reviewTarget(wid, r.id)) : r.kind !== 'collections' || canSee(r.id));
    return rows.filter(visible).slice(0, max);
  }
  revision(wid, kind, docId, rev, userId = null) {
    if (userId && kind === 'collections' && !this.collRole(wid, docId, userId)) return null;
    if (userId && kind === 'reviews' && !this.collRole(wid, this.reviewTarget(wid, docId), userId)) return null;
    const r = this.q('SELECT r.rev, r.deleted, r.data, r.ts, r.device, u.username AS user FROM revisions r LEFT JOIN users u ON u.id = r.user_id WHERE r.wid = ? AND r.kind = ? AND r.id = ? AND r.rev = ?').get(wid, kind, docId, Number(rev));
    return r ? { ...r, deleted: !!r.deleted, data: r.data ? JSON.parse(r.data) : null } : null;
  }
}

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}
