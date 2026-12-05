// Authorization helpers: basic, bearer, apikey, digest, oauth1, oauth2, awsv4, jwt, hawk, edgegrid, asap.
// NTLM needs a connection-bound handshake and lives in ntlm.js (driven by the executor).
import crypto from 'node:crypto';
import aws4 from 'aws4';

const setHeader = (headers, name, value) => {
  const i = headers.findIndex(([k]) => k.toLowerCase() === name.toLowerCase());
  if (i >= 0) headers[i] = [headers[i][0], value];
  else headers.push([name, value]);
};
const addQuery = (url, key, value) => {
  const [base, hash = ''] = url.split('#');
  return base + (base.includes('?') ? '&' : '?') + `${encodeURIComponent(key)}=${encodeURIComponent(value)}` + (hash ? '#' + hash : '');
};
const rfc3986 = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

export const AUTH_TYPES = ['inherit', 'noauth', 'basic', 'bearer', 'apikey', 'jwt', 'digest', 'oauth1', 'oauth2', 'awsv4', 'hawk', 'ntlm', 'edgegrid', 'asap'];

/**
 * req: { method, url, headers: [[k,v]], body: Buffer|null, formParams: [[k,v]]|null }
 * Mutates and returns req. Digest is handled by the executor (challenge/response).
 */
export function applyAuth(auth, req) {
  if (!auth) return req;
  switch (auth.type) {
    case 'basic':
      setHeader(req.headers, 'Authorization', 'Basic ' + Buffer.from(`${auth.username ?? ''}:${auth.password ?? ''}`).toString('base64'));
      break;
    case 'bearer':
      if (auth.token) setHeader(req.headers, 'Authorization', 'Bearer ' + auth.token);
      break;
    case 'apikey':
      if (!auth.key) break;
      if (auth.in === 'query') req.url = addQuery(req.url, auth.key, auth.value ?? '');
      else setHeader(req.headers, auth.key, auth.value ?? '');
      break;
    case 'oauth2': {
      if (!auth.accessToken) break;
      if (auth.addTokenTo === 'queryParams' || auth.addTokenTo === 'query') req.url = addQuery(req.url, 'access_token', auth.accessToken);
      else setHeader(req.headers, 'Authorization', `${auth.headerPrefix ?? 'Bearer'} ${auth.accessToken}`.trim());
      break;
    }
    case 'jwt': {
      const token = signJwt(auth);
      if (auth.addTokenTo === 'queryParam') req.url = addQuery(req.url, auth.queryParamKey || 'token', token);
      else setHeader(req.headers, 'Authorization', `${auth.headerPrefix ?? 'Bearer'} ${token}`.trim());
      break;
    }
    case 'oauth1':
      oauth1(auth, req);
      break;
    case 'awsv4': {
      const u = new URL(req.url);
      const hdrs = Object.fromEntries(req.headers);
      const signed = aws4.sign(
        {
          host: u.host,
          path: u.pathname + u.search,
          method: req.method,
          headers: hdrs,
          body: req.body ?? undefined,
          service: auth.service || 'execute-api',
          region: auth.region || 'us-east-1',
          signQuery: auth.addAuthDataToQuery === true,
        },
        { accessKeyId: auth.accessKey, secretAccessKey: auth.secretKey, sessionToken: auth.sessionToken || undefined }
      );
      if (auth.addAuthDataToQuery === true) {
        req.url = `${u.protocol}//${u.host}${signed.path}`;
      } else {
        for (const [k, v] of Object.entries(signed.headers)) if (k.toLowerCase() !== 'host' && k.toLowerCase() !== 'content-length') setHeader(req.headers, k, String(v));
      }
      break;
    }
    case 'hawk':
      setHeader(req.headers, 'Authorization', hawkHeader(auth, req));
      break;
    case 'edgegrid':
      setHeader(req.headers, 'Authorization', edgeGridHeader(auth, req));
      break;
    case 'asap':
      setHeader(req.headers, 'Authorization', 'Bearer ' + signAsap(auth));
      break;
    default:
      break;
  }
  return req;
}

