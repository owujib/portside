// Local mock servers built from saved examples.
// URL: /mock/<mockId>/<path>   Optional headers: x-mock-response-name, x-mock-response-code
import { walk } from '../shared/model.js';
import { splitUrl } from '../shared/url.js';

function pathOf(url) {
  let base = splitUrl(url || '').base;
  base = base.replace(/^\{\{[^}]+\}\}/, ''); // {{baseUrl}}/...
  base = base.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*/, '');
  if (!base.startsWith('/')) base = '/' + base.replace(/^[^/]*/, '').replace(/^\/?/, '');
  return base.replace(/\/+$/, '') || '/';
}

function score(template, actual) {
  const t = template.split('/').filter(Boolean);
  const a = actual.split('/').filter(Boolean);
  if (t.length !== a.length) return -1;
  let s = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === a[i]) s += 3;
    else if (t[i].startsWith(':') || /^\{\{.+\}\}$/.test(t[i]) || /^\{.+\}$/.test(t[i])) s += 1;
    else return -1;
  }
  return s;
}

export function mockHandler(store) {
  return (req, res) => {
    const mockId = req.params.mockId;
    let mock = null;
    let wid = null;
    for (const w of store.listWorkspaces()) {
      const m = store.get(w.id, 'mocks', mockId);
      if (m) {
        mock = m;
        wid = w.id;
        break;
      }
    }
    if (!mock) return res.status(404).json({ error: 'mockNotFound', message: `No mock server with id ${mockId}` });
    const col = store.get(wid, 'collections', mock.collectionId);
    if (!col) return res.status(404).json({ error: 'collectionNotFound', message: 'The collection for this mock was deleted' });

    const actualPath = (req.path.replace(/\/+$/, '') || '/');
    const wantName = req.get('x-mock-response-name');
    const wantCode = req.get('x-mock-response-code');
    const candidates = [];
    walk(col, (n) => {
      if (n.type !== 'request') return;
      for (const ex of n.examples || []) {
        const method = (ex.request?.method || n.method || 'GET').toUpperCase();
        if (method !== req.method.toUpperCase()) continue;
        const s = score(pathOf(ex.request?.url || n.url), actualPath);
        if (s < 0) continue;
        let bonus = 0;
        if (wantName && ex.name === wantName) bonus += 100;
        if (wantCode && String(ex.code) === String(wantCode)) bonus += 50;
        if (!wantCode && ex.code >= 200 && ex.code < 300) bonus += 1;
        candidates.push({ ex, s: s + bonus });
      }
    });
    candidates.sort((a, b) => b.s - a.s);
    const hit = candidates[0]?.ex;
    if (!hit) {
      return res.status(404).json({ error: 'mockRequestNotFound', message: `No matching saved example for ${req.method} ${actualPath}. Save an example on a request in "${col.name}".` });
    }
    const send = () => {
      res.status(Number(hit.code) || 200);
      let hasCt = false;
      for (const h of hit.headers || []) {
        if (h.enabled === false || !h.key) continue;
        if (/^(content-length|transfer-encoding|content-encoding|connection)$/i.test(h.key)) continue;
        if (h.key.toLowerCase() === 'content-type') hasCt = true;
        res.setHeader(h.key, h.value);
      }
      if (!hasCt) res.setHeader('Content-Type', /^\s*[[{]/.test(hit.body || '') ? 'application/json' : 'text/plain');
      res.setHeader('x-mock-example', encodeURIComponent(hit.name));
      res.send(hit.body ?? '');
    };
    const delay = Number(mock.delay) || 0;
    if (delay > 0) setTimeout(send, delay);
    else send();
  };
}
