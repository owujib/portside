// A collection's OpenAPI / Swagger spec: every response is checked against it (contract tests).
import React, { useEffect, useState } from 'react';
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

const FIELD_LABEL = { name: 'name', description: 'description', url: 'URL and parameters', headers: 'headers', body: 'body', examples: 'examples' };
const fields = (list) => list.map((f) => FIELD_LABEL[f] || f).join(', ');
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

function OpList({ title, items, render, hint }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return (
    <div className="merge-group">
      <button className="merge-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} /> {title}
      </button>
      {hint && <div className="hint">{hint}</div>}
      {open && (
        <ul className="merge-list">
          {items.map((x, i) => (
            <li key={i}>
              <code>{x.op}</code> {x.name}
              {render && <span className="hint"> · {render(x)}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What a re-import of the spec will change, shown before it's applied. */
function MergePreview({ plan, removeMissing, onRemoveMissing, onApply, onCancel, onSpecOnly, busy }) {
  const s = plan.summary;
  const ex = s.examples;
  const nothing = !s.added.length && !s.updated.length && !s.missing.length && !s.collection.length && !ex.added && !ex.updated && !ex.removed;
  const exParts = [ex.added && `${ex.added} added`, ex.updated && `${ex.updated} updated`, ex.removed && `${ex.removed} removed`].filter(Boolean);
  return (
    <div className="spec-merge">
      <b>
        Update from {plan.collection.apiSpec.title} {plan.collection.apiSpec.spec?.info?.version || ''}
      </b>
      {nothing ? (
        <p className="hint">The requests already match this version of the spec. Updating only replaces the spec that responses are checked against.</p>
      ) : (
        <p className="hint">Changes from the spec come in wherever you haven't edited since the import. Your edits, scripts, auth, settings and your own saved examples stay as they are.</p>
      )}
      <OpList title={`${plural(s.added.length, 'new request')} to add`} items={s.added} />
      <OpList title={`${plural(s.updated.length, 'request')} to update`} items={s.updated} render={(x) => fields(x.fields)} />
      <OpList
        title={`${plural(s.kept.length, 'request')} with your edits kept`}
        items={s.kept}
        render={(x) => (x.legacy ? 'imported before updates were tracked, so kept as is' : `your ${fields(x.fields)}`)}
        hint="The spec changed these parts too, but you had edited them, so your version stays."
      />
      {exParts.length > 0 && (
        <div className="hint">
          Saved examples: {exParts.join(', ')}
          {ex.kept ? `; ${ex.kept} you edited kept` : ''}.
        </div>
      )}
      {s.collection.length > 0 && <div className="hint">Collection: {s.collection.map((f) => (f === 'baseUrl' ? 'the baseUrl variable' : f)).join(' and ')} updated.</div>}
      {s.unchanged > 0 && <div className="hint">{plural(s.unchanged, 'request')} already up to date.</div>}
      {s.missing.length > 0 && (
        <div className="merge-group">
          <OpList title={`${plural(s.missing.length, 'request')} no longer in the spec`} items={s.missing} />
          <Toggle checked={removeMissing} onChange={onRemoveMissing} label={`Remove ${s.missing.length === 1 ? 'it' : 'them'} from the collection`} />
        </div>
      )}
      <div className="row end" style={{ gap: 8 }}>
        <button className="btn btn-sm" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button className="btn btn-sm" onClick={onSpecOnly} disabled={busy} title="Leave the requests as they are; only check responses against the new spec">
          Only replace the spec
        </button>
        <button className="btn btn-primary" onClick={onApply} disabled={busy}>
          Update collection
        </button>
      </div>
    </div>
  );
}

export default function ApiSpecTab({ collectionId }) {
  const col = useStore((s) => s.collections.find((c) => c.id === collectionId));
  const mutateCollection = useStore((s) => s.mutateCollection);
  const openModal = useStore((s) => s.openModal);
  const toast = useStore((s) => s.toast);
  const exportOpenApi = useStore((s) => s.exportOpenApi);
  const role = useCollectionRole(collectionId);
  const canEdit = canRole(role, 'edit');
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const spec = col?.apiSpec;

  const [plan, setPlan] = useState(null); // { payload, collection, summary } of a re-import, before it's applied
  const [removeMissing, setRemoveMissing] = useState(false);

  const attachSpec = async (next) => {
    await mutateCollection(collectionId, (c) => void (c.apiSpec = next));
    setReplacing(false);
    setPlan(null);
    toast(`Responses are now checked against ${next.title}`, 'success');
  };
  const run = async (fn, what) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast(`${what}: ${e.message}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  // with a spec already, a newer version updates the requests too, merging so the user's work stays
  const attach = (payload) =>
    run(async () => {
      if (!spec) return attachSpec(await api.parseSpec(payload));
      const res = await api.mergeSpec({ ...payload, collection: col, removeMissing: false });
      setRemoveMissing(false);
      setPlan({ payload, ...res });
    }, 'Could not read the spec');
  // a newer version handed over from the Import dialog
  const pending = useStore((s) => (s.pendingSpecUpdate?.collectionId === collectionId ? s.pendingSpecUpdate : null));
  useEffect(() => {
    if (!pending || !col) return;
    useStore.setState({ pendingSpecUpdate: null });
    if (canEdit) attach(pending.payload);
  }, [pending, !!col]);

  const toggleRemove = (v) =>
    run(async () => {
      setPlan({ payload: plan.payload, ...(await api.mergeSpec({ ...plan.payload, collection: col, removeMissing: v })) });
      setRemoveMissing(v);
    }, 'Could not update the preview');
  const apply = () =>
    run(async () => {
      const merged = plan.collection;
      await mutateCollection(collectionId, (c) => {
        for (const k of Object.keys(c)) delete c[k];
        Object.assign(c, merged);
      });
      const s = plan.summary;
      const parts = [s.added.length && `${s.added.length} added`, s.updated.length && `${s.updated.length} updated`, s.removed && `${s.removed} removed`].filter(Boolean);
      toast(`${col.name} updated from the spec${parts.length ? ': ' + parts.join(', ') : ''}`, 'success');
      setPlan(null);
      setReplacing(false);
    }, 'Could not update the collection');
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
      {plan ? (
        <MergePreview
          plan={plan}
          busy={busy}
          removeMissing={removeMissing}
          onRemoveMissing={toggleRemove}
          onApply={apply}
          onCancel={() => setPlan(null)}
          onSpecOnly={() => run(() => attachSpec({ ...plan.collection.apiSpec, validate: spec?.validate ?? true }), 'Could not attach the spec')}
        />
      ) : spec && !replacing ? (
        <>
          <div className="spec-card">
            <div className="spec-title">
              <b>{spec.title}</b>
              <span className="spec-tag">{spec.spec?.openapi ? 'OpenAPI' : 'Swagger'} {spec.version}</span>
            </div>
            <div className="hint">
              {spec.spec?.info?.version ? `Version ${spec.spec.info.version} · ` : ''}
              {spec.operations} operation{spec.operations === 1 ? '' : 's'}
              {spec.source ? ` · from ${spec.source}` : ''}
              {spec.attachedAt ? ` · attached ${new Date(spec.attachedAt).toLocaleString()}` : ''}
            </div>
          </div>
          <Toggle checked={spec.validate !== false} onChange={(v) => canEdit && mutateCollection(collectionId, (c) => void (c.apiSpec.validate = v))} label="Check every response against this spec" />
          <div className="row" style={{ marginTop: 12, gap: 8 }}>
            <button className="btn btn-sm" disabled={!canEdit} onClick={() => setReplacing(true)}>
              Update from a newer version…
            </button>
            <button className="btn btn-sm" disabled={!canEdit} onClick={remove}>
              Remove
            </button>
            <button className="btn btn-sm" disabled={!canEdit} onClick={() => exportOpenApi(collectionId)} title="The collection's requests as an OpenAPI 3.0 document, keeping this spec's response schemas">
              Export as OpenAPI
            </button>
          </div>
          <p className="hint" style={{ marginTop: 16 }}>
            In CI: <code>portside run "{col.name}"</code> checks responses too; add <code>--no-contract</code> to skip it, or <code>--spec openapi.yaml</code> to check a collection file
            against a spec. <code>portside openapi "{col.name}" -o openapi.yaml</code> writes the collection as a spec.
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
