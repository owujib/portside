import { copyAsCurl } from '../copyRequest.js';
import React, { useMemo, useState } from 'react';
import { useStore } from '../store.js';
import { findItem, connBadge } from '@shared/model.js';
import { downloadUrl } from '../api.js';
import { Icon, IconButton, MethodBadge, InlineEdit, useMenu, Empty, statusClass, fmtMs } from './ui.jsx';
import { decodeBody } from './ResponsePane.jsx';
import { useCollectionRole, useCollectionAccess, canRole, roleLabel, openAccess } from './CollectionAccess.jsx';

const RAIL = [
  ['collections', 'box', 'Collections'],
  ['environments', 'layers', 'Environments'],
  ['history', 'clock', 'History'],
  ['mocks', 'server', 'Mock Servers'],
  ['monitors', 'activity', 'Monitors'],
];

export default function Sidebar() {
  const sidebar = useStore((s) => s.sidebar);
  const setSidebar = useStore((s) => s.setSidebar);
  const collapsed = useStore((s) => s.sidebarCollapsed);
  return (
    <aside className="sidebar">
      <SidebarTop />
      <div className="sidebar-body">
      <nav className="rail" aria-label="Sidebar sections">
        {RAIL.map(([id, icon, label]) => (
          <button
            key={id}
            className={`rail-btn ${sidebar === id && !collapsed ? 'active' : ''}`}
            onClick={() => (sidebar === id && !collapsed ? useStore.getState().setSidebarCollapsed(true) : setSidebar(id))}
            title={label}
          >
            <Icon name={icon} size={18} />
            <span>{label.split(' ')[0]}</span>
          </button>
        ))}
      </nav>
      <div className="panel">
        {sidebar === 'collections' && <CollectionsPanel />}
        {sidebar === 'environments' && <EnvironmentsPanel />}
        {sidebar === 'history' && <HistoryPanel />}
        {sidebar === 'mocks' && <EntityPanel kind="mocks" />}
        {sidebar === 'monitors' && <EntityPanel kind="monitors" />}
      </div>
      </div>
    </aside>
  );
}

function SidebarTop() {
  const ws = useStore((s) => s.workspaces.find((w) => w.id === s.wid));
  const s = useStore.getState();
  const [openMenu, menu] = useMenu();
  return (
    <div className="sidebar-top">
      <button className="ws-name" title="Workspaces" onClick={() => s.openModal({ type: 'workspaces' })}>
        <Icon name="layers" size={13} /> <span>{ws?.name || 'Workspace'}</span>
      </button>
      <div className="spacer" />
      <button
        className="btn btn-sm btn-secondary"
        onClick={(e) =>
          openMenu(e.currentTarget, [
            { label: 'HTTP', onClick: () => s.newRequestTab('request'), hint: 'Ctrl+T' },
            { label: 'GraphQL', onClick: () => s.newRequestTab('request', { name: 'GraphQL Request', method: 'POST', body: { mode: 'graphql', graphql: { query: 'query {\n  \n}', variables: '{}' } } }) },
            { label: 'WebSocket', onClick: () => s.newRequestTab('ws') },
            { label: 'Socket.IO', onClick: () => s.newRequestTab('ws', { protocol: 'socketio' }) },
            { label: 'MQTT', onClick: () => s.newRequestTab('ws', { protocol: 'mqtt' }) },
            { label: 'gRPC', onClick: () => s.newRequestTab('ws', { protocol: 'grpc' }) },
            { divider: true },
            { label: 'Collection', onClick: () => s.createCollection('New Collection').then((c) => s.openItem(c.id, c.id)) },
            { label: 'Environment', onClick: () => s.createEnvironment('New Environment') },
            { label: 'Mock server', onClick: () => s.openModal({ type: 'newEntity', kind: 'mocks' }), disabled: !useStore.getState().collections.length },
            { label: 'Monitor', onClick: () => s.openModal({ type: 'newEntity', kind: 'monitors' }), disabled: !useStore.getState().collections.length },
          ])
        }
      >
        New
      </button>
      <button className="btn btn-sm btn-secondary" onClick={() => s.openModal({ type: 'import' })}>
        Import
      </button>
      {menu}
    </div>
  );
}

