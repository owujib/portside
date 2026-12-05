import { NAME } from './brand.js';
const fail = (message, code) => Object.assign(new Error(message), { code });

async function call(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    // the request never reached Portside's own local server (app closed, restarted or crashed)
    throw fail(`${NAME} is not responding: its local server could not be reached`, 'PORTSIDE_OFFLINE');
  }
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) throw fail(data?.error || `${res.status} ${res.statusText}`, res.status === 401 && url.startsWith('/api/') ? 'PORTSIDE_SESSION' : undefined);
  return data;
}

export const api = {
  runs: (wid, collectionId) => call('GET', `/api/ws/${wid}/runs?collectionId=${encodeURIComponent(collectionId)}`),
  getRun: (wid, id) => call('GET', `/api/ws/${wid}/runs/${id}`),
  clearRuns: (wid, collectionId) => call('DELETE', `/api/ws/${wid}/runs?collectionId=${encodeURIComponent(collectionId)}`),
  workspaces: () => call('GET', '/api/workspaces'),
  createWorkspace: (name) => call('POST', '/api/workspaces', { name }),
  renameWorkspace: (id, name) => call('PATCH', `/api/workspaces/${id}`, { name }),
  deleteWorkspace: (id) => call('DELETE', `/api/workspaces/${id}`),
  state: (wid) => call('GET', `/api/ws/${wid}/state`),
  put: (wid, kind, obj) => call('PUT', `/api/ws/${wid}/${kind}/${obj.id}`, obj),
  me: () => call('GET', '/api/me'),
  remove: (wid, kind, id) => call('DELETE', `/api/ws/${wid}/${kind}/${id}`),
  reorder: (wid, kind, ids) => call('POST', `/api/ws/${wid}/${kind}/reorder`, { ids }),
  putGlobals: (wid, values) => call('PUT', `/api/ws/${wid}/globals`, { values }),
  history: (wid) => call('GET', `/api/ws/${wid}/history`),
  clearHistory: (wid) => call('DELETE', `/api/ws/${wid}/history`),
  deleteHistory: (wid, id) => call('DELETE', `/api/ws/${wid}/history/${id}`),
  send: (wid, payload) => call('POST', `/api/ws/${wid}/send`, payload),
  responses: (wid, reqId) => call('GET', `/api/ws/${wid}/responses/${reqId}`),
  response: (wid, reqId, id) => call('GET', `/api/ws/${wid}/responses/${reqId}/${id}`),
  clearResponses: (wid, reqId) => call('DELETE', `/api/ws/${wid}/responses/${reqId}`),
  cancel: (execId) => call('POST', `/api/cancel/${execId}`),
  runMonitor: (wid, id) => call('POST', `/api/ws/${wid}/monitors/${id}/run`),
  cookies: (wid) => call('GET', `/api/ws/${wid}/cookies`),
  vault: () => call('GET', '/api/vault'),
  storage: () => call('GET', '/api/storage'),
  appInfo: () => call('GET', '/api/app'),
  appReveal: (what) => call('POST', '/api/app/reveal', { what }),
  appQuit: () => call('POST', '/api/app/quit'),
  syncAccount: () => call('GET', '/api/sync'),
  syncProbe: (server) => call('POST', '/api/sync/probe', { server }),
  syncConnect: (body) => call('POST', '/api/sync/connect', body),
  syncDisconnect: () => call('POST', '/api/sync/disconnect'),
  syncWorkspaces: () => call('GET', '/api/sync/workspaces'),
  syncClone: (remoteId) => call('POST', '/api/sync/clone', { remoteId }),
  syncRemote: (method, path, body) => call(method, '/api/sync/remote' + path, body),
  syncStatus: (wid) => call('GET', `/api/ws/${wid}/sync`),
  syncLink: (wid, body) => call('POST', `/api/ws/${wid}/sync/link`, body),
  syncUnlink: (wid) => call('DELETE', `/api/ws/${wid}/sync/link`),
  syncSettings: (wid, body) => call('PUT', `/api/ws/${wid}/sync/settings`, body),
  syncNow: (wid) => call('POST', `/api/ws/${wid}/sync/now`),
  syncResolve: (wid, body) => call('POST', `/api/ws/${wid}/sync/resolve`, body),
  backupNow: () => call('POST', '/api/storage/backup'),
  restoreBackup: (file) => call('POST', '/api/storage/restore', { file }),
  deleteLegacy: (name) => call('DELETE', `/api/storage/legacy/${encodeURIComponent(name)}`),
  deleteHistoryIds: (wid, ids) => call('POST', `/api/ws/${wid}/history/delete`, { ids }),
  putVault: (secrets) => call('PUT', '/api/vault', { secrets }),
  addCookie: (wid, c) => call('POST', `/api/ws/${wid}/cookies`, c),
  deleteCookies: (wid, q = {}) => call('DELETE', `/api/ws/${wid}/cookies?` + new URLSearchParams(q)),
  import: (wid, payload) => call('POST', `/api/ws/${wid}/import`, payload),
  parseSpec: (payload) => call('POST', '/api/spec/parse', payload),
  mergeSpec: (payload) => call('POST', '/api/spec/merge', payload),
  settings: () => call('GET', '/api/settings'),
  saveSettings: (s) => call('PUT', '/api/settings', s),
  pkce: (method) => call('GET', `/api/oauth2/pkce?method=${method || 'S256'}`),
  oauth2Token: (cfg) => call('POST', '/api/oauth2/token', cfg),
  async upload(file) {
    const res = await fetch('/api/files', {
      method: 'POST',
      headers: { 'x-filename': encodeURIComponent(file.name), 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    });
    if (!res.ok) throw new Error(`${file.name}: ${(await res.text().catch(() => '')).slice(0, 200) || res.status + ' ' + res.statusText}`);
    return res.json();
  },
  /** Streams runner events (SSE over POST). Returns an abort function. */
  run(wid, opts, onEvent) {
    const ac = new AbortController();
    (async () => {
      try {
        const res = await fetch(`/api/ws/${wid}/run`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(opts),
          signal: ac.signal,
        });
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const line = chunk.split('\n').find((l) => l.startsWith('data: '));
            if (line) onEvent(JSON.parse(line.slice(6)));
          }
        }
      } catch (e) {
        if (e.name !== 'AbortError') onEvent({ type: 'error', message: e.message });
        else onEvent({ type: 'aborted' });
      }
    })();
    return () => ac.abort();
  },
};

export function downloadUrl(url) {
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function downloadBlob(name, data, type = 'application/json') {
  const blob = data instanceof Blob ? data : new Blob([typeof data === 'string' ? data : JSON.stringify(data, null, 2)], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
