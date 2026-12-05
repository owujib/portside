// Forks and change requests.
//
// A fork is a copy of a collection with its own ids (so both can be open side by side) that remembers where it
// came from: the original's workspace and id, a map from its ids to the original's, and `base`, the original as
// it was when forked (or last updated from). A change request proposes the fork's version to the original.
//
// Merging is three-way, item by item (requests, folders, connection requests, the collection itself), against
// that base: what only the fork changed comes in, what only the original changed stays, and an item both
// changed in the same place is a conflict, resolved per item (keep the original's version or take the fork's).
import { uid, walk } from './model.js';
import { merge3, same } from './merge3.js';

const clone = (x) => structuredClone(x);
// parts of the collection itself that are not merged: the fork has its own name, and its link back
const ROOT_SKIP = new Set(['id', 'items', 'name', 'forkOf']);
const ITEM_SKIP = new Set(['id', 'items']);

/** The original as it is now, without fork bookkeeping: what a fork's base or a proposal holds. */
export function snapshot(c) {
  const s = clone(c);
  delete s.forkOf;
  return s;
}

/** A fork of collection `c` (in workspace `workspaceId`). */
export function forkCollection(c, { workspaceId = null, name } = {}) {
  const fork = snapshot(c);
  const ids = {}; // fork id -> original id
  const renew = (o) => {
    const id = uid();
    ids[id] = o.id;
    o.id = id;
  };
  walk(fork, (n) => {
    renew(n);
    for (const e of n.examples || []) renew(e);
  });
  fork.name = name || `${c.name} (fork)`;
  fork.forkOf = { collectionId: c.id, workspaceId, name: c.name, ids, base: snapshot(c), forkedAt: Date.now() };
  return fork;
}

/** The fork in the original's ids (new items keep their own), without its fork bookkeeping. */
export function toOriginalIds(fork) {
  const ids = fork.forkOf?.ids || {};
  const out = snapshot(fork);
  out.id = fork.forkOf?.collectionId ?? out.id;
  out.name = fork.forkOf?.base?.name ?? out.name;
  walk(out, (n, parent) => {
    if (parent) n.id = ids[n.id] ?? n.id;
    for (const e of n.examples || []) e.id = ids[e.id] ?? e.id;
  });
  return out;
}

/** Back to the fork's ids: items new in `doc` get new ids, added to the map. Returns { doc, ids }. */
export function toForkIds(doc, fork) {
  const ids = { ...(fork.forkOf?.ids || {}) };
  const back = new Map(Object.entries(ids).map(([f, o]) => [o, f]));
  const out = clone(doc);
  const mapId = (o) => {
    let f = back.get(o.id);
    if (!f) {
      f = uid();
      ids[f] = o.id;
      back.set(o.id, f);
    }
    o.id = f;
  };
  walk(out, (n, parent) => {
    if (parent) mapId(n);
    for (const e of n.examples || []) mapId(e);
  });
  out.id = fork.id;
  out.name = fork.name;
  return { doc: out, ids };
}

// ---------------- flattening ----------------

function flat(c) {
  const map = new Map();
  if (!c) return map;
  const visit = (node, parentId) => {
    (node.items || []).forEach((n, index) => {
      map.set(n.id, { node: n, parentId, index });
      visit(n, n.id);
    });
  };
  map.set(c.id, { node: c, parentId: null, index: 0, root: true });
  visit(c, c.id);
  return map;
}
const content = (node, root) => {
  const skip = root ? ROOT_SKIP : ITEM_SKIP;
  return Object.fromEntries(Object.entries(node || {}).filter(([k]) => !skip.has(k)));
};
const changedKeys = (a, b) => [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])].filter((k) => !same(a?.[k], b?.[k]));
function pathOf(map, id) {
  const names = [];
  let p = map.get(id)?.parentId;
  while (p && map.get(p) && !map.get(p).root) {
    names.unshift(map.get(p).node.name);
    p = map.get(p).parentId;
  }
  return names.join(' / ');
}
const kindOf = (n, root) => (root ? 'collection' : n.type);

/**
 * What changed from `base` to `proposed` (both in the same ids): a list of
 * { id, type, name, path, change: 'added'|'removed'|'changed'|'moved', fields: [...] }.
 */
