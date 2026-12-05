// Application menu (File / Edit / View / Help), like the ☰ menu of Postman's desktop app.
// The desktop exe runs in a chromeless browser window, so this is the app's only menu bar.
// Menu clicks never take the keyboard focus, so Edit commands act on the field you were typing in.
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../store.js';
import { Icon, Modal } from './ui.jsx';
import { keyLabel } from '../shortcuts.js';
import { ZOOM, appInfo, quitApp, revealFolder as reveal } from '../appActions.js';
import { NAME } from '../brand.js';

const edit = (cmd) => () => document.execCommand(cmd);
async function paste() {
  try {
    const text = await navigator.clipboard.readText();
    if (text) document.execCommand('insertText', false, text);
  } catch {
    useStore.getState().toast('Paste with Ctrl+V: this window may not read the clipboard', 'error');
  }
}
function toggleFullScreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}

function sections(s, info) {
  const active = s.tabs.find((t) => t.id === s.activeTabId);
  return [
    {
      label: 'File',
      items: [
        { label: 'New request', keys: 'mod+t', run: () => s.newRequestTab('request') },
        { label: 'New collection', run: () => s.createCollection('New Collection').then((c) => s.openItem(c.id, c.id)) },
        { label: 'New environment', run: () => s.createEnvironment('New Environment') },
        { label: 'New WebSocket request', run: () => s.newRequestTab('ws') },
        { divider: true },
        { label: 'Import…', keys: 'mod+o', run: () => s.openModal({ type: 'import' }) },
        { label: 'Workspaces and export…', run: () => s.openModal({ type: 'workspaces' }) },
        { divider: true },
        { label: 'Settings', keys: 'mod+,', run: () => s.openModal({ type: 'settings' }) },
        { label: 'Sync…', run: () => s.openModal({ type: 'sync' }) },
        { divider: true },
        { label: 'Save', keys: 'mod+s', run: () => s.saveTab(), disabled: !active },
        { label: 'Close tab', keys: 'mod+w', run: () => s.closeTab(s.activeTabId), disabled: !active },
        info?.canQuit && { divider: true },
        info?.canQuit && { label: `Quit ${NAME}`, keys: 'mod+q', run: () => quitApp() },
      ],
    },
    {
      label: 'Edit',
      items: [
        { label: 'Undo', keys: 'mod+z', run: edit('undo') },
        { label: 'Redo', keys: 'mod+y', run: edit('redo') },
        { divider: true },
        { label: 'Cut', keys: 'mod+x', run: edit('cut') },
        { label: 'Copy', keys: 'mod+c', run: edit('copy') },
        { label: 'Paste', keys: 'mod+v', run: paste },
        { label: 'Select all', keys: 'mod+a', run: edit('selectAll') },
        { divider: true },
        { label: 'Find in response', keys: 'mod+f', run: () => window.dispatchEvent(new Event('portside:find-response')), disabled: !active?.result?.response },
        { label: 'Search everything', keys: 'mod+k', run: () => s.openModal({ type: 'search' }) },
      ],
    },
    {
      label: 'View',
      items: [
        { label: s.sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar', keys: 'mod+\\', run: () => s.setSidebarCollapsed(!s.sidebarCollapsed) },
        { label: s.consoleOpen ? 'Hide console' : 'Show console', keys: 'mod+`', run: () => s.toggleConsole() },
        { label: s.theme === 'dark' ? 'Light theme' : 'Dark theme', run: () => s.setTheme(s.theme === 'dark' ? 'light' : 'dark') },
        { divider: true },
        { label: 'Zoom in', keys: 'mod+=', run: () => ZOOM.step(1) },
        { label: 'Zoom out', keys: 'mod+-', run: () => ZOOM.step(-1) },
        { label: `Actual size (${Math.round(ZOOM.get() * 100)}%)`, keys: 'mod+0', run: () => ZOOM.set(1), disabled: ZOOM.get() === 1 },
        { divider: true },
        { label: document.fullscreenElement ? 'Exit full screen' : 'Full screen', keys: 'F11', run: toggleFullScreen },
        { label: 'Reload window', keys: 'mod+r', run: () => location.reload() },
      ],
    },
    {
      label: 'Help',
      items: [
        { label: 'Keyboard shortcuts', keys: 'mod+/', run: () => s.openModal({ type: 'shortcuts' }) },
        { divider: true },
        info?.canReveal && { label: 'Open data folder', run: () => reveal('data') },
        info?.canReveal && info?.logsDir && { label: 'Open logs folder', run: () => reveal('logs') },
        info?.canReveal && { divider: true },
        { label: `About ${NAME}`, run: () => s.openModal({ type: 'about' }) },
      ],
    },
  ].map((sec) => ({ ...sec, items: sec.items.filter(Boolean) }));
}

export function useAppInfo() {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    appInfo().then(setInfo, () => {});
  }, []);
  return info;
}

