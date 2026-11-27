// Records part 2 of the video course, "What's new" (docs/video/dispatch-whats-new.webm), from the real app.
//
//   npm run build && node scripts/whats-new-video.mjs [--no-voice] [--out <file.webm>] [--frames <dir>]
//
// Covers versions 2.2 and 2.3: OpenAPI import with contract checks, updating a collection from a newer spec,
// export to OpenAPI, Socket.IO, MQTT and gRPC connections, and forks with change requests.
// 1. Starts a throwaway Dispatch server and the demo servers (scripts/demo-servers.mjs), and drives a headless
//    Edge/Chrome through each feature.
// 2. Narration: Windows' OneCore voice "Mark" through Windows.Media.SpeechSynthesis, with SSML pauses and pacing,
//    when available; captions are always shown.
// 3. Renders it all with scripts/video-kit.mjs (canvas + MediaRecorder, WebM). It records in real time (about 6 minutes).
import { browser as startBrowser, render as renderScenes, sleep } from './video-kit.mjs';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newCollection, newWsRequest, uid } from '../shared/model.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
};
const outFile = path.resolve(root, arg('--out') || 'docs/video/dispatch-whats-new.webm');
const VOICE = !process.argv.includes('--no-voice') && process.platform === 'win32';
const PORT = 4640;
const BASE = `http://localhost:${PORT}`;
const DEMO = 4930; // gRPC on 4930, MQTT on 4931, Socket.IO on 4932
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-video2-'));
const procs = [];

// ---------------------------------------------------------------- scenes
const scenes = [];
/** say: the caption; speak: what the voice says, when it should differ (pronunciation). */
const card = (title, subtitle, say, speak) => scenes.push({ card: { title, subtitle }, say, speak });
async function shot(p, chapter, say, focus, speak) {
  let rect = null;
  if (focus) rect = Array.isArray(focus) ? await p.rect(...focus) : focus;
  scenes.push({ chapter, say, speak, img: await p.png(), focus: rect });
  console.log(`  ${scenes.length}. ${chapter}${rect ? '' : '  (no highlight)'}`);
}

