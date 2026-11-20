// Postman-style "Workspaces" dropdown: search, create inline, switch, rename and manage.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store.js';
import { Icon } from './ui.jsx';

export default function WorkspaceSwitcher({ anchor, onClose }) {
  const workspaces = useStore((s) => s.workspaces);
  const wid = useStore((s) => s.wid);
  const s = useStore.getState();
  const ref = useRef(null);
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState({ left: -9999, top: -9999 });

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const w = ref.current.offsetWidth;
    setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)), top: r.bottom + 6 });
  }, [anchor]);

  useEffect(() => {
    const down = (e) => !ref.current?.contains(e.target) && !anchor.contains(e.target) && onClose();
    const key = (e) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, [anchor, onClose]);

  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    const l = workspaces.filter((w) => !t || w.name.toLowerCase().includes(t));
    // current workspace first, like Postman's "recently visited"
    return [...l.filter((w) => w.id === wid), ...l.filter((w) => w.id !== wid)];
  }, [workspaces, wid, q]);

  const open = (w) => {
    onClose();
    if (w.id !== wid) s.loadWorkspace(w.id);
  };
  const create = async () => {
    const n = name.trim();
    if (!n) return;
    onClose();
    await s.createWorkspace(n);
    s.toast?.(`Workspace "${n}" created`);
  };

  return (
    <div ref={ref} className="ws-switcher" style={pos} role="dialog" aria-label="Workspaces">
      <div className="ws-switcher-top">
        <div className="panel-search ws-switcher-search">
          <Icon name="search" size={13} />
          <input
            autoFocus
            placeholder="Search workspaces"
            value={q}
            onChange={(e) => (setQ(e.target.value), setActive(0))}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') (e.preventDefault(), setActive((a) => Math.min(list.length - 1, a + 1)));
              if (e.key === 'ArrowUp') (e.preventDefault(), setActive((a) => Math.max(0, a - 1)));
              if (e.key === 'Enter' && list[active]) open(list[active]);
            }}
          />
        </div>
        <button className="btn btn-sm" onClick={() => setCreating(true)}>
          Create Workspace
        </button>
      </div>
      {creating && (
        <form
          className="ws-switcher-create"
          onSubmit={(e) => {
            e.preventDefault();
            create();
          }}
        >
          <input className="input" autoFocus placeholder="Workspace name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), setCreating(false))} />
          <button className="btn btn-primary btn-sm" disabled={!name.trim()}>
            Create
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCreating(false)}>
            Cancel
          </button>
        </form>
      )}
      <div className="ws-switcher-label">{q ? 'Results' : 'Recently visited'}</div>
      <div className="ws-switcher-list" role="listbox">
        {list.map((w, i) => (
          <button key={w.id} role="option" aria-selected={w.id === wid} className={`ws-switcher-item ${i === active ? 'focused' : ''}`} onMouseEnter={() => setActive(i)} onClick={() => open(w)}>
            <span className="ws-avatar">{w.name.trim()[0]?.toUpperCase() || 'W'}</span>
            <span className="ws-switcher-name">{w.name}</span>
            <span className="ws-switcher-meta">Local · Personal</span>
            {w.id === wid && <Icon name="check" size={13} />}
          </button>
        ))}
        {!list.length && <div className="hint center">No workspaces match “{q}”.</div>}
      </div>
      <div className="ws-switcher-foot">
        <button
          className="link-btn"
          onClick={() => {
            onClose();
            s.openModal({ type: 'workspaces' });
          }}
        >
          Manage workspaces
        </button>
        <span className="hint small">Workspaces live only on this machine.</span>
      </div>
    </div>
  );
}
