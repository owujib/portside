// Detects and imports Postman, OpenAPI/Swagger, HAR, Insomnia and cURL.
import * as yaml from 'js-yaml';
import { kv, newCollection, newFolder, newRequest, newEnvironment } from '../../shared/model.js';
import { syncParamsFromUrl, syncPathVars } from '../../shared/url.js';
import { parseCurl, looksLikeCurl } from '../../shared/curl.js';
import { isPostmanCollection, importPostmanCollection, isPostmanEnvironment, importPostmanEnvironment } from './postman.js';

/** Returns { collections: [], environments: [], globals: null|[] } */
export function importAny(text, filename = '') {
  const result = { collections: [], environments: [], globals: null };
  const trimmed = text.trim();
  if (looksLikeCurl(trimmed)) {
    const cmds = trimmed.split(/\n(?=\s*curl\s)/i);
    const c = newCollection({ name: 'cURL Import' });
    c.items = cmds.map((x) => parseCurl(x));
    result.collections.push(c);
    return result;
  }
  let data;
  try {
    data = JSON.parse(trimmed);
  } catch {
    try {
      data = yaml.load(trimmed);
    } catch (e) {
      throw new Error('Could not parse input as JSON, YAML or cURL: ' + e.message);
    }
  }
  if (!data || typeof data !== 'object') throw new Error('Unsupported import format');

  if (isPostmanCollection(data)) result.collections.push(importPostmanCollection(data));
  else if (data.openapi || data.swagger) result.collections.push(importOpenApi(data));
  else if (data.log?.entries) result.collections.push(importHar(data, filename));
  else if (data._type === 'export' && Array.isArray(data.resources)) Object.assign(result, importInsomnia(data));
  else if (data.version === 1 && (Array.isArray(data.collections) || Array.isArray(data.environments))) {
    // Postman data dump: collections in v2 format if exported that way
    for (const c of data.collections || []) if (isPostmanCollection(c)) result.collections.push(importPostmanCollection(c));
    for (const e of data.environments || []) result.environments.push(importPostmanEnvironment(e));
  } else if (isPostmanEnvironment(data)) {
    if (data._postman_variable_scope === 'globals') result.globals = importPostmanEnvironment(data).values;
    else result.environments.push(importPostmanEnvironment(data));
  } else if (data.dispatch && Array.isArray(data.collections)) {
    // our own workspace backup
    result.collections.push(...data.collections);
    result.environments.push(...(data.environments || []));
    result.globals = data.globals?.values || null;
  } else throw new Error('Unrecognized format. Supported: Postman collection/environment, OpenAPI 3, Swagger 2, HAR, Insomnia v4, cURL');
  return result;
}

// ---------------- OpenAPI / Swagger ----------------

function resolveRef(root, ref) {
  if (!ref?.startsWith('#/')) return {};
  return ref
    .slice(2)
    .split('/')
    .reduce((o, k) => o?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], root) || {};
}

function deref(root, obj, seen = new Set()) {
  if (obj && obj.$ref) {
    if (seen.has(obj.$ref)) return {};
    seen.add(obj.$ref);
    return deref(root, resolveRef(root, obj.$ref), seen);
  }
  return obj || {};
}

function sample(root, schema, depth = 0) {
  schema = deref(root, schema);
  if (depth > 8) return null;
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  if (schema.enum) return schema.enum[0];
  if (schema.allOf) return Object.assign({}, ...schema.allOf.map((s) => sample(root, s, depth + 1)));
  if (schema.oneOf || schema.anyOf) return sample(root, (schema.oneOf || schema.anyOf)[0], depth + 1);
  const t = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (t === 'object' || schema.properties) {
    const o = {};
    for (const [k, v] of Object.entries(schema.properties || {})) o[k] = sample(root, v, depth + 1);
    return o;
  }
  if (t === 'array') return [sample(root, schema.items || {}, depth + 1)];
  if (t === 'integer' || t === 'number') return 0;
  if (t === 'boolean') return true;
  if (t === 'string') {
    if (schema.format === 'date-time') return new Date().toISOString();
    if (schema.format === 'date') return new Date().toISOString().slice(0, 10);
    if (schema.format === 'uuid') return '00000000-0000-0000-0000-000000000000';
    if (schema.format === 'email') return 'user@example.com';
    return 'string';
  }
  return null;
}

