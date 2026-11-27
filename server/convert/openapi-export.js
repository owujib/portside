// Export a collection as an OpenAPI 3.0 document.
//
// Each HTTP request becomes an operation: the path from its URL (":id" and "{{id}}" segments become "{id}"),
// its query parameters, headers and body as parameters and a request body (with the value as the example and a
// schema inferred from it), and its saved examples as responses. Folders become tags, the collection's auth a
// security scheme, and the baseUrl variable (or the common host) the server.
//
// When the collection has an attached spec (it came from OpenAPI, or one was attached for contract tests), the
// operations that spec knows keep its response schemas and components, so a round trip doesn't lose them.
import * as yaml from 'js-yaml';
import { walk } from '../../shared/model.js';
import { splitUrl, parseQuery } from '../../shared/url.js';

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
const HIDDEN_HEADERS = /^(content-type|content-length|host|authorization|cookie|user-agent|accept-encoding|connection)$/i;

/** A JSON Schema for a sample value (the shape, with the value as its example only at the top). */
export function inferSchema(v, depth = 0) {
  if (v === null) return { nullable: true };
  if (Array.isArray(v)) {
    const items = v.length ? inferSchema(v[0], depth + 1) : {};
    return { type: 'array', items };
  }
  if (typeof v === 'object') {
    if (depth > 10) return { type: 'object' };
    return { type: 'object', properties: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, inferSchema(x, depth + 1)])) };
  }
  if (typeof v === 'number') return { type: Number.isInteger(v) ? 'integer' : 'number' };
  if (typeof v === 'boolean') return { type: 'boolean' };
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return { type: 'string', format: 'date-time' };
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return { type: 'string', format: 'date' };
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return { type: 'string', format: 'uuid' };
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)) return { type: 'string', format: 'email' };
  return { type: 'string' };
}

/** A query or path value as a typed example ("10" is the integer 10, "true" a boolean). */
const typedValue = (s) => {
  if (/^-?\d+$/.test(s) && s.length < 16) return Number(s);
  if (/^-?\d+\.\d+$/.test(s)) return Number(s);
  if (s === 'true' || s === 'false') return s === 'true';
  return s;
};
const hasVars = (s) => /\{\{[^}]+\}\}/.test(String(s));
const exampleOf = (value) => (value === '' || hasVars(value) ? undefined : value);

const tryJson = (s) => {
  try {
    return { ok: true, value: JSON.parse(s) };
  } catch {
    return { ok: false };
  }
};

/** Splits a request URL into the server part and the path template. */
export function pathOf(url, serverPrefixes) {
  let { base } = splitUrl(String(url || ''));
  for (const p of serverPrefixes) if (p && base.startsWith(p)) {
    base = base.slice(p.length);
    break;
  }
  base = base.replace(/^\{\{[^}]+\}\}/, ''); // a variable standing for the server
  base = base.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, ''); // a literal host
  const names = [];
  const path =
    ('/' + base.replace(/^\/+/, ''))
      .split('/')
      .map((seg) => {
        let m = /^:([\w.-]+)$/.exec(seg) || /^\{\{([\w.-]+)\}\}$/.exec(seg) || /^\{([\w.-]+)\}$/.exec(seg);
        if (!m) return seg;
        names.push(m[1]);
        return `{${m[1]}}`;
      })
      .join('/')
      .replace(/\/+$/, '') || '/';
  return { path, names };
}

const contentTypeOf = (r) => r.headers?.find((h) => h.enabled !== false && /^content-type$/i.test(h.key))?.value;
const RAW_TYPES = { json: 'application/json', xml: 'application/xml', html: 'text/html', javascript: 'application/javascript', text: 'text/plain' };

