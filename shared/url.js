import { uid } from './model.js';

export function splitUrl(raw = '') {
  let s = raw;
  let hash = '';
  const hi = s.indexOf('#');
  if (hi >= 0) {
    hash = s.slice(hi);
    s = s.slice(0, hi);
  }
  const qi = s.indexOf('?');
  if (qi < 0) return { base: s, query: '', hash };
  return { base: s.slice(0, qi), query: s.slice(qi + 1), hash };
}

export function parseQuery(q) {
  if (!q) return [];
  return q
    .split('&')
    .filter((p) => p !== '')
    .map((p) => {
      const i = p.indexOf('=');
      return i < 0 ? { key: p, value: '' } : { key: p.slice(0, i), value: p.slice(i + 1) };
    });
}

export function buildQuery(params) {
  return params
    .filter((p) => p.enabled !== false && (p.key !== '' || p.value !== ''))
    .map((p) => (p.value === '' ? p.key : `${p.key}=${p.value}`))
    .join('&');
}

/** Re-derive the params table from the URL, keeping disabled rows in place. */
export function syncParamsFromUrl(url, oldParams = []) {
  const parsed = parseQuery(splitUrl(url).query);
  const out = [];
  let pi = 0;
  for (const p of oldParams) {
    if (p.enabled === false) out.push(p);
    else if (pi < parsed.length) out.push({ ...p, key: parsed[pi].key, value: parsed[pi++].value });
  }
  while (pi < parsed.length) out.push({ id: uid(), key: parsed[pi].key, value: parsed[pi++].value, enabled: true, description: '' });
  return out;
}

export function urlWithParams(url, params) {
  const { base, hash } = splitUrl(url);
  const q = buildQuery(params);
  return base + (q ? '?' + q : '') + hash;
}

function splitHostPath(base) {
  const m = base.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)?([^/]*)(.*)$/);
  return { prefix: (m[1] || '') + m[2], path: m[3] || '' };
}

export function extractPathVarNames(url) {
  const { path } = splitHostPath(splitUrl(url).base);
  const names = [];
  const re = /\/:([A-Za-z0-9_.\-]+)/g;
  let m;
  while ((m = re.exec(path))) if (!names.includes(m[1])) names.push(m[1]);
  return names;
}

export function syncPathVars(url, old = []) {
  return extractPathVarNames(url).map((n) => old.find((o) => o.key === n) || { id: uid(), key: n, value: '', description: '' });
}

export function applyPathVars(url, vars = [], transform = (v) => v) {
  if (!vars.length) return url;
  const { base, query, hash } = splitUrl(url);
  const { prefix, path } = splitHostPath(base);
  const newPath = path.replace(/\/:([A-Za-z0-9_.\-]+)/g, (m, name) => {
    const v = vars.find((x) => x.key === name);
    return v && v.value !== '' ? '/' + transform(v.value) : m;
  });
  return prefix + newPath + (query ? '?' + query : url.includes('?') ? '?' : '') + hash;
}