function PanelHead({ title, children }) {
  return (
    <div className="panel-head">
      <span className="panel-title">{title}</span>
      <div className="spacer" />
      {children}
    </div>
  );
}

// ---------------- collections tree ----------------

function matches(node, q) {
  if (!q) return true;
  if (node.name.toLowerCase().includes(q)) return true;
  if (node.type === 'request' && node.url?.toLowerCase().includes(q)) return true;
  return (node.items || []).some((c) => matches(c, q));
}

function CollectionsPanel() {
  const collections = useStore((s) => s.collections);
  const createCollection = useStore((s) => s.createCollection);
  const openModal = useStore((s) => s.openModal);
  const openItem = useStore((s) => s.openItem);
  const [q, setQ] = useState('');
  const [renaming, setRenaming] = useState(null);
  const [openMenu, menu] = useMenu();
  const [drag, setDrag] = useState(null);
  const query = q.trim().toLowerCase();

  return (
    <>
      <PanelHead title="Collections">
        <IconButton
          icon="plus"
          title="New collection"
          onClick={async () => {
            const c = await createCollection('New Collection');
            setRenaming(c.id);
            openItem(c.id, c.id);
          }}
        />
      </PanelHead>
      <div className="panel-search">
        <Icon name="search" />
        <input placeholder="Search collections" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="tree" role="tree">
        {collections.length === 0 && (
          <Empty icon="box" title="No collections yet">
            Create a collection to group and save your requests, or import one from Postman, OpenAPI, Insomnia, HAR or cURL.
            <div className="row gap center-row">
              <button className="btn btn-sm btn-primary" onClick={() => createCollection('New Collection').then((c) => setRenaming(c.id))}>
                Create collection
              </button>
              <button className="btn btn-sm" onClick={() => openModal({ type: 'import' })}>
                Import
              </button>
            </div>
          </Empty>
        )}
        {collections
          .filter((c) => matches(c, query))
          .map((c) => (
            <TreeNode key={c.id} node={c} col={c} depth={0} query={query} renaming={renaming} setRenaming={setRenaming} openMenu={openMenu} drag={drag} setDrag={setDrag} />
          ))}
      </div>
      {menu}
    </>
  );
}

