import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../store.js';
import { Select, IconButton } from './ui.jsx';

function QuickLook({ anchor, onClose }) {
  const env = useStore((s) => s.environments.find((e) => e.id === s.activeEnvId));
  const globals = useStore((s) => s.globals);
  const s = useStore.getState();
  const ref = useRef(null);
  useEffect(() => {
    const h = (e) => ref.current && !ref.current.contains(e.target) && !anchor.contains(e.target) && onClose();
    const esc = (e) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', h);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', h);
      document.removeEventListener('keydown', esc);
    };
  }, [onClose, anchor]);
  const r = anchor.getBoundingClientRect();
  const Section = ({ title, values, onChange, onEdit, empty }) => (
    <div className="ql-section">
      <div className="ql-head">
        <b>{title}</b>
        <div className="spacer" />
        {onEdit && (
          <button className="link-btn" onClick={() => (onEdit(), onClose())}>
            Edit
          </button>
        )}
      </div>
      {values === null ? (
        <div className="hint">{empty}</div>
      ) : values.length === 0 ? (
        <div className="hint">No variables</div>
      ) : (
        <table className="ql-table">
          <thead>
            <tr>
              <th>Variable</th>
              <th>Value</th>
            </tr>
          </thead>
          <tbody>
            {values.map((v, i) => (
              <tr key={v.id || i} className={v.enabled === false ? 'disabled' : ''}>
                <td className="mono">{v.key}</td>
                <td>
                  <input
                    className="plain mono"
                    type={v.type === 'secret' ? 'password' : 'text'}
                    defaultValue={typeof v.value === 'object' ? JSON.stringify(v.value) : String(v.value ?? '')}
                    onBlur={(e) => {
                      if (e.target.value === String(v.value ?? '')) return;
                      onChange(values.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)));
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
  return createPortal(
    <div className="quicklook" ref={ref} style={{ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) }}>
      <Section title={env ? env.name : 'Environment'} empty="No active environment. Select one to see its variables." values={env ? env.values : null} onChange={(values) => s.putEnvironment({ ...env, values })} onEdit={env ? () => s.openEnvironment(env.id) : null} />
      <Section title="Globals" values={globals.values || []} onChange={(values) => s.putGlobals(values)} onEdit={() => s.openGlobals()} />
    </div>,
    document.body
  );
}

export default function EnvSwitcher() {
  const environments = useStore((s) => s.environments);
  const activeEnvId = useStore((s) => s.activeEnvId);
  const s = useStore.getState();
  const [ql, setQl] = useState(null);
  return (
    <div className="env-switcher">
      <Select
        className="env-dd"
        title="Active environment"
        value={activeEnvId || ''}
        onChange={(v) => s.setActiveEnv(v || null)}
        menuWidth={240}
        align="right"
        searchable={environments.length > 6}
        options={[{ value: '', label: 'No environment' }, ...(environments.length ? [{ divider: true }] : []), ...environments.map((e) => ({ value: e.id, label: e.name }))]}
        footer={[{ label: '+ Create environment', onClick: () => s.createEnvironment('New Environment') }]}
      />
      <IconButton icon="eye" title="Environment quick look" active={!!ql} onClick={(e) => setQl(ql ? null : e.currentTarget)} />
      {ql && <QuickLook anchor={ql} onClose={() => setQl(null)} />}
    </div>
  );
}
