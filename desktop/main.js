// Entry point of Portside.exe (Node single executable).
// Starts the embedded server on a free local port and opens it in a chromeless app window
// (Microsoft Edge / Chrome "--app" mode). Closing the window shuts Portside down.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';

const VERSION = process.env.PORTSIDE_VERSION_INFO || '0.0.0';
/* global __BRAND__ */ // from branding.json, set by scripts/build-exe.js
const BRAND = typeof __BRAND__ !== 'undefined' ? __BRAND__ : { productName: 'Portside', appFolderName: 'Portside' };
const isWin = process.platform === 'win32';
const exeDir = path.dirname(process.execPath);
const isMac = process.platform === 'darwin';
// app files (logs, UI cache, window profile) and user data, in each OS's usual place
const local = process.env.LOCALAPPDATA || (isMac ? path.join(os.homedir(), 'Library', 'Caches') : process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'));
const roaming = process.env.APPDATA || (isMac ? path.join(os.homedir(), 'Library', 'Application Support') : process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'));
// Before 2.4 the app was called Dispatch: move its folders to the new name once. If a folder can't be moved
// (an old copy of the app still has it open), keep using it where it is, so no data seems to disappear.
function appFolder(base) {
  const folder = path.join(base, BRAND.appFolderName);
  const old = path.join(base, 'Dispatch');
  if (old === folder || fs.existsSync(folder) || !fs.existsSync(old)) return folder;
  try {
    fs.renameSync(old, folder);
    return folder;
  } catch {
    return old;
  }
}
const appHome = appFolder(local);
const userHome = appFolder(roaming);
fs.mkdirSync(path.join(appHome, 'logs'), { recursive: true });

// ---------- logging (the exe has no console window) ----------
const logFile = path.join(appHome, 'logs', 'portside.log');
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
    const ps = `Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show(${JSON.stringify(message + `\n\nLog: ${logFile}`)}, ${JSON.stringify(BRAND.productName)}, 'OK', 'Error') | Out-Null`;
    spawnSync('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { stdio: 'ignore', windowsHide: true });
  } else if (isMac) {
    spawnSync('osascript', ['-e', `display alert ${JSON.stringify(BRAND.productName)} message ${JSON.stringify(message + `\n\nLog: ${logFile}`)} as critical`], { stdio: 'ignore' });
  } else {
    // zenity is on most GNOME/KDE desktops; if missing, the message is still in the log (and stderr)
    spawnSync('zenity', ['--error', `--title=${BRAND.productName}`, `--text=${message}\n\nLog: ${logFile}`], { stdio: 'ignore' });
  }
  process.exit(1);
}
process.on('uncaughtException', (e) => fatal(`${BRAND.productName} hit an unexpected error:\n${e.stack || e}`));

// ---------- data location ----------
// Portable mode: if a "Portside Data" folder sits next to the exe, keep everything there.
function dataDir() {
  if (process.env.PORTSIDE_DATA) return process.env.PORTSIDE_DATA;
  const portable = path.join(exeDir, `${BRAND.productName} Data`);
  if (fs.existsSync(portable)) return portable;
  const oldPortable = path.join(exeDir, 'Dispatch Data'); // portable folder from before the rename
  if (fs.existsSync(oldPortable)) return oldPortable;
  return path.join(userHome, 'data');
}

// ---------- embedded UI ----------
function uiDir() {
  let sea = null;
  try {
    sea = require('node:sea');
  } catch {}
  if (!sea?.isSea?.()) return process.env.PORTSIDE_DIST || path.resolve(exeDir, 'client', 'dist'); // dev: `node build/exe/app.cjs`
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
  if (process.env.PORTSIDE_BROWSER) return process.env.PORTSIDE_BROWSER; // any Chromium-based browser
  const mac = (app, bin) => [`/Applications/${app}.app/Contents/MacOS/${bin}`, path.join(os.homedir(), 'Applications', `${app}.app`, 'Contents', 'MacOS', bin)];
  const linux = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser', 'brave', 'vivaldi'].flatMap((b) => ['/usr/bin/' + b, '/usr/local/bin/' + b, '/snap/bin/' + b]);
  const candidates = isWin
    ? [
        ...pf.map((p) => path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
        ...pf.map((p) => path.join(p, 'Google', 'Chrome', 'Application', 'chrome.exe')),
        ...pf.map((p) => path.join(p, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')),
      ]
    : isMac
      ? [...mac('Google Chrome', 'Google Chrome'), ...mac('Microsoft Edge', 'Microsoft Edge'), ...mac('Brave Browser', 'Brave Browser'), ...mac('Chromium', 'Chromium'), ...mac('Vivaldi', 'Vivaldi')]
      : linux;
  return candidates.find((c) => fs.existsSync(c)) || null;
}

function openWindow(url) {
  const browser = findBrowser();
  if (!browser) {
    // fallback: default browser; Portside keeps running until logoff
    const [cmd, args] = isWin ? ['cmd', ['/c', 'start', '', url]] : isMac ? ['open', [url]] : ['xdg-open', [url]];
    console.log(`No Chromium-based browser found; open ${url} in any browser (or set PORTSIDE_BROWSER to a Chrome/Edge/Brave binary).`);
    spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true })
      .on('error', () => {}) // no opener installed: the URL above is in the log
      .unref();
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

const appUrl = (port, token) => `http://127.0.0.1:${port}/?portside_token=${token}`;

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
  process.env.PORTSIDE_TOKEN = token;
  process.env.PORTSIDE_EMBEDDED = '1';
  // reuse the previous port when it is free: the page origin (and its browser storage) then stays the same
  const portFile = path.join(appHome, 'last-port');
  let lastPort = 0;
  try {
    lastPort = Number(fs.readFileSync(portFile, 'utf8')) || 0;
  } catch {}
  process.env.PORT = lastPort >= 1024 && lastPort < 65536 ? String(lastPort) : '0';
  process.env.PORTSIDE_PORT_FALLBACK = '1';
  process.env.HOST = '127.0.0.1';
  process.env.PORTSIDE_DATA = dataDir();
  // organization defaults shipped next to the exe (server/org-defaults.js)
  const orgFile = [path.join(exeDir, 'portside-defaults.json'), path.join(exeDir, 'dispatch-defaults.json')].find((f) => fs.existsSync(f)) || '';
  if (!process.env.PORTSIDE_DEFAULTS && fs.existsSync(orgFile)) process.env.PORTSIDE_DEFAULTS = orgFile;
  fs.mkdirSync(process.env.PORTSIDE_DATA, { recursive: true });
  process.env.PORTSIDE_DIST = uiDir();

  // hooks for the app menu (server/index.js: /api/app): open the logs folder, Quit
  const hooks = { logsDir: path.dirname(logFile), quit: null };
  globalThis.__portsideApp = hooks;
  let win = null;

  const server = await import('../server/index.js');
  let port;
  try {
    port = await server.ready;
  } catch (e) {
    fatal(`${BRAND.productName} could not start its local server:\n${e.message}`);
  }
  fs.writeFileSync(lockFile, JSON.stringify({ port, pid: process.pid, token, version: VERSION, data: process.env.PORTSIDE_DATA }), { mode: 0o600 });
  try {
    fs.writeFileSync(portFile, String(port));
  } catch {}
  console.log(`${BRAND.productName} ${VERSION} ready on port ${port}; data in ${process.env.PORTSIDE_DATA}`);

  let quitting = false;
  const quit = async () => {
    if (quitting) return;
    quitting = true;
    try {
      const cur = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      if (cur.pid === process.pid) fs.rmSync(lockFile, { force: true });
    } catch {}
    await Promise.race([server.shutdown(), new Promise((r) => setTimeout(r, 1500))]);
    process.exit(0);
  };
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
  // File > Quit: close the app window (its browser process belongs to Portside's own profile), then stop
  hooks.quit = () => {
    try {
      win?.kill();
    } catch {}
    quit();
  };

  win = openWindow(appUrl(port, token));
  if (win) {
    const started = Date.now();
    win.on('exit', () => {
      // If the window process exits instantly, the browser handed off to an already-open
      // window profile; keep serving and watch for the profile to close instead.
      if (Date.now() - started < 3000) return watchProfile(quit);
      quit();
    });
    win.on('error', (e) => fatal(`Could not open the ${BRAND.productName} window:\n${e.message}`));
  }
}

// When the app window is owned by an earlier browser process, poll for it to go away.
function watchProfile(quit) {
  const profile = path.join(appHome, 'window-profile');
  const inUse = () => {
    if (!isWin) {
      try {
        fs.lstatSync(path.join(profile, 'SingletonLock')); // symlink removed when the browser exits
        return true;
      } catch {
        return false;
      }
    }
    const lock = path.join(profile, 'lockfile');
    try {
      const fd = fs.openSync(lock, 'r+'); // Chromium holds this file open while the profile is in use
      fs.closeSync(fd);
      try {
        fs.rmSync(lock);
        return false;
      } catch {
        return true;
      }
    } catch (e) {
      return e.code === 'EBUSY' || e.code === 'EPERM';
    }
  };
  const timer = setInterval(() => {
    if (!inUse()) {
      clearInterval(timer);
      quit();
    }
  }, 3000);
}

main().catch((e) => fatal(`${BRAND.productName} failed to start:\n${e.stack || e.message}`));