function TreeNode({ node, col, depth, query, renaming, setRenaming, openMenu, drag, setDrag, parent }) {
  const s = useStore.getState();
  const expandedMap = useStore((st) => st.expanded);
  const activeRef = useStore((st) => st.tabs.find((t) => t.id === st.activeTabId)?.refId);
  const [dropPos, setDropPos] = useState(null);
  const isContainer = node.type === 'collection' || node.type === 'folder';
  const expanded = query ? true : !!expandedMap[node.id];
  const hasChildren = isContainer ? node.items.length > 0 : (node.examples || []).length > 0;
  // your role on this collection when the workspace is synced (viewer, tester, editor, admin); null = no limits
  const role = useCollectionRole(col.id);
  const linked = useStore((st) => !!st.sync?.link);
  const may = (action) => canRole(role, action);

  const menuItems = () => {
    const c = col.id;
    let items;
    if (node.type === 'collection')
      items = [
        { label: 'Add request', need: 'edit', onClick: () => s.addItem(c, c, 'request') },
        { label: 'Add WebSocket request', need: 'edit', onClick: () => s.addItem(c, c, 'ws') },
        { label: 'Add folder', need: 'edit', onClick: () => s.addItem(c, c, 'folder').then((f) => setRenaming(f.id)) },
        { divider: true },
        { label: 'Run collection', need: 'send', onClick: () => s.openRunner(c) },
        { label: 'Create mock server', need: 'edit', onClick: () => s.createMock(c, `${node.name} mock`) },
        { label: 'Create monitor', need: 'send', onClick: () => s.createMonitor(c, `${node.name} monitor`) },
        { divider: true },
        { label: 'Edit', onClick: () => s.openItem(c, c) },
        linked && { label: role === 'admin' || !role ? 'Manage access…' : 'Who has access…', onClick: () => openAccess(c) },
        { label: 'Rename', need: 'edit', onClick: () => setRenaming(node.id), hint: 'F2' },
        { label: 'Duplicate', need: 'edit', onClick: () => s.duplicateCollection(c), hint: 'Ctrl+D' },
        { label: 'Fork…', onClick: () => s.openModal({ type: 'fork', collectionId: c }) },
        node.forkOf && { label: 'Propose changes…', onClick: () => s.openCollectionTab(c, 'changes') },
        { label: 'Export (Postman v2.1)', need: 'edit', onClick: () => s.exportCollection(c) },
        { label: 'Export as OpenAPI 3.0', need: 'edit', onClick: () => s.exportOpenApi(c) },
        { divider: true },
        { label: 'Delete', need: 'delete', danger: true, onClick: () => s.openModal({ type: 'confirm', title: 'Delete collection', message: `Delete "${node.name}" and all of its requests? This cannot be undone.`, danger: true, onConfirm: () => s.deleteCollection(c) }) },
      ];
    else if (node.type === 'folder')
      items = [
        { label: 'Add request', need: 'edit', onClick: () => s.addItem(c, node.id, 'request') },
        { label: 'Add WebSocket request', need: 'edit', onClick: () => s.addItem(c, node.id, 'ws') },
        { label: 'Add folder', need: 'edit', onClick: () => s.addItem(c, node.id, 'folder').then((f) => setRenaming(f.id)) },
        { divider: true },
        { label: 'Run folder', need: 'send', onClick: () => s.openRunner(c, node.id) },
        { label: 'Edit', onClick: () => s.openItem(c, node.id) },
        { label: 'Rename', need: 'edit', onClick: () => setRenaming(node.id), hint: 'F2' },
        { label: 'Duplicate', need: 'edit', onClick: () => s.duplicateItem(c, node.id), hint: 'Ctrl+D' },
        { label: 'Move…', need: 'edit', onClick: () => s.openModal({ type: 'move', collectionId: c, itemId: node.id }) },
        { divider: true },
        { label: 'Delete', need: 'edit', danger: true, onClick: () => s.openModal({ type: 'confirm', title: 'Delete folder', message: `Delete folder "${node.name}" and everything in it?`, danger: true, onConfirm: () => s.deleteItem(c, node.id) }) },
      ];
    else
      items = [
        { label: 'Open in tab', onClick: () => s.openItem(c, node.id) },
        ...(node.type === 'request' ? [{ label: 'Copy as cURL', need: 'send', onClick: () => copyAsCurl(node, c) }] : []),
        { label: 'Rename', need: 'edit', onClick: () => setRenaming(node.id), hint: 'F2' },
        { label: 'Duplicate', need: 'edit', onClick: () => s.duplicateItem(c, node.id), hint: 'Ctrl+D' },
        { label: 'Move…', need: 'edit', onClick: () => s.openModal({ type: 'move', collectionId: c, itemId: node.id }) },
        { divider: true },
        { label: 'Delete', need: 'edit', danger: true, onClick: () => s.openModal({ type: 'confirm', title: 'Delete request', message: `Delete "${node.name}"?`, danger: true, onConfirm: () => s.deleteItem(c, node.id) }) },
      ];
    // only what your role allows, without stray separators
    return items
      .filter((it) => it && (!it.need || may(it.need)))
      .filter((it, i, a) => !it.divider || (i > 0 && i < a.length - 1 && !a[i - 1].divider));
  };

  const onDragStart = (e) => {
    e.stopPropagation();
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', node.id);
    setDrag({ colId: col.id, itemId: node.id, type: node.type });
  };
  const onDragOver = (e) => {
    if (!drag || drag.itemId === node.id) return;
    if (drag.type !== 'collection' && !may('edit')) return; // cannot drop into a collection you may not change
    if (drag.type === 'collection' && node.type !== 'collection') return;
    e.preventDefault();
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    setDropPos(drag.type === 'collection' ? (y < 0.5 ? 'before' : 'after') : isContainer && y > 0.25 && y < 0.75 ? 'inside' : y < 0.5 ? 'before' : node.type === 'collection' ? 'inside' : 'after');
  };
  const onDrop = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const pos = dropPos;
    setDropPos(null);
    if (!drag) return;
    setDrag(null);
    if (drag.type === 'collection') {
      const ids = useStore.getState().collections.map((c) => c.id).filter((id) => id !== drag.itemId);
      const i = ids.indexOf(node.id);
      ids.splice(pos === 'before' ? i : i + 1, 0, drag.itemId);
      return s.reorderCollections(ids);
    }
    if (pos === 'inside') {
      await s.moveItem(drag.colId, drag.itemId, col.id, node.id, -1);
      s.toggleExpanded(node.id, true);
    } else if (parent) {
      const siblings = parent.items.filter((x) => x.id !== drag.itemId);
      const i = siblings.findIndex((x) => x.id === node.id);
      await s.moveItem(drag.colId, drag.itemId, col.id, parent.id, pos === 'before' ? i : i + 1);
    }
  };

  const onKeyDown = (e) => {
    if (e.target !== e.currentTarget) return; // typing in rename box
    const rows = [...e.currentTarget.closest('.tree').querySelectorAll('.tree-row[tabindex]')];
    const i = rows.indexOf(e.currentTarget);
    const focusRow = (r) => r && (r.focus(), r.scrollIntoView({ block: 'nearest' }));
    const mod = e.ctrlKey || e.metaKey;
    const confirmDelete = () =>
      s.openModal({
        type: 'confirm',
        title: `Delete ${node.type === 'collection' ? 'collection' : node.type === 'folder' ? 'folder' : 'request'}`,
        message: `Delete "${node.name}"${isContainer ? ' and everything in it' : ''}? This cannot be undone.`,
        danger: true,
        onConfirm: () => (node.type === 'collection' ? s.deleteCollection(col.id) : s.deleteItem(col.id, node.id)),
      });
    const handled = {
      ArrowDown: () => focusRow(rows[i + 1]),
      ArrowUp: () => focusRow(rows[i - 1]),
      Home: () => focusRow(rows[0]),
      End: () => focusRow(rows[rows.length - 1]),
      ArrowRight: () => (hasChildren && !expanded ? s.toggleExpanded(node.id, true) : focusRow(rows[i + 1])),
      ArrowLeft: () => {
        if (hasChildren && expanded) return s.toggleExpanded(node.id, false);
        focusRow(e.currentTarget.parentElement.parentElement.closest('.tree-node')?.querySelector(':scope > .tree-row'));
      },
      Enter: () => s.openItem(col.id, node.id),
      ' ': () => (isContainer ? s.toggleExpanded(node.id) : s.openItem(col.id, node.id)),
      F2: () => may('edit') && setRenaming(node.id),
      Delete: () => may(node.type === 'collection' ? 'delete' : 'edit') && confirmDelete(),
    }[e.key];
    if (handled && !mod) {
      e.preventDefault();
      handled();
    } else if (mod && e.key.toLowerCase() === 'd' && may('edit')) {
      e.preventDefault();
      node.type === 'collection' ? s.duplicateCollection(col.id) : s.duplicateItem(col.id, node.id);
    }
  };

  // like Postman: a collection or folder opens its overview tab and expands/collapses; the chevron only toggles
  const onClick = () => {
    if (isContainer) s.toggleExpanded(node.id);
    s.openItem(col.id, node.id);
  };

  return (
    <div className="tree-node" role="treeitem" aria-expanded={hasChildren ? expanded : undefined}>
      <div
        className={`tree-row ${activeRef === node.id ? 'active' : ''} ${dropPos ? 'drop-' + dropPos : ''}`}
        style={{ paddingLeft: 6 + depth * 14 }}
        draggable={renaming !== node.id && may('edit')}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragLeave={() => setDropPos(null)}
        onDrop={onDrop}
        onDragEnd={() => (setDrag(null), setDropPos(null))}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu({ x: e.clientX, y: e.clientY }, menuItems());
        }}
        tabIndex={0}
      >
        <span
          className={`chev ${hasChildren ? '' : 'invisible'}`}
          onClick={(e) => {
            e.stopPropagation();
            s.toggleExpanded(node.id);
          }}
        >
          <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={12} />
        </span>
        {node.type === 'collection' && <Icon name="box" className="tree-icon" />}
        {node.type === 'folder' && <Icon name="folder" className="tree-icon" />}
        {node.type === 'request' && <MethodBadge method={node.method} />}
        {node.type === 'ws' && <MethodBadge method={connBadge(node)} />}
        {renaming === node.id ? (
          <InlineEdit
            value={node.name}
            autoFocus
            onSave={(v) => {
              setRenaming(null);
              if (v !== node.name) s.renameItem(col.id, node.id, v);
            }}
          />
        ) : (
          <span className="tree-name">{node.name}</span>
        )}
        {node.type === 'collection' && <AccessBadge collectionId={col.id} />}
        {node.type === 'collection' && <ReviewBadge col={col} openChanges={() => s.openCollectionTab(col.id, 'changes')} />}
        <IconButton
          icon="more"
          title="More actions"
          className="tree-more"
          onClick={(e) => {
            e.stopPropagation();
            openMenu(e.currentTarget, menuItems());
          }}
        />
      </div>
      {expanded && isContainer && (
        <div role="group">
          {node.items
            .filter((c) => matches(c, query))
            .map((c) => (
              <TreeNode key={c.id} node={c} col={col} parent={node} depth={depth + 1} query={query} renaming={renaming} setRenaming={setRenaming} openMenu={openMenu} drag={drag} setDrag={setDrag} />
            ))}
          {node.items.length === 0 && !query && (
            <div className="tree-empty" style={{ paddingLeft: 26 + (depth + 1) * 14 }}>
              {node.type === 'collection' ? 'This collection is empty. ' : 'This folder is empty. '}
              <button className="link-btn" onClick={() => s.addItem(col.id, node.id, 'request')}>
                Add a request
              </button>
            </div>
          )}
        </div>
      )}
      {expanded && node.type === 'request' &&
        (node.examples || []).map((ex) => (
          <div
            key={ex.id}
            className={`tree-row example ${activeRef === ex.id ? 'active' : ''}`}
            style={{ paddingLeft: 6 + (depth + 1) * 14 + 16 }}
            onClick={() => s.openExample(col.id, node.id, ex.id)}
            onContextMenu={(e) => {
              e.preventDefault();
              openMenu({ x: e.clientX, y: e.clientY }, [
                { label: 'Open', onClick: () => s.openExample(col.id, node.id, ex.id) },
                { label: 'Delete', danger: true, onClick: () => s.openModal({ type: 'confirm', title: 'Delete example', message: `Delete example "${ex.name}"?`, danger: true, onConfirm: () => s.deleteExample(col.id, node.id, ex.id) }) },
              ]);
            }}
          >
            <Icon name="example" className="tree-icon" size={12} />
            <span className="tree-name">{ex.name}</span>
            <span className={'status small ' + statusClass(ex.code)}>{ex.code}</span>
          </div>
        ))}
    </div>
  );
}

