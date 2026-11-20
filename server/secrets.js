// At-rest encryption for secrets (auth credentials, variables marked "secret").
// A random 256-bit data key encrypts values with AES-256-GCM. The data key itself is protected by
// Windows DPAPI (bound to the current Windows user) or, elsewhere, by a 0600 key file.
// Values in memory and over the loopback API stay plaintext; only what is written to disk is encrypted.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const PREFIX = 'enc:v1:';

function dpapi(op, b64) {
  const ps = `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String('${b64}'); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${op}($b,$null,'CurrentUser'))`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  if (r.status !== 0) throw new Error(`DPAPI ${op} failed: ${(r.stderr || r.error?.message || '').trim()}`);
  return r.stdout.trim();
}

/** Loads (or creates) the data key stored next to the database. */
export function loadKey(dir, { useDpapi = process.platform === 'win32' && !process.env.DISPATCH_NO_DPAPI } = {}) {
  if (process.env.DISPATCH_SECRET_KEY) return crypto.createHash('sha256').update(process.env.DISPATCH_SECRET_KEY).digest();
  const file = path.join(dir, 'secret.key');
  if (fs.existsSync(file)) {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Buffer.from(j.protection === 'dpapi' ? dpapi('Unprotect', j.key) : j.key, 'base64');
  }
  const key = crypto.randomBytes(32);
  let record;
  try {
    record = useDpapi ? { protection: 'dpapi', key: dpapi('Protect', key.toString('base64')) } : null;
  } catch (e) {
    console.warn(`${e.message}; falling back to a user-only key file`);
  }
  record ||= { protection: 'file', key: key.toString('base64') };
  fs.writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
  return key;
}

export class Cipher {
  constructor(key) {
    this.key = key;
  }
  encrypt(value) {
    if (value == null || value === '' || (typeof value === 'string' && value.startsWith(PREFIX))) return value;
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
    return PREFIX + Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
  }
  decrypt(value) {
    if (typeof value !== 'string' || !value.startsWith(PREFIX)) return value;
    try {
      const buf = Buffer.from(value.slice(PREFIX.length), 'base64');
      const d = crypto.createDecipheriv('aes-256-gcm', this.key, buf.subarray(0, 12));
      d.setAuthTag(buf.subarray(12, 28));
      return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'));
    } catch {
      return ''; // key lost or data tampered with: never return ciphertext as if it were the secret
    }
  }
}

// Field names inside an `auth` object that hold credentials.
export const SECRET_AUTH_FIELDS = new Set([
  'password', 'token', 'value', 'secret', 'privateKey', 'consumerSecret', 'tokenSecret', 'secretKey', 'sessionToken',
  'authKey', 'clientSecret', 'accessToken', 'refreshToken', 'idToken', 'passphrase', 'clientToken', 'accessKey',
]);
const VAR_LISTS = new Set(['values', 'variables']);

/** Secret fields inside an auth object, including nested ones (e.g. the OAuth 2.0 token list). */
function authSecrets(node, fn) {
  if (Array.isArray(node)) return node.map((x) => authSecrets(x, fn));
  if (!node || typeof node !== 'object') return node;
  const a = {};
  for (const [k, v] of Object.entries(node)) a[k] = SECRET_AUTH_FIELDS.has(k) && typeof v === 'string' ? fn(v) : authSecrets(v, fn);
  return a;
}

/** Returns a deep copy of `doc` with every secret field transformed by `fn` (encrypt or decrypt). */
export function mapSecrets(doc, fn) {
  const walk = (node, parentKey) => {
    if (Array.isArray(node)) {
      return node.map((x) => {
        if (VAR_LISTS.has(parentKey) && x && typeof x === 'object' && x.type === 'secret' && 'value' in x) {
          const o = { ...walk(x), value: fn(x.value) };
          if (x.initial !== undefined) o.initial = fn(x.initial); // initial values of secrets are secrets too
          return o;
        }
        return walk(x, parentKey);
      });
    }
    if (!node || typeof node !== 'object') return node;
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === 'auth' && v && typeof v === 'object' && !Array.isArray(v)) {
        out[k] = authSecrets(v, fn);
      } else out[k] = walk(v, k);
    }
    return out;
  };
  return walk(doc);
}
