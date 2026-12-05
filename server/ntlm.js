// NTLM (NTLMv2) authentication: negotiate (type 1) -> challenge (type 2) -> authenticate (type 3).
// The handshake is bound to one TCP connection, so the executor sends all three legs through a
// keep-alive agent limited to a single socket.
// Node's OpenSSL 3 build has no MD4 (needed for the NT hash), so a small MD4 is included here.
import crypto from 'node:crypto';

// ---------------- MD4 (RFC 1320) ----------------
export function md4(input) {
  const msg = Buffer.from(input);
  const bitLen = msg.length * 8;
  const padLen = ((msg.length + 8) >> 6) * 64 + 64; // room for 0x80 + length
  const buf = Buffer.alloc(padLen);
  msg.copy(buf);
  buf[msg.length] = 0x80;
  buf.writeUInt32LE(bitLen >>> 0, padLen - 8);
  buf.writeUInt32LE(Math.floor(bitLen / 2 ** 32), padLen - 4);
  let a = 0x67452301, b = 0xefcdab89, c = 0x98badcfe, d = 0x10325476;
  const rotl = (x, n) => (x << n) | (x >>> (32 - n));
  const F = (x, y, z) => (x & y) | (~x & z);
  const G = (x, y, z) => (x & y) | (x & z) | (y & z);
  const H = (x, y, z) => x ^ y ^ z;
  const X = new Array(16);
  for (let off = 0; off < buf.length; off += 64) {
    for (let i = 0; i < 16; i++) X[i] = buf.readUInt32LE(off + i * 4);
    const [aa, bb, cc, dd] = [a, b, c, d];
    const r1 = (p, q, r, s, k, sh) => rotl((p + F(q, r, s) + X[k]) | 0, sh);
    const r2 = (p, q, r, s, k, sh) => rotl((p + G(q, r, s) + X[k] + 0x5a827999) | 0, sh);
    const r3 = (p, q, r, s, k, sh) => rotl((p + H(q, r, s) + X[k] + 0x6ed9eba1) | 0, sh);
    for (const k of [0, 4, 8, 12]) {
      a = r1(a, b, c, d, k, 3);
      d = r1(d, a, b, c, k + 1, 7);
      c = r1(c, d, a, b, k + 2, 11);
      b = r1(b, c, d, a, k + 3, 19);
    }
    for (const k of [0, 1, 2, 3]) {
      a = r2(a, b, c, d, k, 3);
      d = r2(d, a, b, c, k + 4, 5);
      c = r2(c, d, a, b, k + 8, 9);
      b = r2(b, c, d, a, k + 12, 13);
    }
    for (const k of [0, 2, 1, 3]) {
      a = r3(a, b, c, d, k, 3);
      d = r3(d, a, b, c, k + 8, 9);
      c = r3(c, d, a, b, k + 4, 11);
      b = r3(b, c, d, a, k + 12, 15);
    }
    a = (a + aa) | 0;
    b = (b + bb) | 0;
    c = (c + cc) | 0;
    d = (d + dd) | 0;
  }
  const out = Buffer.alloc(16);
  [a, b, c, d].forEach((v, i) => out.writeInt32LE(v, i * 4));
  return out;
}

// ---------------- messages ----------------
const SIG = Buffer.from('NTLMSSP\0', 'latin1');
const FLAGS = {
  UNICODE: 0x00000001,
  REQUEST_TARGET: 0x00000004,
  NTLM: 0x00000200,
  ALWAYS_SIGN: 0x00008000,
  EXTENDED_SESSIONSECURITY: 0x00080000,
  TARGET_INFO: 0x00800000,
  VERSION: 0x02000000,
  KEY_128: 0x20000000,
  KEY_56: 0x80000000,
};
const NEGOTIATE_FLAGS = FLAGS.UNICODE | FLAGS.REQUEST_TARGET | FLAGS.NTLM | FLAGS.ALWAYS_SIGN | FLAGS.EXTENDED_SESSIONSECURITY | FLAGS.TARGET_INFO | FLAGS.KEY_128 | FLAGS.KEY_56;
const utf16 = (s) => Buffer.from(String(s ?? ''), 'utf16le');

/** Type 1 message (base64). */
export function negotiateMessage() {
  const b = Buffer.alloc(32);
  SIG.copy(b, 0);
  b.writeUInt32LE(1, 8);
  b.writeUInt32LE(NEGOTIATE_FLAGS >>> 0, 12);
  // empty domain / workstation security buffers (offset 32)
  b.writeUInt32LE(32, 20);
  b.writeUInt32LE(32, 28);
  return b.toString('base64');
}