// ---------------- Hawk ----------------
export function hawkHeader(auth, req) {
  const u = new URL(req.url);
  const ts = auth.timestamp || Math.floor(Date.now() / 1000);
  const nonce = auth.nonce || crypto.randomBytes(6).toString('base64url');
  const port = u.port || (u.protocol === 'https:' ? 443 : 80);
  const algo = (auth.algorithm || 'sha256').toLowerCase();
  let hash = '';
  if (auth.includePayloadHash) {
    const ct = (req.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] || '').split(';')[0].trim().toLowerCase();
    hash = crypto.createHash(algo).update(`hawk.1.payload\n${ct}\n`).update(req.body || Buffer.alloc(0)).update('\n').digest('base64');
  }
  const lines = ['hawk.1.header', ts, nonce, req.method.toUpperCase(), u.pathname + u.search, u.hostname.toLowerCase(), port, hash, (auth.extraData || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n')];
  if (auth.app) lines.push(auth.app, auth.delegation || '');
  const mac = crypto.createHmac(algo, auth.authKey || '').update(lines.join('\n') + '\n').digest('base64');
  const q = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  let h = `Hawk id="${q(auth.authId || '')}", ts="${ts}", nonce="${q(nonce)}"`;
  if (hash) h += `, hash="${hash}"`;
  if (auth.extraData) h += `, ext="${q(auth.extraData)}"`;
  h += `, mac="${mac}"`;
  if (auth.app) h += `, app="${q(auth.app)}"` + (auth.delegation ? `, dlg="${q(auth.delegation)}"` : '');
  return h;
}

// ---------------- Akamai EdgeGrid (EG1-HMAC-SHA256) ----------------
const egTimestamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '+0000').replace(/^(\d{8})T(\d\d)(\d\d)(\d\d)/, '$1T$2:$3:$4');
export function edgeGridHeader(auth, req) {
  const u = new URL(req.url);
  const timestamp = auth.timestamp || egTimestamp();
  const nonce = auth.nonce || crypto.randomUUID();
  const authHeader = `EG1-HMAC-SHA256 client_token=${auth.clientToken || ''};access_token=${auth.accessToken || ''};timestamp=${timestamp};nonce=${nonce};`;
  const names = String(auth.headersToSign || '')
    .split(/[,\s]+/)
    .filter(Boolean);
  const canon = names
    .map((n) => {
      const v = req.headers.find(([k]) => k.toLowerCase() === n.toLowerCase())?.[1];
      return v == null ? null : `${n.toLowerCase()}:${String(v).trim().replace(/\s+/g, ' ')}`;
    })
    .filter(Boolean)
    .join('\t');
  const max = Number(auth.maxBodySize) || 131072;
  const contentHash = req.method.toUpperCase() === 'POST' && req.body?.length ? crypto.createHash('sha256').update(req.body.subarray(0, max)).digest('base64') : '';
  const data = [req.method.toUpperCase(), u.protocol.slice(0, -1), u.host, u.pathname + u.search, canon, contentHash, authHeader].join('\t');
  const signingKey = crypto.createHmac('sha256', auth.clientSecret || '').update(timestamp).digest('base64');
  const signature = crypto.createHmac('sha256', signingKey).update(data).digest('base64');
  return authHeader + 'signature=' + signature;
}

// ---------------- ASAP (Atlassian service-to-service JWT) ----------------
// Field names follow Postman's export format: alg, iss, sub, aud, kid, privateKey, claims, exp.
export function signAsap(auth) {
  const now = Math.floor(Date.now() / 1000);
  let extra = {};
  try {
    extra = auth.claims ? JSON.parse(auth.claims) : {};
  } catch {
    throw new Error('ASAP: additional claims are not valid JSON');
  }
  for (const [k, label] of [['iss', 'Issuer'], ['aud', 'Audience'], ['kid', 'Key ID'], ['privateKey', 'Private key']]) if (!auth[k]) throw new Error(`ASAP: ${label} is required`);
  const exp = parseInt(auth.exp, 10) || 3600; // Postman stores "1h"-style or seconds; treat as seconds
  const payload = { iss: auth.iss, sub: auth.sub || auth.iss, aud: auth.aud, jti: crypto.randomUUID(), iat: now, exp: now + exp, ...extra };
  return signJwt({ algorithm: auth.alg || 'RS256', privateKey: auth.privateKey, payload: JSON.stringify(payload), header: JSON.stringify({ kid: auth.kid }) });
}

