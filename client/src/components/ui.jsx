import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const P = {
  plus: 'M12 5v14M5 12h14',
  x: 'M18 6L6 18M6 6l12 12',
  chevronRight: 'M9 6l6 6-6 6',
  chevronDown: 'M6 9l6 6 6-6',
  folder: 'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z',
  box: 'M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16zM3.3 7L12 12l8.7-5M12 22V12',
  layers: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
  clock: 'M12 22a10 10 0 100-20 10 10 0 000 20zM12 6v6l4 2',
  server: 'M2 4h20v6H2zM2 14h20v6H2zM6 7h.01M6 17h.01',
  activity: 'M22 12h-4l-3 9L9 3l-3 9H2',
  more: 'M12 13a1 1 0 100-2 1 1 0 000 2zM19 13a1 1 0 100-2 1 1 0 000 2zM5 13a1 1 0 100-2 1 1 0 000 2z',
  eye: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12zM12 15a3 3 0 100-6 3 3 0 000 6z',
  eyeOff: 'M17.94 17.94A10 10 0 0112 20c-7 0-11-8-11-8a18 18 0 015.06-5.94M9.9 4.24A9 9 0 0112 4c7 0 11 8 11 8a18 18 0 01-2.16 3.19M1 1l22 22',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z',
  download: 'M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3',
  upload: 'M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M17 8l-5-5-5 5M12 3v12',
  code: 'M16 18l6-6-6-6M8 6l-6 6 6 6',
  play: 'M5 3l14 9-14 9V3z',
  trash: 'M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6',
  copy: 'M20 9h-9a2 2 0 00-2 2v9a2 2 0 002 2h9a2 2 0 002-2v-9a2 2 0 00-2-2zM5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1',
  search: 'M11 19a8 8 0 100-16 8 8 0 000 16zM21 21l-4.35-4.35',
  terminal: 'M4 17l6-6-6-6M12 19h8',
  cookie: 'M12 2a10 10 0 1010 10 4 4 0 01-5-5 4 4 0 01-5-5zM8.5 8.5h.01M16 15.5h.01M12 12h.01M11 17h.01M7 14h.01',
  save: 'M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2zM17 21v-8H7v8M7 3v5h8',
  globe: 'M12 22a10 10 0 100-20 10 10 0 000 20zM2 12h20M12 2a15 15 0 010 20M12 2a15 15 0 000 20',
  file: 'M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8zM14 2v6h6',
  sun: 'M12 17a5 5 0 100-10 5 5 0 000 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  moon: 'M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z',
  plug: 'M12 22v-5M9 8V2M15 8V2M18 8v5a6 6 0 01-12 0V8z',
  check: 'M20 6L9 17l-5-5',
  lock: 'M6 11h12v10H6zM9 11V7a3 3 0 0 1 6 0v4',
  alert: 'M12 3l10 18H2zM12 10v5M12 18v.01',
  info: 'M12 22a10 10 0 100-20 10 10 0 000 20zM12 16v-5M12 8v.01',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  edit: 'M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7M18.5 2.5a2.12 2.12 0 013 3L12 15l-4 1 1-4z',
  wrap: 'M3 6h18M3 12h15a3 3 0 110 6h-4M3 18h7M16 16l-2 2 2 2',
  example: 'M4 4h16v16H4zM4 9h16M9 20V9',
  send: 'M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z',
  menu: 'M3 12h18M3 6h18M3 18h18',
  filter: 'M22 3H2l8 9.46V19l4 2v-8.54L22 3z',
  history: 'M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2',
  diff: 'M12 3v18M5 8h4M7 6v4M15 16h4',
  book: 'M4 19.5A2.5 2.5 0 016.5 17H20V2H6.5A2.5 2.5 0 004 4.5v15zM4 19.5A2.5 2.5 0 006.5 22H20v-5',
  undo: 'M3 7v6h6M21 17a9 9 0 00-15-6.7L3 13',
  sidebar: 'M3 3h18v18H3zM9 3v18',
  cloud: 'M18 10h-1.26A8 8 0 109 20h9a5 5 0 000-10z',
  refresh: 'M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15',
};

export function Icon({ name, size = 14, className = '', style }) {
  return (
    <svg className={'icon ' + className} style={style} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={P[name] || P.file} />
    </svg>
  );
}