// ---------------- environments ----------------

function EnvironmentsPanel() {
  const environments = useStore((s) => s.environments);
  const activeEnvId = useStore((s) => s.activeEnvId);
  const activeRef = useStore((st) => st.tabs.find((t) => t.id === st.activeTabId)?.refId);
  const s = useStore.getState();
  const wid = useStore((st) => st.wid);
  const [renaming, setRenaming] = useState(null);
  const [q, setQ] = useState('');
  const [openMenu, menu] = useMenu();
  const needle = q.trim().toLowerCase();
  const shown = needle ? environments.filter((e) => e.name.toLowerCase().includes(needle) || e.values.some((v) => v.key.toLowerCase().includes(needle))) : environments;
  return (
    <>
      <PanelHead title="Environments">
        <IconButton icon="plus" title="New environment" onClick={() => s.createEnvironment('New Environment').then((e) => setRenaming(e.id))} />
      </PanelHead>
      <div className="tree">
        <div className={`tree-row ${activeRef === 'globals' ? 'active' : ''}`} onClick={() => s.openGlobals()}>
          <Icon name="globe" className="tree-icon" />
          <span className="tree-name">Globals</span>
        </div>
        <div className="tree-divider" />
        {environments.length > 0 && (
          <input className="input small panel-filter" placeholder="Search environments" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQ('')} aria-label="Search environments" />
        )}
        {environments.length === 0 && <div className="hint pad">No environments. Create one to switch variable sets (e.g. local, staging).</div>}
        {needle && shown.length === 0 && <div className="hint pad">No environment or variable matches “{q}”.</div>}
        {shown.map((e) => {
          const items = [
            { label: activeEnvId === e.id ? 'Deactivate' : 'Set active', onClick: () => s.setActiveEnv(activeEnvId === e.id ? null : e.id) },
            { label: 'Rename', onClick: () => setRenaming(e.id) },
            { label: 'Duplicate', onClick: () => s.duplicateEnvironment(e.id) },
            { label: 'Export', onClick: () => downloadUrl(`/api/ws/${wid}/export/environment/${e.id}`) },
            { divider: true },
            { label: 'Delete', danger: true, onClick: () => s.openModal({ type: 'confirm', title: 'Delete environment', message: `Delete "${e.name}"?`, danger: true, onConfirm: () => s.deleteEnvironment(e.id) }) },
          ];
          return (
            <div
              key={e.id}
              className={`tree-row ${activeRef === e.id ? 'active' : ''}`}
              onClick={() => s.openEnvironment(e.id)}
              onContextMenu={(ev) => {
                ev.preventDefault();
                openMenu({ x: ev.clientX, y: ev.clientY }, items);
              }}
            >
              <button
                className={`env-check ${activeEnvId === e.id ? 'on' : ''}`}
                title={activeEnvId === e.id ? 'Active environment' : 'Set active'}
                onClick={(ev) => {
                  ev.stopPropagation();
                  s.setActiveEnv(activeEnvId === e.id ? null : e.id);
                }}
              >
                <Icon name="check" size={12} />
              </button>
              {renaming === e.id ? (
                <InlineEdit
                  value={e.name}
                  autoFocus
                  onSave={(v) => {
                    setRenaming(null);
                    if (v !== e.name) s.putEnvironment({ ...e, name: v });
                  }}
                />
              ) : (
                <span className="tree-name">{e.name}</span>
              )}
              <span className="hint small">{e.values.length}</span>
              <IconButton
                icon="more"
                title="More actions"
                className="tree-more"
                onClick={(ev) => {
                  ev.stopPropagation();
                  openMenu(ev.currentTarget, items);
                }}
              />
            </div>
          );
        })}
      </div>
      {menu}
    </>
  );
}

