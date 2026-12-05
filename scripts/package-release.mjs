// Turns the app made by build-exe.js into the download for this OS, in release/dist/:
//   Windows -> Portside-<version>-windows-x64.exe
//   macOS   -> Portside-<version>-macos-<arm64|x64>.dmg   (Portside.app inside, ad-hoc signed)
//   Linux   -> Portside-<version>-linux-<x64|arm64>.tar.gz (binary, icon, .desktop file, install.sh)
// It also writes a stable-named copy (Portside-windows-x64.exe, ...) so links to
// releases/latest/download/<name> never change between versions.
//   node scripts/build-exe.js && node scripts/package-release.mjs
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadBranding, binaryName } from './branding.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const brand = loadBranding();
const name = brand.productName.replace(/[^\w.-]/g, '');
const bin = path.join(root, 'release', binaryName(brand));
const dist = path.join(root, 'release', 'dist');
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const os = { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform];
if (!os) throw new Error('Unsupported platform ' + process.platform);
if (!fs.existsSync(bin)) throw new Error(`${path.relative(root, bin)} not found: run node scripts/build-exe.js first`);

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed`);
}
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
const stage = path.join(root, 'build', 'package');
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

let file;
if (os === 'windows') {
  file = `${name}-${pkg.version}-windows-${arch}.exe`;
  fs.copyFileSync(bin, path.join(dist, file));
} else if (os === 'macos') {
  // Portside.app/Contents/{Info.plist, MacOS/Portside, Resources/icon.icns}
  const app = path.join(stage, `${brand.productName}.app`);
  const contents = path.join(app, 'Contents');
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(contents, 'Resources'), { recursive: true });
  fs.copyFileSync(bin, path.join(contents, 'MacOS', name));
  fs.chmodSync(path.join(contents, 'MacOS', name), 0o755);
  // icon: assets/icon.png (512px, from make-icon.js) -> iconset -> icns
  const iconset = path.join(stage, 'icon.iconset');
  fs.mkdirSync(iconset);
  const sizes = { icon_16x16: 16, 'icon_16x16@2x': 32, icon_32x32: 32, 'icon_32x32@2x': 64, icon_128x128: 128, 'icon_128x128@2x': 256, icon_256x256: 256, 'icon_256x256@2x': 512, icon_512x512: 512 };
  for (const [n, s] of Object.entries(sizes)) {
    sh('sips', ['-z', String(s), String(s), path.join(root, 'assets', 'icon.png'), '--out', path.join(iconset, `${n}.png`)], { stdio: 'ignore' });
  }
  sh('iconutil', ['-c', 'icns', iconset, '-o', path.join(contents, 'Resources', 'icon.icns')]);
  const id = `io.github.${(brand.appFolderName || name).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  fs.writeFileSync(
    path.join(contents, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>${brand.productName}</string>
  <key>CFBundleDisplayName</key><string>${brand.productName}</string>
  <key>CFBundleIdentifier</key><string>${id}</string>
  <key>CFBundleExecutable</key><string>${name}</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${pkg.version}</string>
  <key>CFBundleVersion</key><string>${pkg.version}</string>
  <key>LSMinimumSystemVersion</key><string>13.5</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
`
  );
  sh('codesign', ['--force', '--deep', '--sign', '-', app]); // ad-hoc: not notarized, see the FAQ on the website
  // disk image with an Applications shortcut to drag onto
  const dmgDir = path.join(stage, 'dmg');
  fs.mkdirSync(dmgDir);
  sh('ditto', [app, path.join(dmgDir, path.basename(app))]);
  fs.symlinkSync('/Applications', path.join(dmgDir, 'Applications'));
  file = `${name}-${pkg.version}-macos-${arch}.dmg`;
  // hdiutil's own size guess can come out too small for a large binary ("No space left on device"): give it room
  const bytes = (function size(p) {
    const st = fs.lstatSync(p);
    return st.isDirectory() ? fs.readdirSync(p).reduce((n, e) => n + size(path.join(p, e)), 0) : st.size;
  })(dmgDir);
  const mb = Math.ceil((bytes / 1048576) * 1.25) + 40;
  sh('hdiutil', ['create', '-volname', brand.productName, '-srcfolder', dmgDir, '-fs', 'HFS+', '-size', `${mb}m`, '-ov', '-format', 'UDZO', path.join(dist, file)]);
} else {
  const dirName = `${name}-${pkg.version}-linux-${arch}`;
  const dir = path.join(stage, dirName);
  fs.mkdirSync(dir);
  const lower = name.toLowerCase();
  fs.copyFileSync(bin, path.join(dir, name));
  fs.chmodSync(path.join(dir, name), 0o755);
  fs.copyFileSync(path.join(root, 'assets', 'icon.png'), path.join(dir, `${lower}.png`));
  fs.writeFileSync(
    path.join(dir, `${lower}.desktop`),
    `[Desktop Entry]\nType=Application\nName=${brand.productName}\nComment=${brand.description || 'API client'}\nExec=${name}\nIcon=${lower}\nCategories=Development;Network;\nTerminal=false\n`
  );
  const install = `#!/bin/sh
# Installs ${brand.productName} for the current user: ~/.local/bin, the app menu entry and the icon.
set -e
cd "$(dirname "$0")"
mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/512x512/apps"
install -m 755 ${name} "$HOME/.local/bin/${name}"
install -m 644 ${lower}.png "$HOME/.local/share/icons/hicolor/512x512/apps/${lower}.png"
sed "s|^Exec=.*|Exec=$HOME/.local/bin/${name}|" ${lower}.desktop > "$HOME/.local/share/applications/${lower}.desktop"
echo "Installed. Open ${brand.productName} from your app menu, or run: ~/.local/bin/${name}"
echo "It opens in Chrome, Chromium, Edge or Brave in app mode, so one of those should be installed."
`;
  fs.writeFileSync(path.join(dir, 'install.sh'), install, { mode: 0o755 });
  file = `${dirName}.tar.gz`;
  sh('tar', ['-czf', path.join(dist, file), '-C', stage, dirName]);
}

// stable name for releases/latest/download/<name>
const stable = file.replace(`-${pkg.version}-`, '-');
fs.copyFileSync(path.join(dist, file), path.join(dist, stable));
fs.rmSync(stage, { recursive: true, force: true });
for (const f of fs.readdirSync(dist)) console.log(`release/dist/${f}  (${(fs.statSync(path.join(dist, f)).size / 1048576).toFixed(1)} MB)`);
