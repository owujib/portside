// Low-level HTTP sender with timing breakdown, redirects, cookies, proxy and TLS options.
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { HttpProxyAgent } from 'http-proxy-agent';

const now = () => Number(process.hrtime.bigint() / 1000n) / 1000; // ms

export function toUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) throw new Error('URL is empty');
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) s = 'http://' + s;
  const u = new URL(s);
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error(`Unsupported protocol ${u.protocol}`);
  return u;
}

function bypassProxy(host, bypass = '') {
  return bypass
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
    .some((p) => host === p || (p.startsWith('*.') ? host.endsWith(p.slice(1)) : host.endsWith('.' + p)));
}

function decompress(buf, encoding) {
  const enc = String(encoding || '').toLowerCase().trim();
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    if (enc === 'deflate') {
      try {
        return zlib.inflateSync(buf);
      } catch {
        return zlib.inflateRawSync(buf);
      }
    }
    if (enc === 'br') return zlib.brotliDecompressSync(buf);
    if (enc === 'zstd' && zlib.zstdDecompressSync) return zlib.zstdDecompressSync(buf);
  } catch {
    /* return raw */
  }
  return buf;
}

/**
 * opts: {
 *   method, url, headers: [[k,v]], body: Buffer|null,
 *   followRedirects, maxRedirects, followOriginalMethod, followAuthHeader, removeRefererOnRedirect,
 *   encodeUrl (false = send the path exactly as typed), disabledTlsProtocols: ['TLSv1', ...], ciphers,
 *   verifySSL, timeout, maxSize,
 *   proxy: {enabled,url,bypass,auth}, tls: {ca, cert, key, pfx, passphrase} | fn(host) -> tls,
 *   jar (tough-cookie), signal
 * }
 */
export async function sendHttp(opts) {
  const redirects = [];
  let { method, url, headers, body } = opts;
  let hops = 0;
  const start = now();
  for (;;) {
    const u = toUrl(url);
    // "Encode URL automatically" off: keep the path and query byte-for-byte as typed (first hop only)
    const rawPath = opts.encodeUrl === false && hops === 0 ? rawPathOf(url) : null;
    if (rawPath && /[\s\u0000-\u001f\u007f]/.test(rawPath))
      throw Object.assign(new Error('The URL contains spaces or control characters, which cannot be sent unencoded. Turn on "Encode URL automatically" in the request Settings or encode them (e.g. %20).'), { code: 'ERR_UNESCAPED_CHARACTERS' });
    let hdrs = headers.map(([k, v]) => [k, v]);
    if (opts.jar) {
      const cookie = await opts.jar.getCookieString(u.href).catch(() => '');
      if (cookie) {
        const idx = hdrs.findIndex(([k]) => k.toLowerCase() === 'cookie');
        if (idx >= 0) hdrs[idx] = [hdrs[idx][0], hdrs[idx][1] + '; ' + cookie];
        else hdrs.push(['Cookie', cookie]);
      }
    }
    const res = await sendOnce({ ...opts, method, url: u, rawPath, headers: hdrs, body });
    if (opts.jar) {
      const sc = res.headers.filter(([k]) => k.toLowerCase() === 'set-cookie').map(([, v]) => v);
      for (const c of sc) await opts.jar.setCookie(c, u.href, { ignoreError: true }).catch(() => {});
    }
    const loc = res.headers.find(([k]) => k.toLowerCase() === 'location')?.[1];
    if (opts.followRedirects !== false && [301, 302, 303, 307, 308].includes(res.status) && loc && hops < (opts.maxRedirects ?? 10)) {
      hops++;
      const next = new URL(loc, u).href;
      redirects.push({ status: res.status, from: u.href, to: next });
      const keepMethod = opts.followOriginalMethod && res.status !== 303;
      if (!keepMethod && (res.status === 303 || ((res.status === 301 || res.status === 302) && method !== 'GET' && method !== 'HEAD'))) {
        method = method === 'HEAD' ? 'HEAD' : 'GET';
        body = null;
        headers = headers.filter(([k]) => !/^(content-type|content-length)$/i.test(k));
      }
      if (new URL(next).host !== u.host && !opts.followAuthHeader) headers = headers.filter(([k]) => k.toLowerCase() !== 'authorization');
      headers = headers.filter(([k]) => k.toLowerCase() !== 'referer');
      if (!opts.removeRefererOnRedirect) headers.push(['Referer', u.href]);
      url = next;
      continue;
    }
    res.redirects = redirects;
    res.timings.total = now() - start;
    res.finalUrl = u.href;
    return res;
  }
}