function importOpenApi(spec) {
  const isV2 = !!spec.swagger;
  const c = newCollection({ name: spec.info?.title || 'API', description: spec.info?.description || '' });
  let baseUrl = 'http://localhost';
  if (isV2) baseUrl = `${(spec.schemes || ['https'])[0]}://${spec.host || 'localhost'}${spec.basePath || ''}`;
  else if (spec.servers?.[0]?.url) {
    baseUrl = spec.servers[0].url.replace(/\{(\w+)\}/g, (m, n) => spec.servers[0].variables?.[n]?.default ?? m);
  }
  c.variables = [kv('baseUrl', baseUrl.replace(/\/$/, ''))];

  // security -> collection auth (first scheme)
  const schemes = isV2 ? spec.securityDefinitions || {} : spec.components?.securitySchemes || {};
  const firstSec = (spec.security || [])[0];
  const secName = firstSec ? Object.keys(firstSec)[0] : null;
  const sec = secName ? deref(spec, schemes[secName]) : null;
  if (sec) {
    if (sec.type === 'http' && sec.scheme === 'bearer') c.auth = { type: 'bearer', token: '{{bearerToken}}' };
    else if ((sec.type === 'http' && sec.scheme === 'basic') || sec.type === 'basic') c.auth = { type: 'basic', username: '{{username}}', password: '{{password}}' };
    else if (sec.type === 'apiKey') c.auth = { type: 'apikey', key: sec.name, value: '{{apiKey}}', in: sec.in === 'query' ? 'query' : 'header' };
    else if (sec.type === 'oauth2') c.auth = { type: 'oauth2', accessToken: '', addTokenTo: 'header', headerPrefix: 'Bearer' };
  }

  const folders = new Map();
  const folderFor = (tag) => {
    if (!tag) return c;
    if (!folders.has(tag)) {
      const tagDesc = (spec.tags || []).find((t) => t.name === tag)?.description || '';
      const f = newFolder({ name: tag, description: tagDesc });
      folders.set(tag, f);
      c.items.push(f);
    }
    return folders.get(tag);
  };

  for (const [path, pathItem] of Object.entries(spec.paths || {})) {
    const common = pathItem.parameters || [];
    for (const method of ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']) {
      const op = pathItem[method];
      if (!op) continue;
      const params = [...common, ...(op.parameters || [])].map((p) => deref(spec, p));
      const url = '{{baseUrl}}' + path.replace(/\{([^}]+)\}/g, ':$1');
      const req = newRequest({ name: op.summary || op.operationId || `${method.toUpperCase()} ${path}`, method: method.toUpperCase(), description: op.description || '' });
      const query = params.filter((p) => p.in === 'query');
      const qs = query.map((p) => `${p.name}=${p.example ?? p.schema?.example ?? (p.schema ? sample(spec, p.schema) ?? '' : '')}`);
      req.url = url + (qs.length ? '?' + qs.join('&') : '');
      req.params = syncParamsFromUrl(req.url, []);
      req.params.forEach((p, i) => {
        p.description = query[i]?.description || '';
        if (query[i] && !query[i].required) p.enabled = true;
      });
      req.pathVars = syncPathVars(
        req.url,
        params.filter((p) => p.in === 'path').map((p) => kv(p.name, String(p.example ?? p.schema?.example ?? ''), { description: p.description || '' }))
      );
      req.headers = params.filter((p) => p.in === 'header').map((p) => kv(p.name, String(p.example ?? ''), { description: p.description || '' }));

      if (isV2) {
        const bodyParam = params.find((p) => p.in === 'body');
        const formParams = params.filter((p) => p.in === 'formData');
        if (bodyParam) {
          req.body.mode = 'raw';
          req.body.rawLang = 'json';
          req.body.raw = JSON.stringify(sample(spec, bodyParam.schema), null, 2);
          req.headers.push(kv('Content-Type', 'application/json'));
        } else if (formParams.length) {
          const multipart = (op.consumes || spec.consumes || []).includes('multipart/form-data') || formParams.some((p) => p.type === 'file');
          req.body.mode = multipart ? 'formdata' : 'urlencoded';
          req.body[req.body.mode] = formParams.map((p) => kv(p.name, '', { type: p.type === 'file' ? 'file' : 'text', description: p.description || '' }));
        }
      } else if (op.requestBody) {
        const rb = deref(spec, op.requestBody);
        const content = rb.content || {};
        const ct = Object.keys(content)[0];
        const media = content[ct] || {};
        const example = media.example ?? (media.examples ? deref(spec, Object.values(media.examples)[0]).value : undefined) ?? sample(spec, media.schema);
        if (/json/.test(ct)) {
          req.body.mode = 'raw';
          req.body.rawLang = 'json';
          req.body.raw = JSON.stringify(example, null, 2);
          req.headers.push(kv('Content-Type', ct));
        } else if (/x-www-form-urlencoded/.test(ct) || /multipart/.test(ct)) {
          req.body.mode = /multipart/.test(ct) ? 'formdata' : 'urlencoded';
          const props = deref(spec, media.schema).properties || {};
          req.body[req.body.mode] = Object.entries(props).map(([k, v]) =>
            kv(k, (() => {
              const s = sample(spec, v);
              return s == null || typeof s === 'object' ? '' : String(s);
            })(), { type: deref(spec, v).format === 'binary' ? 'file' : 'text' })
          );
        } else if (ct) {
          req.body.mode = 'raw';
          req.body.rawLang = /xml/.test(ct) ? 'xml' : 'text';
          req.body.raw = typeof example === 'string' ? example : '';
          req.headers.push(kv('Content-Type', ct));
        }
      }

      // examples from responses
      for (const [code, resp0] of Object.entries(op.responses || {})) {
        const resp = deref(spec, resp0);
        let body = '';
        if (isV2) {
          if (resp.examples) body = JSON.stringify(Object.values(resp.examples)[0], null, 2);
          else if (resp.schema) body = JSON.stringify(sample(spec, resp.schema), null, 2);
        } else {
          const ct = Object.keys(resp.content || {})[0];
          const media = resp.content?.[ct];
          if (media) {
            const ex = media.example ?? (media.examples ? deref(spec, Object.values(media.examples)[0]).value : undefined) ?? sample(spec, media.schema);
            body = typeof ex === 'string' ? ex : JSON.stringify(ex, null, 2);
          }
        }
        const numeric = Number(code) || 200;
        req.examples.push({
          id: crypto.randomUUID(),
          name: resp.description || `Response ${code}`,
          code: numeric,
          status: '',
          headers: [kv('Content-Type', 'application/json')],
          body,
          previewLanguage: 'json',
          request: null,
        });
      }
      folderFor(op.tags?.[0]).items.push(req);
    }
  }
  return c;
}

