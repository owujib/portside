// Postman Collection v2.0/v2.1 <-> internal model
import { uid, kv, newCollection, newFolder, newRequest, newEnvironment, newWsRequest } from '../../shared/model.js';
import { initialOf } from '../../shared/variables.js';
import { syncParamsFromUrl, syncPathVars } from '../../shared/url.js';

const SCHEMA = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';

const desc = (d) => (typeof d === 'string' ? d : d?.content ?? '');
const kvIn = (arr = []) =>
  (Array.isArray(arr) ? arr : []).map((x) => kv(x.key ?? '', x.value == null ? '' : String(x.value), { enabled: !x.disabled, description: desc(x.description) }));
const kvOut = (arr = []) =>
  arr.map((x) => {
    const o = { key: x.key, value: x.value };
    if (x.enabled === false) o.disabled = true;
    if (x.description) o.description = x.description;
    return o;
  });

function authIn(a) {
  if (!a) return { type: 'inherit' };
  const type = a.type || 'noauth';
  const out = { type };
  const src = a[type];
  if (Array.isArray(src)) for (const p of src) out[p.key] = p.value;
  else if (src && typeof src === 'object') Object.assign(out, src);
  return out;
}
function authOut(a) {
  if (!a || a.type === 'inherit') return undefined;
  if (a.type === 'noauth') return { type: 'noauth' };
  const { type, tokens, ...rest } = a; // the OAuth 2.0 token list stays on this device
  return { type, [type]: Object.entries(rest).map(([key, value]) => ({ key, value, type: typeof value === 'boolean' ? 'boolean' : 'string' })) };
}

function scriptsIn(events = []) {
  const s = { pre: '', test: '' };
  for (const e of events || []) {
    const exec = e.script?.exec;
    const code = Array.isArray(exec) ? exec.join('\n') : exec || '';
    if (e.listen === 'prerequest') s.pre = code;
    if (e.listen === 'test') s.test = code;
  }
  return s;
}
function scriptsOut(s = {}) {
  const ev = [];
  if (s.pre) ev.push({ listen: 'prerequest', script: { type: 'text/javascript', exec: s.pre.split('\n') } });
  if (s.test) ev.push({ listen: 'test', script: { type: 'text/javascript', exec: s.test.split('\n') } });
  return ev.length ? ev : undefined;
}

function urlIn(u) {
  if (!u) return { url: '', pathVars: [] };
  if (typeof u === 'string') return { url: u, pathVars: [] };
  let raw = u.raw;
  if (!raw) {
    const host = Array.isArray(u.host) ? u.host.join('.') : u.host || '';
    const path = Array.isArray(u.path) ? u.path.join('/') : u.path || '';
    raw = (u.protocol ? u.protocol + '://' : '') + host + (u.port ? ':' + u.port : '') + (path ? '/' + path : '');
    const q = (u.query || []).filter((x) => !x.disabled).map((x) => (x.value == null ? x.key : `${x.key}=${x.value}`));
    if (q.length) raw += '?' + q.join('&');
  }
  return { url: raw, query: u.query, pathVars: kvIn(u.variable) };
}

