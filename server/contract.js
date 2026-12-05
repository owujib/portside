// Contract testing: check real responses against the OpenAPI / Swagger spec a collection was imported from (or that
// was attached to it). Each response gets test results like a script's (status documented, Content-Type documented,
// body matches the schema, required headers present), so the app, the runner and the CLI report them and CI fails.
import * as yaml from 'js-yaml';
import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
const SPEC_ID = 'urn:portside:spec';

// ---------------- the spec kept on a collection ----------------

/** Parses an OpenAPI 3.x / Swagger 2.0 document (JSON or YAML). */
export function parseSpec(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    try {
      doc = yaml.load(text);
    } catch (e) {
      throw new Error('Could not read the spec as JSON or YAML: ' + e.message);
    }
  }
  if (!doc || typeof doc !== 'object' || !(doc.openapi || doc.swagger)) throw new Error('This is not an OpenAPI 3.x or Swagger 2.0 document (no "openapi" or "swagger" field)');
  if (!doc.paths || typeof doc.paths !== 'object') throw new Error('The spec has no paths');
  return doc;
}

/** What a collection stores: only the parts needed to check responses (no examples, descriptions or request details). */
export function makeApiSpec(doc, source = '') {
  const spec = {
    ...(doc.openapi ? { openapi: doc.openapi } : { swagger: doc.swagger }),
    info: { title: doc.info?.title || '', version: doc.info?.version || '' },
  };
  if (doc.servers) spec.servers = doc.servers.map((s) => ({ url: s.url, variables: s.variables }));
  for (const k of ['host', 'basePath', 'produces', 'definitions', 'responses']) if (doc[k] !== undefined) spec[k] = doc[k];
  if (doc.components) {
    const { schemas, responses, headers } = doc.components;
    spec.components = { ...(schemas && { schemas }), ...(responses && { responses }), ...(headers && { headers }) };
  }
  spec.paths = {};
  let operations = 0;
  for (const [p, item] of Object.entries(doc.paths || {})) {
    for (const m of METHODS) {
      const op = item?.[m];
      if (!op) continue;
      (spec.paths[p] ||= {})[m] = { responses: op.responses || {}, ...(op.produces && { produces: op.produces }), ...(op.operationId && { operationId: op.operationId }) };
      operations++;
    }
  }
  return { title: doc.info?.title || 'API', version: String(doc.openapi || doc.swagger), source, attachedAt: Date.now(), validate: true, operations, spec };
}

// ---------------- matching a request to an operation ----------------

