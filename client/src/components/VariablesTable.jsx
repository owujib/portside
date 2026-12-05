import React, { useMemo, useRef, useState } from 'react';
import { uid } from '@shared/model.js';
import { initialOf, isModified } from '@shared/variables.js';
import VarInput from './VarInput.jsx';
import { IconButton, Select, Icon } from './ui.jsx';

const str = (x) => (x == null ? '' : typeof x === 'object' ? JSON.stringify(x) : String(x));

/**
 * Variable table for environments, globals and collection variables (Postman layout):
 *   [x] Variable | Type | Initial value | Current value | actions
 * `value` is the current value (used when sending, changed by scripts, stays on this device);
 * `initial` is the initial value (exported and, later, synced). Rows without `initial` are unmodified.
 *
 * props: rows, onChange(rows), scopeNote(key) -> {text, tone} | null, hint
 */
export default function VariablesTable({ rows = [], onChange, scopeNote, emptyHint }) {
  const [q, setQ] = useState('');
  const [reveal, setReveal] = useState({});
  const [ghostId, setGhostId] = useState(uid);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  const needle = q.trim().toLowerCase();
  const visible = useMemo(
    () => (needle ? rows.filter((r) => r.key.toLowerCase().includes(needle) || (r.type !== 'secret' && (str(r.value).toLowerCase().includes(needle) || str(initialOf(r)).toLowerCase().includes(needle)))) : rows),
    [rows, needle]
  );
  const visibleIds = new Set(visible.map((r) => r.id));
  const modified = rows.filter(isModified);
  const dupes = useMemo(() => {
    const seen = new Map();
    for (const r of rows) if (r.key && r.enabled !== false) seen.set(r.key, (seen.get(r.key) || 0) + 1);
    return new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k));
  }, [rows]);

  const patchRow = (id, fn) => onChange(rowsRef.current.map((r) => (r.id === id ? fn({ ...r }) : r)));
  const setKey = (r, key) => patchRow(r.id, (x) => ((x.key = key), x));
  // Editing the initial value of an unmodified row moves the current value along with it.
  const setInitial = (r, v) =>
    patchRow(r.id, (x) => {
      if (!isModified(x)) x.value = v;
      x.initial = v;
      return x;
    });
  const setCurrent = (r, v) =>
    patchRow(r.id, (x) => {
      if (x.initial === undefined) x.initial = x.value;
      x.value = v;
      return x;
    });
  const persist = (ids) => onChange(rowsRef.current.map((r) => (ids.has(r.id) ? { ...r, initial: r.value } : r)));
  const reset = (ids) => onChange(rowsRef.current.map((r) => (ids.has(r.id) && r.initial !== undefined ? { ...r, value: r.initial } : r)));
  const remove = (id) => onChange(rowsRef.current.filter((r) => r.id !== id));
  const addFromGhost = (patch) => {
    const id = ghostId;
    setGhostId(uid());
    onChange([...rowsRef.current, { id, key: '', value: '', initial: '', enabled: true, type: 'default', description: '', ...patch }]);
  };

  const allOn = visible.length > 0 && visible.every((r) => r.enabled !== false);
  const someOn = visible.some((r) => r.enabled !== false);
  const toggleAll = (on) => onChange(rowsRef.current.map((r) => (visibleIds.has(r.id) ? { ...r, enabled: on } : r)));
  const modIds = new Set(modified.map((r) => r.id));

  const ghost = needle ? null : { id: ghostId, ghost: true, key: '', value: '', initial: '', enabled: true, type: 'default' };

  return (
    <div className="vars">
      <div className="vars-toolbar">
        <div className="vars-search">
          <Icon name="search" size={12} />
          <input className="plain" placeholder="Filter variables" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter variables" />
          {q && (
            <button className="link-btn" onClick={() => setQ('')}>
              Clear
            </button>
          )}
        </div>
        <span className="hint small">
          {needle ? `${visible.length} of ${rows.length}` : `${rows.length} variable${rows.length === 1 ? '' : 's'}`}
          {modified.length > 0 && ` · ${modified.length} modified`}
        </span>
        <div className="spacer" />
        <button className="btn btn-sm btn-secondary" disabled={!modified.length} title="Copy every current value into its initial value" onClick={() => persist(modIds)}>
          Persist All
        </button>
        <button className="btn btn-sm btn-secondary" disabled={!modified.length} title="Replace every current value with its initial value" onClick={() => reset(modIds)}>
          Reset All
        </button>
      </div>
      <table className="kv-table vars-table">
        <thead>
          <tr>
            <th className="kv-check">
              <input
                type="checkbox"
                checked={allOn}
                ref={(el) => el && (el.indeterminate = !allOn && someOn)}
                disabled={!visible.length}
                onChange={(e) => toggleAll(e.target.checked)}
                aria-label={needle ? 'Enable or disable the filtered variables' : 'Enable or disable all variables'}
              />
            </th>
            <th>Variable</th>
            <th className="kv-type">Type</th>
            <th>
              Initial value
              <span className="th-help" title="Shared value: exported with the environment and used when syncing. Never changed by scripts.">
                <Icon name="info" size={11} />
              </span>
            </th>
            <th>
              Current value
              <span className="th-help" title="Value used when you send requests. Scripts change this value. It stays on this device.">
                <Icon name="info" size={11} />
              </span>
            </th>
            <th className="vars-actions" />
          </tr>
        </thead>
        <tbody>
          {[...visible, ...(ghost ? [ghost] : [])].map((r) => {
            const isGhost = !!r.ghost;
            const secret = r.type === 'secret';
            const masked = secret && !reveal[r.id];
            const mod = !isGhost && isModified(r);
            const note = !isGhost && r.key && scopeNote ? scopeNote(r.key) : null;
            return (
              <tr key={r.id} className={`${r.enabled === false ? 'disabled' : ''} ${isGhost ? 'ghost' : ''} ${mod ? 'modified' : ''}`}>
                <td className="kv-check">{!isGhost && <input type="checkbox" checked={r.enabled !== false} onChange={(e) => patchRow(r.id, (x) => ((x.enabled = e.target.checked), x))} aria-label={`Enable ${r.key || 'variable'}`} />}</td>
                <td>
                  <div className="kv-keycell">
                    <VarInput value={r.key} placeholder={isGhost ? 'Add new variable' : 'Variable'} onChange={(v) => (isGhost ? addFromGhost({ key: v }) : setKey(r, v))} />
                    {!isGhost && dupes.has(r.key) && (
                      <span className="var-note warn" title="This name is defined more than once in this list. The last enabled one is used.">
                        duplicate
                      </span>
                    )}
                    {note && (
                      <span className={`var-note ${note.tone || ''}`} title={note.title}>
                        {note.text}
                      </span>
                    )}
                  </div>
                </td>
                <td className="kv-type">
                  {!isGhost && (
                    <Select
                      value={r.type === 'secret' ? 'secret' : 'default'}
                      onChange={(v) => patchRow(r.id, (x) => ((x.type = v), x))}
                      options={[
                        { value: 'default', label: 'default' },
                        { value: 'secret', label: 'secret' },
                      ]}
                    />
                  )}
                </td>
                <td>
                  <div className="kv-valcell">
                    <VarInput value={str(initialOf(r))} type={masked ? 'password' : 'text'} placeholder={isGhost ? '' : 'Initial value'} onChange={(v) => (isGhost ? addFromGhost({ value: v, initial: v }) : setInitial(r, v))} />
                  </div>
                </td>
                <td className={mod ? 'vars-cur-mod' : ''}>
                  <div className="kv-valcell">
                    <VarInput value={str(r.value)} type={masked ? 'password' : 'text'} placeholder={isGhost ? '' : 'Current value'} onChange={(v) => (isGhost ? addFromGhost({ value: v, initial: '' }) : setCurrent(r, v))} />
                    {secret && !isGhost && <IconButton icon={reveal[r.id] ? 'eyeOff' : 'eye'} title={reveal[r.id] ? 'Hide value' : 'Show value'} onClick={() => setReveal({ ...reveal, [r.id]: !reveal[r.id] })} />}
                  </div>
                </td>
                <td className="vars-actions">
                  {!isGhost && (
                    <>
                      {mod && (
                        <>
                          <IconButton icon="upload" title="Persist: set the initial value to the current value" onClick={() => persist(new Set([r.id]))} />
                          <IconButton icon="undo" title="Reset: set the current value back to the initial value" onClick={() => reset(new Set([r.id]))} />
                        </>
                      )}
                      <IconButton icon="trash" title="Delete" className="vars-del" onClick={() => remove(r.id)} />
                    </>
                  )}
                </td>
              </tr>
            );
          })}
          {needle && visible.length === 0 && (
            <tr>
              <td colSpan={6} className="vars-empty">
                No variables match “{q}”.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {!rows.length && emptyHint && <p className="hint">{emptyHint}</p>}
    </div>
  );
}