function requestBody(r) {
  const b = r.body || {};
  if (b.mode === 'raw' && b.raw?.trim()) {
    const ct = contentTypeOf(r) || RAW_TYPES[b.rawLang] || 'text/plain';
    const j = /json/i.test(ct) ? tryJson(b.raw) : { ok: false };
    const media = j.ok ? { schema: inferSchema(j.value), example: j.value } : { schema: { type: 'string' }, ...(hasVars(b.raw) ? {} : { example: b.raw }) };
    return { required: true, content: { [ct]: media } };
  }
  if (b.mode === 'urlencoded' || b.mode === 'formdata') {
    const rows = (b[b.mode] || []).filter((x) => x.enabled !== false && x.key);
    if (!rows.length) return null;
    const properties = {};
    for (const x of rows) {
      properties[x.key] = x.type === 'file' ? { type: 'string', format: 'binary' } : { type: 'string', ...(exampleOf(x.value) !== undefined && { example: x.value }), ...(x.description && { description: x.description }) };
    }
    return { required: true, content: { [b.mode === 'formdata' ? 'multipart/form-data' : 'application/x-www-form-urlencoded']: { schema: { type: 'object', properties } } } };
  }
  if (b.mode === 'graphql' && b.graphql?.query) {
    const vars = tryJson(b.graphql.variables || '{}');
    const example = { query: b.graphql.query, ...(vars.ok && vars.value && Object.keys(vars.value).length ? { variables: vars.value } : {}) };
    return { required: true, content: { 'application/json': { schema: { type: 'object', properties: { query: { type: 'string' }, variables: { type: 'object' } } }, example } } };
  }
  if (b.mode === 'binary') return { required: true, content: { [contentTypeOf(r) || 'application/octet-stream']: { schema: { type: 'string', format: 'binary' } } } };
  return null;
}

function responsesOf(r) {
  const out = {};
  for (const e of r.examples || []) {
    const key = String(e.code || 200);
    const ct = e.headers?.find((h) => /^content-type$/i.test(h.key))?.value?.split(';')[0].trim() || (e.previewLanguage === 'json' ? 'application/json' : e.body ? 'text/plain' : '');
    const resp = (out[key] ||= { description: e.name || e.status || key });
    const headers = (e.headers || []).filter((h) => h.key && !/^(content-type|content-length|date|connection|transfer-encoding|keep-alive)$/i.test(h.key));
    if (headers.length) {
      resp.headers ||= {};
      for (const h of headers) resp.headers[h.key] ||= { schema: { type: 'string' }, ...(h.value && { example: h.value }), ...(h.description && { description: h.description }) };
    }
    if (!ct || !e.body) continue;
    resp.content ||= {};
    const j = /json/i.test(ct) ? tryJson(e.body) : { ok: false };
    const value = j.ok ? j.value : e.body;
    const media = (resp.content[ct] ||= { schema: j.ok ? inferSchema(value) : { type: 'string' } });
    // more than one example of the same status and type: named examples
    if (media.example === undefined && !media.examples) media.example = value;
    else {
      if (!media.examples) {
        media.examples = { [slug(resp.description)]: { value: media.example } };
        delete media.example;
      }
      media.examples[uniqueKey(media.examples, slug(e.name))] = { summary: e.name, value };
    }
  }
  if (!Object.keys(out).length) out['200'] = { description: 'OK' };
  return out;
}
const slug = (s) => String(s || 'example').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'example';
const uniqueKey = (obj, k) => {
  let key = k;
  for (let i = 2; obj[key]; i++) key = `${k}-${i}`;
  return key;
};

function securityOf(auth) {
  switch (auth?.type) {
    case 'bearer':
      return ['bearerAuth', { type: 'http', scheme: 'bearer' }];
    case 'basic':
      return ['basicAuth', { type: 'http', scheme: 'basic' }];
    case 'digest':
      return ['digestAuth', { type: 'http', scheme: 'digest' }];
    case 'apikey':
      return ['apiKeyAuth', { type: 'apiKey', name: auth.key || 'X-API-Key', in: auth.in === 'query' ? 'query' : 'header' }];
    case 'oauth2': {
      const flow = auth.grantType === 'client_credentials' ? 'clientCredentials' : auth.grantType === 'password' ? 'password' : auth.grantType === 'implicit' ? 'implicit' : 'authorizationCode';
      const f = { scopes: Object.fromEntries(String(auth.scope || '').split(/\s+/).filter(Boolean).map((s) => [s, ''])) };
      if (flow !== 'clientCredentials' && flow !== 'password') f.authorizationUrl = auth.authUrl || 'https://example.com/oauth/authorize';
      if (flow !== 'implicit') f.tokenUrl = auth.accessTokenUrl || 'https://example.com/oauth/token';
      return ['oauth2', { type: 'oauth2', flows: { [flow]: f } }];
    }
    default:
      return null;
  }
}

