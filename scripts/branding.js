// Product name, colours and the desktop app's folder name, read from branding.json at build time.
// Used by the UI build (client/vite.config.js), the icon (scripts/make-icon.js) and the desktop build
// (scripts/build-exe.js). See docs/CUSTOMIZING.md.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_BRANDING = {
  productName: 'Dispatch',
  companyName: 'Dispatch',
  description: 'Self-hosted API client',
  accentColor: '#ff6c37',
  accentHoverColor: '#e05320',
  appFolderName: 'Dispatch',
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HEX = /^#[0-9a-f]{6}$/i;

export function loadBranding() {
  let b = {};
  try {
    b = JSON.parse(fs.readFileSync(path.join(root, 'branding.json'), 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`branding.json: ${e.message}`);
  }
  const out = { ...DEFAULT_BRANDING, ...b };
  for (const k of ['accentColor', 'accentHoverColor']) if (!HEX.test(out[k])) throw new Error(`branding.json: ${k} must look like #ff6c37`);
  for (const k of ['productName', 'appFolderName']) if (!String(out[k]).trim() || /[\/:*?"<>|]/.test(out[k])) throw new Error(`branding.json: ${k} must be a plain name (no \ / : * ? " < > |)`);
  return out;
}

export const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
/** File name for the desktop binary: the product name without spaces. */
export const binaryName = (b, platform = process.platform) => b.productName.replace(/\s+/g, '') + (platform === 'win32' ? '.exe' : '');
