// Dispatch website: download button for the visitor's system, tabs, copy buttons, theme slider, zoomable screenshots.
const REPO = 'owujib/self-rest';
const DL = `https://github.com/${REPO}/releases/latest/download/`;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// ---- which system is this? ----
async function detectOS() {
  const ua = navigator.userAgent;
  let os = /Windows/i.test(ua) ? 'windows' : /Mac OS X|Macintosh/i.test(ua) ? 'mac' : /Linux|X11|CrOS/i.test(ua) && !/Android/i.test(ua) ? 'linux' : null;
  if (/iPhone|iPad|Android/i.test(ua)) os = null;
  let arm = false;
  try {
    const h = await navigator.userAgentData?.getHighEntropyValues?.(['architecture']);
    if (h?.architecture) arm = h.architecture === 'arm';
    else if (os === 'mac') arm = true; // Safari and Firefox don't say; most Macs sold since 2020 are Apple silicon
  } catch {
    if (os === 'mac') arm = true;
  }
  return { os, arm };
}

const TARGETS = {
  windows: { key: 'windows', file: 'Dispatch-windows-x64.exe', label: 'Download for Windows', meta: 'Windows 10 and 11 · x64' },
  'mac-arm': { key: 'mac-arm', file: 'Dispatch-macos-arm64.dmg', label: 'Download for Mac', meta: 'Apple silicon · macOS 13.5 or later' },
  'mac-intel': { key: 'mac-intel', file: 'Dispatch-macos-x64.dmg', label: 'Download for Mac (Intel)', meta: 'Intel · macOS 13.5 or later' },
  linux: { key: 'linux', file: 'Dispatch-linux-x64.tar.gz', label: 'Download for Linux', meta: 'x64 · .tar.gz' },
  'linux-arm': { key: 'linux-arm', file: 'Dispatch-linux-arm64.tar.gz', label: 'Download for Linux (arm64)', meta: 'arm64 · .tar.gz' },
};
const ICONS = {
  windows: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 5.5l7.5-1v7H3zm0 13l7.5 1v-7H3zm8.5 1.2L21 21v-8.5h-9.5zm0-15.4v7.2H21V3z"/></svg>',
  mac: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M16.4 12.6c0-2.5 2-3.7 2.1-3.8-1.2-1.7-3-1.9-3.6-2-1.5-.2-3 .9-3.8.9-.8 0-2-.9-3.3-.9-1.7 0-3.3 1-4.2 2.5-1.8 3.1-.5 7.7 1.3 10.2.8 1.2 1.8 2.6 3.1 2.5 1.2 0 1.7-.8 3.2-.8s1.9.8 3.2.8c1.3 0 2.2-1.2 3-2.4.9-1.4 1.3-2.7 1.3-2.8 0 0-2.6-1-2.6-4.2zM14 5.1c.7-.8 1.1-1.9 1-3.1-1 0-2.2.7-2.9 1.5-.6.7-1.2 1.9-1 3 1.1.1 2.2-.6 2.9-1.4z"/></svg>',
  linux: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2c-2.2 0-3.5 1.9-3.5 4.4 0 1.4.3 2.3-.6 3.6-1 1.5-2.9 3.9-2.9 6.6 0 .6.1 1.1.4 1.6-.6.4-1.4.6-1.4 1.4 0 1 1.9 1.1 3.2 1.6 1 .4 1.7.8 2.6.8.8 0 1.4-.5 1.8-1h1.8c.4.5 1 1 1.8 1 .9 0 1.6-.4 2.6-.8 1.3-.5 3.2-.6 3.2-1.6 0-.8-.8-1-1.4-1.4.3-.5.4-1 .4-1.6 0-2.7-1.9-5.1-2.9-6.6-.9-1.3-.6-2.2-.6-3.6C15.5 3.9 14.2 2 12 2zm-1.6 3.6c.4 0 .7.5.7 1.1s-.3 1-.7 1-.7-.4-.7-1 .3-1.1.7-1.1zm3.2 0c.4 0 .7.5.7 1.1s-.3 1-.7 1-.7-.4-.7-1 .3-1.1.7-1.1zM12 8.6c.9 0 2 .6 2 1s-1.1 1-2 1-2-.6-2-1 1.1-1 2-1z"/></svg>',
};

(async () => {
  const { os, arm } = await detectOS();
  const t = os === 'windows' ? TARGETS.windows : os === 'mac' ? TARGETS[arm ? 'mac-arm' : 'mac-intel'] : os === 'linux' ? TARGETS[arm ? 'linux-arm' : 'linux'] : null;
  if (!t) return; // phones and unknown systems: the button goes to the releases page
  const a = $('[data-primary]');
  a.href = DL + t.file;
  $('[data-primary-label]').textContent = t.label;
  $('[data-os-icon]').innerHTML = ICONS[os];
  $('[data-primary-meta]').textContent = t.meta;
  $(`.dl[data-os="${t.key}"]`)?.classList.add('mine');
})();

// ---- latest version, from GitHub (the page has a fallback written in) ----
fetch(`https://api.github.com/repos/${REPO}/releases/latest`)
  .then((r) => (r.ok ? r.json() : null))
  .then((rel) => {
    if (!rel?.tag_name) return;
    const v = rel.tag_name.replace(/^v/, '');
    $$('[data-version]').forEach((el) => (el.textContent = v));
  })
  .catch(() => {});

// ---- tabs ----
for (const list of $$('[role="tablist"]')) {
  const panels = list.nextElementSibling;
  const tabs = $$('[role="tab"]', list);
  tabs.forEach((tab) =>
    tab.addEventListener('click', () => {
      tabs.forEach((x) => x.setAttribute('aria-selected', String(x === tab)));
      $$('[data-panel]', panels).forEach((p) => (p.hidden = p.dataset.panel !== tab.dataset.tab));
    })
  );
}
// the install tab follows the visitor's system
detectOS().then(({ os }) => {
  const id = { windows: 'i-win', mac: 'i-mac', linux: 'i-linux' }[os];
  if (id) $(`[data-tab="${id}"]`)?.click();
});

// ---- copy buttons ----
for (const b of $$('[data-copy]')) {
  b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
      b.textContent = 'Copied';
    } catch {
      b.textContent = 'Press Ctrl+C';
    }
    setTimeout(() => (b.textContent = 'Copy'), 1600);
  });
}

// ---- dark/light comparison ----
for (const c of $$('[data-compare]')) {
  const input = $('input', c);
  input.addEventListener('input', () => c.style.setProperty('--pos', input.value + '%'));
}

// ---- zoomable screenshots ----
document.addEventListener('click', (e) => {
  const img = e.target.closest('.shot img');
  if (!img) return;
  const box = document.createElement('div');
  box.className = 'lightbox';
  box.innerHTML = `<img src="${img.getAttribute('src')}" alt="">`;
  $('img', box).alt = img.alt;
  const close = () => (box.remove(), document.removeEventListener('keydown', esc));
  const esc = (ev) => ev.key === 'Escape' && close();
  box.addEventListener('click', close);
  document.addEventListener('keydown', esc);
  document.body.append(box);
});

// ---- fade sections in as they scroll into view ----
if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const io = new IntersectionObserver(
    (entries) => entries.forEach((en) => en.isIntersecting && (en.target.classList.add('in'), io.unobserve(en.target))),
    { rootMargin: '0px 0px -10% 0px' }
  );
  for (const el of $$('.feature, .head, .duo, .grid3, .grid4, .list2, .compare, .tab-panels, .two, details, .dl-grid')) {
    el.classList.add('reveal');
    io.observe(el);
  }
}
