// Records the Pro Course video (docs/video/dispatch-pro-course.webm) from the real app.
//
//   npm run build && node scripts/course-video.mjs [--no-voice] [--out <file.webm>] [--frames <dir>]
//
// 1. Starts a throwaway Dispatch server and drives a headless Edge/Chrome through the course (docs/PRO-COURSE.md):
//    import, send, variables, auth, scripts, tests with a data file, mock server, debugging, shortcuts.
// 2. Narration: Windows' built-in speech voices (System.Speech), when available; captions are always shown.
// 3. Renders the frames, captions, highlights and narration on a canvas in the same browser and records it with
//    MediaRecorder (WebM, VP9 + Opus). No other software is needed. It records in real time (about 7 minutes).
import { makeSeekable } from './webm-seekable.mjs';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
};
const outFile = path.resolve(root, arg('--out') || 'docs/video/dispatch-pro-course.webm');
const VOICE = !process.argv.includes('--no-voice') && process.platform === 'win32';
const W = 1440;
const H = 900;
const PORT = 4620;
const BASE = `http://localhost:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-video-'));
const procs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser() {
  const pf = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const list = [process.env.DISPATCH_BROWSER, ...pf.map((p) => path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')), ...pf.map((p) => path.join(p, 'Google', 'Chrome', 'Application', 'chrome.exe')), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean);
  const b = list.find((x) => fs.existsSync(x));
  if (!b) throw new Error('No Chromium-based browser found: set DISPATCH_BROWSER');
  return b;
}

// ---------------------------------------------------------------- DevTools protocol
async function browser() {
  const port = 9300 + Math.floor(Math.random() * 400);
  const p = spawn(findBrowser(), ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(tmp, 'browser')}`, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--force-device-scale-factor=1', '--autoplay-policy=no-user-gesture-required',
    // a clean, isolated browser: Edge would otherwise sign in with the Windows account, sync the user's extensions and open their tabs,
    // which pushes the recording tab into the background, where timers are throttled and the render stalls
    '--disable-extensions', '--disable-sync', '--disable-features=msImplicitSignin,msEdgeSyncConsent,msWelcomePage,EdgeSignin', '--no-service-autorun', '--disable-component-extensions-with-background-pages',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
  procs.push(p);
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    try {
      target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
    } catch {}
    if (!target) await sleep(150);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 512 * 1024 * 1024 });
  await new Promise((r) => ws.on('open', r));
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.on('message', (m) => {
    const msg = JSON.parse(m);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (msg.method) listeners.forEach((l) => l(msg));
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => (pending.set(++id, { resolve, reject }), ws.send(JSON.stringify({ id, method, params }))));
  await send('Page.enable');
  await send('Page.bringToFront').catch(() => {});
  await send('Runtime.enable');
  await send('DOM.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  const HELPERS = `window.__f = (sel, text) => {
    const els = [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length);
    if (text == null) return els[0];
    const t = (e) => e.textContent.replace(/\\s+/g, ' ').trim();
    return els.find((e) => t(e) === text) || els.find((e) => t(e).startsWith(text)) || els.find((e) => t(e).includes(text));
  }`;
  const page = {
    send,
    on: (fn) => listeners.push(fn),
    async goto(url, ready = "document.querySelector('.header')") {
      const loaded = new Promise((r) => listeners.push((m) => m.method === 'Page.loadEventFired' && r()));
      await send('Page.navigate', { url });
      await loaded;
      if (ready) await page.waitFor(ready);
      await page.eval(HELPERS);
      await sleep(500);
    },
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async waitFor(expr, ms = 10000) {
      for (let t = 0; t < ms; t += 100) {
        if (await page.eval(`!!(${expr})`).catch(() => false)) return;
        await sleep(100);
      }
      throw new Error('timed out waiting for ' + expr);
    },
    async click(sel, text) {
      const ok = await page.eval(`(() => { const e = __f(${JSON.stringify(sel)}, ${JSON.stringify(text ?? null)}); if (!e) return false; e.scrollIntoView({block:'nearest'}); e.focus?.(); e.click(); return true; })()`);
      if (!ok) throw new Error(`nothing to click: ${sel} ${text ?? ''}`);
      await sleep(450);
    },
    /** A real mouse click (needed where the browser asks for a user gesture, like file choosers). */
    async mouseClick(sel, text) {
      const r = await page.rect(sel, text, 0);
      if (!r) throw new Error(`nothing to click: ${sel} ${text ?? ''}`);
      const at = { x: r.x + r.w / 2, y: r.y + r.h / 2, button: 'left', clickCount: 1 };
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
      await sleep(300);
    },
    async hover(sel, text) {
      const r = await page.rect(sel, text);
      if (!r) throw new Error(`nothing to hover: ${sel} ${text ?? ''}`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x + r.w / 2 - 3, y: r.y + r.h / 2 });
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x + r.w / 2, y: r.y + r.h / 2 });
      await sleep(350);
    },
    async key(key, code, mods = 0, vk) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers: mods, windowsVirtualKeyCode: vk });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers: mods, windowsVirtualKeyCode: vk });
      await sleep(400);
    },
    async type(text) {
      await send('Input.insertText', { text });
      await sleep(300);
    },
    /** Bounding box of an element (viewport pixels), padded. */
    async rect(sel, text, pad = 6) {
      return page.eval(`(() => { const e = __f(${JSON.stringify(sel)}, ${JSON.stringify(text ?? null)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.max(0, b.x - ${pad}), y: Math.max(0, b.y - ${pad}), w: b.width + ${pad * 2}, h: b.height + ${pad * 2} }; })()`);
    },
    /** Picks files in the next file chooser the page opens (import dialog, runner data file). */
    async chooseFiles(files, trigger) {
      await send('Page.setInterceptFileChooserDialog', { enabled: true });
      const opened = new Promise((r) => listeners.push((m) => m.method === 'Page.fileChooserOpened' && r(m.params)));
      await trigger();
      const { backendNodeId } = await Promise.race([opened, sleep(8000).then(() => Promise.reject(new Error('no file chooser opened')))]);
      await send('DOM.setFileInputFiles', { files, backendNodeId });
      await send('Page.setInterceptFileChooserDialog', { enabled: false });
      await sleep(800);
    },
    async png() {
      await sleep(400);
      return (await send('Page.captureScreenshot', { format: 'png' })).data;
    },
  };
  return page;
}

// ---------------------------------------------------------------- the lesson, step by step
const scenes = [];
const card = (title, subtitle, say) => scenes.push({ card: { title, subtitle }, say });
async function shot(p, chapter, say, focus) {
  let rect = null;
  if (focus) rect = Array.isArray(focus) ? await p.rect(...focus) : focus;
  scenes.push({ chapter, say, img: await p.png(), focus: rect });
  console.log(`  ${scenes.length}. ${chapter}${rect ? '' : '  (no highlight)'}`);
}

async function record() {
  const ex = (f) => path.join(root, 'examples', f);
  const p = await browser();
  const tree = async (text) => {
    await p.click('.tree-row', text);
    await p.eval(`(() => { const r = __f('.tree-row', ${JSON.stringify(text)}); const n = r && r.closest('.tree-node'); if (n && n.getAttribute('aria-expanded') === 'false') r.querySelector('.chev').click(); })()`);
    await sleep(300);
  };
  const send = async (status) => {
    await p.click('.btn-send', 'Send');
    await p.waitFor(`document.querySelector('.response') && document.body.innerText.includes(${JSON.stringify(status)})`, 15000);
    await sleep(500);
  };
  const L = (n, name) => `Lesson ${n} · ${name}`;
  // a sidebar section; clicking the one already open would collapse the sidebar
  const rail = (name) => p.eval(`(() => { const b = __f('.rail-btn', ${JSON.stringify(name)}); if (b && !b.classList.contains('active')) b.click(); })()`).then(() => sleep(400));

  card('Dispatch Pro Course', 'From your first request to automated API testing', 'Welcome to the Dispatch Pro Course. In a few minutes you will see how to organize APIs, use variables and environments, authenticate, script, test and debug like a pro.');

  // ---- 0 setup
  await p.goto(BASE + '/');
  await shot(p, L(0, 'Set up'), 'This is Dispatch on first start: an empty workspace. The course comes as a ready-made collection and environment in the examples folder.', ['.empty, .panel', null]);
  await p.click('button', 'Import');
  await shot(p, L(0, 'Set up'), 'Press Control O, or the Import button, and choose the two course files. Dispatch also imports Postman, OpenAPI, Insomnia, HAR and cURL.', ['.modal', null]);
  await p.chooseFiles([ex('pro-course.postman_collection.json'), ex('pro-course.postman_environment.json')], () => p.mouseClick('.modal label', 'Choose files'));
  await p.waitFor("!document.querySelector('.modal')");
  // the environment points at this server
  await p.eval(`(async () => { const ws = (await fetch('/api/workspaces').then(r => r.json()))[0].id; const st = await fetch('/api/ws/' + ws + '/state').then(r => r.json()); const e = st.environments.find(x => x.name === 'Pro Course (local)'); e.values.forEach(v => { if (v.key === 'baseUrl') { v.value = '${BASE}'; v.initial = '${BASE}'; } }); await fetch('/api/ws/' + ws + '/environments/' + e.id, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(e) }); })()`);
  await p.goto(BASE + '/');
  await p.click('.env-switcher [title="Active environment"]');
  await p.click('.dd-menu [role=option]', 'Pro Course (local)');
  await tree('Dispatch Pro Course');
  await shot(p, L(0, 'Set up'), 'The collection is organized in folders, one per lesson. Select the Pro Course environment at the top right: every request now uses its variables.', ['.env-switcher', null]);

  // ---- 1-2 requests
  await tree('01 Basics');
  await tree('Get users (query params)');
  await shot(p, L(2, 'Requests'), 'A request: method, URL and tabs for params, authorization, headers, body and scripts. The query string in the URL appears in the Params table, and the other way round.', ['.url-bar', null, 8]);
  await send('200 OK');
  await shot(p, L(2, 'Requests'), 'Press Control Enter to send. Status, time and size are at the top right. The echo endpoint answers with exactly what Dispatch sent, so you can see everything.', ['.response', null, 0]);
  await p.click('[role=tab]', 'Test Results');
  await shot(p, L(2, 'Requests'), 'Four tests ran after the response and passed. One of them checks a request id that a collection script added to every request. You will write tests like these in lesson six.', ['[role=tab]', 'Test Results']);
  await p.click('[role=tab]', 'Body');
  await p.click('[title="Code snippet"]');
  await shot(p, L(2, 'Requests'), 'The code button shows any request as code: cURL, PowerShell, Python, JavaScript, Go and more, with variables filled in. Control Shift C copies it as cURL.', ['.code-panel, .code-snippet, aside', null, 0]);
  await p.click('[title="Code snippet"]');

  // ---- 3 variables
  await tree('02 Variables');
  await tree('Dynamic variables');
  await p.click('[role=tab]', 'Body');
  await shot(p, L(3, 'Variables'), 'Double curly braces mark variables. Dynamic variables like dollar guid and dollar iso timestamp create a fresh value on every send.', ['.cm-editor', null]);
  await send('200 OK');
  await shot(p, L(3, 'Variables'), 'The server received a new UUID, a timestamp and a random number. Tests confirm each one has the right shape.', ['.response .cm-editor', null]);
  await p.click('[title="Environment quick look"]');
  await shot(p, L(3, 'Variables'), 'The eye button shows every active value. Environments hold what changes between local, staging and production. Secrets are masked and encrypted on disk.', ['.quicklook', null]);
  await p.click('[title="Environment quick look"]');

  // ---- 4 auth
  await tree('03 Auth and chaining');
  await tree('Who am I (inherits Bearer)');
  await p.click('[role=tab]', 'Authorization');
  await shot(p, L(4, 'Authentication'), 'This request has no authorization of its own. It inherits Bearer token from its folder, so you set the token in one place for every request.', ['.auth-right, .auth', null]);
  await tree('Log in');
  await p.click('[role=tab]', 'Scripts');
  await p.click('[role=tab]', 'Post-response');
  await shot(p, L(4, 'Authentication'), 'The login request stores the token it receives in a collection variable. That is request chaining: one response feeds the next request.', ['.scripts-tab .cm-editor', null]);
  await send('200 OK');
  await tree('Who am I (inherits Bearer)');
  await send('200 OK');
  await p.click('[role=tab]', 'Test Results');
  await shot(p, L(4, 'Authentication'), 'After logging in, the next request sends the stored token and the login cookie automatically, and its tests pass.', ['.response', null, 0]);

  // ---- 5 scripts
  await tree('Signed webhook (HMAC)');
  await p.click('[role=tab]', 'Scripts');
  await p.click('[role=tab]', 'Pre-request');
  await shot(p, L(5, 'Scripts'), 'Pre-request scripts run before sending. This one signs the body with an HMAC and the shared secret, exactly like webhook providers do, and puts the signature in a header.', ['.scripts-tab .cm-editor', null]);
  await send('200 OK');
  await p.click('[role=tab]', 'Test Results');
  await shot(p, L(5, 'Scripts'), 'The test recomputes the signature from what the server received: it matches. Scripts can also fetch data first with p m send request.', ['.response', null, 0]);
  await p.click('.status-btn', 'Console');
  await shot(p, L(5, 'Scripts'), 'The console shows every request exactly as it was sent, after variables, scripts and authorization, plus anything your scripts log.', ['.console, .console-panel', null, 0]);
  await p.click('.status-btn', 'Console');

  // ---- 6 testing
  await tree('04 Testing');
  await tree('Contract (JSON schema)');
  await p.click('[role=tab]', 'Scripts');
  await p.click('[role=tab]', 'Post-response');
  await shot(p, L(6, 'Testing'), 'Check the whole contract, not one field: a JSON schema test fails as soon as a field is missing or has the wrong type.', ['.scripts-tab .cm-editor', null]);
  await p.click('.tree-row', '04 Testing');
  await tree('04 Testing');
  await p.click('button', 'Run');
  await p.waitFor("document.body.innerText.includes('Run order')");
  await p.chooseFiles([ex('pro-course-data.csv')], () => p.mouseClick('button', 'Select file'));
  await shot(p, L(6, 'Testing'), 'Run a folder or the whole collection. With a data file, each row of the CSV becomes one iteration, and its columns become variables.', ['.runner-config, .runner aside, .runner', null, 0]);
  await p.eval("[...document.querySelectorAll('button')].find(b => /^Run /.test(b.textContent.trim()) && b.classList.contains('btn-block'))?.click()");
  await p.waitFor("document.body.innerText.includes('Completed')", 30000);
  await sleep(800);
  await shot(p, L(6, 'Testing'), 'Every iteration ran: the third data row expects 422, the polling request repeated itself until the job was done, and all tests passed.', ['.runner-results, .run-results', null, 0]);
  card('Run it in CI', 'node bin/cli.js run collection.json -e env.json -d data.csv', 'The same collection runs from the command line in your pipeline. The run fails with exit code one when any test fails, so a broken API stops the deploy.');

  // ---- 7 mocks
  await rail('Collections');
  await tree('01 Basics');
  await tree('Create user (JSON body)');
  await send('200 OK');
  await p.click('[aria-label="More save options"]');
  await shot(p, L(7, 'Mock servers'), 'Save a response as an example. Examples document the API, and a mock server can serve them.', ['.menu', null]);
  await p.click('.menu-item', 'Save response as example');
  await p.eval(`(async () => { const ws = (await fetch('/api/workspaces').then(r => r.json()))[0].id; const st = await fetch('/api/ws/' + ws + '/state').then(r => r.json()); const c = st.collections.find(x => x.name === 'Dispatch Pro Course'); await fetch('/api/ws/' + ws + '/mocks/course-mock', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'course-mock', name: 'Course mock', collectionId: c.id, delay: 0 }) }); })()`);
  await p.goto(BASE + '/');
  await rail('Mock');
  await p.click('.panel .tree-row', 'Course mock');
  await shot(p, L(7, 'Mock servers'), 'A mock server answers with the saved examples, matched by method and path, so the front end can start before the API exists.', ['.mock-endpoints, table', null]);

  // ---- 8 debugging
  await rail('Collections');
  await tree('05 Debugging');
  await tree('Visualize as a table');
  await send('200 OK');
  await p.click('[role=tab]', 'Visualize').catch(() => p.click('.response [role=tab]', 'Visualize'));
  await shot(p, L(8, 'Debugging'), 'Scripts can draw a response as a table or a chart with the visualizer. The timeline tab shows DNS, connection, TLS and download times, and every redirect.', ['.response', null, 0]);

  // ---- 9 team (real screenshots from the docs: they need a sync server and two people)
  for (const [file, say] of [
    ['34-collection-access.png', 'With a sync server, workspaces are shared and every collection has its own members: viewer, tester, editor or admin. New collections are only for the people you add.'],
    ['31-sync-conflict.png', 'Edits to different requests merge on their own. If two people change the same thing, nothing is overwritten: you compare and choose.'],
  ])
    scenes.push({ chapter: L(9, 'Teamwork'), say, img: fs.readFileSync(path.join(root, 'docs', 'images', file)).toString('base64'), focus: null });

  // ---- 10 speed
  await p.key('k', 'KeyK', 2, 75);
  await p.type('sign');
  await shot(p, L(10, 'Speed'), 'Control K searches everything: requests, folders, environments, variables and history. Press Control slash to see every shortcut.', ['.palette, .modal, [role=dialog]', null]);
  await p.key('Escape', 'Escape', 0, 27);
  await p.click('.app-menu-btn');
  await p.hover('.app-menu-main .menu-item', 'File');
  await shot(p, L(10, 'Speed'), 'The app menu, also on the Alt key, has everything else: new items, import, settings, zoom and help.', ['.app-menu', null]);
  await p.key('Escape', 'Escape', 0, 27);

  card('You are ready', 'docs/PRO-COURSE.md has every lesson, exercise and recipe', 'That is the tour. The written course has the exercises, the pro tips, a p m cheat sheet and recipes. Open the course collection and try each lesson yourself. Happy testing.');
  console.log(` ${scenes.length} scenes`);
  return p;
}

// ---------------------------------------------------------------- narration (Windows speech)
function narrate() {
  if (!VOICE) return;
  const dir = path.join(tmp, 'voice');
  fs.mkdirSync(dir);
  const list = path.join(dir, 'lines.json');
  fs.writeFileSync(list, JSON.stringify(scenes.map((s) => s.say)), 'utf8');
  const ps = `