export function IconButton({ icon, title, onClick, className = '', size = 14, active, disabled, ...rest }) {
  return (
    <button type="button" className={`icon-btn ${active ? 'active' : ''} ${className}`} title={title} aria-label={title} onClick={onClick} disabled={disabled} {...rest}>
      <Icon name={icon} size={size} />
    </button>
  );
}

export const methodColor = (m) =>
  ({ GET: 'var(--m-get)', POST: 'var(--m-post)', PUT: 'var(--m-put)', PATCH: 'var(--m-patch)', DELETE: 'var(--m-delete)', HEAD: 'var(--m-head)', OPTIONS: 'var(--m-options)', WS: 'var(--m-ws)', SIO: 'var(--m-ws)', MQTT: 'var(--m-ws)', gRPC: 'var(--m-patch)' })[m] || 'var(--text-dim)';

export function MethodBadge({ method, short = true }) {
  const label = short ? ({ DELETE: 'DEL', OPTIONS: 'OPT', PATCH: 'PATCH' }[method] || method) : method;
  return (
    <span className="method-badge" style={{ color: methodColor(method) }}>
      {label}
    </span>
  );
}

/** Popover menu anchored at a point or element. items: [{label, onClick, danger, divider, disabled, hint}] */
export function Menu({ anchor, items, onClose, align = 'left' }) {
  const ref = useRef(null);
  const [pos, setPos] = useState({ left: -9999, top: -9999 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !anchor) return;
    let x, y;
    if (anchor.getBoundingClientRect) {
      const r = anchor.getBoundingClientRect();
      x = align === 'right' ? r.right - el.offsetWidth : r.left;
      y = r.bottom + 4;
    } else {
      x = anchor.x;
      y = anchor.y;
    }
    x = Math.max(4, Math.min(x, window.innerWidth - el.offsetWidth - 4));
    if (y + el.offsetHeight > window.innerHeight - 4) y = Math.max(4, window.innerHeight - el.offsetHeight - 4);
    setPos({ left: x, top: y });
  }, [anchor, align]);
  useEffect(() => {
    const close = (e) => {
      if (ref.current && !ref.current.contains(e.target)) onClose();
    };
    const esc = (e) => e.key === 'Escape' && onClose();
    setTimeout(() => document.addEventListener('mousedown', close), 0);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [onClose]);
  return createPortal(
    <div className="menu" ref={ref} style={pos} role="menu">
      {items.filter(Boolean).map((it, i) =>
        it.divider ? (
          <div key={i} className="menu-divider" />
        ) : it.header ? (
          <div key={i} className="menu-header">{it.header}</div>
        ) : (
          <button
            key={i}
            type="button"
            role="menuitem"
            className={`menu-item ${it.danger ? 'danger' : ''} ${it.checked ? 'checked' : ''}`}
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.onClick?.();
            }}
          >
            <span>{it.label}</span>
            {it.hint && <span className="menu-hint">{it.hint}</span>}
          </button>
        )
      )}
    </div>,
    document.body
  );
}

export function useMenu() {
  const [menu, setMenu] = useState(null);
  const open = (anchor, items, align) => setMenu({ anchor, items, align });
  const el = menu ? <Menu anchor={menu.anchor} items={menu.items} align={menu.align} onClose={() => setMenu(null)} /> : null;
  return [open, el];
}

export function Modal({ title, onClose, children, footer, width = 560, className = '' }) {
  useEffect(() => {
    const esc = (e) => e.key === 'Escape' && onClose?.();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={'modal ' + className} style={{ width }} role="dialog" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <IconButton icon="x" title="Close" onClick={onClose} />
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}

export function SubTabs({ tabs, value, onChange, right, className = '' }) {
  return (
    <div className={'subtabs ' + className} role="tablist">
      {tabs.filter(Boolean).map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={value === t.id} className={`subtab ${value === t.id ? 'active' : ''}`} onClick={() => onChange(t.id)}>
          {t.label}
          {t.badge ? <span className={`badge ${t.badgeClass || ''}`}>{t.badge}</span> : null}
          {t.dot ? <span className="dot" /> : null}
        </button>
      ))}
      <div className="spacer" />
      {right}
    </div>
  );
}

/**
 * Custom dropdown (replaces native <select>).
 * options: string[] | {value, label, color?, hint?, divider?, header?}[]
 * variant: 'box' (bordered, default) | 'ghost' (text + chevron) ; editable: allow typing a custom value
 * footer: extra actions rendered under the list [{label, onClick}]
 */
