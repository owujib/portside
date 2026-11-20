import React, { useEffect, useMemo, useRef, useState } from 'react';
import { METHODS, findPath } from '@shared/model.js';
import { syncParamsFromUrl, syncPathVars, urlWithParams } from '@shared/url.js';
import { looksLikeCurl, parseCurl } from '@shared/curl.js';
import { useStore, isDirty, LS } from '../store.js';
import VarInput, { VarContext } from './VarInput.jsx';
import KeyValueEditor from './KeyValueEditor.jsx';
import AuthEditor from './AuthEditor.jsx';
import BodyEditor from './BodyEditor.jsx';
import ScriptEditor from './ScriptEditor.jsx';
import ResponsePane from './ResponsePane.jsx';
import CodePanel from './CodePanel.jsx';
import { DescriptionEditor } from './DocsView.jsx';
import { SubTabs, Toggle, IconButton, Splitter, InlineEdit, methodColor, useMenu, Select, Icon } from './ui.jsx';
import { downloadBlob } from '../api.js';

export function useChain(tab) {
  const col = useStore((s) => s.collections.find((c) => c.id === tab.collectionId));
  return useMemo(() => {
    if (!col) return [];
    const p = findPath(col, tab.draft?.id) || (tab.parentId && findPath(col, tab.parentId)) || [col];
    return p.filter((n) => n.id !== tab.draft?.id);
  }, [col, tab.draft?.id, tab.parentId]);
}

export function Breadcrumb({ tab, chain, onRename, right }) {
  const [editing, setEditing] = useState(false);
  const dirty = isDirty(tab);
  return (
    <div className="breadcrumb">
      <div className="crumbs">
        {chain.map((n) => (
          <span key={n.id} className="crumb">
            {n.name} <span className="sep">/</span>
          </span>
        ))}
        {editing ? (
          <InlineEdit
            value={tab.draft.name}
            autoFocus
            onSave={(v) => {
              setEditing(false);
              onRename(v);
            }}
          />
        ) : (
          <span className="crumb current" onDoubleClick={() => setEditing(true)} title="Double-click to rename">
            {tab.draft.name}
          </span>
        )}
        {dirty && <span className="dirty-dot" title="Unsaved changes" />}
        {dirty && (
          <button className="link-btn revert-btn" onClick={() => useStore.getState().revertTab(tab.id)} title="Discard unsaved changes">
            Revert
          </button>
        )}
      </div>
      <div className="spacer" />
      {right}
    </div>
  );
}