export default function AppMenu() {
  const [open, setOpen] = useState(false);
  const [sec, setSec] = useState(0); // highlighted section
  const [item, setItem] = useState(-1); // highlighted item in the open submenu (-1: none)
  const [sub, setSub] = useState(false); // submenu open
  const btn = useRef(null);
  const panel = useRef(null);
  const info = useAppInfo();
  // re-render when labels depend on state (Show/Hide sidebar, theme, zoom…)
  useStore((s) => s.theme);
  useStore((s) => s.sidebarCollapsed);
  useStore((s) => s.consoleOpen);
  useStore((s) => s.activeTabId);
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((n) => n + 1);
    window.addEventListener('portside:zoom', f);
    return () => window.removeEventListener('portside:zoom', f);
  }, []);
  const list = sections(useStore.getState(), info);
  const items = list[sec]?.items || [];
  const enabled = (i) => items[i] && !items[i].divider && !items[i].disabled;

  const close = () => (setOpen(false), setSub(false), setItem(-1));
  const run = (it) => {
    if (!it || it.divider || it.disabled) return;
    close();
    it.run();
  };
  const toggle = () => (open ? close() : (setOpen(true), setSec(0), setSub(false), setItem(-1)));

  // Alt on its own opens the menu, like a Windows menu bar
  useEffect(() => {
    let alone = false;
    const down = (e) => (alone = e.key === 'Alt' && !e.ctrlKey && !e.shiftKey && !e.metaKey);
    const up = (e) => {
      if (e.key === 'Alt' && alone) {
        e.preventDefault();
        setOpen((o) => !o);
        setSec(0);
        setSub(true);
        setItem(0);
      }
      alone = false;
    };
    const other = (e) => e.key !== 'Alt' && (alone = false);
    window.addEventListener('keydown', down, true);
    window.addEventListener('keydown', other, true);
    window.addEventListener('keyup', up, true);
    return () => (window.removeEventListener('keydown', down, true), window.removeEventListener('keydown', other, true), window.removeEventListener('keyup', up, true));
  }, []);

  // keyboard navigation while open; the focused field keeps focus, so keys are captured here
  useEffect(() => {
    if (!open) return;
    const next = (from, d) => {
      for (let i = 1; i <= items.length; i++) {
        const j = (from + d * i + items.length * 2) % items.length;
        if (enabled(j)) return j;
      }
      return from;
    };
    const key = (e) => {
      const k = e.key;
      const handled = {
        Escape: () => (sub ? (setSub(false), setItem(-1)) : close()),
        ArrowDown: () => (sub ? setItem(next(item, 1)) : setSec((sec + 1) % list.length)),
        ArrowUp: () => (sub ? setItem(next(item < 0 ? 0 : item, -1)) : setSec((sec - 1 + list.length) % list.length)),
        ArrowRight: () => (sub ? (setSec((sec + 1) % list.length), setItem(0)) : (setSub(true), setItem(next(-1, 1)))),
        ArrowLeft: () => (sub ? (setSub(false), setItem(-1)) : close()),
        Enter: () => (sub ? run(items[item]) : (setSub(true), setItem(next(-1, 1)))),
      }[k];
      if (!handled) return;
      e.preventDefault();
      e.stopPropagation();
      handled();
    };
    const outside = (e) => !panel.current?.contains(e.target) && !btn.current?.contains(e.target) && close();
    window.addEventListener('keydown', key, true);
    document.addEventListener('mousedown', outside, true);
    return () => (window.removeEventListener('keydown', key, true), document.removeEventListener('mousedown', outside, true));
  }, [open, sub, sec, item, items.length]);

  // first item of a submenu opened from the keyboard must be selectable
  useEffect(() => {
    if (sub && item >= 0 && !enabled(item)) setItem(items.findIndex((_, i) => enabled(i)));
  }, [sec]);

  const r = btn.current?.getBoundingClientRect();
  const keep = (e) => e.preventDefault(); // menu clicks do not steal the focus
  return (
    <>
      <button ref={btn} type="button" className={`hdr-icon app-menu-btn ${open ? 'open' : ''}`} title="Menu (Alt)" aria-label="Application menu" aria-haspopup="menu" aria-expanded={open} onMouseDown={keep} onClick={toggle}>
        <Icon name="menu" size={16} />
      </button>
      {open &&
        r &&
        createPortal(
          <div ref={panel} className="app-menu" style={{ left: r.left, top: r.bottom + 4 }} onMouseDown={keep}>
            <div className="menu app-menu-main" role="menubar" aria-orientation="vertical">
              {list.map((x, i) => (
                <button
                  key={x.label}
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={sub && sec === i}
                  className={`menu-item ${sec === i ? 'hl' : ''}`}
                  onMouseEnter={() => (setSec(i), setSub(true), setItem(-1))}
                  onClick={() => (setSec(i), setSub(true))}
                >
                  <span>{x.label}</span>
                  <Icon name="chevronRight" size={12} />
                </button>
              ))}
            </div>
            {sub && (
              <div className="menu app-menu-sub" role="menu" aria-label={list[sec].label} style={{ top: sec * 32 }}>
                {items.map((it, i) =>
                  it.divider ? (
                    <div key={i} className="menu-divider" />
                  ) : (
                    <button key={it.label} type="button" role="menuitem" disabled={it.disabled} className={`menu-item ${item === i ? 'hl' : ''}`} onMouseEnter={() => setItem(i)} onClick={() => run(it)}>
                      <span>{it.label}</span>
                      {it.keys && <span className="menu-hint">{keyLabel(it.keys)}</span>}
                    </button>
                  )
                )}
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  );
}

export function AboutModal({ close }) {
  const info = useAppInfo();
  const row = (k, v, action) => (
    <tr>
      <th>{k}</th>
      <td className="mono">{v ?? '—'}</td>
      <td>{action}</td>
    </tr>
  );
  const diag = info ? `${NAME} ${info.version} (${info.desktop ? 'desktop app' : 'server'}) at ${location.origin}\nNode ${info.node} on ${info.platform}\nData: ${info.dataDir}${info.logsDir ? `\nLogs: ${info.logsDir}` : ''}` : '';
  return (
    <Modal
      title={`About ${NAME}`}
      onClose={close}
      width={560}
      footer={
        <>
          <button className="btn btn-sm" disabled={!info} onClick={() => navigator.clipboard?.writeText(diag).then(() => useStore.getState().toast('Copied'))}>
            Copy details
          </button>
          <button className="btn btn-sm btn-primary" onClick={close}>
            Close
          </button>
        </>
      }
    >
      <p>A self-hosted API client in the spirit of Postman. Everything stays on this computer unless you link a workspace to a sync server you run yourself.</p>
      {info ? (
        <table className="about-table">
          <tbody>
            {row('Version', info.version)}
            {row('Runs as', info.desktop ? 'Desktop app' : 'Local server in a browser')}
            {row('Address', location.origin, <button className="link-btn" onClick={() => navigator.clipboard?.writeText(location.origin).then(() => useStore.getState().toast('Address copied'))}>Copy</button>)}
            {row('Node.js', `${info.node} (${info.platform})`)}
            {row('Data', info.dataDir, info.canReveal && <button className="link-btn" onClick={() => reveal('data')}>Open</button>)}
            {info.logsDir && row('Logs', info.logsDir, info.canReveal && <button className="link-btn" onClick={() => reveal('logs')}>Open</button>)}
          </tbody>
        </table>
      ) : (
        <p className="hint">Loading…</p>
      )}
    </Modal>
  );
}
