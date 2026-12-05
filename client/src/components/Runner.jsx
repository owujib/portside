import React, { useMemo, useRef, useState } from 'react';
import { findItem, flattenRequests, walk } from '@shared/model.js';
import { useStore } from '../store.js';
import { api, downloadBlob } from '../api.js';
import { Select, Toggle, MethodBadge, fmtMs, fmtBytes, statusClass, SubTabs } from './ui.jsx';
import { ScriptErrors } from './ResponsePane.jsx';
import { canRole, useCollectionRole } from './CollectionAccess.jsx';

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(cur);
      cur = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur);
      rows.push(row);
      row = [];
      cur = '';
    } else cur += c;
  }
  if (cur !== '' || row.length) {
    row.push(cur);
    rows.push(row);
  }
  const [head, ...body] = rows.filter((r) => r.some((x) => x !== ''));
  if (!head) return [];
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? ''])));
}

export default function Runner({ tab }) {
  const wid = useStore((s) => s.wid);
  const col = useStore((s) => s.collections.find((c) => c.id === tab.collectionId));
  const role = useCollectionRole(tab.collectionId);
  const environments = useStore((s) => s.environments);
  const activeEnvId = useStore((s) => s.activeEnvId);
  const setTab = useStore((s) => s.setTab);
  const setTabUi = useStore((s) => s.setTabUi);
  const toast = useStore((s) => s.toast);
  const refreshState = useStore((s) => s.refreshState);
  const ui = tab.ui || {};
  const cfg = { iterations: 1, delay: 0, persist: true, stopOnError: false, environmentId: activeEnvId, ...ui.cfg };
  const setCfg = (patch) => setTabUi(tab.id, { cfg: { ...cfg, ...patch } });
  const run = tab.run || null;
  const abortRef = useRef(null);
  const [filter, setFilter] = useState('all');
  const [open, setOpen] = useState(null);

  const folders = useMemo(() => {
    const out = [];
    if (col) walk(col, (n) => n.type === 'folder' && out.push(n));
    return out;
  }, [col]);
  const root = col && (ui.folderId ? findItem(col, ui.folderId) : col);
  const requests = useMemo(() => (root ? flattenRequests(root) : []), [root]);
  const deselected = new Set(cfg.deselected || []);

  if (!col) return <div className="hint center">Collection not found</div>;

  const loadData = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,.json,text/csv,application/json';
    input.onchange = async () => {
      const f = input.files[0];
      if (!f) return;
      const text = await f.text();
      try {
        const data = f.name.endsWith('.json') ? JSON.parse(text) : parseCsv(text);
        if (!Array.isArray(data)) throw new Error('JSON data file must be an array of objects');
        setCfg({ data, dataName: f.name, iterations: data.length || 1 });
        toast(`Loaded ${data.length} rows from ${f.name}`);
      } catch (e) {
        toast('Data file error: ' + e.message, 'error');
      }
    };
    input.click();
  };

  const start = () => {
    const state = { running: true, results: [], summary: null, logs: [], total: 0, startedAt: Date.now() };
    setTab(tab.id, { run: state });
    let acc = state;
    const push = (patch) => {
      acc = { ...acc, ...patch };
      setTab(tab.id, { run: acc });
    };
    abortRef.current = api.run(
      wid,
      {
        collectionId: col.id,
        folderId: ui.folderId || null,
        environmentId: cfg.environmentId || null,
        iterations: cfg.iterations,
        delay: cfg.delay,
        data: cfg.data || [],
        persist: cfg.persist,
        stopOnError: cfg.stopOnError,
        requestIds: requests.filter((r) => !deselected.has(r.id)).map((r) => r.id),
      },
      (ev) => {
        if (ev.type === 'start') push({ total: ev.total });
        else if (ev.type === 'result') push({ results: [...acc.results, ev.result] });
        else if (ev.type === 'log') push({ logs: [...acc.logs, ev] });
        else if (ev.type === 'done') {
          push({ running: false, summary: ev.summary });
          if (cfg.persist) refreshState();
        } else if (ev.type === 'error') {
          push({ running: false, error: ev.message });
          toast('Run failed: ' + ev.message, 'error');
        } else if (ev.type === 'aborted') push({ running: false, aborted: true });
      }
    );
  };

  const results = run?.results || [];
  const passed = results.reduce((n, r) => n + r.tests.filter((t) => t.passed && !t.skipped).length, 0);
  const failed = results.reduce((n, r) => n + r.tests.filter((t) => !t.passed).length, 0);
  const shown = results.filter((r) => filter === 'all' || (filter === 'failed' ? r.error || r.tests.some((t) => !t.passed) : !r.error && r.tests.every((t) => t.passed)));

  return (
    <div className="runner">
      <div className="runner-config">
        <h2>Runner</h2>
        <div className="hint">{col.name}</div>
        <label className="form-col">
          <span className="label">Folder</span>
          <Select value={ui.folderId || ''} onChange={(v) => setTabUi(tab.id, { folderId: v || null })} options={[{ value: '', label: 'Entire collection' }, ...folders.map((f) => ({ value: f.id, label: f.name }))]} />
        </label>
        <label className="form-col">
          <span className="label">Environment</span>
          <Select value={cfg.environmentId || ''} onChange={(v) => setCfg({ environmentId: v || null })} options={[{ value: '', label: 'No Environment' }, ...environments.map((e) => ({ value: e.id, label: e.name }))]} />
        </label>
        <div className="row gap">
          <label className="form-col">
            <span className="label">Iterations</span>
            <input className="input num" type="number" min={1} value={cfg.iterations} onChange={(e) => setCfg({ iterations: Math.max(1, Number(e.target.value)) })} />
          </label>
          <label className="form-col">
            <span className="label">Delay (ms)</span>
            <input className="input num" type="number" min={0} value={cfg.delay} onChange={(e) => setCfg({ delay: Math.max(0, Number(e.target.value)) })} />
          </label>
        </div>
        <div className="form-col">
          <span className="label">Data file (CSV / JSON)</span>
          <div className="row gap">
            <button className="btn btn-sm" onClick={loadData}>
              Select file
            </button>
            {cfg.dataName && (
              <>
                <span className="small">
                  {cfg.dataName} ({cfg.data.length} rows)
                </span>
                <button className="link-btn" onClick={() => setCfg({ data: null, dataName: null })}>
                  remove
                </button>
              </>
            )}
          </div>
        </div>
        <Toggle checked={cfg.persist} onChange={(v) => setCfg({ persist: v })} label="Persist variable changes" />
        <Toggle checked={cfg.stopOnError} onChange={(v) => setCfg({ stopOnError: v })} label="Stop run on first failure" />
        <div className="section-title row">
          Run order
          <div className="spacer" />
          <button className="link-btn" onClick={() => setCfg({ deselected: [] })}>
            Select all
          </button>
          <button className="link-btn" onClick={() => setCfg({ deselected: requests.map((r) => r.id) })}>
            Deselect all
          </button>
        </div>
        <div className="run-order">
          {requests.map((r) => (
            <label key={r.id} className="run-order-item">
              <input type="checkbox" checked={!deselected.has(r.id)} onChange={(e) => setCfg({ deselected: e.target.checked ? [...deselected].filter((x) => x !== r.id) : [...deselected, r.id] })} />
              <MethodBadge method={r.method} />
              <span>{r.name}</span>
            </label>
          ))}
          {!requests.length && <div className="hint">No HTTP requests in this selection</div>}
        </div>
        {run?.running ? (
          <button className="btn btn-block" onClick={() => abortRef.current?.()}>
            Stop
          </button>
        ) : (
          <button className="btn btn-primary btn-block" onClick={start} disabled={!requests.length || !canRole(role, 'send')} title={canRole(role, 'send') ? undefined : 'Viewers cannot run this collection'}>
            Run {col.name}
          </button>
        )}
      </div>

      <div className="runner-results">
        {!run && <div className="hint center">Configure the run and press Run. Results stream in here.</div>}
        {run && (
          <>
            <div className="run-summary">
              <div>
                <b>{run.running ? 'Running…' : run.aborted ? 'Stopped' : run.error ? 'Failed' : 'Completed'}</b>
                <span className="hint">
                  {' '}
                  {/* scripts can repeat or skip requests (setNextRequest), so the plan is only a guide while running */}
                  {run.running ? `${results.length}/${run.total || '?'}` : results.length} requests
                  {run.summary && ` · ${fmtMs(run.summary.duration)} · avg ${fmtMs(run.summary.avgResponseTime)}`}
                </span>
              </div>
              <div className="run-counts">
                <span className="good">{passed} passed</span>
                <span className="bad">{failed} failed</span>
                <span>{results.filter((r) => r.error).length} errors</span>
              </div>
              <div className="spacer" />
              {run.summary && (
                <button className="btn btn-sm" onClick={() => downloadBlob(`${col.name}-run-${new Date().toISOString().slice(0, 19)}.json`, { summary: run.summary, results })}>
                  Export results
                </button>
              )}
            </div>
            <div className="progress">
              <div className="progress-bar" style={{ width: `${run.total ? (results.length / run.total) * 100 : 0}%` }} />
            </div>
            {run.error && <div className="response-error">{run.error}</div>}
            {run.logs.map((l, i) => (
              <div key={i} className="hint warn">
                {l.message}
              </div>
            ))}
            <SubTabs
              className="small"
              value={filter}
              onChange={setFilter}
              tabs={[
                { id: 'all', label: 'All', badge: results.length },
                { id: 'passed', label: 'Passed' },
                { id: 'failed', label: 'Failed' },
              ]}
            />
            <div className="run-list">
              {shown.map((r, i) => {
                const key = `${r.iteration}-${i}-${r.itemId}`;
                const bad = r.error || r.tests.some((t) => !t.passed);
                return (
                  <div key={key} className={`run-row ${bad ? 'bad' : ''}`}>
                    <div className="run-row-head" onClick={() => setOpen(open === key ? null : key)}>
                      <span className="hint">#{r.iteration + 1}</span>
                      <MethodBadge method={r.method} />
                      <span className="run-name">{r.name}</span>
                      <span className="run-url mono small">{r.url}</span>
                      <div className="spacer" />
                      {r.skipped ? (
                        <span className="hint">skipped</span>
                      ) : r.error ? (
                        <span className="bad">{r.error.message}</span>
                      ) : (
                        <>
                          <span className={'status ' + statusClass(r.status)}>
                            {r.status} {r.statusText}
                          </span>
                          <span className="hint">{fmtMs(r.time)}</span>
                          <span className="hint">{fmtBytes(r.size)}</span>
                        </>
                      )}
                    </div>
                    {r.tests.map((t, j) => (
                      <div key={j} className={`run-test ${t.skipped ? 'skip' : t.passed ? 'pass' : 'fail'}`}>
                        <span className={`test-badge ${t.skipped ? 'skip' : t.passed ? 'pass' : 'fail'}`}>{t.skipped ? 'SKIP' : t.passed ? 'PASS' : 'FAIL'}</span> {t.name}
                        {t.error && <span className="test-err"> | {t.error}</span>}
                      </div>
                    ))}
                    <ScriptErrors errors={r.scriptErrors} tabId={tab.id} compact />
                    {open === key && (
                      <div className="run-detail">
                        <div className="section-title">Request</div>
                        <pre className="raw-block">
                          {r.request?.method} {r.request?.url}
                          {'\n'}
                          {(r.request?.headers || []).map(([k, v]) => `${k}: ${v}`).join('\n')}
                          {r.request?.body ? '\n\n' + r.request.body : ''}
                        </pre>
                        {r.response && (
                          <>
                            <div className="section-title">Response</div>
                            <pre className="raw-block">
                              {r.response.headers.map(([k, v]) => `${k}: ${v}`).join('\n')}
                              {'\n\n'}
                              {r.response.bodyBase64 ? new TextDecoder().decode(Uint8Array.from(atob(r.response.bodyBase64), (c) => c.charCodeAt(0))).slice(0, 20000) : '(body too large to keep)'}
                            </pre>
                          </>
                        )}
                        {r.console?.length > 0 && (
                          <>
                            <div className="section-title">Console</div>
                            <pre className="raw-block">{r.console.map((c) => `[${c.level}] ${c.message}`).join('\n')}</pre>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
