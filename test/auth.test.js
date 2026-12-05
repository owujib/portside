// Auth signers checked against published test vectors, or recomputed from the documented algorithm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { md4, ntHash, ntowfv2, negotiateMessage, parseChallenge, authenticateMessage, verifyAuthenticate } from '../server/ntlm.js';
import { hawkHeader, edgeGridHeader, signAsap } from '../server/auth.js';
import { mapSecrets } from '../server/secrets.js';
import { exportPostmanCollection } from '../server/convert/postman.js';

test('MD4 and NTLMv2 keys match RFC 1320 and MS-NLMP 4.2.4 vectors', () => {
  assert.equal(md4('').toString('hex'), '31d6cfe0d16ae931b73c59d7e0c089c0');
  assert.equal(md4('abc').toString('hex'), 'a448017aaf21d8525fc10ae87aa6729d');
  assert.equal(md4('1234567890'.repeat(8)).toString('hex'), 'e33b4ddc9c38f2199c3e7b164fcc0536');
  assert.equal(ntHash('Password').toString('hex'), 'a4f49c406510bdcab6824ee7c30fd852');
  assert.equal(ntowfv2('Password', 'User', 'Domain').toString('hex'), '0c868a403bfd7a93a3001ef22ef02e3f');
});

test('NTLM messages: negotiate is well formed, authenticate proves the password', () => {
  const t1 = Buffer.from(negotiateMessage(), 'base64');
  assert.equal(t1.subarray(0, 8).toString('latin1'), 'NTLMSSP\0');
  assert.equal(t1.readUInt32LE(8), 1);
  // a type 2 message with no target info
  const b = Buffer.alloc(48);
  b.write('NTLMSSP\0', 0, 'latin1');
  b.writeUInt32LE(2, 8);
  b.writeUInt32LE(48, 16);
  b.writeUInt32LE(0x00008201, 20);
  Buffer.from('0123456789abcdef', 'hex').copy(b, 24);
  b.writeUInt32LE(48, 44);
  const ch = parseChallenge('NTLM ' + b.toString('base64'));
  assert.equal(ch.challenge.toString('hex'), '0123456789abcdef');
  const t3 = authenticateMessage(ch, { username: 'DOM\\bob', password: 'pw' });
  assert.deepEqual(verifyAuthenticate(t3, ch.challenge, 'pw'), { ok: true, user: 'bob', domain: 'DOM' });
  assert.equal(verifyAuthenticate(t3, ch.challenge, 'other').ok, false);
  assert.equal(parseChallenge('Negotiate abc'), null);
});

test('Hawk header matches the Hawk README example', () => {
  const h = hawkHeader(
    { authId: 'dh37fgj492je', authKey: 'werxhqb98rpaxn39848xrunpaw3489ruxnpa98w4rxn', timestamp: 1353832234, nonce: 'j4h3g2', extraData: 'some-app-ext-data' },
    { method: 'GET', url: 'http://example.com:8000/resource/1?b=1&a=2', headers: [] }
  );
  assert.match(h, /mac="6R4rV5iE\+NPoym\+WwjeHzjAGXUtLNIxmo1vpMofpLAE="/);
  assert.match(h, /^Hawk id="dh37fgj492je", ts="1353832234", nonce="j4h3g2"/);
});

test('Akamai EdgeGrid signature follows EG1-HMAC-SHA256', () => {
  const opts = { clientToken: 'ct', accessToken: 'at', clientSecret: 'cs', timestamp: '20260101T00:00:00+0000', nonce: 'n1', headersToSign: 'X-A' };
  const req = { method: 'POST', url: 'https://h.example/p?q=1', headers: [['X-A', '  a   b ']], body: Buffer.from('{}') };
  const authPart = 'EG1-HMAC-SHA256 client_token=ct;access_token=at;timestamp=20260101T00:00:00+0000;nonce=n1;';
  const contentHash = crypto.createHash('sha256').update('{}').digest('base64');
  const data = ['POST', 'https', 'h.example', '/p?q=1', 'x-a:a b', contentHash, authPart].join(String.fromCharCode(9));
  const key = crypto.createHmac('sha256', 'cs').update('20260101T00:00:00+0000').digest('base64');
  assert.equal(edgeGridHeader(opts, req), authPart + 'signature=' + crypto.createHmac('sha256', key).update(data).digest('base64'));
  // GET requests carry no content hash; default timestamp has the EdgeGrid format
  assert.match(edgeGridHeader({ ...opts, timestamp: undefined }, { ...req, method: 'GET' }), /timestamp=\d{8}T\d\d:\d\d:\d\d\+0000;/);
});

test('ASAP token is an RS256 JWT with the required claims', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwt = signAsap({ iss: 'svc-a', aud: 'svc-b', kid: 'svc-a/key1', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }), claims: '{"scope":"read"}' });
  const [h, p, sig] = jwt.split('.');
  assert.ok(crypto.verify('sha256', Buffer.from(h + '.' + p), publicKey, Buffer.from(sig, 'base64url')));
  const head = JSON.parse(Buffer.from(h, 'base64url'));
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.deepEqual([head.alg, head.kid], ['RS256', 'svc-a/key1']);
  assert.deepEqual([claims.iss, claims.sub, claims.aud, claims.exp - claims.iat, claims.scope], ['svc-a', 'svc-a', 'svc-b', 3600, 'read']);
  assert.ok(claims.jti);
  assert.throws(() => signAsap({ iss: 'x', aud: 'y' }), /Key ID/);
});

test('OAuth 2.0 token list is encrypted with other secrets and left out of exports', () => {
  const doc = { auth: { type: 'oauth2', accessToken: 'A', tokens: [{ id: 't', name: 'n', accessToken: 'LISTED', refreshToken: 'R' }] } };
  const enc = mapSecrets(doc, (v) => 'enc:' + v);
  assert.deepEqual([enc.auth.accessToken, enc.auth.tokens[0].accessToken, enc.auth.tokens[0].refreshToken, enc.auth.tokens[0].name], ['enc:A', 'enc:LISTED', 'enc:R', 'n']);
  const out = exportPostmanCollection({ id: 'c', name: 'C', items: [], variables: [], ...doc });
  const keys = out.auth.oauth2.map((x) => x.key);
  assert.ok(keys.includes('accessToken'));
  assert.ok(!keys.includes('tokens'));
});
