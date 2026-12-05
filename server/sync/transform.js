// What a document looks like when it leaves this computer for a sync server, and how a synced copy is
// turned back into a local document.
//
// Rules (see docs/SYNC.md):
// - Secret values never leave in clear text. Auth credentials and variables of type "secret" are sent
//   empty, or - only when the user turned on "Share secrets" and entered a passphrase for that workspace -
//   encrypted end to end with a key derived from that passphrase. The server never sees the passphrase.
// - OAuth 2.0 token lists are never synced.
// - Variables sync their INITIAL value; CURRENT values stay on this computer (as in Postman).
// - Applying a synced copy keeps this computer's secrets and its modified current values.
import crypto from 'node:crypto';
import { SECRET_AUTH_FIELDS } from '../secrets.js';
import { initialOf, isModified } from '../../shared/variables.js';

export const E2E = 'e2e:v1:';
const VAR_LISTS = new Set(['values', 'variables']);
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const isVar = (v) => isObj(v) && 'key' in v && ('value' in v || 'initial' in v);

/** JSON with sorted keys: equal documents give equal strings. */
export function stable(v) {
  if (v === undefined) return 'undefined';
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (isObj(v)) return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
export const same = (a, b) => stable(a ?? null) === stable(b ?? null);

/** Key for end-to-end encrypted secrets, from the workspace passphrase (bound to the remote workspace id). */
export function e2eKey(passphrase, remoteId) {
  return crypto.scryptSync(String(passphrase), 'dispatch-sync-e2e:' + remoteId /* fixed salt from before the rename: changing it would make existing encrypted shares unreadable */, 32, { N: 16384, r: 8, p: 1 });
}
/** Deterministic (synthetic IV) so an unchanged secret gives the same ciphertext and is not re-pushed. */
export function seal(key, plain) {
  const pt = Buffer.from(JSON.stringify(plain), 'utf8');
  const iv = crypto.createHmac('sha256', key).update(pt).digest().subarray(0, 12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(pt), c.final()]);
  return E2E + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}
/** null when it cannot be opened (no key or a different passphrase). */
export function unseal(key, text) {
  if (!key || typeof text !== 'string' || !text.startsWith(E2E)) return null;
  try {
    const b = Buffer.from(text.slice(E2E.length), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
  } catch {
    return null;
  }
}

/** The element of `arr` that corresponds to `item` (same id, else same key, else same position). */
function counterpart(arr, item, i) {
  if (!Array.isArray(arr)) return undefined;
  if (isObj(item) && item.id != null) return arr.find((x) => isObj(x) && x.id === item.id);
  if (isObj(item) && item.key != null && !('id' in item)) return arr.find((x) => isObj(x) && x.key === item.key);
  return arr[i];
}

/**
 * Synced form of a local document.
 * opts.key     end-to-end key, or null (secrets are then sent empty)
 * opts.prev    the last synced copy; a shared encrypted secret that this computer cannot open is passed
 *              through unchanged instead of being wiped or overwritten
 * opts.stats   counts { secretsKept, secretsShared, keyMismatch }
 */
export function toSynced(doc, { key = null, prev, stats = {} } = {}) {
  const shared = (p) => typeof p === 'string' && p.startsWith(E2E);
  const secret = (plain, p) => {
    if (plain == null || plain === '') return shared(p) ? p : ''; // an empty local value never wipes a shared one
    if (key) {
      if (typeof p === 'string' && p.startsWith(E2E) && unseal(key, p) === null) {
        stats.keyMismatch = (stats.keyMismatch || 0) + 1; // someone else's passphrase: never overwrite it
        return p;
      }
      stats.secretsShared = (stats.secretsShared || 0) + 1;
      return seal(key, plain);
    }
    stats.secretsKept = (stats.secretsKept || 0) + 1;
    return typeof p === 'string' && p.startsWith(E2E) ? p : '';
  };
  const variable = (v, p) => {
    const { value, initial, ...rest } = v;
    const init = initialOf(v);
    return { ...walk(rest, p), initial: v.type === 'secret' ? secret(init, p?.initial) : (init ?? '') };
  };
  const walk = (node, p, parentKey, inAuth) => {
    if (Array.isArray(node)) {
      return node.map((x, i) => {
        const cp = counterpart(p, x, i);
        return VAR_LISTS.has(parentKey) && !inAuth && isVar(x) ? variable(x, cp) : walk(x, cp, parentKey, inAuth);
      });
    }
    if (!isObj(node)) return node;
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      const pv = isObj(p) ? p[k] : undefined;
      if (inAuth && k === 'tokens') continue; // OAuth 2.0 tokens stay on this computer
      if (inAuth && SECRET_AUTH_FIELDS.has(k) && typeof v === 'string') out[k] = secret(v, pv);
      else if (k === 'auth' && !inAuth && isObj(v)) out[k] = walk(v, pv, k, true);
      else out[k] = walk(v, pv, k, inAuth);
    }
    return out;
  };
  return walk(doc, prev);
}

/** Local document from a synced copy, keeping this computer's secrets, current values and OAuth tokens. */
export function fromSynced(synced, local, { key = null } = {}) {
  const secret = (s, localVal) => {
    if (typeof s === 'string' && s.startsWith(E2E)) return unseal(key, s) ?? localVal ?? '';
    if (s === '' || s == null) return localVal ?? '';
    return s;
  };
  const variable = (sv, lv) => {
    const { initial, ...rest } = sv;
    const init = rest.type === 'secret' ? secret(initial, lv ? initialOf(lv) : undefined) : (initial ?? '');
    return { ...walk(rest, lv), value: lv && isModified(lv) ? lv.value : init, initial: init };
  };
  const walk = (node, l, parentKey, inAuth) => {
    if (Array.isArray(node)) {
      return node.map((x, i) => {
        const cp = counterpart(l, x, i);
        return VAR_LISTS.has(parentKey) && !inAuth && isObj(x) && 'key' in x && 'initial' in x ? variable(x, cp) : walk(x, cp, parentKey, inAuth);
      });
    }
    if (!isObj(node)) return node;
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      const lv = isObj(l) ? l[k] : undefined;
      if (inAuth && SECRET_AUTH_FIELDS.has(k) && typeof v === 'string') out[k] = secret(v, typeof lv === 'string' ? lv : undefined);
      else if (k === 'auth' && !inAuth && isObj(v)) {
        out[k] = walk(v, lv, k, true);
        if (isObj(lv) && lv.tokens && lv.type === v.type) out[k].tokens = lv.tokens;
      } else out[k] = walk(v, lv, k, inAuth);
    }
    return out;
  };
  return walk(synced, local);
}
