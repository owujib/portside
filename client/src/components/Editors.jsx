import React from 'react';
import { findPath, flattenRequests } from '@shared/model.js';
import { useStore, isDirty } from '../store.js';
import { downloadUrl, api } from '../api.js';
import { VarContext } from './VarInput.jsx';
import VarInput from './VarInput.jsx';
import KeyValueEditor from './KeyValueEditor.jsx';
import VariablesTable from './VariablesTable.jsx';
import AuthEditor from './AuthEditor.jsx';
import ScriptEditor from './ScriptEditor.jsx';
import CodeEditor from './CodeEditor.jsx';
import DocsView, { DescriptionEditor } from './DocsView.jsx';
import { SubTabs, Select, Toggle, MethodBadge, InlineEdit, fmtMs, statusClass } from './ui.jsx';
import ApiSpecTab from './ApiSpecTab.jsx';
import ChangeRequestsTab from './Reviews.jsx';
import CollectionAccess, { RoleBanner, useCollectionRole, canRole, roleLabel } from './CollectionAccess.jsx';

function Header({ tab, title, onRename, actions }) {
  const [editing, setEditing] = React.useState(false);
  return (
    <div className="entity-head">
      {editing ? (
        <InlineEdit
          value={title}
          autoFocus
          onSave={(v) => {
            setEditing(false);
            onRename(v);
          }}
        />
      ) : (
        <h2 onDoubleClick={() => setEditing(true)} title="Double-click to rename">
          {title}
        </h2>
      )}
      {isDirty(tab) && <span className="dirty-dot" />}
      <div className="spacer" />
      {actions}
    </div>
  );
}

