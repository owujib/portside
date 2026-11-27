import React, { useEffect, useState } from 'react';
import { AboutModal } from './AppMenu.jsx';
import { appInfo } from '../appActions.js';
import { walk, findItem } from '@shared/model.js';
import { useStore } from '../store.js';
import { api } from '../api.js';
import { Modal, Select, Toggle, SubTabs, IconButton, Icon } from './ui.jsx';
import CommandPalette from './CommandPalette.jsx';
import { SHORTCUTS, OTHER_SHORTCUTS, keyLabel } from '../shortcuts.js';
import { CompareResponsesModal } from './ResponseHistory.jsx';
import SyncModal from './SyncModal.jsx';
import { ForkModal } from './Reviews.jsx';
import { NAME } from '../brand.js';

export default function Modals() {
  const modal = useStore((s) => s.modal);
  const close = useStore((s) => s.closeModal);
  if (!modal) return null;
  const C = { import: ImportModal, save: SaveModal, unsaved: UnsavedModal, confirm: ConfirmModal, prompt: PromptModal, cookies: CookiesModal, vault: VaultModal, settings: SettingsModal, newEntity: NewEntityModal, workspaces: WorkspacesModal, shortcuts: ShortcutsModal, search: CommandPalette, compareResponses: CompareResponsesModal, move: MoveModal, sync: SyncModal, about: AboutModal, fork: ForkModal }[modal.type];
  return C ? <C modal={modal} close={close} /> : null;
}

function ConfirmModal({ modal, close }) {
  return (
    <Modal
      title={modal.title || 'Are you sure?'}
      onClose={close}
      width={440}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button
            className={`btn ${modal.danger ? 'btn-danger' : 'btn-primary'}`}
            autoFocus
            onClick={() => {
              close();
              modal.onConfirm?.();
            }}
          >
            {modal.confirmLabel || (modal.danger ? 'Delete' : 'OK')}
          </button>
        </>
      }
    >
      <p>{modal.message}</p>
    </Modal>
  );
}

function PromptModal({ modal, close }) {
  const [v, setV] = useState(modal.value || '');
  const ok = () => {
    close();
    modal.onSubmit?.(v.trim());
  };
  return (
    <Modal
      title={modal.title}
      onClose={close}
      width={420}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={ok} disabled={!v.trim()}>
            {modal.submitLabel || 'OK'}
          </button>
        </>
      }
    >
      <input className="input" autoFocus value={v} placeholder={modal.placeholder} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && v.trim() && ok()} />
    </Modal>
  );
}

function UnsavedModal({ modal, close }) {
  const s = useStore.getState();
  return (
    <Modal
      title="Unsaved changes"
      onClose={close}
      width={460}
      footer={
        <>
          <button
            className="btn btn-danger-ghost"
            onClick={() => {
              close();
              s.closeTab(modal.tabId, true);
            }}
          >
            Don't save
          </button>
          <div className="spacer" />
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={async () => {
              close();
              await s.saveTab(modal.tabId);
              const t = useStore.getState().tabs.find((x) => x.id === modal.tabId);
              if (t && JSON.stringify(t.draft) === t.saved) s.closeTab(modal.tabId, true);
            }}
          >
            Save changes
          </button>
        </>
      }
    >
      <p>This tab has unsaved changes which will be lost if you close it.</p>
    </Modal>
  );
}

