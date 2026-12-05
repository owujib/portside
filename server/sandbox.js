// Postman-compatible `pm.*` scripting sandbox for pre-request and test scripts.
// This module builds the pm.* API inside a node:vm context. node:vm alone is not a security boundary,
// so the server never calls runScript here directly: script-runner.js executes it inside script-host.js,
// a separate process running under Node's permission model (no file writes, no child processes).
import vm from 'node:vm';
import util from 'node:util';
import crypto from 'node:crypto';
import * as chai from 'chai';
import _ from 'lodash';
import CryptoJS from 'crypto-js';
import Ajv from 'ajv';
import { XMLParser } from 'fast-xml-parser';
import { parse as csvParseSync } from 'csv-parse/sync';
import path from 'node:path';
import assert from 'node:assert';
import events from 'node:events';
import querystring from 'node:querystring';
import { StringDecoder } from 'node:string_decoder';
import { interpolate, layeredLookup, freezeInitial } from '../shared/variables.js';
import { parseQuery, splitUrl, buildQuery } from '../shared/url.js';
import { uid } from '../shared/model.js';

// ---------------- tv4 (JSON schema) adapter on top of Ajv ----------------
// Postman still ships tv4 for old scripts. This keeps its API (validate/validateResult/validateMultiple/error)
// and validates with Ajv; schemas that only draft-04 understands may behave slightly differently.
const tv4Shim = (() => {
  const ajv = new Ajv({ allErrors: true, strict: false });
  const toErr = (e) => e && { message: e.message, dataPath: e.instancePath, schemaPath: e.schemaPath, params: e.params };
  const api = {
    error: null,
    missing: [],
    validate(data, schema) {
      const v = ajv.compile(schema);
      const ok = v(data);
      api.error = ok ? null : toErr(v.errors[0]);
      return ok;
    },
    validateResult(data, schema) {
      const valid = api.validate(data, schema);
      return { valid, error: api.error, missing: [] };
    },
    validateMultiple(data, schema) {
      const v = ajv.compile(schema);
      const valid = v(data);
      return { valid, errors: valid ? [] : v.errors.map(toErr), missing: [] };
    },
  };
  return api;
})();

// ---------------- variable scopes ----------------

export class VarScope {
  constructor(values = [], name = '') {
    this.values = values; // shared reference: mutations flow back to the owner
    this.name = name;
    this.changed = false;
  }
  _find(k) {
    for (let i = this.values.length - 1; i >= 0; i--) if (this.values[i].key === k && this.values[i].enabled !== false) return this.values[i];
    return undefined;
  }
  get(k) {
    return this._find(k)?.value;
  }
  has(k) {
    return !!this._find(k);
  }
  set(k, v) {
    if (typeof k !== 'string' || !k) return;
    const f = this.values.find((x) => x.key === k);
    // scripts change the CURRENT value; the initial value stays as it was (Postman behaviour)
    if (f) {
      freezeInitial(f);
      f.value = v;
      f.enabled = true;
    } else this.values.push({ id: uid(), key: k, value: v, initial: '', enabled: true, type: 'default' });
    this.changed = true;
  }
  unset(k) {
    for (let i = this.values.length - 1; i >= 0; i--) if (this.values[i].key === k) this.values.splice(i, 1);
    this.changed = true;
  }
  clear() {
    this.values.splice(0, this.values.length);
    this.changed = true;
  }
  toObject() {
    const o = {};
    for (const v of this.values) if (v.enabled !== false) o[v.key] = v.value;
    return o;
  }
}

export function createScopes({ globals = [], collection = [], environment = [], data = {}, local = [] } = {}) {
  const dataArr = Object.entries(data || {}).map(([key, value]) => ({ key, value, enabled: true }));
  const s = {
    globals: new VarScope(globals, 'Global'),
    collection: new VarScope(collection, 'Collection'),
    environment: new VarScope(environment, 'Environment'),
    data: new VarScope(dataArr, 'Data'),
    local: new VarScope(local, 'Local'),
  };
  s.lookup = layeredLookup([s.local.values, s.data.values, s.environment.values, s.collection.values, s.globals.values]);
  s.resolve = (str) => interpolate(str, s.lookup);
  return s;
}