// ---------------- collection & folder ----------------
export function CollectionEditor({ tab }) {
  const updateDraft = useStore((s) => s.updateDraft);
  const setTabUi = useStore((s) => s.setTabUi);
  const saveTab = useStore((s) => s.saveTab);
  const openRunner = useStore((s) => s.openRunner);
  const col = useStore((s) => s.collections.find((c) => c.id === tab.collectionId));
  const d = tab.draft;
  const isCol = tab.kind === 'collection';
  const ui = tab.ui || {};
  const t = ui.tab || 'overview';
  const update = (fn) => updateDraft(tab.id, fn);
  const chain = React.useMemo(() => (col && !isCol ? (findPath(col, tab.refId) || []).slice(0, -1) : []), [col, tab.refId, isCol]);
  const node = col && (isCol ? col : findPath(col, tab.refId)?.at(-1));
  const count = node ? flattenRequests(node).length : 0;
  const role = useCollectionRole(tab.collectionId);
  const openReviews = useStore((s) => s.reviews.filter((r) => r.target === tab.collectionId && r.status === 'open').length);

  return (
    <VarContext.Provider value={{ collectionId: tab.collectionId }}>
      <div className="entity-editor">
        <Header
          tab={tab}
          title={d.name}
          onRename={(v) => update((x) => void (x.name = v))}
          actions={
            <>
              <button className="btn btn-sm" disabled={!canRole(role, 'send')} title={canRole(role, 'send') ? undefined : 'Viewers cannot run collections'} onClick={() => openRunner(tab.collectionId, isCol ? null : tab.refId)}>
                Run
              </button>
              <button className="btn btn-sm" disabled={!canRole(role, 'edit')} title={canRole(role, 'edit') ? undefined : `${roleLabel(role)}s cannot change this collection`} onClick={() => saveTab(tab.id)}>
                Save
              </button>
            </>
          }
        />
        <SubTabs
          value={t}
          onChange={(v) => setTabUi(tab.id, { tab: v })}
          tabs={[
            { id: 'overview', label: 'Overview' },
            { id: 'docs', label: 'Documentation' },
            { id: 'auth', label: 'Authorization', dot: d.auth && !['inherit', 'noauth'].includes(d.auth.type) },
            { id: 'scripts', label: 'Scripts', dot: !!(d.scripts?.pre || d.scripts?.test) },
            isCol && { id: 'variables', label: 'Variables', badge: d.variables?.length || null },
            isCol && { id: 'runs', label: 'Runs' },
            isCol && { id: 'spec', label: 'API spec', dot: !!(col?.apiSpec && col.apiSpec.validate !== false) },
            isCol && { id: 'access', label: 'Access' },
            isCol && { id: 'changes', label: 'Change requests', badge: openReviews || null, dot: !!col?.forkOf && !openReviews },
          ]}
        />
        <RoleBanner collectionId={tab.collectionId} name={col?.name} />
        <div className="entity-body">
          {t === 'access' && isCol && <CollectionAccess collectionId={tab.collectionId} />}
          {t === 'changes' && isCol && <ChangeRequestsTab collectionId={tab.collectionId} />}
          {t === 'overview' && (
            <div className="overview">
              <div className="hint">
                {isCol ? 'Collection' : 'Folder'} · {count} request{count === 1 ? '' : 's'}
              </div>
              <DescriptionEditor value={d.description} placeholder={`Add a description for this ${isCol ? 'collection' : 'folder'}… (Markdown)`} onChange={(v) => update((x) => void (x.description = v))} />
            </div>
          )}
          {t === 'docs' && <DocsView collectionId={tab.collectionId} nodeId={tab.refId} />}
          {t === 'auth' && (
            <>
              <p className="hint">This authorization method is used for every request in this {isCol ? 'collection' : 'folder'} that is set to inherit.</p>
              <AuthEditor auth={d.auth || { type: isCol ? 'noauth' : 'inherit' }} chain={chain} allowInherit={!isCol} onChange={(a) => update((x) => void (x.auth = a))} />
            </>
          )}
          {t === 'scripts' && (
            <div className="scripts-tab">
              <SubTabs
                className="small"
                value={ui.scriptTab || 'pre'}
                onChange={(v) => setTabUi(tab.id, { scriptTab: v })}
                tabs={[
                  { id: 'pre', label: 'Pre-request', dot: !!d.scripts?.pre },
                  { id: 'test', label: 'Post-response', dot: !!d.scripts?.test },
                ]}
              />
              <p className="hint">Runs for every request in this {isCol ? 'collection' : 'folder'} (before the request-level script).</p>
              <ScriptEditor
                key={ui.scriptTab || 'pre'}
                kind={ui.scriptTab || 'pre'}
                value={d.scripts?.[ui.scriptTab || 'pre'] || ''}
                onChange={(v) => update((x) => void (x.scripts = { ...x.scripts, [ui.scriptTab || 'pre']: v }))}
                collectionId={tab.collectionId}
                goTo={ui.goTo?.kind === (ui.scriptTab || 'pre') ? ui.goTo : null}
                onGoToDone={() => setTabUi(tab.id, { goTo: null })}
              />
            </div>
          )}
          {t === 'runs' && <RunsTab collectionId={tab.collectionId} />}
          {t === 'spec' && isCol && <ApiSpecTab collectionId={tab.collectionId} />}
          {t === 'variables' && (
            <>
              <CollectionVars rows={d.variables || []} onChange={(rows) => update((x) => void (x.variables = rows))} />
            </>
          )}
        </div>
      </div>
    </VarContext.Provider>
  );
}

function CollectionVars({ rows, onChange }) {
  const activeEnv = useStore((s) => s.environments.find((e) => e.id === s.activeEnvId));
  const globals = useStore((s) => s.globals);
  const scopeNote = (k) =>
    activeEnv && hasKey(activeEnv.values, k)
      ? { text: `overridden by ${activeEnv.name}`, tone: 'warn', title: `The active environment "${activeEnv.name}" also defines ${k}; its value is used instead.` }
      : hasKey(globals?.values, k)
        ? { text: 'overrides global', title: `A global variable named ${k} exists; this collection's value takes priority.` }
        : null;
  return (
    <>
      <div className="row gap wrap">
        <p className="hint">Collection variables are available to every request in this collection. Reference them as {'{{name}}'}.</p>
        <div className="spacer" />
        <PrecedenceHint current="Collection" />
      </div>
      <VariablesTable rows={rows} onChange={onChange} scopeNote={scopeNote} />
    </>
  );
}

// ---------------- environment & globals ----------------
const hasKey = (vals, k) => (vals || []).some((v) => v.key === k && v.enabled !== false);