// ---------------- history ----------------

function dayLabel(ts) {
  const d = new Date(ts);
  const today = new Date();
  const y = new Date(Date.now() - 864e5);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

function HistoryPanel() {
  const history = useStore((s) => s.history);
  const s = useStore.getState();
  const [q, setQ] = useState('');
  const [openMenu, menu] = useMenu();
  const groups = useMemo(() => {
    const out = [];
    const ql = q.toLowerCase();
    for (const h of history) {
      if (ql && !`${h.method} ${h.url} ${h.name}`.toLowerCase().includes(ql)) continue;
      const label = dayLabel(h.ts);
      if (!out.length || out[out.length - 1].label !== label) out.push({ label, items: [] });
      out[out.length - 1].items.push(h);
    }
    return out;
  }, [history, q]);
  const collections = useStore((st) => st.collections);
  /** the saved request a history entry was sent from, if it still exists */
  const savedFor = (h) => {
    const col = h.collectionId && collections.find((c) => c.id === h.collectionId);
    const node = col && h.request?.id && findItem(col, h.request.id);
    return node ? { col, node } : null;
  };
  const dayMenu = (e, g) =>
    openMenu(e.currentTarget?.getBoundingClientRect ? e.currentTarget : { x: e.clientX, y: e.clientY }, [
      {
        label: `Delete ${g.items.length} request${g.items.length === 1 ? '' : 's'} from ${g.label}${q ? ' (matching the search)' : ''}`,
        danger: true,
        onClick: () =>
          s.openModal({
            type: 'confirm',
            title: 'Delete history',
            message: `Delete ${g.items.length} history entr${g.items.length === 1 ? 'y' : 'ies'} from ${g.label}? This cannot be undone.`,
            danger: true,
            onConfirm: async () => {
              const { api } = await import('../api.js');
              await api.deleteHistoryIds(s.wid, g.items.map((h) => h.id));
              s.refreshHistory();
            },
          }),
      },
    ]);
  /** the response saved when this history entry was sent (responses are stored per request, just before the entry) */
  const responseFor = async (h) => {
    if (!h.request?.id) return null;
    const { api } = await import('../api.js');
    const list = await api.responses(s.wid, h.request.id).catch(() => []);
    const best = list.reduce((a, r) => (Math.abs(r.ts - h.ts) < Math.abs((a?.ts ?? -Infinity) - h.ts) ? r : a), null);
    return best && Math.abs(best.ts - h.ts) < 5000 ? api.response(s.wid, h.request.id, best.id).catch(() => null) : null;
  };
  const open = (h) => {
    const id = s.newRequestTab('request', { ...structuredClone(h.request), id: crypto.randomUUID(), name: h.request?.name && h.request.name !== 'New Request' ? h.request.name : h.url });
    responseFor(h).then((full) => full && s.setTab(id, { result: full }));
    return id;
  };
  const copyResponse = async (h) => {
    const text = responseFor(h).then((full) => {
      if (!full?.response) throw new Error('The response for this entry is no longer stored');
      const { text } = decodeBody(full.response.bodyBase64);
      try {
        return JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        return text;
      }
    });
    try {
      // start the clipboard write inside the click (the body is still loading), or the browser refuses it
      if (window.ClipboardItem) await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })]);
      else await navigator.clipboard.writeText(await text);
      s.toast('Response copied');
    } catch (e) {
      s.toast(await text.then(() => 'Could not copy: ' + e.message, (err) => err.message), 'error');
    }
  };
  return (
    <>
      <PanelHead title="History">
        <button
          className="btn btn-sm"
          disabled={!history.length}
          onClick={() =>
            s.openModal({
              type: 'confirm',
              title: 'Clear history',
              message: 'Delete all request history in this workspace?',
              danger: true,
              onConfirm: async () => {
                const { api } = await import('../api.js');
                await api.clearHistory(s.wid);
                s.refreshHistory();
              },
            })
          }
        >
          Clear all
        </button>
      </PanelHead>
      <div className="panel-search">
        <Icon name="search" />
        <input placeholder="Search history" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="tree">
        {groups.length === 0 && <div className="hint pad">Requests you send will appear here.</div>}
        {groups.map((g) => (
          <div key={g.label}>
            <div
              className="history-day"
              onContextMenu={(e) => {
                e.preventDefault();
                dayMenu(e, g);
              }}
            >
              <span>{g.label}</span>
              <span className="hint small">{g.items.length}</span>
              <IconButton icon="more" title={`Actions for ${g.label}`} className="tree-more" onClick={(e) => dayMenu(e, g)} />
            </div>
            {g.items.map((h) => (
              <div
                key={h.id}
                className="tree-row history-row"
                onClick={() => open(h)}
                title={`${h.method} ${h.url}\n${new Date(h.ts).toLocaleString()}${h.error ? '\n' + h.error : ''}`}
                onContextMenu={(e) => {
                  e.preventDefault();
                  const saved = savedFor(h);
                  openMenu({ x: e.clientX, y: e.clientY }, [
                    { label: 'Open in new tab', onClick: () => open(h) },
                    ...(saved ? [{ label: `Open saved request "${saved.node.name}"`, onClick: () => s.openItem(saved.col.id, saved.node.id) }] : []),
                    { label: 'Copy response (pretty)', disabled: !h.status, onClick: () => copyResponse(h) },
                    { label: 'Copy as cURL', onClick: () => copyAsCurl(h.request || { method: h.method, url: h.url, headers: [], body: { mode: 'none' } }, h.collectionId) },
                    {
                      label: 'Save to collection…',
                      onClick: () => {
                        const id = open(h);
                        s.openModal({ type: 'save', tabId: id });
                      },
                    },
                    { divider: true },
                    {
                      label: 'Delete',
                      danger: true,
                      onClick: async () => {
                        const { api } = await import('../api.js');
                        await api.deleteHistory(s.wid, h.id);
                        s.refreshHistory();
                      },
                    },
                  ]);
                }}
              >
                <MethodBadge method={h.method} />
                <span className="tree-name">{h.url || h.name}</span>
                {h.status ? <span className={'status small ' + statusClass(h.status)}>{h.status}</span> : h.error ? <span className="status small st-err">ERR</span> : null}
              </div>
            ))}
          </div>
        ))}
      </div>
      {menu}
    </>
  );
}

