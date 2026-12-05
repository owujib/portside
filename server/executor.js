import fs from 'node:fs';
// Full request pipeline: pre-request scripts -> resolve vars -> body -> auth -> send -> test scripts.
import crypto from 'node:crypto';
import Handlebars from 'handlebars';
import { uid, resolveAuth, findItem } from '../shared/model.js';
import { interpolateDeep } from '../shared/variables.js';
import { applyPathVars } from '../shared/url.js';
import { sendHttp } from './http-engine.js';
import { applyAuth, parseDigestChallenge, digestAuthorization, fetchOAuth2Token } from './auth.js';
import { negotiateMessage, parseChallenge as parseNtlmChallenge, authenticateMessage } from './ntlm.js';
import http from 'node:http';
import https from 'node:https';
import { runScript } from './script-runner.js';
import { checkResponse } from './contract.js';

import { USER_AGENT } from '../shared/model.js';
export { USER_AGENT };

const RAW_CT = { json: 'application/json', xml: 'application/xml', html: 'text/html', javascript: 'application/javascript', text: 'text/plain' };
const hasHeader = (h, name) => h.some(([k]) => k.toLowerCase() === name.toLowerCase());

export function tlsFor(store) {
  const certs = store.settings.certificates || {};
  // a certificate is an uploaded file ({fileId}) or, from organization defaults, a file on disk ({path})
  const read = (ref) => {
    if (ref?.fileId) return store.readFile(ref.fileId)?.buffer;
    if (ref?.path) {
      try {
        return fs.readFileSync(ref.path);
      } catch {
        return undefined;
      }
    }
    return undefined;
  };
  const ca = read(certs.ca);
  return (hostname) => {
    const out = {};
    if (ca) out.ca = ca;
    const c = (certs.clients || []).find((x) => {
      const h = String(x.host || '').replace(/^https?:\/\//, '').split(':')[0];
      return h && (h === hostname || (h.startsWith('*.') && hostname.endsWith(h.slice(1))));
    });
    if (c) {
      if (c.pfx?.fileId) out.pfx = read(c.pfx);
      if (c.cert?.fileId) out.cert = read(c.cert);
      if (c.key?.fileId) out.key = read(c.key);
      if (c.passphrase) out.passphrase = c.passphrase;
    }
    return out;
  };
}

export function engineOptions(store, reqSettings = {}, signal) {
  const g = store.settings;
  return {
    followRedirects: reqSettings.followRedirects !== false && g.followRedirects !== false,
    maxRedirects: reqSettings.maxRedirects ?? 10,
    verifySSL: reqSettings.verifySSL !== false && g.verifySSL !== false,
    timeout: Number(reqSettings.timeout) || Number(g.requestTimeout) || 0,
    proxy: g.proxy,
    tls: tlsFor(store),
    maxSize: g.maxResponseSize || 50,
    // Postman default: the Authorization header is not carried to another host on redirect
    followAuthHeader: !!reqSettings.followAuthHeader,
    followOriginalMethod: !!reqSettings.followOriginalMethod,
    removeRefererOnRedirect: !!reqSettings.removeRefererOnRedirect,
    encodeUrl: reqSettings.encodeUrl !== false,
    disabledTlsProtocols: reqSettings.disabledTlsProtocols || [],
    ciphers: reqSettings.ciphers || '',
    signal,
  };
}

/** Minimal send used by pm.sendRequest and OAuth token fetches. */
export async function sendSimple(store, wid, { method, url, headers, body }, signal) {
  const h = [...headers];
  if (!hasHeader(h, 'user-agent')) h.push(['User-Agent', USER_AGENT]);
  if (!hasHeader(h, 'accept')) h.push(['Accept', '*/*']);
  if (!hasHeader(h, 'accept-encoding')) h.push(['Accept-Encoding', 'gzip, deflate, br']);
  const res = await sendHttp({ ...engineOptions(store, {}, signal), method, url, headers: h, body, jar: wid ? store.jar(wid) : null });
  if (wid) store.saveJar(wid);
  return res;
}

function buildMultipart(parts) {
  const boundary = '----PortsideFormBoundary' + crypto.randomBytes(12).toString('hex');
  const chunks = [];
  for (const p of parts) {
    let head = `--${boundary}\r\nContent-Disposition: form-data; name="${p.name.replace(/"/g, '%22')}"`;
    if (p.filename != null) head += `; filename="${p.filename.replace(/"/g, '%22')}"`;
    head += '\r\n';
    if (p.contentType) head += `Content-Type: ${p.contentType}\r\n`;
    chunks.push(Buffer.from(head + '\r\n'), Buffer.isBuffer(p.data) ? p.data : Buffer.from(String(p.data)), Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

const formEncode = (s) => encodeURIComponent(s).replace(/%20/g, '+');

function buildBody(store, body, resolve, log) {
  const b = body || { mode: 'none' };
  switch (b.mode) {
    case 'raw': {
      const text = resolve(b.raw || '');
      return { body: Buffer.from(text), contentType: RAW_CT[b.rawLang] || 'text/plain', preview: text };
    }
    case 'urlencoded': {
      const pairs = (b.urlencoded || []).filter((p) => p.enabled !== false && p.key).map((p) => [resolve(p.key), resolve(p.value ?? '')]);
      const text = pairs.map(([k, v]) => `${formEncode(k)}=${formEncode(v)}`).join('&');
      return { body: Buffer.from(text), contentType: 'application/x-www-form-urlencoded', preview: text, formParams: pairs };
    }
    case 'formdata': {
      const parts = [];
      for (const p of b.formdata || []) {
        if (p.enabled === false || !p.key) continue;
        if (p.type === 'file') {
          const refs = p.files?.length ? p.files : [{ fileId: p.fileId, fileName: p.fileName }];
          for (const ref of refs) {
            const f = store.readFile(ref.fileId);
            if (!f) {
              log({ level: 'warn', message: `Form field "${p.key}": file "${ref.fileName || ref.fileId || '?'}" not found. Select the file again.`, ts: Date.now() });
              continue;
            }
            parts.push({ name: resolve(p.key), filename: f.name, contentType: p.contentType || ref.contentType || f.contentType || 'application/octet-stream', data: f.buffer });
          }
        } else parts.push({ name: resolve(p.key), data: resolve(p.value ?? ''), contentType: p.contentType || undefined });
      }
      const mp = buildMultipart(parts);
      return { ...mp, preview: parts.map((p) => `${p.name}: ${p.filename ? `[file ${p.filename}]` : p.data}`).join('\n') };
    }
    case 'binary': {
      const f = store.readFile(b.binary?.fileId);
      if (!f) {
        log({ level: 'warn', message: 'Binary body: file not found. Select the file again.', ts: Date.now() });
        return { body: null };
      }
      return { body: f.buffer, contentType: f.contentType || 'application/octet-stream', preview: `[binary ${f.name}, ${f.size} bytes]` };
    }
    case 'graphql': {
      let variables = {};
      const vtext = resolve(b.graphql?.variables || '').trim();
      if (vtext) {
        try {
          variables = JSON.parse(vtext);
        } catch (e) {
          log({ level: 'warn', message: 'GraphQL variables are not valid JSON: ' + e.message, ts: Date.now() });
        }
      }
      const text = JSON.stringify({ query: resolve(b.graphql?.query || ''), variables });
      return { body: Buffer.from(text), contentType: 'application/json', preview: text };
    }
    default:
      return { body: null };
  }
}

export function parseSetCookies(headerPairs) {
  return headerPairs
    .filter(([k]) => k.toLowerCase() === 'set-cookie')
    .map(([, raw]) => {
      const [nv, ...attrs] = raw.split(';').map((s) => s.trim());
      const i = nv.indexOf('=');
      const c = { name: nv.slice(0, i), value: nv.slice(i + 1), raw };
      for (const a of attrs) {
        const [k, ...v] = a.split('=');
        c[k.toLowerCase()] = v.length ? v.join('=') : true;
      }
      return c;
    });
}

export function serializeResponse(res) {
  const ct = res.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] || '';
  return {
    status: res.status,
    statusText: res.statusText,
    httpVersion: res.httpVersion,
    headers: res.headers,
    cookies: parseSetCookies(res.headers),
    contentType: ct,
    bodyBase64: res.body.toString('base64'),
    size: { body: res.rawSize, decoded: res.body.length, headers: res.headersSize },
    time: Math.round(res.timings.total),
    timings: res.timings,
    redirects: res.redirects,
    remoteAddress: res.remoteAddress,
    tls: res.tls,
    finalUrl: res.finalUrl,
  };
}

/**
 * Execute one HTTP request item.
 * opts: { store, wid, item, chain: [collection, ...folders], scopes, environmentName, info, log, signal }
 */
/**
 * NTLM: negotiate -> challenge -> authenticate on ONE connection (keep-alive agent, one socket).
 * Redirects are not followed during the handshake; the final leg follows them as usual.
 */
async function sendNtlm(auth, req, eopts, jar, log) {
  const isHttps = req.url.trim().toLowerCase().startsWith('https:');
  if (eopts.proxy?.enabled && eopts.proxy.url) log({ level: 'warn', message: 'NTLM through a proxy may fail: the proxy can split the handshake across connections.', ts: Date.now() });
  const agent = new (isHttps ? https.Agent : http.Agent)({ keepAlive: true, maxSockets: 1 });
  const base = req.headers.filter(([k]) => k.toLowerCase() !== 'authorization');
  try {
    const first = await sendHttp({ ...eopts, agent, followRedirects: false, method: req.method, url: req.url, headers: [...base, ['Authorization', 'NTLM ' + negotiateMessage()]], body: req.body, jar });
    const offered = first.headers.filter(([k]) => k.toLowerCase() === 'www-authenticate').map(([, v]) => v);
    const challenge = offered.map(parseNtlmChallenge).find(Boolean);
    if (first.status !== 401 || !challenge) {
      if (first.status === 401) log({ level: 'warn', message: `NTLM: the server did not send an NTLM challenge (offered: ${offered.join(' | ') || 'nothing'})`, ts: Date.now() });
      return first;
    }
    const type3 = authenticateMessage(challenge, { username: auth.username, password: auth.password, domain: auth.domain, workstation: auth.workstation });
    const res = await sendHttp({ ...eopts, agent, method: req.method, url: req.url, headers: [...base, ['Authorization', 'NTLM ' + type3]], body: req.body, jar });
    log({ level: 'info', message: `NTLM: handshake completed${challenge.targetName ? ' with ' + challenge.targetName : ''} → ${res.status}`, ts: Date.now() });
    return res;
  } finally {
    agent.destroy();
  }
}

/**
 * OAuth 2.0: when the token has expired and a refresh token is available, refresh it before sending
 * ("Auto-refresh token", on by default). Returns the token fields to store on the request/folder/collection
 * that owns the auth. Fails open: on error the old token is sent and the error is logged.
 */
async function refreshOAuth2IfExpired(auth, opts, log, signal) {
  if (auth.autoRefresh === false || !auth.refreshToken || !auth.expiresAt || auth.expiresAt > Date.now() + 5000 || !auth.accessTokenUrl) return;
  try {
    const tok = await fetchOAuth2Token({ ...auth, grant_type: 'refresh_token' }, (m, u, h, b) => sendSimple(opts.store, null, { method: m, url: u, headers: h, body: b }, signal));
    const patch = { accessToken: tok.access_token, refreshToken: tok.refresh_token || auth.refreshToken, expiresAt: tok.expires_in ? Date.now() + tok.expires_in * 1000 : null, tokenType: tok.token_type || auth.tokenType || '' };
    Object.assign(auth, patch);
    log({ level: 'info', message: 'OAuth 2.0: access token had expired and was refreshed', ts: Date.now() });
    return patch;
  } catch (e) {
    log({ level: 'error', message: 'OAuth 2.0 token refresh failed: ' + e.message, ts: Date.now() });
  }
}

/** Stores a fetched/refreshed OAuth 2.0 token on the collection node that owns the auth. */
export function applyAuthUpdate(col, update) {
  if (!col || !update) return false;
  const node = col.id === update.nodeId ? col : findItem(col, update.nodeId);
  if (!node?.auth || node.auth.type !== 'oauth2') return false;
  Object.assign(node.auth, update.patch);
  return true;
}

/** "api.example.com, *.example.org, https://x.io" -> does `host` match? Empty list = any host. */
export function hostAllowed(list, host) {
  const pats = String(list || '')
    .split(/[\s,]+/)
    .map((p) => p.replace(/^[a-z]+:\/\//i, '').split(/[/:]/)[0].toLowerCase())
    .filter(Boolean);
  if (!pats.length) return true;
  if (!host) return false;
  return pats.some((p) => (p.startsWith('*.') ? host === p.slice(2) || host.endsWith(p.slice(1)) : host === p));
}

/** pm.vault backend (only handed to scripts when "Allow scripts to use the vault" is on). */
function vaultApi(store) {
  return {
    get: (k) => store.vault().find((x) => x.key === k && x.enabled !== false)?.value,
    set: (k, v) => {
      const list = store.vault();
      const ex = list.find((x) => x.key === k);
      if (ex) ex.value = String(v ?? '');
      else list.push({ key: String(k), value: String(v ?? ''), allowedDomains: '', enabled: true });
      store.setVault(list);
    },
    unset: (k) => store.setVault(store.vault().filter((x) => x.key !== k)),
  };
}

export async function executeRequest(opts) {
  const { store, wid, item, chain = [], scopes, environmentName, info = {}, signal } = opts;
  const result = {
    id: uid(),
    itemId: item.id,
    name: item.name,
    startedAt: Date.now(),
    tests: [],
    console: [],
    scriptErrors: [],
    response: null,
    request: null,
    error: null,
    nextRequest: undefined,
    skipped: false,
    visualizer: null,
  };
  const log = (e) => {
    result.console.push(e);
    opts.log?.(e);
  };
  const work = structuredClone({
    id: item.id,
    name: item.name,
    method: item.method,
    url: item.url,
    headers: item.headers || [],
    body: item.body || { mode: 'none' },
    auth: item.auth,
    pathVars: item.pathVars || [],
  });
  const jar = store.jar(wid);
  const scriptTimeout = 60000;
  const sendRequest = (def) => sendSimple(store, wid, def, signal);
  const fullInfo = { ...info, requestName: item.name, requestId: item.id, collectionName: chain[0]?.name };
  const vault = store.settings.vaultInScripts ? vaultApi(store) : undefined;
  const ctx = (event, response) => ({ event, scopes, work, response, info: fullInfo, jar, sendRequest, log, environmentName, timeoutMs: scriptTimeout, vault });

  // which script failed: event + the request/folder/collection it belongs to (so the UI can open it)
  const absorb = (r, node, event) => {
    result.tests.push(...r.tests);
    for (const e of r.errors) result.scriptErrors.push({ ...(typeof e === 'string' ? { name: 'Error', message: e, line: null, column: null } : e), event, sourceId: node.id, sourceName: node.name, sourceType: node === item ? 'request' : node.type || 'collection' });
    if (r.nextRequest !== undefined) result.nextRequest = r.nextRequest;
    if (r.visualizer) result.visualizerSpec = r.visualizer;
    return r;
  };

  // ---- pre-request scripts (collection -> folders -> request)
  for (const node of [...chain, item]) {
    const code = node.scripts?.pre;
    if (!code) continue;
    const r = absorb(await runScript(code, ctx('prerequest')), node, 'prerequest');
    if (r.errors.length) {
      // like Postman: a failing pre-request script stops the request from being sent
      const e = result.scriptErrors.at(-1);
      const where = `${e.sourceType === 'request' ? 'request' : e.sourceType} "${e.sourceName}"`;
      result.error = { message: `The pre-request script of ${where} failed, so the request was not sent. ${e.name}: ${e.message}${e.line ? ` (line ${e.line})` : ''}`, code: 'PRE_REQUEST_SCRIPT_ERROR' };
      log({ level: 'error', message: result.error.message, ts: Date.now(), request: item.name });
      return finish(result);
    }
    if (r.skipRequest) {
      result.skipped = true;
      log({ level: 'info', message: `Request "${item.name}" skipped by pm.execution.skipRequest()`, ts: Date.now() });
      return finish(result);
    }
  }

  // {{vault:name}}: resolved from the encrypted vault; a secret with allowed domains is only used for those hosts
  const baseLookup = scopes.lookup;
  const vaultList = store.vault();
  let requestHost = null;
  if (vaultList.length)
    scopes.lookup = (name) => {
      if (!name.startsWith('vault:')) return baseLookup(name);
      const v = vaultList.find((x) => x.key === name.slice(6) && x.enabled !== false);
      if (!v) return undefined;
      if (!hostAllowed(v.allowedDomains, requestHost)) {
        log({ level: 'warn', message: `Vault secret "${v.key}" was not used: ${requestHost ? requestHost + ' is not one of its allowed domains' : 'it is limited to allowed domains and cannot be used in the URL host'}.`, ts: Date.now() });
        return undefined;
      }
      return v.value;
    };
  const resolve = scopes.resolve;
  try {
    // ---- URL
    const pv = (work.pathVars || []).map((v) => ({ ...v, value: resolve(v.value ?? '') }));
    let url = resolve(applyPathVars(work.url, pv, encodeURIComponent));
    url = url.trim();
    try {
      requestHost = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : 'http://' + url).hostname.toLowerCase();
    } catch {}
    const unresolved = url.match(/^[^/?#]*\{\{([^{}]+)\}\}/);
    if (unresolved) throw Object.assign(new Error(`Variable {{${unresolved[1]}}} is not defined. Select an environment or define it in the collection/globals.`), { code: 'UNRESOLVED_VARIABLE' });

    // ---- headers
    const headers = work.headers.filter((h) => h.enabled !== false && h.key).map((h) => [resolve(h.key), resolve(h.value ?? '')]);

    // ---- body
    const built = buildBody(store, work.body, resolve, log);
    const off = new Set((item.disabledAutoHeaders || []).map((x) => x.toLowerCase()));
    const auto = (name) => !off.has(name) && !hasHeader(headers, name);
    if (built.contentType && built.body && auto('content-type')) headers.push(['Content-Type', built.contentType]);
    if (work.body?.mode === 'formdata' && built.contentType) {
      // multipart boundary must match the body we built
      const i = headers.findIndex(([k]) => k.toLowerCase() === 'content-type');
      if (i >= 0 && /multipart\/form-data/i.test(headers[i][1]) && !/boundary=/i.test(headers[i][1])) headers[i] = [headers[i][0], built.contentType];
    }

    // ---- automatic headers
    const g = store.settings;
    if (g.autoUserAgent !== false && auto('user-agent')) headers.push(['User-Agent', USER_AGENT]);
    if (auto('accept')) headers.push(['Accept', '*/*']);
    if (g.sendNoCacheHeader !== false && auto('cache-control')) headers.push(['Cache-Control', 'no-cache']);
    if (auto('accept-encoding')) headers.push(['Accept-Encoding', 'gzip, deflate, br']);

    // ---- auth
    const { auth: rawAuth, source: authSource } = resolveAuth([...chain, work]);
    const auth = interpolateDeep(rawAuth, scopes.lookup);
    const req = { method: work.method, url, headers, body: built.body, formParams: built.formParams || null };
    let tokenPatch = null;
    const expired = auth.expiresAt && auth.expiresAt < Date.now() + 5000;
    if (auth.type === 'oauth2' && (!auth.accessToken || (expired && !auth.refreshToken)) && auth.autoFetch && auth.accessTokenUrl && ['client_credentials', 'password'].includes(auth.grant_type)) {
      try {
        const tok = await fetchOAuth2Token(auth, (m, u, h, b) => sendSimple(store, null, { method: m, url: u, headers: h, body: b }, signal));
        tokenPatch = { accessToken: tok.access_token, refreshToken: tok.refresh_token || '', expiresAt: tok.expires_in ? Date.now() + tok.expires_in * 1000 : null, tokenType: tok.token_type || '' };
        Object.assign(auth, tokenPatch);
        log({ level: 'info', message: 'OAuth 2.0: fetched new access token automatically', ts: Date.now() });
      } catch (e) {
        log({ level: 'error', message: 'OAuth 2.0 auto token fetch failed: ' + e.message, ts: Date.now() });
      }
    } else if (auth.type === 'oauth2') tokenPatch = await refreshOAuth2IfExpired(auth, opts, log, signal);
    // the new token is stored where the auth is defined (request, folder or collection) so it is reused
    if (tokenPatch && authSource) result.authUpdate = { nodeId: authSource.id, patch: tokenPatch };
    if (auth.type === 'digest') {
      if (auth.realm && auth.nonce) req.headers.push(['Authorization', digestAuthorization(auth, req.method, req.url, {})]);
    } else if (auth.type !== 'ntlm') applyAuth(auth, req);

    const eopts = engineOptions(store, item.settings, signal);
    const useJar = item.settings?.disableCookies ? null : jar;
    let res;
    if (auth.type === 'ntlm') res = await sendNtlm(auth, req, eopts, useJar, log);
    else res = await sendHttp({ ...eopts, method: req.method, url: req.url, headers: req.headers, body: req.body, jar: useJar });

    if (auth.type === 'digest' && res.status === 401 && !(auth.realm && auth.nonce)) {
      const challenge = parseDigestChallenge(res.headers.find(([k]) => k.toLowerCase() === 'www-authenticate')?.[1]);
      if (challenge) {
        const hdrs = [...req.headers, ['Authorization', digestAuthorization(auth, req.method, req.url, challenge)]];
        res = await sendHttp({ ...eopts, method: req.method, url: req.url, headers: hdrs, body: req.body, jar: useJar });
        log({ level: 'info', message: 'Digest auth: retried with challenge response', ts: Date.now() });
      }
    }
    if (useJar) store.saveJar(wid);

    result.request = {
      method: req.method,
      url: res.finalUrl || req.url,
      headers: res.sentHeaders,
      body: built.preview != null ? String(built.preview).slice(0, 200000) : null,
    };
    result.response = serializeResponse(res);
    log({ level: 'net', message: `${req.method} ${req.url} → ${res.status} ${res.statusText} (${Math.round(res.timings.total)} ms)`, ts: Date.now(), request: item.name, ref: result.id });

    // ---- test scripts (collection -> folders -> request)
    const sentWork = { ...work, url: req.url, headers: res.sentHeaders.map(([key, value]) => ({ key, value, enabled: true })) };
    for (const node of [...chain, item]) {
      const code = node.scripts?.test;
      if (!code) continue;
      absorb(await runScript(code, { ...ctx('test', res), work: sentWork }), node, 'test');
    }

    // ---- contract tests: the response against the collection's OpenAPI spec
    const apiSpec = chain[0]?.apiSpec;
    if (apiSpec?.spec && apiSpec.validate !== false && !opts.noContract) {
      try {
        result.tests.push(...checkResponse(apiSpec, { method: req.method, url: res.finalUrl || req.url, status: res.status, headers: res.headers, body: res.body }));
      } catch (e) {
        log({ level: 'warn', message: `Contract check skipped: ${e.message}`, ts: Date.now(), request: item.name });
      }
    }
  } catch (e) {
    result.error = { message: e.message, code: e.code || null };
    log({ level: 'error', message: `${work.method} ${work.url} failed: ${e.message}`, ts: Date.now(), request: item.name });
  } finally {
    scopes.lookup = baseLookup;
  }
  return finish(result);
}

function finish(result) {
  if (result.visualizerSpec) {
    try {
      const tpl = Handlebars.compile(result.visualizerSpec.template);
      result.visualizer = tpl(result.visualizerSpec.data ?? {});
    } catch (e) {
      result.visualizer = `<pre style="color:#c00">Visualizer template error: ${String(e.message).replace(/</g, '&lt;')}</pre>`;
    }
    delete result.visualizerSpec;
  }
  result.duration = Date.now() - result.startedAt;
  return result;
}