/** The path+query of a URL string exactly as written (no normalisation or percent-encoding). */
export function rawPathOf(raw) {
  const s = String(raw).trim();
  const m = s.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*([^#]*)/) || s.match(/^[^/?#]*([^#]*)/);
  const p = m?.[1] || '/';
  return p.startsWith('/') ? p : '/' + p;
}

const TLS_ORDER = ['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'];
/** Turns a list of disabled protocols into Node's minVersion/maxVersion (the enabled range). */
export function tlsRange(disabled = []) {
  const on = TLS_ORDER.filter((p) => !disabled.includes(p));
  if (!on.length) throw new Error('All TLS protocol versions are disabled in the request settings');
  return { minVersion: on[0], maxVersion: on[on.length - 1] };
}

function sendOnce({ method, url, rawPath, headers, body, verifySSL, timeout, proxy, tls, maxSize, signal, disabledTlsProtocols, ciphers, agent: connAgent }) {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === 'https:';
    const lib = isHttps ? https : http;
    const t = { start: now() };
    // connAgent: a caller-supplied keep-alive agent (NTLM binds its handshake to one connection)
    let agent = connAgent || false;
    if (proxy?.enabled && proxy.url && !bypassProxy(url.hostname, proxy.bypass)) {
      const pu = new URL(proxy.url.includes('://') ? proxy.url : 'http://' + proxy.url);
      if (proxy.auth?.username) {
        pu.username = proxy.auth.username;
        pu.password = proxy.auth.password || '';
      }
      agent = isHttps ? new HttpsProxyAgent(pu, { rejectUnauthorized: verifySSL !== false }) : new HttpProxyAgent(pu);
    }
    const tlsOpts = typeof tls === 'function' ? tls(url.hostname) : tls || {};
    const finalHeaders = {};
    // Node wants an object; preserve duplicates as arrays
    for (const [k, v] of headers) {
      const ex = Object.keys(finalHeaders).find((x) => x.toLowerCase() === k.toLowerCase());
      if (ex && k.toLowerCase() !== 'cookie') finalHeaders[ex] = [].concat(finalHeaders[ex], v);
      else if (ex) finalHeaders[ex] += '; ' + v;
      else finalHeaders[k] = v;
    }
    if (body && !Object.keys(finalHeaders).some((k) => k.toLowerCase() === 'content-length')) finalHeaders['Content-Length'] = body.length;

    const req = lib.request(
      {
        method,
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port || undefined,
        path: rawPath || url.pathname + url.search,
        headers: finalHeaders,
        agent,
        rejectUnauthorized: verifySSL !== false,
        servername: url.hostname,
        ...(isHttps && disabledTlsProtocols?.length ? tlsRange(disabledTlsProtocols) : {}),
        ...(isHttps && ciphers ? { ciphers } : {}),
        ...tlsOpts,
      },
      (res) => {
        t.ttfb = now();
        const chunks = [];
        let size = 0;
        const limit = (maxSize || 50) * 1024 * 1024;
        res.on('data', (c) => {
          size += c.length;
          if (size > limit) {
            req.destroy(new Error(`Response exceeded maximum size of ${maxSize || 50} MB`));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          t.end = now();
          const rawBody = Buffer.concat(chunks);
          const hdrPairs = [];
          for (let i = 0; i < res.rawHeaders.length; i += 2) hdrPairs.push([res.rawHeaders[i], res.rawHeaders[i + 1]]);
          const enc = res.headers['content-encoding'];
          const bodyBuf = decompress(rawBody, enc);
          const sock = res.socket || {};
          resolve({
            status: res.statusCode,
            statusText: res.statusMessage || http.STATUS_CODES[res.statusCode] || '',
            httpVersion: res.httpVersion,
            headers: hdrPairs,
            body: bodyBuf,
            rawSize: rawBody.length,
            headersSize: hdrPairs.reduce((n, [k, v]) => n + k.length + v.length + 4, 0),
            remoteAddress: sock.remoteAddress ? `${sock.remoteAddress}:${sock.remotePort}` : null,
            tls: isHttps && sock.getPeerCertificate ? describeCert(sock) : null,
            timings: {
              dns: t.lookup ? t.lookup - t.start : 0,
              tcp: t.connect ? t.connect - (t.lookup || t.start) : 0,
              tls: t.secure ? t.secure - (t.connect || t.start) : 0,
              request: t.sent ? t.sent - (t.secure || t.connect || t.start) : 0,
              ttfb: t.ttfb - (t.sent || t.start),
              download: t.end - t.ttfb,
            },
            sentHeaders: Object.entries(finalHeaders).flatMap(([k, v]) => [].concat(v).map((x) => [k, String(x)])),
          });
        });
        res.on('error', reject);
      }
    );
    req.on('socket', (s) => {
      s.once('lookup', () => (t.lookup = now()));
      s.once('connect', () => (t.connect = now()));
      s.once('secureConnect', () => (t.secure = now()));
    });
    req.on('finish', () => (t.sent = now()));
    req.on('error', reject);
    if (timeout > 0) req.setTimeout(timeout, () => req.destroy(Object.assign(new Error(`Request timed out after ${timeout} ms`), { code: 'ETIMEDOUT' })));
    if (signal) {
      if (signal.aborted) req.destroy(new Error('Request cancelled'));
      signal.addEventListener('abort', () => req.destroy(Object.assign(new Error('Request cancelled'), { code: 'ECANCELLED' })), { once: true });
    }
    if (body) req.write(body);
    req.end();
  });
}

function describeCert(sock) {
  try {
    const c = sock.getPeerCertificate();
    if (!c || !Object.keys(c).length) return null;
    return {
      authorized: sock.authorized,
      authorizationError: sock.authorizationError ? String(sock.authorizationError) : null,
      protocol: sock.getProtocol?.(),
      cipher: sock.getCipher?.()?.name,
      subject: c.subject?.CN,
      issuer: c.issuer?.O || c.issuer?.CN,
      validFrom: c.valid_from,
      validTo: c.valid_to,
    };
  } catch {
    return null;
  }
}