export function diffCollections(base, proposed) {
  const B = flat(base);
  const P = flat(proposed);
  const out = [];
  for (const [id, p] of P) {
    const b = B.get(id);
    const root = !!p.root;
    if (!b) {
      out.push({ id, type: kindOf(p.node), name: p.node.name, path: pathOf(P, id), change: 'added', fields: [] });
      continue;
    }
    const fields = changedKeys(content(b.node, root), content(p.node, root));
    const moved = !root && b.parentId !== p.parentId;
    if (fields.length || moved) out.push({ id, type: kindOf(p.node, root), name: p.node.name, path: pathOf(P, id), change: fields.length ? 'changed' : 'moved', fields, ...(moved && { moved: { from: pathOf(B, id) || '(top level)', to: pathOf(P, id) || '(top level)' } }) });
  }
  for (const [id, b] of B) if (!P.has(id) && !(b.parentId && !P.has(b.parentId) && B.has(b.parentId) && !B.get(b.parentId).root)) out.push({ id, type: kindOf(b.node), name: b.node.name, path: pathOf(B, id), change: 'removed', fields: [] });
  // reordering inside a folder
  const order = (M, pid) => [...M.values()].filter((x) => x.parentId === pid).sort((a, b) => a.index - b.index).map((x) => x.node.id);
  for (const [id, p] of P) {
    if (!(p.node.items && B.has(id))) continue;
    const common = (ids, other) => ids.filter((x) => other.includes(x));
    const bo = order(B, id);
    const po = order(P, id);
    if (!same(common(bo, po), common(po, bo)) && !out.some((c) => c.id === id && c.fields.includes('order'))) {
      const existing = out.find((c) => c.id === id);
      if (existing) existing.fields.push('order');
      else out.push({ id, type: kindOf(p.node, p.root), name: p.node.name, path: pathOf(P, id), change: 'changed', fields: ['order'] });
    }
  }
  return out;
}

/**
 * Merges `proposed` into `current`, both descended from `base` (all in the same ids).
 * choices: { [itemId]: 'proposed' | 'current' } for conflicts (default: keep the current version).
 * Returns { value, changes, conflicts } where conflicts are
 * { id, name, path, type, reason: 'both-changed'|'removed-here'|'removed-there', fields }.
 */
export function mergeCollections(base, current, proposed, choices = {}) {
  const B = flat(base);
  const P = flat(proposed);
  const value = clone(current);
  const conflicts = [];
  const changes = diffCollections(base, proposed);
  const take = (id) => choices[id] === 'proposed';
  const R = () => flat(value);

  // 1. content of items present everywhere, and removals
  for (const [id, b] of B) {
    const root = !!b.root;
    const p = P.get(id);
    const r = R().get(id);
    if (p && r) {
      const cb = content(b.node, root);
      const cp = content(p.node, root);
      const cc = content(r.node, root);
      if (same(cb, cp)) continue;
      const m = merge3(cb, cc, cp);
      let next = m.value;
      if (m.conflicts.length) {
        conflicts.push({ id, name: r.node.name, path: pathOf(R(), id), type: kindOf(r.node, root), reason: 'both-changed', fields: [...new Set(m.conflicts.map((x) => x.path.split(/[./]/)[0]))] });
        if (take(id)) next = merge3(cb, cp, cc).value;
      }
      for (const k of Object.keys(r.node)) if (!(root ? ROOT_SKIP : ITEM_SKIP).has(k) && !(k in next)) delete r.node[k];
      Object.assign(r.node, next);
    } else if (!p && r) {
      // removed in the fork
      if (root) continue;
      const untouched = same(b.node, r.node); // the item and everything in it, as at the fork
      if (!untouched) {
        conflicts.push({ id, name: r.node.name, path: pathOf(R(), id), type: kindOf(r.node), reason: 'removed-there', fields: [] });
        if (!take(id)) continue;
      }
      removeFrom(value, id);
    } else if (p && !r && !root) {
      // removed here but changed in the fork
      if (same(content(b.node), content(p.node))) continue;
      conflicts.push({ id, name: p.node.name, path: pathOf(P, id), type: kindOf(p.node), reason: 'removed-here', fields: changedKeys(content(b.node), content(p.node)) });
      if (take(id)) insertLike(value, P, id);
    }
  }

  // 2. items added in the fork, in the fork's order (parents before children)
  for (const [id] of P) if (!B.has(id) && !R().has(id)) insertLike(value, P, id);

  // 3. moves to another folder, when the original didn't move the item itself
  for (const [id, p] of P) {
    const b = B.get(id);
    const r = R().get(id);
    if (!b || !r || p.root || b.parentId === p.parentId || r.parentId !== b.parentId) continue;
    if (!R().has(p.parentId)) continue;
    removeFrom(value, id);
    insertLike(value, P, id, r.node);
  }

  // 4. order inside each container: the fork's, when the original kept the base order
  for (const [id, p] of P) {
    const target = R().get(id);
    if (!target?.node.items || !B.has(id)) continue;
    const ids = (M, pid) => [...M.values()].filter((x) => x.parentId === pid).sort((a, b) => a.index - b.index).map((x) => x.node.id);
    const bo = ids(B, id);
    const po = ids(P, id);
    const co = target.node.items.map((x) => x.id);
    const inAll = (list) => list.filter((x) => bo.includes(x) && po.includes(x) && co.includes(x));
    if (same(inAll(po), inAll(bo)) || !same(inAll(co), inAll(bo))) continue;
    // put the common items in the fork's order, leaving the others where they are
    const wanted = inAll(po);
    let k = 0;
    target.node.items = target.node.items.map((x) => (wanted.includes(x.id) ? target.node.items.find((y) => y.id === wanted[k++]) : x));
  }
  return { value, changes, conflicts };
}

