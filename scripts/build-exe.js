// Builds a single-file Portside app for the OS it runs on: a Node single executable with the server and UI embedded.
//   Windows -> release/Portside.exe   macOS -> release/Portside (ad-hoc signed)   Linux -> release/Portside
// Each platform must be built on that platform (it embeds the Node binary that runs this script).
//   node scripts/build-exe.js [--skip-ui] [--out release/Other.exe]
// Steps: build UI -> bundle desktop/main.js (+server) with esbuild -> SEA blob with UI assets
//        -> copy node.exe, set icon/version info -> inject blob -> mark as GUI app (no console window).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as esbuild from 'esbuild';
import { loadBranding, binaryName } from './branding.js';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const work = path.join(root, 'build', 'exe');
const outDir = path.join(root, 'release');
const brand = loadBranding(); // branding.json
const exeName = binaryName(brand);
const outArg = process.argv.indexOf('--out');
const out = outArg > 0 ? path.resolve(root, process.argv[outArg + 1]) : path.join(outDir, exeName);
const step = (m) => console.log(`\x1b[38;5;209m▸\x1b[0m ${m}`);

const major = Number(process.versions.node.split('.')[0]);
const minor = Number(process.versions.node.split('.')[1]);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Node ${process.versions.node} is too old: building Portside needs Node 22.13 or newer (built-in SQLite and single executables).`);
  process.exit(1);
}
const isMac = process.platform === 'darwin';

function sh(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed`);
}

fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

// 1. UI + icon
if (!process.argv.includes('--skip-ui')) {
  step('Building UI');
  sh('npm', ['run', 'build', '--silent']);
}
sh('node', ['scripts/make-icon.js']); // in the branding colour

// 2. bundle the desktop entry + server into one CommonJS file
step('Bundling server');
await esbuild.build({
  entryPoints: [path.join(root, 'desktop', 'entry.js')],
  outfile: path.join(work, 'app.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  minify: true,
  keepNames: true,
  legalComments: 'none',
  logLevel: 'warning',
  external: ['bufferutil', 'utf-8-validate'],
  define: {
    'import.meta.url': '__portside_meta_url',
    'process.env.PORTSIDE_VERSION_INFO': JSON.stringify(pkg.version),
    __BRAND__: JSON.stringify({ productName: brand.productName, appFolderName: brand.appFolderName }),
  },
  banner: { js: "const __portside_meta_url = require('url').pathToFileURL(__filename).href;" },
});

// 3. SEA config with every UI file as an asset
step('Packing UI assets');
const dist = path.join(root, 'client', 'dist');
const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else files.push(path.relative(dist, p).split(path.sep).join('/'));
  }
})(dist);
const hash = crypto.createHash('sha256');
for (const f of files.sort()) hash.update(f).update(fs.readFileSync(path.join(dist, f)));
const manifest = { version: pkg.version, hash: pkg.version + '-' + hash.digest('hex').slice(0, 12), files };
fs.writeFileSync(path.join(work, 'ui-manifest.json'), JSON.stringify(manifest));
const assets = { 'ui-manifest.json': path.join(work, 'ui-manifest.json') };
for (const f of files) assets['ui/' + f] = path.join(dist, f);
const seaConfig = path.join(work, 'sea-config.json');
fs.writeFileSync(
  seaConfig,
  JSON.stringify({ main: path.join(work, 'app.cjs'), output: path.join(work, 'sea-prep.blob'), disableExperimentalSEAWarning: true, useCodeCache: true, assets }, null, 2)
);
step('Creating single-executable blob');
const r = spawnSync(process.execPath, ['--experimental-sea-config', seaConfig], { stdio: 'inherit' });
if (r.status !== 0) throw new Error('SEA blob generation failed');

// 4. executable: copy node, brand it, inject
step(`Writing ${path.relative(root, out)}`);
fs.rmSync(out, { force: true });
fs.copyFileSync(process.execPath, out);
if (process.platform === 'win32') {
  const { rcedit } = require('rcedit');
  const v = pkg.version.split('-')[0] + '.0';
  await rcedit(out, {
    icon: path.join(root, 'assets', 'icon.ico'),
    'file-version': v,
    'product-version': v,
    'version-string': {
      ProductName: brand.productName,
      FileDescription: `${brand.productName} API client`,
      CompanyName: brand.companyName,
      InternalName: brand.productName,
      OriginalFilename: exeName,
      LegalCopyright: '',
    },
  });
}
if (isMac) sh('codesign', ['--remove-signature', out]);
const { inject } = require('postject');
await inject(out, 'NODE_SEA_BLOB', fs.readFileSync(path.join(work, 'sea-prep.blob')), {
  sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  machoSegmentName: process.platform === 'darwin' ? 'NODE_SEA' : undefined,
});

// macOS refuses to run a modified binary until it is signed again; an ad-hoc signature is enough locally
if (isMac) sh('codesign', ['--sign', '-', out]);
if (process.platform !== 'win32') fs.chmodSync(out, 0o755);

// 5. Windows: switch the PE subsystem from console (3) to GUI (2) so no terminal window appears
if (process.platform === 'win32') {
  const fd = fs.openSync(out, 'r+');
  const buf = Buffer.alloc(4096);
  fs.readSync(fd, buf, 0, 4096, 0);
  const peOffset = buf.readUInt32LE(0x3c);
  if (buf.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') throw new Error('Not a PE file');
  const subsystemOffset = peOffset + 24 + 68;
  const gui = Buffer.alloc(2);
  gui.writeUInt16LE(2);
  fs.writeSync(fd, gui, 0, 2, subsystemOffset);
  fs.closeSync(fd);
}

const mb = (fs.statSync(out).size / 1048576).toFixed(1);
step(`Done: ${path.relative(root, out)} (${mb} MB, Node ${process.versions.node}, ${files.length} UI files)`);
