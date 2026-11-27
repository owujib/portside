// Re-import an OpenAPI / Swagger spec into the collection that came from it, without losing the user's work.
//
// The import records, on every request and saved example, what the spec gave it (a fingerprint per field).
// On a re-import each field is a three-way merge: if the user hasn't changed it since the import, it takes the
// spec's new value; if they have, their version stays. Scripts, auth, settings and the user's own examples are
// never touched. New operations are added (in the folder of their tag); operations gone from the spec are
// reported and only removed when asked.
import { createHash } from 'node:crypto';
import { walk, removeItem, newFolder } from '../../shared/model.js';

const clone = (x) => structuredClone(x);

/** Stable JSON of a value without ids, so the same content always gives the same fingerprint. */
function stable(v) {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object')
    return (
      '{' +
      Object.keys(v)
        .filter((k) => k !== 'id' && v[k] !== undefined)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + stable(v[k]))
        .join(',') +
      '}'
    );
  return JSON.stringify(v ?? null);
}
export const fingerprint = (v) => createHash('sha1').update(stable(v)).digest('hex').slice(0, 16);

// the parts of a request the spec decides; everything else (scripts, auth, settings…) belongs to the user
const REQUEST_FIELDS = {
  name: (r) => r.name,
  description: (r) => r.description,
  url: (r) => ({ url: r.url, params: r.params, pathVars: r.pathVars }),
  headers: (r) => r.headers,
  body: (r) => r.body,
};
const setField = (r, field, from) => {
  if (field === 'url') Object.assign(r, { url: from.url, params: clone(from.params), pathVars: clone(from.pathVars) });
  else r[field] = clone(from[field]);
};
const exampleContent = (e) => ({ name: e.name, code: e.code, status: e.status, headers: e.headers, body: e.body, previewLanguage: e.previewLanguage, request: e.request });
const baseUrlOf = (c) => c.variables?.find((v) => v.key === 'baseUrl');

/** Called by the OpenAPI importer: records what the spec gave each part of the collection. */
export function stampFromSpec(c) {
  c.specBase = { description: fingerprint(c.description), baseUrl: fingerprint(baseUrlOf(c)?.value ?? null) };
  walk(c, (n) => {
    if (n.type !== 'request') return;
    n.specBase = Object.fromEntries(Object.entries(REQUEST_FIELDS).map(([f, get]) => [f, fingerprint(get(n))]));
    for (const e of n.examples) e.specHash = fingerprint(exampleContent(e));
  });
  return c;
}