function removeFrom(root, id) {
  const visit = (node) => {
    const i = (node.items || []).findIndex((x) => x.id === id);
    if (i >= 0) return node.items.splice(i, 1)[0];
    for (const c of node.items || []) {
      const r = visit(c);
      if (r) return r;
    }
    return null;
  };
  return visit(root);
}
/** Inserts item `id` of the fork (or `node`) under the same parent as in the fork, after the same sibling. */
function insertLike(value, P, id, node) {
  const p = P.get(id);
  const Rm = flat(value);
  const parent = Rm.get(p.parentId)?.node || value;
  const item = node || clone(p.node);
  if (!node && item.items) item.items = []; // its children come in on their own, in order
  const siblings = [...P.values()].filter((x) => x.parentId === p.parentId && x.index < p.index).sort((a, b) => b.index - a.index);
  const after = siblings.find((s) => parent.items.some((x) => x.id === s.node.id));
  const at = after ? parent.items.findIndex((x) => x.id === after.node.id) + 1 : 0;
  parent.items.splice(at, 0, item);
}

/** How a fork's own changes compare with the original now: what proposing it would do. */
export function forkStatus(fork, original) {
  const proposed = toOriginalIds(fork);
  const base = fork.forkOf.base;
  const ours = diffCollections(base, proposed);
  const theirs = original ? diffCollections(base, original) : [];
  return { ours, theirs, behind: theirs.length > 0 };
}

/** The fork brought up to date with the original: the original's changes come in, the fork's stay. */
export function updateFork(fork, original, choices = {}) {
  const base = fork.forkOf.base;
  const m = mergeCollections(base, toOriginalIds(fork), original, choices);
  const { doc, ids } = toForkIds(m.value, fork);
  doc.forkOf = { ...fork.forkOf, ids, base: snapshot(original), updatedAt: Date.now() };
  return { fork: doc, changes: m.changes, conflicts: m.conflicts };
}

/** A new change request for a fork. */
export function newChangeRequest(fork, { title, description = '', author = null, workspaceId = null }) {
  const now = Date.now();
  return {
    id: uid(),
    type: 'review',
    target: fork.forkOf.collectionId,
    targetName: fork.forkOf.name,
    title: title || `Changes from ${fork.name}`,
    description,
    status: 'open',
    author,
    createdAt: now,
    updatedAt: now,
    source: { collectionId: fork.id, workspaceId, name: fork.name },
    base: fork.forkOf.base,
    proposed: toOriginalIds(fork),
    comments: [],
  };
}