function PrecedenceHint({ current }) {
  const order = ['Local', 'Data', 'Environment', 'Collection', 'Global'];
  return (
    <div className="precedence" title="When the same name exists in more than one scope, the scope furthest left wins.">
      <span className="hint small">Resolution order</span>
      {order.map((o, i) => (
        <React.Fragment key={o}>
          {i > 0 && <span className="precedence-sep">›</span>}
          <span className={`precedence-step ${o === current ? 'on' : ''}`}>{o}</span>
        </React.Fragment>
      ))}
    </div>
  );
}

export function EnvironmentEditor({ tab }) {
  const updateDraft = useStore((s) => s.updateDraft);
  const saveTab = useStore((s) => s.saveTab);
  const wid = useStore((s) => s.wid);
  const activeEnvId = useStore((s) => s.activeEnvId);
  const setActiveEnv = useStore((s) => s.setActiveEnv);
  const activeEnv = useStore((s) => s.environments.find((e) => e.id === s.activeEnvId));
  const globals = useStore((s) => s.globals);
  const isGlobals = tab.kind === 'globals';
  const isActive = !isGlobals && activeEnvId === tab.refId;
  const update = (fn) => updateDraft(tab.id, fn);
  const scopeNote = (k) => {
    if (isGlobals) return activeEnv && hasKey(activeEnv.values, k) ? { text: `overridden by ${activeEnv.name}`, tone: 'warn', title: `The active environment "${activeEnv.name}" also defines ${k}; its value is used instead.` } : null;
    return hasKey(globals?.values, k) ? { text: 'overrides global', title: `A global variable named ${k} exists; this environment's value takes priority${isActive ? '' : ' when the environment is active'}.` } : null;
  };
  return (
    <div className="entity-editor">
      <Header
        tab={tab}
        title={isGlobals ? 'Globals' : tab.draft.name}
        onRename={(v) => !isGlobals && update((x) => void (x.name = v))}
        actions={
          <>
            {!isGlobals && (
              <button className={`btn btn-sm ${isActive ? 'btn-active' : ''}`} onClick={() => setActiveEnv(isActive ? null : tab.refId)} title={isActive ? 'Click to deactivate' : 'Use this environment when sending requests'}>
                {isActive ? 'Active ✓' : 'Set active'}
              </button>
            )}
            <button className="btn btn-sm" title="Exports initial values (Postman format)" onClick={() => downloadUrl(isGlobals ? `/api/ws/${wid}/export/globals` : `/api/ws/${wid}/export/environment/${tab.refId}`)}>
              Export
            </button>
            <button className="btn btn-sm btn-primary" onClick={() => saveTab(tab.id)}>
              Save
            </button>
          </>
        }
      />
      <div className="entity-body">
        <div className="row gap wrap">
          <p className="hint">
            {isGlobals ? 'Global variables are available across all collections and environments in this workspace.' : isActive ? 'This is the active environment: its variables are used when you send requests.' : 'Set this environment active to use its variables when sending requests.'}
          </p>
          <div className="spacer" />
          <PrecedenceHint current={isGlobals ? 'Global' : 'Environment'} />
        </div>
        <VariablesTable rows={tab.draft.values} scopeNote={scopeNote} onChange={(next) => update((x) => void (x.values = next))} />
        <p className="hint small">Secret values are encrypted on disk and masked on screen. Export and sync use initial values only; current values stay on this device.</p>
      </div>
    </div>
  );
}

