// Code snippets are executed for real (where the shell exists) against a local echo server, with a body
// full of characters shells like to interpret: $, quotes, %, backslashes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { generate, generators } from '../shared/codegen.js';

const exec = promisify(execFile);
const body = `{"price":"$5 and $env:PATH","q":"it's \\"quoted\\"","pct":"100%","back":"C:\\\\dir\\\\"}`;
const headerValue = `a$b 'single' "double" 50%`;

async function withEcho(fn) {
  const srv = http.createServer((q, s) => {
    let b = '';
    q.on('data', (c) => (b += c));
    q.on('end', () => s.end(JSON.stringify({ m: q.method, h: q.headers['x-t'], url: q.url, body: b })));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${srv.address().port}/p?a=1&b=$x`;
    return await fn({ method: 'POST', url, headers: [{ key: 'X-T', value: headerValue }, { key: 'Content-Type', value: 'application/json' }], body: { mode: 'raw', rawLang: 'json', raw: body } });
  } finally {
    srv.close();
  }
}
const expectEcho = (out) => {
  const j = JSON.parse(out.trim());
  assert.deepEqual(j, { m: 'POST', h: headerValue, url: '/p?a=1&b=$x', body });
};
const has = async (cmd, args) => exec(cmd, args, { timeout: 15000 }).then(() => true, () => false);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-codegen-'));

test('every generator produces output for every body mode', () => {
  const bodies = [{ mode: 'none' }, { mode: 'raw', rawLang: 'json', raw: '{"a":1}' }, { mode: 'urlencoded', urlencoded: [{ key: 'a', value: 'b c' }] }, { mode: 'formdata', formdata: [{ key: 'f', type: 'file', fileName: 'x.png' }, { key: 't', value: 'v', type: 'text' }] }];
  for (const g of generators) for (const b of bodies) assert.ok(generate(g.id, { method: 'POST', url: 'https://x.test/a', headers: [{ key: 'A', value: 'b' }], body: b }).length > 10, g.id);
});

test('PowerShell snippet uses literal strings ($ is not expanded) and runs', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  await withEcho(async (req) => {
    const code = generate('powershell', req);
    assert.ok(!/\$headers\.Add\("/.test(code), 'no double-quoted (expanding) strings');
    const f = path.join(dir, 's.ps1');
    fs.writeFileSync(f, '\ufeff' + code.replace('ConvertTo-Json -Depth 10', 'ConvertTo-Json -Compress -Depth 10'), 'utf8');
    expectEcho((await exec('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { timeout: 30000 })).stdout);
  });
});

test('cURL for Windows cmd runs as typed at a cmd prompt', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  await withEcho(async (req) => {
    const code = generate('curl-cmd', req);
    assert.match(code, / \^\n/);
    const oneLine = code.replace(/ \^\n\s*/g, ' ') + ' --silent';
    expectEcho((await exec('cmd.exe', ['/d', '/s', '/c', '"' + oneLine + '"'], { timeout: 30000, windowsVerbatimArguments: true })).stdout);
  });
});

test('cURL (bash) runs in a POSIX shell', async (t) => {
  if (!(await has('bash', ['-c', 'curl --version']))) return t.skip('bash with curl not available');
  await withEcho(async (req) => {
    const f = path.join(dir, 's.sh');
    fs.writeFileSync(f, generate('curl', req) + ' --silent\n');
    expectEcho((await exec('bash', [f], { timeout: 30000 })).stdout);
  });
});
