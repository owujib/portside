// Shared by the tutorial videos (scripts/course-video.mjs, scripts/whats-new-video.mjs): a headless Edge/Chrome
// driven over the DevTools protocol, and a renderer that turns screenshots, captions, highlights and narration
// into a WebM in the same browser (canvas + MediaRecorder), in real time.
import { makeSeekable } from './webm-seekable.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';

export const W = 1440;
export const H = 900;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function findBrowser() {
  const pf = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const list = [process.env.DISPATCH_BROWSER, ...pf.map((p) => path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')), ...pf.map((p) => path.join(p, 'Google', 'Chrome', 'Application', 'chrome.exe')), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean);
  const b = list.find((x) => fs.existsSync(x));
  if (!b) throw new Error('No Chromium-based browser found: set DISPATCH_BROWSER');
  return b;
}

// ---------------------------------------------------------------- DevTools protocol
/** Starts an isolated headless browser (its profile in <tmp>/browser; the process is added to procs). */
export async function browser({ tmp, procs }) {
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


/** Renders the scenes ({ card | img, focus, chapter, say, audio }) to outFile, in real time. */
export async function render(p, scenes, outFile, root = process.cwd()) {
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