Add-Type -AssemblyName System.Speech
$lines = Get-Content -Raw -Encoding UTF8 '${list}' | ConvertFrom-Json
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$v = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Name -like '*Zira*' } | Select-Object -First 1
if ($v) { $s.SelectVoice($v.VoiceInfo.Name) }
$s.Rate = 0
for ($i = 0; $i -lt $lines.Count; $i++) { $s.SetOutputToWaveFile((Join-Path '${dir}' ("$i.wav"))); $s.Speak($lines[$i]) }
$s.Dispose()`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
  if (r.status !== 0) {
    console.log('narration skipped:', (r.stderr || '').slice(0, 300));
    return;
  }
  scenes.forEach((s, i) => {
    const f = path.join(dir, `${i}.wav`);
    if (fs.existsSync(f)) s.audio = fs.readFileSync(f).toString('base64');
  });
  console.log('narration: ' + scenes.filter((s) => s.audio).length + ' clips');
}

// ---------------------------------------------------------------- rendering (canvas + MediaRecorder, in the browser)
const RENDERER = String.raw`
window.__render = async (scenes, opts) => {
  const VW = 1280, VH = 800, K = VW / ${W};
  const canvas = document.createElement('canvas');
  canvas.width = VW; canvas.height = VH;
  document.body.style.margin = '0'; document.body.appendChild(canvas);
  const g = canvas.getContext('2d');
  const ac = new AudioContext();
  const dest = ac.createMediaStreamDestination();
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  for (const s of scenes) {
    if (s.img) { s.image = new Image(); s.image.src = 'data:image/png;base64,' + s.img; await s.image.decode(); }
    if (s.audio) s.buffer = await ac.decodeAudioData(b64(s.audio).buffer);
    const words = s.say.split(/\s+/).length;
    s.dur = Math.max(s.card ? 4.2 : 5, s.buffer ? s.buffer.duration + 1.1 : 2.2 + words * 0.36);
  }
  let t0 = 0;
  for (const s of scenes) { s.start = t0; t0 += s.dur; }
  const total = t0;
  const ease = (x) => (x < 0 ? 0 : x > 1 ? 1 : x * x * (3 - 2 * x));
  const ACCENT = '#ff6c37';
  const wrap = (text, max) => {
    const out = []; let line = '';
    for (const w of text.split(' ')) { const t = line ? line + ' ' + w : w; if (g.measureText(t).width > max && line) { out.push(line); line = w; } else line = t; }
    if (line) out.push(line);
    return out;
  };
  const roundRect = (x, y, w, h, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };
  const drawLogo = (cx, cy, r) => {
    g.fillStyle = ACCENT; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#fff'; g.lineWidth = r * 0.2; g.lineCap = 'round'; g.lineJoin = 'round';
    const k = r / 15; g.beginPath(); g.moveTo(cx - 7 * k, cy); g.lineTo(cx + 4 * k, cy); g.moveTo(cx, cy - 4 * k); g.lineTo(cx + 4 * k, cy); g.lineTo(cx, cy + 4 * k); g.stroke();
  };
  const drawCard = (s, a) => {
    const grd = g.createLinearGradient(0, 0, VW, VH); grd.addColorStop(0, '#1b1b1d'); grd.addColorStop(1, '#2a1a14');
    g.globalAlpha = a; g.fillStyle = grd; g.fillRect(0, 0, VW, VH);
    drawLogo(VW / 2, 250, 46);
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = '600 56px "Segoe UI", Inter, sans-serif'; g.fillText(s.card.title, VW / 2, 400);
    g.fillStyle = '#c9c9c9'; g.font = '26px "Segoe UI", Inter, sans-serif';
    wrap(s.card.subtitle, 980).forEach((l, i) => g.fillText(l, VW / 2, 455 + i * 36));
    g.textAlign = 'left'; g.globalAlpha = 1;
  };
  const drawShot = (s, p, a) => {
    const f = s.focus;
    // slow zoom toward what the scene is about
    const z = 1 + 0.06 * ease(p / 0.9);
    const fx = f ? (f.x + f.w / 2) * K : VW / 2, fy = f ? (f.y + f.h / 2) * K : VH / 2;
    g.save(); g.globalAlpha = a;
    g.translate(fx, fy); g.scale(z, z); g.translate(-fx, -fy);
    g.drawImage(s.image, 0, 0, VW, VH);
    if (f) {
      const h = ease((p * s.dur - 0.5) / 0.5);
      const x = f.x * K, y = f.y * K, w = f.w * K, hh = f.h * K;
      g.fillStyle = 'rgba(0,0,0,' + 0.42 * h + ')';
      g.beginPath(); g.rect(0, 0, VW, VH); g.moveTo(x, y); g.lineTo(x, y + hh); g.lineTo(x + w, y + hh); g.lineTo(x + w, y); g.closePath(); g.fill('evenodd');
      g.strokeStyle = 'rgba(255,108,55,' + h + ')'; g.lineWidth = 3 / z; roundRect(x, y, w, hh, 8); g.stroke();
    }
    g.restore();
  };
  const drawCaption = (s, p) => {
    const a = ease((p * s.dur) / 0.4);
    g.font = '25px "Segoe UI", Inter, sans-serif';
    const lines = wrap(s.say, VW - 160);
    const bh = 34 + lines.length * 34;
    g.globalAlpha = a; g.fillStyle = 'rgba(12,12,14,0.86)'; roundRect(40, VH - bh - 26, VW - 80, bh, 14); g.fill();
    g.fillStyle = '#fff'; lines.forEach((l, i) => g.fillText(l, 80, VH - bh - 26 + 42 + i * 34));
    if (s.chapter) {
      g.font = '600 17px "Segoe UI", Inter, sans-serif';
      const w = g.measureText(s.chapter).width + 36;
      g.fillStyle = 'rgba(12,12,14,0.86)'; roundRect(28, 24, w, 38, 19); g.fill();
      g.fillStyle = ACCENT; g.beginPath(); g.arc(46, 43, 5, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#fff'; g.fillText(s.chapter, 58, 49);
    }
    g.globalAlpha = 1;
  };
  const frame = (t) => {
    g.fillStyle = '#111'; g.fillRect(0, 0, VW, VH);
    let i = scenes.findIndex((s) => t < s.start + s.dur); if (i < 0) i = scenes.length - 1;
    const s = scenes[i], p = Math.min(1, (t - s.start) / s.dur);
    const fade = ease((t - s.start) / 0.45);
    if (i > 0 && fade < 1) { const prev = scenes[i - 1]; prev.card ? drawCard(prev, 1) : drawShot(prev, 1, 1); }
    s.card ? drawCard(s, fade) : drawShot(s, p, fade);
    if (!s.card) drawCaption(s, p);
    else if (s.say) { /* cards speak without a caption bar: the title says it */ }
    g.fillStyle = ACCENT; g.fillRect(0, VH - 4, VW * (t / total), 4);
  };
  const stream = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]);
  const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9,opus', videoBitsPerSecond: opts.bitrate, audioBitsPerSecond: 64000, videoKeyFrameIntervalDuration: 3000 });
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise((r) => (rec.onstop = r));
  await ac.resume();
  frame(0);
  rec.start(1000);
  const startAudio = ac.currentTime + 0.05;
  const startWall = performance.now() + 50;
  for (const s of scenes) if (s.buffer) { const src = ac.createBufferSource(); src.buffer = s.buffer; src.connect(dest); src.start(startAudio + s.start + 0.35); }
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      const t = (performance.now() - startWall) / 1000;
      frame(Math.min(t, total));
      if (t >= total + 0.6) { clearInterval(timer); resolve(); }
    }, 1000 / 30);
  });
  rec.stop(); await done;
  const blob = new Blob(chunks, { type: 'video/webm' });
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  window.__video = btoa(bin);
  return { bytes: buf.length, seconds: total };
};`;

async function render(p) {
  await p.goto('about:blank', null);
  await p.eval(RENDERER);
  await p.send('Page.bringToFront').catch(() => {});
  if ((await p.eval('document.visibilityState')) !== 'visible') console.log('warning: the recording tab is in the background; the render may be slow');
  await p.eval('window.__scenes = []');
  for (const s of scenes) await p.eval(`window.__scenes.push(${JSON.stringify(s)})`);
  const minutes = scenes.reduce((n, s) => n + (s.say.split(/\s+/).length * 0.4 + 2), 0) / 60;
  console.log(`rendering in real time (about ${minutes.toFixed(1)} min)…`);
  const r = await p.send('Runtime.evaluate', { expression: 'window.__render(window.__scenes, { bitrate: 420000 })', awaitPromise: true, returnByValue: true, timeout: 30 * 60 * 1000 });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  const info = r.result.value;
  let b64 = '';
  const len = await p.eval('window.__video.length');
  for (let i = 0; i < len; i += 8 * 1024 * 1024) b64 += await p.eval(`window.__video.slice(${i}, ${i + 8 * 1024 * 1024})`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  // MediaRecorder leaves out the duration and seek index: add them so players can show the length and scrub
  const fixed = makeSeekable(Buffer.from(b64, 'base64'));
  fs.writeFileSync(outFile, fixed.buffer);
  console.log(`wrote ${path.relative(root, outFile)}: ${(fixed.buffer.length / 1048576).toFixed(1)} MB, ${Math.round(fixed.seconds)} s, ${fixed.cues} seek points`);
}

async function main() {
  console.log('Starting Dispatch…');
  const server = spawn(process.execPath, ['server/index.js'], { cwd: root, env: { ...process.env, PORT: String(PORT), DISPATCH_DATA: path.join(tmp, 'data'), DISPATCH_NO_DPAPI: '1' }, stdio: 'ignore' });
  procs.push(server);
  for (let i = 0; i < 300 && !(await fetch(BASE + '/api/health').then((r) => r.ok, () => false)); i++) await sleep(100);
  process.stdout.write('Recording the lessons ');
  const p = await record();
  if (process.argv.includes('--frames')) {
    // check the frames without rendering: writes each scene as a PNG
    const dir = path.resolve(root, arg('--frames') || 'build/video-frames');
    fs.mkdirSync(dir, { recursive: true });
    scenes.forEach((s, i) => s.img && fs.writeFileSync(path.join(dir, `${String(i).padStart(2, '0')}.png`), Buffer.from(s.img, 'base64')));
    fs.writeFileSync(path.join(dir, 'scenes.json'), JSON.stringify(scenes.map(({ img, ...r }, i) => ({ i, ...r })), null, 1));
    console.log('frames in ' + path.relative(root, dir));
    return;
  }
  narrate();
  await render(p);
}

main()
  .catch((e) => {
    console.error('\n' + (e.stack || e.message));
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const p of procs) p.kill();
    await sleep(500);
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
    } catch {}
    process.exit();
  });