/** "GET /pets/{petId}" and "GET {{baseUrl}}/pets/:id" both become "GET /pets/{}". */
const normOp = (op) => {
  const [method, ...rest] = op.split(' ');
  const path = rest.join(' ').replace(/\{\{[^}]*\}\}/g, '').replace(/[?#].*$/, '').replace(/\{[^}]+\}|:[\w.-]+/g, '{}').replace(/\/+$/, '');
  return `${method.toUpperCase()} ${path || '/'}`;
};
const opOf = (r) => normOp(r.specOp || `${r.method} ${r.url}`);

/** Operations of an attached (trimmed) spec, normalized, to tell spec requests from the user's own in older collections. */
function specOps(apiSpec) {
  const out = new Set();
  for (const [p, item] of Object.entries(apiSpec?.spec?.paths || {})) for (const m of Object.keys(item || {})) out.add(normOp(`${m} ${p}`));
  return out;
}

/**
 * Merges a freshly imported collection (importAny of the new spec) into the existing one.
 * Returns { collection, summary }; the existing collection isn't modified.
 */
export function mergeSpecImport(existing, fresh, { removeMissing = false } = {}) {
  const col = clone(existing);
  const summary = { added: [], updated: [], kept: [], unchanged: 0, missing: [], removed: 0, examples: { added: 0, updated: 0, removed: 0, kept: 0 }, collection: [] };

  // the existing requests by operation
  const byOp = new Map();
  walk(col, (n, parent) => {
    if (n.type === 'request' && !byOp.has(opOf(n))) byOp.set(opOf(n), { node: n, parent });
  });
  const oldOps = specOps(existing.apiSpec);

  const freshOps = new Set();
  const folderOf = (tag) => {
    if (!tag) return col;
    const found = col.items.find((f) => f.type === 'folder' && (f.specTag === tag || f.name === tag));
    if (found) return found;
    const f = newFolder({ name: tag, specTag: tag });
    col.items.push(f);
    return f;
  };

  walk(fresh, (n, parent) => {
    if (n.type !== 'request') return;
    const op = opOf(n);
    freshOps.add(op);
    const hit = byOp.get(op);
    if (!hit) {
      folderOf(parent?.type === 'folder' ? parent.specTag || parent.name : null).items.push(clone(n));
      summary.added.push({ name: n.name, op: n.specOp });
      return;
    }
    const r = hit.node;
    const legacy = !r.specBase; // imported before Dispatch kept fingerprints: we can't tell edits, so keep everything
    const updated = [];
    const kept = [];
    for (const [field, get] of Object.entries(REQUEST_FIELDS)) {
      const now = fingerprint(get(r));
      if (now === n.specBase[field]) continue; // already what the spec says
      if (!legacy && now === r.specBase[field]) {
        setField(r, field, n);
        updated.push(field);
      } else kept.push(field);
    }
    // examples: the spec's own ones are matched by their response key; the user's own ones are left alone
    const ex = summary.examples;
    const seen = new Set();
    for (const ne of n.examples) {
      const i = r.examples.findIndex((e) => (e.specKey ? e.specKey === ne.specKey : legacy && e.name === ne.name) && !seen.has(e));
      if (i < 0) {
        r.examples.push(clone(ne));
        seen.add(r.examples[r.examples.length - 1]);
        ex.added++;
        continue;
      }
      const e = r.examples[i];
      seen.add(e);
      const now = fingerprint(exampleContent(e));
      if (now === ne.specHash) Object.assign(e, { specKey: ne.specKey, specHash: ne.specHash });
      else if (e.specHash && now === e.specHash) {
        r.examples[i] = { ...clone(ne), id: e.id };
        seen.add(r.examples[i]);
        ex.updated++;
        if (!updated.includes('examples')) updated.push('examples');
      } else {
        Object.assign(e, { specKey: ne.specKey, specHash: ne.specHash });
        ex.kept++;
        if (!kept.includes('examples')) kept.push('examples');
      }
    }
    const gone = r.examples.filter((e) => e.specKey && !seen.has(e));
    for (const e of gone) {
      if (fingerprint(exampleContent(e)) === e.specHash) {
        r.examples.splice(r.examples.indexOf(e), 1);
        ex.removed++;
        if (!updated.includes('examples')) updated.push('examples');
      } else {
        delete e.specKey; // the user changed it, so it's theirs now
        delete e.specHash;
        ex.kept++;
      }
    }
    r.specOp = n.specOp;
    r.specBase = n.specBase;
    if (updated.length) summary.updated.push({ name: r.name, op: n.specOp, fields: updated });
    if (kept.length) summary.kept.push({ name: r.name, op: n.specOp, fields: kept, legacy });
    if (!updated.length && !kept.length) summary.unchanged++;
  });

  // requests that came from the spec but whose operation is gone from it
  walk(existing, (n) => {
    if (n.type !== 'request' || freshOps.has(opOf(n))) return;
    if (n.specOp || oldOps.has(opOf(n))) summary.missing.push({ id: n.id, name: n.name, op: n.specOp || `${n.method} ${n.url}` });
  });
  if (removeMissing) {
    for (const m of summary.missing) removeItem(col, m.id);
    summary.removed = summary.missing.length;
  }

  // the collection itself: description and baseUrl merge the same way; name and auth stay the user's
  const base = existing.specBase;
  if (fingerprint(col.description) !== fingerprint(fresh.description)) {
    if (base && fingerprint(col.description) === base.description) {
      col.description = fresh.description;
      summary.collection.push('description');
    }
  }
  const cur = baseUrlOf(col);
  const nu = baseUrlOf(fresh);
  if (nu && cur && cur.value !== nu.value && base && fingerprint(cur.value) === base.baseUrl) {
    cur.value = nu.value;
    summary.collection.push('baseUrl');
  } else if (nu && !cur) (col.variables ||= []).push(clone(nu));
  col.specBase = fresh.specBase;
  col.apiSpec = { ...fresh.apiSpec, validate: existing.apiSpec?.validate ?? true };
  return { collection: col, summary };
}
