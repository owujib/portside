// Entry point of Dispatch.exe (Node single executable).
// Starts the embedded server on a free local port and opens it in a chromeless app window
// (Microsoft Edge / Chrome "--app" mode). Closing the window shuts Dispatch down.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';

const VERSION = process.env.DISPATCH_VERSION_INFO || '0.0.0';
const isWin = process.platform === 'win32';
const exeDir = path.dirname(process.execPath);
const local = process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
const roaming = process.env.APPDATA || path.join(os.homedir(), '.config');
const appHome = path.join(local, 'Dispatch');
fs.mkdirSync(path.join(appHome, 'logs'), { recursive: true });

// ---------- logging (the exe has no console window) ----------
const logFile = path.join(appHome, 'logs', 'dispatch.log');
try {
  if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2_000_000) fs.renameSync(logFile, logFile + '.old');
} catch {}
const write = (s) => {
  try {
    fs.appendFileSync(logFile, s);
  } catch {}
};
for (const stream of [process.stdout, process.stderr]) stream.write = (chunk, enc, cb) => (write(String(chunk)), typeof enc === 'function' ? enc() : cb?.(), true);
const fmt = (a) => a.map((x) => (typeof x === 'string' ? x : x instanceof Error ? x.stack : JSON.stringify(x))).join(' ');
for (const level of ['log', 'info', 'warn', 'error']) console[level] = (...a) => write(`[${new Date().toISOString()}] ${level}: ${fmt(a)}\n`);

function fatal(message) {
  console.error(message);
  if (isWin) {
    const ps = `Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show(${JSON.stringify(message + `\n\nLog: ${logFile}`)}, 'Dispatch', 'OK', 'Error') | Out-Null`;
    spawnSync('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { stdio: 'ignore', windowsHide: true });
  }
  process.exit(1);
}
process.on('uncaughtException', (e) => fatal(`Dispatch hit an unexpected error:\n${e.stack || e}`));

// ---------- data location ----------
// Portable mode: if a "Dispatch Data" folder sits next to the exe, keep everything there.
function dataDir() {
  if (process.env.DISPATCH_DATA) return process.env.DISPATCH_DATA;
  const portable = path.join(exeDir, 'Dispatch Data');
  if (fs.existsSync(portable)) return portable;
  return path.join(roaming, 'Dispatch', 'data');
}

// ---------- embedded UI ----------
function uiDir() {
  let sea = null;
  try {
    sea = require('node:sea');
  } catch {}
  if (!sea?.isSea?.()) return process.env.DISPATCH_DIST || path.resolve(exeDir, 'client', 'dist'); // dev: `node build/exe/app.cjs`
  const manifest = JSON.parse(sea.getAsset('ui-manifest.json', 'utf8'));
  const dir = path.join(appHome, 'ui', manifest.hash);
  if (!fs.existsSync(path.join(dir, '.complete'))) {
    fs.rmSync(dir, { recursive: true, force: true });
    for (const rel of manifest.files) {
      const target = path.join(dir, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, Buffer.from(sea.getAsset('ui/' + rel)));
    }
    fs.writeFileSync(path.join(dir, '.complete'), VERSION);
    // remove UI folders from older versions
    for (const old of fs.readdirSync(path.join(appHome, 'ui'))) if (old !== manifest.hash) fs.rmSync(path.join(appHome, 'ui', old), { recursive: true, force: true });
  }
  return dir;
}

// ---------- app window ----------
function findBrowser() {
  const pf = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const candidates = isWin
    ? [
        ...pf.map((p) => path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
        ...pf.map((p) => path.join(p, 'Google', 'Chrome', 'Application', 'chrome.exe')),
        ...pf.map((p) => path.join(p, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')),
      ]
    : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/microsoft-edge'];
  return candidates.find((c) => fs.existsSync(c)) || null;
}

function openWindow(url) {
  const browser = findBrowser();
  if (!browser) {
    // fallback: default browser; Dispatch keeps running until logoff
    spawn(isWin ? 'cmd' : 'xdg-open', isWin ? ['/c', 'start', '', url] : [url], { stdio: 'ignore', detached: true, windowsHide: true }).unref();
    return null;
  }
  const profile = path.join(appHome, 'window-profile');
  const args = [
    `--app=${url}`,
    `--user-data-dir=${profile}`,
    '--window-size=1440,900',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate,msEdgeSidebarV2,msHubApps,msUndersideButton',
    '--disable-sync',
  ];
  return spawn(browser, args, { stdio: 'ignore', windowsHide: false });
}

const appUrl = (port, token) => `http://127.0.0.1:${port}/?dispatch_token=${token}`;

// ---------- single instance ----------
const lockFile = path.join(appHome, 'instance.json');
async function existingInstance() {
  try {
    const { port, pid, token } = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    process.kill(pid, 0); // throws if not running
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (r.ok) return { port, token };
  } catch {}
  return null;
}

async function main() {
  const running = await existingInstance();
  if (running) {
    openWindow(appUrl(running.port, running.token));
    return setTimeout(() => process.exit(0), 1500);
  }

  // fresh session token for this launch: only the app window (which receives it) can use the local API
  const token = crypto.randomBytes(24).toString('base64url');
  process.env.DISPATCH_TOKEN = token;
  process.env.DISPATCH_EMBEDDED = '1';
  process.env.PORT = '0';
  process.env.HOST = '127.0.0.1';
  process.env.DISPATCH_DATA = dataDir();
  fs.mkdirSync(process.env.DISPATCH_DATA, { recursive: true });
  process.env.DISPATCH_DIST = uiDir();

  const server = await import('../server/index.js');
  let port;
  try {
    port = await server.ready;
  } catch (e) {
    fatal(`Dispatch could not start its local server:\n${e.message}`);
  }
  fs.writeFileSync(lockFile, JSON.stringify({ port, pid: process.pid, token, version: VERSION, data: process.env.DISPATCH_DATA }), { mode: 0o600 });
  console.log(`Dispatch ${VERSION} ready on port ${port}; data in ${process.env.DISPATCH_DATA}`);

  const quit = async () => {
    try {
      const cur = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      if (cur.pid === process.pid) fs.rmSync(lockFile, { force: true });
    } catch {}
    await Promise.race([server.shutdown(), new Promise((r) => setTimeout(r, 1500))]);
    process.exit(0);
  };
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);

  const win = openWindow(appUrl(port, token));
  if (win) {
    const started = Date.now();
    win.on('exit', () => {
      // If the window process exits instantly, the browser handed off to an already-open
      // window profile; keep serving and watch for the profile to close instead.
      if (Date.now() - started < 3000) return watchProfile(quit);
      quit();
    });
    win.on('error', (e) => fatal(`Could not open the Dispatch window:\n${e.message}`));
  }
}

// When the app window is owned by an earlier browser process, poll for it to go away.
function watchProfile(quit) {
  const lock = path.join(appHome, 'window-profile', 'lockfile');
  const timer = setInterval(() => {
    let inUse = false;
    try {
      const fd = fs.openSync(lock, 'r+'); // Chromium holds this file open while the profile is in use
      fs.closeSync(fd);
      try {
        fs.rmSync(lock);
      } catch {
        inUse = true;
      }
    } catch (e) {
      inUse = e.code === 'EBUSY' || e.code === 'EPERM';
    }
    if (!inUse) {
      clearInterval(timer);
      quit();
    }
  }, 3000);
}

main().catch((e) => fatal(`Dispatch failed to start:\n${e.stack || e.message}`));