// ---------------- examples ----------------
export function ExampleEditor({ tab }) {
  const updateDraft = useStore((s) => s.updateDraft);
  const saveTab = useStore((s) => s.saveTab);
  const setTabUi = useStore((s) => s.setTabUi);
  const update = (fn) => updateDraft(tab.id, fn);
  const d = tab.draft;
  const ui = tab.ui || {};
  return (
    <div className="entity-editor">
      <Header tab={tab} title={d.name} onRename={(v) => update((x) => void (x.name = v))} actions={<button className="btn btn-sm btn-primary" onClick={() => saveTab(tab.id)}>Save</button>} />
      <div className="entity-body">
        <p className="hint">Examples are used by mock servers and exported with the collection.</p>
        {d.request && (
          <div className="row gap">
            <Select value={d.request.method} onChange={(v) => update((x) => void (x.request.method = v))} options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']} />
            <input className="input grow mono" value={d.request.url} onChange={(e) => update((x) => void (x.request.url = e.target.value))} placeholder="Request URL this example matches" />
          </div>
        )}
        <div className="row gap">
          <label className="form-col">
            <span className="label">Status code</span>
            <input className="input num" type="number" value={d.code} onChange={(e) => update((x) => void (x.code = Number(e.target.value)))} />
          </label>
          <label className="form-col grow">
            <span className="label">Status text</span>
            <input className="input" value={d.status || ''} onChange={(e) => update((x) => void (x.status = e.target.value))} />
          </label>
        </div>
        <SubTabs
          value={ui.tab || 'body'}
          onChange={(v) => setTabUi(tab.id, { tab: v })}
          tabs={[
            { id: 'body', label: 'Response body' },
            { id: 'headers', label: 'Response headers', badge: d.headers?.length || null },
            ...(d.request
              ? [
                  { id: 'reqBody', label: 'Request body' },
                  { id: 'reqHeaders', label: 'Request headers', badge: d.request.headers?.length || null },
                  { id: 'reqParams', label: 'Request params', badge: d.request.params?.length || null },
                ]
              : []),
          ]}
        />
        <div className="example-body">
          {(ui.tab || 'body') === 'body' && <CodeEditor value={d.body} onChange={(v) => update((x) => void (x.body = v))} lang={d.previewLanguage === 'json' ? 'json' : d.previewLanguage === 'html' ? 'html' : d.previewLanguage === 'xml' ? 'xml' : 'text'} />}
          {ui.tab === 'headers' && <KeyValueEditor rows={d.headers || []} onChange={(rows) => update((x) => void (x.headers = rows))} noDescription />}
          {ui.tab === 'reqBody' && d.request && <CodeEditor value={d.request.body || ''} onChange={(v) => update((x) => void (x.request.body = v))} lang={['json', 'xml', 'html'].includes(d.request.rawLang) ? d.request.rawLang : /^\s*[[{]/.test(d.request.body || '') ? 'json' : 'text'} />}
          {ui.tab === 'reqHeaders' && d.request && <KeyValueEditor rows={d.request.headers || []} onChange={(rows) => update((x) => void (x.request.headers = rows))} noDescription />}
          {ui.tab === 'reqParams' && d.request && <KeyValueEditor rows={d.request.params || []} onChange={(rows) => update((x) => void (x.request.params = rows))} noDescription />}
        </div>
      </div>
    </div>
  );
}

// ---------------- mock servers ----------------
export function MockEditor({ tab }) {
  const updateDraft = useStore((s) => s.updateDraft);
  const saveTab = useStore((s) => s.saveTab);
  const collections = useStore((s) => s.collections);
  const toast = useStore((s) => s.toast);
  const update = (fn) => updateDraft(tab.id, fn);
  const d = tab.draft;
  const url = `${location.origin}/mock/${d.id}`;
  const col = collections.find((c) => c.id === d.collectionId);
  const examples = [];
  if (col)
    for (const r of flattenRequests(col))
      for (const ex of r.examples || []) examples.push({ r, ex });
  return (
    <div className="entity-editor">
      <Header tab={tab} title={d.name} onRename={(v) => update((x) => void (x.name = v))} actions={<button className="btn btn-sm btn-primary" onClick={() => saveTab(tab.id)}>Save</button>} />
      <div className="entity-body">
        <label className="form-col">
          <span className="label">Mock server URL</span>
          <div className="row gap">
            <code className="mock-url">{url}</code>
            <button
              className="btn btn-sm"
              onClick={() => {
                navigator.clipboard.writeText(url);
                toast('Copied');
              }}
            >
              Copy
            </button>
          </div>
        </label>
        <div className="row gap">
          <label className="form-col grow">
            <span className="label">Collection</span>
            <Select value={d.collectionId} onChange={(v) => update((x) => void (x.collectionId = v))} options={collections.map((c) => ({ value: c.id, label: c.name }))} />
          </label>
          <label className="form-col">
            <span className="label">Response delay (ms)</span>
            <input className="input num" type="number" min={0} value={d.delay || 0} onChange={(e) => update((x) => void (x.delay = Number(e.target.value)))} />
          </label>
        </div>
        <p className="hint">
          Requests to the mock URL are matched by method and path against saved examples in the collection. Pick a specific example with the <code>x-mock-response-name</code> or <code>x-mock-response-code</code> request headers. Path segments like <code>:id</code> or <code>{'{{id}}'}</code> match anything.
        </p>
        <div className="section-title">Mocked endpoints ({examples.length})</div>
        {examples.length === 0 && <div className="hint">No examples yet. Send a request and click “Save as example” in the response.</div>}
        <table className="data-table">
          <tbody>
            {examples.map(({ r, ex }) => (
              <tr key={ex.id}>
                <td>
                  <MethodBadge method={ex.request?.method || r.method} />
                </td>
                <td className="mono">{(ex.request?.url || r.url).replace(/^\{\{[^}]+\}\}/, '').replace(/^https?:\/\/[^/]+/, '') || '/'}</td>
                <td>{ex.name}</td>
                <td>
                  <span className={'status ' + statusClass(ex.code)}>{ex.code}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------- monitors ----------------
export function MonitorEditor({ tab }) {
  const updateDraft = useStore((s) => s.updateDraft);
  const saveTab = useStore((s) => s.saveTab);
  const collections = useStore((s) => s.collections);
  const environments = useStore((s) => s.environments);
  const wid = useStore((s) => s.wid);
  const setEntity = useStore((s) => s.setEntity);
  const toast = useStore((s) => s.toast);
  const update = (fn) => updateDraft(tab.id, fn);
  const d = tab.draft;
  const [busy, setBusy] = React.useState(false);
  const runNow = async () => {
    setBusy(true);
    try {
      const { api } = await import('../api.js');
      const { run, monitor } = await api.runMonitor(wid, d.id);
      if (monitor) setEntity('monitors', monitor);
      toast(run ? (run.ok ? 'Monitor run passed' : 'Monitor run had failures') : 'Run already in progress', run?.ok ? 'success' : 'error');
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const runs = useStore((s) => s.monitors.find((m) => m.id === d.id)?.runs) || [];
  return (
    <div className="entity-editor">
      <Header
        tab={tab}
        title={d.name}
        onRename={(v) => update((x) => void (x.name = v))}
        actions={
          <>
            <button className="btn btn-sm" onClick={runNow} disabled={busy}>
              {busy ? 'Running…' : 'Run now'}
            </button>
            <button className="btn btn-sm btn-primary" onClick={() => saveTab(tab.id)}>
              Save
            </button>
          </>
        }
      />
      <div className="entity-body">
        <p className="hint">Monitors run a collection on a schedule from this server process (while it is running) and keep the last 50 results.</p>
        <div className="row gap wrap">
          <label className="form-col grow">
            <span className="label">Collection</span>
            <Select value={d.collectionId} onChange={(v) => update((x) => void (x.collectionId = v))} options={collections.map((c) => ({ value: c.id, label: c.name }))} />
          </label>
          <label className="form-col grow">
            <span className="label">Environment</span>
            <Select value={d.environmentId || ''} onChange={(v) => update((x) => void (x.environmentId = v || null))} options={[{ value: '', label: 'No Environment' }, ...environments.map((e) => ({ value: e.id, label: e.name }))]} />
          </label>
          <label className="form-col">
            <span className="label">Every (minutes)</span>
            <input className="input num" type="number" min={1} value={d.intervalMinutes} onChange={(e) => update((x) => void (x.intervalMinutes = Math.max(1, Number(e.target.value))))} />
          </label>
        </div>
        <Toggle checked={d.enabled} onChange={(v) => update((x) => void (x.enabled = v))} label="Enabled" />
        <Toggle checked={!!d.persistVariables} onChange={(v) => update((x) => void (x.persistVariables = v))} label="Persist variable changes" />
        <div className="section-title">Recent runs</div>
        {runs.length === 0 && <div className="hint">No runs yet</div>}
        <div className="monitor-chart">
          {[...runs].reverse().map((r, i) => (
            <div key={i} className={`mbar ${r.ok ? 'ok' : 'bad'}`} style={{ height: `${Math.min(100, 10 + (r.avgResponseTime / Math.max(1, ...runs.map((x) => x.avgResponseTime))) * 90)}%` }} title={`${new Date(r.ts).toLocaleString()} · ${r.passed} passed, ${r.failed} failed · avg ${fmtMs(r.avgResponseTime)}`} />
          ))}
        </div>
        <table className="data-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Result</th>
              <th>Requests</th>
              <th>Tests</th>
              <th>Avg response</th>
              <th>Duration</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r, i) => (
              <tr key={i} title={r.failures?.join('\n') || r.error || ''}>
                <td>{new Date(r.ts).toLocaleString()}</td>
                <td className={r.ok ? 'good' : 'bad'}>{r.ok ? 'Passed' : r.error ? 'Error' : 'Failed'}</td>
                <td>
                  {r.requests} {r.failedRequests ? `(${r.failedRequests} errors)` : ''}
                </td>
                <td>
                  {r.passed}/{r.passed + r.failed}
                </td>
                <td>{fmtMs(r.avgResponseTime)}</td>
                <td>{fmtMs(r.duration)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------- collection run history (Postman's "Runs" tab) ----------------
function RunsTab({ collectionId }) {
  const wid = useStore((s) => s.wid);
  const openRunner = useStore((s) => s.openRunner);
  const [runs, setRuns] = React.useState(null);
  const [open, setOpen] = React.useState(null); // { id, results }
  const load = React.useCallback(() => api.runs(wid, collectionId).then(setRuns).catch(() => setRuns([])), [wid, collectionId]);
  React.useEffect(() => {
    load();
  }, [load]);
  if (!runs) return <div className="hint pad">Loading runs…</div>;
  if (!runs.length)
    return (
      <div className="runs-empty">
        <div className="err-title">No runs yet</div>
        <p className="hint">Runs of this collection or its folders appear here with their test results.</p>
        <button className="btn btn-sm btn-primary" onClick={() => openRunner(collectionId, null)}>
          Run collection
        </button>
      </div>
    );
  const toggle = async (r) => {
    if (open?.id === r.id) return setOpen(null);
    const full = await api.getRun(wid, r.id);
    setOpen({ id: r.id, results: full.results || [] });
  };
  return (
    <div className="runs">
      <div className="row gap">
        <span className="hint">{runs.length} recent run{runs.length === 1 ? '' : 's'} (last 50 kept)</span>
        <div className="spacer" />
        <button className="btn btn-sm btn-ghost" onClick={load}>
          Refresh
        </button>
        <button className="btn btn-sm btn-danger-ghost" onClick={() => api.clearRuns(wid, collectionId).then(load)}>
          Clear history
        </button>
      </div>
      <table className="data-table runs-table">
        <thead>
          <tr>
            <th>Started</th>
            <th>Source</th>
            <th>Environment</th>
            <th>Iterations</th>
            <th>Duration</th>
            <th>Requests</th>
            <th>Tests</th>
            <th>Avg. response</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <React.Fragment key={r.id}>
              <tr className={`clickable ${open?.id === r.id ? 'active' : ''}`} onClick={() => toggle(r)}>
                <td>{new Date(r.startedAt).toLocaleString()}</td>
                <td>{r.folder ? `Folder: ${r.folder}` : 'Collection'}</td>
                <td>{r.environment || <span className="dim">No environment</span>}</td>
                <td>{r.iterations}</td>
                <td>{fmtMs(r.duration)}</td>
                <td>
                  {r.requests}
                  {r.failedRequests ? <span className="bad"> ({r.failedRequests} failed)</span> : null}
                </td>
                <td>
                  <span className="good">{r.tests?.passed || 0} passed</span>
                  {r.tests?.failed ? <span className="bad"> · {r.tests.failed} failed</span> : null}
                  {r.aborted && <span className="dim"> · stopped</span>}
                </td>
                <td>{fmtMs(r.avgResponseTime)}</td>
              </tr>
              {open?.id === r.id && (
                <tr className="run-detail">
                  <td colSpan={8}>
                    {open.results.map((x, i) => (
                      <div key={i} className="run-result">
                        <MethodBadge method={x.method || 'GET'} />
                        <span className="run-name">{x.name}</span>
                        <span className={statusClass(x.status)}>{x.status ?? (x.error ? 'Error' : '')}</span>
                        <span className="dim">{fmtMs(x.time)}</span>
                        {(x.tests || []).map((tt, j) => (
                          <span key={j} className={tt.skipped ? 'dim' : tt.passed ? 'good' : 'bad'} title={tt.error || ''}>
                            {tt.skipped ? '○' : tt.passed ? '✓' : '✗'} {tt.name}
                          </span>
                        ))}
                        {x.error && <span className="bad">{typeof x.error === 'string' ? x.error : x.error.message}</span>}
                      </div>
                    ))}
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
