// Pre-send request validation shown inline in the request builder.
// validateRequest(req, isDefined) -> [{ field: 'url'|'headers'|'body'|'params', level: 'error'|'warning', message }]
// Errors block sending; warnings are informational (Postman sends anyway).
import { VAR_RE } from './variables.js';

const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/; // RFC 9110 header field name

function varsIn(s) {
  return [...String(s ?? '').matchAll(VAR_RE)].map((m) => m[1].trim());
}

export function validateRequest(req, isDefined = () => true) {
  const out = [];
  const url = String(req.url ?? '').trim();

  if (!url) out.push({ field: 'url', level: 'error', message: 'Enter a URL to send the request.' });

  // unresolved variables anywhere the request uses them
  const missing = new Set();
  const check = (s) => varsIn(s).forEach((n) => !n.startsWith('$') && !isDefined(n) && missing.add(n));
  check(url);
  for (const h of req.headers || []) if (h.enabled !== false) (check(h.key), check(h.value));
  for (const p of req.pathVars || []) check(p.value);
  if (req.body?.mode === 'raw') check(req.body.raw);
  for (const n of missing) out.push({ field: 'url', level: 'warning', message: `Unresolved variable {{${n}}}: it is not defined in the active environment, collection or globals.` });

  // URL shape (variables replaced by a placeholder so they don't cause false alarms)
  if (url) {
    const probe = url.replace(VAR_RE, 'x');
    const scheme = probe.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//)?.[1]?.toLowerCase();
    if (scheme && !['http', 'https'].includes(scheme)) out.push({ field: 'url', level: 'error', message: `Unsupported protocol "${scheme}:". Use http:// or https:// (WebSocket requests have their own tab type).` });
    else if (!/^\{\{/.test(url)) {
      try {
        const u = new URL(scheme ? probe : 'http://' + probe);
        if (!u.hostname) throw new Error('no host');
      } catch {
        out.push({ field: 'url', level: 'error', message: 'The URL is not valid. Check the host name and port.' });
      }
    }
    if (/\s/.test(url.replace(VAR_RE, ''))) out.push({ field: 'url', level: 'warning', message: 'The URL contains spaces; they will be sent encoded as %20.' });
  }

  // header names
  for (const h of req.headers || []) {
    if (h.enabled === false || !h.key) continue;
    const name = String(h.key).replace(VAR_RE, 'x');
    if (!TOKEN.test(name)) out.push({ field: 'headers', level: 'error', message: `Header name "${h.key}" contains characters that are not allowed in header names.` });
    if (/[\r\n]/.test(String(h.value ?? ''))) out.push({ field: 'headers', level: 'error', message: `Header "${h.key}" has a line break in its value.` });
  }

  // JSON body
  if (req.body?.mode === 'raw' && req.body.rawLang === 'json' && String(req.body.raw ?? '').trim()) {
    // replace variables with a JSON-safe value; "{{x}}" inside quotes stays a string
    const text = String(req.body.raw).replace(VAR_RE, '0');
    try {
      JSON.parse(stripJsonComments(text));
    } catch (e) {
      out.push({ field: 'body', level: 'warning', message: `Body is not valid JSON: ${e.message.replace(/^JSON\.parse: /, '')}` });
    }
  }
  return out;
}

/** Removes // and /* *\/ comments outside strings (Postman allows comments in JSON bodies). */
export function stripJsonComments(s) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      out += c;
      if (c === '\\') out += s[++i] ?? '';
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === '/' && s[i + 1] === '/') {
      while (i < s.length && s[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && s[i + 1] === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i++;
    } else out += c;
  }
  return out;
}
