// Three-way merge of JSON documents (base = the common ancestor, ours and theirs = the two changed copies).
// Objects merge key by key, arrays whose elements all carry an `id` (collection items, variables, headers)
// merge element by element, anything else is a single value. A part changed differently on both sides is a
// conflict; everything else merges automatically. Used by sync (server/sync) and by change requests (shared/review.js).

const isPlain = (x) => x && typeof x === 'object' && !Array.isArray(x);
/** JSON with sorted keys: equal documents give equal strings. */
export function stable(v) {
  if (v === undefined) return 'undefined';
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (isPlain(v)) return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
export const same = (a, b) => stable(a ?? null) === stable(b ?? null);

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const idArray = (a) => Array.isArray(a) && a.every((x) => isObj(x) && x.id != null);
const label = (x, id) => (isObj(x) && (x.name || x.key)) || id;

export function merge3(base, ours, theirs, path = '') {
  if (same(ours, theirs)) return { value: ours, conflicts: [] };
  if (same(base, ours)) return { value: theirs, conflicts: [] };
  if (same(base, theirs)) return { value: ours, conflicts: [] };
  if (isObj(ours) && isObj(theirs)) {
    const b = isObj(base) ? base : {};
    const value = {};
    const conflicts = [];
    for (const k of [...new Set([...Object.keys(ours), ...Object.keys(theirs)])]) {
      const r = merge3(b[k], ours[k], theirs[k], path ? `${path}.${k}` : k);
      if (r.value !== undefined) value[k] = r.value;
      conflicts.push(...r.conflicts);
    }
    return { value, conflicts };
  }
  if (idArray(ours) && idArray(theirs) && (base === undefined || idArray(base))) return mergeById(base || [], ours, theirs, path);
  return { value: ours, conflicts: [{ path: path || '(whole document)', ours, theirs }] };
}

function mergeById(base, ours, theirs, path) {
  const map = (a) => new Map(a.map((x) => [x.id, x]));
  const bm = map(base);
  const om = map(ours);
  const tm = map(theirs);
  // order: if this side kept the base order, take the other side's order (it may have reordered)
  const ids = (a) => a.map((x) => x.id);
  const keptOrder = same(ids(ours).filter((i) => bm.has(i)), ids(base).filter((i) => om.has(i)));
  const [primary, secondary] = keptOrder ? [ids(theirs), ids(ours)] : [ids(ours), ids(theirs)];
  const order = [...primary];
  secondary.forEach((id, i) => {
    if (order.includes(id)) return;
    // after everything that comes before it on that side
    const after = Math.max(-1, ...secondary.slice(0, i).map((x) => order.indexOf(x)));
    order.splice(after + 1, 0, id);
  });
  const value = [];
  const conflicts = [];
  for (const id of order) {
    const r = merge3(bm.get(id), om.get(id), tm.get(id), `${path}/${label(om.get(id) || tm.get(id), id)}`);
    if (r.value !== undefined) value.push(r.value);
    conflicts.push(...r.conflicts);
  }
  return { value, conflicts };
}
