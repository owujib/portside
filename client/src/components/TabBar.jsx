import React, { useEffect, useRef, useState } from 'react';
import { connBadge } from '@shared/model.js';
import { useStore, isDirty } from '../store.js';
import { Icon, IconButton, MethodBadge, useMenu } from './ui.jsx';
import EnvSwitcher from './EnvSwitcher.jsx';

const KIND_ICON = { collection: 'box', folder: 'folder', environment: 'layers', globals: 'globe', runner: 'play', mock: 'server', monitor: 'activity', example: 'example' };

export function tabTitle(t) {
  if (t.kind === 'globals') return 'Globals';
  if (t.kind === 'runner') return 'Runner';
  return t.draft?.name || 'Untitled';
}

export default function TabBar() {
  const tabs = useStore((s) => s.tabs);
  const activeTabId = useStore((s) => s.activeTabId);
  const scrollRef = useRef(null);
  // keep the active tab visible when it is opened or switched to (from the sidebar, history, Ctrl+Tab…)
  useEffect(() => {
    scrollRef.current?.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId, tabs.length]);
  const collections = useStore((s) => s.collections);
  const s = useStore.getState();
  const allIds = () => useStore.getState().tabs.map((x) => x.id);
  const idsBefore = (id) => allIds().slice(0, allIds().indexOf(id));
  const idsAfter = (id) => allIds().slice(allIds().indexOf(id) + 1);
  const [openMenu, menu] = useMenu();
  const [dragId, setDragId] = useState(null);

  return (
    <div className="tabbar" role="tablist">
      <div className="tabs-scroll" ref={scrollRef} onWheel={(e) => e.deltaY && (e.currentTarget.scrollLeft += e.deltaY)}>
        {tabs.map((t) => {
          const dirty = isDirty(t);
          const runnerCol = t.kind === 'runner' ? collections.find((c) => c.id === t.collectionId)?.name : null;
          return (
            <div
              key={t.id}
              role="tab"
              aria-selected={t.id === activeTabId}
              className={`tab ${t.id === activeTabId ? 'active' : ''} ${dragId === t.id ? 'dragging' : ''}`}
              onClick={() => s.activateTab(t.id)}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  s.closeTab(t.id);
                }
              }}
              draggable
              onDragStart={() => setDragId(t.id)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragId && dragId !== t.id) s.moveTab(dragId, t.id);
                setDragId(null);
              }}
              onDragEnd={() => setDragId(null)}
              onContextMenu={(e) => {
                e.preventDefault();
                openMenu({ x: e.clientX, y: e.clientY }, [
                  (t.kind === 'request' || t.kind === 'ws') && {
                    label: 'Duplicate tab',
                    onClick: () => s.newRequestTab(t.kind, { ...structuredClone(t.draft), id: crypto.randomUUID(), name: t.draft.name + ' Copy' }),
                  },
                  { label: 'Revert changes', onClick: () => s.revertTab(t.id), disabled: !dirty },
                  { divider: true },
                  { label: 'Close tab', onClick: () => s.closeTab(t.id), hint: 'Ctrl+W' },
                  { label: 'Force close tab', onClick: () => s.closeTab(t.id, true), disabled: !dirty },
                  { label: 'Close other tabs', onClick: () => s.closeOtherTabs(t.id) },
                  { label: 'Close tabs to the left', onClick: () => s.closeTabs(idsBefore(t.id)), disabled: !idsBefore(t.id).length },
                  { label: 'Close tabs to the right', onClick: () => s.closeTabs(idsAfter(t.id)), disabled: !idsAfter(t.id).length },
                  { label: 'Close all tabs', onClick: () => s.closeTabs(allIds()) },
                  { label: 'Force close all tabs', danger: true, onClick: () => s.closeTabs(allIds(), true) },
                ]);
              }}
              title={t.kind === 'request' ? `${t.draft.method} ${t.draft.url}` : tabTitle(t)}
            >
              {t.kind === 'request' ? <MethodBadge method={t.draft.method} /> : t.kind === 'ws' ? <MethodBadge method={connBadge(t.draft)} /> : <Icon name={KIND_ICON[t.kind] || 'file'} />}
              <span className="tab-title">
                {tabTitle(t)}
                {runnerCol ? ` · ${runnerCol}` : ''}
              </span>
              <span className="tab-close">
                {dirty && <span className="dirty-dot" />}
                <IconButton
                  icon="x"
                  title="Close tab"
                  size={12}
                  onClick={(e) => {
                    e.stopPropagation();
                    s.closeTab(t.id);
                  }}
                />
              </span>
            </div>
          );
        })}
      </div>
      <IconButton
        icon="plus"
        title="New request (Ctrl+T)"
        onClick={(e) =>
          openMenu(e.currentTarget, [
            { label: 'HTTP request', onClick: () => s.newRequestTab('request'), hint: 'Ctrl+T' },
            { label: 'GraphQL request', onClick: () => s.newRequestTab('request', { name: 'GraphQL Request', method: 'POST', body: { mode: 'graphql', graphql: { query: 'query {\n  \n}', variables: '{}' } } }) },
            { label: 'WebSocket request', onClick: () => s.newRequestTab('ws') },
            { label: 'Socket.IO connection', onClick: () => s.newRequestTab('ws', { protocol: 'socketio' }) },
            { label: 'MQTT connection', onClick: () => s.newRequestTab('ws', { protocol: 'mqtt' }) },
            { label: 'gRPC request', onClick: () => s.newRequestTab('ws', { protocol: 'grpc' }) },
          ])
        }
      />
      <div className="spacer" />
      <EnvSwitcher />
      {menu}
    </div>
  );
}
