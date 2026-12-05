// Portside sync server: an optional, self-hosted service that lets Portside clients share workspaces.
// It depends only on Node built-ins and speaks the small HTTP+JSON protocol described in ../docs/SYNC.md,
// so it can be replaced by any implementation of that protocol. Portside works fully without it.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { SyncDb, httpError, checkPassword, ORG_ROLES, SYNC_KINDS, COLL_ROLES } from './db.js';

export const PROTOCOL = 1;
export const VERSION = '1.1.0';
// optional capabilities clients can check in /v1/health
export const FEATURES = ['collection-access'];
const MAX_BODY = 25 * 1024 * 1024;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(httpError(413, 'Request too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (!size) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(httpError(400, 'Body must be JSON'));
      }
    });
    req.on('error', reject);
  });
}

/** Failed sign-ins slow down per username and address (in memory). */
class Throttle {
  constructor() {
    this.fails = new Map();
  }
  check(key) {
    const f = this.fails.get(key);
    if (f && f.until > Date.now()) throw httpError(429, `Too many failed sign-ins. Try again in ${Math.ceil((f.until - Date.now()) / 1000)} s`);
  }
  fail(key) {
    const f = this.fails.get(key) || { n: 0, until: 0 };
    f.n++;
    if (f.n >= 5) f.until = Date.now() + Math.min(15 * 60_000, 30_000 * 2 ** (f.n - 5));
    this.fails.set(key, f);
  }
  ok(key) {
    this.fails.delete(key);
  }
}

