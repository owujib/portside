import React, { useRef, useState } from 'react';
import { uid } from '@shared/model.js';
import VarInput from './VarInput.jsx';
import { IconButton, Select, Icon, fmtBytes } from './ui.jsx';

/** Files attached to a form-data row (supports the older single-file shape). */
export const fileRefs = (r) => (r.files?.length ? r.files : r.fileId || r.fileName ? [{ fileId: r.fileId || null, fileName: r.fileName || '' }] : []);
import { api } from '../api.js';
import { useStore } from '../store.js';

/**
 * rows: [{id,key,value,enabled,description, type?, fileId?, fileName?}]
 * options: fixedKeys (path vars), files (form-data), secrets (environments), noDescription
 */
export default function KeyValueEditor({ rows = [], onChange, fixedKeys = false, files = false, secrets = false, noDescription = false, keyPlaceholder = 'Key', valuePlaceholder = 'Value', title, titleExtra = null, prefixRows = [] }) {
  const [bulk, setBulk] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [reveal, setReveal] = useState({});
  const [ghostId, setGhostId] = useState(uid);
  const toast = useStore((s) => s.toast);

  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const update = (id, patch) => onChange(rowsRef.current.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const remove = (id) => onChange(rowsRef.current.filter((r) => r.id !== id));
  const addFromGhost = (patch) => {
    const id = ghostId;
    setGhostId(uid());
    onChange([...rowsRef.current, { id, key: '', value: '', enabled: true, description: '', ...(files ? { type: 'text' } : {}), ...(secrets ? { type: 'default' } : {}), ...patch }]);
  };

  const allOn = rows.length > 0 && rows.every((r) => r.enabled !== false);

  const toBulk = () => {
    setBulkText(rows.map((r) => `${r.enabled === false ? '//' : ''}${r.key}:${r.type === 'file' ? '' : r.value}`).join('\n'));
    setBulk(true);
  };
  const fromBulk = () => {
    const lines = bulkText.split('\n').filter((l) => l.trim() !== '');
    const next = lines.map((l, i) => {
      const disabled = l.startsWith('//');
      const s = disabled ? l.slice(2) : l;
      const ci = s.indexOf(':');
      const key = (ci < 0 ? s : s.slice(0, ci)).trim();
      const value = ci < 0 ? '' : s.slice(ci + 1).trim();
      const prev = rows.find((r) => r.key === key) || rows[i];
      return { ...(prev || { id: uid(), description: '' }), id: prev?.id || uid(), key, value, enabled: !disabled };
    });
    onChange(next);
    setBulk(false);
  };

  const [busy, setBusy] = useState(null);
  const [dragOver, setDragOver] = useState(null);

  // Upload files to the local server and attach them to a row (or create a row from the empty one).
  const attachFiles = async (row, fileList) => {
    const list = [...fileList];
    if (!list.length) return;
    setBusy(row.id);
    try {
      const ups = [];
      for (const f of list) ups.push({ ...(await api.upload(f)), contentType: f.type || '' });
      const prev = fileRefs(row).filter((x) => x.fileId);
      const all = [...prev, ...ups.map((u) => ({ fileId: u.id, fileName: u.name, size: u.size, contentType: u.contentType }))];
      const patch = { type: 'file', files: all, fileId: all[0].fileId, fileName: all.map((x) => x.fileName).join(', '), key: row.key || (row.ghost ? 'file' : row.key) };
      if (row.ghost) addFromGhost(patch);
      else update(row.id, patch);
    } catch (e) {
      toast('Upload failed: ' + e.message, 'error');
    } finally {
      setBusy(null);
    }
  };
  const pickFiles = (row) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.onchange = () => attachFiles(row, input.files);
    input.click();
  };
  const removeFile = (row, idx) => {
    const left = fileRefs(row).filter((_, i) => i !== idx);
    update(row.id, { files: left, fileId: left[0]?.fileId || null, fileName: left.map((x) => x.fileName).join(', ') });
  };
  const setType = (row, type) => {
    if (row.ghost) {
      if (type === 'file') pickFiles(row); // the row is created once files are chosen
    } else update(row.id, { type });
  };

  if (bulk)
    return (
      <div className="kv-bulk">
        <div className="kv-toolbar">
          {title && <span className="kv-title">{title}</span>}
          <span className="hint">One per line as key:value. Prefix with // to disable.</span>
          <div className="spacer" />
          <button className="link-btn" onClick={fromBulk}>
            Key-Value Edit
          </button>
        </div>
        <textarea className="bulk-text" value={bulkText} onChange={(e) => setBulkText(e.target.value)} spellCheck={false} autoFocus />
      </div>
    );

  const ghost = fixedKeys ? null : { id: ghostId, ghost: true, key: '', value: '', enabled: true, description: '' };
  return (
    <div className="kv">
      {(title || titleExtra) && (
        <div className="kv-title-row">
          {title && <div className="kv-title">{title}</div>}
          {titleExtra}
        </div>
      )}
      <table className="kv-table">
        <thead>
          <tr>
            <th className="kv-check">
              {!fixedKeys && <input type="checkbox" checked={allOn} onChange={(e) => onChange(rows.map((r) => ({ ...r, enabled: e.target.checked })))} aria-label="Toggle all" />}
            </th>
            <th>{keyPlaceholder}</th>
            {secrets && <th className="kv-type">Type</th>}
            <th>{valuePlaceholder}</th>
            {!noDescription && <th className="kv-desc">Description</th>}
            <th className="kv-actions kv-head-actions">
              {!fixedKeys && (
                <button className="link-btn" onClick={toBulk}>
                  Bulk Edit
                </button>
              )}
            </th>
          </tr>
        </thead>
        <tbody>
          {prefixRows.map((p) => (
            <tr key={'auto-' + p.key} className={`kv-auto ${p.checked ? '' : 'disabled'}`}>
              <td className="kv-check">
                <input type="checkbox" checked={p.checked} disabled={p.locked} onChange={(e) => p.onToggle?.(e.target.checked)} aria-label={`Send ${p.key}`} title={p.locked ? 'Required; cannot be turned off' : undefined} />
              </td>
              <td className="kv-fixed mono">{p.key}</td>
              {secrets && <td />}
              <td className="kv-fixed mono dim">{p.value}</td>
              {!noDescription && <td className="kv-fixed dim">{p.description}</td>}
              <td className="kv-actions">{p.locked && <Icon name="lock" size={12} />}</td>
            </tr>
          ))}
          {[...rows, ...(ghost ? [ghost] : [])].map((r) => {
            const isGhost = !!r.ghost;
            const set = (patch) => (isGhost ? addFromGhost(patch) : update(r.id, patch));
            const isSecret = secrets && r.type === 'secret' && !reveal[r.id];
            return (
              <tr key={r.id} className={`${r.enabled === false ? 'disabled' : ''} ${isGhost ? 'ghost' : ''}`}>
                <td className="kv-check">
                  {!isGhost && !fixedKeys && <input type="checkbox" checked={r.enabled !== false} onChange={(e) => update(r.id, { enabled: e.target.checked })} aria-label="Enabled" />}
                </td>
                <td>
                  {fixedKeys ? (
                    <span className="kv-fixed">{r.key}</span>
                  ) : (
                    <div className="kv-keycell">
                      <VarInput value={r.key} placeholder={keyPlaceholder} onChange={(v) => set({ key: v })} />
                      {files && (
                        <Select
                          variant="ghost"
                          className={`kv-filetype ${r.type === 'file' ? 'is-file' : ''}`}
                          title="Text or File"
                          value={r.type || 'text'}
                          onChange={(v) => setType(r, v)}
                          options={[{ value: 'text', label: 'Text' }, { value: 'file', label: 'File' }]}
                        />
                      )}
                    </div>
                  )}
                </td>
                {secrets && (
                  <td className="kv-type">
                    {!isGhost && <Select value={r.type || 'default'} onChange={(v) => update(r.id, { type: v })} options={[{ value: 'default', label: 'default' }, { value: 'secret', label: 'secret' }]} />}
                  </td>
                )}
                <td
                  className={files && dragOver === r.id ? 'kv-drop' : ''}
                  onDragOver={files ? (e) => (e.dataTransfer.types.includes('Files') ? (e.preventDefault(), setDragOver(r.id)) : null) : undefined}
                  onDragLeave={files ? () => setDragOver(null) : undefined}
                  onDrop={
                    files
                      ? (e) => {
                          if (!e.dataTransfer.files.length) return;
                          e.preventDefault();
                          setDragOver(null);
                          attachFiles(r, e.dataTransfer.files);
                        }
                      : undefined
                  }
                >
                  {files && r.type === 'file' ? (
                    <div className="kv-file">
                      {fileRefs(r).map((f, i) => (
                        <span key={i} className={`file-chip ${f.fileId ? '' : 'missing'}`} title={f.fileId ? `${f.fileName}${f.size != null ? ' · ' + fmtBytes(f.size) : ''}` : 'File not available on this machine. Select it again.'}>
                          <Icon name="file" size={11} />
                          <span className="file-chip-name">{f.fileName || 'file'}</span>
                          {f.size != null && <span className="file-chip-size">{fmtBytes(f.size)}</span>}
                          <button className="file-chip-x" aria-label={`Remove ${f.fileName}`} onClick={() => removeFile(r, i)}>
                            ×
                          </button>
                        </span>
                      ))}
                      <button className="btn btn-sm btn-secondary" disabled={busy === r.id} onClick={() => pickFiles(r)}>
                        {busy === r.id ? 'Uploading…' : fileRefs(r).length ? '+ Add files' : 'Select files'}
                      </button>
                      {!fileRefs(r).length && <span className="hint small">or drop files here</span>}
                    </div>
                  ) : (
                    <div className="kv-valcell">
                      <VarInput value={r.value == null ? '' : String(r.value)} type={isSecret ? 'password' : 'text'} placeholder={valuePlaceholder} onChange={(v) => set({ value: v })} />
                      {secrets && r.type === 'secret' && <IconButton icon={reveal[r.id] ? 'eyeOff' : 'eye'} title="Show/hide" onClick={() => setReveal({ ...reveal, [r.id]: !reveal[r.id] })} />}
                    </div>
                  )}
                </td>
                {!noDescription && (
                  <td className="kv-desc">
                    <input className="plain" value={r.description || ''} placeholder="Description" onChange={(e) => set({ description: e.target.value })} />
                  </td>
                )}
                <td className="kv-actions">{!isGhost && !fixedKeys && <IconButton icon="trash" title="Delete" onClick={() => remove(r.id)} />}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
