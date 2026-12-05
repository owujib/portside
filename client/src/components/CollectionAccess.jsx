// Roles and permissions on one collection of a synced workspace (see docs/USER-GUIDE.md › Collection access).
// The sync server enforces them: people who are not added never receive the collection.
import React, { useEffect, useState } from 'react';
import { useStore } from '../store.js';
import { api } from '../api.js';
import { Select, Icon } from './ui.jsx';

export const ROLES = [
  { value: 'viewer', label: 'Viewer', hint: 'Reads the requests. Cannot send or change them.' },
  { value: 'tester', label: 'Tester', hint: 'Also sends requests and runs the collection. Cannot change it.' },
  { value: 'editor', label: 'Editor', hint: 'Also changes requests, folders and settings.' },
  { value: 'admin', label: 'Admin', hint: 'Also deletes the collection and decides who has access.' },
];
export const roleLabel = (r) => ROLES.find((x) => x.value === r)?.label || r;
const RANK = { viewer: 0, tester: 1, editor: 2, admin: 3 };
const NEED = { read: 0, send: 1, edit: 2, delete: 3, manage: 3 };
/** What a role allows; no role (not synced, or created here) allows everything. */
export const canRole = (role, action) => !role || (RANK[role] ?? 3) >= NEED[action];
/** Your role on a collection of the current workspace, or null when nothing restricts it. */
export const useCollectionRole = (collectionId) => useStore((s) => (collectionId && s.sync?.access?.[collectionId]?.role) || null);
export const useCollectionAccess = (collectionId) => useStore((s) => (collectionId && s.sync?.access?.[collectionId]) || null);

/** Opens the collection's tab on its Access section. */
export function openAccess(collectionId) {
  const s = useStore.getState();
  s.openItem(collectionId, collectionId);
  const t = useStore.getState().tabs.find((x) => x.kind === 'collection' && x.refId === collectionId);
  if (t) s.setTabUi(t.id, { tab: 'access' });
}

/** "You are a Viewer…" strip shown above requests and collections you cannot fully use. */
export function RoleBanner({ collectionId, name }) {
  const role = useCollectionRole(collectionId);
  if (!role || canRole(role, 'edit')) return null;
  return (
    <div className="role-banner" role="status">
      <Icon name="lock" size={13} />
      <span>
        <b>{roleLabel(role)}</b> of “{name}”: {role === 'viewer' ? 'you can read these requests, not send or change them.' : 'you can send these requests and run the collection, not change them.'}
      </span>
      <button className="link-btn" onClick={() => openAccess(collectionId)}>
        Who has access
      </button>
    </div>
  );
}