function SaveModal({ modal, close }) {
  const tab = useStore((s) => s.tabs.find((t) => t.id === modal.tabId));
  const collections = useStore((s) => s.collections);
  const s = useStore.getState();
  const [name, setName] = useState(tab?.draft?.name === 'New Request' && tab?.draft?.url ? tab.draft.url.replace(/^\w+:\/\//, '').slice(0, 60) : tab?.draft?.name || 'New Request');
  const [colId, setColId] = useState(tab?.collectionId || collections[0]?.id || '');
  const [parentId, setParentId] = useState(tab?.parentId || '');
  const [newCol, setNewCol] = useState('');
  if (!tab) return null;
  const col = collections.find((c) => c.id === colId);
  const folders = [];
  if (col) walk(col, (n) => n.type === 'folder' && folders.push(n));
  const save = async () => {
    let target = colId;
    if (!target || newCol) {
      const c = await s.createCollection(newCol || 'New Collection');
      target = c.id;
    }
    await s.saveRequestTo(modal.tabId, target, parentId && folders.some((f) => f.id === parentId) ? parentId : target, name);
    close();
  };
  return (
    <Modal
      title={modal.saveAs ? 'Save request as' : 'Save request'}
      onClose={close}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={!name.trim()}>
            Save
          </button>
        </>
      }
    >
      <label className="form-col">
        <span className="label">Request name</span>
        <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
      </label>
      {collections.length > 0 && (
        <label className="form-col">
          <span className="label">Collection</span>
          <Select value={colId} onChange={(v) => (setColId(v), setParentId(''), setNewCol(''))} options={collections.map((c) => ({ value: c.id, label: c.name }))} />
        </label>
      )}
      {folders.length > 0 && !newCol && (
        <label className="form-col">
          <span className="label">Folder</span>
          <Select value={parentId} onChange={setParentId} options={[{ value: '', label: '(collection root)' }, ...folders.map((f) => ({ value: f.id, label: f.name }))]} />
        </label>
      )}
      <label className="form-col">
        <span className="label">{collections.length ? 'Or create a new collection' : 'New collection name'}</span>
        <input className="input" placeholder="Collection name" value={newCol} onChange={(e) => setNewCol(e.target.value)} />
      </label>
    </Modal>
  );
}

function ImportModal({ close }) {
  const importData = useStore((s) => s.importData);
  const toast = useStore((s) => s.toast);
  const [mode, setMode] = useState('file');
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);

  const updateFromSpec = useStore((s) => s.updateFromSpec);
  const [match, setMatch] = useState(null); // { payload, matches, title }: the spec is already in the workspace

  const run = async (payload) => {
    setBusy(true);
    try {
      const out = await importData(payload);
      if (out.matches) return setMatch({ payload, matches: out.matches, title: out.title });
      const parts = [];
      if (out.collections.length) parts.push(`${out.collections.length} collection(s): ${out.collections.map((c) => c.name).join(', ')}`);
      if (out.environments.length) parts.push(`${out.environments.length} environment(s)`);
      if (out.globals) parts.push(`${out.globals} global(s)`);
      toast('Imported ' + (parts.join('; ') || 'nothing'), 'success');
      close();
    } catch (e) {
      toast('Import failed: ' + e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const readFiles = async (files) => {
    for (const f of files) await run({ text: await f.text(), filename: f.name });
  };
  if (match) {
    const one = match.matches.length === 1;
    return (
      <Modal title="Import" onClose={close} width={560}>
        <p>
          {one ? (
            <>
              You already have <b>{match.matches[0].name}</b>, imported from an earlier version of this spec.
            </>
          ) : (
            <>You already have {match.matches.length} collections imported from an earlier version of this spec.</>
          )}{' '}
          Update it from this version? New and changed operations come in, and your edits, scripts and saved examples stay. You'll see what changes before anything is saved.
        </p>
        <div className="row end" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="btn" disabled={busy} onClick={() => (setMatch(null), run({ ...match.payload, asNew: true }))}>
            Import as a new collection
          </button>
          {match.matches.map((m) => (
            <button key={m.id} className="btn btn-primary" onClick={() => (close(), updateFromSpec(m.id, match.payload))}>
              Update {one ? 'it' : m.name}
            </button>
          ))}
        </div>
      </Modal>
    );
  }
  return (
    <Modal title="Import" onClose={close} width={640}>
      <p className="hint">Postman collections (v2.0/v2.1) &amp; environments &amp; globals &amp; data dumps, OpenAPI 3.x, Swagger 2.0 (JSON or YAML), Insomnia v4, HAR, cURL, or a Dispatch workspace backup.</p>
      <SubTabs
        value={mode}
        onChange={setMode}
        tabs={[
          { id: 'file', label: 'File' },
          { id: 'text', label: 'Raw text / cURL' },
          { id: 'url', label: 'Link' },
        ]}
      />
      {mode === 'file' && (
        <div
          className={`dropzone ${drag ? 'over' : ''}`}
          onDragOver={(e) => (e.preventDefault(), setDrag(true))}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            readFiles([...e.dataTransfer.files]);
          }}
        >
          <Icon name="upload" size={28} />
          <p>Drop files here, or</p>
          <label className="btn btn-primary">
            Choose files
            <input type="file" multiple hidden accept=".json,.yaml,.yml,.har,.txt,.sh" onChange={(e) => readFiles([...e.target.files])} />
          </label>
        </div>
      )}
      {mode === 'text' && (
        <>
          <textarea className="bulk-text tall" placeholder="Paste JSON, YAML or a cURL command" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
          <div className="row end">
            <button className="btn btn-primary" disabled={!text.trim() || busy} onClick={() => run({ text })}>
              Import
            </button>
          </div>
        </>
      )}
      {mode === 'url' && (
        <>
          <input className="input" placeholder="https://example.com/openapi.json" value={url} onChange={(e) => setUrl(e.target.value)} />
          <div className="row end">
            <button className="btn btn-primary" disabled={!url.trim() || busy} onClick={() => run({ url })}>
              Import
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

function NewEntityModal({ modal, close }) {
  const collections = useStore((s) => s.collections);
  const s = useStore.getState();
  const isMock = modal.kind === 'mocks';
  const [colId, setColId] = useState(collections[0]?.id);
  const [name, setName] = useState('');
  const create = () => {
    const c = collections.find((x) => x.id === colId);
    close();
    if (isMock) s.createMock(colId, name || `${c.name} mock`);
    else s.createMonitor(colId, name || `${c.name} monitor`);
  };
  return (
    <Modal
      title={isMock ? 'Create mock server' : 'Create monitor'}
      onClose={close}
      width={440}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={create} disabled={!colId}>
            Create
          </button>
        </>
      }
    >
      <label className="form-col">
        <span className="label">Collection</span>
        <Select value={colId} onChange={setColId} options={collections.map((c) => ({ value: c.id, label: c.name }))} />
      </label>
      <label className="form-col">
        <span className="label">Name</span>
        <input className="input" value={name} placeholder="optional" onChange={(e) => setName(e.target.value)} />
      </label>
    </Modal>
  );
}


/** Vault: secrets for {{vault:name}} and pm.vault. Encrypted on disk, shared by all workspaces, never exported. */
function VaultModal({ close }) {
  const toast = useStore((s) => s.toast);
  const settings = useStore((s) => s.settings);
  const [rows, setRows] = useState(null);
  const [reveal, setReveal] = useState({});
  const [q, setQ] = useState('');
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    api.vault().then(setRows, (e) => toast(e.message, 'error'));
  }, []);
  const edit = (i, patch) => {
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    setDirty(true);
  };
  const save = async () => {
    const keys = rows.filter((r) => r.key.trim()).map((r) => r.key.trim());
    const dup = keys.find((k, i) => keys.indexOf(k) !== i);
    if (dup) return toast(`"${dup}" is used twice. Secret names must be unique.`, 'error');
    try {
      const saved = await api.putVault(rows);
      setRows(saved);
      setDirty(false);
      useStore.getState().setVaultKeys(saved);
      toast('Vault saved', 'success');
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const shown = rows ? rows.map((r, i) => [r, i]).filter(([r]) => !q || r.key.toLowerCase().includes(q.toLowerCase())) : [];
  return (
    <Modal
      title="Vault"
      onClose={() => (dirty ? useStore.getState().openModal({ type: 'confirm', title: 'Discard vault changes?', message: 'Your changes to the vault have not been saved.', danger: true, confirmLabel: 'Discard', onConfirm: () => {} }) : close())}
      width={860}
      className="vault-modal"
      footer={
        <>
          <span className="hint small">
            Scripts: {settings?.vaultInScripts ? 'allowed (pm.vault)' : 'not allowed'} ·{' '}
            <button className="link-btn" onClick={() => useStore.getState().openModal({ type: 'settings' })}>
              change in Settings
            </button>
          </span>
          <div className="spacer" />
          <button className="btn" onClick={close}>
            Close
          </button>
          <button className="btn btn-primary" disabled={!dirty} onClick={save}>
            Save
          </button>
        </>
      }
    >
      <p className="hint">
        Use a secret in any request as <code>{'{{vault:name}}'}</code>. Secrets are encrypted on this device, shared by all workspaces, and never exported or synced. With allowed domains set, a secret is only sent to those hosts (e.g. <code>api.example.com, *.example.org</code>).
      </p>
      <div className="row gap">
        <input className="input small" placeholder="Filter secrets" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="spacer" />
        <button
          className="btn btn-sm"
          onClick={() => {
            setRows([...(rows || []), { id: Math.random().toString(36).slice(2), key: '', value: '', allowedDomains: '', enabled: true }]);
            setDirty(true);
          }}
        >
          Add secret
        </button>
      </div>
      {rows === null ? (
        <div className="hint">Loading…</div>
      ) : (
        <table className="kv-table vault-table">
          <thead>
            <tr>
              <th className="kv-check" />
              <th>Name</th>
              <th>Value</th>
              <th>Allowed domains</th>
              <th className="kv-actions" />
            </tr>
          </thead>
          <tbody>
            {shown.map(([r, i]) => (
              <tr key={r.id} className={r.enabled === false ? 'disabled' : ''}>
                <td className="kv-check">
                  <input type="checkbox" checked={r.enabled !== false} onChange={(e) => edit(i, { enabled: e.target.checked })} aria-label={`Enable ${r.key}`} />
                </td>
                <td>
                  <input className="plain mono" value={r.key} placeholder="name" onChange={(e) => edit(i, { key: e.target.value })} />
                </td>
                <td>
                  <div className="kv-valcell">
                    <input className="plain mono" type={reveal[r.id] ? 'text' : 'password'} value={r.value} placeholder="secret value" onChange={(e) => edit(i, { value: e.target.value })} autoComplete="off" />
                    <IconButton icon={reveal[r.id] ? 'eyeOff' : 'eye'} title={reveal[r.id] ? 'Hide' : 'Show'} onClick={() => setReveal({ ...reveal, [r.id]: !reveal[r.id] })} />
                  </div>
                </td>
                <td>
                  <input className="plain" value={r.allowedDomains || ''} placeholder="any host" onChange={(e) => edit(i, { allowedDomains: e.target.value })} />
                </td>
                <td className="kv-actions">
                  <IconButton
                    icon="trash"
                    title="Delete secret"
                    onClick={() => {
                      setRows(rows.filter((_, j) => j !== i));
                      setDirty(true);
                    }}
                  />
                </td>
              </tr>
            ))}
            {!shown.length && (
              <tr>
                <td colSpan={5} className="vars-empty">
                  {rows.length ? 'No secrets match.' : 'No secrets yet. Add one to use it as {{vault:name}}.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </Modal>
  );
}

function CookiesModal({ close }) {
  const wid = useStore((s) => s.wid);
  const toast = useStore((s) => s.toast);
  const [cookies, setCookies] = useState([]);
  const [domain, setDomain] = useState(null);
  const [add, setAdd] = useState(null);
  const load = () => api.cookies(wid).then(setCookies);
  useEffect(() => {
    load();
  }, []);
  const domains = [...new Set(cookies.map((c) => c.domain))].sort();
  const sel = domain && domains.includes(domain) ? domain : domains[0];
  const list = cookies.filter((c) => c.domain === sel);
  const save = async () => {
    try {
      await api.addCookie(wid, add);
      setAdd(null);
      setDomain(add.domain.replace(/^\./, ''));
      load();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  return (
    <Modal title="Manage Cookies" onClose={close} width={820} className="cookies-modal">
      <div className="row gap">
        <p className="hint">Cookies set by responses are stored per workspace and sent automatically to matching domains.</p>
        <div className="spacer" />
        <button className="btn btn-sm" onClick={() => setAdd({ domain: sel || '', path: '/', name: '', value: '', httpOnly: false, secure: false })}>
          Add cookie
        </button>
        <button
          className="btn btn-sm btn-danger-ghost"
          disabled={!cookies.length}
          onClick={async () => {
            await api.deleteCookies(wid);
            load();
          }}
        >
          Clear all
        </button>
      </div>
      {add && (
        <div className="cookie-add">
          <input className="input" placeholder="Domain" value={add.domain} onChange={(e) => setAdd({ ...add, domain: e.target.value })} />
          <input className="input" placeholder="Path" value={add.path} onChange={(e) => setAdd({ ...add, path: e.target.value })} />
          <input className="input" placeholder="Name" value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} />
          <input className="input" placeholder="Value" value={add.value} onChange={(e) => setAdd({ ...add, value: e.target.value })} />
          <input className="input" type="datetime-local" title="Expires (empty = session)" value={add.expires || ''} onChange={(e) => setAdd({ ...add, expires: e.target.value })} />
          <Toggle checked={add.httpOnly} onChange={(v) => setAdd({ ...add, httpOnly: v })} label="HttpOnly" />
          <Toggle checked={add.secure} onChange={(v) => setAdd({ ...add, secure: v })} label="Secure" />
          <button className="btn btn-primary btn-sm" onClick={save} disabled={!add.domain || !add.name}>
            Save
          </button>
          <button className="btn btn-sm" onClick={() => setAdd(null)}>
            Cancel
          </button>
        </div>
      )}
      <div className="cookies-layout">
        <div className="cookie-domains">
          {domains.length === 0 && <div className="hint pad">No cookies stored</div>}
          {domains.map((d) => (
            <div key={d} className={`tree-row ${d === sel ? 'active' : ''}`} onClick={() => setDomain(d)}>
              <span className="tree-name">{d}</span>
              <span className="hint small">{cookies.filter((c) => c.domain === d).length}</span>
              <IconButton
                icon="trash"
                title="Delete all cookies for domain"
                className="tree-more"
                onClick={async (e) => {
                  e.stopPropagation();
                  await api.deleteCookies(wid, { domain: d });
                  load();
                }}
              />
            </div>
          ))}
        </div>
        <div className="cookie-list">
          <table className="data-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Value</th>
                <th>Path</th>
                <th>Expires</th>
                <th>Flags</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.key + c.path}>
                  <td className="mono">{c.key}</td>
                  <td className="mono wrap">{c.value}</td>
                  <td>{c.path}</td>
                  <td>{c.expires && c.expires !== 'Infinity' ? new Date(c.expires).toLocaleString() : 'Session'}</td>
                  <td className="small">{[c.httpOnly && 'HttpOnly', c.secure && 'Secure', c.sameSite && `SameSite=${c.sameSite}`].filter(Boolean).join(' ')}</td>
                  <td>
                    <IconButton
                      icon="trash"
                      title="Delete cookie"
                      onClick={async () => {
                        await api.deleteCookies(wid, { domain: c.domain, path: c.path, name: c.key });
                        load();
                      }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
}

function SettingsModal({ modal, close }) {
  const settings = useStore((s) => s.settings);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const toast = useStore((s) => s.toast);
  const [tab, setTab] = useState(modal?.tab || 'general');
  const [s, setS] = useState(structuredClone(settings));
  const set = (patch) => setS({ ...s, ...patch });
  const [org, setOrg] = useState(null);
  useEffect(() => {
    appInfo().then((i) => setOrg(i.orgDefaults), () => {});
  }, []);
  const save = async () => {
    try {
      const saved = await api.saveSettings(s);
      useStore.setState({ settings: saved });
      toast('Settings saved');
      close();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const upload = async (cb) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.onchange = async () => {
      const f = input.files[0];
      if (f) cb(await api.upload(f));
    };
    input.click();
  };
  const certs = s.certificates || { ca: null, clients: [] };
  const setCerts = (c) => set({ certificates: { ...certs, ...c } });
  const proxy = s.proxy || {};
  return (
    <Modal
      title="Settings"
      onClose={close}
      width={720}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save}>
            Save
          </button>
        </>
      }
    >
      <SubTabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'general', label: 'General' },
          { id: 'proxy', label: 'Proxy' },
          { id: 'certs', label: 'Certificates' },
          { id: 'data', label: 'Data' },
        ]}
      />
      <div className="settings-list">
        {tab === 'general' && (
          <>
            {org?.file && (
              <div className={`notice ${org.error ? 'bad' : ''}`}>
                {org.error || (
                  <>
                    Your organization sets defaults for {org.settings.length ? org.settings.join(', ') : NAME} (<span className="mono">{org.file}</span>). Anything you change here is kept for you; the rest follows those defaults.
                  </>
                )}
              </div>
            )}
            <div className="setting">
              <div className="setting-title">Theme</div>
              <Select value={theme} onChange={setTheme} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }]} />
            </div>
            <div className="setting">
              <div>
                <div className="setting-title">Request timeout (ms)</div>
                <div className="hint">0 = no timeout</div>
              </div>
              <input className="input num" type="number" min={0} value={s.requestTimeout} onChange={(e) => set({ requestTimeout: Number(e.target.value) })} />
            </div>
            <div className="setting">
              <div className="setting-title">Max response size (MB)</div>
              <input className="input num" type="number" min={1} value={s.maxResponseSize} onChange={(e) => set({ maxResponseSize: Number(e.target.value) })} />
            </div>
            <div className="setting">
              <div className="setting-title">SSL certificate verification</div>
              <Toggle checked={s.verifySSL !== false} onChange={(v) => set({ verifySSL: v })} />
            </div>
            <div className="setting">
              <div className="setting-title">Automatically follow redirects</div>
              <Toggle checked={s.followRedirects !== false} onChange={(v) => set({ followRedirects: v })} />
            </div>
            <div className="setting">
              <div className="setting-title">Send no-cache header</div>
              <Toggle checked={s.sendNoCacheHeader !== false} onChange={(v) => set({ sendNoCacheHeader: v })} />
            </div>
            <div className="setting">
              <div className="setting-title">Send User-Agent header</div>
              <Toggle checked={s.autoUserAgent !== false} onChange={(v) => set({ autoUserAgent: v })} />
            </div>
            <div className="setting">
              <div>
                <div className="setting-title">Automatically persist variable values</div>
                <div className="hint">When scripts set a variable, also copy the new value into its initial value. Off: scripts only change current values.</div>
              </div>
              <Toggle checked={!!s.persistVariables} onChange={(v) => set({ persistVariables: v })} />
            </div>
            <div className="setting">
              <div>
                <div className="setting-title">Allow scripts to use the vault</div>
                <div className="hint">Lets pre-request and post-response scripts read and change vault secrets with pm.vault. {'{{vault:name}}'} in requests works either way.</div>
              </div>
              <Toggle checked={!!s.vaultInScripts} onChange={(v) => set({ vaultInScripts: v })} />
            </div>
            <div className="setting">
              <div className="setting-title">Save requests to history</div>
              <Toggle checked={s.historyEnabled !== false} onChange={(v) => set({ historyEnabled: v })} />
            </div>
          </>
        )}
        {tab === 'proxy' && (
          <>
            <div className="setting">
              <div>
                <div className="setting-title">Use custom proxy</div>
                <div className="hint">HTTP/HTTPS proxy for all requests sent from this server.</div>
              </div>
              <Toggle checked={!!proxy.enabled} onChange={(v) => set({ proxy: { ...proxy, enabled: v } })} />
            </div>
            <label className="form-col">
              <span className="label">Proxy URL</span>
              <input className="input" placeholder="http://127.0.0.1:8888" value={proxy.url || ''} onChange={(e) => set({ proxy: { ...proxy, url: e.target.value } })} />
            </label>
            <div className="row gap">
              <label className="form-col grow">
                <span className="label">Username</span>
                <input className="input" value={proxy.auth?.username || ''} onChange={(e) => set({ proxy: { ...proxy, auth: { ...proxy.auth, username: e.target.value } } })} />
              </label>
              <label className="form-col grow">
                <span className="label">Password</span>
                <input className="input" type="password" value={proxy.auth?.password || ''} onChange={(e) => set({ proxy: { ...proxy, auth: { ...proxy.auth, password: e.target.value } } })} />
              </label>
            </div>
            <label className="form-col">
              <span className="label">Bypass for (comma separated hosts, *.domain allowed)</span>
              <input className="input" value={proxy.bypass || ''} onChange={(e) => set({ proxy: { ...proxy, bypass: e.target.value } })} />
            </label>
          </>
        )}
        {tab === 'certs' && (
          <>
            <div className="setting">
              <div>
                <div className="setting-title">CA certificate (PEM)</div>
                <div className="hint">{certs.ca?.name || 'Trust a custom certificate authority, in addition to the system ones.'}</div>
              </div>
              <div className="row gap">
                <button className="btn btn-sm" onClick={() => upload((f) => setCerts({ ca: { fileId: f.id, name: f.name } }))}>
                  Select file
                </button>
                {certs.ca && (
                  <button className="link-btn" onClick={() => setCerts({ ca: null })}>
                    remove
                  </button>
                )}
              </div>
            </div>
            <div className="section-title row">
              Client certificates
              <div className="spacer" />
              <button className="btn btn-sm" onClick={() => setCerts({ clients: [...(certs.clients || []), { host: '', cert: null, key: null, pfx: null, passphrase: '' }] })}>
                Add certificate
              </button>
            </div>
            {(certs.clients || []).map((c, i) => {
              const upd = (patch) => setCerts({ clients: certs.clients.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
              return (
                <div key={i} className="cert-row">
                  <input className="input" placeholder="Host (e.g. api.example.com or *.example.com)" value={c.host} onChange={(e) => upd({ host: e.target.value })} />
                  {['cert', 'key', 'pfx'].map((k) => (
                    <button key={k} className="btn btn-sm" onClick={() => upload((f) => upd({ [k]: { fileId: f.id, name: f.name } }))} title={c[k]?.name || ''}>
                      {c[k] ? `${k.toUpperCase()} ✓` : k.toUpperCase()}
                    </button>
                  ))}
                  <input className="input" type="password" placeholder="Passphrase" value={c.passphrase || ''} onChange={(e) => upd({ passphrase: e.target.value })} />
                  <IconButton icon="trash" title="Remove" onClick={() => setCerts({ clients: certs.clients.filter((_, j) => j !== i) })} />
                </div>
              );
            })}
          </>
        )}
        {tab === 'data' && <DataTab />}
      </div>
    </Modal>
  );
}


function fmtSize(n) {
  return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
}
/** Where data lives, backups (create / restore), recovery notices and old unencrypted v1 data. */
function StorageSection() {
  const toast = useStore((s) => s.toast);
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.storage().then(setSt, (e) => toast(e.message, 'error'));
  useEffect(() => {
    load();
  }, []);
  if (!st) return <div className="hint">Loading storage information…</div>;
  const restore = (b) =>
    useStore.getState().openModal({
      type: 'confirm',
      title: 'Restore backup',
      message: `Replace all current data with the backup from ${new Date(b.ts).toLocaleString()}? Your current data is saved as a backup first, so you can switch back.`,
      confirmLabel: 'Restore',
      onConfirm: async () => {
        try {
          const r = await api.restoreBackup(b.file);
          toast(`Restored. Previous data saved as ${r.previousDataSavedAs}`, 'success');
          setTimeout(() => location.reload(), 600);
        } catch (e) {
          toast(e.message, 'error');
        }
      },
    });
  return (
    <>
      {st.recovery && (
        <div className="notice bad">
          <b>The database was damaged when {NAME} started.</b> It was moved to <code>{st.recovery.movedTo}</code>{' '}
          {st.recovery.restoredFrom ? (
            <>and the backup <code>{st.recovery.restoredFrom}</code> was restored. Changes made after that backup are missing.</>
          ) : (
            <>and no usable backup existed, so {NAME} started with empty data.</>
          )}
        </div>
      )}
      {st.problems.length > 0 && (
        <div className="notice bad">
          <b>{st.problems.length} damaged item{st.problems.length === 1 ? ' was' : 's were'} skipped:</b> {st.problems.map((p) => `${p.what} ${p.id}`).join(', ')}. They were left unchanged in the database; restore a backup to get them back.
        </div>
      )}
      <div className="setting">
        <div>
          <div className="setting-title">Data folder</div>
          <div className="hint mono">{st.dir}</div>
          <div className="hint">
            Database {fmtSize(st.databaseBytes)} · schema v{st.schemaVersion} · secrets: {st.encryption}
          </div>
        </div>
      </div>
      <div className="setting">
        <div>
          <div className="setting-title">Backups</div>
          <div className="hint">A backup is made automatically once a day (5 kept), before every upgrade and before a restore.</div>
        </div>
        <button
          className="btn btn-sm"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const r = await api.backupNow();
              toast('Backup created: ' + r.file, 'success');
              load();
            } catch (e) {
              toast(e.message, 'error');
            } finally {
              setBusy(false);
            }
          }}
        >
          Back up now
        </button>
      </div>
      <table className="data-table backups-table">
        <tbody>
          {st.backups.length === 0 && (
            <tr>
              <td className="hint">No backups yet.</td>
            </tr>
          )}
          {st.backups.map((b) => (
            <tr key={b.file}>
              <td>{new Date(b.ts).toLocaleString()}</td>
              <td className="hint">{{ automatic: 'daily', manual: 'manual', 'before-restore': 'before restore' }[b.kind] || (b.kind.startsWith('pre-v') ? 'before upgrade' : b.kind)}</td>
              <td className="hint">{fmtSize(b.size)}</td>
              <td className="right">
                <button className="btn btn-sm btn-secondary" onClick={() => restore(b)}>
                  Restore
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {st.legacy.map((l) => (
        <div key={l.name} className="setting">
          <div>
            <div className="setting-title">Old data from Dispatch 1</div>
            <div className="hint">
              <code>{l.name}</code> holds the data imported on {new Date(l.ts).toLocaleDateString()}, <b>including secrets in plain text</b>. It is no longer used.
            </div>
          </div>
          <button
            className="btn btn-sm btn-danger-ghost"
            onClick={() =>
              useStore.getState().openModal({
                type: 'confirm',
                title: 'Delete old data',
                message: `Permanently delete the folder ${l.name}? Everything in it was already imported. This cannot be undone.`,
                danger: true,
                onConfirm: async () => {
                  await api.deleteLegacy(l.name);
                  toast('Old data deleted', 'success');
                  load();
                },
              })
            }
          >
            Delete
          </button>
        </div>
      ))}
    </>
  );
}

function DataTab() {
  const wid = useStore((s) => s.wid);
  const [withSecrets, setWithSecrets] = useState(false);
  return (
    <>
      <p className="hint">Everything is stored on this computer in an SQLite database in the data folder, with secrets encrypted. Nothing is sent to a cloud service.</p>
      <StorageSection />
      <div className="setting">
        <div>
          <div className="setting-title">Export workspace backup</div>
          <div className="hint">Collections, environments and globals in one file (re-import with Import).</div>
          <label className="check-row">
            <input type="checkbox" checked={withSecrets} onChange={(e) => setWithSecrets(e.target.checked)} /> Include secrets: secret variables, current values, auth credentials and OAuth tokens
          </label>
          {withSecrets && <div className="hint warn-text">The file will contain these secrets in plain text. Keep it somewhere safe.</div>}
        </div>
        <a className="btn btn-sm" href={`/api/ws/${wid}/export/workspace${withSecrets ? '?secrets=1' : ''}`} download>
          Download
        </a>
      </div>
      <div className="setting">
        <div>
          <div className="setting-title">Export globals (Postman format)</div>
          <div className="hint">Initial values only.</div>
        </div>
        <a className="btn btn-sm" href={`/api/ws/${wid}/export/globals`} download>
          Download
        </a>
      </div>
    </>
  );
}

function WorkspacesModal({ close }) {
  const workspaces = useStore((s) => s.workspaces);
  const wid = useStore((s) => s.wid);
  const s = useStore.getState();
  const [name, setName] = useState('');
  const [editing, setEditing] = useState(null);
  return (
    <Modal title="Workspaces" onClose={close} width={480}>
      <p className="hint">Workspaces keep separate collections, environments, history and cookies.</p>
      {workspaces.map((w) => (
        <div key={w.id} className={`tree-row ${w.id === wid ? 'active' : ''}`} onClick={() => w.id !== wid && (s.loadWorkspace(w.id), close())}>
          {editing === w.id ? (
            <input
              className="inline-edit"
              autoFocus
              defaultValue={w.name}
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => (setEditing(null), e.target.value.trim() && s.renameWorkspace(w.id, e.target.value.trim()))}
              onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
            />
          ) : (
            <span className="tree-name">
              {w.name} {w.id === wid && <span className="hint small">(current)</span>}
            </span>
          )}
          <IconButton icon="edit" title="Rename" onClick={(e) => (e.stopPropagation(), setEditing(w.id))} />
          {workspaces.length > 1 && (
            <IconButton
              icon="trash"
              title="Delete workspace"
              onClick={(e) => {
                e.stopPropagation();
                s.openModal({ type: 'confirm', title: 'Delete workspace', message: `Delete workspace "${w.name}" and all its data?`, danger: true, onConfirm: () => s.deleteWorkspace(w.id) });
              }}
            />
          )}
        </div>
      ))}
      <div className="row gap" style={{ marginTop: 12 }}>
        <input className="input grow" placeholder="New workspace name" value={name} onChange={(e) => setName(e.target.value)} />
        <button
          className="btn btn-primary"
          disabled={!name.trim()}
          onClick={async () => {
            await s.createWorkspace(name.trim());
            close();
          }}
        >
          Create
        </button>
      </div>
    </Modal>
  );
}

function ShortcutsModal({ close }) {
  const all = [...SHORTCUTS, ...OTHER_SHORTCUTS];
  const groups = [...new Set(all.map((x) => x.group))];
  return (
    <Modal title="Keyboard shortcuts" onClose={close} width={520}>
      {groups.map((g) => (
        <div key={g} className="shortcut-group">
          <div className="section-title">{g}</div>
          <table className="data-table">
            <tbody>
              {all
                .filter((x) => x.group === g)
                .map((x) => (
                  <tr key={x.keys + x.label}>
                    <td className="mono shortcut-keys">{keyLabel(x.keys)}</td>
                    <td>{x.label}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ))}
    </Modal>
  );
}

// ---------------- Move request/folder (Postman's "Move" dialog) ----------------
function MoveModal({ modal, close }) {
  const collections = useStore((s) => s.collections);
  const s = useStore.getState();
  const src = collections.find((c) => c.id === modal.collectionId);
  const node = src && findItem(src, modal.itemId);
  const [q, setQ] = useState('');
  const [dest, setDest] = useState(null); // { colId, parentId }
  if (!node) return null;
  // destinations: every collection and folder, except the item itself and its own descendants
  const rows = [];
  for (const c of collections) {
    const visit = (n, depth, colId) => {
      if (n.id === node.id) return;
      if (n.type === 'collection' || n.type === 'folder' || n === c) rows.push({ colId, id: n === c ? null : n.id, name: n.name, depth, isCol: n === c });
      for (const ch of n.items || []) if (ch.type === 'folder') visit(ch, depth + 1, colId);
    };
    visit(c, 0, c.id);
  }
  const t = q.trim().toLowerCase();
  const shown = t ? rows.filter((r) => r.name.toLowerCase().includes(t)) : rows;
  const parentId = (() => {
    const path = [];
    const find = (n, trail) => (n.items || []).some((ch) => (ch.id === node.id ? (path.push(...trail), true) : find(ch, [...trail, ch.id])));
    find(src, []);
    return path.at(-1) || null;
  })();
  const isCurrent = (r) => r.colId === src.id && (r.id || null) === parentId;
  const doMove = async () => {
    await s.moveItem(src.id, node.id, dest.colId, dest.parentId);
    const where = rows.find((r) => r.colId === dest.colId && r.id === dest.parentId)?.name;
    s.toast(`Moved "${node.name}" to ${where}`);
    close();
  };
  return (
    <Modal
      title={`Move "${node.name}"`}
      onClose={close}
      width={480}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!dest} onClick={doMove}>
            Move
          </button>
        </>
      }
    >
      <p className="hint">Choose a collection or folder. The {node.type === 'folder' ? 'folder and everything in it' : 'request and its examples'} will move there.</p>
      <div className="panel-search" style={{ margin: '8px 0' }}>
        <Icon name="search" size={13} />
        <input autoFocus placeholder="Search collections and folders" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="move-list" role="listbox">
        {shown.map((r) => {
          const selected = dest && dest.colId === r.colId && dest.parentId === r.id;
          return (
            <button
              key={r.colId + (r.id || '')}
              role="option"
              aria-selected={!!selected}
              disabled={isCurrent(r)}
              className={`move-row ${selected ? 'selected' : ''}`}
              style={{ paddingLeft: 8 + (t ? 0 : r.depth * 16) }}
              onClick={() => setDest({ colId: r.colId, parentId: r.id })}
              onDoubleClick={() => !isCurrent(r) && (setDest({ colId: r.colId, parentId: r.id }), s.moveItem(src.id, node.id, r.colId, r.id).then(close))}
            >
              <Icon name={r.isCol ? 'box' : 'folder'} size={14} />
              <span>{r.name}</span>
              {isCurrent(r) && <span className="hint small">current location</span>}
            </button>
          );
        })}
        {!shown.length && <div className="hint center">Nothing matches “{q}”.</div>}
      </div>
    </Modal>
  );
}