// ---------------- mocks & monitors ----------------

function EntityPanel({ kind }) {
  const list = useStore((s) => s[kind]);
  const collections = useStore((s) => s.collections);
  const activeRef = useStore((st) => st.tabs.find((t) => t.id === st.activeTabId)?.refId);
  const s = useStore.getState();
  const [openMenu, menu] = useMenu();
  const isMock = kind === 'mocks';
  return (
    <>
      <PanelHead title={isMock ? 'Mock Servers' : 'Monitors'}>
        <IconButton icon="plus" title={isMock ? 'New mock server' : 'New monitor'} disabled={!collections.length} onClick={() => s.openModal({ type: 'newEntity', kind })} />
      </PanelHead>
      <div className="tree">
        {list.length === 0 && (
          <div className="hint pad">
            {isMock
              ? 'Mock servers return saved examples from a collection at a local URL, so frontends can be built before the API exists.'
              : 'Monitors run a collection on a schedule (from this server) and record pass/fail and response times.'}
            {collections.length === 0 && ' Create a collection first.'}
          </div>
        )}
        {list.map((m) => {
          const col = collections.find((c) => c.id === m.collectionId);
          const last = m.runs?.[0];
          return (
            <div
              key={m.id}
              className={`tree-row ${activeRef === m.id ? 'active' : ''}`}
              onClick={() => (isMock ? s.openMock(m.id) : s.openMonitor(m.id))}
              onContextMenu={(e) => {
                e.preventDefault();
                openMenu({ x: e.clientX, y: e.clientY }, [{ label: 'Delete', danger: true, onClick: () => s.deleteEntity(kind, m.id) }]);
              }}
            >
              <Icon name={isMock ? 'server' : 'activity'} className="tree-icon" />
              <span className="tree-name">
                {m.name}
                <span className="hint small"> · {col?.name || 'missing collection'}</span>
              </span>
              {!isMock && (m.enabled ? last ? <span className={`dot-status ${last.ok ? 'ok' : 'bad'}`} title={`Last run ${new Date(last.ts).toLocaleString()}, avg ${fmtMs(last.avgResponseTime)}`} /> : <span className="hint small">every {m.intervalMinutes}m</span> : <span className="hint small">paused</span>)}
            </div>
          );
        })}
      </div>
      {menu}
    </>
  );
}

/** Lock for collections only their members see; your role when it limits what you can do. */
function AccessBadge({ collectionId }) {
  const a = useCollectionAccess(collectionId);
  if (!a) return null;
  return (
    <span className="access-badge" title={`${a.mode === 'closed' ? 'Only people added to it can see this collection. ' : ''}Your role: ${roleLabel(a.role)}`}>
      {a.mode === 'closed' && <Icon name="lock" size={11} />}
      {!canRole(a.role, 'edit') && <span className="pill">{roleLabel(a.role)}</span>}
    </span>
  );
}

/** A fork's marker, and the number of open change requests of a collection. */
function ReviewBadge({ col, openChanges }) {
  const open = useStore((s) => s.reviews.filter((r) => r.target === col.id && r.status === 'open').length);
  return (
    <>
      {col.forkOf && (
        <span className="fork-mark" title={`Fork of ${col.forkOf.name}`}>
          fork
        </span>
      )}
      {open > 0 && (
        <span
          className="review-count"
          title={`${open} open change request${open === 1 ? '' : 's'}`}
          onClick={(e) => {
            e.stopPropagation();
            openChanges();
          }}
        >
          {open}
        </span>
      )}
    </>
  );
}
