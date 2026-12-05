// Protects the local API from other programs and websites.
// - Host check: only loopback host names are accepted (blocks DNS-rebinding attacks).
// - Origin check: browser requests must come from the app's own page or a loopback origin (blocks other websites).
// - Session token (when PORTSIDE_TOKEN is set, as the desktop app does on every launch):
//   the app window opens /?portside_token=<token>; the server swaps it for an HttpOnly, SameSite=Strict
//   cookie and every /api request and WebSocket upgrade must carry it (or an X-Portside-Token header).
import crypto from 'node:crypto';

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

const same = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function cookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function sameOrigin(origin, host) {
  try {
    return !!host && new URL(origin).host.toLowerCase() === String(host).toLowerCase();
  } catch {
    return false;
  }
}

export function createGuard({ token = '', loopbackOnly = true, port = () => 0 } = {}) {
  const cookieName = () => `portside_session_${port()}`;

  /** Returns null when the request may proceed, otherwise [status, message]. */
  function check(req) {
    if (loopbackOnly && !LOOPBACK_HOST.test(req.headers.host || '')) return [421, 'Portside only answers on localhost'];
    const origin = req.headers.origin;
    // the app's own page (same origin) is always fine: browsers send Origin on POST even to their own site,
    // which matters when Portside is served to a team on the network (HOST=0.0.0.0 + PORTSIDE_AUTH)
    if (origin && !LOOPBACK_ORIGIN.test(origin) && !sameOrigin(origin, req.headers.host)) return [403, 'Cross-origin requests are not allowed'];
    if (token && !same(req.headers['x-portside-token'], token) && !same(cookie(req, cookieName()), token))
      return [401, 'Open Portside from its desktop app (session token missing or expired)'];
    return null;
  }

  return {
    /** Express middleware for /api. */
    api(req, res, next) {
      const bad = check(req);
      if (!bad) return next();
      res.status(bad[0]).json({ error: bad[1], code: 'PORTSIDE_GUARD' });
    },
    /** Express middleware for page loads: exchanges ?portside_token= for the session cookie. */
    login(req, res, next) {
      const t = req.query?.portside_token;
      if (!token || !t) return next();
      if (!same(t, token)) return res.status(401).send('Invalid session token');
      res.setHeader('Set-Cookie', `${cookieName()}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict`);
      const url = new URL(req.originalUrl, 'http://x');
      url.searchParams.delete('portside_token');
      res.redirect(302, url.pathname + url.search);
    },
    /** For WebSocket upgrades; returns true when allowed. */
    upgrade(req) {
      return !check(req);
    },
  };
}