export function createSyncServer({ dataDir, setupToken = process.env.SYNC_SETUP_TOKEN || '', log = () => {} } = {}) {
  const db = new SyncDb(dataDir);
  const throttle = new Throttle();
  const routes = [];
  const route = (method, pattern, handler, { auth = true } = {}) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
    routes.push({ method, re, keys, handler, auth });
  };

  // ---------------- public ----------------
  route('GET', '/v1/health', () => ({ ok: true, server: 'portside-sync', version: VERSION, protocol: PROTOCOL, features: FEATURES, setupNeeded: db.userCount() === 0 }), { auth: false });

  /** First run: create the first user and their organization. Only while there are no users. */
  route(
    'POST',
    '/v1/setup',
    ({ body }) => {
      if (db.userCount() > 0) throw httpError(409, 'This server is already set up');
      if (setupToken && body.setupToken !== setupToken) throw httpError(403, 'Wrong setup token (see SYNC_SETUP_TOKEN on the server)');
      const user = db.createUser(body);
      const org = db.createOrg(body.org || 'My organization', user.id);
      return { user, org, token: db.issueToken(user.id, body.device) };
    },
    { auth: false }
  );

  route(
    'POST',
    '/v1/auth/login',
    ({ body, req }) => {
      const key = `${String(body.username || '').toLowerCase()}|${req.socket.remoteAddress}`;
      throttle.check(key);
      const u = db.userByName(String(body.username || ''));
      if (!u || u.disabled || !checkPassword(body.password, u.pass)) {
        throttle.fail(key);
        throw httpError(401, 'Wrong username or password');
      }
      throttle.ok(key);
      return { token: db.issueToken(u.id, body.device), user: { id: u.id, username: u.username, name: u.name } };
    },
    { auth: false }
  );

  // ---------------- signed in ----------------
  route('POST', '/v1/auth/logout', ({ token }) => (db.revokeToken(token), { ok: true }));
  route('GET', '/v1/me', ({ user }) => ({ user: { id: user.id, username: user.username, name: user.name }, device: user.device, orgs: db.orgsFor(user.id) }));
  route('POST', '/v1/me/password', ({ user, body }) => {
    const u = db.userByName(user.username);
    if (!checkPassword(body.current, u.pass)) throw httpError(403, 'Current password is wrong');
    db.setPassword(user.id, body.password);
    return { ok: true, signedOut: true };
  });

  // organizations
  route('GET', '/v1/orgs/:org', ({ user, p }) => {
    const role = db.requireOrgRole(p.org, user.id, 'member');
    const o = db.q('SELECT id, name FROM orgs WHERE id = ?').get(p.org);
    return { ...o, role, members: db.members(p.org), teams: db.teams(p.org) };
  });
  route('POST', '/v1/orgs/:org/members', ({ user, p, body }) => {
    const myRole = db.requireOrgRole(p.org, user.id, 'admin');
    const role = body.role || 'member';
    if (!ORG_ROLES.includes(role)) throw httpError(400, 'Unknown role');
    if (role === 'owner' && myRole !== 'owner') throw httpError(403, 'Only owners can add owners');
    let u = db.userByName(String(body.username || ''));
    if (!u) u = db.createUser(body); // self-hosted: admins create accounts and hand out the first password
    if (db.orgRole(p.org, u.id)) throw httpError(409, 'Already a member');
    db.q('INSERT INTO org_members (org_id, user_id, role) VALUES (?, ?, ?)').run(p.org, u.id, role);
    return { id: u.id, username: u.username, name: u.name, role };
  });
  route('PATCH', '/v1/orgs/:org/members/:uid', ({ user, p, body }) => {
    const myRole = db.requireOrgRole(p.org, user.id, 'admin');
    const target = db.orgRole(p.org, p.uid);
    if (!target) throw httpError(404, 'Not a member');
    if (!ORG_ROLES.includes(body.role)) throw httpError(400, 'Unknown role');
    if ((target === 'owner' || body.role === 'owner') && myRole !== 'owner') throw httpError(403, 'Only owners can change owners');
    if (target === 'owner' && body.role !== 'owner' && db.members(p.org).filter((m) => m.role === 'owner').length === 1) throw httpError(400, 'An organization needs at least one owner');
    db.q('UPDATE org_members SET role = ? WHERE org_id = ? AND user_id = ?').run(body.role, p.org, p.uid);
    return { ok: true };
  });
  route('DELETE', '/v1/orgs/:org/members/:uid', ({ user, p }) => {
    const myRole = db.requireOrgRole(p.org, user.id, p.uid === user.id ? 'member' : 'admin');
    const target = db.orgRole(p.org, p.uid);
    if (!target) throw httpError(404, 'Not a member');
    if (target === 'owner' && myRole !== 'owner') throw httpError(403, 'Only owners can remove owners');
    if (target === 'owner' && db.members(p.org).filter((m) => m.role === 'owner').length === 1) throw httpError(400, 'An organization needs at least one owner');
    db.tx(() => {
      db.q('DELETE FROM org_members WHERE org_id = ? AND user_id = ?').run(p.org, p.uid);
      db.q('DELETE FROM team_members WHERE user_id = ? AND team_id IN (SELECT id FROM teams WHERE org_id = ?)').run(p.uid, p.org);
      db.q("DELETE FROM grants WHERE type = 'user' AND principal = ? AND wid IN (SELECT id FROM workspaces WHERE org_id = ?)").run(p.uid, p.org);
      db.q("DELETE FROM coll_grants WHERE type = 'user' AND principal = ? AND wid IN (SELECT id FROM workspaces WHERE org_id = ?)").run(p.uid, p.org);
      db.touchOrg(p.org);
    });
    return { ok: true };
  });
  route('POST', '/v1/orgs/:org/teams', ({ user, p, body }) => {
    db.requireOrgRole(p.org, user.id, 'admin');
    const t = { id: crypto.randomUUID(), name: String(body.name || '').trim().slice(0, 100) };
    if (!t.name) throw httpError(400, 'Team name is required');
    db.q('INSERT INTO teams (id, org_id, name) VALUES (?, ?, ?)').run(t.id, p.org, t.name);
    return t;
  });
  const teamAdmin = (user, teamId) => {
    const t = db.team(teamId);
    if (!t) throw httpError(404, 'Team not found');
    db.requireOrgRole(t.org_id, user.id, 'admin');
    return t;
  };
  route('DELETE', '/v1/teams/:team', ({ user, p }) => {
    const t = teamAdmin(user, p.team);
    db.tx(() => {
      db.q("DELETE FROM grants WHERE type = 'team' AND principal = ?").run(p.team);
      db.q("DELETE FROM coll_grants WHERE type = 'team' AND principal = ?").run(p.team);
      db.q('DELETE FROM teams WHERE id = ?').run(p.team);
      db.touchOrg(t.org_id);
    });
    return { ok: true };
  });
  route('PUT', '/v1/teams/:team/members/:uid', ({ user, p }) => {
    const t = teamAdmin(user, p.team);
    if (!db.orgRole(t.org_id, p.uid)) throw httpError(400, 'That user is not in this organization');
    db.tx(() => (db.q('INSERT OR IGNORE INTO team_members (team_id, user_id) VALUES (?, ?)').run(p.team, p.uid), db.touchOrg(t.org_id)));
    return { ok: true };
  });
  route('DELETE', '/v1/teams/:team/members/:uid', ({ user, p }) => {
    const t = teamAdmin(user, p.team);
    db.tx(() => (db.q('DELETE FROM team_members WHERE team_id = ? AND user_id = ?').run(p.team, p.uid), db.touchOrg(t.org_id)));
    return { ok: true };
  });

  // workspaces
  route('GET', '/v1/workspaces', ({ user }) => db.visibleWorkspaces(user.id));
  route('POST', '/v1/workspaces', ({ user, body }) => {
    const orgId = body.orgId || db.orgsFor(user.id)[0]?.id;
    if (!orgId) throw httpError(400, 'You are not in any organization');
    db.requireOrgRole(orgId, user.id, 'member');
    const w = db.createWorkspace({ orgId, ownerId: user.id, name: body.name });
    return db.workspaceInfo(w.id, user.id);
  });
  route('GET', '/v1/workspaces/:wid', ({ user, p }) => (db.requireWs(p.wid, user.id, 'guest'), db.workspaceInfo(p.wid, user.id)));
  route('PATCH', '/v1/workspaces/:wid', ({ user, p, body }) => {
    db.requireWs(p.wid, user.id, 'admin');
    if (body.name) db.q('UPDATE workspaces SET name = ?, updated = ? WHERE id = ?').run(String(body.name).slice(0, 200), Date.now(), p.wid);
    return db.workspaceInfo(p.wid, user.id);
  });
  route('DELETE', '/v1/workspaces/:wid', ({ user, p }) => {
    db.requireWs(p.wid, user.id, 'admin');
    db.q('DELETE FROM workspaces WHERE id = ?').run(p.wid);
    return { ok: true };
  });
  route('PUT', '/v1/workspaces/:wid/access', ({ user, p, body }) => {
    db.requireWs(p.wid, user.id, 'admin');
    db.setGrants(p.wid, body.grants);
    return db.workspaceInfo(p.wid, user.id);
  });
  route('GET', '/v1/workspaces/:wid/changes', ({ user, p, query }) => (db.requireWs(p.wid, user.id, 'guest'), db.changesSince(p.wid, query.get('since'), user.id)));
  route('POST', '/v1/workspaces/:wid/push', ({ user, p, body }) => {
    db.requireWs(p.wid, user.id, 'guest'); // each change is checked against the workspace and collection roles
    const changes = Array.isArray(body.changes) ? body.changes : [];
    if (changes.length > 5000) throw httpError(413, 'Too many changes in one push');
    for (const c of changes) {
      if (!SYNC_KINDS.includes(c.kind)) throw httpError(400, 'Unknown document kind ' + c.kind);
      if (typeof c.id !== 'string' || !c.id || c.id.length > 200) throw httpError(400, 'Bad document id');
      if (c.op !== 'delete' && (!c.data || typeof c.data !== 'object')) throw httpError(400, 'Missing document data');
    }
    return { results: db.push(p.wid, user, String(body.device || user.device).slice(0, 80), changes), cursor: db.changesSince(p.wid, Number.MAX_SAFE_INTEGER).cursor };
  });
  route('GET', '/v1/workspaces/:wid/history', ({ user, p, query }) => (db.requireWs(p.wid, user.id, 'guest'), db.history(p.wid, { limit: query.get('limit'), kind: query.get('kind'), id: query.get('id') }, user.id)));
  route('GET', '/v1/workspaces/:wid/docs/:kind/:doc/revisions/:rev', ({ user, p }) => {
    db.requireWs(p.wid, user.id, 'guest');
    const r = db.revision(p.wid, p.kind, decodeURIComponent(p.doc), p.rev, user.id);
    if (!r) throw httpError(404, 'That revision is no longer kept');
    return r;
  });

  // collection access: who may see, run and change one collection (see docs/SYNC.md)
  const collection = (wid, doc, user) => {
    db.requireWs(wid, user.id, 'guest');
    const role = db.collRole(wid, doc, user.id);
    if (!role || !db.q("SELECT 1 FROM docs WHERE wid = ? AND kind = 'collections' AND id = ?").get(wid, doc)) throw httpError(404, 'Collection not found');
    return role;
  };
  route('GET', '/v1/workspaces/:wid/collections/:doc/access', ({ user, p }) => ({ ...db.collAccess(p.wid, p.doc), role: collection(p.wid, p.doc, user), roles: COLL_ROLES }));
  route('PUT', '/v1/workspaces/:wid/collections/:doc/access', ({ user, p, body }) => {
    if (collection(p.wid, p.doc, user) !== 'admin') throw httpError(403, 'Only admins of this collection can change who has access');
    const out = db.setCollAccess(p.wid, p.doc, { mode: body.mode, grants: body.grants }, user, String(body.device || user.device).slice(0, 80));
    return { ...out, role: db.collRole(p.wid, p.doc, user.id), roles: COLL_ROLES };
  });

  const handler = async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (status, obj) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify(obj));
    };
    try {
      if (url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end(`Portside sync server ${VERSION} (protocol ${PROTOCOL}). In Portside, click Sync in the status bar and enter this address.\n`);
      }
      const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
      if (!r) return send(routes.some((x) => x.re.test(url.pathname)) ? 405 : 404, { error: 'Not found' });
      const m = url.pathname.match(r.re);
      const p = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      let user = null;
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (r.auth) {
        user = db.userForToken(token);
        if (!user) return send(401, { error: 'Not signed in (token missing, expired or revoked)' });
      }
      const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {};
      const out = await r.handler({ req, user, token, p, body, query: url.searchParams });
      log(`${req.method} ${url.pathname} ${user?.username || '-'}`);
      send(200, out);
    } catch (e) {
      if (!e.status) console.error(e);
      send(e.status || 500, { error: e.status ? e.message : 'Internal error' });
    }
  };

  const tls = process.env.SYNC_TLS_CERT && process.env.SYNC_TLS_KEY ? { cert: fs.readFileSync(process.env.SYNC_TLS_CERT), key: fs.readFileSync(process.env.SYNC_TLS_KEY) } : null;
  const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
  return { server, db, tls: !!tls, close: () => new Promise((r) => server.close(() => (db.close(), r()))) };
}