export function signJwt(auth) {
  const alg = auth.algorithm || 'HS256';
  let payload = auth.payload || '{}';
  let header = auth.header || '{}';
  try {
    payload = JSON.parse(payload);
  } catch {
    payload = {};
  }
  try {
    header = JSON.parse(header);
  } catch {
    header = {};
  }
  const h = { alg, typ: 'JWT', ...header };
  const input = b64url(JSON.stringify(h)) + '.' + b64url(JSON.stringify(payload));
  const bits = alg.slice(2);
  let sig;
  if (alg.startsWith('HS')) {
    const secret = auth.isSecretBase64Encoded ? Buffer.from(auth.secret || '', 'base64') : auth.secret || '';
    sig = crypto.createHmac('sha' + bits, secret).update(input).digest();
  } else if (alg.startsWith('RS') || alg.startsWith('PS')) {
    const opts = { key: auth.privateKey || '' };
    if (alg.startsWith('PS')) Object.assign(opts, { padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST });
    sig = crypto.sign('sha' + bits, Buffer.from(input), opts);
  } else if (alg.startsWith('ES')) {
    sig = crypto.sign('sha' + bits, Buffer.from(input), { key: auth.privateKey || '', dsaEncoding: 'ieee-p1363' });
  } else throw new Error('Unsupported JWT algorithm ' + alg);
  return input + '.' + b64url(sig);
}

function oauth1(auth, req) {
  const u = new URL(req.url);
  const method = auth.signatureMethod || 'HMAC-SHA1';
  const oauth = {
    oauth_consumer_key: auth.consumerKey || '',
    oauth_nonce: auth.nonce || crypto.randomBytes(16).toString('hex'),
    oauth_signature_method: method,
    oauth_timestamp: String(auth.timestamp || Math.floor(Date.now() / 1000)),
    oauth_version: auth.version || '1.0',
  };
  if (auth.token) oauth.oauth_token = auth.token;
  if (auth.callback) oauth.oauth_callback = auth.callback;
  if (auth.verifier) oauth.oauth_verifier = auth.verifier;

  const params = [];
  for (const [k, v] of u.searchParams) params.push([k, v]);
  for (const [k, v] of Object.entries(oauth)) params.push([k, v]);
  if (req.formParams && auth.includeBodyHash !== true) for (const p of req.formParams) params.push(p);
  if (auth.includeBodyHash && req.body) oauth.oauth_body_hash = crypto.createHash('sha1').update(req.body).digest('base64');
  const norm = params
    .map(([k, v]) => [rfc3986(k), rfc3986(v)])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const baseUrl = `${u.protocol}//${u.host}${u.pathname}`;
  const base = [req.method.toUpperCase(), rfc3986(baseUrl), rfc3986(norm)].join('&');
  const key = `${rfc3986(auth.consumerSecret || '')}&${rfc3986(auth.tokenSecret || '')}`;
  let signature;
  if (method === 'PLAINTEXT') signature = key;
  else if (method.startsWith('HMAC-')) signature = crypto.createHmac(method === 'HMAC-SHA256' ? 'sha256' : method === 'HMAC-SHA512' ? 'sha512' : 'sha1', key).update(base).digest('base64');
  else if (method.startsWith('RSA-')) signature = crypto.sign(method === 'RSA-SHA256' ? 'sha256' : method === 'RSA-SHA512' ? 'sha512' : 'sha1', Buffer.from(base), auth.privateKey || '').toString('base64');
  oauth.oauth_signature = signature;

  if (auth.addParamsToHeader === false || auth.addParamsToHeader === 'false') {
    for (const [k, v] of Object.entries(oauth)) u.searchParams.append(k, v);
    req.url = u.href;
  } else {
    const parts = Object.entries(oauth).map(([k, v]) => `${k}="${rfc3986(v)}"`);
    if (auth.realm) parts.unshift(`realm="${auth.realm}"`);
    setHeader(req.headers, 'Authorization', 'OAuth ' + parts.join(','));
  }
}

// ---------------- Digest ----------------

export function parseDigestChallenge(header) {
  if (!header || !/^digest/i.test(header)) return null;
  const out = {};
  const re = /(\w+)=(?:"([^"]*)"|([^,\s]*))/g;
  let m;
  while ((m = re.exec(header.slice(6)))) out[m[1].toLowerCase()] = m[2] ?? m[3];
  return out;
}