// ---------------- property lists (headers, query, form params) ----------------

class PropertyList {
  constructor(arr, onChange = () => {}) {
    this._arr = arr;
    this._onChange = onChange;
  }
  _norm(h) {
    if (typeof h === 'string') {
      const i = h.indexOf(':');
      return { key: (i < 0 ? h : h.slice(0, i)).trim(), value: i < 0 ? '' : h.slice(i + 1).trim(), enabled: true };
    }
    return { key: h.key, value: h.value == null ? '' : String(h.value), enabled: h.disabled ? false : true };
  }
  _active() {
    return this._arr.filter((x) => x.enabled !== false);
  }
  _idx(key) {
    const k = String(key).toLowerCase();
    return this._arr.findIndex((x) => String(x.key).toLowerCase() === k && x.enabled !== false);
  }
  add(h) {
    this._arr.push({ id: uid(), ...this._norm(h) });
    this._onChange();
  }
  append(h) {
    this.add(h);
  }
  upsert(h) {
    const n = this._norm(h);
    const i = this._idx(n.key);
    if (i >= 0) this._arr[i].value = n.value;
    else this._arr.push({ id: uid(), ...n });
    this._onChange();
  }
  remove(key) {
    const pred = typeof key === 'function' ? key : (x) => String(x.key).toLowerCase() === String(key?.key ?? key).toLowerCase();
    for (let i = this._arr.length - 1; i >= 0; i--) if (pred(this._arr[i])) this._arr.splice(i, 1);
    this._onChange();
  }
  clear() {
    this._arr.splice(0, this._arr.length);
    this._onChange();
  }
  get(key) {
    const i = this._idx(key);
    return i >= 0 ? this._arr[i].value : undefined;
  }
  one(key) {
    const i = this._idx(key);
    return i >= 0 ? { key: this._arr[i].key, value: this._arr[i].value } : undefined;
  }
  has(key, value) {
    const i = this._idx(key);
    return i >= 0 && (value === undefined || this._arr[i].value === value);
  }
  all() {
    return this._active().map((x) => ({ key: x.key, value: x.value }));
  }
  each(fn) {
    this.all().forEach(fn);
  }
  map(fn) {
    return this.all().map(fn);
  }
  filter(fn) {
    return this.all().filter(fn);
  }
  find(fn) {
    return this.all().find(fn);
  }
  count() {
    return this._active().length;
  }
  toObject() {
    const o = {};
    for (const x of this._active()) o[x.key] = x.value;
    return o;
  }
  toJSON() {
    return this.all();
  }
  toString() {
    return this.all()
      .map((x) => `${x.key}: ${x.value}`)
      .join('\n');
  }
}

// ---------------- response object ----------------

export function makeResponse(res) {
  if (!res) return undefined;
  const headers = new PropertyList(res.headers.map(([key, value]) => ({ key, value, enabled: true })));
  const text = () => res.body.toString('utf8');
  let parsed;
  const r = {
    __portsideResponse: true,
    code: res.status,
    status: res.statusText,
    reason: () => res.statusText,
    headers,
    responseTime: Math.round(res.timings?.total ?? 0),
    responseSize: res.body.length,
    stream: res.body,
    text,
    json: () => {
      if (parsed === undefined) parsed = JSON.parse(text());
      return parsed;
    },
    cookies: makeCookieList(res.headers),
    size: () => {
      const header = res.headersSize ?? res.headers.reduce((n, [k, v]) => n + k.length + String(v).length + 4, 0);
      return { body: res.body.length, header, total: res.body.length + header };
    },
    contentInfo: () => {
      const ct = headers.get('content-type') || '';
      const disp = headers.get('content-disposition') || '';
      const name = (/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disp) || [])[1];
      const mimeType = ct.split(';')[0].trim() || 'text/plain';
      const charset = (/charset=([^;]+)/i.exec(ct) || [])[1]?.trim() || 'utf8';
      const ext = { 'application/json': 'json', 'text/html': 'html', 'text/xml': 'xml', 'application/xml': 'xml', 'text/plain': 'txt', 'image/png': 'png', 'image/jpeg': 'jpg', 'application/pdf': 'pdf' }[mimeType] || mimeType.split('/')[1] || 'bin';
      return { mimeType, mimeFormat: mimeType.split('/')[0], charset, fileExtension: ext, fileName: name ? decodeURIComponent(name) : 'response.' + ext };
    },
    dataURI: () => `data:${(headers.get('content-type') || 'application/octet-stream').split(';')[0]};base64,${res.body.toString('base64')}`,
  };
  Object.defineProperty(r, 'to', { get: () => chai.expect(r).to });
  return r;
}

