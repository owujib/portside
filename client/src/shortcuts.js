// Keyboard shortcuts. The keydown handler (App.jsx) and the Shortcuts dialog both read this list.
// keys: "mod+k" (mod = Ctrl, or Cmd on macOS), "mod+shift+t", "mod+1"; run(state, event) returns false to let the key through.
import { useStore } from './store.js';
import { copyAsCurl } from './copyRequest.js';
import { ZOOM, quitApp } from './appActions.js';

const activeTab = (s) => s.tabs.find((t) => t.id === s.activeTabId);
const focusUrl = () => {
  const el = document.querySelector('input[placeholder="Enter URL or paste text"], .url-input input, input[placeholder^="Enter URL"]');
  if (!el) return false;
  el.focus();
  el.select?.();
};

export const SHORTCUTS = [
  {
    group: 'Requests',
    keys: 'mod+enter',
    label: 'Send request',
    run: (s) => {
      // an open request editor validates first (like its Send button); other tabs send directly
      const detail = { tabId: s.activeTabId, handled: false };
      window.dispatchEvent(new CustomEvent('dispatch:send', { detail }));
      if (!detail.handled) s.send();
    },
  },
  { group: 'Requests', keys: 'mod+s', label: 'Save', run: (s) => s.saveTab() },
  { group: 'Requests', keys: 'mod+l', label: 'Focus the URL bar', run: () => focusUrl() },
  {
    group: 'Requests',
    keys: 'mod+shift+c',
    label: 'Copy request as cURL',
    run: (s) => {
      const t = activeTab(s);
      if (!t || t.kind !== 'request') return false;
      copyAsCurl(t.draft, t.collectionId);
    },
  },
  { group: 'Tabs', keys: 'mod+t', label: 'New request tab', run: (s) => s.newRequestTab('request') },
  { group: 'Tabs', keys: 'mod+w', label: 'Close tab', run: (s) => s.activeTabId && s.closeTab(s.activeTabId) },
  { group: 'Tabs', keys: 'mod+shift+w', label: 'Close all tabs', run: (s) => s.closeTabs(s.tabs.map((t) => t.id)) },
  { group: 'Tabs', keys: 'mod+shift+t', label: 'Reopen closed tab', run: (s) => s.reopenClosedTab() },
  { group: 'Tabs', keys: 'mod+tab', label: 'Next tab', run: (s) => cycle(s, 1) },
  { group: 'Tabs', keys: 'mod+shift+tab', label: 'Previous tab', run: (s) => cycle(s, -1) },
  { group: 'Tabs', keys: 'mod+1 … mod+8', label: 'Go to tab 1–8', match: (k, e) => mod(e) && !e.shiftKey && /^[1-8]$/.test(k), run: (s, e) => goTab(s, Number(e.key) - 1) },
  { group: 'Tabs', keys: 'mod+9', label: 'Go to last tab', run: (s) => goTab(s, s.tabs.length - 1) },
  { group: 'App', keys: 'mod+k', label: 'Search everything', run: (s) => s.openModal({ type: 'search' }) },
  { group: 'App', keys: 'mod+o', label: 'Import', run: (s) => s.openModal({ type: 'import' }) },
  { group: 'App', keys: 'mod+,', label: 'Settings', run: (s) => s.openModal({ type: 'settings' }) },
  { group: 'App', keys: 'mod+`', label: 'Toggle console', run: (s) => s.toggleConsole() },
  { group: 'App', keys: 'mod+\\', label: 'Toggle sidebar', run: (s) => s.setSidebarCollapsed(!s.sidebarCollapsed) },
  { group: 'App', keys: 'mod+=', label: 'Zoom in', match: (k, e) => mod(e) && (k === '=' || k === '+'), run: () => ZOOM.step(1) },
  { group: 'App', keys: 'mod+-', label: 'Zoom out', match: (k, e) => mod(e) && (k === '-' || k === '_'), run: () => ZOOM.step(-1) },
  { group: 'App', keys: 'mod+0', label: 'Actual size', match: (k, e) => mod(e) && !e.shiftKey && k === '0', run: () => ZOOM.set(1) },
  { group: 'App', keys: 'mod+q', label: 'Quit (desktop app)', run: () => void quitApp() },
  { group: 'App', keys: 'mod+/', label: 'Keyboard shortcuts (outside code editors, where it toggles a comment)', run: (s) => (document.activeElement?.closest?.('.cm-editor') ? false : s.openModal({ type: 'shortcuts' })) },
  {
    group: 'Response',
    keys: 'mod+f',
    label: 'Find in response (when focus is not in an editor)',
    run: (s) => {
      const el = document.activeElement;
      if (!activeTab(s)?.result?.response || el?.closest?.('.cm-editor, input, textarea')) return false;
      window.dispatchEvent(new Event('dispatch:find-response'));
    },
  },
];

/** Shown in the dialog but handled elsewhere (sidebar, editors). */
export const OTHER_SHORTCUTS = [
  { group: 'Sidebar', keys: 'F2', label: 'Rename the selected item' },
  { group: 'Sidebar', keys: 'mod+d', label: 'Duplicate the selected item' },
  { group: 'Sidebar', keys: 'Delete', label: 'Delete the selected item' },
  { group: 'Editors', keys: '{{', label: 'Variable autocomplete' },
  { group: 'Editors', keys: 'mod+space', label: 'Script autocomplete (pm.*)' },
  { group: 'Editors', keys: 'Paste a cURL command into the URL bar', label: 'Import it as a request' },
];

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const mod = (e) => (isMac ? e.metaKey : e.ctrlKey);
function cycle(s, d) {
  const n = s.tabs.length;
  if (!n) return;
  const i = s.tabs.findIndex((t) => t.id === s.activeTabId);
  s.activateTab(s.tabs[(i + d + n) % n].id);
}
function goTab(s, i) {
  const t = s.tabs[i];
  if (!t) return false;
  s.activateTab(t.id);
}

function matches(def, e) {
  const k = e.key.toLowerCase();
  if (def.match) return def.match(k, e);
  const parts = def.keys.split('+');
  const key = parts.pop();
  const want = { mod: parts.includes('mod'), shift: parts.includes('shift'), alt: parts.includes('alt') };
  return mod(e) === want.mod && e.shiftKey === want.shift && e.altKey === want.alt && k === key;
}

export function handleShortcut(e) {
  if (!(e.ctrlKey || e.metaKey)) return;
  const def = SHORTCUTS.find((d) => matches(d, e));
  if (!def) return;
  const s = useStore.getState();
  if (def.run(s, e) === false) return;
  e.preventDefault();
}

/** "mod+shift+t" -> "Ctrl + Shift + T" (or ⌘ on macOS) */
export function keyLabel(keys) {
  if (!/mod|shift|alt/.test(keys)) return keys;
  return keys
    .split(/\s*…\s*/)
    .map((k) =>
      k
        .split('+')
        .map((p) => (p === 'mod' ? (isMac ? '⌘' : 'Ctrl') : p === 'shift' ? 'Shift' : p === 'alt' ? (isMac ? '⌥' : 'Alt') : p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1)))
        .join(' + ')
    )
    .join(' … ');
}
