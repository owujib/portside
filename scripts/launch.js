#!/usr/bin/env node
// One-command launcher: install deps if needed, build the UI if missing or stale,
// start the server and open the browser.   Usage: node scripts/launch.js [--no-open]
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 4000;
const HOST = process.env.HOST || '127.0.0.1';
const url = `http://${HOST === '0.0.0.0' ? 'localhost' : HOST === '127.0.0.1' ? 'localhost' : HOST}:${PORT}`;
const npm = 'npm'; // run through the shell on Windows (npm is a .cmd there)
const log = (m) => console.log(`\x1b[38;5;209m▸\x1b[0m ${m}`);

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Dispatch needs Node.js 22.13 or newer (you have ${process.versions.node}). Get it from https://nodejs.org`);
  process.exit(1);
}

function run(args, what) {
  log(what);
  const r = spawnSync(npm, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) {
    console.error(`\n${what} failed (exit ${r.status}).`);
    process.exit(r.status || 1);
  }
}

function newestMtime(dir) {
  let newest = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    newest = Math.max(newest, e.isDirectory() ? newestMtime(p) : fs.statSync(p).mtimeMs);
  }
  return newest;
}

// 1. dependencies
const lock = path.join(root, 'package-lock.json');
const marker = path.join(root, 'node_modules', '.package-lock.json');
if (!fs.existsSync(marker) || (fs.existsSync(lock) && fs.statSync(lock).mtimeMs > fs.statSync(marker).mtimeMs + 1000)) {
  run(['install', '--no-audit', '--no-fund'], 'Installing dependencies (first launch only)…');
}

// 2. UI build
const distIndex = path.join(root, 'client', 'dist', 'index.html');
const srcNewest = Math.max(newestMtime(path.join(root, 'client', 'src')), newestMtime(path.join(root, 'shared')), fs.statSync(path.join(root, 'client', 'index.html')).mtimeMs);
if (!fs.existsSync(distIndex) || fs.statSync(distIndex).mtimeMs < srcNewest) {
  run(['run', 'build', '--silent'], fs.existsSync(distIndex) ? 'UI changed, rebuilding…' : 'Building the UI (first launch only)…');
}

// 3. port check
const portFree = () =>
  new Promise((resolve) => {
    const s = net.createServer().once('error', () => resolve(false)).once('listening', () => s.close(() => resolve(true)));
    s.listen(PORT, HOST);
  });

function openBrowser() {
  if (process.argv.includes('--no-open') || process.env.DISPATCH_NO_OPEN) return;
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).unref();
  } catch {}
}

if (!(await portFree())) {
  let isDispatch = false;
  try {
    isDispatch = (await (await fetch(`${url}/api/health`)).json()).ok === true;
  } catch {}
  console.error(
    isDispatch
      ? `\nDispatch is already running on ${url}.\nIf it is an older version, stop it (close its window or press Ctrl+C there) and launch again.\nOr run on another port:  set PORT=4001 && start.cmd   (PowerShell: $env:PORT=4001; .\\start.cmd)`
      : `\nPort ${PORT} is used by another program. Start Dispatch on another port, e.g.\n  PowerShell:  $env:PORT=4001; .\\start.cmd\n  cmd:         set PORT=4001 && start.cmd`
  );
  if (isDispatch) openBrowser();
  process.exit(1);
}

// 4. start
log(`Starting Dispatch on ${url}  (Ctrl+C to stop)`);
const server = spawn(process.execPath, [path.join(root, 'server', 'index.js')], { cwd: root, stdio: 'inherit', env: process.env });
let opened = false;
for (let i = 0; i < 50 && !opened; i++) {
  await new Promise((r) => setTimeout(r, 200));
  try {
    if ((await fetch(`${url}/api/health`)).ok) {
      opened = true;
      openBrowser();
    }
  } catch {}
}
const stop = () => server.kill();
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
server.on('exit', (code) => process.exit(code ?? 0));
