// A collection's OpenAPI / Swagger spec: every response is checked against it (contract tests).
import React, { useState } from 'react';
import { useStore } from '../store.js';
import { api } from '../api.js';
import { SubTabs, Toggle, Icon } from './ui.jsx';
import { useCollectionRole, canRole } from './CollectionAccess.jsx';

function AttachSpec({ onAttach, onCancel, busy }) {
  const [mode, setMode] = useState('file');
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [drag, setDrag] = useState(false);
  const readFile = async (f) => f && onAttach({ text: await f.text(), filename: f.name });
  return (
    <div className="spec-attach">
      <SubTabs
        className="small"
        value={mode}
        onChange={setMode}
        tabs={[
          { id: 'file', label: 'File' },
          { id: 'text', label: 'Paste' },
          { id: 'url', label: 'Link' },
        ]}
      />
      {mode === 'file' && (
        <div
          className={`dropzone ${drag ? 'over' : ''}`}
          onDragOver={(e) => (e.preventDefault(), setDrag(true))}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => (e.preventDefault(), setDrag(false), readFile(e.dataTransfer.files[0]))}
        >
          <Icon name="upload" size={28} />
          <p>Drop an OpenAPI 3.x or Swagger 2.0 file (JSON or YAML) here, or</p>
          <label className="btn btn-primary">
            Choose file
            <input type="file" hidden accept=".json,.yaml,.yml" disabled={busy} onChange={(e) => readFile(e.target.files[0])} />
          </label>
        </div>
      )}
      {mode === 'text' && <textarea className="bulk-text tall" placeholder="Paste the spec (JSON or YAML)" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />}
      {mode === 'url' && <input className="input" placeholder="https://api.example.com/openapi.json" value={url} onChange={(e) => setUrl(e.target.value)} />}
      <div className="row end">
        {onCancel && (
          <button className="btn btn-sm" onClick={onCancel}>
            Cancel
          </button>
        )}
        {mode !== 'file' && (
          <button className="btn btn-primary" disabled={busy || !(mode === 'text' ? text.trim() : url.trim())} onClick={() => onAttach(mode === 'text' ? { text } : { url: url.trim() })}>
            Attach spec
          </button>
        )}
      </div>
    </div>
  );
}

export default function ApiSpecTab({ collectionId }) {
  const col = useStore((s) => s.collections.find((c) => c.id === collectionId));
  const mutateCollection = useStore((s) => s.mutateCollection);
  const openModal = useStore((s) => s.openModal);
  const toast = useStore((s) => s.toast);
  const role = useCollectionRole(collectionId);
  const canEdit = canRole(role, 'edit');
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const spec = col?.apiSpec;

  const attach = async (payload) => {
    setBusy(true);
    try {
      const next = await api.parseSpec(payload);
      await mutateCollection(collectionId, (c) => void (c.apiSpec = next));
      setReplacing(false);
      toast(`Responses are now checked against ${next.title}`, 'success');
    } catch (e) {
      toast('Could not attach the spec: ' + e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const remove = () =>
    openModal({
      type: 'confirm',
      title: 'Remove the API spec?',
      message: `Responses will no longer be checked against ${spec.title}. The requests and examples imported from it stay.`,
      danger: true,
      confirmLabel: 'Remove',
      onConfirm: () => mutateCollection(collectionId, (c) => void delete c.apiSpec),
    });

  return (
    <div className="api-spec">
      <p className="hint">
        With a spec, every response you get in this collection is checked against it, in the app, the collection runner and the command line. The results appear with your tests, named
        <i> Contract: …</i>, and a response that breaks the spec fails the run like a failed test: an undocumented status code or Content-Type, a body that doesn't match the schema, or a
        missing required header.
      </p>
      {spec && !replacing ? (
        <>
          <div className="spec-card">
            <div className="spec-title">
              <b>{spec.title}</b>
              <span className="spec-tag">{spec.spec?.openapi ? 'OpenAPI' : 'Swagger'} {spec.version}</span>
            </div>
            <div className="hint">
              {spec.operations} operation{spec.operations === 1 ? '' : 's'}
              {spec.source ? ` · from ${spec.source}` : ''}
              {spec.attachedAt ? ` · attached ${new Date(spec.attachedAt).toLocaleString()}` : ''}
            </div>
          </div>
          <Toggle checked={spec.validate !== false} onChange={(v) => canEdit && mutateCollection(collectionId, (c) => void (c.apiSpec.validate = v))} label="Check every response against this spec" />
          <div className="row" style={{ marginTop: 12, gap: 8 }}>
            <button className="btn btn-sm" disabled={!canEdit} onClick={() => setReplacing(true)}>
              Replace with a newer version…
            </button>
            <button className="btn btn-sm" disabled={!canEdit} onClick={remove}>
              Remove
            </button>
          </div>
          <p className="hint" style={{ marginTop: 16 }}>
            In CI: <code>dispatch run "{col.name}"</code> checks responses too; add <code>--no-contract</code> to skip it, or <code>--spec openapi.yaml</code> to check a collection file
            against a spec.
          </p>
        </>
      ) : canEdit ? (
        <>
          {!spec && <p>This collection has no spec. Collections imported from OpenAPI or Swagger get one automatically; you can attach one to any collection.</p>}
          <AttachSpec busy={busy} onAttach={attach} onCancel={replacing ? () => setReplacing(false) : null} />
        </>
      ) : (
        <p className="hint">This collection has no spec. Editors and admins can attach one.</p>
      )}
    </div>
  );
}