/** The exported YAML, shown the way an editor would show it. */
function yamlPage(name, yaml) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const lines = yaml.split('\n').slice(0, 44);
  const color = (l) =>
    esc(l)
      .replace(/^(\s*)(- )?([\w$/{}.'-]+):/, (m, sp, dash, key) => `${sp}${dash || ''}<span class=k>${key}</span>:`)
      .replace(/: (.+)$/, (m, v) => `: <span class=v>${v}</span>`);
  return `<!doctype html><meta charset=utf-8><style>
    body{margin:0;background:#1e1e1e;color:#d4d4d4;font:16px/1.55 Consolas,'Cascadia Mono',monospace;height:100vh;overflow:hidden}
    .bar{background:#252526;color:#ccc;font:14px 'Segoe UI',sans-serif;padding:10px 18px;border-bottom:1px solid #333}
    .bar b{color:#fff;font-weight:600} pre{margin:0;padding:14px 0} .ln{display:inline-block;width:52px;color:#6e7681;text-align:right;margin-right:18px}
    .k{color:#9cdcfe}.v{color:#ce9178}</style>
    <div class=bar><b>${esc(name)}</b> &nbsp;·&nbsp; exported by Dispatch</div>
    <pre>${lines.map((l, i) => `<span class=ln>${i + 1}</span>${color(l)}`).join('\n')}</pre>`;
}

async function record() {
  const ex = (f) => path.join(root, 'examples', f);
  const p = await startBrowser({ tmp, procs });
  const wid = async () => p.eval("fetch('/api/workspaces').then(r => r.json()).then(w => w[0].id)");
  /** A row in the sidebar tree, inside the collection named col (or anywhere), clicked and expanded. */
  const tree = async (text, col) => {
    const ok = await p.eval(`(() => {
      const t = (e) => e.textContent.replace(/\\s+/g, ' ').trim();
      const pick = (els, s) => els.find((e) => t(e) === s) || els.find((e) => t(e).endsWith(s)) || els.find((e) => t(e).includes(s));
      let scope = document;
      if (${JSON.stringify(col || '')}) {
        const c = pick([...document.querySelectorAll('.tree-row')], ${JSON.stringify(col || '')});
        scope = c && c.closest('.tree-node');
        if (!scope) return false;
        if (scope.getAttribute('aria-expanded') === 'false') c.querySelector('.chev')?.click();
      }
      return true;
    })()`);
    if (!ok) throw new Error('no collection ' + col);
    await sleep(300);
    const clicked = await p.eval(`(() => {
      const t = (e) => e.textContent.replace(/\\s+/g, ' ').trim();
      const pick = (els, s) => els.find((e) => t(e) === s) || els.find((e) => t(e).endsWith(s)) || els.find((e) => t(e).includes(s));
      let scope = document;
      if (${JSON.stringify(col || '')}) scope = pick([...document.querySelectorAll('.tree-row')], ${JSON.stringify(col || '')}).closest('.tree-node');
      const r = pick([...scope.querySelectorAll('.tree-row')].filter((e) => e.getClientRects().length), ${JSON.stringify(text)});
      if (!r) return false;
      r.scrollIntoView({ block: 'nearest' });
      r.click();
      window.__row = r;
      return true;
    })()`);
    if (!clicked) throw new Error(`no tree row ${text} in ${col || 'the sidebar'}`);
    await sleep(300);
    // a folder or collection: open it (after the click has rendered)
    await p.eval(`(() => { const r = window.__row, n = r.closest('.tree-node'); if (r.isConnected && n && n.getAttribute('aria-expanded') === 'false') r.querySelector('.chev')?.click(); })()`);
    await sleep(400);
  };
  const rightClick = async (sel, text) => {
    const r = await p.rect(sel, text, 0);
    if (!r) throw new Error(`nothing to right-click: ${sel} ${text ?? ''}`);
    const at = { x: r.x + Math.min(60, r.w / 2), y: r.y + r.h / 2, button: 'right', clickCount: 1 };
    await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
    await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
    await sleep(400);
  };
  const tab = (name) => p.click('[role=tab]', name);
  const esc = () => p.key('Escape', 'Escape', 0, 27);

  card("What's new in Dispatch", 'Part 2 · versions 2.2 and 2.3', "Hey, welcome back! This is part two. In the next few minutes, I'll show you what's new in Dispatch: API specs that stay in sync, exporting to OpenAPI, three new real-time protocols, and forks with change requests. Let's dive in.", "Hey, welcome back! This is part two. In the next few minutes, I'll show you what's new in Dispatch: A P I specs that stay in sync, exporting to Open A P I, three new real-time protocols, and forks with change requests. Let's dive in.");

  // ---- OpenAPI import
  const OA = 'OpenAPI';
  await p.goto(BASE + '/');
  await p.click('button', 'Import');
  await shot(p, OA, "Let's start with an API spec. I've got a small Bookstore API, written in OpenAPI. Click Import, and pick the file.", ['.modal', null], "Let's start with an A P I spec. I've got a small bookstore A P I, written in Open A P I Click Import, and pick the file.");
  await p.chooseFiles([ex('bookstore-v1.openapi.yaml')], () => p.mouseClick('.modal label', 'Choose files'));
  await p.waitFor("!document.querySelector('.modal')");
  await tree('Bookstore API');
  await tree('Books', 'Bookstore API');
  await tree('Get a book', 'Bookstore API');
  await tree('Orders', 'Bookstore API');
  await tree('Bookstore API');
  await shot(p, OA, 'Every operation becomes a request, and the tags become folders. Each documented response turns into a saved example, so there is sample data right away.', ['.sidebar .tree, .panel', null, 0]);
  await tab('API spec');
  await shot(p, OA, "And the spec doesn't get thrown away. It stays on the collection's API spec tab, and every response you get is checked against it. A wrong status code, a missing field, the wrong type: it all shows up right next to your tests.", ['.api-spec', null], "And the spec doesn't get thrown away. It stays on the collection's A P I spec tab, and every response you get is checked against it. A wrong status code, a missing field, the wrong type: it all shows up right next to your tests.");

  // ---- update from a newer spec: an edit of ours first, so the preview has something to keep
  await p.eval(`(async () => {
    const ws = (await fetch('/api/workspaces').then(r => r.json()))[0].id;
    const st = await fetch('/api/ws/' + ws + '/state').then(r => r.json());
    const c = st.collections.find(x => x.name === 'Bookstore API');
    const walk = (n) => [n, ...(n.items || []).flatMap(walk)];
    const r = walk(c).find(x => x.name === 'Get a book');
    r.description = 'Returns one book. Ask the catalog team before changing the price format.';
    await fetch('/api/ws/' + ws + '/collections/' + c.id, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(c) });
  })()`);
  await p.goto(BASE + '/');
  await p.click('button', 'Import');
  await p.chooseFiles([ex('bookstore-v1.1.openapi.yaml')], () => p.mouseClick('.modal label', 'Choose files'));
  await p.waitFor("document.querySelector('.modal') && document.querySelector('.modal').innerText.includes('Update it')");
  await shot(p, 'Update from a newer spec', "Now, I've made a few edits of my own, and the API team ships version 1.1 of the spec. When I import it, Dispatch notices it's the same API, and offers to update my collection instead of making a copy.", ['.modal', null], "Now, I've made a few edits of my own, and the A P I team ships version one point one of the spec. When I import it, Dispatch notices it's the same A P I, and offers to update my collection, instead of making a copy.");
  await p.click('.modal button', 'Update it');
  await p.waitFor("document.querySelector('.spec-merge')", 15000);
  await p.eval("document.querySelectorAll('.spec-merge .merge-head').forEach((b) => b.getAttribute('aria-expanded') === 'false' && b.click())");
  await sleep(500);
  await shot(p, 'Update from a newer spec', "Here's the nice part. Before anything changes, I get a preview. One new request gets added, another one gets updated, and the one I edited? My version stays.", ['.spec-merge', null]);
  await p.click('.spec-merge button', 'Update collection');
  await p.waitFor("!document.querySelector('.spec-merge')");
  await tree('Track an order', 'Bookstore API');
  await shot(p, 'Update from a newer spec', 'Click Update, and the collection catches up with the spec. My scripts, auth settings and my own examples are never touched.', ['.tree-row', 'Track an order']);

  // ---- export as OpenAPI
  await rightClick('.tree-row', 'Bookstore API');
  await shot(p, 'Export to OpenAPI', 'It works the other way round, too. Right-click any collection, even one you built by hand, and choose Export as OpenAPI.', ['.menu-item', 'Export as OpenAPI 3.0'], 'It works the other way round, too. Right-click any collection, even one you built by hand, and choose Export as Open A P I');
  await esc();
  const w = await wid();
  const st = await (await fetch(`${BASE}/api/ws/${w}/state`)).json();
  const bookstore = st.collections.find((c) => c.name === 'Bookstore API');
  const yaml = await (await fetch(`${BASE}/api/ws/${w}/export/openapi/${bookstore.id}`)).text();
  await p.goto('data:text/html;base64,' + Buffer.from(yamlPage('Bookstore API.openapi.yaml', yaml)).toString('base64'), null);
  await shot(p, 'Export to OpenAPI', "You get a clean OpenAPI 3 document: paths, parameters, request bodies with schemas worked out from your data, and responses from your saved examples. There's a command for it too, so your pipeline can publish the spec.", null, "You get a clean Open A P I three document: paths, parameters, request bodies with schemas worked out from your data, and responses from your saved examples. There's a command for it too, so your pipeline can publish the spec.");

  // ---- Socket.IO, MQTT and gRPC: saved connection requests in a collection
  const host = '127.0.0.1';
  const realtime = newCollection({
    name: 'Realtime demos',
    items: [
      newWsRequest({ protocol: 'socketio', name: 'Order events', url: `http://${host}:${DEMO + 2}`, messages: [{ id: uid(), name: 'Order placed', event: 'order:placed', ack: true, text: '{\n  "orderId": 501,\n  "items": 2\n}' }] }),
      newWsRequest({ protocol: 'mqtt', name: 'Kitchen sensors', url: `mqtt://${host}:${DEMO + 1}`, messages: [{ id: uid(), name: 'Temperature', topic: 'sensors/kitchen/temperature', qos: 1, retain: true, text: '{\n  "celsius": 21.5\n}' }], mqtt: { clientId: 'dispatch-demo', username: '', password: '', keepalive: 60, clean: true, subscriptions: [{ id: uid(), topic: 'sensors/#', qos: 1, enabled: true }] } }),
      newWsRequest({ protocol: 'grpc', name: 'Greeter', url: `grpc://${host}:${DEMO}`, messages: [{ id: uid(), name: 'Say hello', text: '{\n  "name": "Ada"\n}' }, { id: uid(), name: 'Count to five', text: '{\n  "to": 5\n}' }] }),
    ],
  });
  await fetch(`${BASE}/api/ws/${w}/collections/${realtime.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(realtime) });
  await p.goto(BASE + '/');
  await tree('Realtime demos');
  await tree('Order events', 'Realtime demos');
  await p.click('.url-bar .protocol-dd');
  await shot(p, 'Socket.IO', "Next up: real-time APIs. Connection requests now speak four protocols, and you pick one right next to the URL. Here's Socket.IO.", ['.dd-menu', null], "Next up: real-time A P Is. Connection requests now speak four protocols, and you pick one right next to the U R L Here's socket I O");
  await esc();
  await p.click('.ws-send-row .dd');
  await p.click('.dd-menu [role=option]', 'JSON');
  await p.click('.btn-send', 'Connect');
  await p.waitFor("document.querySelector('.ws-badge.open')", 10000);
  await p.click('.ws-send-row .btn-primary', 'Send');
  await p.waitFor("document.querySelectorAll('.ws-log-row').length >= 4", 10000);
  await sleep(600);
  await shot(p, 'Socket.IO', "Connect, send an event, and everything shows up in order: the server's welcome, an event it sent me, and the acknowledgement for mine. Namespaces and auth payloads are in there too.", ['.response', null, 0], "Connect, send an event, and everything shows up in order: the server's welcome, an event it sent me, and the acknowledgement for mine. Name spaces and auth payloads are in there too.");
  await p.click('.btn-send', 'Disconnect');

  await tree('Kitchen sensors', 'Realtime demos');
  await tab('Subscriptions');
  await shot(p, 'MQTT', 'For MQTT, list the topics to subscribe to when you connect. Wildcards work, so sensors slash hash catches every sensor.', ['.settings-list', null], 'For M Q T T, list the topics to subscribe to when you connect. Wildcards work, so sensors, slash, hash, catches every sensor.');
  await tab('Message');
  await p.click('.btn-send', 'Connect');
  await p.waitFor("document.querySelector('.ws-badge.open')", 10000);
  await p.click('.ws-send-row .btn-primary', 'Publish');
  await p.waitFor("document.querySelectorAll('.ws-log-row.in').length >= 1", 10000);
  await sleep(600);
  await shot(p, 'MQTT', "Then publish. Pick the quality of service, keep the message retained if you like, and you'll see it go out, and come right back from the broker.", ['.ws-compose, .response', null, 0]);
  await p.click('.btn-send', 'Disconnect');

  await tree('Greeter', 'Realtime demos');
  await p.click('.btn-send', 'Connect');
  await p.waitFor("document.querySelector('.grpc-method-bar .dd')", 10000);
  await p.click('.grpc-method-bar .dd');
  await shot(p, 'gRPC', "And gRPC. Point Dispatch at the server, hit Connect, and it asks the server for its services, using reflection. No proto files needed, though you can paste them in when a server doesn't support it.", ['.dd-menu', null], "And G R P C Point Dispatch at the server, hit Connect, and it asks the server for its services, using reflection. No proto files needed, though you can paste them in when a server doesn't support it.");
  await p.click('.dd-menu [role=option]', 'Greeter / SayHello');
  await p.click('.ws-send-row .btn-primary', 'Invoke');
  await p.waitFor("document.body.innerText.includes('Hello Ada')", 10000);
  await sleep(600);
  await shot(p, 'gRPC', 'Pick a method, write the message as JSON, or let Dispatch fill in an example, and invoke. You get the response, the status code and the trailers.', ['.response', null, 0], 'Pick a method, write the message as Jason, or let Dispatch fill in an example, and invoke. You get the response, the status code, and the trailers.');
  await p.click('.ws-msg-item:nth-child(2)');
  await p.click('.grpc-method-bar .dd');
  await p.click('.dd-menu [role=option]', 'Greeter / Count');
  await p.click('.ws-send-row .btn-primary', 'Invoke');
  await p.waitFor("[...document.querySelectorAll('.ws-log-row')].some(r => r.innerText.includes('\"5\"'))", 10000);
  await sleep(800);
  await shot(p, 'gRPC', 'Streaming works too. This method streams back one reply for each number, and they arrive one by one. Client and two-way streams have a button to end the stream.', ['.response', null, 0]);
  await p.click('.btn-send', 'Disconnect');

  // ---- forks and change requests
  const F = 'Forks and change requests';
  await tree('Bookstore API');
  await tab('Overview');
  await rightClick('.tree-row', 'Bookstore API');
  await p.click('.menu-item', 'Fork…');
  await p.eval(`(() => { const i = document.querySelector('.modal input.input'); i.select(); })()`);
  await p.type('Bookstore API (my changes)');
  await shot(p, F, "Last one, and it's a big one for teams. Say you want to change a collection, but not touch the original yet. Right-click it, and choose Fork.", ['.modal', null]);
  await p.click('.modal .btn-primary', 'Fork');
  await p.waitFor("document.querySelector('.fork-panel')", 10000);
  // change the fork: a new query parameter on List books, saved
  await tree('Books', 'Bookstore API (my changes)');
  await tree('List books', 'Bookstore API (my changes)');
  await p.eval(`(() => { const e = document.querySelector('.url-bar .url-input .cm-content, .url-bar .url-input [contenteditable], .url-bar .url-input input'); e.focus(); })()`);
  await p.key('End', 'End', 0, 35);
  await p.type('&inStock=true');
  await p.key('s', 'KeyS', 2, 83);
  await sleep(600);
  await tree('Bookstore API (my changes)');
  await tab('Change requests');
  await p.waitFor("document.querySelector('.fork-stats')", 10000);
  await shot(p, F, "The fork is your own copy, so change whatever you need. Its Change requests tab keeps count: what you've changed, and what's changed in the original since.", ['.fork-panel', null]);
  await p.click('.fork-panel .btn-primary', 'Propose changes…');
  await p.click('.fork-form input.input');
  await p.type('Filter books by stock');
  await p.click('.fork-form textarea');
  await p.type('The shop only lists books we have in stock.');
  await shot(p, F, "When you're happy with it, click Propose changes. Give it a title, say what and why, and send it.", ['.fork-form', null]);
  await p.click('.fork-form .btn-primary', 'Send change request');
  await p.waitFor("document.querySelector('.fork-requests')", 10000);

  await tree('Bookstore API');
  await tab('Change requests');
  await p.waitFor("document.querySelector('.review-row')", 10000);
  await shot(p, F, 'Over on the original, the change request shows up, with a badge in the sidebar, so nobody misses it.', ['.review-row', null]);
  await p.click('.review-row', 'Filter books by stock');
  await p.waitFor("document.querySelector('.review-detail')");
  await p.eval("document.querySelector('.review-change-head')?.click()");
  await sleep(500);
  await shot(p, F, 'Open it, and every change is laid out side by side. Reviewers can comment, and when it looks good, an editor clicks Merge. Anything changed in the collection in the meantime is kept.', ['.review-detail', null, 0]);
  await p.click('.review-detail .btn-primary', 'Merge');
  await p.click('.modal .btn-primary', 'Merge');
  await sleep(800);
  await tree('List books', 'Bookstore API');
  await shot(p, F, 'And that is it: merged. The original now has the new filter, and the change request is kept as a record of who changed what.', ['.url-bar', null, 8]);

  card("That's what's new", 'docs/USER-GUIDE.md has every feature in detail', "That's everything new in this release. The user guide covers each feature in detail, and the Bookstore spec is in the examples folder, if you'd like to follow along. Thanks for watching, and happy testing!");
  console.log(` ${scenes.length} scenes`);
  return p;
}

// ---------------------------------------------------------------- narration (Windows OneCore voice with SSML)
function ssml(text) {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // short, human-sized pauses: a breath between sentences, a beat at colons and question marks
  const paced = esc
    .replace(/([.!])\s+/g, '$1 <break time="260ms"/> ')
    .replace(/\?\s+/g, '? <break time="380ms"/> ')
    .replace(/:\s+/g, ': <break time="160ms"/> ');
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US"><prosody rate="-6%" pitch="-1%">${paced}</prosody></speak>`;
}

function narrate() {
  if (!VOICE) return;
  const dir = path.join(tmp, 'voice');
  fs.mkdirSync(dir);
  const list = path.join(dir, 'lines.json');
  fs.writeFileSync(list, JSON.stringify(scenes.map((s) => ssml(s.speak || s.say))), 'utf8');
  const ps = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.DataReader,Windows.Storage.Streams,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' } | Select-Object -First 1
function Await($op, [Type]$t) { $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait(); $task.Result }
$lines = Get-Content -Raw -Encoding UTF8 '${list}' | ConvertFrom-Json
$s = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
$v = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices | Where-Object { $_.DisplayName -like '*Mark*' } | Select-Object -First 1
if ($v) { $s.Voice = $v }
for ($i = 0; $i -lt $lines.Count; $i++) {
  $stream = Await ($s.SynthesizeSsmlToStreamAsync($lines[$i])) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
  $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
  $n = Await ($reader.LoadAsync([uint32]$stream.Size)) ([uint32])
  $bytes = New-Object byte[] $n
  $reader.ReadBytes($bytes)
  [IO.File]::WriteAllBytes((Join-Path '${dir}' ("$i.wav")), $bytes)
}`;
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

async function main() {
  console.log('Starting Dispatch and the demo servers…');
  procs.push(spawn(process.execPath, ['scripts/demo-servers.mjs', String(DEMO)], { cwd: root, stdio: 'ignore' }));
  const server = spawn(process.execPath, ['server/index.js'], { cwd: root, env: { ...process.env, PORT: String(PORT), DISPATCH_DATA: path.join(tmp, 'data'), DISPATCH_NO_DPAPI: '1' }, stdio: 'ignore' });
  procs.push(server);
  for (let i = 0; i < 300 && !(await fetch(BASE + '/api/health').then((r) => r.ok, () => false)); i++) await sleep(100);
  process.stdout.write('Recording ');
  const frames = process.argv.includes('--frames');
  const p = await record().catch((e) => {
    if (frames) dumpFrames(); // what was recorded before the error, to see where it went wrong
    throw e;
  });
  if (frames) return dumpFrames();
  narrate();
  await renderScenes(p, scenes, outFile, root);
}

function dumpFrames() {
  {
    const dir = path.resolve(root, arg('--frames') || 'build/video-frames');
    fs.mkdirSync(dir, { recursive: true });
    scenes.forEach((s, i) => s.img && fs.writeFileSync(path.join(dir, `${String(i).padStart(2, '0')}.png`), Buffer.from(s.img, 'base64')));
    fs.writeFileSync(path.join(dir, 'scenes.json'), JSON.stringify(scenes.map(({ img, ...r }, i) => ({ i, ...r })), null, 1));
    console.log('frames in ' + path.relative(root, dir));
  }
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