export default function RequestEditor({ tab }) {
  const updateDraft = useStore((s) => s.updateDraft);
  const setTabUi = useStore((s) => s.setTabUi);
  const send = useStore((s) => s.send);
  const saveTab = useStore((s) => s.saveTab);
  const openModal = useStore((s) => s.openModal);
  const settings = useStore((s) => s.settings);
  const toast = useStore((s) => s.toast);
  const chain = useChain(tab);
  const [openMenu, menu] = useMenu();
  const draft = tab.draft;
  const ui = tab.ui || {};
  const reqTab = ui.reqTab || 'params';
  const update = (fn) => updateDraft(tab.id, fn);
  const [split, setSplit] = useState(LS.get('reqSplit', 0.45));
  const [dragSplit, setDragSplit] = useState(null);
  const wrapRef = useRef(null);

  const setUrl = (v) =>
    update((d) => {
      d.url = v;
      d.params = syncParamsFromUrl(v, d.params);
      d.pathVars = syncPathVars(v, d.pathVars);
    });

  const onPaste = (e) => {
    const text = e.clipboardData.getData('text');
    if (looksLikeCurl(text)) {
      e.preventDefault();
      try {
        const r = parseCurl(text);
        update((d) => ({ ...r, id: d.id, name: d.name === 'New Request' ? r.name : d.name, scripts: d.scripts, examples: d.examples }));
        toast('Imported cURL command');
      } catch (err) {
        toast(err.message, 'error');
      }
      return;
    }
    // URLs copied from docs/terminals often carry spaces or line breaks: paste them clean
    const clean = text.replace(/\s*[\r\n]+\s*/g, '').trim();
    if (clean !== text) {
      e.preventDefault();
      const el = e.target;
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? start;
      setUrl(el.value.slice(0, start) + clean + el.value.slice(end));
      requestAnimationFrame(() => el.setSelectionRange(start + clean.length, start + clean.length));
    }
  };

  const autoHeaders = useMemo(() => {
    const has = (n) => draft.headers.some((h) => h.enabled !== false && h.key.toLowerCase() === n);
    const out = [];
    const ct = { raw: { json: 'application/json', xml: 'application/xml', html: 'text/html', javascript: 'application/javascript', text: 'text/plain' }[draft.body.rawLang], urlencoded: 'application/x-www-form-urlencoded', formdata: 'multipart/form-data; boundary=<calculated>', graphql: 'application/json', binary: 'application/octet-stream' }[draft.body.mode];
    if (ct && !has('content-type')) out.push(['Content-Type', ct]);
    if (draft.body.mode !== 'none') out.push(['Content-Length', '<calculated when request is sent>']);
    out.push(['Host', '<calculated when request is sent>']);
    if (settings.autoUserAgent !== false && !has('user-agent')) out.push(['User-Agent', 'Dispatch/0.1']);
    if (!has('accept')) out.push(['Accept', '*/*']);
    if (!has('accept-encoding')) out.push(['Accept-Encoding', 'gzip, deflate, br']);
    if (settings.sendNoCacheHeader !== false && !has('cache-control')) out.push(['Cache-Control', 'no-cache']);
    return out;
  }, [draft.headers, draft.body.mode, draft.body.rawLang, settings]);

  const enabledCount = (arr) => arr.filter((x) => x.enabled !== false && x.key).length;
  const sendNow = () => send(tab.id);
  const keyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendNow();
    }
  };

  useEffect(() => {
    useStore.getState().restoreResponse(tab.id);
  }, [tab.id]);
  const fraction = dragSplit ?? split;
  return (
    <VarContext.Provider value={{ collectionId: tab.collectionId }}>
      <div className="request-editor">
        <div className="request-main" ref={wrapRef}>
          <Breadcrumb
            tab={tab}
            chain={chain}
            onRename={(name) => update((d) => void (d.name = name))}
            right={
              <div className="row gap">
                <div className="split-btn">
                <button className="btn btn-sm btn-secondary" onClick={() => saveTab(tab.id)} title="Save (Ctrl+S)">
                  <Icon name="save" size={13} /> Save
                </button>
                <button
                  className="btn btn-sm btn-secondary btn-split"
                  aria-label="More save options"
                  onClick={(e) =>
                    openMenu(e.currentTarget, [
                      { label: 'Save As…', onClick: () => openModal({ type: 'save', tabId: tab.id, saveAs: true }) },
                      { label: 'Save response as example', onClick: () => useStore.getState().saveExample(tab.id), disabled: !tab.result?.response },
                    ], 'right')
                  }
                >
                  <Icon name="chevronDown" size={12} />
                </button>
                </div>
                <IconButton icon="code" title="Code snippet" active={ui.code} onClick={() => setTabUi(tab.id, { code: !ui.code })} />
              </div>
            }
          />
          <div className="url-bar">
            <div className="url-group">
              <Select
                editable
                variant="ghost"
                className="method-dd"
                title="HTTP method (type to use a custom one)"
                value={draft.method}
                menuWidth={150}
                onChange={(m) => update((d) => void (d.method = m.trim().toUpperCase() || 'GET'))}
                options={METHODS.map((m) => ({ value: m, label: m, color: methodColor(m) }))}
              />
              <div className="url-divider" />
              <VarInput className="url-input" value={draft.url} placeholder="Enter URL or paste text" onChange={setUrl} onKeyDown={keyDown} onPaste={onPaste} />
            </div>
            {tab.loading ? (
              <button className="btn btn-send btn-cancel" onClick={() => useStore.getState().cancel(tab.id)}>
                Cancel
              </button>
            ) : (
              <div className="split-btn">
                <button className="btn btn-send" onClick={sendNow} title="Send (Ctrl+Enter)">
                  Send
                </button>
                <button
                  className="btn btn-send btn-split"
                  aria-label="More send options"
                  onClick={(e) =>
                    openMenu(e.currentTarget, [
                      {
                        label: 'Send and Download',
                        onClick: async () => {
                          await send(tab.id);
                          const r = useStore.getState().tabs.find((t) => t.id === tab.id)?.result?.response;
                          if (r) {
                            const bytes = Uint8Array.from(atob(r.bodyBase64), (c) => c.charCodeAt(0));
                            const ext = (r.contentType.split(';')[0].split('/')[1] || 'txt').replace(/[^\w]/g, '');
                            downloadBlob(`response.${ext}`, new Blob([bytes], { type: r.contentType }));
                          }
                        },
                      },
                    ], 'right')
                  }
                >
                  <Icon name="chevronDown" size={12} />
                </button>
              </div>
            )}
          </div>

          <div className="req-resp" style={{ gridTemplateRows: `minmax(120px, ${fraction}fr) 6px minmax(120px, ${1 - fraction}fr)` }}>
            <div className="req-tabs">
              <SubTabs
                value={reqTab}
                onChange={(v) => setTabUi(tab.id, { reqTab: v })}
                tabs={[
                  { id: 'params', label: 'Params', badge: enabledCount(draft.params) || null },
                  { id: 'auth', label: 'Authorization', dot: draft.auth?.type !== 'inherit' && draft.auth?.type !== 'noauth' },
                  { id: 'headers', label: 'Headers', badge: enabledCount(draft.headers) + autoHeaders.length },
                  { id: 'body', label: 'Body', dot: draft.body.mode !== 'none' },
                  { id: 'scripts', label: 'Scripts', dot: !!(draft.scripts.pre || draft.scripts.test) },
                  { id: 'settings', label: 'Settings' },
                  { id: 'docs', label: 'Docs', dot: !!draft.description },
                ]}
              />
              <div className="req-tab-body">
                {reqTab === 'params' && (
                  <>
                    <KeyValueEditor
                      title="Query Params"
                      rows={draft.params}
                      onChange={(rows) =>
                        update((d) => {
                          d.params = rows;
                          d.url = urlWithParams(d.url, rows);
                        })
                      }
                    />
                    {draft.pathVars.length > 0 && <KeyValueEditor title="Path Variables" rows={draft.pathVars} fixedKeys onChange={(rows) => update((d) => void (d.pathVars = rows))} />}
                  </>
                )}
                {reqTab === 'auth' && <AuthEditor auth={draft.auth} chain={chain} onChange={(a) => update((d) => void (d.auth = a))} />}
                {reqTab === 'headers' && (
                  <>
                    <KeyValueEditor title="Headers" rows={draft.headers} onChange={(rows) => update((d) => void (d.headers = rows))} />
                    <details className="auto-headers">
                      <summary>{autoHeaders.length} auto-generated headers (override by adding the same key above)</summary>
                      <table className="data-table">
                        <tbody>
                          {autoHeaders.map(([k, v]) => (
                            <tr key={k}>
                              <td className="mono">{k}</td>
                              <td className="mono dim">{v}</td>
                            </tr>
                          ))}
                          {draft.auth?.type !== 'noauth' && (
                            <tr>
                              <td className="mono">Authorization / auth params</td>
                              <td className="dim">from the Authorization tab</td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </details>
                  </>
                )}
                {reqTab === 'body' && <BodyEditor tab={tab} draft={draft} update={update} />}
                {reqTab === 'scripts' && (
                  <div className="scripts-tab">
                    <SubTabs
                      className="small vertical-like"
                      value={ui.scriptTab || 'pre'}
                      onChange={(v) => setTabUi(tab.id, { scriptTab: v })}
                      tabs={[
                        { id: 'pre', label: 'Pre-request', dot: !!draft.scripts.pre },
                        { id: 'test', label: 'Post-response', dot: !!draft.scripts.test },
                      ]}
                    />
                    <ScriptEditor
                      key={ui.scriptTab || 'pre'}
                      kind={ui.scriptTab || 'pre'}
                      value={draft.scripts[ui.scriptTab || 'pre']}
                      onChange={(v) => update((d) => void (d.scripts[ui.scriptTab || 'pre'] = v))}
                    />
                  </div>
                )}
                {reqTab === 'settings' && <RequestSettings settings={draft.settings} onChange={(s) => update((d) => void (d.settings = s))} />}
                {reqTab === 'docs' && (
                  <DescriptionEditor value={draft.description} placeholder="Describe this request… (Markdown)" onChange={(v) => update((d) => void (d.description = v))} />
                )}
              </div>
            </div>
            <Splitter
              dir="row"
              onDrag={(dy, done) => {
                const h = wrapRef.current?.querySelector('.req-resp')?.getBoundingClientRect().height || 600;
                const f = Math.min(0.85, Math.max(0.15, split + dy / h));
                if (done) {
                  setSplit(f);
                  setDragSplit(null);
                  LS.set('reqSplit', f);
                } else setDragSplit(f);
              }}
            />
            <ResponsePane tab={tab} />
          </div>
        </div>
        {ui.code && <CodePanel tab={tab} chain={chain} onClose={() => setTabUi(tab.id, { code: false })} />}
      </div>
      {menu}
    </VarContext.Provider>
  );
}

function RequestSettings({ settings, onChange }) {
  const set = (k, v) => onChange({ ...settings, [k]: v });
  return (
    <div className="settings-list">
      <div className="setting">
        <div>
          <div className="setting-title">Enable SSL certificate verification</div>
          <div className="hint">Verify SSL certificates when sending a request. Turn off for self-signed certificates.</div>
        </div>
        <Toggle checked={settings.verifySSL !== false} onChange={(v) => set('verifySSL', v)} />
      </div>
      <div className="setting">
        <div>
          <div className="setting-title">Automatically follow redirects</div>
          <div className="hint">Follow HTTP 3xx responses as redirects.</div>
        </div>
        <Toggle checked={settings.followRedirects !== false} onChange={(v) => set('followRedirects', v)} />
      </div>
      <div className="setting">
        <div>
          <div className="setting-title">Maximum number of redirects</div>
        </div>
        <input className="input num" type="number" min={0} value={settings.maxRedirects ?? 10} onChange={(e) => set('maxRedirects', Number(e.target.value))} />
      </div>
      <div className="setting">
        <div>
          <div className="setting-title">Remove Authorization header on cross-host redirect</div>
        </div>
        <Toggle checked={!!settings.stripAuthOnRedirect} onChange={(v) => set('stripAuthOnRedirect', v)} />
      </div>
      <div className="setting">
        <div>
          <div className="setting-title">Disable cookie jar</div>
          <div className="hint">Don't send or store cookies for this request.</div>
        </div>
        <Toggle checked={!!settings.disableCookies} onChange={(v) => set('disableCookies', v)} />
      </div>
      <div className="setting">
        <div>
          <div className="setting-title">Request timeout (ms)</div>
          <div className="hint">0 uses the global setting.</div>
        </div>
        <input className="input num" type="number" min={0} value={settings.timeout ?? 0} onChange={(e) => set('timeout', Number(e.target.value))} />
      </div>
    </div>
  );
}