function makeCookieList(headerPairs = []) {
  const cookies = headerPairs
    .filter(([k]) => k.toLowerCase() === 'set-cookie')
    .map(([, v]) => {
      const [nv] = v.split(';');
      const i = nv.indexOf('=');
      return { name: nv.slice(0, i).trim(), value: nv.slice(i + 1).trim(), raw: v };
    });
  return {
    get: (n) => cookies.find((c) => c.name === n)?.value,
    has: (n) => cookies.some((c) => c.name === n),
    toObject: () => Object.fromEntries(cookies.map((c) => [c.name, c.value])),
    all: () => cookies.map((c) => ({ ...c })),
    count: () => cookies.length,
    each: (fn) => cookies.forEach(fn),
  };
}

// ---------------- chai plugin for pm.response.to.* ----------------

const ajv = new Ajv({ allErrors: true, strict: false });
let pluginInstalled = false;
function installChaiPlugin() {
  if (pluginInstalled) return;
  pluginInstalled = true;
  chai.use((c, utils) => {
    const A = c.Assertion;
    const obj = (a) => utils.flag(a, 'object');
    const isRes = (o) => o && o.__portsideResponse;

    A.addMethod('status', function (code) {
      const r = obj(this);
      if (typeof code === 'string')
        this.assert(r.status === code, `expected response to have status reason '${code}' but got '${r.status}'`, `expected response to not have status reason '${code}'`);
      else this.assert(r.code === code, `expected response to have status code ${code} but got ${r.code}`, `expected response to not have status code ${code}`);
    });
    A.addMethod('header', function (key, value) {
      const r = obj(this);
      const v = r.headers.get(key);
      if (value === undefined) this.assert(v !== undefined, `expected response to have header '${key}'`, `expected response to not have header '${key}'`);
      else this.assert(v === value, `expected '${key}' header to be '${value}' but got '${v}'`, `expected '${key}' header to not be '${value}'`);
    });
    A.addMethod('body', function (expected) {
      const r = obj(this);
      const t = r.text();
      if (expected === undefined) this.assert(t.length > 0, 'expected response to have a body', 'expected response to not have a body');
      else if (expected instanceof RegExp || Object.prototype.toString.call(expected) === '[object RegExp]')
        this.assert(expected.test(t), `expected response body to match ${expected}`, `expected response body to not match ${expected}`);
      else if (typeof expected === 'string') this.assert(t === expected, `expected response body to equal '${expected}'`, 'expected response body to not equal the given string');
      else {
        let j;
        try {
          j = r.json();
        } catch {}
        this.assert(_.isEqual(j, expected), 'expected response body to deep equal the given object', 'expected response body to not deep equal the given object');
      }
    });
    A.addMethod('jsonBody', function (path, value) {
      const r = obj(this);
      let j;
      try {
        j = r.json();
      } catch {
        this.assert(false, 'expected response body to be valid JSON', '');
        return;
      }
      if (path === undefined) return this.assert(true, '', 'expected response body to not be JSON');
      if (typeof path === 'object') return this.assert(_.isEqual(j, path), 'expected response JSON to deep equal the given object', 'expected response JSON to not deep equal');
      if (value === undefined) return this.assert(_.has(j, path), `expected response to have JSON property '${path}'`, `expected response to not have JSON property '${path}'`);
      const actual = _.get(j, path);
      this.assert(_.isEqual(actual, value), `expected JSON property '${path}' to equal ${JSON.stringify(value)} but got ${JSON.stringify(actual)}`, `expected JSON property '${path}' to not equal ${JSON.stringify(value)}`);
    });
    A.addMethod('jsonSchema', function (schema) {
      const o = obj(this);
      const data = isRes(o) ? o.json() : o;
      const validate = ajv.compile(schema);
      const ok = validate(data);
      this.assert(ok, `expected data to satisfy schema but found errors: ${ajv.errorsText(validate.errors)}`, 'expected data to not satisfy schema');
    });
    A.addMethod('responseTime', function (ms) {
      const r = obj(this);
      this.assert(r.responseTime <= ms, `expected response time ${r.responseTime}ms to be at most ${ms}ms`, `expected response time to be above ${ms}ms`);
    });

    const classes = {
      success: (x) => x >= 200 && x < 300,
      info: (x) => x >= 100 && x < 200,
      redirection: (x) => x >= 300 && x < 400,
      clientError: (x) => x >= 400 && x < 500,
      serverError: (x) => x >= 500,
      error: (x) => x >= 400,
      accepted: (x) => x === 202,
      badRequest: (x) => x === 400,
      unauthorized: (x) => x === 401,
      forbidden: (x) => x === 403,
      notFound: (x) => x === 404,
      rateLimited: (x) => x === 429,
    };
    for (const [name, test] of Object.entries(classes)) {
      A.addProperty(name, function () {
        const r = obj(this);
        if (!isRes(r)) return;
        this.assert(test(r.code), `expected response to be ${name} but got status ${r.code}`, `expected response to not be ${name} but got status ${r.code}`);
      });
    }
    A.overwriteProperty('ok', (_super) =>
      function () {
        const r = obj(this);
        if (isRes(r)) this.assert(r.code === 200, `expected response to be ok (200) but got ${r.code}`, `expected response to not be ok but got ${r.code}`);
        else _super.call(this);
      }
    );
    A.addProperty('json', function () {
      const r = obj(this);
      if (!isRes(r)) return;
      let ok = true;
      try {
        r.json();
      } catch {
        ok = false;
      }
      this.assert(ok, 'expected response body to be valid JSON', 'expected response body to not be JSON');
    });
    A.addProperty('withBody', function () {
      const r = obj(this);
      if (isRes(r)) this.assert(r.text().length > 0, 'expected response to have a body', 'expected response to not have a body');
    });
  });
}

