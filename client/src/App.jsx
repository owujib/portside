import React, { useEffect, useRef, useState } from 'react';
import { useStore, LS } from './store.js';
import Sidebar from './components/Sidebar.jsx';
import TabBar from './components/TabBar.jsx';
import RequestEditor from './components/RequestEditor.jsx';
import WsEditor from './components/WsEditor.jsx';
import Runner from './components/Runner.jsx';
import { CollectionEditor, EnvironmentEditor, ExampleEditor, MockEditor, MonitorEditor } from './components/Editors.jsx';
import Modals from './components/Modals.jsx';
import ConsolePanel from './components/ConsolePanel.jsx';
import WorkspaceSwitcher from './components/WorkspaceSwitcher.jsx';
import { Icon, IconButton, Splitter, useMenu, Empty } from './components/ui.jsx';

function TabContent() {
  const tab = useStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const s = useStore.getState();
  if (!tab)
    return (
      <div className="welcome">
        <Empty icon="send" title="Dispatch">
          A self-hosted API client. Everything stays on this machine.
        </Empty>
        <div className="welcome-actions">
          <button className="btn btn-primary" onClick={() => s.newRequestTab('request')}>
            New HTTP request
          </button>
          <button className="btn" onClick={() => s.newRequestTab('request', { name: 'GraphQL Request', method: 'POST', body: { mode: 'graphql', graphql: { query: 'query {\n  \n}', variables: '{}' } } })}>
            New GraphQL request
          </button>
          <button className="btn" onClick={() => s.newRequestTab('ws')}>
            New WebSocket
          </button>
          <button className="btn" onClick={() => s.openModal({ type: 'import' })}>
            Import
          </button>
        </div>
        <div className="hint">Tip: paste a cURL command straight into the URL bar. Press Ctrl+Enter to send.</div>
      </div>
    );
  const key = tab.id;
  switch (tab.kind) {
    case 'request':
      return <RequestEditor key={key} tab={tab} />;
    case 'ws':
      return <WsEditor key={key} tab={tab} />;
    case 'collection':
    case 'folder':
      return <CollectionEditor key={key} tab={tab} />;
    case 'environment':
    case 'globals':
      return <EnvironmentEditor key={key} tab={tab} />;
    case 'runner':
      return <Runner key={key} tab={tab} />;
    case 'example':
      return <ExampleEditor key={key} tab={tab} />;
    case 'mock':
      return <MockEditor key={key} tab={tab} />;
    case 'monitor':
      return <MonitorEditor key={key} tab={tab} />;
    default:
      return null;
  }
}

function Header() {
  const workspaces = useStore((s) => s.workspaces);
  const wid = useStore((s) => s.wid);
  const theme = useStore((s) => s.theme);
  const s = useStore.getState();
  const [openMenu, menu] = useMenu();
  const [wsAnchor, setWsAnchor] = useState(null);
  const ws = workspaces.find((w) => w.id === wid);
  return (
    <header className="header">
      <div className="header-left">
        <div className="logo" title="Dispatch">
          <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden="true">
            <circle cx="16" cy="16" r="15" fill="var(--accent)" />
            <path d="M9 16h11l-4-4m4 4l-4 4" stroke="white" strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <button className="hdr-link" onClick={() => useStore.setState({ activeTabId: null })}>
          Home
        </button>
        <button className={`hdr-link ${wsAnchor ? 'open' : ''}`} aria-haspopup="dialog" aria-expanded={!!wsAnchor} onClick={(e) => setWsAnchor(wsAnchor ? null : e.currentTarget)}>
          Workspaces <Icon name="chevronDown" size={11} />
        </button>
        {wsAnchor && <WorkspaceSwitcher anchor={wsAnchor} onClose={() => setWsAnchor(null)} />}
      </div>
      <button className="hdr-search" onClick={() => s.openModal({ type: 'search' })}>
        <Icon name="search" size={13} />
        <span>Search {ws?.name || 'workspace'}</span>
        <kbd>Ctrl K</kbd>
      </button>
      <div className="header-right">
        <IconButton icon={theme === 'dark' ? 'sun' : 'moon'} title="Toggle theme" onClick={() => s.setTheme(theme === 'dark' ? 'light' : 'dark')} />
        <IconButton
          icon="settings"
          title="Settings"
          onClick={(e) =>
            openMenu(
              e.currentTarget,
              [
                { label: 'Settings', onClick: () => s.openModal({ type: 'settings' }), hint: 'Ctrl+,' },
                { label: 'Cookies', onClick: () => s.openModal({ type: 'cookies' }) },
                { label: 'Vault', onClick: () => s.openModal({ type: 'vault' }) },
                { label: 'Keyboard shortcuts', onClick: () => s.openModal({ type: 'shortcuts' }) },
              ],
              'right'
            )
          }
        />
      </div>
      {menu}
    </header>
  );
}