const segs = (p) => p.split('/').filter(Boolean);
const segRegex = (s) => new RegExp('^' + s.split(/(\{[^}]+\})/).map((x) => (/^\{.+\}$/.test(x) ? '[^/]+' : x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('') + '$');

function basePaths(spec) {
  const out = new Set(['']);
  if (spec.basePath) out.add(spec.basePath.replace(/\/+$/, ''));
  for (const s of spec.servers || []) {
    const url = String(s.url || '').replace(/\{(\w+)\}/g, (m, n) => s.variables?.[n]?.default ?? m);
    try {
      out.add(new URL(url, 'http://x').pathname.replace(/\/+$/, ''));
    } catch {}
  }
  return [...out];
}

// literal segments count more than templated ones; -1 when they don't match
function scoreSegments(template, actual) {
  if (template.length !== actual.length) return -1;
  let s = 0;
  for (let i = 0; i < template.length; i++) {
    if (template[i] === actual[i]) s += 3;
    else if (template[i].includes('{') && segRegex(template[i]).test(actual[i])) s += 1;
    else return -1;
  }
  return s;
}

/** The operation for a method and URL: { path, method, op } or null. */
export function matchOperation(spec, method, url) {
  let pathname;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  const actual = segs(pathname).map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
  const m = String(method).toLowerCase();
  const bases = basePaths(spec).map(segs);
  let best = null;
  for (const [p, item] of Object.entries(spec.paths || {})) {
    const op = item?.[m];
    if (!op) continue;
    const t = segs(p);
    let score = -1;
    // the whole path after one of the spec's base paths
    for (const b of bases) {
      if (b.length > actual.length || b.some((x, i) => x !== actual[i])) continue;
      const s = scoreSegments(t, actual.slice(b.length));
      if (s >= 0) score = Math.max(score, 1000 + s);
    }
    // or the end of the path (the server sits under another prefix, e.g. a gateway); needs a literal segment
    if (score < 0 && t.some((x) => !x.includes('{')) && actual.length > t.length) {
      const s = scoreSegments(t, actual.slice(actual.length - t.length));
      if (s >= 0) score = s;
    }
    if (score >= 0 && (!best || score > best.score)) best = { score, path: p, method: m, op };
  }
  return best && { path: best.path, method: best.method, op: best.op };
}

// ---------------- schema validation ----------------

// OpenAPI 3.0 and Swagger 2.0 schemas are close to JSON Schema draft 4; adjust the differences so Ajv reads them right
function toJsonSchema(node, isOas30OrSwagger) {
  if (Array.isArray(node)) return node.map((x) => toJsonSchema(x, isOas30OrSwagger));
  if (!node || typeof node !== 'object') return node;
  const o = {};
  for (const [k, v] of Object.entries(node)) o[k] = toJsonSchema(v, isOas30OrSwagger);
  if (!isOas30OrSwagger) return o;
  if (o.nullable === true) {
    if (typeof o.type === 'string') o.type = [o.type, 'null'];
    if (Array.isArray(o.enum) && !o.enum.includes(null)) o.enum = [...o.enum, null];
    if (o.$ref) {
      const { $ref, ...rest } = o;
      return { ...rest, anyOf: [{ $ref }, { type: 'null' }] };
    }
  }
  if (o.exclusiveMinimum === true && typeof o.minimum === 'number') (o.exclusiveMinimum = o.minimum), delete o.minimum;
  if (o.exclusiveMaximum === true && typeof o.maximum === 'number') (o.exclusiveMaximum = o.maximum), delete o.maximum;
  if (o.exclusiveMinimum === false) delete o.exclusiveMinimum;
  if (o.exclusiveMaximum === false) delete o.exclusiveMaximum;
  if (o.type === 'file') delete o.type; // Swagger 2 file responses
  return o;
}

const FORMATS = {
  'date-time': /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?([Zz]|[+-]\d{2}:?\d{2})?$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
  time: /^\d{2}:\d{2}(:\d{2}(\.\d+)?)?([Zz]|[+-]\d{2}:?\d{2})?$/,
  email: /^[^\s@]+@[^\s@]+$/,
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  uri: /^[a-z][a-z0-9+.-]*:[^\s]*$/i,
  ipv4: /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/,
  byte: /^[A-Za-z0-9+/]*={0,2}$/,
  int32: { type: 'number', validate: (n) => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647 },
};

const validators = new WeakMap(); // apiSpec.spec -> { ajv, compiled: Map }
function validatorFor(spec) {
  let v = validators.get(spec);
  if (!v) {
    const is31 = /^3\.1/.test(String(spec.openapi || ''));
    const A = is31 ? Ajv2020 : Ajv;
    const ajv = new A({ allErrors: true, strict: false, validateSchema: false, logger: false, validateFormats: true });
    for (const [name, f] of Object.entries(FORMATS)) ajv.addFormat(name, f);
    for (const name of ['int64', 'float', 'double', 'binary', 'password', 'uri-reference', 'hostname', 'ipv6', 'regex']) ajv.addFormat(name, true);
    ajv.addSchema({ ...toJsonSchema(spec, !is31), $id: SPEC_ID });
    v = { ajv, compiled: new Map() };
    validators.set(spec, v);
  }
  return v;
}

const pointer = (parts) => '#/' + parts.map((p) => String(p).replace(/~/g, '~0').replace(/\//g, '~1')).join('/');
const pathOf = (instancePath) =>
  '$' + instancePath.split('/').slice(1).map((p) => (/^\d+$/.test(p) ? `[${p}]` : /^[A-Za-z_$][\w$]*$/.test(p) ? '.' + p : `[${JSON.stringify(p.replace(/~1/g, '/').replace(/~0/g, '~'))}]`)).join('');
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
function valueAt(data, instancePath) {
  let v = data;
  for (const p of instancePath.split('/').slice(1)) v = v?.[p.replace(/~1/g, '/').replace(/~0/g, '~')];
  return v;
}

function describe(err, data) {
  const where = pathOf(err.instancePath);
  switch (err.keyword) {
    case 'type':
      return `${where} should be ${err.params.type}, got ${typeOf(valueAt(data, err.instancePath))}`;
    case 'required':
      return `${where} is missing required property "${err.params.missingProperty}"`;
    case 'additionalProperties':
      return `${where} has a property the spec does not allow: "${err.params.additionalProperty}"`;
    case 'enum':
      return `${where} should be one of ${err.params.allowedValues.map((x) => JSON.stringify(x)).join(', ')}, got ${JSON.stringify(valueAt(data, err.instancePath))}`;
    case 'format':
      return `${where} should be a valid ${err.params.format}, got ${JSON.stringify(valueAt(data, err.instancePath))}`;
    default:
      return `${where} ${err.message}`;
  }
}

/** Validates data against the schema at a JSON pointer of the spec: [] when it is valid, else readable messages. */
export function validateAt(spec, parts, data) {
  const { ajv, compiled } = validatorFor(spec);
  const ref = SPEC_ID + pointer(parts);
  let fn = compiled.get(ref);
  if (!fn) {
    fn = ajv.compile({ $ref: ref });
    compiled.set(ref, fn);
  }
  if (fn(data)) return [];
  // oneOf/anyOf report every branch; keep the specific messages first and drop repeats
  const seen = new Set();
  const msgs = [];
  for (const e of [...fn.errors].sort((a, b) => Number(['oneOf', 'anyOf'].includes(a.keyword)) - Number(['oneOf', 'anyOf'].includes(b.keyword)))) {
    const m = describe(e, data);
    if (!seen.has(m)) seen.add(m), msgs.push(m);
  }
  return msgs;
}

// ---------------- checking a response ----------------

const refParts = (ref) => ref.slice(2).split('/').map((k) => k.replace(/~1/g, '/').replace(/~0/g, '~'));
function deref(spec, obj) {
  for (let i = 0; obj?.$ref && i < 20; i++) obj = obj.$ref.startsWith('#/') ? refParts(obj.$ref).reduce((o, k) => o?.[k], spec) : null;
  return obj?.$ref ? {} : obj || {};
}
// the JSON pointer of a response object, following a $ref to components/responses
function responseLocation(spec, path, method, key) {
  let parts = ['paths', path, method, 'responses', key];
  for (let i = 0, r = spec.paths[path][method].responses[key]; r?.$ref?.startsWith('#/') && i < 20; i++) {
    parts = refParts(r.$ref);
    r = parts.reduce((o, k) => o?.[k], spec);
  }
  return parts;
}

const mediaType = (ct) => String(ct || '').split(';')[0].trim().toLowerCase();
function mediaMatches(pattern, actual) {
  const [pt, ps] = pattern.toLowerCase().split(';')[0].trim().split('/');
  const [at, as] = actual.split('/');
  return (pt === '*' || pt === at) && (ps === '*' || ps === as);
}
const isJson = (ct) => /(^|\/|\+)json$/i.test(mediaType(ct)) || /\/json\b/i.test(ct);

/**
 * Checks one response. Returns test records ({ name, passed, error, skipped, source: 'contract' }), or [] when the
 * collection has no spec or checking is off.
 */
export function checkResponse(apiSpec, { method, url, status, headers = [], body }) {
  if (!apiSpec?.spec || apiSpec.validate === false) return [];
  const spec = apiSpec.spec;
  const test = (name, error) => ({ name: `Contract: ${name}`, passed: !error, error: error || null, skipped: false, source: 'contract' });
  const match = matchOperation(spec, method, url);
  if (!match) {
    let p = url;
    try {
      p = new URL(url).pathname;
    } catch {}
    return [{ name: `Contract: not checked, ${method.toUpperCase()} ${p} is not in ${apiSpec.title}`, passed: true, error: null, skipped: true, source: 'contract' }];
  }
  const { path, method: m, op } = match;
  const label = `${m.toUpperCase()} ${path}`;
  const responses = op.responses || {};
  const keys = Object.keys(responses);
  const code = String(status);
  const key = keys.find((k) => k === code) || keys.find((k) => k.toUpperCase() === `${code[0]}XX`) || (keys.includes('default') ? 'default' : null);
  const out = [];
  if (!key) {
    out.push(test(`status ${status} is documented for ${label}`, `${label} documents ${keys.join(', ') || 'no responses'}; got ${status}`));
    return out;
  }
  out.push(test(`status ${status} is documented for ${label}`));

  const loc = responseLocation(spec, path, m, key);
  const resp = deref(spec, loc.reduce((o, k) => o?.[k], spec));
  const header = (n) => headers.find(([k]) => k.toLowerCase() === n)?.[1];
  const ct = header('content-type') || '';
  const text = body == null ? '' : Buffer.isBuffer(body) ? body.toString('utf8') : String(body);
  const isHead = m === 'head';

  // required response headers (OpenAPI 3)
  const required = Object.entries(resp.headers || {}).filter(([n, h]) => !/^content-type$/i.test(n) && deref(spec, h)?.required);
  if (required.length) {
    const missing = required.filter(([n]) => header(n.toLowerCase()) === undefined).map(([n]) => n);
    out.push(test('required response headers are present', missing.length ? `missing ${missing.join(', ')}` : null));
  }

  // where the schema is: OpenAPI 3 content[media].schema, Swagger 2 schema
  let schemaParts = null;
  if (spec.openapi) {
    const content = resp.content || {};
    const types = Object.keys(content);
    if (!types.length) {
      if (text.trim() && !isHead && status !== 204) out.push(test(`${status} has no body`, `the spec documents no body for ${status}, got ${text.length} bytes (${mediaType(ct) || 'no Content-Type'})`));
      return out;
    }
    if (isHead || status === 204 || status === 304) return out;
    const actual = mediaType(ct);
    const hit = actual && (types.find((t) => mediaType(t) === actual) || types.find((t) => mediaMatches(t, actual)));
    out.push(test(`Content-Type ${actual || '(none)'} is documented`, hit ? null : `the spec documents ${types.join(', ')} for ${status}`));
    if (!hit || !content[hit]?.schema) return out;
    schemaParts = [...loc, 'content', hit, 'schema'];
  } else {
    if (!resp.schema || isHead || status === 204 || status === 304) return out;
    const produces = op.produces || spec.produces;
    const actual = mediaType(ct);
    if (produces?.length) out.push(test(`Content-Type ${actual || '(none)'} is documented`, actual && produces.some((p) => mediaMatches(p, actual)) ? null : `the spec produces ${produces.join(', ')}`));
    schemaParts = [...loc, 'schema'];
  }

  // body against the schema: JSON bodies only (XML and text are not checked)
  if (ct && !isJson(ct)) return out;
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    out.push(test('body matches the schema', text.trim() ? 'the body is not valid JSON' : 'the body is empty'));
    return out;
  }
  let msgs;
  try {
    msgs = validateAt(spec, schemaParts, data);
  } catch (e) {
    out.push({ ...test('body matches the schema', null), skipped: true, name: `Contract: body not checked, the schema could not be read (${e.message})` });
    return out;
  }
  out.push(test('body matches the schema', msgs.length ? msgs.slice(0, 3).join('; ') + (msgs.length > 3 ? `; and ${msgs.length - 3} more` : '') : null));
  return out;
}