export function Select({ value, onChange, options, className = '', style, title, variant = 'box', editable = false, searchable, placeholder = 'Select', footer, menuWidth, align = 'left', renderLabel, disabled }) {
  const opts = options.map((o) => (typeof o === 'string' ? { value: o, label: o || '—' } : o));
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const btn = useRef(null);
  const list = useRef(null);
  const [pos, setPos] = useState(null);
  const current = opts.find((o) => o.value === value);
  const showSearch = searchable ?? opts.filter((o) => !o.divider && !o.header).length > 10;
  const filtered = q ? opts.filter((o) => !o.divider && !o.header && String(o.label).toLowerCase().includes(q.toLowerCase())) : opts;
  const selectable = filtered.filter((o) => !o.divider && !o.header && !o.disabled);

  const place = () => {
    const r = btn.current.getBoundingClientRect();
    const w = Math.max(r.width, menuWidth || 0);
    let left = align === 'right' ? r.right - w : r.left;
    left = Math.max(4, Math.min(left, window.innerWidth - w - 4));
    const below = window.innerHeight - r.bottom;
    setPos(below < 220 && r.top > below ? { left, bottom: window.innerHeight - r.top + 4, width: w } : { left, top: r.bottom + 4, width: w });
  };
  const openMenu = () => {
    if (disabled) return;
    place();
    setQ('');
    setHi(Math.max(0, selectable.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const choose = (o) => {
    setOpen(false);
    if (o && o.value !== value) onChange(o.value);
    btn.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const close = (e) => !list.current?.contains(e.target) && !btn.current?.contains(e.target) && setOpen(false);
    const onScroll = (e) => !list.current?.contains(e.target) && setOpen(false);
    document.addEventListener('mousedown', close);
    window.addEventListener('resize', onScroll);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('resize', onScroll);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);
  useEffect(() => {
    if (open) list.current?.querySelector('.dd-item.hi')?.scrollIntoView({ block: 'nearest' });
  }, [hi, open]);

  const onKey = (e) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key) && !(editable && e.key === ' ')) {
        e.preventDefault();
        openMenu();
      }
      return;
    }
    if (e.key === 'ArrowDown') (e.preventDefault(), setHi((hi + 1) % Math.max(1, selectable.length)));
    else if (e.key === 'ArrowUp') (e.preventDefault(), setHi((hi - 1 + selectable.length) % Math.max(1, selectable.length)));
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (editable && q && !selectable.length) {
        setOpen(false);
        onChange(q.toUpperCase());
      } else choose(selectable[hi]);
    } else if (e.key === 'Escape' || e.key === 'Tab') setOpen(false);
  };

  const label = renderLabel ? renderLabel(current, value) : current ? current.label : value || placeholder;
  return (
    <>
      {editable ? (
        <div ref={btn} className={`dd dd-${variant} dd-editable ${open ? 'open' : ''} ${className}`} style={style} title={title}>
          <input
            className="dd-edit"
            value={open ? q : value ?? ''}
            placeholder={String(value ?? '')}
            style={{ color: current?.color }}
            onFocus={openMenu}
            onClick={() => !open && openMenu()}
            onChange={(e) => {
              setQ(e.target.value.toUpperCase());
              setHi(0);
              if (!open) openMenu();
            }}
            onBlur={() =>
              setTimeout(() => {
                if (q && !list.current?.matches(':hover')) onChange(q.toUpperCase());
                setOpen(false);
              }, 120)
            }
            onKeyDown={onKey}
            spellCheck={false}
            aria-label={title || 'Value'}
          />
          <Icon name="chevronDown" size={12} className="dd-chev" />
        </div>
      ) : (
        <button
          ref={btn}
          type="button"
          className={`dd dd-${variant} ${open ? 'open' : ''} ${className}`}
          style={style}
          title={title}
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => (open ? setOpen(false) : openMenu())}
          onKeyDown={onKey}
        >
          <span className="dd-label" style={{ color: current?.color }}>
            {label}
          </span>
          <Icon name="chevronDown" size={12} className="dd-chev" />
        </button>
      )}
      {open &&
        pos &&
        createPortal(
          <div className="dd-menu" ref={list} style={pos} role="listbox" onMouseDown={(e) => e.target.tagName !== 'INPUT' && e.preventDefault()}>
            {showSearch && !editable && (
              <div className="dd-search">
                <Icon name="search" size={12} />
                <input autoFocus value={q} placeholder="Search" onChange={(e) => (setQ(e.target.value), setHi(0))} onKeyDown={onKey} />
              </div>
            )}
            <div className="dd-list">
              {filtered.map((o, i) =>
                o.divider ? (
                  <div key={'d' + i} className="menu-divider" />
                ) : o.header ? (
                  <div key={'h' + i} className="menu-header">
                    {o.header}
                  </div>
                ) : (
                  <div
                    key={o.value + '_' + i}
                    role="option"
                    aria-selected={o.value === value}
                    className={`dd-item ${o.value === value ? 'sel' : ''} ${selectable[hi] === o ? 'hi' : ''} ${o.disabled ? 'disabled' : ''}`}
                    onMouseEnter={() => setHi(selectable.indexOf(o))}
                    onClick={() => !o.disabled && choose(o)}
                  >
                    <span className="dd-item-label" style={{ color: o.color }}>
                      {o.label}
                    </span>
                    {o.hint && <span className="dd-hint">{o.hint}</span>}
                    {o.value === value && <Icon name="check" size={12} className="dd-check" />}
                  </div>
                )
              )}
              {!selectable.length && <div className="dd-empty">{editable && q ? `Press Enter to use "${q}"` : 'No matches'}</div>}
            </div>
            {footer && (
              <div className="dd-footer">
                {footer.map((f) => (
                  <button key={f.label} type="button" className="dd-item" onClick={() => (setOpen(false), f.onClick())}>
                    {f.label}
                  </button>
                ))}
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  );
}

/** Small floating card shown while hovering its trigger. */
export function HoverCard({ children, card, className = '' }) {
  const [pos, setPos] = useState(null);
  const ref = useRef(null);
  const t = useRef(null);
  const show = () => {
    clearTimeout(t.current);
    const r = ref.current.getBoundingClientRect();
    setPos({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) });
  };
  const hide = () => (t.current = setTimeout(() => setPos(null), 120));
  return (
    <span ref={ref} className={'hovercard-trigger ' + className} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide} tabIndex={0}>
      {children}
      {pos &&
        createPortal(
          <div className="hovercard" style={pos} onMouseEnter={() => clearTimeout(t.current)} onMouseLeave={hide}>
            {card}
          </div>,
          document.body
        )}
    </span>
  );
}