export default function CollectionAccess({ collectionId }) {
  const sync = useStore((s) => s.sync);
  const access = useCollectionAccess(collectionId);
  const toast = useStore((s) => s.toast);
  const [info, setInfo] = useState(null);
  const [org, setOrg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [add, setAdd] = useState({ who: '', role: 'tester' });
  const remoteId = sync?.link?.remoteId;
  const load = async () => {
    const [a, w] = await Promise.all([api.syncRemote('GET', `/workspaces/${remoteId}/collections/${collectionId}/access`), api.syncRemote('GET', `/workspaces/${remoteId}`)]);
    setInfo(a);
    setOrg(await api.syncRemote('GET', `/orgs/${w.orgId}`).catch(() => null));
  };
  useEffect(() => {
    if (remoteId && access) load().catch((e) => toast(e.message, 'error'));
  }, [remoteId, collectionId, !!access]);

  if (!sync?.link)
    return (
      <div className="access-empty">
        <Icon name="cloud" size={22} />
        <p>
          Access control applies to workspaces shared through a sync server. This workspace is only on this computer, so only you can use it.
        </p>
        <button className="btn btn-sm" onClick={() => useStore.getState().openModal({ type: 'sync' })}>
          Set up sync
        </button>
      </div>
    );
  if (!access)
    return (
      <div className="access-empty">
        <Icon name="refresh" size={22} />
        <p>Sync this workspace first. A new collection is shared with nobody but you (and the workspace admins) until you add people here.</p>
        <button className="btn btn-sm" onClick={() => useStore.getState().syncNow()}>
          Sync now
        </button>
      </div>
    );
  if (!info) return <div className="hint pad">Loading…</div>;

  const isAdmin = info.role === 'admin';
  const nameOf = (g) =>
    g.type === 'org' ? `Everyone in ${org?.name || 'the organization'}` : g.type === 'team' ? `Team ${org?.teams.find((t) => t.id === g.principal)?.name || '(deleted)'}` : (() => {
      const m = org?.members.find((x) => x.id === g.principal);
      return m ? `${m.name} (${m.username})` : '(removed member)';
    })();
  const save = async (next, msg) => {
    setBusy(true);
    try {
      setInfo(await api.syncRemote('PUT', `/workspaces/${remoteId}/collections/${collectionId}/access`, { mode: next.mode, grants: next.grants }));
      toast(msg || 'Access updated', 'success');
      await api.syncNow(useStore.getState().wid).catch(() => {});
      await useStore.getState().loadSync();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const candidates = org
    ? [
        { value: `org:${org.id}`, label: `Everyone in ${org.name}` },
        ...org.teams.map((t) => ({ value: `team:${t.id}`, label: `Team: ${t.name} (${t.members.length})` })),
        ...org.members.map((m) => ({ value: `user:${m.id}`, label: `${m.name} (${m.username})` })),
      ].filter((c) => !info.grants.some((g) => `${g.type}:${g.principal}` === c.value))
    : [];

  return (
    <div className="access">
      <div className="access-you">
        Your role: <b>{roleLabel(info.role)}</b> <span className="hint">· {ROLES.find((r) => r.value === info.role)?.hint}</span>
      </div>

      <div className="setting-title">Who can use this collection</div>
      <div className="access-modes">
        {[
          { value: 'closed', title: 'Only people added below', text: 'Everyone else in the workspace does not receive the collection at all. Workspace admins always have access.' },
          { value: 'open', title: 'Everyone in this workspace', text: 'Workspace editors can edit it, workspace viewers can send and run it (Tester). People added below can get more.' },
        ].map((m) => (
          <label key={m.value} className={`access-mode ${info.mode === m.value ? 'on' : ''} ${!isAdmin ? 'disabled' : ''}`}>
            <input type="radio" name="mode" checked={info.mode === m.value} disabled={!isAdmin || busy} onChange={() => save({ ...info, mode: m.value }, m.value === 'open' ? 'Open to the whole workspace' : 'Only added people have access')} />
            <span>
              <b>{m.title}</b>
              <span className="hint">{m.text}</span>
            </span>
          </label>
        ))}
      </div>

      <div className="setting-title">People and teams</div>
      <table className="data-table">
        <tbody>
          {!info.grants.length && (
            <tr>
              <td colSpan={3} className="hint">
                Nobody has been added yet.
              </td>
            </tr>
          )}
          {info.grants.map((g) => (
            <tr key={g.type + g.principal}>
              <td>{nameOf(g)}</td>
              <td style={{ width: 160 }}>{isAdmin ? <Select value={g.role} disabled={busy} onChange={(role) => save({ ...info, grants: info.grants.map((x) => (x === g ? { ...g, role } : x)) })} options={ROLES} /> : roleLabel(g.role)}</td>
              <td className="right" style={{ width: 80 }}>
                {isAdmin && (
                  <button className="link-btn" disabled={busy} onClick={() => save({ ...info, grants: info.grants.filter((x) => x !== g) }, 'Removed: their copy is deleted at their next sync')}>
                    Remove
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {isAdmin ? (
        <div className="row-inline" style={{ marginTop: 12 }}>
          <Select value={add.who} onChange={(who) => setAdd({ ...add, who })} options={candidates} placeholder="Add a person or team…" style={{ width: 320 }} />
          <Select value={add.role} onChange={(role) => setAdd({ ...add, role })} options={ROLES} style={{ width: 140 }} />
          <button
            className="btn btn-primary btn-sm"
            disabled={busy || !add.who}
            onClick={() => {
              const [type, principal] = add.who.split(':');
              save({ ...info, grants: [...info.grants, { type, principal, role: add.role }] }, 'Added: they receive the collection at their next sync');
              setAdd({ ...add, who: '' });
            }}
          >
            Add
          </button>
        </div>
      ) : (
        <p className="hint">Only admins of this collection can change who has access.</p>
      )}

      <table className="data-table access-roles">
        <thead>
          <tr>
            <th>Role</th>
            <th>Can</th>
          </tr>
        </thead>
        <tbody>
          {ROLES.map((r) => (
            <tr key={r.value}>
              <td>{r.label}</td>
              <td className="hint">{r.hint}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">
        Enforced by the sync server: people who are not added never receive the collection, and the server refuses changes their role does not allow. Keep credentials in the collection (its
        authorization or variables) rather than in shared environments, so they only reach its members.
      </p>
    </div>
  );
}
