// Optional sync with a self-hosted Portside sync server (sync-server/, protocol in docs/SYNC.md).
// Nothing here runs unless the user connects to a server AND links a workspace: every workspace is local
// and private until then. Only collections, environments, globals and change requests are synced; history, responses,
// cookies, the vault, mocks and monitors stay on this computer.
//
// Each sync: pull what changed on the server since the last cursor, apply it (three-way merge against the
// last synced copy when both sides changed), then push local changes, each naming the server revision it
// is based on. The server refuses a push based on an old revision, so nobody silently overwrites anyone.
import os from 'node:os';
import { toSynced, fromSynced, same, e2eKey } from './transform.js';
import { merge3 } from './merge.js';
import { uid, cloneWithNewIds } from '../../shared/model.js';

export const SYNC_KINDS = ['collections', 'environments', 'globals', 'reviews'];
const PROTOCOL = 1;

class SyncError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/** What a collection role allows. viewer: read. tester: + send and run. editor: + change. admin: + delete, manage access. */
export function canRole(role, action) {
  const rank = { viewer: 0, tester: 1, editor: 2, admin: 3 }[role] ?? 3;
  return rank >= { read: 0, send: 1, edit: 2, delete: 3, manage: 3 }[action];
}

export class SyncEngine {
  constructor(store, { fetchImpl = globalThis.fetch, device = os.hostname() } = {}) {
    this.store = store;
    this.fetch = fetchImpl;
    this.device = device;
    this.locks = new Map(); // wid -> running sync promise
    this.versions = new Map(); // wid -> counter bumped when a sync changed local data (the UI reloads)
    this.keys = new Map();
    this.timer = null;
  }

  // ---------------- account ----------------
  account() {
    const rec = this.store.readSetting('syncAccount');
    const a = rec?.data ? this.store.cipher.decrypt(rec.data) : null;
    return a && a.server && a.token ? a : null;
  }
  setAccount(a) {
    this.store.writeSetting('syncAccount', { data: a ? this.store.cipher.encrypt(a) : null });
  }
  publicAccount() {
    const a = this.account();
    return a ? { server: a.server, user: a.user, device: a.device, orgs: a.orgs || [], connectedAt: a.connectedAt } : null;
  }