// ---------------- HAR ----------------

function importHar(har, filename) {
  const c = newCollection({ name: filename ? filename.replace(/\.har$/i, '') : 'HAR Import' });
  for (const e of har.log.entries) {
    const r = e.request;
    const req = newRequest({ name: `${r.method} ${r.url.replace(/^https?:\/\//, '').split('?')[0]}`.slice(0, 80), method: r.method, url: r.url });
    req.params = syncParamsFromUrl(r.url, []);
    req.headers = (r.headers || []).filter((h) => !h.name.startsWith(':') && !/^(content-length|host)$/i.test(h.name)).map((h) => kv(h.name, h.value));
    if (r.postData) {
      const mt = r.postData.mimeType || '';
      if (/x-www-form-urlencoded/.test(mt) && r.postData.params) {
        req.body.mode = 'urlencoded';
        req.body.urlencoded = r.postData.params.map((p) => kv(p.name, decodeURIComponent(p.value || '')));
      } else {
        req.body.mode = 'raw';
        req.body.rawLang = /json/.test(mt) ? 'json' : /xml/.test(mt) ? 'xml' : 'text';
        req.body.raw = r.postData.text || '';
      }
    }
    if (e.response) {
      req.examples.push({
        id: crypto.randomUUID(),
        name: `${e.response.status} ${e.response.statusText || ''}`.trim(),
        code: e.response.status,
        status: e.response.statusText || '',
        headers: (e.response.headers || []).map((h) => kv(h.name, h.value)),
        body: e.response.content?.text || '',
        previewLanguage: 'json',
        request: null,
      });
    }
    c.items.push(req);
  }
  return c;
}