let nc = 0;
export function digestAuthorization(auth, method, url, challenge) {
  const u = new URL(url);
  const uri = u.pathname + u.search;
  const realm = auth.realm || challenge.realm || '';
  const nonce = auth.nonce || challenge.nonce || '';
  const opaque = auth.opaque || challenge.opaque;
  const algorithm = (auth.algorithm || challenge.algorithm || 'MD5').toUpperCase();
  const qop = auth.qop || (challenge.qop ? challenge.qop.split(',')[0].trim() : '');
  const hashName = algorithm.startsWith('SHA-256') ? 'sha256' : algorithm.startsWith('SHA-512') ? 'sha512' : 'md5';
  const H = (s) => crypto.createHash(hashName).update(s).digest('hex');
  const cnonce = auth.clientNonce || crypto.randomBytes(8).toString('hex');
  const ncStr = (auth.nonceCount || (++nc).toString(16)).padStart(8, '0');
  let ha1 = H(`${auth.username}:${realm}:${auth.password}`);
  if (algorithm.endsWith('-SESS')) ha1 = H(`${ha1}:${nonce}:${cnonce}`);
  const ha2 = H(`${method}:${uri}`);
  const response = qop ? H(`${ha1}:${nonce}:${ncStr}:${cnonce}:${qop}:${ha2}`) : H(`${ha1}:${nonce}:${ha2}`);
  const parts = [`username="${auth.username}"`, `realm="${realm}"`, `nonce="${nonce}"`, `uri="${uri}"`, `algorithm=${algorithm}`, `response="${response}"`];
  if (qop) parts.push(`qop=${qop}`, `nc=${ncStr}`, `cnonce="${cnonce}"`);
  if (opaque) parts.push(`opaque="${opaque}"`);
  return 'Digest ' + parts.join(', ');
}

// ---------------- OAuth 2.0 token helpers ----------------

export function pkcePair(method = 'S256') {
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = method === 'plain' ? verifier : b64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

/**
 * cfg: { grant_type: client_credentials|password|authorization_code|authorization_code_with_pkce|refresh_token,
 *   accessTokenUrl, clientId, clientSecret, scope, username, password, code, redirect_uri, code_verifier,
 *   refreshToken, client_authentication: 'header'|'body', audience, resource }
 * sendFn(method, url, headers[[k,v]], body Buffer) -> response
 */
export async function fetchOAuth2Token(cfg, sendFn) {
  const p = new URLSearchParams();
  const grant = cfg.grant_type === 'authorization_code_with_pkce' ? 'authorization_code' : cfg.grant_type || 'client_credentials';
  p.set('grant_type', grant);
  if (grant === 'password') {
    p.set('username', cfg.username || '');
    p.set('password', cfg.password || '');
  }
  if (grant === 'authorization_code') {
    p.set('code', cfg.code || '');
    if (cfg.redirect_uri) p.set('redirect_uri', cfg.redirect_uri);
    if (cfg.code_verifier) p.set('code_verifier', cfg.code_verifier);
  }
  if (grant === 'refresh_token') p.set('refresh_token', cfg.refreshToken || '');
  if (cfg.scope && grant !== 'refresh_token') p.set('scope', cfg.scope);
  if (cfg.audience) p.set('audience', cfg.audience);
  if (cfg.resource) p.set('resource', cfg.resource);
  const headers = [
    ['Content-Type', 'application/x-www-form-urlencoded'],
    ['Accept', 'application/json'],
  ];
  if (cfg.client_authentication === 'body') {
    p.set('client_id', cfg.clientId || '');
    if (cfg.clientSecret) p.set('client_secret', cfg.clientSecret);
  } else {
    headers.push(['Authorization', 'Basic ' + Buffer.from(`${encodeURIComponent(cfg.clientId || '')}:${encodeURIComponent(cfg.clientSecret || '')}`).toString('base64')]);
    if (grant === 'authorization_code' && !cfg.clientSecret) p.set('client_id', cfg.clientId || '');
  }
  const res = await sendFn('POST', cfg.accessTokenUrl, headers, Buffer.from(p.toString()));
  const text = res.body.toString('utf8');
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = Object.fromEntries(new URLSearchParams(text));
  }
  if (res.status >= 400 || data.error) throw new Error(`Token request failed (${res.status}): ${data.error_description || data.error || text.slice(0, 300)}`);
  if (!data.access_token) throw new Error(`Token response (${res.status}) has no access_token: ${text.slice(0, 200)}`);
  return data;
}
