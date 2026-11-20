import React, { useEffect, useRef, useState } from 'react';
import { MergeView } from '@codemirror/merge';
import { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { json } from '@codemirror/lang-json';
import { oneDark } from '@codemirror/theme-one-dark';
import { useStore } from '../store.js';
import { api } from '../api.js';
import { IconButton, Modal, Select, useMenu, fmtMs, fmtBytes, statusClass } from './ui.jsx';
import { decodeBody } from './ResponsePane.jsx';

const label = (r) => `${r.error ? 'Error' : `${r.status} ${r.statusText}`} · ${r.time != null ? fmtMs(r.time) : '—'} · ${new Date(r.ts).toLocaleTimeString()}`;

/** History button shown in the response bar. */
export function ResponseHistoryButton({ tab }) {
  const wid = useStore((s) => s.wid);
  const setTab = useStore((s) => s.setTab);
  const openModal = useStore((s) => s.openModal);
  const toast = useStore((s) => s.toast);
  const [openMenu, menu] = useMenu();
  const reqId = tab.draft.id;
  const current = (tab.viewing || tab.result)?.savedId;

  const open = async (anchor) => {
    let list = [];
    try {
      list = await api.responses(wid, reqId);
    } catch {}
    openMenu(
      anchor,
      [
        { header: list.length ? `Last ${list.length} responses` : 'No saved responses yet' },
        ...list.map((r, i) => ({
          label: (r.id === current ? '● ' : '') + label(r) + (r.failed ? ` · ${r.failed} failed` : ''),
          onClick: async () => {
            const full = await api.response(wid, reqId, r.id);
            setTab(tab.id, i === 0 ? { result: full, viewing: null } : { viewing: full });
          },
        })),
        list.length > 1 && { divider: true },
        list.length > 1 && { label: 'Compare responses…', onClick: () => openModal({ type: 'compareResponses', reqId, list }) },
        list.length > 0 && {
          label: 'Clear response history',
          danger: true,
          onClick: async () => {
            await api.clearResponses(wid, reqId);
            toast('Response history cleared');
          },
        },
      ],
      'right'
    );
  };
  return (
    <>
      <IconButton icon="history" title="Response history" onClick={(e) => open(e.currentTarget)} />
      {menu}
    </>
  );
}

const pretty = (result) => {
  if (!result) return '';
  if (result.error && !result.response) return `Error: ${result.error.message}`;
  const { text } = decodeBody(result.response.bodyBase64);
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
};
const headerText = (r) =>
  r?.response
    ? `HTTP ${r.response.status} ${r.response.statusText}\n` + r.response.headers.map(([k, v]) => `${k}: ${v}`).join('\n')
    : r?.error?.message || '';

export function CompareResponsesModal({ modal, close }) {
  const wid = useStore((s) => s.wid);
  const theme = useStore((s) => s.theme);
  const { reqId, list } = modal;
  const [a, setA] = useState(list[1]?.id);
  const [b, setB] = useState(list[0]?.id);
  const [what, setWhat] = useState('body');
  const [data, setData] = useState({});
  const host = useRef(null);

  useEffect(() => {
    for (const id of [a, b]) if (id && !data[id]) api.response(wid, reqId, id).then((r) => setData((d) => ({ ...d, [id]: r })));
  }, [a, b]);

  useEffect(() => {
    if (!host.current || !data[a] || !data[b]) return;
    host.current.innerHTML = '';
    const ext = [EditorView.editable.of(false), EditorState.readOnly.of(true), EditorView.lineWrapping, ...(what === 'body' ? [json()] : []), ...(theme === 'dark' ? [oneDark] : [])];
    const txt = what === 'body' ? pretty : headerText;
    const mv = new MergeView({
      a: { doc: txt(data[a]), extensions: ext },
      b: { doc: txt(data[b]), extensions: ext },
      parent: host.current,
      collapseUnchanged: { margin: 3, minSize: 6 },
      highlightChanges: true,
    });
    return () => mv.destroy();
  }, [data, a, b, what, theme]);

  const opts = list.map((r) => ({ value: r.id, label: label(r) }));
  const sum = (id) => {
    const r = list.find((x) => x.id === id);
    return r ? (
      <span>
        <span className={'status ' + statusClass(r.status)}>{r.error ? 'Error' : `${r.status} ${r.statusText}`}</span> <span className="hint">· {fmtMs(r.time)} · {fmtBytes(r.size)}</span>
      </span>
    ) : null;
  };
  return (
    <Modal title="Compare responses" onClose={close} width={1100} className="compare-modal">
      <div className="compare-head">
        <div className="compare-side">
          <Select value={a} onChange={setA} options={opts} />
          {sum(a)}
        </div>
        <div className="compare-side">
          <Select value={b} onChange={setB} options={opts} />
          {sum(b)}
        </div>
      </div>
      <div className="row gap" style={{ margin: '8px 0' }}>
        <Select variant="ghost" value={what} onChange={setWhat} options={[{ value: 'body', label: 'Body' }, { value: 'headers', label: 'Status & headers' }]} />
        <span className="hint">Unchanged regions are collapsed. Older on the left, newer on the right by default.</span>
      </div>
      <div className="compare-view" ref={host}>
        {(!data[a] || !data[b]) && <div className="hint center">Loading…</div>}
      </div>
    </Modal>
  );
}