  async call(server, method, path, { token, body } = {}) {
    let r;
    try {
      r = await this.fetch(server + '/v1' + path, {
        method,
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30000),
      });
    } catch (e) {
      throw new SyncError(`Cannot reach the sync server at ${server} (${e.cause?.code || e.message})`, 502);
    }
    let data = null;
    try {
      data = await r.json();
    } catch {}
    if (!r.ok) throw new SyncError(data?.error || `Sync server answered ${r.status}`, r.status === 401 ? 401 : r.status >= 500 ? 502 : r.status);
    return data;
  }
  remote(method, path, body) {
    const a = this.account();
    if (!a) throw new SyncError('Not connected to a sync server', 409);
    return this.call(a.server, method, path, { token: a.token, body }).catch((e) => {
      if (e.status === 401) this.setAccount({ ...a, token: null, expired: true }); // signed out on the server
      throw e;
    });
  }

  static normalizeServer(url) {
    let u;
    try {
      u = new URL(/^https?:\/\//i.test(url) ? url : 'http://' + url);
    } catch {
      throw new SyncError('Enter the sync server address, e.g. http://sync.example.lan:4800');
    }
    return u.origin + u.pathname.replace(/\/+$/, '');
  }
  async probe(server) {
    server = SyncEngine.normalizeServer(server);
    const h = await this.call(server, 'GET', '/health');
    if (h?.server !== 'portside-sync' && h?.server !== 'dispatch-sync' /* servers from before the rename */) throw new SyncError('That address is not a Portside sync server');
    if (h.protocol !== PROTOCOL) throw new SyncError(`The server speaks sync protocol ${h.protocol}; this Portside needs ${PROTOCOL}`);
    return { ...h, server, insecure: server.startsWith('http://') && !/^http:\/\/(localhost|127\.|\[::1\])/.test(server) };
  }
  /** Signs in (or, on a new server, creates the first account and organization). The password is not kept. */
  async connect({ server, username, password, setup = false, org, setupToken, name }) {
    const h = await this.probe(server);
    const device = this.device;
    const out = setup
      ? await this.call(h.server, 'POST', '/setup', { body: { username, password, name, org, setupToken, device } })
      : await this.call(h.server, 'POST', '/auth/login', { body: { username, password, device } });
    const me = await this.call(h.server, 'GET', '/me', { token: out.token });
    this.setAccount({ server: h.server, token: out.token, user: me.user, orgs: me.orgs, device, connectedAt: Date.now() });
    return this.publicAccount();
  }
  async disconnect() {
    const a = this.account();
    if (a?.token) await this.call(a.server, 'POST', '/auth/logout', { token: a.token }).catch(() => {});
    this.setAccount(null);
    // links are kept (so signing in again resumes), but nothing syncs while signed out
  }
  async refreshMe() {
    const me = await this.remote('GET', '/me');
    const a = this.account();
    this.setAccount({ ...a, user: me.user, orgs: me.orgs });
    return me;
  }

  // ---------------- links ----------------
  link(wid) {
    return this.store.syncLink(wid);
  }
  saveLink(wid, link) {
    this.store.setSyncLink(wid, link);
  }
  key(link) {
    if (!link?.shareSecrets || !link.passphrase) return null;
    const k = `${link.remoteId}|${link.passphrase}`;
    if (!this.keys.has(k)) this.keys.set(k, e2eKey(link.passphrase, link.remoteId));
    return this.keys.get(k);
  }
  /** Links a local workspace to a new remote workspace (private to you) or to an existing one you can see. */
  async linkWorkspace(wid, { remoteId, name, orgId } = {}) {
    const a = this.account();
    if (!a) throw new SyncError('Connect to a sync server first', 409);
    if (this.link(wid)) throw new SyncError('This workspace is already linked');
    const info = remoteId ? await this.remote('GET', `/workspaces/${encodeURIComponent(remoteId)}`) : await this.remote('POST', '/workspaces', { name, orgId });
    if (this.store.syncLinks().some((l) => l.remoteId === info.id && l.server === a.server)) throw new SyncError('That server workspace is already linked to another local workspace');
    this.store.clearSyncBase(wid);
    this.saveLink(wid, { server: a.server, remoteId: info.id, remoteName: info.name, role: info.role, cursor: 0, auto: false, shareSecrets: false, passphrase: '', conflicts: [], access: {}, linkedAt: Date.now() });
    this.log(wid, { type: 'link', message: `Linked to “${info.name}” on ${a.server}` });
    return this.sync(wid, { reason: 'link' });
  }
  /** Creates a local workspace from a server workspace. */
  async cloneWorkspace(remoteId) {
    const info = await this.remote('GET', `/workspaces/${encodeURIComponent(remoteId)}`);
    const ws = this.store.createWorkspace(info.name, uid(), { seed: false });
    try {
      await this.linkWorkspace(ws.id, { remoteId });
    } catch (e) {
      this.store.deleteWorkspace(ws.id);
      throw e;
    }
    return ws;
  }
  unlink(wid) {
    const l = this.link(wid);
    if (!l) return;
    // collections you could only view or test were never yours to keep: they leave with the link
    const readOnly = Object.entries(l.access || {}).filter(([, a]) => !canRole(a.role, 'edit')).map(([id]) => id);
    this.store.tx(() => {
      for (const id of readOnly) if (this.store.get(wid, 'collections', id)) this.store.remove(wid, 'collections', id);
      this.saveLink(wid, null);
    });
    this.log(wid, { type: 'unlink', message: `Unlinked from “${l.remoteName}”. Local data was kept${readOnly.length ? `, except ${readOnly.length} collection(s) you could only view or test` : ''}; the server copy is unchanged.` });
  }

  /** The workspace is gone for you on the server (removed from it, its team or the organization). */
  lostWorkspace(wid, link) {
    const readOnly = Object.entries(link.access || {}).filter(([, a]) => !canRole(a.role, 'edit')).map(([id]) => id);
    if (!readOnly.length) return;
    this.store.tx(() => {
      for (const id of readOnly) {
        if (this.store.get(wid, 'collections', id)) this.applyLocal(wid, 'collections', id, null, link);
        this.store.deleteSyncBase(wid, 'collections', id);
        delete link.access[id];
      }
      this.saveLink(wid, link);
    });
  }

  // ---------------- collection roles ----------------
  /** Your role on a collection of a linked workspace, or null when nothing restricts it (not linked, or created here). */
  collectionRole(wid, collectionId) {
    const l = this.link(wid);
    return (l && collectionId && l.access?.[collectionId]?.role) || null;
  }
  /** action: 'send' (send and run requests), 'edit', 'delete', 'manage' (change who has access). */
  can(wid, collectionId, action) {
    const role = this.collectionRole(wid, collectionId);
    return role ? canRole(role, action) : true;
  }
  settings(wid, patch) {
    const l = this.link(wid);
    if (!l) throw new SyncError('This workspace is not linked', 404);
    const next = { ...l };
    if ('auto' in patch) next.auto = !!patch.auto;
    if ('shareSecrets' in patch) {
      next.shareSecrets = !!patch.shareSecrets;
      if (next.shareSecrets && !(patch.passphrase || l.passphrase)) throw new SyncError('Sharing secrets needs a passphrase that everyone on this workspace enters');
      if (!next.shareSecrets) next.passphrase = '';
    }
    if (patch.passphrase) {
      if (String(patch.passphrase).length < 8) throw new SyncError('Use a passphrase of at least 8 characters');
      next.passphrase = String(patch.passphrase);
    }
    this.saveLink(wid, next);
    if (this.key(next) !== this.key(l)) this.reopenSecrets(wid, l, next);
    if (next.shareSecrets !== l.shareSecrets) this.log(wid, { type: 'settings', message: next.shareSecrets ? 'Secret values are now shared, end-to-end encrypted with the workspace passphrase' : 'Secret values are no longer shared' });
    return this.publicLink(wid);
  }
  /** After the passphrase changes: documents unchanged since the last sync are re-read with the new key. */
  reopenSecrets(wid, before, after) {
    const oldKey = this.key(before);
    this.store.tx(() => {
      for (const b of this.store.syncBases(wid)) {
        if (b.deleted || !b.data) continue;
        const local = this.localDoc(wid, b.kind, b.id);
        if (local && same(toSynced(local, { key: oldKey, prev: b.data }), b.data)) this.applyLocal(wid, b.kind, b.id, b.data, after);
      }
    });
  }
  publicLink(wid) {
    const l = this.link(wid);
    if (!l) return null;
    const { passphrase, ...rest } = l;
    return { ...rest, hasPassphrase: !!passphrase };
  }

  // ---------------- local documents ----------------
  localDocs(wid) {
    const st = this.store.ws(wid);
    const out = [];
    for (const kind of ['collections', 'environments', 'reviews']) for (const d of st[kind] || []) out.push({ kind, id: d.id, doc: d });
    out.push({ kind: 'globals', id: 'globals', doc: { id: 'globals', name: 'Globals', values: st.globals?.values || [] } });
    return out;
  }
  localDoc(wid, kind, id) {
    if (kind === 'globals') return { id: 'globals', name: 'Globals', values: this.store.ws(wid).globals?.values || [] };
    return this.store.get(wid, kind, id);
  }
  applyLocal(wid, kind, id, synced, link) {
    const local = this.localDoc(wid, kind, id);
    if (synced == null) {
      if (kind === 'globals') this.store.setGlobals(wid, []);
      else if (local) this.store.remove(wid, kind, id);
    } else {
      const doc = fromSynced(synced, local, { key: this.key(link) });
      if (kind === 'globals') this.store.setGlobals(wid, doc.values || []);
      else this.store.put(wid, kind, { ...doc, id });
    }
    this.versions.set(wid, (this.versions.get(wid) || 0) + 1);
  }

  /** Local documents that differ from their last synced copy (what the next sync would push). */
  outgoing(wid, link = this.link(wid), stats = {}) {
    const key = this.key(link);
    const bases = new Map(this.store.syncBases(wid).map((b) => [`${b.kind}|${b.id}`, b]));
    const blocked = new Set((link?.conflicts || []).map((c) => `${c.kind}|${c.id}`));
    const out = [];
    const seen = new Set();
    for (const { kind, id, doc } of this.localDocs(wid)) {
      const k = `${kind}|${id}`;
      seen.add(k);
      const base = bases.get(k);
      const data = toSynced(doc, { key, prev: base?.data, stats });
      if (blocked.has(k)) continue;
      if (kind === 'globals' && !base && !data.values.length) continue;
      if (base && !base.deleted && same(data, base.data)) continue;
      out.push({ kind, id, op: 'put', baseRev: base?.rev || 0, data, name: doc.name });
    }
    for (const [k, b] of bases) if (!seen.has(k) && !b.deleted && !blocked.has(k)) out.push({ kind: b.kind, id: b.id, op: 'delete', baseRev: b.rev, name: b.data?.name });
    for (const c of out) c.denied = this.pushDenied(link, c);
    return out;
  }
  /** Why the server would refuse this change for your roles, or null. */
  pushDenied(link, c) {
    const wsEdit = ['editor', 'admin'].includes(link?.role);
    if (c.kind === 'reviews') return null; // anyone who can see the collection proposes and comments; the server checks the rest
    if (c.kind !== 'collections') return wsEdit ? null : 'you can only view this workspace';
    const role = link?.access?.[c.id]?.role;
    if (!role) return wsEdit ? null : 'only workspace editors can add collections'; // created on this computer
    if (c.op === 'delete') return canRole(role, 'delete') ? null : `only admins of this collection can delete it (you are a ${role})`;
    return canRole(role, 'edit') ? null : `you are a ${role} of this collection`;
  }

  /** Applies one document from the server. Returns what happened. */
  applyRemote(wid, link, rd) {
    const { kind, id } = rd;
    if (kind === 'reviews' && rd.hidden) {
      // a change request of a collection you can't see (any more)
      link.conflicts = link.conflicts.filter((c) => !(c.kind === kind && c.id === id));
      const had = !!(this.localDoc(wid, kind, id) || this.store.syncBase(wid, kind, id));
      if (this.localDoc(wid, kind, id)) this.applyLocal(wid, kind, id, null, link);
      this.store.deleteSyncBase(wid, kind, id);
      return had ? 'revoked' : 'same';
    }
    if (kind === 'collections') {
      link.access ||= {};
      if (rd.hidden) {
        // you no longer have access (or never had): drop the local copy, its sync state and any conflict
        const had = !!(this.localDoc(wid, kind, id) || this.store.syncBase(wid, kind, id) || link.access[id]);
        delete link.access[id];
        link.conflicts = link.conflicts.filter((c) => !(c.kind === kind && c.id === id));
        if (!had) return 'same';
        if (this.localDoc(wid, kind, id)) this.applyLocal(wid, kind, id, null, link);
        this.store.deleteSyncBase(wid, kind, id);
        return 'revoked';
      }
      if (rd.role) link.access[id] = { role: rd.role, mode: rd.mode || 'open' };
    }
    const remoteData = rd.deleted ? null : rd.data;
    const existing = link.conflicts.find((c) => c.kind === kind && c.id === id);
    if (existing) {
      Object.assign(existing, { remoteRev: rd.rev, remoteDeleted: rd.deleted, theirs: remoteData });
      return 'conflict';
    }
    const base = this.store.syncBase(wid, kind, id);
    // our own push coming back in the feed: nothing new (local edits since then are pushed as usual)
    if (base && base.rev === rd.rev && !!base.deleted === !!rd.deleted) return 'same';
    const baseData = base && !base.deleted ? base.data : null;
    const local = this.localDoc(wid, kind, id);
    const localData = local ? toSynced(local, { key: this.key(link), prev: baseData ?? remoteData }) : null;
    const setBase = () => this.store.setSyncBase(wid, kind, id, { rev: rd.rev, deleted: rd.deleted, data: remoteData });
    if (kind === 'globals' && !base && localData && !localData.values.length) {
      this.applyLocal(wid, kind, id, remoteData, link);
      setBase();
      return 'pulled';
    }
    if (same(localData, remoteData)) return setBase(), 'same';
    if (same(localData, baseData)) {
      this.applyLocal(wid, kind, id, remoteData, link);
      setBase();
      return 'pulled';
    }
    let paths = [];
    if (localData && remoteData) {
      const m = merge3(baseData ?? undefined, localData, remoteData);
      if (!m.conflicts.length) {
        this.applyLocal(wid, kind, id, m.value, link);
        setBase(); // the merged result differs from the server copy, so it is pushed next
        return 'merged';
      }
      paths = m.conflicts.map((c) => c.path);
    }
    link.conflicts.push({
      kind,
      id,
      name: local?.name || remoteData?.name || base?.data?.name || id,
      remoteRev: rd.rev,
      remoteDeleted: rd.deleted,
      mine: localData,
      theirs: remoteData,
      base: baseData,
      paths,
      reason: !localData ? 'You deleted it here; it was changed on the server' : !remoteData ? 'It was deleted on the server; you changed it here' : 'Changed here and on the server',
      at: Date.now(),
    });
    return 'conflict';
  }

  // ---------------- sync ----------------
  sync(wid, opts) {
    if (this.locks.has(wid)) return this.locks.get(wid);
    const p = this.#sync(wid, opts).finally(() => this.locks.delete(wid));
    this.locks.set(wid, p);
    return p;
  }
  async #sync(wid, { reason = 'manual' } = {}) {
    const a = this.account();
    if (!a) throw new SyncError(this.store.readSetting('syncAccount')?.data ? 'Signed out of the sync server: sign in again from Sync in the status bar' : 'Not connected to a sync server', 409);
    let link = this.link(wid);
    if (!link) throw new SyncError('This workspace is not linked to the sync server', 404);
    if (link.server !== a.server) throw new SyncError(`This workspace is linked to ${link.server}, but you are signed in to ${a.server}`, 409);
    const stats = { pulled: 0, merged: 0, pushed: 0, deleted: 0, conflicts: 0, revoked: 0, refused: 0 };
    const started = Date.now();
    try {
      let info;
      try {
        info = await this.remote('GET', `/workspaces/${encodeURIComponent(link.remoteId)}`);
      } catch (e) {
        if (e.status === 404) this.lostWorkspace(wid, link);
        throw e.status === 404 ? new SyncError(`You no longer have access to “${link.remoteName}” on the sync server. Collections you could only view or test were removed from this computer; the rest is kept here.`, 404) : e;
      }
      link = { ...link, role: info.role, remoteName: info.name, visibility: info.visibility };
      for (let round = 0; round < 3; round++) {
        const { cursor, docs } = await this.remote('GET', `/workspaces/${encodeURIComponent(link.remoteId)}/changes?since=${link.cursor || 0}`);
        this.store.tx(() => {
          for (const rd of docs) {
            const r = this.applyRemote(wid, link, rd);
            if (r === 'pulled') stats[rd.deleted ? 'deleted' : 'pulled']++;
            if (r === 'merged') stats.merged++;
            if (r === 'revoked') stats.revoked++;
          }
        });
        link.cursor = cursor;
        this.saveLink(wid, link);
        // only what your roles allow is sent; the rest stays on this computer (and the server would refuse it anyway)
        const changes = this.outgoing(wid, link).filter((c) => !c.denied);
        if (!changes.length) break;
        const res = await this.remote('POST', `/workspaces/${encodeURIComponent(link.remoteId)}/push`, { device: this.device, changes: changes.map(({ name, denied, ...c }) => c) });
        let conflicted = false;
        this.store.tx(() => {
          res.results.forEach((r, i) => {
            const c = changes[i];
            if (r.status === 'ok') {
              this.store.setSyncBase(wid, c.kind, c.id, { rev: r.rev, deleted: c.op === 'delete', data: c.op === 'delete' ? null : c.data });
              if (c.kind === 'collections' && r.role) (link.access ||= {})[c.id] = { role: r.role, mode: r.mode || 'closed' };
              if (c.kind === 'collections' && c.op === 'delete') delete link.access?.[c.id];
              stats.pushed++;
            } else if (r.status === 'forbidden') {
              stats.refused++;
              link.refused = { name: c.name || c.id, message: r.message, at: Date.now() };
            } else conflicted = true; // someone pushed in between: pull it on the next round
          });
        });
        if (!conflicted) break;
      }
      stats.conflicts = link.conflicts.length;
      link.lastSync = Date.now();
      link.lastError = null;
      link.lastSeq = this.store.lastChangeSeq(wid);
      this.saveLink(wid, link);
      const changed = stats.pulled + stats.merged + stats.pushed + stats.deleted + stats.revoked;
      if (changed || stats.conflicts || reason !== 'auto') this.log(wid, { type: 'sync', reason, ...stats, ms: Date.now() - started });
      return { ...stats, dataVersion: this.versions.get(wid) || 0, link: this.publicLink(wid), readOnly: !['editor', 'admin'].includes(link.role) };
    } catch (e) {
      this.store.cache.delete(wid); // a rolled-back apply may have left the in-memory copy ahead of the database
      const cur = this.link(wid);
      if (cur) this.saveLink(wid, { ...cur, lastError: e.message, lastErrorAt: Date.now() });
      this.log(wid, { type: 'error', reason, message: e.message });
      throw e;
    }
  }

  /** mine: keep this computer's version (pushed next). theirs: take the server's. both: keep mine as a copy, take theirs. */
  async resolve(wid, { kind, id, choice }) {
    const link = this.link(wid);
    const i = link?.conflicts.findIndex((c) => c.kind === kind && c.id === id) ?? -1;
    if (i < 0) throw new SyncError('No such conflict', 404);
    const c = link.conflicts[i];
    this.store.tx(() => {
      if (choice === 'both') {
        if (kind === 'globals') throw new SyncError('Globals cannot be duplicated; keep yours or theirs');
        const mine = this.localDoc(wid, kind, id);
        if (mine) {
          const copy = kind === 'collections' ? { ...cloneWithNewIds(mine), name: `${mine.name} (my copy)` } : { ...structuredClone(mine), id: uid(), name: `${mine.name} (my copy)` };
          this.store.put(wid, kind, copy);
        }
        this.applyLocal(wid, kind, id, c.theirs, link);
      } else if (choice === 'theirs') this.applyLocal(wid, kind, id, c.theirs, link);
      else if (choice !== 'mine') throw new SyncError('Choose mine, theirs or both');
      this.store.setSyncBase(wid, kind, id, { rev: c.remoteRev, deleted: c.remoteDeleted, data: c.theirs });
      link.conflicts.splice(i, 1);
      this.saveLink(wid, link);
    });
    this.log(wid, { type: 'resolve', message: `Conflict in “${c.name}” resolved: ${{ mine: 'kept this computer’s version', theirs: 'took the server’s version', both: 'kept both' }[choice]}` });
    return this.sync(wid, { reason: 'resolve' });
  }

  log(wid, entry) {
    try {
      this.store.addSyncLog(wid, { ts: Date.now(), ...entry });
    } catch {}
  }

  /** Status for the UI: link, pending changes, secrets that stay local, conflicts, recent log. */
  status(wid) {
    const link = this.link(wid);
    const stats = {};
    const all = link ? this.outgoing(wid, link, stats) : [];
    const pending = all.filter((c) => !c.denied);
    return {
      account: this.publicAccount(),
      expired: !!this.store.readSetting('syncAccount')?.data && !this.account(),
      link: this.publicLink(wid),
      pending: pending.map(({ kind, id, op, name }) => ({ kind, id, op, name })),
      notSent: all.filter((c) => c.denied).map(({ kind, id, op, name, denied }) => ({ kind, id, op, name, reason: denied })),
      access: link?.access || {},
      secrets: { keptLocal: stats.secretsKept || 0, shared: stats.secretsShared || 0, keyMismatch: stats.keyMismatch || 0 },
      conflicts: (link?.conflicts || []).map(({ base, ...c }) => c),
      log: this.store.syncLog(wid),
      dataVersion: this.versions.get(wid) || 0,
      syncing: this.locks.has(wid),
    };
  }

  // ---------------- optional automatic sync ----------------
  /** Every few seconds: linked workspaces with auto-sync on sync after local edits settle, and at least every 30 s. */
  startAuto({ tick = 5000, every = 30000, settle = 2000 } = {}) {
    clearInterval(this.timer);
    const seen = new Map();
    this.timer = setInterval(() => {
      if (!this.account()) return;
      for (const l of this.store.syncLinks()) {
        if (!l.auto || this.locks.has(l.wid) || !this.store.hasWorkspace(l.wid)) continue;
        const seq = this.store.lastChangeSeq(l.wid);
        const prev = seen.get(l.wid);
        if (!prev || prev.seq !== seq) seen.set(l.wid, { seq, at: Date.now() });
        const editedAndSettled = seq !== l.lastSeq && Date.now() - seen.get(l.wid).at >= settle;
        const backoff = l.lastErrorAt && Date.now() - l.lastErrorAt < 60000;
        if (!backoff && (editedAndSettled || Date.now() - (l.lastSync || 0) >= every)) this.sync(l.wid, { reason: 'auto' }).catch(() => {});
      }
    }, tick);
    this.timer.unref?.();
  }
  stop() {
    clearInterval(this.timer);
  }
}