function bodyIn(b, req) {
  const body = req.body;
  if (!b || !b.mode) return;
  if (b.disabled) return;
  if (b.mode === 'raw') {
    body.mode = 'raw';
    body.raw = b.raw ?? '';
    const lang = b.options?.raw?.language;
    body.rawLang = ['json', 'xml', 'html', 'javascript', 'text'].includes(lang) ? lang : 'text';
    if (!lang && /^\s*[[{]/.test(body.raw)) body.rawLang = 'json';
  } else if (b.mode === 'urlencoded') {
    body.mode = 'urlencoded';
    body.urlencoded = kvIn(b.urlencoded);
  } else if (b.mode === 'formdata') {
    body.mode = 'formdata';
    body.formdata = (b.formdata || []).map((f) =>
      kv(f.key ?? '', f.type === 'file' ? '' : f.value ?? '', {
        enabled: !f.disabled,
        type: f.type === 'file' ? 'file' : 'text',
        fileName: f.type === 'file' ? [].concat(f.src || []).join(', ') : undefined,
        files: f.type === 'file' ? [].concat(f.src || []).map((src) => ({ fileId: null, fileName: String(src) })) : undefined,
        fileId: null,
        contentType: f.contentType || '',
        description: desc(f.description),
      })
    );
  } else if (b.mode === 'file') {
    body.mode = 'binary';
    body.binary = { fileId: null, fileName: b.file?.src || '' };
  } else if (b.mode === 'graphql') {
    body.mode = 'graphql';
    body.graphql = { query: b.graphql?.query || '', variables: typeof b.graphql?.variables === 'string' ? b.graphql.variables : JSON.stringify(b.graphql?.variables || {}, null, 2) };
  }
}

function headersIn(h) {
  if (typeof h === 'string')
    return h
      .split('\n')
      .filter(Boolean)
      .map((l) => kv(l.split(':')[0].trim(), l.split(':').slice(1).join(':').trim()));
  return kvIn(h);
}

function requestIn(item) {
  const r = item.request || {};
  const req = newRequest({ name: item.name || 'Request' });
  if (typeof r === 'string') {
    req.url = r;
  } else {
    req.method = (r.method || 'GET').toUpperCase();
    const u = urlIn(r.url);
    req.url = u.url;
    req.params = syncParamsFromUrl(u.url, []);
    if (u.query) {
      // keep disabled query params from Postman
      for (const q of u.query) if (q.disabled) req.params.push(kv(q.key, q.value ?? '', { enabled: false, description: desc(q.description) }));
    }
    req.pathVars = syncPathVars(u.url, u.pathVars);
    req.headers = headersIn(r.header);
    bodyIn(r.body, req);
    req.auth = authIn(r.auth || item.auth);
    req.description = desc(r.description) || desc(item.description);
  }
  req.scripts = scriptsIn(item.event);
  req.examples = (item.response || []).map((res) => ({
    id: uid(),
    name: res.name || 'Example',
    code: res.code || 200,
    status: res.status || '',
    headers: kvIn(Array.isArray(res.header) ? res.header : []),
    body: res.body || '',
    previewLanguage: res._postman_previewlanguage || 'json',
    request: res.originalRequest
      ? { method: res.originalRequest.method || req.method, url: urlIn(res.originalRequest.url).url, headers: kvIn(Array.isArray(res.originalRequest.header) ? res.originalRequest.header : []), body: res.originalRequest.body?.raw || '' }
      : null,
  }));
  return req;
}

function itemIn(item) {
  if (Array.isArray(item.item)) {
    const f = newFolder({ name: item.name || 'Folder', description: desc(item.description) });
    f.auth = authIn(item.auth);
    f.scripts = scriptsIn(item.event);
    f.items = item.item.map(itemIn);
    return f;
  }
  if (item.request?.url && /^wss?:\/\//.test(typeof item.request.url === 'string' ? item.request.url : item.request.url.raw || '')) {
    return newWsRequest({ name: item.name, url: urlIn(item.request.url).url, headers: headersIn(item.request.header) });
  }
  return requestIn(item);
}

export function isPostmanCollection(j) {
  return j && typeof j === 'object' && j.info && (String(j.info.schema || '').includes('collection') || Array.isArray(j.item));
}

export function importPostmanCollection(j) {
  const c = newCollection({ name: j.info?.name || 'Imported Collection', description: desc(j.info?.description) });
  c.auth = j.auth ? authIn(j.auth) : { type: 'noauth' };
  c.scripts = scriptsIn(j.event);
  c.variables = kvIn(j.variable);
  c.items = (j.item || []).map(itemIn);
  return c;
}

export function isPostmanEnvironment(j) {
  return j && Array.isArray(j.values) && (j._postman_variable_scope === 'environment' || j._postman_variable_scope === 'globals' || (j.name && !j.info));
}

export function importPostmanEnvironment(j) {
  return newEnvironment(
    j.name || 'Imported Environment',
    j.values.map((v) => kv(v.key, v.value == null ? '' : String(v.value), { enabled: v.enabled !== false, type: v.type === 'secret' ? 'secret' : 'default' }))
  );
}

// ---------- export ----------

function bodyOut(b) {
  switch (b.mode) {
    case 'raw':
      return { mode: 'raw', raw: b.raw, options: { raw: { language: b.rawLang === 'javascript' ? 'javascript' : b.rawLang } } };
    case 'urlencoded':
      return { mode: 'urlencoded', urlencoded: kvOut(b.urlencoded) };
    case 'formdata':
      return {
        mode: 'formdata',
        formdata: b.formdata.map((f) => {
          const o = { key: f.key, type: f.type === 'file' ? 'file' : 'text' };
          if (f.type === 'file') o.src = f.files?.length > 1 ? f.files.map((x) => x.fileName) : f.files?.[0]?.fileName || f.fileName || '';
          else o.value = f.value;
          if (f.enabled === false) o.disabled = true;
          if (f.contentType) o.contentType = f.contentType;
          return o;
        }),
      };
    case 'binary':
      return { mode: 'file', file: { src: b.binary?.fileName || '' } };
    case 'graphql': {
      let vars = b.graphql.variables;
      return { mode: 'graphql', graphql: { query: b.graphql.query, variables: vars } };
    }
    default:
      return undefined;
  }
}

function urlOut(r) {
  const raw = r.url;
  const m = raw.match(/^(?:([a-zA-Z][\w+.-]*):\/\/)?([^/?#]*)([^?#]*)/);
  const o = { raw };
  if (m) {
    if (m[1]) o.protocol = m[1];
    const hostPort = m[2] || '';
    const pm = hostPort.match(/^(.*?)(?::(\d+))?$/);
    o.host = (pm[1] || '').split('.').filter((x) => x !== '');
    if (pm[2]) o.port = pm[2];
    o.path = (m[3] || '').split('/').filter((x) => x !== '');
  }
  if (r.params?.length) o.query = kvOut(r.params);
  if (r.pathVars?.length) o.variable = r.pathVars.map((v) => ({ key: v.key, value: v.value, description: v.description || undefined }));
  return o;
}

// Postman's collection format has WebSocket requests but no Socket.IO, MQTT or gRPC ones: those stay out of the export
const postmanCan = (n) => n.type !== 'ws' || !n.protocol || n.protocol === 'websocket';

function itemOut(n) {
  if (n.type === 'folder') {
    return { name: n.name, description: n.description || undefined, item: n.items.filter(postmanCan).map(itemOut), auth: authOut(n.auth), event: scriptsOut(n.scripts) };
  }
  if (n.type === 'ws') {
    return { name: n.name, request: { method: 'GET', header: kvOut(n.headers), url: { raw: n.url } }, protocolProfileBehavior: { websocket: true } };
  }
  const request = { method: n.method, header: kvOut(n.headers), url: urlOut(n) };
  const body = bodyOut(n.body);
  if (body) request.body = body;
  const auth = authOut(n.auth);
  if (auth) request.auth = auth;
  if (n.description) request.description = n.description;
  return {
    name: n.name,
    event: scriptsOut(n.scripts),
    protocolProfileBehavior: n.settings?.followRedirects === false ? { followRedirects: false } : undefined,
    request,
    response: (n.examples || []).map((e) => ({
      name: e.name,
      // the request's own headers, auth and body, with the example's method, URL and raw body where it has them
      originalRequest: e.request
        ? {
            ...request,
            method: e.request.method || request.method,
            url: !e.request.url || e.request.url === n.url ? request.url : { raw: e.request.url },
            ...(e.request.body && request.body?.mode === 'raw' ? { body: { ...request.body, raw: e.request.body } } : {}),
            ...(e.request.headers?.length ? { header: kvOut(e.request.headers) } : {}),
          }
        : request,
      status: e.status,
      code: e.code,
      _postman_previewlanguage: e.previewLanguage || 'json',
      header: kvOut(e.headers || []),
      cookie: [],
      body: e.body,
    })),
  };
}

export function exportPostmanCollection(c) {
  return JSON.parse(
    JSON.stringify({
      info: { _postman_id: c.id, name: c.name, description: c.description || undefined, schema: SCHEMA },
      item: c.items.filter(postmanCan).map(itemOut),
      auth: authOut(c.auth),
      event: scriptsOut(c.scripts),
      variable: c.variables?.length ? c.variables.map((v) => ({ key: v.key, value: initialOf(v), type: 'string', disabled: v.enabled === false || undefined })) : undefined,
    })
  );
}

export function exportPostmanEnvironment(env, scope = 'environment') {
  return {
    id: env.id,
    name: env.name,
    values: env.values.map((v) => ({ key: v.key, value: initialOf(v), type: v.type === 'secret' ? 'secret' : 'default', enabled: v.enabled !== false })),
    _postman_variable_scope: scope,
    _postman_exported_at: new Date().toISOString(),
    _postman_exported_using: 'Portside/2',
  };
}
