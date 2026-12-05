// Builds an HTML version of the guides in docs/*.md into docs/site/ (open docs/site/index.html).
//   npm run docs:site
// One page per guide, with navigation, an "On this page" list, search, light/dark theme, zoomable screenshots
// and copy buttons. The Markdown files stay the source: edit them, then run this again.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docs = path.join(root, 'docs');
const out = path.join(docs, 'site');
let brand = { productName: 'Portside', accentColor: '#ff6c37' };
try {
  brand = { ...brand, ...JSON.parse(fs.readFileSync(path.join(root, 'branding.json'), 'utf8')) };
} catch {}
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

const REPO_URL = 'https://github.com/owujib/portside';
const PAGES = [
  { file: 'README.md', html: 'index.html', title: 'Overview', icon: 'home' },
  { file: 'GETTING-STARTED.md', html: 'getting-started.html', title: 'Getting started', icon: 'start' },
  { file: 'FEATURES.md', html: 'features.html', title: 'Feature tour', icon: 'star' },
  { file: 'USER-GUIDE.md', html: 'user-guide.html', title: 'User guide', icon: 'user' },
  { file: 'PRO-COURSE.md', html: 'pro-course.html', title: 'Pro course', icon: 'play' },
  { file: 'FAQ.md', html: 'faq.html', title: 'FAQ', icon: 'help' },
  { file: 'SELF-HOSTING.md', html: 'self-hosting.html', title: 'Self-hosting', icon: 'server' },
  { file: 'CUSTOMIZING.md', html: 'customizing.html', title: 'Customizing', icon: 'brush' },
  { file: 'SYNC.md', html: 'sync.html', title: 'Sync reference', icon: 'sync' },
  { file: 'QA-REPORT.md', html: 'qa-report.html', title: 'QA report', icon: 'check' },
];
const ICONS = {
  start: 'M5 12h14M13 6l6 6-6 6',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z',
  help: 'M12 21a9 9 0 100-18 9 9 0 000 18zM9.5 9a2.5 2.5 0 015 .5c0 1.5-2.5 2-2.5 3.5M12 17h.01',
  home: 'M3 11l9-8 9 8M5 9v11h14V9',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  brush: 'M14 4l6 6-9 9H5v-6zM12 6l6 6',
  sync: 'M4 12a8 8 0 0114-5l2-2v6h-6l2-2a5 5 0 10.5 6',
  check: 'M4 12l5 5L20 6',
  play: 'M7 4l13 8-13 8z',
};
const icon = (n, s = 16) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[n]}"/></svg>`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// same ids as GitHub, so links like SELF-HOSTING.md#6-the-sync-server keep working
const slug = (t) => t.trim().toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\w\- ]/g, '').replace(/ /g, '-');
const mdToHtml = (href) => {
  const [p, a] = href.split('#');
  const page = PAGES.find((x) => x.file === p);
  if (page) return page.html + (a ? '#' + a : '');
  if (/^(images|video)\//.test(p)) return '../' + href;
  if (!/^[a-z]+:/i.test(p) && p && !p.startsWith('#')) return REPO_URL + '/blob/main/' + href.replace(/^(\.\.?\/)+/, ''); // files elsewhere in the repo: on GitHub
  return href;
};

function render(md) {
  const toc = [];
  const marked = new Marked({ gfm: true });
  marked.use({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const text = inner.replace(/<[^>]+>/g, '');
        const id = slug(text.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"'));
        if (depth === 2 || depth === 3) toc.push({ depth, id, text });
        return `<h${depth} id="${id}">${inner}${depth > 1 ? `<a class="anchor" href="#${id}" aria-label="Link to this section">#</a>` : ''}</h${depth}>\n`;
      },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens);
        const ext = /^https?:/i.test(href);
        return `<a href="${esc(mdToHtml(href))}"${title ? ` title="${esc(title)}"` : ''}${ext ? ' target="_blank" rel="noopener"' : ''}>${inner}</a>`;
      },
      image({ href, text }) {
        const src = mdToHtml(href);
        return `<figure class="shot"><button type="button" class="zoom" data-src="${esc(src)}" aria-label="Enlarge screenshot: ${esc(text)}"><img src="${esc(src)}" alt="${esc(text)}" loading="lazy"></button><figcaption>${esc(text)}</figcaption></figure>`;
      },
      code({ text, lang }) {
        return `<div class="code"><div class="code-bar"><span>${esc(lang || 'text')}</span><button type="button" class="copy">Copy</button></div><pre><code>${esc(text)}</code></pre></div>`;
      },
      table(token) {
        // default rendering, wrapped so wide tables scroll on small screens
        const head = token.header.map((c) => `<th${c.align ? ` style="text-align:${c.align}"` : ''}>${this.parser.parseInline(c.tokens)}</th>`).join('');
        const rows = token.rows.map((r) => `<tr>${r.map((c) => `<td${c.align ? ` style="text-align:${c.align}"` : ''}>${this.parser.parseInline(c.tokens)}</td>`).join('')}</tr>`).join('');
        return `<div class="table"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
      },
      blockquote({ tokens }) {
        return `<aside class="note">${this.parser.parse(tokens)}</aside>`;
      },
      listitem(item) {
        if (item.task) return `<li class="task"><input type="checkbox" disabled${item.checked ? ' checked' : ''}> ${this.parser.parse(item.tokens).replace(/^<p>|<\/p>\n?$/g, '')}</li>`;
        return false; // default
      },
    },
  });
  let html = marked.parse(md);
  // the first H1 becomes the page header; the "Contents" list duplicates the side table of contents
  const h1 = (html.match(/<h1[^>]*>(.*?)<\/h1>/s) || [])[1] || '';
  html = html.replace(/<h1[^>]*>.*?<\/h1>\n?/s, '');
  html = html.replace(/<p><strong>Contents<\/strong><\/p>\s*<ol>[\s\S]*?<\/ol>\s*(<hr>)?/, '');
  html = html.replace(/<aside class="note">(?:(?!<\/aside>)[\s\S])*site\/index\.html[\s\S]*?<\/aside>\s*/, ''); // "open the HTML version" note
  return { html, toc, title: h1.replace(/<[^>]+>/g, '') };
}

const CSS = `
:root{--accent:${brand.accentColor};--bg:#ffffff;--bg2:#f7f7f8;--bg3:#efeff1;--fg:#1d1d1f;--fg2:#55555c;--fg3:#86868d;--line:#e3e3e6;--code:#f4f4f6;--note:#fff7f2;--shadow:0 8px 30px rgba(0,0,0,.12)}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#1b1b1d;--bg2:#212123;--bg3:#2a2a2d;--fg:#ececee;--fg2:#b4b4ba;--fg3:#85858c;--line:#333337;--code:#262629;--note:#2a221e;--shadow:0 8px 30px rgba(0,0,0,.5)}}
:root[data-theme=dark]{--bg:#1b1b1d;--bg2:#212123;--bg3:#2a2a2d;--fg:#ececee;--fg2:#b4b4ba;--fg3:#85858c;--line:#333337;--code:#262629;--note:#2a221e;--shadow:0 8px 30px rgba(0,0,0,.5)}
*{box-sizing:border-box}html{scroll-padding-top:72px}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Inter,sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
header.top{position:sticky;top:0;z-index:20;display:flex;align-items:center;gap:16px;height:56px;padding:0 20px;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:10px;font-weight:650;color:var(--fg);white-space:nowrap}.brand:hover{text-decoration:none}
.brand .logo{width:26px;height:26px;border-radius:50%;background:var(--accent);display:grid;place-items:center;color:#fff}
.site-link{color:var(--fg2);font-weight:550;font-size:14px;padding:6px 10px;border-radius:8px;white-space:nowrap}.site-link:hover{color:var(--fg);background:var(--bg3);text-decoration:none}.site-link.dl{background:var(--accent);color:#fff}.site-link.dl:hover{color:#fff;background:var(--accent);filter:brightness(1.08)}
.brand small{font-weight:500;color:var(--fg3);font-size:12px}
.search{position:relative;margin-left:auto;width:min(340px,40vw)}
.search input{width:100%;height:34px;border:1px solid var(--line);border-radius:8px;background:var(--bg2);color:var(--fg);padding:0 12px 0 34px;font:inherit;font-size:14px}
.search input:focus{outline:2px solid color-mix(in srgb,var(--accent) 55%,transparent);border-color:transparent}
.search svg{position:absolute;left:10px;top:9px;color:var(--fg3)}
.results{position:absolute;top:40px;left:0;right:0;max-height:60vh;overflow:auto;background:var(--bg);border:1px solid var(--line);border-radius:10px;box-shadow:var(--shadow);padding:6px;display:none}
.results.open{display:block}.results a{display:block;padding:7px 10px;border-radius:6px;color:var(--fg)}.results a:hover,.results a.hl{background:var(--bg3);text-decoration:none}
.results small{display:block;color:var(--fg3);font-size:12px}.results .none{padding:10px;color:var(--fg3);font-size:14px}
.icon-btn{border:1px solid var(--line);background:var(--bg2);color:var(--fg2);width:34px;height:34px;border-radius:8px;display:grid;place-items:center;cursor:pointer}
.icon-btn:hover{color:var(--fg)}.menu-btn{display:none}
.layout{display:grid;grid-template-columns:250px minmax(0,1fr) 230px;max-width:1440px;margin:0 auto}
nav.side{position:sticky;top:56px;height:calc(100vh - 56px);overflow:auto;padding:24px 14px;border-right:1px solid var(--line)}
nav.side a{display:flex;align-items:center;gap:10px;padding:8px 12px;border-radius:8px;color:var(--fg2);font-weight:500;font-size:14px}
nav.side a:hover{background:var(--bg3);color:var(--fg);text-decoration:none}
nav.side a.active{background:color-mix(in srgb,var(--accent) 14%,transparent);color:var(--accent)}
nav.side .sub{margin:2px 0 10px 22px;border-left:1px solid var(--line);padding-left:8px}
nav.side .sub a{font-weight:400;font-size:13px;padding:4px 10px}
main{padding:36px 48px 80px;min-width:0}
.page-head{margin-bottom:28px;padding-bottom:22px;border-bottom:1px solid var(--line)}
.page-head .kicker{color:var(--accent);font-weight:600;font-size:13px;text-transform:uppercase;letter-spacing:.06em}
.page-head h1{font-size:34px;line-height:1.2;margin:6px 0 0;letter-spacing:-.02em}
article h2{font-size:24px;margin:48px 0 12px;padding-top:8px;letter-spacing:-.01em}
article h3{font-size:18px;margin:30px 0 8px}
article h4{font-size:15px;margin:22px 0 6px}
article .anchor{margin-left:8px;color:var(--fg3);opacity:0;font-weight:400}article h2:hover .anchor,article h3:hover .anchor{opacity:1}
article p,article li{color:var(--fg)}article ul,article ol{padding-left:22px}article li{margin:4px 0}
article hr{border:0;border-top:1px solid var(--line);margin:36px 0}
code{font:13px/1.5 ui-monospace,"JetBrains Mono",Consolas,monospace;background:var(--code);padding:2px 6px;border-radius:5px}
.code{margin:16px 0;border:1px solid var(--line);border-radius:10px;overflow:hidden;background:var(--code)}
.code-bar{display:flex;justify-content:space-between;align-items:center;padding:6px 12px;border-bottom:1px solid var(--line);font-size:12px;color:var(--fg3)}
.code-bar button{border:0;background:none;color:var(--fg2);cursor:pointer;font:inherit;font-weight:600}.code-bar button:hover{color:var(--accent)}
.code pre{margin:0;padding:14px 16px;overflow:auto}.code pre code{background:none;padding:0;font-size:13px}
.table{overflow-x:auto;margin:16px 0;border:1px solid var(--line);border-radius:10px}
table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;padding:9px 14px;border-bottom:1px solid var(--line);vertical-align:top}
th{background:var(--bg2);font-weight:600;white-space:nowrap}tr:last-child td{border-bottom:0}
.note{margin:18px 0;padding:12px 16px;border-left:3px solid var(--accent);background:var(--note);border-radius:0 8px 8px 0}.note p{margin:4px 0}
.shot{margin:22px 0}.shot .zoom{display:block;width:100%;padding:0;border:1px solid var(--line);border-radius:10px;overflow:hidden;background:none;cursor:zoom-in;box-shadow:0 2px 10px rgba(0,0,0,.08)}
.shot img{display:block;width:100%;height:auto}.shot figcaption{margin-top:8px;font-size:13px;color:var(--fg3);text-align:center}
.task{list-style:none;margin-left:-20px}.task input{margin-right:6px}
aside.toc{position:sticky;top:56px;height:calc(100vh - 56px);overflow:auto;padding:30px 18px;font-size:13px}
aside.toc .t{font-weight:600;color:var(--fg2);margin-bottom:8px;text-transform:uppercase;letter-spacing:.06em;font-size:11px}
aside.toc a{display:block;padding:3px 0 3px 10px;color:var(--fg3);border-left:2px solid transparent}
aside.toc a.l3{padding-left:22px}aside.toc a:hover{color:var(--fg);text-decoration:none}aside.toc a.on{color:var(--accent);border-color:var(--accent)}
.pager{display:flex;justify-content:space-between;gap:16px;margin-top:56px;padding-top:24px;border-top:1px solid var(--line)}
.pager a{flex:1;padding:14px 18px;border:1px solid var(--line);border-radius:10px;color:var(--fg)}.pager a:hover{border-color:var(--accent);text-decoration:none}
.pager small{display:block;color:var(--fg3);font-size:12px}.pager .next{text-align:right}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px;margin:8px 0 28px}
.card{display:block;padding:18px;border:1px solid var(--line);border-radius:12px;color:var(--fg);background:var(--bg2)}
.card:hover{border-color:var(--accent);text-decoration:none}.card .ic{width:36px;height:36px;border-radius:9px;display:grid;place-items:center;background:color-mix(in srgb,var(--accent) 15%,transparent);color:var(--accent);margin-bottom:10px}
.card b{display:block;font-size:16px}.card span{color:var(--fg2);font-size:14px}
.lightbox{position:fixed;inset:0;z-index:50;background:rgba(0,0,0,.82);display:none;align-items:center;justify-content:center;padding:24px;cursor:zoom-out}
.lightbox.open{display:flex}.lightbox img{max-width:100%;max-height:100%;border-radius:8px;box-shadow:var(--shadow)}
footer{margin-top:40px;color:var(--fg3);font-size:13px}
@media (max-width:1180px){.layout{grid-template-columns:240px minmax(0,1fr)}aside.toc{display:none}}
@media (max-width:820px){.layout{display:block}.menu-btn{display:grid}nav.side{display:none;position:fixed;top:56px;left:0;right:0;bottom:0;z-index:15;background:var(--bg);height:auto;border:0}
nav.side.open{display:block}main{padding:24px 16px 60px}.page-head h1{font-size:27px}.brand small{display:none}.search{width:auto;flex:1}}
@media print{header.top,nav.side,aside.toc,.pager{display:none}.layout{display:block}main{padding:0}}
`;

const JS = `
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  // theme
  const root = document.documentElement;
  try { const t = localStorage.getItem('docs-theme'); if (t) root.dataset.theme = t; } catch {}
  $('#theme').onclick = () => {
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    try { localStorage.setItem('docs-theme', root.dataset.theme); } catch {}
  };
  // mobile menu
  $('#menu').onclick = () => $('nav.side').classList.toggle('open');
  // copy buttons
  $$('.copy').forEach((b) => (b.onclick = async () => {
    const text = b.closest('.code').querySelector('code').innerText;
    try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; } catch { b.textContent = 'Select and copy'; }
    setTimeout(() => (b.textContent = 'Copy'), 1500);
  }));
  // zoomable screenshots
  const lb = $('.lightbox');
  $$('.zoom').forEach((z) => (z.onclick = () => { lb.querySelector('img').src = z.dataset.src; lb.querySelector('img').alt = z.querySelector('img').alt; lb.classList.add('open'); }));
  lb.onclick = () => lb.classList.remove('open');
  addEventListener('keydown', (e) => e.key === 'Escape' && lb.classList.remove('open'));
  // "On this page" follows the scroll
  const links = $$('aside.toc a');
  const heads = links.map((a) => document.getElementById(a.hash.slice(1))).filter(Boolean);
  const spy = () => {
    let cur = heads[0];
    for (const h of heads) if (h.getBoundingClientRect().top < 120) cur = h;
    links.forEach((a) => a.classList.toggle('on', cur && a.hash === '#' + cur.id));
  };
  addEventListener('scroll', spy, { passive: true }); spy();
  // search over every section of every page
  const input = $('#q'), box = $('.results');
  let hits = [], hi = -1;
  const show = () => {
    const q = input.value.trim().toLowerCase();
    if (!q) return box.classList.remove('open');
    const words = q.split(/\\s+/);
    // sections whose title matches come first, then those that mention the words most often
    const score = (s) => words.reduce((n, w) => n + (s.t.toLowerCase().includes(w) ? 100 : 0) + s.k.split(w).length - 1, 0);
    hits = window.DOCS_INDEX.filter((s) => words.every((w) => s.k.includes(w)))
      .map((s) => [score(s), s]).sort((a, b) => b[0] - a[0]).map((x) => x[1]).slice(0, 12);
    hi = hits.length ? 0 : -1;
    box.innerHTML = hits.length ? hits.map((s, i) => '<a href="' + s.u + '"' + (i === 0 ? ' class="hl"' : '') + '>' + s.t + '<small>' + s.p + '</small></a>').join('') : '<div class="none">No section matches “' + input.value.replace(/</g, '&lt;') + '”</div>';
    box.classList.add('open');
  };
  input.oninput = show;
  input.onkeydown = (e) => {
    const as = $$('a', box);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); hi = (hi + (e.key === 'ArrowDown' ? 1 : -1) + as.length) % as.length; as.forEach((a, i) => a.classList.toggle('hl', i === hi)); }
    if (e.key === 'Enter' && as[hi]) location.href = as[hi].href;
    if (e.key === 'Escape') { input.value = ''; box.classList.remove('open'); }
  };
  addEventListener('click', (e) => !e.target.closest('.search') && box.classList.remove('open'));
  addEventListener('keydown', (e) => { if (e.key === '/' && document.activeElement !== input) { e.preventDefault(); input.focus(); } });
})();
`;

function layout(page, body, toc, title, index) {
  const i = PAGES.indexOf(page);
  const prev = PAGES[i - 1];
  const next = PAGES[i + 1];
  const nav = PAGES.map((p) => `<a href="${p.html}"${p === page ? ' class="active" aria-current="page"' : ''}>${icon(p.icon)}${esc(p.title)}</a>${p === page && toc.length ? `<div class="sub">${toc.filter((t) => t.depth === 2).map((t) => `<a href="#${t.id}">${t.text}</a>`).join('')}</div>` : ''}`).join('');
  const tocHtml = toc.length ? `<div class="t">On this page</div>${toc.map((t) => `<a class="l${t.depth}" href="#${t.id}">${t.text}</a>`).join('')}` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${esc(brand.productName)} docs</title>
<meta name="description" content="${esc(brand.productName)} documentation: ${esc(page.title)}">
<link rel="icon" href="icon.png">
<style>${CSS}</style>
</head>
<body>
<header class="top">
  <button class="icon-btn menu-btn" id="menu" aria-label="Menu"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M3 12h18M3 18h18"/></svg></button>
  <a class="brand" href="index.html"><span class="logo"><svg width="14" height="14" viewBox="0 0 32 32"><path d="M9 16h11l-4-4m4 4l-4 4" stroke="white" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></span>${esc(brand.productName)} <small>docs · v${esc(version)}</small></a>
  <div class="search"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg><input id="q" type="search" placeholder="Search the docs  ( / )" autocomplete="off" aria-label="Search the docs"><div class="results" role="listbox"></div></div>
  <a class="site-link" href="../">Website</a><a class="site-link dl" href="../#download">Download</a>
  <button class="icon-btn" id="theme" aria-label="Switch light or dark theme"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg></button>
</header>
<div class="layout">
  <nav class="side" aria-label="Guides">${nav}</nav>
  <main>
    <div class="page-head"><div class="kicker">${esc(page.title)}</div><h1>${esc(title)}</h1></div>
    <article>${body}</article>
    <div class="pager">${prev ? `<a href="${prev.html}"><small>← Previous</small>${esc(prev.title)}</a>` : '<span></span>'}${next ? `<a class="next" href="${next.html}"><small>Next →</small>${esc(next.title)}</a>` : '<span></span>'}</div>
    <footer>Generated from <code>docs/${esc(page.file)}</code> by <code>scripts/build-docs-site.mjs</code>.</footer>
  </main>
  <aside class="toc">${tocHtml}</aside>
</div>
<div class="lightbox" role="dialog" aria-label="Screenshot"><img alt=""></div>
<script>window.DOCS_INDEX=${JSON.stringify(index).replace(/</g, '\\u003c')};</script>
<script>${JS}</script>
</body>
</html>
`;
}

