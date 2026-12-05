// Renders the website's social preview image (site/og.png, 1200x630) from its screenshots and logo.
//   node scripts/site-images.mjs [--check <dir>]
// --check also saves desktop and phone screenshots of the whole page to <dir>, to look over the layout.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { browser as startBrowser, sleep } from './video-kit.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4701;
const BASE = `http://localhost:${PORT}/`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'portside-site-'));
const procs = [];
const checkArg = process.argv.indexOf('--check');
const checkDir = checkArg > 0 ? path.resolve(root, process.argv[checkArg + 1]) : null;

const OG = `<!doctype html><meta charset=utf-8><style>
  *{box-sizing:border-box} body{margin:0;width:1200px;height:630px;overflow:hidden;background:#121212;color:#ececec;
  font-family:Inter,'Segoe UI',system-ui,sans-serif;position:relative}
  .glow{position:absolute;inset:0;background:radial-gradient(ellipse 60% 70% at 20% 30%,#ff6c3740,transparent 70%)}
  .txt{position:absolute;left:64px;top:70px;width:540px}
  .brand{display:flex;align-items:center;gap:14px;font-size:30px;font-weight:800;margin-bottom:46px}
  h1{font-size:56px;line-height:1.04;letter-spacing:-.03em;margin:0 0 26px;font-weight:800}
  h1 span{background:linear-gradient(90deg,#ff6c37,#ff9a6b);-webkit-background-clip:text;color:transparent}
  p{font-size:24px;line-height:1.45;color:#a1a1a1;margin:0}
  .pill{position:absolute;left:64px;bottom:56px;display:flex;gap:10px}
  .pill span{border:1px solid #333;border-radius:99px;padding:7px 16px;font-size:18px;color:#cfcfcf}
  img.shot{position:absolute;left:620px;top:90px;width:900px;border-radius:14px;border:1px solid #ffffff22;box-shadow:0 30px 80px #000}
</style>
<div class=glow></div>
<div class=txt>
  <div class=brand><img src="icon.png" width=48 height=48> Portside</div>
  <h1>Your API client.<br><span>On your machine.</span></h1>
  <p>Free and open source. Postman-compatible, no account, no cloud.</p>
</div>
<div class=pill><span>Windows</span><span>macOS</span><span>Linux</span><span>MIT</span></div>
<img class=shot src="shots/request.png">`;

async function main() {
  procs.push(spawn(process.execPath, ['scripts/serve-site.mjs'], { cwd: root, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' }));
  for (let i = 0; i < 100 && !(await fetch(BASE).then((r) => r.ok, () => false)); i++) await sleep(100);
  const p = await startBrowser({ tmp, procs });
  await p.goto(BASE, 'document.body');

  // social preview
  await p.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 630, deviceScaleFactor: 1, mobile: false });
  const { frameTree } = await p.send('Page.getFrameTree');
  await p.send('Page.setDocumentContent', { frameId: frameTree.frame.id, html: OG });
  await sleep(800);
  const og = await p.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(root, 'site', 'og.png'), Buffer.from(og.data, 'base64'));
  console.log('wrote site/og.png');

  if (checkDir) {
    fs.mkdirSync(checkDir, { recursive: true });
    for (const [name, width, height, mobile] of [['desktop', 1440, 900, false], ['phone', 390, 844, true]]) {
      await p.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
      await p.goto(BASE, 'document.body');
      await p.eval(`document.documentElement.style.scrollBehavior='auto'; document.querySelectorAll('img[loading=lazy]').forEach(i=>i.loading='eager'); document.querySelectorAll('.reveal').forEach(e=>{e.style.transition='none';e.classList.add('in')}); 1`);
      await sleep(1500);
      const h = await p.eval('document.documentElement.scrollHeight');
      for (let y = 0, i = 1; y < h; y += height, i++) {
        await p.eval(`scrollTo(0, ${y}); 1`);
        await sleep(250);
        const s = await p.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(checkDir, `${name}-${String(i).padStart(2, '0')}.png`), Buffer.from(s.data, 'base64'));
      }
    }
    console.log('layout screenshots in ' + checkDir);
  }
}

main()
  .catch((e) => {
    console.error(e.stack || e.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const x of procs) x.kill();
    await sleep(400);
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
    } catch {}
    process.exit();
  });