// ---------------- request wrapper ----------------

function makeRequestApi(work) {
  // work: { method, url, headers:[{key,value,enabled}], body: bodyModel, name, id, auth }
  const headers = new PropertyList(work.headers);
  const url = {
    toString: () => work.url,
    toJSON: () => work.url,
    update: (s) => (work.url = String(s)),
    getHost: () => work.url.replace(/^[a-z]+:\/\//i, '').split(/[/?#]/)[0].split(':')[0],
    getPath: () => {
      const m = splitUrl(work.url).base.replace(/^[a-z]+:\/\//i, '').match(/^[^/]*(\/.*)?$/);
      return m?.[1] || '/';
    },
    getQueryString: () => splitUrl(work.url).query,
    getRaw: () => work.url,
    get protocol() {
      return (work.url.match(/^([a-z]+):\/\//i) || [])[1] || '';
    },
    get host() {
      return url.getHost().split('.');
    },
    get path() {
      return url.getPath().split('/').filter(Boolean);
    },
    get query() {
      const arr = parseQuery(splitUrl(work.url).query).map((x) => ({ ...x, enabled: true }));
      return new PropertyList(arr, () => {
        const { base, hash } = splitUrl(work.url);
        const q = buildQuery(arr);
        work.url = base + (q ? '?' + q : '') + hash;
      });
    },
    get port() {
      return (work.url.replace(/^[a-z]+:\/\//i, '').split(/[/?#]/)[0].match(/:(\d+)$/) || [])[1] || '';
    },
    get hash() {
      return splitUrl(work.url).hash.replace(/^#/, '');
    },
    /** path variables (:id) as a property list; changes apply to the request */
    get variables() {
      work.pathVars ||= [];
      return new PropertyList(work.pathVars);
    },
    getPathWithQuery: () => {
      const q = splitUrl(work.url).query;
      return url.getPath() + (q ? '?' + q : '');
    },
    getRemote: (forcePort) => {
      const port = url.port || (forcePort ? (url.protocol === 'https' ? '443' : '80') : '');
      return url.getHost() + (port ? ':' + port : '');
    },
    getOAuth1BaseUrl: () => `${url.protocol || 'http'}://${url.getRemote()}${url.getPath()}`,
    addQueryParams: (params) => {
      const q = url.query;
      for (const x of [].concat(params)) q.add(typeof x === 'string' ? Object.fromEntries([['key', x.split('=')[0]], ['value', x.split('=').slice(1).join('=')]]) : x);
    },
    removeQueryParams: (names) => {
      const q = url.query;
      for (const n of [].concat(names)) q.remove(typeof n === 'string' ? n : n.key);
    },
  };
  const body = {
    get mode() {
      return work.body.mode;
    },
    set mode(v) {
      work.body.mode = v;
    },
    get raw() {
      return work.body.raw;
    },
    set raw(v) {
      work.body.raw = String(v);
    },
    get urlencoded() {
      return new PropertyList(work.body.urlencoded);
    },
    get formdata() {
      return new PropertyList(work.body.formdata);
    },
    get graphql() {
      return work.body.graphql;
    },
    update(v) {
      if (typeof v === 'string') {
        work.body.mode = 'raw';
        work.body.raw = v;
      } else if (v && typeof v === 'object') {
        if (v.mode) work.body.mode = v.mode === 'file' ? 'binary' : v.mode;
        if (v.raw !== undefined) work.body.raw = String(v.raw);
        if (Array.isArray(v.urlencoded)) work.body.urlencoded = v.urlencoded.map((x) => ({ id: uid(), key: x.key, value: String(x.value ?? ''), enabled: !x.disabled }));
        if (v.graphql) work.body.graphql = v.graphql;
      }
    },
    toString: () => work.body.raw,
    isEmpty: () => work.body.mode === 'none' || (work.body.mode === 'raw' && !work.body.raw),
  };
  return {
    get id() {
      return work.id;
    },
    get name() {
      return work.name;
    },
    get method() {
      return work.method;
    },
    set method(v) {
      work.method = String(v).toUpperCase();
    },
    get url() {
      return url;
    },
    set url(v) {
      work.url = String(v);
    },
    headers,
    body,
    get auth() {
      return work.auth;
    },
    addHeader: (h) => headers.add(h),
    removeHeader: (k) => headers.remove(k),
    upsertHeader: (h) => headers.upsert(h),
    toJSON: () => ({ method: work.method, url: work.url, header: headers.all(), body: work.body }),
  };
}

// ---------------- runner ----------------

const fmt = (a) => (typeof a === 'string' ? a : util.inspect(a, { depth: 6, breakLength: 120, maxArrayLength: 200 }));
const xmlParser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '$' });

/**
 * ctx: {
 *   event: 'prerequest'|'test', scopes, work (mutable request), response (raw engine res),
 *   info, jar, sendRequest(reqDef) -> Promise<engineRes>, log(entry), timeoutMs, environmentName
 * }
 */
export async function runScript(code, ctx) {
  const out = { tests: [], errors: [], nextRequest: undefined, skipRequest: false, visualizer: null };
  if (!code || !code.trim()) return out;
  installChaiPlugin();

  const { scopes } = ctx;
  const pending = [];
  const timers = new Set();
  const log = (level) => (...args) => ctx.log?.({ level, message: args.map(fmt).join(' '), ts: Date.now(), event: ctx.event, request: ctx.info?.requestName });
  const sconsole = { log: log('log'), info: log('info'), warn: log('warn'), error: log('error'), debug: log('debug'), clear: () => {} };
  const response = ctx.response ? makeResponse(ctx.response) : undefined;

  const wrapScope = (s, extra = {}) => ({
    get: (k) => s.get(k),
    set: (k, v) => s.set(k, v),
    unset: (k) => s.unset(k),
    has: (k) => s.has(k),
    clear: () => s.clear(),
    toObject: () => s.toObject(),
    toJSON: () => s.toObject(),
    replaceIn: (str) => scopes.resolve(str),
    ...extra,
  });

  const track = (p) => {
    pending.push(p.catch((e) => out.errors.push(describeError(e))));
    return p;
  };

  const jar = ctx.jar;
  const vaultCall = (op, ...args) =>
    track(
      ctx.vault
        ? Promise.resolve(ctx.vault[op](...args))
        : Promise.reject(new Error('Vault access from scripts is turned off. Turn on "Allow scripts to use the vault" in Settings › General.'))
    );
  const cbify = (p, cb) => {
    const q = p.then(
      (v) => (cb ? cb(null, v) : v),
      (e) => {
        if (cb) cb(e);
        else throw e;
      }
    );
    track(q);
    return q;
  };

  const pm = {
    info: {
      eventName: ctx.event,
      iteration: ctx.info?.iteration ?? 0,
      iterationCount: ctx.info?.iterationCount ?? 1,
      requestName: ctx.info?.requestName ?? '',
      requestId: ctx.info?.requestId ?? '',
    },
    globals: wrapScope(scopes.globals),
    collectionVariables: wrapScope(scopes.collection),
    environment: wrapScope(scopes.environment, { name: ctx.environmentName || '' }),
    iterationData: wrapScope(scopes.data),
    variables: {
      get: (k) => scopes.lookup(k),
      set: (k, v) => scopes.local.set(k, v),
      unset: (k) => scopes.local.unset(k),
      has: (k) => scopes.lookup(k) !== undefined,
      toObject: () => ({ ...scopes.globals.toObject(), ...scopes.collection.toObject(), ...scopes.environment.toObject(), ...scopes.data.toObject(), ...scopes.local.toObject() }),
      replaceIn: (s) => scopes.resolve(s),
    },
    request: makeRequestApi(ctx.work),
    response,
    cookies: response
      ? Object.assign(response.cookies, {})
      : makeCookieList([]),
    expect: chai.expect,
    test: Object.assign(
      (name, fn) => {
        const rec = { name: String(name), passed: true, error: null, skipped: false };
        out.tests.push(rec);
        const fail = (e) => {
          rec.passed = false;
          rec.error = e?.message || String(e);
        };
        try {
          if (typeof fn !== 'function') return pm;
          if (fn.length > 0) {
            track(
              new Promise((resolve) => {
                const t = setTimeout(() => {
                  fail(new Error('Test timed out waiting for done()'));
                  resolve();
                }, ctx.timeoutMs || 30000);
                fn((err) => {
                  clearTimeout(t);
                  if (err) fail(err);
                  resolve();
                });
              })
            );
          } else {
            const r = fn();
            if (r && typeof r.then === 'function') track(Promise.resolve(r).catch(fail));
          }
        } catch (e) {
          fail(e);
        }
        return pm;
      },
      { skip: (name) => out.tests.push({ name: String(name), passed: true, error: null, skipped: true }) }
    ),
    sendRequest: (def, cb) => cbify(ctx.sendRequest(normalizeSendDef(def)).then(makeResponse), cb),
    execution: {
      setNextRequest: (n) => (out.nextRequest = n),
      skipRequest: () => {
        if (ctx.event === 'prerequest') out.skipRequest = true;
      },
      location: Object.assign([ctx.info?.collectionName, ctx.info?.requestName].filter(Boolean), { current: ctx.info?.requestName ?? '' }),
    },
    // Vault: secrets kept encrypted on this device. Scripts can only use it when the setting allows it.
    vault: {
      get: (k) => vaultCall('get', k),
      set: (k, v) => vaultCall('set', k, v),
      unset: (k) => vaultCall('unset', k),
    },
    require: (name) => {
      throw new Error(`pm.require("${name}"): package libraries are a Postman cloud feature and are not available in Portside. Use require() for the bundled modules (${Object.keys(modules).join(', ')}).`);
    },
    visualizer: {
      set: (template, data, options) => (out.visualizer = { template: String(template), data, options }),
      clear: () => (out.visualizer = null),
    },
  };
  pm.cookies.jar = () => ({
    get: (url, name, cb) => cbify(jar.getCookies(url).then((cs) => cs.find((c) => c.key === name)?.value), cb),
    getAll: (url, cb) => cbify(jar.getCookies(url).then((cs) => cs.map((c) => ({ name: c.key, value: c.value, domain: c.domain, path: c.path }))), cb),
    set: (url, name, value, cb) => {
      if (typeof name === 'object') {
        cb = value;
        const o = name;
        return cbify(jar.setCookie(`${o.name}=${o.value}; Path=${o.path || '/'}${o.domain ? '; Domain=' + o.domain : ''}${o.httpOnly ? '; HttpOnly' : ''}${o.secure ? '; Secure' : ''}`, url).then(() => {}), cb);
      }
      return cbify(jar.setCookie(`${name}=${value}`, url).then(() => {}), cb);
    },
    unset: (url, name, cb) =>
      cbify(
        jar.getCookies(url).then(async (cs) => {
          for (const c of cs.filter((c) => c.key === name)) await jar.store.removeCookie(c.domain, c.path, c.key);
        }),
        cb
      ),
    clear: (url, cb) =>
      cbify(
        jar.getCookies(url).then(async (cs) => {
          for (const c of cs) await jar.store.removeCookie(c.domain, c.path, c.key);
        }),
        cb
      ),
  });

  const legacyTests = {};
  const postman = {
    setNextRequest: (n) => (out.nextRequest = n),
    setEnvironmentVariable: (k, v) => scopes.environment.set(k, v),
    getEnvironmentVariable: (k) => scopes.environment.get(k),
    clearEnvironmentVariable: (k) => scopes.environment.unset(k),
    setGlobalVariable: (k, v) => scopes.globals.set(k, v),
    getGlobalVariable: (k) => scopes.globals.get(k),
    clearGlobalVariable: (k) => scopes.globals.unset(k),
    getResponseHeader: (k) => response?.headers.get(k),
  };

  const modules = {
    lodash: _,
    chai,
    'crypto-js': CryptoJS,
    ajv: Ajv,
    uuid: { v4: () => crypto.randomUUID() },
    buffer: { Buffer },
    url: { URL, URLSearchParams },
    util: { inspect: util.inspect, format: util.format },
    xml2js: { parseString: (xml, opts, cb) => ((cb = typeof opts === 'function' ? opts : cb), cb(null, xmlParser.parse(xml))) },
    'fast-xml-parser': { XMLParser },
    'csv-parse/lib/sync': csvParseSync,
    'csv-parse/sync': { parse: csvParseSync },
    tv4: tv4Shim,
    path,
    assert,
    events,
    querystring,
    string_decoder: { StringDecoder },
  };
  const unbundled = { moment: 'Use Date or Intl.DateTimeFormat instead.', cheerio: 'Use xml2Json() or a regular expression for simple HTML.', 'postman-collection': '' };

  const sandbox = {
    pm,
    postman,
    console: sconsole,
    require: (n) => {
      if (modules[n]) return modules[n];
      if (n in unbundled) throw new Error(`Module '${n}' is not bundled with Portside. ${unbundled[n]}`.trim());
      throw new Error(`Module '${n}' is not available in the sandbox. Available: ${Object.keys(modules).join(', ')}`);
    },
    _,
    CryptoJS,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
    xml2Json: (s) => xmlParser.parse(s),
    Buffer,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    structuredClone,
    crypto: { randomUUID: () => crypto.randomUUID(), getRandomValues: (a) => crypto.getRandomValues(a), subtle: crypto.webcrypto.subtle },
    setTimeout: (fn, ms, ...args) => {
      let resolve;
      const p = new Promise((r) => (resolve = r));
      const h = setTimeout(() => {
        timers.delete(h);
        try {
          fn(...args);
        } catch (e) {
          out.errors.push(describeError(e));
        }
        resolve();
      }, ms);
      h._resolve = resolve;
      timers.add(h);
      track(p);
      return h;
    },
    clearTimeout: (h) => {
      clearTimeout(h);
      if (h?._resolve) h._resolve();
      timers.delete(h);
    },
    setInterval: (fn, ms, ...a) => {
      const h = setInterval(fn, ms, ...a);
      timers.add(h);
      return h;
    },
    clearInterval: (h) => {
      clearInterval(h);
      timers.delete(h);
    },
    tests: legacyTests,
    environment: scopes.environment.toObject(),
    globals: scopes.globals.toObject(),
    data: scopes.data.toObject(),
    iteration: ctx.info?.iteration ?? 0,
    request: { url: ctx.work.url, method: ctx.work.method, headers: Object.fromEntries(ctx.work.headers.filter((h) => h.enabled !== false).map((h) => [h.key, h.value])), data: ctx.work.body?.raw, name: ctx.work.name },
  };
  if (response) {
    Object.assign(sandbox, {
      responseBody: response.text(),
      responseCode: { code: response.code, name: response.status, detail: response.status },
      responseHeaders: response.headers.toObject(),
      responseTime: response.responseTime,
      responseCookies: response.cookies.all(),
    });
  }

  const context = vm.createContext(sandbox, { name: `script:${ctx.event}` });
  const wrapped = `(async () => {\n${code}\n})()`;
  const deadline = ctx.timeoutMs || 60000;
  try {
    const script = new vm.Script(wrapped, { filename: `${ctx.info?.requestName || 'script'}-${ctx.event}.js`, lineOffset: -1 });
    const main = script.runInContext(context, { timeout: deadline });
    let timeoutHandle;
    const timeout = new Promise((_r, rej) => (timeoutHandle = setTimeout(() => rej(new Error(`Script timed out after ${deadline} ms`)), deadline)));
    try {
      await Promise.race([
        (async () => {
          await main;
          while (pending.length) await Promise.allSettled(pending.splice(0));
        })(),
        timeout,
      ]);
    } finally {
      clearTimeout(timeoutHandle);
    }
  } catch (e) {
    out.errors.push(describeError(e));
  } finally {
    for (const h of timers) {
      clearTimeout(h);
      clearInterval(h);
    }
  }
  for (const [name, passed] of Object.entries(legacyTests)) out.tests.push({ name, passed: !!passed, error: passed ? null : 'Assertion failed', skipped: false });
  for (const e of out.errors) ctx.log?.({ level: 'error', message: `${ctx.event === 'test' ? 'Post-response' : 'Pre-request'} script error: ${formatScriptError(e)}`, ts: Date.now(), event: ctx.event, request: ctx.info?.requestName });
  return out;
}

/**
 * Script error as a plain record: { name, message, line, column } with the line/column inside the user's
 * script (1-based), or null when unknown. Internal frames of the sandbox are never exposed.
 */
export function describeError(e) {
  const name = e?.name || 'Error';
  const message = e?.message != null ? String(e.message) : String(e);
  const stack = String(e?.stack || '');
  // runtime errors: "at <name>-test.js:3:7"; syntax errors: first stack line is "<name>-test.js:3"
  const m = /-(?:prerequest|test)\.js:(\d+)(?::(\d+))?/.exec(stack);
  return { name, message, line: m ? Number(m[1]) : null, column: m?.[2] ? Number(m[2]) : null };
}

export function formatScriptError(e) {
  if (typeof e === 'string') return e;
  const where = e.line ? ` (line ${e.line}${e.column ? `, column ${e.column}` : ''})` : '';
  return `${e.name}: ${e.message}${where}`;
}

function normalizeSendDef(def) {
  if (typeof def === 'string') return { url: def, method: 'GET', headers: [], body: null };
  const headers = [];
  const h = def.header || def.headers;
  if (Array.isArray(h)) for (const x of h) headers.push(typeof x === 'string' ? x.split(':').map((s) => s.trim()) : [x.key, String(x.value)]);
  else if (h && typeof h === 'object') for (const [k, v] of Object.entries(h)) headers.push([k, String(v)]);
  let body = null;
  const b = def.body;
  if (b) {
    if (typeof b === 'string') body = b;
    else if (b.mode === 'raw') body = typeof b.raw === 'string' ? b.raw : JSON.stringify(b.raw);
    else if (b.mode === 'urlencoded') {
      body = (b.urlencoded || []).map((p) => `${encodeURIComponent(p.key)}=${encodeURIComponent(p.value ?? '')}`).join('&');
      if (!headers.some(([k]) => k.toLowerCase() === 'content-type')) headers.push(['Content-Type', 'application/x-www-form-urlencoded']);
    } else if (b.mode === 'graphql') {
      body = JSON.stringify({ query: b.graphql?.query, variables: b.graphql?.variables });
      if (!headers.some(([k]) => k.toLowerCase() === 'content-type')) headers.push(['Content-Type', 'application/json']);
    }
  }
  const url = typeof def.url === 'string' ? def.url : def.url?.raw || String(def.url || '');
  return { url, method: (def.method || 'GET').toUpperCase(), headers, body: body == null ? null : Buffer.from(body) };
}