// overview page: cards for the guides instead of the plain table
function cards() {
  const blurb = {
    'user-guide.html': 'Install, send requests, collections, environments, auth, scripts, runner, mocks, team sharing.',
    'pro-course.html': 'Hands-on lessons with a companion collection and a narrated video: from first request to tests in CI.',
    'self-hosting.html': 'Roll out to a company: desktop app, team server, sync server, accounts, security, backups.',
    'customizing.html': 'Your name, colours and icon, company-wide defaults, theme, limits, extending the code.',
    'sync.html': 'What is synced, the security model and the full sync protocol.',
    'qa-report.html': 'How version 2 was verified, what was fixed, what is not verified.',
  };
  return `<div class="cards">${PAGES.slice(1)
    .map((p) => `<a class="card" href="${p.html}"><div class="ic">${icon(p.icon, 18)}</div><b>${esc(p.title)}</b><span>${blurb[p.html]}</span></a>`)
    .join('')}</div>`;
}

fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(path.join(root, 'client', 'public', 'icon.png'), path.join(out, 'icon.png'));
const rendered = PAGES.map((p) => ({ p, ...render(fs.readFileSync(path.join(docs, p.file), 'utf8')) }));
// search index: one entry per section, with its text
const index = [];
for (const { p, html, title } of rendered) {
  const parts = html.split(/(?=<h[23] id=")/);
  for (const part of parts) {
    const m = part.match(/^<h[23] id="([^"]+)">(.*?)<a class="anchor"/s);
    const t = m ? m[2].replace(/<[^>]+>/g, '') : title;
    const text = part.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    index.push({ u: p.html + (m ? '#' + m[1] : ''), t: esc(t), p: esc(p.title), k: (t + ' ' + text).toLowerCase().slice(0, 4000) });
  }
}
for (const { p, html, toc, title } of rendered) {
  let body = html;
  if (p.html === 'index.html') body = body.replace(/<h2 id="where-to-start">/, cards() + '<h2 id="where-to-start">');
  fs.writeFileSync(path.join(out, p.html), layout(p, body, toc, title, index));
}
console.log(`Wrote ${PAGES.length} pages to ${path.relative(root, out)}${path.sep} (open index.html)`);
