// Forks and change requests (shared/review.js): the Fork dialog, and a collection's Change requests tab, which
// for a fork also shows where it came from, what it changed, and how to propose or update it.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MergeView } from '@codemirror/merge';
import { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { json } from '@codemirror/lang-json';
import { oneDark } from '@codemirror/theme-one-dark';
import { findItem } from '@shared/model.js';
import { diffCollections, mergeCollections, forkStatus, toOriginalIds as toOriginal } from '@shared/review.js';
import { useStore } from '../store.js';
import { api } from '../api.js';
import { Modal, Select, Icon } from './ui.jsx';
import { useCollectionRole, canRole } from './CollectionAccess.jsx';

const FIELD = { name: 'name', description: 'description', method: 'method', url: 'URL', params: 'query', pathVars: 'path variables', headers: 'headers', body: 'body', auth: 'auth', scripts: 'scripts', settings: 'settings', examples: 'examples', variables: 'variables', order: 'order', messages: 'messages', protocol: 'protocol', apiSpec: 'API spec' };
const fieldList = (f) => f.map((x) => FIELD[x] || x).join(', ');
const when = (t) => (t ? new Date(t).toLocaleString() : '');
const CHANGE = { added: 'Added', removed: 'Removed', changed: 'Changed', moved: 'Moved' };
const STATUS = { open: 'Open', merged: 'Merged', declined: 'Declined' };

/** Fork a collection: a copy to change freely, that can propose its changes back. */
export function ForkModal({ modal, close }) {
  const col = useStore((s) => s.collections.find((c) => c.id === modal.collectionId));
  const workspaces = useStore((s) => s.workspaces);
  const wid = useStore((s) => s.wid);
  const forkCollection = useStore((s) => s.forkCollection);
  const toast = useStore((s) => s.toast);
  const [name, setName] = useState(`${col?.name || ''} (fork)`);
  const [target, setTarget] = useState(wid);
  const [busy, setBusy] = useState(false);
  if (!col) return null;
  const go = async () => {
    setBusy(true);
    try {
      await forkCollection(col.id, { name: name.trim() || `${col.name} (fork)`, workspaceId: target });
      close();
    } catch (e) {
      toast(`Could not fork: ${e.message}`, 'error');
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Fork ${col.name}`}
      onClose={close}
      width={480}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy} onClick={go}>
            Fork
          </button>
        </>
      }
    >
      <p className="hint">A fork is your own copy: change it as much as you like, then propose the changes back. Editors of {col.name} review them and merge what they accept; changes made to {col.name} meanwhile are kept.</p>
      <label className="form-col">
        <span className="label">Name</span>
        <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} />
      </label>
      <label className="form-col">
        <span className="label">Workspace</span>
        <Select value={target} onChange={setTarget} options={workspaces.map((w) => ({ value: w.id, label: w.id === wid ? `${w.name} (this one)` : w.name }))} />
      </label>
      {target === wid && <p className="hint">Tip: in a shared workspace, pick a workspace of your own to keep the fork private.</p>}
    </Modal>
  );
}

/** Side by side JSON of one item before and after. */
function JsonDiff({ a, b }) {
  const host = useRef(null);
  const theme = useStore((s) => s.theme);
  useEffect(() => {
    if (!host.current) return;
    host.current.innerHTML = '';
    const ext = [EditorView.editable.of(false), EditorState.readOnly.of(true), EditorView.lineWrapping, json(), ...(theme === 'dark' ? [oneDark] : [])];
    const txt = (x) => (x === undefined ? '' : JSON.stringify(x, null, 2));
    const mv = new MergeView({ a: { doc: txt(a), extensions: ext }, b: { doc: txt(b), extensions: ext }, parent: host.current, collapseUnchanged: { margin: 3, minSize: 6 }, highlightChanges: true });
    return () => mv.destroy();
  }, [a, b, theme]);
  return <div className="review-diff" ref={host} />;
}

const strip = (n) => {
  if (!n) return undefined;
  const { items, id, forkOf, ...rest } = n;
  return items ? { ...rest, items: items.map((x) => x.name) } : rest;
};

/** The list of changes, each expandable to its diff; conflicts get a choice. */
function ChangeList({ changes, base, proposed, current, conflicts = [], choices, setChoice, baseLabel = 'Before', proposedLabel = 'Proposed' }) {
  const [open, setOpen] = useState({});
  const byId = new Map(conflicts.map((c) => [c.id, c]));
  // conflicts that aren't in the list of changes (removed on one side) still need a row
  const rows = [...changes, ...conflicts.filter((c) => !changes.some((x) => x.id === c.id)).map((c) => ({ id: c.id, type: c.type, name: c.name, path: c.path, change: 'changed', fields: c.fields }))];
  if (!rows.length) return <p className="hint">No changes.</p>;
  return (
    <ul className="review-changes">
      {rows.map((c) => {
        const conflict = byId.get(c.id);
        return (
          <li key={c.id} className={conflict ? 'conflict' : ''}>
            <button className="review-change-head" onClick={() => setOpen({ ...open, [c.id]: !open[c.id] })} aria-expanded={!!open[c.id]}>
              <Icon name={open[c.id] ? 'chevronDown' : 'chevronRight'} size={12} />
              <span className={`review-chip ${c.change}`}>{CHANGE[c.change]}</span>
              <b>{c.name}</b>
              <span className="hint">
                {c.type === 'collection' ? 'the collection' : c.path ? `in ${c.path}` : ''}
                {c.fields.length ? ` · ${fieldList(c.fields)}` : ''}
                {c.moved ? ` · from ${c.moved.from} to ${c.moved.to}` : ''}
              </span>
            </button>
            {conflict && (
              <div className="review-conflict">
                <Icon name="alert" size={13} />
                <span>
                  {conflict.reason === 'both-changed'
                    ? `Also changed in the collection since (${fieldList(conflict.fields)}).`
                    : conflict.reason === 'removed-here'
                      ? 'Removed from the collection since, but changed here.'
                      : 'Removed here, but changed in the collection since.'}
                </span>
                {setChoice && (
                  <Select
                    value={choices[c.id] || 'current'}
                    onChange={(v) => setChoice(c.id, v)}
                    options={[
                      { value: 'current', label: conflict.reason === 'removed-here' ? 'Leave it removed' : "Keep the collection's version" },
                      { value: 'proposed', label: conflict.reason === 'removed-there' ? 'Remove it' : conflict.reason === 'removed-here' ? 'Add it back' : `Take the ${proposedLabel.toLowerCase()} version` },
                    ]}
                  />
                )}
              </div>
            )}
            {open[c.id] && (
              <div>
                <div className="review-diff-labels">
                  <span>{baseLabel}</span>
                  <span>{proposedLabel}</span>
                </div>
                <JsonDiff a={strip(c.type === 'collection' ? base : findItem(base, c.id))} b={strip(c.type === 'collection' ? proposed : findItem(proposed, c.id))} />
                {conflict && current && (
                  <>
                    <div className="review-diff-labels">
                      <span>{baseLabel}</span>
                      <span>In the collection now</span>
                    </div>
                    <JsonDiff a={strip(c.type === 'collection' ? base : findItem(base, c.id))} b={strip(c.type === 'collection' ? current : findItem(current, c.id))} />
                  </>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Comments({ review, onAdd }) {
  const [text, setText] = useState('');
  return (
    <div className="review-comments">
      <h4>Comments</h4>
      {(review.comments || []).map((c) => (
        <div key={c.id} className="review-comment">
          <div className="hint">
            <b>{c.author?.name || 'Someone'}</b> · {when(c.at)}
          </div>
          <div className="review-comment-text">{c.text}</div>
        </div>
      ))}
      {!review.comments?.length && <p className="hint">No comments yet.</p>}
      <textarea className="bulk-text" placeholder="Add a comment" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="row end">
        <button
          className="btn btn-sm"
          disabled={!text.trim()}
          onClick={async () => {
            await onAdd(text.trim());
            setText('');
          }}
        >
          Comment
        </button>
      </div>
    </div>
  );
}

function ReviewDetail({ review, collection, onBack }) {
  const role = useCollectionRole(collection.id);
  const saveReview = useStore((s) => s.saveReview);
  const deleteReview = useStore((s) => s.deleteReview);
  const merge = useStore((s) => s.mergeChangeRequest);
  const openModal = useStore((s) => s.openModal);
  const toast = useStore((s) => s.toast);
  const [choices, setChoices] = useState({});
  const [busy, setBusy] = useState(false);
  const [me, setMe] = useState(null);
  useEffect(() => void api.me().then(setMe, () => {}), []);
  const m = useMemo(() => mergeCollections(review.base, collection, review.proposed, choices), [review, collection, choices]);
  const canMerge = canRole(role, 'edit');
  const isAuthor = me && (review.author?.id ? review.author.id === me.id : review.author?.name === me.name);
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
  const status = (s) => run(() => saveReview({ ...review, status: s }), 'Could not change the status');
  return (
    <div className="review-detail">
      <button className="link-btn" onClick={onBack}>
        ← All change requests
      </button>
      <div className="review-title">
        <h3>{review.title}</h3>
        <span className={`review-status ${review.status}`}>{STATUS[review.status] || review.status}</span>
      </div>
      <div className="hint">
        {review.author?.name || 'Someone'} proposed this from <b>{review.source?.name || 'a fork'}</b> · {when(review.createdAt)}
        {review.updatedAt && review.updatedAt !== review.createdAt ? ` · updated ${when(review.updatedAt)}` : ''}
        {review.merged && ` · merged by ${review.merged.by?.name} ${when(review.merged.at)}`}
        {review.closed && review.status === 'declined' && ` · declined by ${review.closed.by?.name} ${when(review.closed.at)}`}
      </div>
      {review.description && <p className="review-description">{review.description}</p>}
      <h4>
        {m.changes.length} change{m.changes.length === 1 ? '' : 's'}
        {review.status === 'open' && m.conflicts.length > 0 && <span className="review-conflict-count"> · {m.conflicts.length} also changed in the collection since</span>}
      </h4>
      <ChangeList
        changes={m.changes}
        base={review.base}
        proposed={review.proposed}
        current={collection}
        conflicts={review.status === 'open' ? m.conflicts : []}
        choices={choices}
        setChoice={canMerge && review.status === 'open' ? (id, v) => setChoices({ ...choices, [id]: v }) : null}
        baseLabel="When forked"
      />
      {review.status === 'open' && (
        <div className="row" style={{ gap: 8, marginTop: 12 }}>
          <button
            className="btn btn-primary"
            disabled={busy || !canMerge}
            title={canMerge ? 'Merge into the collection; changes made there meanwhile are kept' : 'Only editors of the collection can merge'}
            onClick={() =>
              openModal({
                type: 'confirm',
                title: `Merge into ${collection.name}?`,
                message: `${m.changes.length} change${m.changes.length === 1 ? '' : 's'} from “${review.title}” go into ${collection.name}${m.conflicts.length ? `; for the ${m.conflicts.length} item${m.conflicts.length === 1 ? '' : 's'} also changed in the collection, your choices above apply` : ''}.`,
                confirmLabel: 'Merge',
                onConfirm: () => run(() => merge(review.id, choices), 'Could not merge'),
              })
            }
          >
            Merge
          </button>
          <button className="btn" disabled={busy || !(canMerge || isAuthor)} title={canMerge || isAuthor ? undefined : 'Only editors and its author can decline it'} onClick={() => status('declined')}>
            {isAuthor && !canMerge ? 'Close' : 'Decline'}
          </button>
        </div>
      )}
      {review.status === 'declined' && (canMerge || isAuthor) && (
        <div className="row" style={{ gap: 8, marginTop: 12 }}>
          <button className="btn" disabled={busy} onClick={() => status('open')}>
            Reopen
          </button>
          <button className="btn btn-danger" disabled={busy || !(isAuthor || canRole(role, 'delete'))} onClick={() => run(async () => (await deleteReview(review.id), onBack()), 'Could not delete')}>
            Delete
          </button>
        </div>
      )}
      <Comments review={review} onAdd={(text) => run(() => saveReview({ ...review, comments: [...(review.comments || []), { id: crypto.randomUUID(), text, at: Date.now() }] }), 'Could not comment')} />
    </div>
  );
}

/** For a fork: where it came from, what it changed, proposing it, and bringing the original's changes in. */
function ForkPanel({ fork }) {
  const forkOrigin = useStore((s) => s.forkOrigin);
  const propose = useStore((s) => s.proposeChanges);
  const updateFromOriginal = useStore((s) => s.updateForkFromOriginal);
  const toast = useStore((s) => s.toast);
  const [origin, setOrigin] = useState(null);
  const [mode, setMode] = useState(null); // 'propose' | 'update'
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [choices, setChoices] = useState({});
  const [busy, setBusy] = useState(false);
  const reload = () => forkOrigin(fork).then(setOrigin);
  useEffect(() => void reload(), [fork]);
  const st = useMemo(() => (origin ? forkStatus(fork, origin.original) : null), [fork, origin]);
  const open = origin?.reviews.find((r) => r.status === 'open');
  const run = async (fn, what) => {
    setBusy(true);
    try {
      await fn();
      setMode(null);
      await reload();
    } catch (e) {
      toast(`${what}: ${e.message}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  if (!origin) return <p className="hint">Loading…</p>;
  // the update preview compares in the original's ids
  const updateM = mode === 'update' && origin.original ? mergeCollections(fork.forkOf.base, toOriginal(fork), origin.original, choices) : null;
  return (
    <div className="fork-panel">
      <div className="fork-head">
        <Icon name="diff" size={14} />
        <span>
          Forked from <b>{fork.forkOf.name}</b>
          {origin.workspace && origin.wid !== useStore.getState().wid ? ` in ${origin.workspace.name}` : ''} · {when(fork.forkOf.forkedAt)}
          {fork.forkOf.updatedAt ? ` · updated from it ${when(fork.forkOf.updatedAt)}` : ''}
        </span>
      </div>
      {!origin.original && <p className="hint">The original isn't available here any more (deleted, or you no longer have access). You can keep using the fork.</p>}
      {origin.original && st && (
        <>
          <div className="fork-stats">
            <span>
              <b>{st.ours.length}</b> change{st.ours.length === 1 ? '' : 's'} in this fork
            </span>
            <span>
              <b>{st.theirs.length}</b> in {fork.forkOf.name} since {fork.forkOf.updatedAt ? 'the last update' : 'the fork'}
            </span>
          </div>
          {!mode && (
            <div className="row" style={{ gap: 8 }}>
              <button
                className="btn btn-primary btn-sm"
                disabled={!st.ours.length}
                onClick={() => {
                  setTitle(open?.title || '');
                  setDescription(open?.description || '');
                  setMode('propose');
                }}
              >
                {open ? 'Update the change request…' : 'Propose changes…'}
              </button>
              <button className="btn btn-sm" disabled={!st.theirs.length} onClick={() => (setChoices({}), setMode('update'))}>
                Update from {fork.forkOf.name}…
              </button>
            </div>
          )}
          {mode === 'propose' && (
            <div className="fork-form">
              <label className="form-col">
                <span className="label">Title</span>
                <input className="input" autoFocus value={title} placeholder={`Changes from ${fork.name}`} onChange={(e) => setTitle(e.target.value)} />
              </label>
              <label className="form-col">
                <span className="label">What and why</span>
                <textarea className="bulk-text" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="For the reviewers" />
              </label>
              <ChangeList changes={st.ours} base={fork.forkOf.base} proposed={toOriginal(fork)} baseLabel={fork.forkOf.name} proposedLabel="This fork" />
              <div className="row end" style={{ gap: 8 }}>
                <button className="btn btn-sm" onClick={() => setMode(null)}>
                  Cancel
                </button>
                <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => run(() => propose(fork.id, { title, description }), 'Could not propose')}>
                  {open ? 'Update change request' : 'Send change request'}
                </button>
              </div>
            </div>
          )}
          {mode === 'update' && updateM && (
            <div className="fork-form">
              <p className="hint">What changed in {fork.forkOf.name} comes into this fork; your own changes stay.</p>
              <ChangeList
                changes={updateM.changes}
                base={fork.forkOf.base}
                proposed={origin.original}
                current={toOriginal(fork)}
                conflicts={updateM.conflicts}
                choices={choices}
                setChoice={(id, v) => setChoices({ ...choices, [id]: v })}
                baseLabel="When forked"
                proposedLabel={fork.forkOf.name}
              />
              <div className="row end" style={{ gap: 8 }}>
                <button className="btn btn-sm" onClick={() => setMode(null)}>
                  Cancel
                </button>
                <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => run(() => updateFromOriginal(fork.id, choices), 'Could not update')}>
                  Update this fork
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {origin.reviews.length > 0 && (
        <div className="fork-requests">
          <h4>Change requests from this fork</h4>
          {origin.reviews.map((r) => (
            <div key={r.id} className="review-row static">
              <span className={`review-status ${r.status}`}>{STATUS[r.status]}</span>
              <b>{r.title}</b>
              <span className="hint">
                {when(r.updatedAt)}
                {r.comments?.length ? ` · ${r.comments.length} comment${r.comments.length === 1 ? '' : 's'}` : ''}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
/** A collection's change requests, and for a fork, the fork panel. */
export default function ChangeRequestsTab({ collectionId }) {
  const col = useStore((s) => s.collections.find((c) => c.id === collectionId));
  const all = useStore((s) => s.reviews); // a selector must return the same value for the same state: filter outside it
  const reviews = useMemo(() => all.filter((r) => r.target === collectionId), [all, collectionId]);
  const openModal = useStore((s) => s.openModal);
  const [selected, setSelected] = useState(null);
  const [filter, setFilter] = useState('open');
  if (!col) return null;
  const current = reviews.find((r) => r.id === selected);
  if (current) return <ReviewDetail review={current} collection={col} onBack={() => setSelected(null)} />;
  const shown = reviews.filter((r) => filter === 'all' || r.status === filter).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return (
    <div className="change-requests">
      {col.forkOf && <ForkPanel fork={col} />}
      <div className="row" style={{ gap: 8, alignItems: 'center', marginTop: col.forkOf ? 20 : 0 }}>
        <h4 style={{ margin: 0 }}>Change requests for {col.name}</h4>
        <div className="spacer" />
        <Select variant="ghost" value={filter} onChange={setFilter} options={[{ value: 'open', label: 'Open' }, { value: 'merged', label: 'Merged' }, { value: 'declined', label: 'Declined' }, { value: 'all', label: 'All' }]} />
        <button className="btn btn-sm" onClick={() => openModal({ type: 'fork', collectionId })}>
          Fork…
        </button>
      </div>
      {!shown.length && (
        <p className="hint">
          {filter === 'open' ? 'No open change requests. ' : 'None. '}
          To propose changes to {col.name}, fork it, change the fork, and propose the changes from the fork's Change requests tab. Editors review them here and merge what they accept.
        </p>
      )}
      {shown.map((r) => {
        const n = diffCollections(r.base, r.proposed).length;
        return (
          <button key={r.id} className="review-row" onClick={() => setSelected(r.id)}>
            <span className={`review-status ${r.status}`}>{STATUS[r.status]}</span>
            <b>{r.title}</b>
            <span className="hint">
              {r.author?.name || 'Someone'} · {n} change{n === 1 ? '' : 's'} · {when(r.updatedAt || r.createdAt)}
              {r.comments?.length ? ` · ${r.comments.length} comment${r.comments.length === 1 ? '' : 's'}` : ''}
            </span>
          </button>
        );
      })}
    </div>
  );
}
