// Records the Pro Course video (docs/video/dispatch-pro-course.webm) from the real app.
//
//   npm run build && node scripts/course-video.mjs [--no-voice] [--out <file.webm>] [--frames <dir>]
//
// 1. Starts a throwaway Dispatch server and drives a headless Edge/Chrome through the course (docs/PRO-COURSE.md):
//    import, send, variables, auth, scripts, tests with a data file, mock server, debugging, shortcuts.
// 2. Narration: Windows' built-in speech voices (System.Speech), when available; captions are always shown.
// 3. Renders the frames, captions, highlights and narration on a canvas in the same browser and records it with
//    MediaRecorder (WebM, VP9 + Opus). No other software is needed. It records in real time (about 7 minutes).
import { browser as startBrowser, render as renderScenes, sleep } from './video-kit.mjs';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
};
const outFile = path.resolve(root, arg('--out') || 'docs/video/dispatch-pro-course.webm');
const VOICE = !process.argv.includes('--no-voice') && process.platform === 'win32';
const PORT = 4620;
const BASE = `http://localhost:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-video-'));
const procs = [];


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
  const p = await startBrowser({ tmp, procs });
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
  await renderScenes(p, scenes, outFile, root);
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
