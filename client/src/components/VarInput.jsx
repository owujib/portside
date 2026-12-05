import React, { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../store.js';
import { dynamicVariables, VAR_RE } from '@shared/variables.js';

export const VarContext = createContext({ collectionId: null });

/** Resolver over collection vars, the active environment, globals and vault names (no React needed). */
export function buildVars({ col, env, globals, vaultKeys = [] }) {
    const layers = [
      ['Environment', env?.values || []],
      ['Collection', col?.variables || []],
      ['Global', globals?.values || []],
    ];
    const lookup = (name) => {
      if (name.startsWith('$')) return dynamicVariables[name.slice(1)] ? { value: '(dynamic)', scope: 'Dynamic' } : undefined;
      if (name.startsWith('vault:')) return vaultKeys.includes(name.slice(6)) ? { value: '••••••', scope: 'Vault', secret: true } : undefined;
      for (const [scope, vals] of layers) {
        for (let i = vals.length - 1; i >= 0; i--) if (vals[i].key === name && vals[i].enabled !== false) return { value: vals[i].value, scope, secret: vals[i].type === 'secret' };
      }
      return undefined;
    };
    const names = [];
    const seen = new Set();
    for (const [scope, vals] of layers)
      for (const v of vals)
        if (v.key && v.enabled !== false && !seen.has(v.key)) {
          seen.add(v.key);
          names.push({ name: v.key, scope, value: v.type === 'secret' ? '••••••' : String(v.value ?? '') });
        }
    for (const k of vaultKeys) names.push({ name: 'vault:' + k, scope: 'Vault', value: '••••••' });
    for (const k of Object.keys(dynamicVariables)) names.push({ name: '$' + k, scope: 'Dynamic', value: '' });
    return { lookup, names, resolve: (s) => String(s ?? '').replace(VAR_RE, (m, n) => { const r = lookup(n.trim()); return r && r.scope !== 'Dynamic' && r.scope !== 'Vault' ? String(r.value) : m; }) };
}

/** Same resolver from a store snapshot, for menus and commands outside components. */
export function varsFor(state, collectionId) {
  return buildVars({
    col: state.collections.find((c) => c.id === collectionId),
    env: state.environments.find((e) => e.id === state.activeEnvId),
    globals: state.globals,
    vaultKeys: state.vaultKeys,
  });
}

/** Variable resolver for the current context: collection vars, active environment, globals. */
export function useVars(collectionIdOverride) {
  const ctx = useContext(VarContext);
  const collectionId = collectionIdOverride ?? ctx.collectionId;
  const col = useStore((s) => s.collections.find((c) => c.id === collectionId));
  const env = useStore((s) => s.environments.find((e) => e.id === s.activeEnvId));
  const globals = useStore((s) => s.globals);
  const vaultKeys = useStore((s) => s.vaultKeys);
  return useMemo(() => buildVars({ col, env, globals, vaultKeys }), [col?.variables, env?.values, globals?.values, vaultKeys]);
}

function Highlighted({ text, lookup }) {
  const parts = [];
  let last = 0;
  for (const m of String(text).matchAll(VAR_RE)) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const name = m[1].trim();
    const r = lookup(name);
    parts.push(
      <span key={m.index} data-var={name} className={r ? (r.scope === 'Dynamic' ? 'var-dyn' : 'var-ok') : 'var-missing'}>
        {m[0]}
      </span>
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export default function VarInput({ value = '', onChange, placeholder, className = '', onKeyDown, inputRef, type = 'text', autoFocus, onPaste, disabled, title }) {
  const vars = useVars();
  const bd = useRef(null);
  const ownRef = useRef(null);
  const ref = inputRef || ownRef;
  const [sug, setSug] = useState(null); // {query, start, index}
  const [hover, setHover] = useState(null); // {name, rect}
  const hideT = useRef(null);
  const showT = useRef(null);
  const popRef = useRef(null);
  const keepOpen = () => clearTimeout(hideT.current);
  const scheduleHide = () => {
    clearTimeout(showT.current);
    clearTimeout(hideT.current);
    hideT.current = setTimeout(() => {
      // don't close while the user is working inside the popup (typing a value, picking a scope)
      if (popRef.current?.contains(document.activeElement)) return;
      setHover(null);
    }, 300);
  };
  useEffect(() => () => (clearTimeout(hideT.current), clearTimeout(showT.current)), []);
  const onMouseMove = (e) => {
    // events from the popup bubble here through the React portal; they are not over the input
    if (!bd.current || !e.currentTarget.contains(e.target)) return;
    for (const el of bd.current.querySelectorAll('[data-var]')) {
      const r = el.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top - 2 && e.clientY <= r.bottom + 2) {
        keepOpen();
        const name = el.dataset.var;
        if (hover?.name === name) return;
        clearTimeout(showT.current);
        showT.current = setTimeout(() => setHover({ name, rect: r }), hover ? 0 : 350);
        return;
      }
    }
    clearTimeout(showT.current);
    if (hover) scheduleHide();
  };

  const tooltip = useMemo(() => {
    const names = [...String(value).matchAll(VAR_RE)].map((m) => m[1].trim());
    if (!names.length) return title;
    return [...new Set(names)]
      .map((n) => {
        const r = vars.lookup(n);
        if (!r) return `${n}: unresolved`;
        if (r.scope === 'Dynamic') return `${n}: dynamic variable`;
        return `${n} = ${r.secret ? '••••••' : r.value}  (${r.scope})`;
      })
      .join('\n');
  }, [value, vars, title]);

  // keep the colored copy scrolled exactly like the real input
  const sync = () => {
    if (bd.current && ref.current) bd.current.scrollLeft = ref.current.scrollLeft;
  };
  const syncSoon = () => requestAnimationFrame(sync);
  useLayoutEffect(sync, [value]);

  const textWidth = (el, text) => {
    const cs = getComputedStyle(el);
    measureCtx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    return measureCtx.measureText(text).width;
  };
  const updateSuggest = (el) => {
    const caret = el.selectionStart ?? 0;
    const before = el.value.slice(0, caret);
    const m = before.match(/\{\{([\w.$-]*)$/);
    if (!m) return setSug(null);
    const start = caret - m[1].length;
    const pad = parseFloat(getComputedStyle(el).paddingLeft) || 0;
    const left = Math.max(0, Math.min(pad + textWidth(el, el.value.slice(0, start - 2)) - el.scrollLeft, el.clientWidth - 200));
    setSug({ query: m[1], start, index: 0, left });
  };
  const options = sug ? vars.names.filter((n) => n.name.toLowerCase().includes(sug.query.toLowerCase())).slice(0, 12) : [];

  const pick = (opt) => {
    const el = ref.current;
    const caret = el.selectionStart;
    const after = value.slice(caret).replace(/^[\w.$-]*\}{0,2}/, '');
    const next = value.slice(0, sug.start) + opt.name + '}}' + after;
    onChange(next);
    setSug(null);
    requestAnimationFrame(() => {
      const p = sug.start + opt.name.length + 2;
      el.setSelectionRange(p, p);
      el.focus();
    });
  };

  const masked = type === 'password';
  return (
    <div className={'var-input ' + className} title={hover ? undefined : tooltip} onMouseMove={onMouseMove} onMouseLeave={scheduleHide}>
      {!masked && (
        <div className="var-backdrop" ref={bd} aria-hidden="true">
          <Highlighted text={value} lookup={vars.lookup} />
          <span className="var-backdrop-end" />
        </div>
      )}
      <input
        ref={ref}
        type={type}
        className={masked ? 'masked' : ''}
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        disabled={disabled}
        spellCheck={false}
        onChange={(e) => {
          onChange(e.target.value);
          updateSuggest(e.target);
        }}
        onPaste={onPaste}
        onScroll={sync}
        onKeyUp={sync}
        onSelect={sync}
        onFocus={syncSoon}
        onMouseMove={(e) => e.buttons && sync()}
        onBlur={() => {
          syncSoon();
          setTimeout(() => setSug(null), 150);
        }}
        onKeyDown={(e) => {
          if (sug && options.length) {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              return setSug({ ...sug, index: (sug.index + 1) % options.length });
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              return setSug({ ...sug, index: (sug.index - 1 + options.length) % options.length });
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              return pick(options[sug.index]);
            }
            if (e.key === 'Escape') return setSug(null);
          }
          syncSoon();
          onKeyDown?.(e);
        }}
      />
      {hover && !sug && <VarPopover key={hover.name} popRef={popRef} name={hover.name} rect={hover.rect} onEnter={keepOpen} onLeave={scheduleHide} onClose={() => setHover(null)} />}
      {sug && options.length > 0 && (
        <ul className="var-suggest" style={{ left: sug.left || 0 }}>
          {options.map((o, i) => (
            <li key={o.name} className={i === sug.index ? 'active' : ''} onMouseDown={(e) => (e.preventDefault(), pick(o))}>
              <span className="vs-name">{o.name}</span>
              <span className="vs-scope">{o.scope}</span>
              {o.value && <span className="vs-val">{o.value}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const measureCtx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;

const SCOPE_ORDER = ['Environment', 'Collection', 'Global'];

function VarPopover({ name, rect, onEnter, onLeave, onClose, popRef }) {
  // once the popup has focus it stays open until a click outside or Escape
  useEffect(() => {
    const down = (e) => popRef.current && !popRef.current.contains(e.target) && popRef.current.contains(document.activeElement) && onClose();
    const key = (e) => e.key === 'Escape' && popRef.current?.contains(document.activeElement) && onClose();
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, [onClose, popRef]);
  const vars = useVars();
  const ctx = useContext(VarContext);
  const hasEnv = useStore((s) => !!s.activeEnvId);
  const envName = useStore((s) => s.environments.find((e) => e.id === s.activeEnvId)?.name);
  const setVariable = useStore((s) => s.setVariable);
  const toast = useStore((s) => s.toast);
  const r = vars.lookup(name);
  const scopes = SCOPE_ORDER.filter((sc) => (sc === 'Environment' ? hasEnv : sc === 'Collection' ? !!ctx.collectionId : true));
  const [scope, setScope] = useState(r && r.scope !== 'Dynamic' ? r.scope : scopes[0]);
  const [value, setValue] = useState(r && r.scope !== 'Dynamic' ? String(r.value ?? '') : '');
  const [reveal, setReveal] = useState(false);
  const dirty = !r || String(r.value ?? '') !== value || scope !== r.scope;
  const save = async () => {
    try {
      await setVariable(scope, ctx.collectionId, name, value);
      toast(`Saved ${name} in ${scope === 'Environment' ? envName : scope}`, 'success');
      onClose();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const top = rect.bottom + 6;
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - 330));
  const dynamic = name.startsWith('$');
  return createPortal(
    <div ref={popRef} className="var-pop" style={{ top, left }} onMouseEnter={onEnter} onMouseLeave={onLeave} onMouseDown={(e) => e.stopPropagation()}>
      <div className="var-pop-head">
        <span className={`var-pop-badge ${r ? (dynamic ? 'dyn' : 'ok') : 'missing'}`}>{dynamic ? 'Dynamic' : r ? (r.scope === 'Environment' ? envName || 'Environment' : r.scope) : 'Unresolved'}</span>
        <span className="mono var-pop-name">{name}</span>
      </div>
      {name.startsWith('vault:') ? (
        <div className="hint">
          {r ? 'Vault secret: its value is added when the request is sent and is never shown here.' : `No vault secret named "${name.slice(6)}".`}{' '}
          <button
            className="link-btn"
            onClick={() => {
              onClose();
              useStore.getState().openModal({ type: 'vault' });
            }}
          >
            Open Vault
          </button>
        </div>
      ) : dynamic ? (
        <div className="hint">{r ? 'Generates a new value every time the request is sent.' : 'Unknown dynamic variable.'}</div>
      ) : (
        <>
          <div className="var-pop-row">
            <input
              className="input mono"
              autoFocus={!r}
              type={r?.secret && !reveal ? 'password' : 'text'}
              value={value}
              placeholder={r ? '' : 'Enter value'}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') save();
                if (e.key === 'Escape') onClose();
              }}
            />
            {r?.secret && (
              <button className="link-btn" onClick={() => setReveal(!reveal)}>
                {reveal ? 'Hide' : 'Show'}
              </button>
            )}
          </div>
          <div className="var-pop-row">
            <span className="hint">{r ? 'Scope' : 'Add to'}</span>
            <div className="seg">
              {scopes.map((sc) => (
                <button key={sc} className={`seg-btn ${scope === sc ? 'on' : ''}`} onClick={() => setScope(sc)}>
                  {sc === 'Environment' ? envName || 'Environment' : sc}
                </button>
              ))}
            </div>
            <div className="spacer" />
            <button className="btn btn-sm btn-primary" disabled={!dirty} onClick={save}>
              {r ? 'Save' : 'Add'}
            </button>
          </div>
          {!hasEnv && !r && <div className="hint small">Select an environment to store it there.</div>}
        </>
      )}
    </div>,
    document.body
  );
}
