import { handleShortcut } from './shortcuts.js';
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
import AppMenu from './components/AppMenu.jsx';
import { ZOOM } from './appActions.js';
import { Icon, IconButton, Splitter, useMenu, Empty } from './components/ui.jsx';
import { NAME } from './brand.js';

function TabContent() {
  const tab = useStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const s = useStore.getState();
  if (!tab)
    return (
      <div className="welcome">
        <Empty icon="send" title={NAME}>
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
          <button className="btn" onClick={() => s.newRequestTab('ws', { protocol: 'grpc' })}>
            New gRPC request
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
        <AppMenu />
        <div className="logo" title={NAME}>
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
      <SyncIndicator />
      <button className="status-btn" onClick={() => s.openModal({ type: 'shortcuts' })}>
        Shortcuts
      </button>
    </footer>
  );
}

/** Sync state of the current workspace. Polls while the workspace is linked (auto-sync runs in the local server). */
function SyncIndicator() {
  const sync = useStore((s) => s.sync);
  const linked = !!sync?.link;
  useEffect(() => {
    if (!linked) return;
    const t = setInterval(() => document.visibilityState === 'visible' && useStore.getState().loadSync(), 8000);
    return () => clearInterval(t);
  }, [linked]);
  const open = () => useStore.getState().openModal({ type: 'sync' });
  if (!linked)
    return (
      <button className="status-btn" onClick={open} title="Everything is stored on this computer. Click to set up optional self-hosted sync.">
        <Icon name="lock" size={12} /> Local only
      </button>
    );
  const l = sync.link;
  const [cls, text] = sync.conflicts.length
    ? ['bad', `${sync.conflicts.length} sync conflict${sync.conflicts.length > 1 ? 's' : ''}`]
    : !sync.account || sync.expired
      ? ['bad', 'Sync: signed out']
      : l.lastError
        ? ['bad', 'Sync failed']
        : sync.syncing
          ? ['', 'Syncing…']
          : sync.pending.length && l.role !== 'viewer'
            ? ['', `${sync.pending.length} change${sync.pending.length > 1 ? 's' : ''} not synced`]
            : ['ok', 'Synced'];
  return (
    <button className={`status-btn sync-status ${cls}`} onClick={open} title={`${l.remoteName} on ${l.server}${l.lastError ? '\n' + l.lastError : ''}${l.auto ? '\nAutomatic sync on' : ''}`}>
      <Icon name="cloud" size={12} /> {text}
    </button>
  );
}

/** Shown once after a start where the database had to be recovered or damaged items were skipped. */
function StorageNotice() {
  const storage = useStore((s) => s.storage);
  const [hidden, setHidden] = useState(false);
  if (hidden || !storage || (!storage.recovery && !storage.problems?.length)) return null;
  return (
    <div className="storage-notice" role="alert">
      <Icon name="alert" size={14} />
      <span>
        {storage.recovery
          ? storage.recovery.restoredFrom
            ? 'Your data was damaged and has been restored from the last backup. Recent changes may be missing.'
            : 'Your data was damaged and no backup was available.'
          : `${storage.problems.length} damaged item(s) could not be loaded.`}
      </span>
      <button className="link-btn" onClick={() => useStore.getState().openModal({ type: 'settings', tab: 'data' })}>
        Details
      </button>
      <IconButton icon="x" title="Dismiss" onClick={() => setHidden(true)} />
    </div>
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
  useEffect(() => ZOOM.apply(), []);

  useEffect(() => {
    const onKey = handleShortcut;
    window.addEventListener('keydown', onKey);
    // drafts live in localStorage: flush them whenever the page may go away
    const beforeUnload = () => (useStore.getState().flushTabs(), LS.flush());
    const onVis = () => document.visibilityState === 'hidden' && (useStore.getState().flushTabs(), LS.flush());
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
        <h2>Cannot reach the {NAME} server</h2>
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
      <StorageNotice />
      <Toasts />
    </div>
  );
}
