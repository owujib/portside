import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { walk, connBadge } from '@shared/model.js';
import { useStore } from '../store.js';
import { Icon, MethodBadge } from './ui.jsx';
import { copyAsCurl } from '../copyRequest.js';

/** Ctrl+K search across requests, folders, collections, environments, history and actions. */
export default function CommandPalette({ close }) {
  const collections = useStore((s) => s.collections);
  const environments = useStore((s) => s.environments);
  const history = useStore((s) => s.history);
  const s = useStore.getState();
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const listRef = useRef(null);

  const items = useMemo(() => {
    const out = [];
    const actions = [
      ['New HTTP request', () => s.newRequestTab('request'), 'Ctrl+T'],
      ['New WebSocket request', () => s.newRequestTab('ws')],
      ['New collection', () => s.createCollection('New Collection').then((c) => s.openItem(c.id, c.id))],
      ['New environment', () => s.createEnvironment('New Environment')],
      ['Import…', () => s.openModal({ type: 'import' }), 'Ctrl+O'],
      ['Settings', () => s.openModal({ type: 'settings' }), 'Ctrl+,'],
      ['Manage cookies', () => s.openModal({ type: 'cookies' })],
      ['Vault', () => s.openModal({ type: 'vault' })],
      ['Keyboard shortcuts', () => s.openModal({ type: 'shortcuts' }), 'Ctrl+/'],
      ['Reopen closed tab', () => s.reopenClosedTab(), 'Ctrl+Shift+T'],
      ['Close all tabs', () => s.closeTabs(s.tabs.map((t) => t.id)), 'Ctrl+Shift+W'],
      [
        'Copy current request as cURL',
        () => {
          const t = s.tabs.find((x) => x.id === s.activeTabId);
          if (t?.kind === 'request') copyAsCurl(t.draft, t.collectionId);
          else s.toast('Open a request tab first');
        },
        'Ctrl+Shift+C',
      ],
      ['Export workspace backup', () => s.openModal({ type: 'settings', tab: 'data' })],
      ['Toggle console', () => s.toggleConsole(), 'Ctrl+`'],
      ['Toggle theme', () => s.setTheme(useStore.getState().theme === 'dark' ? 'light' : 'dark')],
    ];
    for (const c of collections)
      walk(c, (n, parent) => {
        const path = n.type === 'collection' ? '' : c.name;
        if (n.type === 'request') out.push({ group: 'Requests', label: n.name, sub: `${path} · ${n.url}`, method: n.method, run: () => s.openItem(c.id, n.id) });
        else if (n.type === 'ws') out.push({ group: 'Requests', label: n.name, sub: `${path} · ${n.url}`, method: connBadge(n), run: () => s.openItem(c.id, n.id) });
        else if (n.type === 'folder') out.push({ group: 'Folders', label: n.name, sub: path, icon: 'folder', run: () => (s.toggleExpanded(n.id, true), s.openItem(c.id, n.id)) });
        else out.push({ group: 'Collections', label: n.name, icon: 'box', run: () => (s.toggleExpanded(n.id, true), s.openItem(c.id, c.id)) });
      });
    for (const e of environments) out.push({ group: 'Environments', label: e.name, icon: 'layers', sub: `${e.values.length} variables`, run: () => s.openEnvironment(e.id) });
    out.push({ group: 'Environments', label: 'Globals', icon: 'globe', run: () => s.openGlobals() });
    // variables: find where a name is defined (values are not shown; secrets stay hidden)
    for (const e of environments) for (const v of e.values) if (v.key) out.push({ group: 'Variables', label: v.key, icon: 'layers', sub: `Environment · ${e.name}`, run: () => s.openEnvironment(e.id) });
    for (const v of useStore.getState().globals?.values || []) if (v.key) out.push({ group: 'Variables', label: v.key, icon: 'globe', sub: 'Global', run: () => s.openGlobals() });
    for (const c of collections)
      for (const v of c.variables || [])
        if (v.key)
          out.push({
            group: 'Variables',
            label: v.key,
            icon: 'box',
            sub: `Collection · ${c.name}`,
            run: () => {
              s.openItem(c.id, c.id);
              s.setTabUi(useStore.getState().activeTabId, { tab: 'variables' });
            },
          });
    const seen = new Set();
    for (const h of history) {
      const k = h.method + h.url;
      if (seen.has(k) || seen.size >= 30) continue;
      seen.add(k);
      out.push({ group: 'History', label: h.url, method: h.method, sub: new Date(h.ts).toLocaleString(), run: () => s.newRequestTab('request', { ...structuredClone(h.request), id: crypto.randomUUID() }) });
    }
    for (const [label, run, hint] of actions) out.push({ group: 'Actions', label, icon: 'play', hint, run });
    return out;
  }, [collections, environments, history]);

  const filtered = useMemo(() => {
    const ql = q.trim().toLowerCase();
    if (!ql) return items.filter((i) => i.group !== 'History' || items.indexOf(i) < items.length).slice(0, 60);
    const words = ql.split(/\s+/);
    return items
      .map((i) => {
        const hay = `${i.method || ''} ${i.label} ${i.sub || ''}`.toLowerCase();
        if (!words.every((w) => hay.includes(w))) return null;
        const score = (i.label.toLowerCase().startsWith(words[0]) ? 0 : 1) + (i.group === 'History' ? 2 : 0);
        return { i, score };
      })
      .filter(Boolean)
      .sort((a, b) => a.score - b.score)
      .slice(0, 60)
      .map((x) => x.i);
  }, [q, items]);

  useEffect(() => setHi(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector('.cp-item.hi')?.scrollIntoView({ block: 'nearest' });
  }, [hi]);

  const go = (i) => {
    if (!i) return;
    close();
    i.run();
  };
  let lastGroup = null;
  return createPortal(
    <div className="modal-backdrop cp-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="cp" role="dialog" aria-label="Search">
        <div className="cp-input">
          <Icon name="search" size={15} />
          <input
            autoFocus
            placeholder="Search requests, collections, environments, history and actions"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') (e.preventDefault(), setHi(Math.min(filtered.length - 1, hi + 1)));
              else if (e.key === 'ArrowUp') (e.preventDefault(), setHi(Math.max(0, hi - 1)));
              else if (e.key === 'Enter') go(filtered[hi]);
              else if (e.key === 'Escape') close();
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="cp-list" ref={listRef}>
          {filtered.length === 0 && <div className="hint pad">No results for “{q}”</div>}
          {filtered.map((i, idx) => {
            const header = i.group !== lastGroup ? <div className="cp-group">{i.group}</div> : null;
            lastGroup = i.group;
            return (
              <React.Fragment key={idx}>
                {header}
                <div className={`cp-item ${idx === hi ? 'hi' : ''}`} onMouseEnter={() => setHi(idx)} onClick={() => go(i)}>
                  {i.method ? <MethodBadge method={i.method} /> : <Icon name={i.icon || 'file'} className="cp-icon" />}
                  <span className="cp-label">{i.label}</span>
                  {i.sub && <span className="cp-sub">{i.sub}</span>}
                  {i.hint && <kbd>{i.hint}</kbd>}
                </div>
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </div>,
    document.body
  );
}