// ---------------- Insomnia v4 ----------------

function importInsomnia(data) {
  const res = data.resources;
  const byParent = new Map();
  for (const r of res) {
    if (!byParent.has(r.parentId)) byParent.set(r.parentId, []);
    byParent.get(r.parentId).push(r);
  }
  const conv = (s = '') => s.replace(/\{\{\s*_\.([\w.-]+)\s*\}\}/g, '{{$1}}');
  const build = (parentId) =>
    (byParent.get(parentId) || [])
      .sort((a, b) => (a.metaSortKey ?? 0) - (b.metaSortKey ?? 0))
      .map((r) => {
        if (r._type === 'request_group') {
          const f = newFolder({ name: r.name });
          f.items = build(r._id);
          return f;
        }
        if (r._type !== 'request') return null;
        const url = conv(r.url);
        const req = newRequest({ name: r.name, method: r.method, url, description: r.description || '' });
        req.params = (r.parameters || []).map((p) => kv(p.name, conv(p.value), { enabled: !p.disabled }));
        if (req.params.length) req.url = url + (url.includes('?') ? '&' : '?') + req.params.filter((p) => p.enabled).map((p) => `${p.key}=${p.value}`).join('&');
        req.pathVars = syncPathVars(req.url, []);
        req.headers = (r.headers || []).map((h) => kv(h.name, conv(h.value), { enabled: !h.disabled }));
        const b = r.body || {};
        if (b.mimeType === 'application/x-www-form-urlencoded') {
          req.body.mode = 'urlencoded';
          req.body.urlencoded = (b.params || []).map((p) => kv(p.name, conv(p.value), { enabled: !p.disabled }));
        } else if (b.mimeType === 'multipart/form-data') {
          req.body.mode = 'formdata';
          req.body.formdata = (b.params || []).map((p) => kv(p.name, conv(p.value || ''), { enabled: !p.disabled, type: p.type === 'file' ? 'file' : 'text', fileName: p.fileName || '' }));
        } else if (b.mimeType === 'application/graphql') {
          req.body.mode = 'graphql';
          try {
            const g = JSON.parse(b.text);
            req.body.graphql = { query: g.query || '', variables: JSON.stringify(g.variables || {}, null, 2) };
          } catch {}
        } else if (b.text != null) {
          req.body.mode = 'raw';
          req.body.rawLang = /json/.test(b.mimeType || '') ? 'json' : /xml/.test(b.mimeType || '') ? 'xml' : 'text';
          req.body.raw = conv(b.text);
        }
        const a = r.authentication || {};
        if (a.type === 'bearer') req.auth = { type: 'bearer', token: conv(a.token) };
        else if (a.type === 'basic') req.auth = { type: 'basic', username: conv(a.username), password: conv(a.password) };
        else if (a.type === 'apikey') req.auth = { type: 'apikey', key: a.key, value: conv(a.value), in: a.addTo === 'queryParams' ? 'query' : 'header' };
        return req;
      })
      .filter(Boolean);
  const out = { collections: [], environments: [], globals: null };
  for (const w of res.filter((r) => r._type === 'workspace')) {
    const c = newCollection({ name: w.name, description: w.description || '' });
    c.items = build(w._id);
    out.collections.push(c);
    for (const env of res.filter((r) => r._type === 'environment' && (r.parentId === w._id || byParent.get(w._id)?.some((b) => b._id === r.parentId)))) {
      const vals = Object.entries(env.data || {}).map(([k, v]) => kv(k, typeof v === 'object' ? JSON.stringify(v) : String(v)));
      if (env.parentId === w._id) c.variables = vals;
      else out.environments.push(newEnvironment(env.name, vals));
    }
  }
  return out;
}