function useNarrow() {
  const q = '(max-width: 760px)';
  const [narrow, setNarrow] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    // collapsing for a narrow window is temporary: widening restores the saved preference
    const on = () => {
      setNarrow(m.matches);
      useStore.setState({ sidebarCollapsed: m.matches ? true : LS.get('sidebarCollapsed', false) });
    };
    if (m.matches) useStore.setState({ sidebarCollapsed: true });
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

function StatusBar() {
  const consoleOpen = useStore((s) => s.consoleOpen);
  const collapsed = useStore((s) => s.sidebarCollapsed);
  const logs = useStore((s) => s.consoleLogs.length);
  const s = useStore.getState();
  return (
    <footer className="statusbar">
      <button className="status-btn" onClick={() => s.setSidebarCollapsed(!collapsed)} title="Toggle sidebar (Ctrl+\)">
        <Icon name="sidebar" size={12} /> {collapsed ? 'Show' : 'Hide'} sidebar
      </button>
      <button className={`status-btn ${consoleOpen ? 'active' : ''}`} onClick={() => s.toggleConsole()}>
        <Icon name="terminal" size={12} /> Console {logs ? `(${logs})` : ''}
      </button>
      <button className="status-btn" onClick={() => s.openModal({ type: 'cookies' })}>
        <Icon name="cookie" size={12} /> Cookies
      </button>
      <button className="status-btn" onClick={() => s.openModal({ type: 'vault' })} title="Secrets for {{vault:name}}">
        <Icon name="lock" size={12} /> Vault
      </button>
      <div className="spacer" />
      <span className="status-note">Local only · no cloud sync</span>
      <button className="status-btn" onClick={() => s.openModal({ type: 'shortcuts' })}>
        Shortcuts
      </button>
    </footer>
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.type}`}>
          {t.message}
        </div>
      ))}
    </div>
  );
}

export default function App() {
  const ready = useStore((s) => s.ready);
  const theme = useStore((s) => s.theme);
  const consoleOpen = useStore((s) => s.consoleOpen);
  const sidebarWidth = useStore((s) => s.sidebarWidth);
  const collapsed = useStore((s) => s.sidebarCollapsed);
  const narrow = useNarrow();
  const [err, setErr] = useState(null);
  const [w, setW] = useState(null);

  useEffect(() => {
    useStore
      .getState()
      .init()
      .catch((e) => setErr(e.message));
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    const onKey = (e) => {
      const s = useStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === 's') {
        e.preventDefault();
        s.saveTab();
      } else if (k === 'enter') {
        e.preventDefault();
        s.send();
      } else if (k === 't' && !e.shiftKey) {
        e.preventDefault();
        s.newRequestTab('request');
      } else if (k === 'w') {
        e.preventDefault();
        if (s.activeTabId) s.closeTab(s.activeTabId);
      } else if (k === '`') {
        e.preventDefault();
        s.toggleConsole();
      } else if (k === 'f' && !e.shiftKey) {
        const el = document.activeElement;
        const t = s.tabs.find((x) => x.id === s.activeTabId);
        if (t?.result?.response && !el?.closest?.('.cm-editor, input, textarea')) {
          e.preventDefault();
          window.dispatchEvent(new Event('dispatch:find-response'));
        }
      } else if (k === '\\') {
        e.preventDefault();
        s.setSidebarCollapsed(!s.sidebarCollapsed);
      } else if (k === 'k') {
        e.preventDefault();
        s.openModal({ type: 'search' });
      } else if (k === 'o') {
        e.preventDefault();
        s.openModal({ type: 'import' });
      } else if (k === ',') {
        e.preventDefault();
        s.openModal({ type: 'settings' });
      } else if (k === 'tab') {
        e.preventDefault();
        const i = s.tabs.findIndex((t) => t.id === s.activeTabId);
        const n = s.tabs.length;
        if (n) s.activateTab(s.tabs[(i + (e.shiftKey ? -1 : 1) + n) % n].id);
      }
    };
    window.addEventListener('keydown', onKey);
    // drafts live in localStorage: flush them whenever the page may go away
    const beforeUnload = () => useStore.getState().flushTabs();
    const onVis = () => document.visibilityState === 'hidden' && useStore.getState().flushTabs();
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  if (err)
    return (
      <div className="boot-error">
        <h2>Cannot reach the Dispatch server</h2>
        <p className="mono">{err}</p>
        <p>
          Start it with <code>npm start</code> (or <code>npm run dev</code>) and reload.
        </p>
      </div>
    );
  if (!ready)
    return (
      <div className="boot">
        <div className="spinner" />
      </div>
    );

  return (
    <div className="app">
      <Header />
      <div className="main">
        <div className={`sidebar-wrap ${collapsed ? 'collapsed' : ''} ${narrow && !collapsed ? 'overlay' : ''}`} style={{ width: collapsed ? undefined : narrow ? Math.min(sidebarWidth, window.innerWidth - 40) : w ?? sidebarWidth }}>
          <Sidebar />
        </div>
        {narrow && !collapsed && <div className="sidebar-scrim" onClick={() => useStore.getState().setSidebarCollapsed(true)} />}
        {!collapsed && !narrow && <Splitter
          dir="col"
          onDrag={(dx, done) => {
            const next = Math.max(220, Math.min(600, sidebarWidth + dx));
            if (done) {
              useStore.getState().setSidebarWidth(next);
              setW(null);
            } else setW(next);
          }}
        />}
        <div className="workbench">
          <TabBar />
          <div className="tab-content">
            <TabContent />
          </div>
          {consoleOpen && <ConsolePanel />}
        </div>
      </div>
      <StatusBar />
      <Modals />
      <Toasts />
    </div>
  );
}
