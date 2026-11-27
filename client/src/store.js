import { create } from 'zustand';
import { api, downloadUrl } from './api.js';
import {
  uid,
  newRequest,
  newWsRequest,
  newFolder,
  newCollection,
  newEnvironment,
  findItem,
  findPath,
  removeItem,
  insertItem,
  cloneWithNewIds,
  normalizeRequest,
  walk,
} from '@shared/model.js';
import { forkCollection, newChangeRequest, updateFork, mergeCollections } from '@shared/review.js';

// UI state (open tabs and drafts, layout, preferences). Kept in localStorage for speed and mirrored to the
// local server (encrypted in the database), because the desktop app's port, and with it this page's
// localStorage, can change between launches. Each key carries the time of its last change; the newer copy wins.
const TS_KEY = '__dispatch_ts';
const readTs = () => {
  try {
    return JSON.parse(localStorage.getItem(TS_KEY) || '{}');
  } catch {
    return {};
  }
};
let pending = {};
let pushTimer = null;
const pushUi = (keepalive = false) => {
  clearTimeout(pushTimer);
  const set = pending;
  pending = {};
  if (!Object.keys(set).length) return;
  fetch('/api/ui-state', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ set }), keepalive: keepalive && JSON.stringify(set).length < 60000 }).catch(() => {
    pending = { ...set, ...pending }; // retry with the next change
  });
};
const LS = {
  get(k, d) {
    try {
      const v = localStorage.getItem(k);
      return v ? JSON.parse(v) : d;
    } catch {
      return d;
    }
  },
  set(k, v) {
    const t = Date.now();
    try {
      localStorage.setItem(k, JSON.stringify(v));
      const ts = readTs();
      ts[k] = t;
      localStorage.setItem(TS_KEY, JSON.stringify(ts));
    } catch {}
    pending[k] = { v, t };
    clearTimeout(pushTimer);
    pushTimer = setTimeout(pushUi, 500);
  },
  /** send queued changes now (page hide / unload) */
  flush: () => pushUi(true),
  /** Merge the server copy into localStorage (newer wins) and send back what only this browser has. */
  async hydrate() {
    let server = {};
    try {
      const r = await fetch('/api/ui-state');
      if (r.ok) server = await r.json();
    } catch {
      return;
    }
    const ts = readTs();
    for (const [k, { v, t }] of Object.entries(server)) {
      if ((ts[k] || 0) >= t) continue;
      try {
        localStorage.setItem(k, JSON.stringify(v));
        ts[k] = t;
      } catch {}
    }
    for (const [k, t] of Object.entries(ts)) {
      if (server[k] && server[k].t >= t) continue;
      try {
        pending[k] = { v: JSON.parse(localStorage.getItem(k)), t };
      } catch {}
    }
    try {
      localStorage.setItem(TS_KEY, JSON.stringify(ts));
    } catch {}
    pushUi();
  },
};
export { LS };

const snap = (x) => JSON.stringify(x);
const clone = (x) => structuredClone(x);
export const isDirty = (t) => t.saved != null && snap(t.draft) !== t.saved;

const collectionDraft = (c) => ({ id: c.id, name: c.name, description: c.description || '', auth: c.auth, scripts: c.scripts || { pre: '', test: '' }, variables: c.variables || [] });
/** The request side of a saved example: method, URL, headers, query params and body as written (variables unresolved,
 *  so no secret values are copied into the collection). `body` stays a string, as mocks and Postman export expect. */
const exampleRequest = (d) => {
  const b = d.body || {};
  const rows = (list) => (list || []).filter((r) => r.enabled !== false && r.key);
  let body = '';
  if (b.mode === 'raw') body = b.raw || '';
  else if (b.mode === 'urlencoded') body = rows(b.urlencoded).map((r) => `${encodeURIComponent(r.key)}=${encodeURIComponent(r.value ?? '')}`).join('&');
  else if (b.mode === 'formdata') body = rows(b.formdata).map((r) => `${r.key}: ${r.type === 'file' ? `<file ${r.fileName || ''}>` : r.value ?? ''}`).join('\n');
  else if (b.mode === 'graphql') body = JSON.stringify({ query: b.graphql?.query || '', variables: b.graphql?.variables || undefined }, null, 2);
  else if (b.mode === 'binary') body = b.binary?.fileName ? `<file ${b.binary.fileName}>` : '';
  return {
    method: d.method,
    url: d.url,
    headers: rows(d.headers).map((r) => ({ id: uid(), key: r.key, value: r.value ?? '', enabled: true })),
    params: rows(d.params).map((r) => ({ id: uid(), key: r.key, value: r.value ?? '', enabled: true })),
    bodyMode: b.mode || 'none',
    rawLang: b.mode === 'raw' ? b.rawLang : undefined,
    body,
  };
};
const folderDraft = (f) => ({ id: f.id, name: f.name, description: f.description || '', auth: f.auth, scripts: f.scripts || { pre: '', test: '' } });

let tabSaveTimer;
const restored = new Set();