/** The response schemas the attached spec has for an operation, matched by method and path template. */
function attachedOperation(apiSpec, method, path) {
  const paths = apiSpec?.spec?.paths || {};
  const norm = (p) => p.replace(/\{[^}]+\}/g, '{}').replace(/\/+$/, '') || '/';
  for (const [p, item] of Object.entries(paths)) if (norm(p) === norm(path) && item?.[method]) return { path: p, op: item[method] };
  return null;
}

/**
 * Returns the OpenAPI 3.0 document for a collection.
 * opts.variables: values to show for {{vars}} in the server URL (the collection's own variables are used anyway).
 */
export function exportOpenApi(c, { variables = [] } = {}) {
  const vars = new Map([...(variables || []), ...(c.variables || [])].filter((v) => v.enabled !== false).map((v) => [v.key, v.value]));
  const attached = c.apiSpec?.spec;
  const fromSwagger = attached && !attached.openapi; // Swagger 2 response shapes differ; don't copy them into 3.0
  const doc = {
    openapi: '3.0.3',
    info: { title: c.name || 'API', version: attached?.info?.version || '1.0.0', ...(c.description && { description: c.description }) },
    servers: [],
    tags: [],
    paths: {},
  };

  // servers: the baseUrl variable, else the hosts the requests use
  const prefixes = [];
  const baseUrl = vars.get('baseUrl');
  if (baseUrl) {
    doc.servers.push({ url: String(baseUrl).replace(/\/+$/, '') });
    prefixes.push('{{baseUrl}}');
  }
  if (!attached?.servers && !baseUrl) {
    const hosts = new Set();
    walk(c, (n) => {
      const m = n.type === 'request' && /^([a-z][a-z0-9+.-]*:\/\/[^/?#]+)/i.exec(String(n.url || ''));
      if (m) hosts.add(m[1]);
    });
    for (const h of hosts) doc.servers.push({ url: h });
  } else if (attached?.servers && !baseUrl) doc.servers.push(...attached.servers);

  const schemes = {};
  const addSecurity = (auth) => {
    const s = securityOf(auth);
    if (!s) return null;
    schemes[s[0]] = s[1];
    return [{ [s[0]]: auth.type === 'oauth2' ? String(auth.scope || '').split(/\s+/).filter(Boolean) : [] }];
  };
  const rootSecurity = addSecurity(c.auth);
  if (rootSecurity) doc.security = rootSecurity;

  const operationIds = new Set();
  const skipped = [];
  const visit = (node, tagName, inherited) => {
    for (const n of node.items || []) {
      if (n.type === 'folder') {
        if (!doc.tags.some((t) => t.name === n.name)) doc.tags.push({ name: n.name, ...(n.description && { description: n.description }) });
        visit(n, tagName || n.name, n.auth?.type && n.auth.type !== 'inherit' ? n.auth : inherited);
        continue;
      }
      if (n.type !== 'request') {
        skipped.push({ name: n.name, type: n.type });
        continue;
      }
      const method = String(n.method || 'GET').toLowerCase();
      if (!METHODS.includes(method)) {
        skipped.push({ name: n.name, type: n.method });
        continue;
      }
      const { path, names } = pathOf(n.url, prefixes);
      const item = (doc.paths[path] ||= {});
      if (item[method]) {
        // two requests for the same operation (a variant with other inputs): add its examples as more responses
        const extra = responsesOf(n);
        for (const [k, v] of Object.entries(extra)) if (!item[method].responses[k] && n.examples?.length) item[method].responses[k] = v;
        continue;
      }
      const op = { summary: n.name, ...(tagName && { tags: [tagName] }), ...(n.description && { description: n.description }) };
      op.operationId = uniqueId(operationIds, n.name);
      const params = [];
      for (const name of names) {
        const pv = n.pathVars?.find((v) => v.key === name);
        const val = pv ? exampleOf(pv.value) : undefined;
        params.push({ name, in: 'path', required: true, schema: val !== undefined ? inferSchema(typedValue(val)) : { type: 'string' }, ...(val !== undefined && { example: typedValue(val) }), ...(pv?.description && { description: pv.description }) });
      }
      const query = n.params?.length ? n.params : parseQuery(splitUrl(n.url).query).map((q) => ({ ...q, enabled: true }));
      for (const q of query) {
        if (!q.key || params.some((p) => p.in === 'query' && p.name === q.key)) continue;
        const val = exampleOf(q.value);
        params.push({ name: q.key, in: 'query', schema: val !== undefined ? inferSchema(typedValue(val)) : { type: 'string' }, ...(val !== undefined && { example: typedValue(val) }), ...(q.description && { description: q.description }) });
      }
      for (const h of n.headers || []) {
        if (!h.key || h.enabled === false || HIDDEN_HEADERS.test(h.key)) continue;
        const val = exampleOf(h.value);
        params.push({ name: h.key, in: 'header', schema: { type: 'string' }, ...(val !== undefined && { example: val }), ...(h.description && { description: h.description }) });
      }
      if (params.length) op.parameters = params;
      const body = requestBody(n);
      if (body && !['get', 'head'].includes(method)) op.requestBody = body;
      op.responses = responsesOf(n);
      // the attached spec's responses (schemas, descriptions) win for the status codes it documents
      const known = !fromSwagger && attachedOperation(c.apiSpec, method, path);
      if (known) {
        if (!n.examples?.length && Object.keys(known.op.responses || {}).length) op.responses = {}; // no placeholder "200 OK" next to the real ones
        for (const [k, v] of Object.entries(known.op.responses || {})) op.responses[k] = mergeResponse(v, op.responses[k]);
      }
      const own = n.auth?.type && n.auth.type !== 'inherit' ? n.auth : inherited;
      if (own !== c.auth) {
        if (own?.type === 'noauth') op.security = [];
        else {
          const s = addSecurity(own);
          if (s) op.security = s;
        }
      }
      item[method] = op;
    }
  };
  visit(c, '', c.auth);

  if (!doc.tags.length) delete doc.tags;
  if (!doc.servers.length) delete doc.servers;
  const components = {};
  if (Object.keys(schemes).length) components.securitySchemes = schemes;
  if (!fromSwagger && attached?.components) Object.assign(components, structuredClone(attached.components));
  if (Object.keys(components).length) doc.components = components;
  // stable order: paths sorted, as in most hand-written specs
  doc.paths = Object.fromEntries(Object.entries(doc.paths).sort(([a], [b]) => a.localeCompare(b)));
  return { doc, skipped };
}

// the spec's documented response, with the example from the collection added where the spec has none
function mergeResponse(fromSpec, fromCollection) {
  const r = structuredClone(fromSpec);
  if (!fromCollection || r.$ref) return r;
  if (!r.description) r.description = fromCollection.description;
  for (const [ct, media] of Object.entries(fromCollection.content || {})) {
    r.content ||= {};
    const target = (r.content[ct] ||= {});
    if (!target.schema) target.schema = media.schema;
    if (target.example === undefined && !target.examples) {
      if (media.example !== undefined) target.example = media.example;
      else if (media.examples) target.examples = media.examples;
    }
  }
  return r;
}

const uniqueId = (used, name) => {
  const words = String(name || 'operation').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/);
  const base = words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w[0].toLowerCase() + w.slice(1))).join('') || 'operation';
  let id = base;
  for (let i = 2; used.has(id); i++) id = base + i;
  used.add(id);
  return id;
};

export const toYaml = (doc) => yaml.dump(doc, { noRefs: true, lineWidth: 120 });
