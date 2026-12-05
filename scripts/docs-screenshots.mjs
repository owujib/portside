// Regenerates the screenshots in docs/images from the real app (run it after rebranding or UI changes).
//
//   npm run build && node scripts/docs-screenshots.mjs [--only name1,name2]
//
// It starts two throwaway Dispatch servers ("Alice" and "Bob") and a throwaway sync server, fills them with a
// demo "Payments API" collection served by a built-in mock server, then drives a headless Microsoft Edge or
// Chrome over the DevTools protocol and saves 1440x900 PNGs. Nothing touches your real data.
// Set DISPATCH_BROWSER to a Chromium-based browser binary if Edge/Chrome are not in the usual place.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'docs', 'images');
const only = (() => {
  const i = process.argv.indexOf('--only');
  return i > 0 ? new Set(process.argv[i + 1].split(',')) : null;
})();
const W = 1440;
const H = 900;
const A = 4610; // Alice
const B = 4611; // Bob
const SYNC = 4810;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-docs-'));
const procs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- processes ----------------
function start(name, args, env) {
  const p = spawn(process.execPath, args, { cwd: root, env: { ...process.env, DISPATCH_NO_DPAPI: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stderr.on('data', (d) => process.env.DOCS_DEBUG && process.stderr.write(`[${name}] ${d}`));
  procs.push(p);
  return p;
}
async function waitHttp(url) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error('not reachable: ' + url);
}
function findBrowser() {
  const pf = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const list = [
    process.env.DISPATCH_BROWSER,
    ...pf.map((p) => path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    ...pf.map((p) => path.join(p, 'Google', 'Chrome', 'Application', 'chrome.exe')),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ].filter(Boolean);
  const b = list.find((x) => fs.existsSync(x));
  if (!b) throw new Error('No Chromium-based browser found: set DISPATCH_BROWSER');
  return b;
}

// ---------------- API helpers ----------------
const api = (port) => async (method, p, body) => {
  const r = await fetch(`http://localhost:${port}${p}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  const j = t ? JSON.parse(t) : null;
  if (!r.ok) throw new Error(`${method} ${p}: ${j?.error || r.status}`);
  return j;
};
const alice = api(A);
const bob = api(B);

// ---------------- DevTools protocol ----------------
async function browser() {
  const port = 9300 + Math.floor(Math.random() * 400);
  const exe = findBrowser();
  const p = spawn(exe, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(tmp, 'browser')}`, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--force-device-scale-factor=1', `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
  procs.push(p);
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    try {
      target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
    } catch {}
    if (!target) await sleep(150);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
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
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  const page = {
    send,
    async goto(url) {
      const loaded = new Promise((r) => listeners.push((m) => m.method === 'Page.loadEventFired' && r()));
      await send('Page.navigate', { url });
      await loaded;
      await page.waitFor("document.querySelector('.header')");
      await page.eval(HELPERS);
      await sleep(600);
    },
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async waitFor(expr, ms = 8000) {
      for (let t = 0; t < ms; t += 100) {
        if (await page.eval(`!!(${expr})`).catch(() => false)) return;
        await sleep(100);
      }
      throw new Error('timed out waiting for ' + expr);
    },
    /** Click the visible element matching a CSS selector and (optionally) its text. */
    async click(sel, text) {
      const ok = await page.eval(`(() => { const e = __f(${JSON.stringify(sel)}, ${JSON.stringify(text ?? null)}); if (!e) return false; e.scrollIntoView({block:'nearest'}); e.focus?.(); e.click(); return true; })()`);
      if (!ok) throw new Error(`nothing to click: ${sel} ${text ?? ''}`);
      await sleep(450);
    },
    /** Real mouse movement (for hover menus). */
    async hover(sel, text) {
      const r = await page.eval(`(() => { const e = __f(${JSON.stringify(sel)}, ${JSON.stringify(text ?? null)}); if (!e) return null; const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
      if (!r) throw new Error(`nothing to hover: ${sel} ${text ?? ''}`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r[0] - 3, y: r[1] });
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r[0], y: r[1] });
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
    async shot(name) {
      if (only && !only.has(name)) return;
      await sleep(500);
      const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.join(outDir, name + '.png'), Buffer.from(data, 'base64'));
      console.log('  ✓', name);
    },
  };
  return page;
}
// visible element by selector and text (exact text first, then prefix, then contains)
const HELPERS = `window.__f = (sel, text) => {
  const els = [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length);
  if (text == null) return els[0];
  const t = (e) => e.textContent.replace(/\\s+/g, ' ').trim();
  return els.find((e) => t(e) === text) || els.find((e) => t(e).startsWith(text)) || els.find((e) => t(e).includes(text));
}`;

// ---------------- demo data ----------------
const example = (name, code, method, url, body, status = 'OK') => ({
  name,
  code,
  status,
  header: [{ key: 'Content-Type', value: 'application/json' }],
  body: JSON.stringify(body, null, 2),
  originalRequest: { method, url: 'https://api.example.com' + url },
  _postman_previewlanguage: 'json',
});
const payments = [
  { id: 'pay_1042', amount: 4200, currency: 'EUR', status: 'succeeded', description: 'Order #1042', customer: 'cus_ada', created: '2026-11-20T09:14:03Z' },
  { id: 'pay_1041', amount: 1599, currency: 'EUR', status: 'succeeded', description: 'Order #1041', customer: 'cus_linus', created: '2026-11-20T08:51:47Z' },
];
const COLLECTION = {
  info: { name: 'Payments API', description: 'Demo API used in the Dispatch guide.\n\nAll requests go to the **Payments mock** server, so they work offline.', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
  auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{apiKey}}', type: 'string' }] },
  variable: [{ key: 'apiVersion', value: 'v1' }],
  item: [
    {
      name: 'Payments',
      item: [
        {
          name: 'List payments',
          request: { method: 'GET', url: { raw: '{{baseUrl}}/v1/payments?limit=2&status=succeeded', host: ['{{baseUrl}}'], path: ['v1', 'payments'], query: [{ key: 'limit', value: '2' }, { key: 'status', value: 'succeeded' }] } },
          event: [
            {
              listen: 'test',
              script: {
                exec: [
                  "pm.test('Status is 200', () => pm.response.to.have.status(200));",
                  "pm.test('Returns payments', () => pm.expect(pm.response.json().data).to.have.length.above(0));",
                  "pm.test('Every payment succeeded', () => pm.response.json().data.forEach((p) => pm.expect(p.status).to.eql('succeeded')));",
                  "pm.environment.set('lastPaymentId', pm.response.json().data[0].id);",
                ],
              },
            },
          ],
          response: [example('Two payments', 200, 'GET', '/v1/payments', { data: payments, has_more: true, next: '/v1/payments?after=pay_1041' })],
        },
        {
          name: 'Create payment',
          request: {
            method: 'POST',
            header: [
              { key: 'Content-Type', value: 'application/json' },
              { key: 'Idempotency-Key', value: '{{$guid}}' },
            ],
            body: { mode: 'raw', raw: '{\n  "amount": 4200,\n  "currency": "{{currency}}",\n  "description": "Order #1042",\n  "customer": "cus_ada"\n}', options: { raw: { language: 'json' } } },
            url: { raw: '{{baseUrl}}/v1/payments', host: ['{{baseUrl}}'], path: ['v1', 'payments'] },
          },
          event: [
            { listen: 'prerequest', script: { exec: ["pm.request.headers.upsert({ key: 'X-Request-Id', value: pm.variables.replaceIn('{{$guid}}') });"] } },
            { listen: 'test', script: { exec: ["pm.test('Created', () => pm.response.to.have.status(201));", "pm.test('Amount is echoed', () => pm.expect(pm.response.json().amount).to.eql(4200));"] } },
          ],
          response: [example('Created', 201, 'POST', '/v1/payments', payments[0], 'Created')],
        },
        {
          name: 'Get payment',
          request: { method: 'GET', url: { raw: '{{baseUrl}}/v1/payments/:id', host: ['{{baseUrl}}'], path: ['v1', 'payments', ':id'], variable: [{ key: 'id', value: '{{lastPaymentId}}' }] } },
          response: [example('Payment', 200, 'GET', '/v1/payments/:id', payments[0])],
        },
        {
          name: 'Refund payment',
          request: { method: 'POST', header: [{ key: 'Content-Type', value: 'application/json' }], body: { mode: 'raw', raw: '{\n  "amount": 4200\n}' }, url: { raw: '{{baseUrl}}/v1/payments/:id/refunds', host: ['{{baseUrl}}'], path: ['v1', 'payments', ':id', 'refunds'], variable: [{ key: 'id', value: 'pay_1042' }] } },
          response: [example('Refunded', 201, 'POST', '/v1/payments/:id/refunds', { id: 're_77', payment: 'pay_1042', amount: 4200, status: 'pending' }, 'Created')],
        },
      ],
    },
    {
      name: 'Customers',
      item: [
        {
          name: 'List customers',
          request: { method: 'GET', url: { raw: '{{baseUrl}}/v1/customers', host: ['{{baseUrl}}'], path: ['v1', 'customers'] } },
          event: [{ listen: 'test', script: { exec: ["pm.test('Status is 200', () => pm.response.to.have.status(200));"] } }],
          response: [example('Customers', 200, 'GET', '/v1/customers', { data: [{ id: 'cus_ada', name: 'Ada Lovelace', email: 'ada@example.com' }, { id: 'cus_linus', name: 'Linus Torvalds', email: 'linus@example.com' }] })],
        },
      ],
    },
    {
      name: 'Health check',
      request: { method: 'GET', auth: { type: 'noauth' }, url: { raw: '{{baseUrl}}/health', host: ['{{baseUrl}}'], path: ['health'] } },
      event: [{ listen: 'test', script: { exec: ["pm.test('Service is up', () => pm.expect(pm.response.json().status).to.eql('ok'));"] } }],
      response: [example('Healthy', 200, 'GET', '/health', { status: 'ok', version: '2026.11.3' })],
    },
  ],
};

async function seed(call, port) {
  const wid = (await call('GET', '/api/workspaces'))[0].id;
  const imp = await call('POST', `/api/ws/${wid}/import`, { text: JSON.stringify(COLLECTION) });
  const col = imp.collections[0];
  await call('PUT', `/api/ws/${wid}/mocks/payments-mock`, { id: 'payments-mock', name: 'Payments mock', collectionId: col.id, delay: 0 });
  await call('PUT', `/api/ws/${wid}/environments/env-staging`, {
    id: 'env-staging',
    name: 'Staging',
    values: [
      { id: 'v1', key: 'baseUrl', value: `http://localhost:${port}/mock/payments-mock`, initial: `http://localhost:${port}/mock/payments-mock`, type: 'default', enabled: true },
      { id: 'v2', key: 'apiKey', value: 'sk_test_demo_4eC39HqLyjWDarjtT1zdp7dc', initial: 'sk_test_demo_4eC39HqLyjWDarjtT1zdp7dc', type: 'secret', enabled: true },
      { id: 'v3', key: 'currency', value: 'EUR', initial: 'EUR', type: 'default', enabled: true },
    ],
  });
  await call('PUT', `/api/ws/${wid}/environments/env-prod`, {
    id: 'env-prod',
    name: 'Production',
    values: [
      { id: 'p1', key: 'baseUrl', value: 'https://api.example.com', initial: 'https://api.example.com', type: 'default', enabled: true },
      { id: 'p2', key: 'apiKey', value: '', initial: '', type: 'secret', enabled: true },
    ],
  });
  return { wid, col };
}

// ---------------- scenes ----------------
const tab = (p, text) => p.click('[role=tab]', text);
/** Open a sidebar item; collections and folders are left expanded (a click on them also toggles). */
async function tree(p, text) {
  await p.click('.tree-row', text);
  await p.eval(`(() => { const r = __f('.tree-row', ${JSON.stringify(text)}); const n = r && r.closest('.tree-node'); if (n && n.getAttribute('aria-expanded') === 'false') r.querySelector('.chev').click(); })()`);
  await sleep(250);
}
const closeModal = (p) => p.key('Escape', 'Escape', 0, 27);

async function chooseEnvironment(p, name) {
  await p.click('.env-switcher [title="Active environment"]');
  await p.click('.dd-menu [role=option]', name);
}
const rail = (p, name) => p.click('.rail-btn', name);

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  console.log('Starting servers…');
  start('sync', ['sync-server/main.js'], { SYNC_DATA: path.join(tmp, 'sync'), SYNC_PORT: String(SYNC), SYNC_SETUP_TOKEN: '' });
  start('alice', ['scripts/dev-preview.js'], { PORT: String(A), DISPATCH_DATA: path.join(tmp, 'alice') });
  start('bob', ['scripts/dev-preview.js'], { PORT: String(B), DISPATCH_DATA: path.join(tmp, 'bob') });
  await Promise.all([waitHttp(`http://localhost:${SYNC}/v1/health`), waitHttp(`http://localhost:${A}/api/health`), waitHttp(`http://localhost:${B}/api/health`)]);
  const p = await browser();

  console.log('First start (Bob, empty)…');
  await p.goto(`http://localhost:${B}/`);
  await p.shot('01-first-start');

  console.log('Demo data (Alice)…');
  const { wid, col: payCol } = await seed(alice, A);
  await p.goto(`http://localhost:${A}/`);
  await chooseEnvironment(p, 'Staging');
  await tree(p, 'Payments API');
  await p.shot('02-collection-overview');

  // a request and its response
  await tree(p, 'Payments');
  await tree(p, 'List payments');
  await p.click('.btn-send', 'Send');
  await p.waitFor("document.body.innerText.includes('200 OK')");
  await p.shot('03-request-response');
  // the same screen in the light theme, for the website's dark/light slider
  if (!only || only.has('03-request-response-light')) {
    await p.click('[title="Toggle theme"]');
    await p.shot('03-request-response-light');
    await p.click('[title="Toggle theme"]');
  }
  await tab(p, 'Test Results');
  await p.shot('04-test-results');
  await tab(p, 'Body');

  // POST body, headers and the generated code
  await tree(p, 'Create payment');
  await tab(p, 'Body');
  await p.click('.btn-send', 'Send');
  await p.waitFor("document.body.innerText.includes('201 Created')");
  await p.shot('05-post-body');
  await tab(p, 'Headers');
  await p.shot('06-headers');
  await p.click('[title="Code snippet"]');
  await p.shot('07-code-snippet');
  await p.click('[title="Code snippet"]');

  // path variables + variable hover
  await tree(p, 'Get payment');
  await tab(p, 'Params');
  await p.shot('08-path-variables');

  // authorization: inherited, and the collection's own
  await tab(p, 'Authorization');
  await p.shot('09-auth-inherited');
  await tree(p, 'Payments API');
  await tab(p, 'Authorization');
  await p.shot('10-auth-collection');

  // scripts
  await tree(p, 'List payments');
  await tab(p, 'Scripts');
  await p.click('[role=tab]', 'Post-response');
  await p.shot('11-scripts');

  // environments
  await rail(p, 'Environments');
  await tree(p, 'Staging');
  await p.shot('12-environment');
  await p.click('[title="Environment quick look"]');
  await p.shot('13-environment-quick-look');
  await p.click('[title="Environment quick look"]');
  await rail(p, 'Collections');

  // runner
  await tree(p, 'Payments API');
  await p.click('button', 'Run');
  await p.click('button', 'Run Payments API');
  await p.waitFor("document.body.innerText.includes('Completed')", 15000);
  await p.shot('14-runner');

  // history
  await rail(p, 'History');
  await p.shot('15-history');
  await rail(p, 'Mock');
  await p.click('.panel .tree-row', 'Payments mock');
  await p.shot('16-mock-server');
  await rail(p, 'Collections');

  // import, search, settings, menu, about
  await p.key('o', 'KeyO', 2, 79);
  await p.shot('17-import');
  await closeModal(p);
  await p.key('k', 'KeyK', 2, 75);
  await p.type('payment');
  await p.shot('18-search');
  await closeModal(p);
  await p.click('.app-menu-btn');
  await p.hover('.app-menu-main .menu-item', 'File');
  await p.shot('19-app-menu');
  await p.hover('.app-menu-main .menu-item', 'View');
  await p.shot('20-app-menu-view');
  await p.key('Escape', 'Escape', 0, 27);
  await p.key('Escape', 'Escape', 0, 27);
  await p.key(',', 'Comma', 2, 188);
  await p.shot('21-settings-general');
  await p.click('.modal [role=tab]', 'Proxy');
  await p.shot('22-settings-proxy');
  await p.click('.modal [role=tab]', 'Certificates');
  await p.shot('23-settings-certificates');
  await p.click('.modal [role=tab]', 'Data');
  await p.shot('24-settings-data');
  await closeModal(p);
  await p.click('.app-menu-btn');
  await p.hover('.app-menu-main .menu-item', 'Help');
  await p.click('.app-menu-sub .menu-item', 'About');
  await p.shot('25-about');
  await closeModal(p);

  // ---------------- sync: Alice sets up the server, shares with Bob's team ----------------
  console.log('Sync…');
  await p.click('.status-btn', 'Local only');
  await p.shot('26-sync-local-only');
  await p.click('button', 'Connect to a sync server');
  await p.click('input[placeholder^="http://sync"]');
  await p.type(`http://localhost:${SYNC}`);
  await p.click('button', 'Check');
  await p.waitFor("document.body.innerText.includes('new server')");
  await p.shot('27-sync-setup');
  await closeModal(p);
  // the rest of the setup through the same API the dialog uses
  const acct = await alice('POST', '/api/sync/connect', { server: `http://localhost:${SYNC}`, username: 'alice', password: 'alice-docs-pw', setup: true, org: 'Acme', name: 'Alice' });
  const orgId = acct.orgs?.[0]?.id || (await alice('GET', '/api/sync')).account.orgs[0].id;
  const bobUser = await alice('POST', `/api/sync/remote/orgs/${orgId}/members`, { username: 'bob', name: 'Bob', password: 'bob-docs-pw', role: 'member' });
  const team = await alice('POST', `/api/sync/remote/orgs/${orgId}/teams`, { name: 'Payments team' });
  await alice('PUT', `/api/sync/remote/teams/${team.id}/members/${bobUser.id}`);
  const link = await alice('POST', `/api/ws/${wid}/sync/link`, { name: 'Payments' });
  const remoteId = link.link?.remoteId || (await alice('GET', `/api/ws/${wid}/sync`)).link.remoteId;
  await alice('PUT', `/api/sync/remote/workspaces/${remoteId}/access`, { grants: [{ type: 'team', principal: team.id, role: 'editor' }] });
  await p.goto(`http://localhost:${A}/`);
  await p.click('.status-btn', 'Synced');
  await p.shot('28-sync-linked');
  await p.click('.modal [role=tab]', 'Sharing');
  await p.shot('29-sync-sharing');
  await p.click('.modal [role=tab]', 'Organization');
  await p.shot('30-sync-organization');
  await closeModal(p);

  // collection access: new collections are only for the people added to them. Bob first gets it as a Viewer.
  const collAccess = (body) => alice('PUT', `/api/sync/remote/workspaces/${remoteId}/collections/${payCol.id}/access`, body);
  await collAccess({ mode: 'closed', grants: [{ type: 'user', principal: bobUser.id, role: 'viewer' }] });
  await bob('POST', '/api/sync/connect', { server: `http://localhost:${SYNC}`, username: 'bob', password: 'bob-docs-pw' });
  const cloned = await bob('POST', '/api/sync/clone', { remoteId });
  const bobWid = cloned.id || cloned.wid || cloned.workspace?.id;
  await p.goto(`http://localhost:${B}/`);
  await p.click('.hdr-link', 'Workspaces');
  await p.click('.ws-switcher-item', 'Payments');
  await tree(p, 'Payments API');
  await tree(p, 'Payments');
  await tree(p, 'List payments');
  await p.waitFor("document.querySelector('.role-banner')");
  await p.shot('35-collection-viewer');

  // Alice gives the whole team the Editor role on it (its Access tab)
  await collAccess({ mode: 'closed', grants: [{ type: 'team', principal: team.id, role: 'editor' }] });
  await alice('POST', `/api/ws/${wid}/sync/now`);
  await p.goto(`http://localhost:${A}/`);
  await tree(p, 'Payments API');
  await p.click('[role=tab]', 'Access');
  await p.waitFor("document.querySelector('.access .data-table')");
  await p.shot('34-collection-access');
  await bob('POST', `/api/ws/${bobWid}/sync/now`);

  // both change the same URL: a conflict on Bob's side
  const edit = async (call, w, url) => {
    const st = await call('GET', `/api/ws/${w}/state`);
    const c = st.collections.find((x) => x.name === 'Payments API');
    const r = c.items[0].items.find((x) => x.name === 'List payments');
    r.url = url;
    await call('PUT', `/api/ws/${w}/collections/${c.id}`, c);
  };
  await edit(alice, wid, '{{baseUrl}}/v1/payments?limit=10');
  await alice('POST', `/api/ws/${wid}/sync/now`);
  await edit(bob, bobWid, '{{baseUrl}}/v2/payments?limit=2');
  const bobSync = await bob('POST', `/api/ws/${bobWid}/sync/now`);
  if (process.env.DOCS_DEBUG) console.log('clone', JSON.stringify(cloned).slice(0, 200), 'bob sync', JSON.stringify(bobSync).slice(0, 300));
  await p.goto(`http://localhost:${B}/`);
  await p.click('.hdr-link', 'Workspaces');
  await p.click('.ws-switcher-item', 'Payments');
  await p.waitFor("[...document.querySelectorAll('.status-btn')].some((b) => b.innerText.includes('conflict'))", 15000);
  await p.click('.status-btn', 'conflict');
  await p.click('button', 'Compare');
  await p.shot('31-sync-conflict');
  await closeModal(p);

  // light theme
  await p.goto(`http://localhost:${A}/`);
  await p.click('[title="Toggle theme"]');
  await tree(p, 'Payments API');
  await tree(p, 'Payments');
  await tree(p, 'List payments');
  await p.click('.btn-send', 'Send');
  await p.waitFor("document.body.innerText.includes('200 OK')");
  await p.shot('32-light-theme');
  await p.click('[title="Toggle theme"]');
  console.log('Done: ' + path.relative(root, outDir));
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
    process.exit(); // the DevTools connection would otherwise keep Node running
  });