export function Toggle({ checked, onChange, label }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={!!checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" />
      {label && <span>{label}</span>}
    </label>
  );
}

/** Draggable divider. dir: 'col' (resizes width) or 'row' (resizes height). */
export function Splitter({ dir = 'col', onDrag }) {
  const onMouseDown = (e) => {
    e.preventDefault();
    const start = dir === 'col' ? e.clientX : e.clientY;
    const move = (ev) => onDrag((dir === 'col' ? ev.clientX : ev.clientY) - start, false);
    const up = (ev) => {
      onDrag((dir === 'col' ? ev.clientX : ev.clientY) - start, true);
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing');
    };
    document.body.classList.add('resizing');
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  };
  return <div className={`splitter splitter-${dir}`} onMouseDown={onMouseDown} />;
}

export function InlineEdit({ value, onSave, className = '', autoFocus }) {
  const [v, setV] = useState(value);
  const ref = useRef(null);
  useEffect(() => {
    if (autoFocus) {
      ref.current?.focus();
      ref.current?.select();
    }
  }, [autoFocus]);
  const done = () => onSave(v.trim() || value);
  return (
    <input
      ref={ref}
      className={'inline-edit ' + className}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={done}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') done();
        if (e.key === 'Escape') onSave(value);
        e.stopPropagation();
      }}
    />
  );
}

export function Empty({ icon = 'box', title, children }) {
  return (
    <div className="empty">
      <Icon name={icon} size={28} />
      {title && <div className="empty-title">{title}</div>}
      {children && <div className="empty-body">{children}</div>}
    </div>
  );
}

export const fmtBytes = (n) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(2)} KB` : `${(n / 1048576).toFixed(2)} MB`);
export const fmtMs = (n) => (n == null ? '' : n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(2)} s`);
export const statusClass = (s) => (!s ? 'st-err' : s < 300 ? 'st-ok' : s < 400 ? 'st-redir' : 'st-err');
