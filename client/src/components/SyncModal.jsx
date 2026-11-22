// Optional sync with a self-hosted Dispatch sync server. Everything stays local until the user connects
// to a server and links a workspace; linked workspaces start private to their owner.
import React, { useEffect, useRef, useState } from 'react';
import { MergeView } from '@codemirror/merge';
import { EditorView } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { json } from '@codemirror/lang-json';
import { oneDark } from '@codemirror/theme-one-dark';
import { useStore } from '../store.js';
import { api } from '../api.js';
import { appInfo } from '../appActions.js';
import { Modal, Select, Toggle, SubTabs, Icon } from './ui.jsx';

const ago = (ts) => {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ts).toLocaleString();
};
const KIND = { collections: 'Collection', environments: 'Environment', globals: 'Globals' };

/** Runs an async action with busy state and error toasts. */
function useAction() {
  const toast = useStore((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const run = async (fn, ok) => {
    setBusy(true);
    try {
      const r = await fn();
      if (ok) toast(typeof ok === 'function' ? ok(r) : ok, 'success');
      return r;
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return [busy, run];
}

export default function SyncModal({ modal, close }) {
  const sync = useStore((s) => s.sync);
  const loadSync = useStore((s) => s.loadSync);
  const [tab, setTab] = useState(modal?.tab || 'workspace');
  useEffect(() => {
    loadSync();
  }, []);
  const account = sync?.account;
  const link = sync?.link;
  const tabs = [
    { id: 'workspace', label: 'This workspace' },
    ...(link ? [{ id: 'sharing', label: 'Sharing' }, { id: 'history', label: 'History' }] : []),
    ...(account ? [{ id: 'org', label: 'Organization' }] : []),
    { id: 'account', label: account ? 'Account' : 'Connect' },
  ];
  const current = tabs.some((t) => t.id === tab) ? tab : account ? 'workspace' : 'account';
  return (
    <Modal title="Sync" onClose={close} width={820} className="sync-modal">
      <SubTabs value={current} onChange={setTab} tabs={tabs} />
      <div className="sync-body">
        {!sync ? (
          <div className="hint">Loading…</div>
        ) : current === 'account' ? (
          <AccountTab sync={sync} onDone={() => setTab('workspace')} />
        ) : current === 'workspace' ? (
          <WorkspaceTab sync={sync} goConnect={() => setTab('account')} />
        ) : current === 'sharing' ? (
          <SharingTab sync={sync} />
        ) : current === 'history' ? (
          <HistoryTab sync={sync} />
        ) : (
          <OrgTab sync={sync} />
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- account
function AccountTab({ sync, onDone }) {
  const loadSync = useStore((s) => s.loadSync);
  const [busy, run] = useAction();
  const [server, setServer] = useState(sync.account?.server || '');
  const [probe, setProbe] = useState(null);
  // the company's sync server, from organization defaults (dispatch-defaults.json)
  useEffect(() => {
    appInfo().then((i) => i.orgDefaults?.syncServer && setServer((cur) => cur || i.orgDefaults.syncServer), () => {});
  }, []);
  const [f, setF] = useState({ username: sync.account?.user?.username || '', password: '', org: '', name: '', setupToken: '' });
  const set = (p) => setF({ ...f, ...p });
  if (sync.account && !sync.expired)
    return (
      <>
        <div className="setting">
          <div>
            <div className="setting-title">
              Signed in as <b>{sync.account.user.name}</b> ({sync.account.user.username})
            </div>
            <div className="hint mono">{sync.account.server}</div>
            <div className="hint">
              This computer appears as “{sync.account.device}” in sync history. Organizations: {sync.account.orgs.map((o) => `${o.name} (${o.role})`).join(', ') || 'none'}
            </div>
          </div>
          <button className="btn btn-sm" disabled={busy} onClick={() => run(async () => (await api.syncDisconnect(), loadSync()), 'Signed out')}>
            Sign out
          </button>
        </div>
        <p className="hint">Signing out stops syncing on this computer. Linked workspaces and their data stay here; sign in again to resume.</p>
        <ChangePassword />
      </>
    );
  const check = () => run(async () => setProbe(await api.syncProbe(server)));
  const connect = () =>
    run(async () => {
      await api.syncConnect({ server: probe?.server || server, ...f, setup: !!probe?.setupNeeded });
      await loadSync();
      onDone();
    }, probe?.setupNeeded ? 'Account and organization created' : 'Signed in');
  return (
    <>
      <p className="hint">
        Sync is optional. It shares collections, environments and globals of the workspaces you link with a <b>self-hosted</b> Dispatch sync server (see <code>sync-server/</code>). Nothing leaves this computer until you link a workspace, and secret values are never sent unless you turn that on for a workspace.
      </p>
      {sync.expired && <div className="notice bad">You were signed out of the sync server (password changed or session revoked). Sign in again to resume syncing.</div>}
      <div className="form-row">
        <span>Server address</span>
        <div className="row-inline">
          <input className="input" value={server} placeholder="http://sync.example.lan:4800" onChange={(e) => (setServer(e.target.value), setProbe(null))} onKeyDown={(e) => e.key === 'Enter' && check()} />
          <button className="btn btn-sm" disabled={busy || !server.trim()} onClick={check}>
            Check
          </button>
        </div>
      </div>
      {probe && (
        <>
          <div className="hint form-row-hint">
            <Icon name="check" size={12} /> Dispatch sync server {probe.version} {probe.setupNeeded ? '· new server, no accounts yet' : ''}
          </div>
          {probe.insecure && <div className="notice bad">This address uses plain HTTP over the network: passwords and synced data can be read in transit. Use HTTPS (a TLS reverse proxy or SYNC_TLS_CERT) outside a trusted network.</div>}
          {probe.setupNeeded && (
            <>
              <p className="hint">Create the first account. It becomes the owner of a new organization; you can add teammates afterwards.</p>
              <Field label="Organization name" value={f.org} onChange={(v) => set({ org: v })} placeholder="Acme" />
              <Field label="Your name" value={f.name} onChange={(v) => set({ name: v })} />
              <Field label="Setup token" value={f.setupToken} onChange={(v) => set({ setupToken: v })} placeholder="SYNC_SETUP_TOKEN, if the server has one" />
            </>
          )}
          <Field label="Username" value={f.username} onChange={(v) => set({ username: v })} />
          <Field label="Password" type="password" value={f.password} onChange={(v) => set({ password: v })} onEnter={connect} />
          <div className="form-row">
            <span />
            <div>
              <button className="btn btn-primary btn-sm" disabled={busy || !f.username || !f.password} onClick={connect}>
                {probe.setupNeeded ? 'Create account' : 'Sign in'}
              </button>
              <div className="hint">The password is not stored; this computer keeps an encrypted session token.</div>
            </div>
          </div>
        </>
      )}
    </>
  );
}

function Field({ label, value, onChange, type = 'text', placeholder, onEnter }) {
  return (
    <label className="form-row">
      <span>{label}</span>
      <input className="input" type={type} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && onEnter?.()} autoComplete={type === 'password' ? 'new-password' : 'off'} />
    </label>
  );
}

function ChangePassword() {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ current: '', password: '' });
  const [busy, run] = useAction();
  const loadSync = useStore((s) => s.loadSync);
  if (!open)
    return (
      <button className="link-btn" onClick={() => setOpen(true)}>
        Change password…
      </button>
    );
  return (
    <div className="sync-box">
      <Field label="Current password" type="password" value={f.current} onChange={(v) => setF({ ...f, current: v })} />
      <Field label="New password" type="password" value={f.password} onChange={(v) => setF({ ...f, password: v })} />
      <div className="form-row">
        <span />
        <div>
          <button className="btn btn-sm btn-primary" disabled={busy || f.password.length < 8} onClick={() => run(async () => (await api.syncRemote('POST', '/me/password', f), loadSync()), 'Password changed. Sign in again on every computer.')}>
            Change password
          </button>
          <div className="hint">Signs out every device, including this one.</div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- this workspace
function WorkspaceTab({ sync, goConnect }) {
  const wid = useStore((s) => s.wid);
  const wsName = useStore((s) => s.workspaces.find((w) => w.id === s.wid)?.name);
  const loadSync = useStore((s) => s.loadSync);
  const [busy, run] = useAction();
  const { account, link } = sync;
  if (!account && !link)
    return (
      <div className="sync-empty">
        <Icon name="cloud" size={28} />
        <p>
          <b>{wsName}</b> is stored only on this computer.
        </p>
        <p className="hint">Connect to a self-hosted Dispatch sync server to share workspaces with your team or between your computers.</p>
        <button className="btn btn-primary btn-sm" onClick={goConnect}>
          Connect to a sync server
        </button>
      </div>
    );
  if (!link) return <LinkWorkspace sync={sync} wsName={wsName} />;
  const syncNow = () => run(() => useStore.getState().syncNow());
  return (
    <>
      {sync.expired && <div className="notice bad">Signed out of the sync server: nothing syncs until you sign in again (Connect tab).</div>}
      {link.lastError && (
        <div className="notice bad">
          <b>Last sync failed</b> ({ago(link.lastErrorAt)}): {link.lastError}
        </div>
      )}
      <div className="setting">
        <div>
          <div className="setting-title">
            Linked to “{link.remoteName}” <span className={`pill ${link.visibility === 'shared' ? 'pill-shared' : ''}`}>{link.visibility === 'shared' ? 'Shared' : 'Private'}</span> <span className="pill">{link.role === 'viewer' ? 'View only' : link.role}</span>
          </div>
          <div className="hint mono">{link.server}</div>
          <div className="hint">
            Last synced {ago(link.lastSync)}
            {link.role === 'viewer' ? ' · You can view this workspace but not change it: local edits stay on this computer.' : ''}
          </div>
        </div>
        <button className="btn btn-primary btn-sm" disabled={busy || sync.syncing || !account} onClick={syncNow}>
          <Icon name="refresh" size={12} /> {sync.syncing || busy ? 'Syncing…' : 'Sync now'}
        </button>
      </div>
      <div className="setting">
        <div>
          <div className="setting-title">Sync automatically</div>
          <div className="hint">Syncs a few seconds after you change something here, and checks the server every 30 seconds. Off: only when you press Sync now.</div>
        </div>
        <Toggle checked={!!link.auto} onChange={(v) => run(async () => (await api.syncSettings(wid, { auto: v }), loadSync()))} />
      </div>
      {sync.conflicts.length > 0 && <Conflicts sync={sync} />}
      <div className="setting">
        <div>
          <div className="setting-title">Waiting to be sent</div>
          <div className="hint">{sync.pending.length ? sync.pending.map((p) => `${p.op === 'delete' ? 'Delete ' : ''}${KIND[p.kind]} “${p.name || p.id}”`).join(' · ') : 'Nothing: this computer is up to date with what it last synced.'}</div>
          {sync.notSent?.length > 0 && (
            <div className="hint sync-not-sent">
              Kept on this computer, your role does not allow sending them: {sync.notSent.map((p) => `${KIND[p.kind]} “${p.name || p.id}” (${p.reason})`).join(' · ')}
            </div>
          )}
        </div>
      </div>
      <SecretsSetting sync={sync} />
      <div className="setting">
        <div>
          <div className="setting-title">What is synced</div>
          <div className="hint">Collections, environments and globals, with variables’ initial values. Current values, secrets (unless shared below), OAuth tokens, history, saved responses, cookies, the vault, mocks and monitors stay on this computer.</div>
        </div>
      </div>
      <div className="setting">
        <div>
          <div className="setting-title">Unlink</div>
          <div className="hint">Stops syncing this workspace. Your local data and the server copy are both kept, except collections you could only view or test, which are removed from this computer.</div>
        </div>
        <button
          className="btn btn-sm btn-danger-ghost"
          onClick={() =>
            useStore.getState().openModal({
              type: 'confirm',
              title: 'Unlink workspace',
              message: `Stop syncing “${wsName}” with “${link.remoteName}”? Nothing is deleted on the server. Collections you can only view or test are removed from this computer; everything else stays.`,
              confirmLabel: 'Unlink',
              onConfirm: async () => {
                await api.syncUnlink(wid);
                await loadSync();
                useStore.getState().openModal({ type: 'sync' });
              },
            })
          }
        >
          Unlink
        </button>
      </div>
    </>
  );
}

function LinkWorkspace({ sync, wsName }) {
  const wid = useStore((s) => s.wid);
  const loadSync = useStore((s) => s.loadSync);
  const [busy, run] = useAction();
  const [remote, setRemote] = useState(null);
  const [pick, setPick] = useState('');
  const [org, setOrg] = useState(sync.account.orgs[0]?.id || '');
  useEffect(() => {
    api.syncWorkspaces().then(setRemote, () => setRemote([]));
  }, []);
  const linkNew = () =>
    run(async () => {
      const r = await api.syncLink(wid, { name: wsName, orgId: org });
      await useStore.getState().afterSync(r);
    }, 'Linked. The workspace is private to you until you share it.');
  const others = (remote || []).filter((w) => !w.linkedHere);
  return (
    <>
      <div className="setting">
        <div>
          <div className="setting-title">
            Sync “{wsName}” with {sync.account.server}
          </div>
          <div className="hint">
            Creates a workspace on the server that <b>only you</b> can see, and sends this workspace’s collections, environments and globals to it. Secret values stay on this computer. Share it with your team afterwards in the Sharing tab.
          </div>
          {sync.account.orgs.length > 1 && <Select value={org} onChange={setOrg} options={sync.account.orgs.map((o) => ({ value: o.id, label: o.name }))} style={{ marginTop: 8, width: 240 }} />}
        </div>
        <button className="btn btn-primary btn-sm" disabled={busy} onClick={linkNew}>
          Link workspace
        </button>
      </div>
      <div className="setting">
        <div style={{ flex: 1 }}>
          <div className="setting-title">Or open a workspace from the server</div>
          <div className="hint">Workspaces you own or that were shared with you. Opening one creates a new local workspace linked to it.</div>
          {remote === null ? (
            <div className="hint">Loading…</div>
          ) : others.length ? (
            <Select value={pick} onChange={setPick} placeholder="Choose a server workspace" options={others.map((w) => ({ value: w.id, label: `${w.name} · ${w.owner}${w.role === 'viewer' ? ' · view only' : ''}` }))} style={{ marginTop: 8, width: 360 }} />
          ) : (
            <div className="hint">None yet.</div>
          )}
        </div>
        <button
          className="btn btn-sm"
          disabled={busy || !pick}
          onClick={() =>
            run(async () => {
              const ws = await api.syncClone(pick);
              const s = useStore.getState();
              useStore.setState({ workspaces: await api.workspaces() });
              await s.loadWorkspace(ws.id);
              await loadSync();
            }, 'Workspace opened')
          }
        >
          Open
        </button>
      </div>
    </>
  );
}

function SecretsSetting({ sync }) {
  const wid = useStore((s) => s.wid);
  const loadSync = useStore((s) => s.loadSync);
  const [busy, run] = useAction();
  const [pass, setPass] = useState('');
  const { link, secrets } = sync;
  const save = (patch) => run(async () => (await api.syncSettings(wid, patch), setPass(''), loadSync()), 'Saved');
  return (
    <div className="setting setting-col">
      <div className="setting-row">
        <div>
          <div className="setting-title">Share secret values</div>
          <div className="hint">
            {link.shareSecrets
              ? `On: ${secrets.shared} secret value(s) are sent end-to-end encrypted with this workspace’s passphrase. The server cannot read them; teammates need the same passphrase.`
              : `Off: ${secrets.keptLocal} secret value(s) stay on this computer. Teammates fill in their own.`}
          </div>
        </div>
        <Toggle
          checked={!!link.shareSecrets}
          onChange={(v) => {
            if (!v) return save({ shareSecrets: false });
            if (!pass)
              return useStore.getState().toast('Enter the workspace passphrase first (at least 8 characters). Everyone who should see the secrets enters the same one.', 'error');
            useStore.getState().openModal({
              type: 'confirm',
              title: 'Share secret values',
              message: 'Secret variables and auth credentials of this workspace will be sent to the sync server, encrypted with the passphrase. Anyone with the passphrase and access to this workspace can read them. Continue?',
              confirmLabel: 'Share secrets',
              onConfirm: async () => {
                await api.syncSettings(wid, { shareSecrets: true, passphrase: pass });
                setPass('');
                await loadSync();
                useStore.getState().openModal({ type: 'sync' });
              },
            });
          }}
        />
      </div>
      {secrets.keyMismatch > 0 && <div className="notice bad">{secrets.keyMismatch} shared secret(s) were encrypted with a different passphrase. They are left unchanged on the server; enter the passphrase your team uses.</div>}
      <div className="row-inline">
        <input className="input" type="password" value={pass} placeholder={link.hasPassphrase ? 'Passphrase set · enter a new one to change it' : 'Workspace passphrase'} onChange={(e) => setPass(e.target.value)} autoComplete="new-password" style={{ maxWidth: 320 }} />
        {link.shareSecrets && (
          <button className="btn btn-sm" disabled={busy || pass.length < 8} onClick={() => save({ passphrase: pass })}>
            Change passphrase
          </button>
        )}
      </div>
    </div>
  );
}

function Conflicts({ sync }) {
  const [open, setOpen] = useState(null);
  const [busy, run] = useAction();
  const resolve = (c, choice) => run(() => useStore.getState().resolveConflict(c.kind, c.id, choice), 'Resolved');
  return (
    <div className="sync-conflicts">
      <div className="setting-title">
        <Icon name="alert" size={13} /> {sync.conflicts.length} conflict{sync.conflicts.length > 1 ? 's' : ''}: changed here and on the server
      </div>
      <p className="hint">Nothing was overwritten. Until you choose, these items are not synced.</p>
      {sync.conflicts.map((c) => {
        const key = c.kind + c.id;
        return (
          <div key={key} className="sync-conflict">
            <div className="sync-conflict-head">
              <div>
                <b>
                  {KIND[c.kind]} “{c.name}”
                </b>
                <div className="hint">
                  {c.reason}
                  {c.paths.length ? ` · ${c.paths.slice(0, 4).join(', ')}${c.paths.length > 4 ? ` and ${c.paths.length - 4} more` : ''}` : ''}
                </div>
              </div>
              <div className="row-inline">
                <button className="link-btn" onClick={() => setOpen(open === key ? null : key)}>
                  {open === key ? 'Hide' : 'Compare'}
                </button>
                <button className="btn btn-sm" disabled={busy} onClick={() => resolve(c, 'mine')} title="Send this computer’s version to the server">
                  Keep mine
                </button>
                <button className="btn btn-sm" disabled={busy} onClick={() => resolve(c, 'theirs')} title="Replace this computer’s version with the server’s">
                  Keep theirs
                </button>
                {c.kind !== 'globals' && c.mine && c.theirs && (
                  <button className="btn btn-sm" disabled={busy} onClick={() => resolve(c, 'both')} title="Keep yours as a separate copy and take the server’s">
                    Keep both
                  </button>
                )}
              </div>
            </div>
            {open === key && <ConflictDiff mine={c.mine} theirs={c.theirs} />}
          </div>
        );
      })}
    </div>
  );
}

function ConflictDiff({ mine, theirs }) {
  const host = useRef(null);
  const theme = useStore((s) => s.theme);
  useEffect(() => {
    if (!host.current) return;
    host.current.innerHTML = '';
    const ext = [EditorView.editable.of(false), EditorState.readOnly.of(true), EditorView.lineWrapping, json(), ...(theme === 'dark' ? [oneDark] : [])];
    const txt = (v) => (v ? JSON.stringify(v, null, 2) : '(deleted)');
    const mv = new MergeView({ a: { doc: txt(mine), extensions: ext }, b: { doc: txt(theirs), extensions: ext }, parent: host.current, collapseUnchanged: { margin: 3, minSize: 6 }, highlightChanges: true });
    return () => mv.destroy();
  }, [mine, theirs, theme]);
  return (
    <div className="sync-diff">
      <div className="sync-diff-head">
        <span>This computer</span>
        <span>Server</span>
      </div>
      <div ref={host} className="sync-diff-view" />
    </div>
  );
}

// ---------------------------------------------------------------- sharing
const ROLE_OPTS = [
  { value: 'viewer', label: 'Can view' },
  { value: 'editor', label: 'Can edit' },
  { value: 'admin', label: 'Admin' },
];
function SharingTab({ sync }) {
  const [busy, run] = useAction();
  const [info, setInfo] = useState(null);
  const [org, setOrg] = useState(null);
  const [add, setAdd] = useState({ who: '', role: 'editor' });
  const remoteId = sync.link.remoteId;
  const load = async () => {
    const w = await api.syncRemote('GET', `/workspaces/${remoteId}`);
    setInfo(w);
    setOrg(await api.syncRemote('GET', `/orgs/${w.orgId}`));
  };
  useEffect(() => {
    load().catch((e) => useStore.getState().toast(e.message, 'error'));
  }, [remoteId]);
  if (!info || !org) return <div className="hint">Loading…</div>;
  const isAdmin = info.role === 'admin';
  const nameOf = (g) => (g.type === 'org' ? `Everyone in ${org.name}` : g.type === 'team' ? `Team ${org.teams.find((t) => t.id === g.principal)?.name || '(deleted)'}` : org.members.find((m) => m.id === g.principal)?.name || '(removed)');
  const save = (grants) => run(async () => (setInfo(await api.syncRemote('PUT', `/workspaces/${remoteId}/access`, { grants })), useStore.getState().loadSync()), 'Sharing updated');
  const candidates = [
    { value: `org:${org.id}`, label: `Everyone in ${org.name}` },
    ...org.teams.map((t) => ({ value: `team:${t.id}`, label: `Team: ${t.name} (${t.members.length})` })),
    ...org.members.filter((m) => m.id !== info.ownerId).map((m) => ({ value: `user:${m.id}`, label: `${m.name} (${m.username})` })),
  ].filter((c) => !info.grants.some((g) => `${g.type}:${g.principal}` === c.value));
  return (
    <>
      <p className="hint">
        {info.grants.length ? 'Shared with the people below.' : <b>Private: only you ({info.owner}) can see this workspace.</b>} Organization admins cannot see workspaces that are not shared with them. New collections are only for the people added to them: open a collection's <b>Access</b> tab to add people or open it to the whole workspace. People see secret values only if you share secrets and give them the passphrase.
      </p>
      <table className="data-table">
        <tbody>
          <tr>
            <td>
              {org.members.find((m) => m.id === info.ownerId)?.name || info.owner} <span className="hint">· owner</span>
            </td>
            <td className="hint">Admin</td>
            <td />
          </tr>
          {info.grants.map((g) => (
            <tr key={g.type + g.principal}>
              <td>{nameOf(g)}</td>
              <td style={{ width: 150 }}>{isAdmin ? <Select value={g.role} onChange={(role) => save(info.grants.map((x) => (x === g ? { ...g, role } : x)))} options={ROLE_OPTS} /> : ROLE_OPTS.find((r) => r.value === g.role)?.label}</td>
              <td className="right" style={{ width: 70 }}>
                {isAdmin && (
                  <button className="link-btn" disabled={busy} onClick={() => save(info.grants.filter((x) => x !== g))}>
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
          <Select value={add.who} onChange={(who) => setAdd({ ...add, who })} options={candidates} placeholder="Share with…" style={{ width: 300 }} />
          <Select value={add.role} onChange={(role) => setAdd({ ...add, role })} options={ROLE_OPTS} style={{ width: 130 }} />
          <button
            className="btn btn-primary btn-sm"
            disabled={busy || !add.who}
            onClick={() => {
              const [type, principal] = add.who.split(':');
              save([...info.grants, { type, principal, role: add.role }]);
              setAdd({ ...add, who: '' });
            }}
          >
            Share
          </button>
        </div>
      ) : (
        <p className="hint">Only workspace admins can change sharing.</p>
      )}
    </>
  );
}

// ---------------------------------------------------------------- history
function HistoryTab({ sync }) {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    api.syncRemote('GET', `/workspaces/${sync.link.remoteId}/history?limit=200`).then(setRows, (e) => (setRows([]), useStore.getState().toast(e.message, 'error')));
  }, [sync.link.remoteId, sync.link.lastSync]);
  const op = { create: 'Created', update: 'Changed', delete: 'Deleted', access: 'Changed who has access to' };
  return (
    <>
      <div className="setting-title">Changes on the server</div>
      <p className="hint">Every change anyone synced, with the computer it came from. The server keeps the last 50 versions of each item.</p>
      <div className="sync-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              <th>What</th>
              <th>Computer</th>
            </tr>
          </thead>
          <tbody>
            {rows === null && (
              <tr>
                <td colSpan={4} className="hint">
                  Loading…
                </td>
              </tr>
            )}
            {rows?.map((r) => (
              <tr key={r.seq}>
                <td title={new Date(r.ts).toLocaleString()}>{ago(r.ts)}</td>
                <td>{r.user}</td>
                <td>
                  {op[r.op]} {KIND[r.kind]?.toLowerCase()} “{r.name || r.id}” <span className="hint">v{r.rev}</span>
                </td>
                <td className="hint">{r.device}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="setting-title" style={{ marginTop: 16 }}>
        On this computer
      </div>
      <div className="sync-scroll">
        <table className="data-table">
          <tbody>
            {sync.log.map((l, i) => (
              <tr key={i} className={l.type === 'error' ? 'sync-log-error' : ''}>
                <td style={{ width: 120 }} title={new Date(l.ts).toLocaleString()}>
                  {ago(l.ts)}
                </td>
                <td>
                  {l.type === 'sync'
                    ? `Synced (${l.reason}): ${[l.pulled && `${l.pulled} received`, l.merged && `${l.merged} merged`, l.pushed && `${l.pushed} sent`, l.deleted && `${l.deleted} deleted`, l.conflicts && `${l.conflicts} conflict(s)`].filter(Boolean).join(', ') || 'nothing to do'}`
                    : l.message}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- organization
function OrgTab({ sync }) {
  const [busy, run] = useAction();
  const [orgId, setOrgId] = useState(sync.account.orgs[0]?.id);
  const [org, setOrg] = useState(null);
  const [nm, setNm] = useState({ username: '', name: '', password: '', role: 'member' });
  const [team, setTeam] = useState('');
  const me = sync.account.user.id;
  const load = () => orgId && api.syncRemote('GET', `/orgs/${orgId}`).then(setOrg, (e) => useStore.getState().toast(e.message, 'error'));
  useEffect(() => {
    load();
  }, [orgId]);
  if (!orgId) return <p className="hint">You are not in any organization on this server.</p>;
  if (!org) return <div className="hint">Loading…</div>;
  const admin = ['admin', 'owner'].includes(org.role);
  const call = (method, path, body, ok) => run(async () => (await api.syncRemote(method, path, body), load()), ok);
  return (
    <>
      {sync.account.orgs.length > 1 && <Select value={orgId} onChange={setOrgId} options={sync.account.orgs.map((o) => ({ value: o.id, label: o.name }))} style={{ width: 240, marginBottom: 10 }} />}
      <div className="setting-title">
        {org.name} <span className="pill">{org.role}</span>
      </div>
      <p className="hint">Members can create their own (private) workspaces and see workspaces shared with them. Admins manage members and teams; they do not automatically see private workspaces.</p>
      <table className="data-table">
        <thead>
          <tr>
            <th>Member</th>
            <th>Role</th>
            <th>Teams</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {org.members.map((m) => (
            <tr key={m.id}>
              <td>
                {m.name} <span className="hint">({m.username})</span>
              </td>
              <td style={{ width: 130 }}>
                {admin && m.id !== me ? (
                  <Select value={m.role} onChange={(role) => call('PATCH', `/orgs/${orgId}/members/${m.id}`, { role }, 'Role changed')} options={['member', 'admin', 'owner'].map((r) => ({ value: r, label: r }))} />
                ) : (
                  m.role
                )}
              </td>
              <td>
                {org.teams.map((t) => {
                  const inT = t.members.includes(m.id);
                  return admin ? (
                    <label key={t.id} className="sync-team-chip">
                      <input type="checkbox" checked={inT} disabled={busy} onChange={() => call(inT ? 'DELETE' : 'PUT', `/teams/${t.id}/members/${m.id}`)} /> {t.name}
                    </label>
                  ) : inT ? (
                    <span key={t.id} className="pill">
                      {t.name}
                    </span>
                  ) : null;
                })}
              </td>
              <td className="right" style={{ width: 70 }}>
                {admin && m.id !== me && (
                  <button className="link-btn" onClick={() => useStore.getState().openModal({ type: 'confirm', title: 'Remove member', message: `Remove ${m.name} from ${org.name}? They lose access to every workspace of this organization at their next sync. Their local copies stay on their computers.`, confirmLabel: 'Remove', danger: true, onConfirm: () => call('DELETE', `/orgs/${orgId}/members/${m.id}`, undefined, 'Member removed').then(() => useStore.getState().openModal({ type: 'sync', tab: 'org' })) })}>
                    Remove
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {admin && (
        <>
          <div className="setting-title" style={{ marginTop: 16 }}>
            Add a member
          </div>
          <p className="hint">Adds an existing account on this server, or creates one with a first password you hand over to them.</p>
          <div className="row-inline wrap">
            <input className="input" placeholder="Username" value={nm.username} onChange={(e) => setNm({ ...nm, username: e.target.value })} style={{ width: 140 }} />
            <input className="input" placeholder="Name" value={nm.name} onChange={(e) => setNm({ ...nm, name: e.target.value })} style={{ width: 140 }} />
            <input className="input" type="password" placeholder="First password (new accounts)" value={nm.password} onChange={(e) => setNm({ ...nm, password: e.target.value })} style={{ width: 210 }} autoComplete="new-password" />
            <Select value={nm.role} onChange={(role) => setNm({ ...nm, role })} options={['member', 'admin'].map((r) => ({ value: r, label: r }))} style={{ width: 110 }} />
            <button className="btn btn-sm btn-primary" disabled={busy || !nm.username} onClick={() => call('POST', `/orgs/${orgId}/members`, nm, 'Member added').then(() => setNm({ username: '', name: '', password: '', role: 'member' }))}>
              Add
            </button>
          </div>
          <div className="setting-title" style={{ marginTop: 16 }}>
            Teams
          </div>
          <div className="row-inline wrap">
            {org.teams.map((t) => (
              <span key={t.id} className="pill">
                {t.name} · {t.members.length}{' '}
                <button className="link-btn" title="Delete team" onClick={() => call('DELETE', `/teams/${t.id}`, undefined, 'Team deleted')}>
                  ×
                </button>
              </span>
            ))}
            <input className="input" placeholder="New team" value={team} onChange={(e) => setTeam(e.target.value)} style={{ width: 160 }} onKeyDown={(e) => e.key === 'Enter' && team.trim() && call('POST', `/orgs/${orgId}/teams`, { name: team }, 'Team created').then(() => setTeam(''))} />
            <button className="btn btn-sm" disabled={busy || !team.trim()} onClick={() => call('POST', `/orgs/${orgId}/teams`, { name: team }, 'Team created').then(() => setTeam(''))}>
              Create team
            </button>
          </div>
        </>
      )}
    </>
  );
}