export const useStore = create((set, get) => ({
  ready: false,
  workspaces: [],
  reviews: [], // change requests of this workspace's collections (shared/review.js)
  wid: null,
  collections: [],
  environments: [],
  globals: { values: [] },
  mocks: [],
  monitors: [],
  history: [],
  settings: {},
  activeEnvId: null,
  tabs: [],
  activeTabId: null,
  sidebar: LS.get('sidebar', 'collections'),
  sidebarWidth: LS.get('sidebarWidth', 300),
  sidebarCollapsed: LS.get('sidebarCollapsed', false),
  consoleLogs: [],
  consoleOpen: false,
  modal: null,
  toasts: [],
  sync: null, // status of the optional sync for the current workspace (see components/SyncModal.jsx)
  expanded: LS.get('expanded', {}),
  theme: LS.get('theme', 'dark'),

  // ---------------- boot ----------------
  async init() {
    await LS.hydrate();
    // preferences read when the store was created may be stale before hydration
    set({ sidebar: LS.get('sidebar', 'collections'), sidebarWidth: LS.get('sidebarWidth', 300), sidebarCollapsed: LS.get('sidebarCollapsed', false), expanded: LS.get('expanded', {}), theme: LS.get('theme', 'dark') });
    const [workspaces, settings, storage] = await Promise.all([api.workspaces(), api.settings(), api.storage().catch(() => null)]);
    set({ storage });
    const saved = LS.get('wid', null);
    const wid = workspaces.some((w) => w.id === saved) ? saved : workspaces[0].id;
    set({ workspaces, settings });
    get().loadVaultKeys();
    await get().loadWorkspace(wid);
    set({ ready: true });
  },

  /** Sync status of the current workspace; reloads the workspace when a sync changed local data. */
  async loadSync() {
    const wid = get().wid;
    if (!wid) return;
    let st;
    try {
      st = await api.syncStatus(wid);
    } catch {
      return;
    }
    if (get().wid !== wid) return;
    st.wid = wid;
    const prev = get().sync;
    set({ sync: st });
    if (prev && prev.wid === wid && st.dataVersion !== prev.dataVersion) await get().reloadAfterSync();
    else if (st.link && (!prev || prev.wid !== wid)) get().closeOrphanTabs();
  },
  async reloadAfterSync() {
    const wid = get().wid;
    get().flushTabs();
    const st = await api.state(wid);
    set({ collections: st.collections, environments: st.environments, globals: st.globals || { values: [] } });
    get().closeOrphanTabs();
    get().resyncCleanTabs();
  },
  /**
   * A synced collection that is gone (deleted, or no longer shared with you) takes its open tabs with it, so nothing
   * of it stays usable on this computer. Also run when a linked workspace opens: tabs are restored from saved UI state.
   */
  closeOrphanTabs() {
    const ids = new Set(get().collections.map((c) => c.id));
    const gone = get().tabs.filter((t) => t.collectionId && !ids.has(t.collectionId) && ['request', 'ws', 'collection', 'folder', 'example', 'runner'].includes(t.kind));
    if (!gone.length) return;
    get().closeTabs(gone.map((t) => t.id), true);
    get().toast(`${gone.length} tab(s) closed: their collection is no longer available to you`);
  },
  async afterSync(r) {
    await get().loadSync();
    if (r && (r.pulled || r.merged || r.deleted || r.revoked)) await get().reloadAfterSync();
    return r;
  },
  async syncNow() {
    const r = await api.syncNow(get().wid);
    await get().afterSync(r);
    const parts = [r.pulled && `${r.pulled} received`, r.merged && `${r.merged} merged`, r.pushed && `${r.pushed} sent`, r.deleted && `${r.deleted} deleted`, r.revoked && `${r.revoked} removed (no longer shared with you)`, r.refused && `${r.refused} not accepted by the server`].filter(Boolean);
    get().toast(r.conflicts ? `${r.conflicts} conflict(s) need your choice` : parts.length ? 'Synced: ' + parts.join(', ') : 'Up to date', r.conflicts ? 'error' : 'success');
    return r;
  },
  async resolveConflict(kind, id, choice) {
    const r = await api.syncResolve(get().wid, { kind, id, choice });
    await get().loadSync();
    await get().reloadAfterSync();
    return r;
  },

  async loadWorkspace(wid) {
    if (get().wid) get().flushTabs();
    const [st, history] = await Promise.all([api.state(wid), api.history(wid).catch(() => [])]);
    LS.set('wid', wid);
    const tabsSaved = LS.get('tabs:' + wid, { tabs: [], activeTabId: null });
    const tabs = (tabsSaved.tabs || []).filter((t) => t.kind !== 'runner').map((t) => ({ ...t, loading: false, result: null }));
    const envId = LS.get('env:' + wid, null);
    set({
      wid,
      collections: st.collections,
      environments: st.environments,
      globals: st.globals || { values: [] },
      mocks: st.mocks,
      monitors: st.monitors,
      reviews: st.reviews || [],
      history,
      tabs,
      activeTabId: tabs.some((t) => t.id === tabsSaved.activeTabId) ? tabsSaved.activeTabId : tabs[0]?.id || null,
      activeEnvId: st.environments.some((e) => e.id === envId) ? envId : null,
      sync: null,
    });
    get().resyncCleanTabs();
    get().loadSync();
  },

  /** Tabs restored from localStorage without unsaved edits are refreshed from the server copy
   *  (scripts, runs or another window may have changed it since the tab was saved). */
  resyncCleanTabs() {
    const { environments, globals, collections } = get();
    for (const e of environments) get().syncTab('environment', e.id, e);
    get().syncTab('globals', 'globals', { values: globals.values || [] });
    for (const c of collections) get().syncTab('collection', c.id, collectionDraft(c));
    for (const t of get().tabs) {
      if (!t.collectionId || isDirty(t) || !['request', 'folder', 'ws'].includes(t.kind)) continue;
      const col = collections.find((c) => c.id === t.collectionId);
      const item = col && findItem(col, t.refId);
      if (!item) continue;
      get().syncTab(t.kind, t.refId, t.kind === 'folder' ? folderDraft(item) : t.kind === 'ws' ? clone(item) : normalizeRequest(clone(item)));
    }
  },

  persistTabs() {
    clearTimeout(tabSaveTimer);
    tabSaveTimer = setTimeout(() => get().flushTabs(), 250);
  },
  /** Write open tabs (with unsaved drafts) to localStorage right away. */
  flushTabs() {
    clearTimeout(tabSaveTimer);
    const { wid, tabs, activeTabId } = get();
    if (!wid) return;
    LS.set('tabs:' + wid, { tabs: tabs.map(({ result, loading, execId, ws, wsLog, run, viewing, ...t }) => t), activeTabId });
  },
  revertTab(id) {
    const t = get().tabs.find((x) => x.id === (id ?? get().activeTabId));
    if (!t || t.saved == null) return;
    get().setTab(t.id, { draft: JSON.parse(t.saved) });
    get().toast('Changes reverted');
  },

  // ---------------- small ui helpers ----------------
  toast(message, type = 'info') {
    const id = uid();
    set((s) => ({ toasts: [...s.toasts, { id, message, type }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), type === 'error' ? 6000 : 3000);
  },
  openModal: (modal) => set({ modal }),
  closeModal: () => set({ modal: null }),
  setSidebar(s) {
    LS.set('sidebar', s);
    set({ sidebar: s, sidebarCollapsed: false });
    LS.set('sidebarCollapsed', false);
  },
  setSidebarCollapsed(v) {
    // in a narrow window the sidebar is a temporary overlay: opening/closing it is not the saved preference
    if (!window.matchMedia('(max-width: 760px)').matches) LS.set('sidebarCollapsed', v);
    set({ sidebarCollapsed: v });
  },
  setSidebarWidth(w) {
    LS.set('sidebarWidth', w);
    set({ sidebarWidth: w });
  },
  setTheme(theme) {
    LS.set('theme', theme);
    set({ theme });
  },
  toggleExpanded(id, value) {
    const expanded = { ...get().expanded, [id]: value ?? !get().expanded[id] };
    LS.set('expanded', expanded);
    set({ expanded });
  },
  addConsole(entries) {
    set((s) => ({ consoleLogs: [...s.consoleLogs, ...entries].slice(-2000) }));
  },
  clearConsole: () => set({ consoleLogs: [] }),
  toggleConsole: (v) => set((s) => ({ consoleOpen: v ?? !s.consoleOpen })),
  async refreshHistory() {
    set({ history: await api.history(get().wid) });
  },

  // ---------------- workspaces ----------------
  async createWorkspace(name) {
    const w = await api.createWorkspace(name);
    set((s) => ({ workspaces: [...s.workspaces, w] }));
    await get().loadWorkspace(w.id);
  },
  async renameWorkspace(id, name) {
    await api.renameWorkspace(id, name);
    set((s) => ({ workspaces: s.workspaces.map((w) => (w.id === id ? { ...w, name } : w)) }));
  },
  async deleteWorkspace(id) {
    await api.deleteWorkspace(id);
    const workspaces = get().workspaces.filter((w) => w.id !== id);
    set({ workspaces });
    if (get().wid === id) await get().loadWorkspace(workspaces[0].id);
  },

  // ---------------- tabs ----------------
  tab: (id) => get().tabs.find((t) => t.id === (id ?? get().activeTabId)),

  openTab(spec) {
    const existing = spec.refId && get().tabs.find((t) => t.kind === spec.kind && t.refId === spec.refId);
    if (existing) {
      set({ activeTabId: existing.id });
      get().persistTabs();
      return existing.id;
    }
    const tab = { id: uid(), ui: {}, saved: spec.draft ? snap(spec.draft) : null, ...spec };
    set((s) => {
      const i = s.tabs.findIndex((t) => t.id === s.activeTabId);
      const tabs = [...s.tabs];
      tabs.splice(i + 1, 0, tab);
      return { tabs, activeTabId: tab.id };
    });
    get().persistTabs();
    return tab.id;
  },
  activateTab(id) {
    set({ activeTabId: id });
    get().persistTabs();
  },
  setTab(id, patch) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...(typeof patch === 'function' ? patch(t) : patch) } : t)) }));
    get().persistTabs();
  },
  setTabUi(id, patch) {
    get().setTab(id, (t) => ({ ui: { ...t.ui, ...patch } }));
  },
  updateDraft(id, fn) {
    set((s) => ({
      tabs: s.tabs.map((t) => {
        if (t.id !== id) return t;
        const d = clone(t.draft);
        const r = fn(d);
        return { ...t, draft: r === undefined ? d : r };
      }),
    }));
    get().persistTabs();
  },
  closeTab(id, force = false) {
    const t = get().tabs.find((x) => x.id === id);
    if (!t) return;
    if (!force && isDirty(t)) {
      get().openModal({ type: 'unsaved', tabId: id });
      return;
    }
    t.ws?.close?.();
    // remember it for "Reopen closed tab" (without the response, which can be large)
    if (t.kind !== 'runner') {
      const { result, loading, ws, wsLog, run, ...keep } = t;
      set((s) => ({ closedTabs: [keep, ...s.closedTabs.filter((x) => x.id !== t.id)].slice(0, 20) }));
    }
    set((s) => {
      const i = s.tabs.findIndex((x) => x.id === id);
      const tabs = s.tabs.filter((x) => x.id !== id);
      let activeTabId = s.activeTabId;
      if (activeTabId === id) activeTabId = tabs[Math.min(i, tabs.length - 1)]?.id || null;
      return { tabs, activeTabId };
    });
    get().persistTabs();
  },
  closedTabs: [],
  reopenClosedTab() {
    const [t, ...rest] = get().closedTabs;
    if (!t) return false;
    set({ closedTabs: rest });
    if (get().tabs.some((x) => x.id === t.id)) return get().activateTab(t.id);
    set((s) => ({ tabs: [...s.tabs, t], activeTabId: t.id }));
    get().persistTabs();
  },
  closeOtherTabs(id) {
    get().closeTabs(get().tabs.filter((t) => t.id !== id).map((t) => t.id));
  },
  /** Closes the given tabs; tabs with unsaved changes stay open unless force is set. */
  closeTabs(ids, force = false) {
    let kept = 0;
    for (const id of ids) {
      const t = get().tabs.find((x) => x.id === id);
      if (!t) continue;
      if (!force && isDirty(t)) kept++;
      else get().closeTab(id, true);
    }
    if (kept) get().toast(`${kept} tab${kept > 1 ? 's' : ''} with unsaved changes kept open`);
  },
  moveTab(fromId, toId) {
    set((s) => {
      const tabs = [...s.tabs];
      const from = tabs.findIndex((t) => t.id === fromId);
      const to = tabs.findIndex((t) => t.id === toId);
      if (from < 0 || to < 0) return {};
      tabs.splice(to, 0, tabs.splice(from, 1)[0]);
      return { tabs };
    });
    get().persistTabs();
  },

  newRequestTab(kind = 'request', partial = {}) {
    const draft = kind === 'ws' ? newWsRequest(partial) : newRequest(partial);
    return get().openTab({ kind, refId: draft.id, collectionId: null, draft, isNew: true });
  },

  openItem(collectionId, itemId) {
    const col = get().collections.find((c) => c.id === collectionId);
    if (!col) return;
    if (col.id === itemId) return get().openTab({ kind: 'collection', refId: col.id, collectionId: col.id, draft: collectionDraft(col) });
    const path = findPath(col, itemId);
    if (!path) return;
    const item = path[path.length - 1];
    const parentId = path[path.length - 2]?.id;
    if (item.type === 'folder') return get().openTab({ kind: 'folder', refId: item.id, collectionId, parentId, draft: folderDraft(item) });
    if (item.type === 'ws') return get().openTab({ kind: 'ws', refId: item.id, collectionId, parentId, draft: clone(item) });
    return get().openTab({ kind: 'request', refId: item.id, collectionId, parentId, draft: normalizeRequest(clone(item)) });
  },

  openEnvironment(id) {
    const env = get().environments.find((e) => e.id === id);
    if (env) get().openTab({ kind: 'environment', refId: id, draft: clone(env) });
  },
  openGlobals() {
    get().openTab({ kind: 'globals', refId: 'globals', draft: { values: clone(get().globals.values || []) } });
  },
  openRunner(collectionId, folderId = null) {
    return get().openTab({ kind: 'runner', refId: 'runner:' + collectionId + ':' + (folderId || ''), collectionId, draft: null, ui: { folderId } });
  },
  openMock(id) {
    const m = get().mocks.find((x) => x.id === id);
    if (m) get().openTab({ kind: 'mock', refId: id, draft: clone(m) });
  },
  openMonitor(id) {
    const m = get().monitors.find((x) => x.id === id);
    if (m) get().openTab({ kind: 'monitor', refId: id, draft: clone(m) });
  },
  openExample(collectionId, requestId, exampleId) {
    const col = get().collections.find((c) => c.id === collectionId);
    const req = col && findItem(col, requestId);
    const ex = req?.examples?.find((e) => e.id === exampleId);
    if (ex) get().openTab({ kind: 'example', refId: exampleId, collectionId, parentId: requestId, draft: clone(ex) });
  },

  /** sync non-dirty open tabs after an out-of-band change */
  syncTab(kind, refId, draft) {
    set((s) => ({
      tabs: s.tabs.map((t) => (t.kind === kind && t.refId === refId && !isDirty(t) ? { ...t, draft: clone(draft), saved: snap(draft) } : t)),
    }));
  },

  async saveTab(id) {
    const t = get().tabs.find((x) => x.id === (id ?? get().activeTabId));
    if (!t || !t.draft) return;
    const { wid } = get();
    const markSaved = (extra = {}) => get().setTab(t.id, { saved: snap(t.draft), isNew: false, ...extra });
    try {
      switch (t.kind) {
        case 'request':
        case 'ws': {
          const col = t.collectionId && get().collections.find((c) => c.id === t.collectionId);
          if (!col || !findItem(col, t.draft.id)) return get().openModal({ type: 'save', tabId: t.id });
          await get().mutateCollection(t.collectionId, (c) => {
            const it = findItem(c, t.draft.id);
            const examples = it.examples;
            for (const k of Object.keys(it)) delete it[k];
            Object.assign(it, clone(t.draft), t.kind === 'request' ? { examples: examples || t.draft.examples || [] } : {});
          });
          markSaved();
          break;
        }
        case 'collection':
          await get().mutateCollection(t.refId, (c) => Object.assign(c, clone(t.draft)));
          markSaved();
          break;
        case 'folder':
          await get().mutateCollection(t.collectionId, (c) => Object.assign(findItem(c, t.refId), clone(t.draft)));
          markSaved();
          break;
        case 'example':
          await get().mutateCollection(t.collectionId, (c) => {
            const r = findItem(c, t.parentId);
            const i = r.examples.findIndex((e) => e.id === t.refId);
            if (i >= 0) r.examples[i] = clone(t.draft);
          });
          markSaved();
          break;
        case 'environment':
          await api.put(wid, 'environments', t.draft);
          set((s) => ({ environments: s.environments.map((e) => (e.id === t.refId ? clone(t.draft) : e)) }));
          markSaved();
          break;
        case 'globals':
          await api.putGlobals(wid, t.draft.values);
          set({ globals: { values: clone(t.draft.values) } });
          markSaved();
          break;
        case 'mock':
        case 'monitor': {
          const kind = t.kind + 's';
          const saved = await api.put(wid, kind, t.draft);
          set((s) => ({ [kind]: s[kind].map((m) => (m.id === t.refId ? saved : m)) }));
          markSaved();
          break;
        }
      }
      get().toast('Saved');
    } catch (e) {
      get().toast('Save failed: ' + e.message, 'error');
    }
  },

  async saveRequestTo(tabId, collectionId, parentId, name) {
    const t = get().tabs.find((x) => x.id === tabId);
    if (!t) return;
    const draft = { ...clone(t.draft), name: name || t.draft.name };
    const col = get().collections.find((c) => c.id === collectionId);
    if (col && findItem(col, draft.id)) draft.id = uid(); // saving a copy ("Save As")
    await get().mutateCollection(collectionId, (c) => insertItem(c, parentId || c.id, draft));
    get().setTab(tabId, { draft, refId: draft.id, collectionId, parentId: parentId || collectionId, saved: snap(draft), isNew: false });
    if (parentId) get().toggleExpanded(parentId, true);
    get().toggleExpanded(collectionId, true);
    get().toast(`Saved to ${col?.name || 'collection'}`);
  },

  // ---------------- collections ----------------
  async mutateCollection(colId, fn) {
    const col = get().collections.find((c) => c.id === colId);
    if (!col) throw new Error('Collection not found');
    const c = clone(col);
    fn(c);
    set((s) => ({ collections: s.collections.map((x) => (x.id === colId ? c : x)) }));
    await api.put(get().wid, 'collections', c);
    return c;
  },
  // ---------------- forks and change requests ----------------
  /** A fork's original (in this workspace or another one) and the change requests made from the fork. */
  async forkOrigin(fork) {
    const { wid } = get();
    const owid = fork?.forkOf?.workspaceId || wid;
    let st = owid === wid ? { collections: get().collections, reviews: get().reviews } : null;
    if (!st) st = await api.state(owid).catch(() => null);
    const workspace = get().workspaces.find((w) => w.id === owid);
    if (!st) return { wid: owid, workspace, original: null, reviews: [] };
    return { wid: owid, workspace, original: st.collections.find((c) => c.id === fork.forkOf.collectionId) || null, reviews: (st.reviews || []).filter((r) => r.source?.collectionId === fork.id) };
  },
  async forkCollection(colId, { name, workspaceId } = {}) {
    const { wid } = get();
    const col = get().collections.find((c) => c.id === colId);
    const fork = forkCollection(col, { workspaceId: wid, name });
    const target = workspaceId || wid;
    await api.put(target, 'collections', fork);
    if (target === wid) set((s) => ({ collections: [...s.collections, fork] }));
    else await get().loadWorkspace(target);
    get().toast(`Forked ${col.name}: change it freely, then propose your changes from its Change requests tab`, 'success');
    get().openCollectionTab(fork.id, 'changes');
    return fork;
  },
  /** Opens a collection's tab on one of its sub-tabs (overview, changes, spec…). */
  openCollectionTab(colId, sub) {
    get().openItem(colId, colId);
    const t = get().tabs.find((x) => x.kind === 'collection' && x.refId === colId);
    if (t && sub) get().setTabUi(t.id, { tab: sub });
  },
  /** Proposes a fork's changes: a new change request, or the fork's open one brought up to date. */
  async proposeChanges(forkId, { title, description }) {
    const fork = get().collections.find((c) => c.id === forkId);
    const origin = await get().forkOrigin(fork);
    const author = await api.me().catch(() => null);
    const open = origin.reviews.find((r) => r.status === 'open');
    const fresh = newChangeRequest(fork, { title, description, author, workspaceId: get().wid });
    const cr = open ? { ...open, title: fresh.title, description, base: fresh.base, proposed: fresh.proposed, source: fresh.source } : fresh;
    const saved = await api.put(origin.wid, 'reviews', cr);
    if (origin.wid === get().wid) set((s) => ({ reviews: [...s.reviews.filter((r) => r.id !== saved.id), saved] }));
    get().toast(open ? 'Change request updated' : `Change request sent to ${fork.forkOf.name}`, 'success');
    return saved;
  },
  /** Brings the original's changes into a fork (choices: { itemId: 'proposed' } to take the original's side of a conflict). */
  async updateForkFromOriginal(forkId, choices = {}) {
    const fork = get().collections.find((c) => c.id === forkId);
    const { original } = await get().forkOrigin(fork);
    if (!original) throw new Error('The original collection is not available');
    const u = updateFork(fork, original, choices);
    await get().mutateCollection(forkId, (c) => {
      for (const k of Object.keys(c)) delete c[k];
      Object.assign(c, u.fork);
    });
    get().toast(`${fork.name} is up to date with ${original.name}`, 'success');
    return u;
  },
  async saveReview(review) {
    const saved = await api.put(get().wid, 'reviews', review);
    set((s) => ({ reviews: s.reviews.some((r) => r.id === saved.id) ? s.reviews.map((r) => (r.id === saved.id ? saved : r)) : [...s.reviews, saved] }));
    return saved;
  },
  async deleteReview(id) {
    await api.remove(get().wid, 'reviews', id);
    set((s) => ({ reviews: s.reviews.filter((r) => r.id !== id) }));
  },
  /** Merges a change request into its collection (choices: { itemId: 'proposed' } for conflicts). */
  async mergeChangeRequest(id, choices = {}) {
    const r = get().reviews.find((x) => x.id === id);
    const cur = get().collections.find((c) => c.id === r.target);
    const m = mergeCollections(r.base, cur, r.proposed, choices);
    await get().mutateCollection(r.target, (c) => {
      for (const k of Object.keys(c)) delete c[k];
      Object.assign(c, m.value);
    });
    await get().saveReview({ ...r, status: 'merged' });
    get().toast(`Merged “${r.title}” into ${cur.name}`, 'success');
  },

  async createCollection(name = 'New Collection', partial = {}) {
    const c = newCollection({ name, ...partial });
    set((s) => ({ collections: [...s.collections, c] }));
    await api.put(get().wid, 'collections', c);
    get().toggleExpanded(c.id, true);
    return c;
  },
  async addItem(colId, parentId, type) {
    const item = type === 'folder' ? newFolder() : type === 'ws' ? newWsRequest() : newRequest();
    await get().mutateCollection(colId, (c) => insertItem(c, parentId || c.id, item));
    get().toggleExpanded(parentId || colId, true);
    get().openItem(colId, item.id);
    return item;
  },
  async renameItem(colId, itemId, name) {
    if (!name) return;
    await get().mutateCollection(colId, (c) => {
      const it = colId === itemId ? c : findItem(c, itemId);
      if (it) it.name = name;
    });
    set((s) => ({
      tabs: s.tabs.map((t) => {
        if (t.refId !== itemId || !t.draft) return t;
        const wasDirty = isDirty(t);
        const draft = { ...t.draft, name };
        return { ...t, draft, saved: wasDirty ? t.saved : snap(draft) };
      }),
    }));
  },
  async deleteItem(colId, itemId) {
    const col = get().collections.find((c) => c.id === colId);
    const node = col && findItem(col, itemId);
    const ids = new Set();
    if (node) walk(node, (n) => ids.add(n.id));
    await get().mutateCollection(colId, (c) => removeItem(c, itemId));
    for (const t of get().tabs) if (ids.has(t.refId) || ids.has(t.parentId)) get().closeTab(t.id, true);
  },
  async duplicateItem(colId, itemId) {
    let copy;
    await get().mutateCollection(colId, (c) => {
      const path = findPath(c, itemId);
      const item = path[path.length - 1];
      const parent = path[path.length - 2];
      copy = cloneWithNewIds(item);
      copy.name = item.name + ' Copy';
      parent.items.splice(parent.items.indexOf(item) + 1, 0, copy);
    });
    return copy;
  },
  async moveItem(srcColId, itemId, dstColId, dstParentId, index = -1) {
    if (itemId === dstParentId) return;
    const src = get().collections.find((c) => c.id === srcColId);
    const node = findItem(src, itemId);
    if (!node) return;
    if (dstColId === srcColId && findItem(node, dstParentId)) return; // can't drop into itself
    let moved;
    if (srcColId === dstColId) {
      await get().mutateCollection(srcColId, (c) => {
        moved = removeItem(c, itemId);
        insertItem(c, dstParentId, moved, index);
      });
    } else {
      await get().mutateCollection(srcColId, (c) => (moved = removeItem(c, itemId)));
      await get().mutateCollection(dstColId, (c) => insertItem(c, dstParentId, moved, index));
      set((s) => ({ tabs: s.tabs.map((t) => (t.refId === itemId ? { ...t, collectionId: dstColId } : t)) }));
    }
    set((s) => ({ tabs: s.tabs.map((t) => (t.refId === itemId ? { ...t, parentId: dstParentId } : t)) }));
  },
  async deleteCollection(id) {
    await api.remove(get().wid, 'collections', id);
    set((s) => ({ collections: s.collections.filter((c) => c.id !== id) }));
    for (const t of get().tabs) if (t.collectionId === id) get().closeTab(t.id, true);
  },
  async duplicateCollection(id) {
    const c = get().collections.find((x) => x.id === id);
    const copy = cloneWithNewIds(c);
    copy.name = c.name + ' Copy';
    set((s) => ({ collections: [...s.collections, copy] }));
    await api.put(get().wid, 'collections', copy);
  },
  async reorderCollections(ids) {
    const map = new Map(get().collections.map((c) => [c.id, c]));
    set({ collections: ids.map((i) => map.get(i)).filter(Boolean) });
    await api.reorder(get().wid, 'collections', ids);
  },
  exportCollection(id) {
    downloadUrl(`/api/ws/${get().wid}/export/collection/${id}`);
  },
  exportOpenApi(id, format = 'yaml') {
    downloadUrl(`/api/ws/${get().wid}/export/openapi/${id}?format=${format}`);
  },

  async saveExample(tabId) {
    const t = get().tabs.find((x) => x.id === tabId);
    const r = t?.result?.response;
    if (!r) return;
    const col = t.collectionId && get().collections.find((c) => c.id === t.collectionId);
    if (!col || !findItem(col, t.draft.id)) return get().toast('Save the request to a collection first', 'error');
    let body = '';
    try {
      body = new TextDecoder().decode(Uint8Array.from(atob(r.bodyBase64), (c) => c.charCodeAt(0)));
    } catch {}
    const ex = {
      id: uid(),
      name: `${r.status} ${r.statusText}`.trim() || 'Example',
      code: r.status,
      status: r.statusText,
      headers: r.headers.map(([key, value]) => ({ id: uid(), key, value, enabled: true })),
      body,
      previewLanguage: /json/.test(r.contentType) ? 'json' : /html/.test(r.contentType) ? 'html' : /xml/.test(r.contentType) ? 'xml' : 'text',
      request: exampleRequest(t.draft),
    };
    await get().mutateCollection(t.collectionId, (c) => {
      const it = findItem(c, t.draft.id);
      it.examples = [...(it.examples || []), ex];
    });
    get().setTab(tabId, (tt) => ({ draft: { ...tt.draft, examples: [...(tt.draft.examples || []), ex] }, saved: tt.saved && JSON.stringify({ ...JSON.parse(tt.saved), examples: [...(JSON.parse(tt.saved).examples || []), ex] }) }));
    get().toggleExpanded(t.draft.id, true);
    get().toast('Example saved');
  },
  async deleteExample(colId, reqId, exId) {
    await get().mutateCollection(colId, (c) => {
      const it = findItem(c, reqId);
      it.examples = (it.examples || []).filter((e) => e.id !== exId);
    });
    set((s) => ({
      tabs: s.tabs
        .filter((t) => t.refId !== exId)
        .map((t) => {
          if (t.refId !== reqId || !t.draft?.examples) return t;
          const draft = { ...t.draft, examples: t.draft.examples.filter((e) => e.id !== exId) };
          return { ...t, draft, saved: t.saved && JSON.stringify({ ...JSON.parse(t.saved), examples: (JSON.parse(t.saved).examples || []).filter((e) => e.id !== exId) }) };
        }),
    }));
  },

  // ---------------- environments ----------------
  async createEnvironment(name = 'New Environment', values = []) {
    const e = newEnvironment(name, values);
    set((s) => ({ environments: [...s.environments, e] }));
    await api.put(get().wid, 'environments', e);
    get().openEnvironment(e.id);
    return e;
  },
  async putEnvironment(env) {
    set((s) => ({ environments: s.environments.map((e) => (e.id === env.id ? env : e)) }));
    get().syncTab('environment', env.id, env);
    await api.put(get().wid, 'environments', env);
  },
  async deleteEnvironment(id) {
    await api.remove(get().wid, 'environments', id);
    set((s) => ({ environments: s.environments.filter((e) => e.id !== id), activeEnvId: s.activeEnvId === id ? null : s.activeEnvId }));
    for (const t of get().tabs) if (t.kind === 'environment' && t.refId === id) get().closeTab(t.id, true);
  },
  async duplicateEnvironment(id) {
    const e = get().environments.find((x) => x.id === id);
    await get().createEnvironment(e.name + ' Copy', clone(e.values).map((v) => ({ ...v, id: uid() })));
  },
  async putGlobals(values) {
    set({ globals: { values } });
    get().syncTab('globals', 'globals', { values });
    await api.putGlobals(get().wid, values);
  },
  async setCollectionVariables(collectionId, variables) {
    const c = await get().mutateCollection(collectionId, (col) => (col.variables = variables));
    get().syncTab('collection', c.id, collectionDraft(c));
  },
  /** Create or update a variable in a scope: 'Environment' (active env), 'Collection', or 'Global'. */
  async setVariable(scope, collectionId, key, value) {
    const upsert = (arr) => {
      const out = arr.map((v) => ({ ...v }));
      const ex = out.find((v) => v.key === key);
      if (ex) {
        if (ex.initial === undefined) ex.initial = ex.value; // only the current value changes
        ex.value = value;
        ex.enabled = true;
      } else out.push({ id: uid(), key, value, initial: value, enabled: true, type: 'default', description: '' });
      return out;
    };
    if (scope === 'Environment') {
      const env = get().environments.find((e) => e.id === get().activeEnvId);
      if (!env) throw new Error('No active environment');
      await get().putEnvironment({ ...env, values: upsert(env.values) });
    } else if (scope === 'Collection') {
      const c = await get().mutateCollection(collectionId, (col) => (col.variables = upsert(col.variables || [])));
      get().syncTab('collection', c.id, collectionDraft(c));
    } else await get().putGlobals(upsert(get().globals.values || []));
  },

  /** Opens the script that raised `err` (from a send in tab `tabId`) with the cursor on the failing line. */
  openScriptError(err, tabId) {
    const kind = err.event === 'test' ? 'test' : 'pre';
    const goTo = { kind, line: err.line, column: err.column, nonce: Date.now() };
    const t = get().tabs.find((x) => x.id === tabId);
    if (err.sourceType === 'request' && t && (t.refId === err.sourceId || !t.collectionId)) {
      get().activateTab(t.id);
      return get().setTabUi(t.id, { reqTab: 'scripts', scriptTab: kind, goTo });
    }
    const colId = t?.collectionId;
    if (!colId) return;
    get().openItem(colId, err.sourceId);
    const active = get().activeTabId;
    const at = get().tabs.find((x) => x.id === active);
    get().setTabUi(active, at?.kind === 'request' ? { reqTab: 'scripts', scriptTab: kind, goTo } : { tab: 'scripts', scriptTab: kind, goTo });
  },

  vaultKeys: [],
  setVaultKeys(list) {
    set({ vaultKeys: (list || []).filter((x) => x.enabled !== false).map((x) => x.key) });
  },
  async loadVaultKeys() {
    try {
      get().setVaultKeys(await api.vault());
    } catch {}
  },

  setActiveEnv(id) {
    LS.set('env:' + get().wid, id);
    set({ activeEnvId: id });
  },

  // ---------------- mocks & monitors ----------------
  async createMock(collectionId, name) {
    const m = { id: uid(), name: name || 'Mock Server', collectionId, delay: 0, createdAt: Date.now() };
    await api.put(get().wid, 'mocks', m);
    set((s) => ({ mocks: [...s.mocks, m] }));
    get().openMock(m.id);
  },
  async createMonitor(collectionId, name) {
    const m = { id: uid(), name: name || 'Monitor', collectionId, environmentId: get().activeEnvId, intervalMinutes: 60, enabled: true, persistVariables: false, runs: [] };
    await api.put(get().wid, 'monitors', m);
    set((s) => ({ monitors: [...s.monitors, m] }));
    get().openMonitor(m.id);
  },
  async deleteEntity(kind, id) {
    await api.remove(get().wid, kind, id);
    set((s) => ({ [kind]: s[kind].filter((m) => m.id !== id) }));
    for (const t of get().tabs) if (t.refId === id) get().closeTab(t.id, true);
  },
  setEntity(kind, obj) {
    set((s) => ({ [kind]: s[kind].map((m) => (m.id === obj.id ? obj : m)) }));
    get().syncTab(kind.slice(0, -1), obj.id, obj);
  },

  // ---------------- sending ----------------
  async send(tabId) {
    const t = get().tabs.find((x) => x.id === (tabId ?? get().activeTabId));
    if (!t || t.kind !== 'request' || t.loading) return;
    const execId = uid();
    get().setTab(t.id, { loading: true, execId, sentAt: Date.now() });
    try {
      const { result, changed } = await api.send(get().wid, {
        request: t.draft,
        collectionId: t.collectionId,
        parentId: t.parentId,
        environmentId: get().activeEnvId,
        execId,
      });
      get().setTab(t.id, { loading: false, result, viewing: null });
      get().applyChanged(changed);
      get().addConsole(result.console.map((c) => (c.ref === result.id ? { ...c, result: { request: result.request, response: { ...result.response, bodyBase64: undefined }, error: result.error } } : c)));
      get().refreshHistory();
    } catch (e) {
      get().setTab(t.id, { loading: false, result: { error: { message: e.message, code: e.code }, tests: [], console: [], scriptErrors: [] } });
    }
  },
  /** After a reload, bring back the last stored response for a request tab. */
  async restoreResponse(tabId) {
    const t = get().tabs.find((x) => x.id === tabId);
    if (!t || t.kind !== 'request' || t.result || t.loading || restored.has(tabId)) return;
    restored.add(tabId);
    try {
      const result = await api.response(get().wid, t.draft.id, 'latest');
      const cur = get().tabs.find((x) => x.id === tabId);
      if (cur && !cur.result && !cur.loading) get().setTab(tabId, { result });
    } catch {}
  },
  cancel(tabId) {
    const t = get().tabs.find((x) => x.id === tabId);
    if (t?.execId) api.cancel(t.execId);
  },
  applyChanged(changed = {}) {
    if (changed.auth) {
      // an OAuth 2.0 token was fetched or refreshed while sending: store it where the auth lives
      const { collectionId, nodeId, patch } = changed.auth;
      if (collectionId)
        set((s) => ({
          collections: s.collections.map((c) => {
            if (c.id !== collectionId) return c;
            const nc = clone(c);
            const node = nc.id === nodeId ? nc : findItem(nc, nodeId);
            if (node?.auth) Object.assign(node.auth, patch);
            return nc;
          }),
        }));
      set((s) => ({
        tabs: s.tabs.map((t) => {
          if (t.refId !== nodeId || !t.draft?.auth) return t;
          const clean = !isDirty(t);
          const draft = { ...t.draft, auth: { ...t.draft.auth, ...patch } };
          return { ...t, draft, saved: clean ? snap(draft) : t.saved };
        }),
      }));
    }
    if (changed.globals) {
      set({ globals: { values: changed.globals } });
      get().syncTab('globals', 'globals', { values: changed.globals });
    }
    if (changed.environment) {
      const { id, values } = changed.environment;
      set((s) => ({ environments: s.environments.map((e) => (e.id === id ? { ...e, values } : e)) }));
      const env = get().environments.find((e) => e.id === id);
      if (env) get().syncTab('environment', id, env);
    }
    if (changed.collectionVariables) {
      const { id, values } = changed.collectionVariables;
      set((s) => ({ collections: s.collections.map((c) => (c.id === id ? { ...c, variables: values } : c)) }));
      const c = get().collections.find((x) => x.id === id);
      if (c) get().syncTab('collection', id, collectionDraft(c));
    }
  },

  /** Re-read collections/environments/globals from the server without touching tabs. */
  async refreshState() {
    const st = await api.state(get().wid);
    set({ collections: st.collections, environments: st.environments, globals: st.globals || { values: [] }, mocks: st.mocks, monitors: st.monitors, reviews: st.reviews || [] });
    for (const e of st.environments) get().syncTab('environment', e.id, e);
    get().syncTab('globals', 'globals', { values: st.globals?.values || [] });
    for (const c of st.collections) get().syncTab('collection', c.id, collectionDraft(c));
  },

  // a newer version of a collection's spec, to merge in: the collection's API spec tab picks it up and shows what will change
  pendingSpecUpdate: null,
  updateFromSpec(collectionId, payload) {
    set({ pendingSpecUpdate: { collectionId, payload } });
    const id = get().openItem(collectionId, collectionId);
    if (id) get().setTabUi(id, { tab: 'spec' });
  },

  async importData(payload) {
    const out = await api.import(get().wid, payload);
    const st = await api.state(get().wid);
    set({ collections: st.collections, environments: st.environments, globals: st.globals });
    for (const c of out.collections) get().toggleExpanded(c.id, true);
    return out;
  },
}));
