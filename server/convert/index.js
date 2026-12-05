// Detects and imports Postman, OpenAPI/Swagger, HAR, Insomnia and cURL.
import * as yaml from 'js-yaml';
import { kv, newCollection, newFolder, newRequest, newEnvironment } from '../../shared/model.js';
import { syncParamsFromUrl, syncPathVars } from '../../shared/url.js';
import { parseCurl, looksLikeCurl } from '../../shared/curl.js';
import { makeApiSpec } from '../contract.js';
import { stampFromSpec } from './spec-merge.js';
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
  else if (data.openapi || data.swagger) result.collections.push(importOpenApi(data, filename));
  else if (data.log?.entries) result.collections.push(importHar(data, filename));
  else if (data._type === 'export' && Array.isArray(data.resources)) Object.assign(result, importInsomnia(data));
  else if (data.version === 1 && (Array.isArray(data.collections) || Array.isArray(data.environments))) {
    // Postman data dump: collections in v2 format if exported that way
    for (const c of data.collections || []) if (isPostmanCollection(c)) result.collections.push(importPostmanCollection(c));
    for (const e of data.environments || []) result.environments.push(importPostmanEnvironment(e));
  } else if (isPostmanEnvironment(data)) {
    if (data._postman_variable_scope === 'globals') result.globals = importPostmanEnvironment(data).values;
    else result.environments.push(importPostmanEnvironment(data));
  } else if ((data.portside || data.dispatch) && Array.isArray(data.collections)) { // "dispatch": backups from before the rename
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

// dir: 'request' leaves out readOnly properties, 'response' leaves out writeOnly ones
function sample(root, schema, depth = 0, dir = '') {
  schema = deref(root, schema);
  if (depth > 8) return null;
  if (schema.example !== undefined) return schema.example;
  if (Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0]; // JSON Schema / OpenAPI 3.1
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (schema.allOf) return Object.assign({}, ...schema.allOf.map((s) => sample(root, s, depth + 1, dir)));
  if (schema.oneOf || schema.anyOf) return sample(root, (schema.oneOf || schema.anyOf)[0], depth + 1, dir);
  const t = Array.isArray(schema.type) ? schema.type.find((x) => x !== 'null') || schema.type[0] : schema.type;
  if (t === 'object' || schema.properties) {
    const o = {};
    for (const [k, v0] of Object.entries(schema.properties || {})) {
      const v = deref(root, v0);
      if ((dir === 'request' && v.readOnly) || (dir === 'response' && v.writeOnly)) continue;
      o[k] = sample(root, v, depth + 1, dir);
    }
    return o;
  }
  if (t === 'array') return [sample(root, schema.items || {}, depth + 1, dir)];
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

const STATUS_TEXT = {
  100: 'Continue', 101: 'Switching Protocols', 200: 'OK', 201: 'Created', 202: 'Accepted', 203: 'Non-Authoritative Information', 204: 'No Content',
  205: 'Reset Content', 206: 'Partial Content', 207: 'Multi-Status', 300: 'Multiple Choices', 301: 'Moved Permanently', 302: 'Found', 303: 'See Other',
  304: 'Not Modified', 307: 'Temporary Redirect', 308: 'Permanent Redirect', 400: 'Bad Request', 401: 'Unauthorized', 402: 'Payment Required',
  403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 406: 'Not Acceptable', 408: 'Request Timeout', 409: 'Conflict', 410: 'Gone',
  411: 'Length Required', 412: 'Precondition Failed', 413: 'Content Too Large', 415: 'Unsupported Media Type', 416: 'Range Not Satisfiable',
  418: "I'm a teapot", 422: 'Unprocessable Content', 423: 'Locked', 425: 'Too Early', 428: 'Precondition Required', 429: 'Too Many Requests',
  431: 'Request Header Fields Too Large', 451: 'Unavailable For Legal Reasons', 500: 'Internal Server Error', 501: 'Not Implemented',
  502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout', 505: 'HTTP Version Not Supported',
};

// response keys are "200", ranges like "4XX", or "default" (anything not listed: usually the error shape)
function statusCodeOf(key, hasSuccess) {
  if (/^\d{3}$/.test(key)) return Number(key);
  const range = /^([1-5])XX$/i.exec(key);
  if (range) return Number(range[1]) * 100;
  return hasSuccess ? 500 : 200;
}

const previewLangOf = (ct) => (!ct ? 'text' : /json/i.test(ct) ? 'json' : /xml/i.test(ct) ? 'xml' : /html/i.test(ct) ? 'html' : 'text');
const asText = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const refName = (schema) => {
  const ref = schema?.$ref || schema?.items?.$ref;
  return ref ? ref.split('/').pop() : '';
};

function toXml(v, name, indent = '') {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (Array.isArray(v)) return v.map((x) => toXml(x, name, indent)).join('\n');
  if (v && typeof v === 'object') {
    const inner = Object.entries(v).map(([k, x]) => toXml(x, k, indent + '  ')).join('\n');
    return `${indent}<${name}>${inner ? '\n' + inner + '\n' + indent : ''}</${name}>`;
  }
  return `${indent}<${name}>${esc(v ?? '')}</${name}>`;
}

// how an example value is written into a body of content type ct
function bodyText(value, ct, schema, root) {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  if (/xml/i.test(ct || '')) {
    const s = deref(root, schema);
    const name = s.xml?.name || deref(root, s.items).xml?.name || refName(schema) || 'root';
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + toXml(value, name);
  }
  return JSON.stringify(value, null, 2);
}

// an explicit example for a parameter or header; with a key, prefer the named example of that key (OpenAPI 3 `examples`)
function explicitExample(root, p, key) {
  if (p.examples && typeof p.examples === 'object' && !Array.isArray(p.examples)) {
    const named = Object.entries(p.examples);
    const hit = (key && named.find(([k]) => k === key)) || (p.example === undefined && named[0]);
    if (hit) return deref(root, hit[1]).value;
  }
  return p.example ?? p['x-example'] ?? deref(root, p.schema).example;
}

// The variants of one response: one per named example and content type, or a sample made from the schema.
function responseVariants(root, isV2, resp, produces) {
  const variants = [];
  if (isV2) {
    const examples = Object.entries(resp.examples || {});
    if (examples.length) for (const [ct, value] of examples) variants.push({ ct, value, schema: resp.schema });
    else if (resp.schema) variants.push({ ct: produces[0] || 'application/json', value: sample(root, resp.schema, 0, 'response'), schema: resp.schema });
    else variants.push({ ct: null, value: undefined });
    return variants;
  }
  const content = Object.entries(resp.content || {});
  if (!content.length) return [{ ct: null, value: undefined }];
  for (const [ct, media] of content) {
    const named = Object.entries(media.examples || {});
    if (named.length) {
      for (const [key, ex0] of named) {
        const ex = deref(root, ex0);
        variants.push({ ct, key, label: ex.summary || key, value: ex.value, external: ex.externalValue, schema: media.schema });
      }
    } else {
      const value = media.example !== undefined ? media.example : media.schema ? sample(root, media.schema, 0, 'response') : undefined;
      variants.push({ ct, value, schema: media.schema });
    }
  }
  return variants;
}

function responseHeaders(root, resp) {
  const out = [];
  for (const [name, h0] of Object.entries(resp.headers || {})) {
    if (/^content-type$/i.test(name)) continue; // set from the media type
    const h = deref(root, h0);
    let value = explicitExample(root, h);
    if (value === undefined) value = h.schema ? sample(root, h.schema, 0, 'response') : h.type ? sample(root, h, 0, 'response') : '';
    out.push(kv(name, asText(value), { description: h.description || '' }));
  }
  return out;
}

export function importOpenApi(spec, filename = '') {
  const isV2 = !!spec.swagger;
  const c = newCollection({ name: spec.info?.title || 'API', description: spec.info?.description || '' });
  // kept so responses can be checked against the spec (contract tests)
  c.apiSpec = makeApiSpec(spec, filename);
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
      const f = newFolder({ name: tag, description: tagDesc, specTag: tag });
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
      req.specOp = `${method.toUpperCase()} ${path}`; // which operation it is, for re-imports
      const query = params.filter((p) => p.in === 'query');
      // with a key, query values come from the parameter examples of that name (to match a named response example)
      const queryString = (key) => {
        const qs = query.map((p) => `${p.name}=${asText(explicitExample(spec, p, key) ?? (p.schema ? sample(spec, p.schema, 0, 'request') : ''))}`);
        return qs.length ? '?' + qs.join('&') : '';
      };
      req.url = url + queryString();
      req.params = syncParamsFromUrl(req.url, []);
      req.params.forEach((p, i) => {
        p.description = query[i]?.description || '';
        if (query[i] && !query[i].required) p.enabled = true;
      });
      req.pathVars = syncPathVars(
        req.url,
        params.filter((p) => p.in === 'path').map((p) => kv(p.name, asText(explicitExample(spec, p)), { description: p.description || '' }))
      );
      req.headers = params.filter((p) => p.in === 'header').map((p) => kv(p.name, asText(explicitExample(spec, p)), { description: p.description || '' }));
      const bodyExamples = new Map(); // named request body examples, to pair with response examples of the same name

      if (isV2) {
        const bodyParam = params.find((p) => p.in === 'body');
        const formParams = params.filter((p) => p.in === 'formData');
        if (bodyParam) {
          const consumes = op.consumes || spec.consumes || [];
          const ct = consumes.find((x) => /json/i.test(x)) || consumes[0] || 'application/json';
          const given = bodyParam['x-examples']?.[ct] ?? bodyParam['x-example'];
          req.body.mode = 'raw';
          req.body.rawLang = previewLangOf(ct) === 'html' ? 'html' : previewLangOf(ct);
          req.body.raw = bodyText(given !== undefined ? given : sample(spec, bodyParam.schema, 0, 'request'), ct, bodyParam.schema, spec);
          req.headers.push(kv('Content-Type', ct));
        } else if (formParams.length) {
          const multipart = (op.consumes || spec.consumes || []).includes('multipart/form-data') || formParams.some((p) => p.type === 'file');
          req.body.mode = multipart ? 'formdata' : 'urlencoded';
          req.body[req.body.mode] = formParams.map((p) => kv(p.name, '', { type: p.type === 'file' ? 'file' : 'text', description: p.description || '' }));
        }
      } else if (op.requestBody) {
        const rb = deref(spec, op.requestBody);
        const content = rb.content || {};
        const ct = Object.keys(content).find((x) => /json/i.test(x)) || Object.keys(content)[0];
        const media = content[ct] || {};
        const named = Object.entries(media.examples || {}).map(([k, e]) => [k, deref(spec, e).value]);
        for (const [k, v] of named) bodyExamples.set(k, bodyText(v, ct, media.schema, spec));
        const example = media.example ?? (named.length ? named[0][1] : undefined) ?? sample(spec, media.schema, 0, 'request');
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
              const s = sample(spec, v, 0, 'request');
              return s == null || typeof s === 'object' ? '' : String(s);
            })(), { type: deref(spec, v).format === 'binary' ? 'file' : 'text' })
          );
        } else if (ct) {
          req.body.mode = 'raw';
          req.body.rawLang = /xml/.test(ct) ? 'xml' : 'text';
          req.body.raw = bodyText(example, ct, media.schema, spec);
          req.headers.push(kv('Content-Type', ct));
        }
      }

      // saved examples from the responses: one per status code, named example and content type
      const responses = Object.entries(op.responses || {});
      const hasSuccess = responses.some(([k]) => /^2/.test(k));
      const produces = op.produces || spec.produces || ['application/json'];
      for (const [key, resp0] of responses) {
        const resp = deref(spec, resp0);
        const code = statusCodeOf(key, hasSuccess);
        const status = STATUS_TEXT[code] || '';
        const described = (resp.description || '').trim().split('\n')[0].slice(0, 80);
        const base = key === 'default' ? `Default${described ? ` (${described})` : ''}` : described || `${code} ${status}`.trim();
        const headers = responseHeaders(spec, resp);
        const variants = responseVariants(spec, isV2, resp, produces);
        const manyTypes = new Set(variants.map((v) => v.ct)).size > 1;
        for (const v of variants) {
          const extra = [v.label, manyTypes && v.ct ? v.ct : ''].filter(Boolean).join(', ');
          let body = bodyText(v.value, v.ct, v.schema, spec);
          if (!body && v.external) body = `(example at ${v.external})`;
          req.examples.push({
            id: crypto.randomUUID(),
            name: extra ? `${base}: ${extra}` : base,
            specKey: `${key}|${v.key || ''}|${v.ct || ''}`, // which response it is, for re-imports
            code,
            status,
            headers: [...(v.ct ? [kv('Content-Type', v.ct)] : []), ...headers.map((h) => ({ ...h, id: crypto.randomUUID() }))],
            body,
            previewLanguage: previewLangOf(v.ct),
            // the request this response answers: same request, with the inputs of the same-named example where the spec gives them
            request: {
              method: req.method,
              url: url + queryString(v.key),
              body: (v.key && bodyExamples.get(v.key)) ?? (req.body.mode === 'raw' ? req.body.raw : ''),
            },
          });
        }
      }
      folderFor(op.tags?.[0]).items.push(req);
    }
  }
  return stampFromSpec(c);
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
