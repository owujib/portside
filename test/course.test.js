// The Pro Course (docs/PRO-COURSE.md) teaches with examples/pro-course.*: every script and test in it must run.
// Also covers the command-line runner with a collection file, an environment file and a data file.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 4300 + Math.floor(Math.random() * 400);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-course-'));
let server;

before(async () => {
  server = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT), DISPATCH_DATA: dataDir, DISPATCH_NO_DPAPI: '1' }, stdio: 'ignore' });
  for (let i = 0; i < 300; i++) {
    if (await fetch(`http://127.0.0.1:${PORT}/api/health`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
after(async () => {
  if (server && server.exitCode === null) await new Promise((r) => (server.once('exit', r), server.kill()));
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('the Pro Course collection passes from the command line, with its environment and data file', () => {
  const report = path.join(dataDir, 'report.json');
  const r = spawnSync(
    process.execPath,
    ['bin/cli.js', 'run', 'examples/pro-course.postman_collection.json', '-e', 'examples/pro-course.postman_environment.json', '-d', 'examples/pro-course-data.csv', '--env-var', `baseUrl=http://127.0.0.1:${PORT}`, '--reporter-json', report],
    { encoding: 'utf8', timeout: 120000 }
  );
  assert.equal(r.status, 0, r.stdout.slice(-3000) + r.stderr);
  const j = JSON.parse(fs.readFileSync(report, 'utf8'));
  const s = j.summary || j;
  assert.equal(s.iterations, 3);
  assert.ok(s.tests.passed >= 100, `tests passed: ${s.tests.passed}`);
  assert.equal(s.tests.failed, 0);
  assert.match(r.stdout, /job finished after 3 attempts/, 'setNextRequest loop ran');
  assert.match(r.stdout, /signature matches/, 'HMAC pre-request script ran');
});

test('a failure makes the command line exit with 1 (so a CI pipeline stops)', () => {
  // nothing listens on port 1: every request fails, and so must the run
  const r = spawnSync(process.execPath, ['bin/cli.js', 'run', 'examples/pro-course.postman_collection.json', '-e', 'examples/pro-course.postman_environment.json', '--folder', '01 Basics', '--env-var', 'baseUrl=http://127.0.0.1:1'], { encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 1, r.stdout.slice(-2000));
});