/** Parses a type 2 message from a WWW-Authenticate value ("NTLM <base64>"). */
export function parseChallenge(header) {
  const m = /NTLM\s+([A-Za-z0-9+/=]+)/i.exec(header || '');
  if (!m) return null;
  const b = Buffer.from(m[1], 'base64');
  if (b.length < 32 || !b.subarray(0, 8).equals(SIG) || b.readUInt32LE(8) !== 2) return null;
  const flags = b.readUInt32LE(20);
  const challenge = b.subarray(24, 32);
  let targetInfo = Buffer.alloc(0);
  if (b.length >= 48) {
    const len = b.readUInt16LE(40);
    const off = b.readUInt32LE(44);
    if (off + len <= b.length) targetInfo = b.subarray(off, off + len);
  }
  const tnLen = b.readUInt16LE(12);
  const tnOff = b.readUInt32LE(16);
  const targetName = tnOff + tnLen <= b.length ? b.subarray(tnOff, tnOff + tnLen).toString(flags & FLAGS.UNICODE ? 'utf16le' : 'latin1') : '';
  return { flags, challenge, targetInfo, targetName };
}

const hmac = (key, ...data) => {
  const h = crypto.createHmac('md5', key);
  for (const d of data) h.update(d);
  return h.digest();
};
export const ntHash = (password) => md4(utf16(password));
export const ntowfv2 = (password, user, domain) => hmac(ntHash(password), utf16(String(user ?? '').toUpperCase() + String(domain ?? '')));

/** FILETIME (100ns ticks since 1601) as 8 bytes LE. */
function filetime(ms = Date.now()) {
  const t = BigInt(ms) * 10000n + 116444736000000000n;
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(t);
  return b;
}

/**
 * Type 3 message (base64) answering `challenge` with NTLMv2.
 * opts: { username, password, domain, workstation, clientChallenge?, timestamp? } (last two for tests)
 */
export function authenticateMessage(challenge, opts) {
  let { username = '', domain = '' } = opts;
  if (!domain && username.includes('\\')) [domain, username] = username.split('\\', 2);
  else if (!domain && username.includes('@')) [username, domain] = username.split('@', 2);
  const workstation = opts.workstation || '';
  const clientChallenge = opts.clientChallenge || crypto.randomBytes(8);
  const key = ntowfv2(opts.password, username, domain);
  const blob = Buffer.concat([Buffer.from([1, 1, 0, 0]), Buffer.alloc(4), opts.timestamp || filetime(), clientChallenge, Buffer.alloc(4), challenge.targetInfo, Buffer.alloc(4)]);
  const ntProof = hmac(key, challenge.challenge, blob);
  const ntResponse = Buffer.concat([ntProof, blob]);
  const lmResponse = Buffer.concat([hmac(key, challenge.challenge, clientChallenge), clientChallenge]);

  const fields = [lmResponse, ntResponse, utf16(domain), utf16(username), utf16(workstation), Buffer.alloc(0)];
  const headerLen = 64;
  const header = Buffer.alloc(headerLen);
  SIG.copy(header, 0);
  header.writeUInt32LE(3, 8);
  // order in the header: LM(12) NT(20) Domain(28) User(36) Workstation(44) SessionKey(52)
  let offset = headerLen;
  fields.forEach((f, i) => {
    const pos = 12 + i * 8;
    header.writeUInt16LE(f.length, pos);
    header.writeUInt16LE(f.length, pos + 2);
    header.writeUInt32LE(offset, pos + 4);
    offset += f.length;
  });
  header.writeUInt32LE((NEGOTIATE_FLAGS & challenge.flags) >>> 0 || NEGOTIATE_FLAGS >>> 0, 60);
  return Buffer.concat([header, ...fields]).toString('base64');
}

/** Server-side check used by tests: does the type 3 message prove knowledge of `password`? */
export function verifyAuthenticate(type3b64, serverChallenge, password) {
  const b = Buffer.from(type3b64, 'base64');
  const field = (pos) => b.subarray(b.readUInt32LE(pos + 4), b.readUInt32LE(pos + 4) + b.readUInt16LE(pos));
  const nt = field(20);
  const domain = field(28).toString('utf16le');
  const user = field(36).toString('utf16le');
  const key = ntowfv2(password, user, domain);
  const proof = hmac(key, serverChallenge, nt.subarray(16));
  return { ok: proof.equals(nt.subarray(0, 16)), user, domain };
}
