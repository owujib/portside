// Puts the website and the docs together in one folder, ready to host anywhere (Netlify, GitHub Pages, any static host):
//   build/website/            the landing page (site/)
//   build/website/docs/       the HTML docs (docs/site)
//   build/website/images/     screenshots used by the docs
//   build/website/video/      the video tutorials
//
//   npm run site:build                                     -> build/website
//   SITE_URL=https://portside.netlify.app npm run site:build   (the address used in link previews)
// On Netlify, netlify.toml runs this and publishes build/website; Netlify's own URL is picked up automatically.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'build', 'website');
const DEFAULT_URL = 'https://owujib.github.io/portside';
// Netlify sets URL (the site's main address) during builds
const siteUrl = (process.env.SITE_URL || process.env.URL || DEFAULT_URL).replace(/\/+$/, '');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.cpSync(path.join(root, 'site'), out, { recursive: true });
fs.cpSync(path.join(root, 'docs', 'site'), path.join(out, 'docs'), { recursive: true });
fs.cpSync(path.join(root, 'docs', 'images'), path.join(out, 'images'), { recursive: true });
fs.cpSync(path.join(root, 'docs', 'video'), path.join(out, 'video'), { recursive: true });
fs.writeFileSync(path.join(out, '.nojekyll'), ''); // GitHub Pages: serve files as they are

// link previews (og:image, og:url) need the full address the site is served from
if (siteUrl !== DEFAULT_URL) {
  const index = path.join(out, 'index.html');
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replaceAll(DEFAULT_URL, siteUrl));
}

let size = 0;
let count = 0;
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else (size += fs.statSync(p).size), count++;
  }
})(out);
console.log(`Website in ${path.relative(root, out)}: ${count} files, ${(size / 1048576).toFixed(1)} MB, for ${siteUrl}`);
