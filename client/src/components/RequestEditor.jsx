import React, { useEffect, useMemo, useRef, useState } from 'react';
import { METHODS, findPath, AUTO_HEADERS, USER_AGENT } from '@shared/model.js';
import { syncParamsFromUrl, syncPathVars, urlWithParams } from '@shared/url.js';
import { looksLikeCurl, parseCurl } from '@shared/curl.js';
import { useStore, isDirty, LS } from '../store.js';
import VarInput, { VarContext, useVars } from './VarInput.jsx';
import { validateRequest } from '@shared/validate.js';
import KeyValueEditor from './KeyValueEditor.jsx';
import AuthEditor from './AuthEditor.jsx';
import BodyEditor from './BodyEditor.jsx';
import ScriptEditor from './ScriptEditor.jsx';
import { copyAsCurl } from '../copyRequest.js';
import ResponsePane from './ResponsePane.jsx';
import CodePanel from './CodePanel.jsx';
import { DescriptionEditor } from './DocsView.jsx';
import { SubTabs, Toggle, IconButton, Splitter, InlineEdit, methodColor, useMenu, Select, Icon } from './ui.jsx';
import { downloadBlob } from '../api.js';
import { NAME } from '../brand.js';
import { RoleBanner, useCollectionRole, canRole, roleLabel } from './CollectionAccess.jsx';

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

  // Postman-style hidden headers: what Dispatch adds unless a header with the same name is set above
  const autoHeaders = useMemo(() => {
    const has = (n) => draft.headers.some((h) => h.enabled !== false && h.key.toLowerCase() === n);
    const ct = { raw: { json: 'application/json', xml: 'application/xml', html: 'text/html', javascript: 'application/javascript', text: 'text/plain' }[draft.body.rawLang], urlencoded: 'application/x-www-form-urlencoded', formdata: 'multipart/form-data; boundary=<calculated when request is sent>', graphql: 'application/json', binary: 'application/octet-stream' }[draft.body.mode];
    const values = {
      'Content-Type': ct,
      'Content-Length': draft.body.mode !== 'none' ? '<calculated when request is sent>' : null,
      Host: '<calculated when request is sent>',
      'User-Agent': settings.autoUserAgent !== false ? USER_AGENT : null,
      Accept: '*/*',
      'Accept-Encoding': 'gzip, deflate, br',
      'Cache-Control': settings.sendNoCacheHeader !== false ? 'no-cache' : null,
    };
    const off = new Set(draft.disabledAutoHeaders || []);
    return AUTO_HEADERS.filter((h) => values[h.key] && !has(h.key.toLowerCase())).map((h) => ({ ...h, value: values[h.key], checked: h.locked || !off.has(h.key.toLowerCase()) }));
  }, [draft.headers, draft.body.mode, draft.body.rawLang, draft.disabledAutoHeaders, settings]);
  const [showAuto, setShowAuto] = useState(() => LS.get('showAutoHeaders', false));

  const enabledCount = (arr) => arr.filter((x) => x.enabled !== false && x.key).length;
  const vars = useVars(tab.collectionId);
  // variables that pre-request scripts set when sending (this request's, its folders', its collection's) count as defined
  const scriptVars = useMemo(() => {
    const names = new Set();
    for (const src of [draft.scripts?.pre, ...chain.map((n) => n.scripts?.pre)]) for (const m of String(src || '').matchAll(/\.set\(\s*['"`]([^'"`]+)['"`]/g)) names.add(m[1]);
    return names;
  }, [draft.scripts?.pre, chain]);
  const issues = useMemo(() => validateRequest(draft, (n) => !!vars.lookup(n) || scriptVars.has(n)), [draft, vars, scriptVars]);
  const [attempted, setAttempted] = useState(false);
  const shownIssues = issues.filter((i) => attempted || !(i.field === 'url' && i.level === 'error' && !String(draft.url).trim()));
  const role = useCollectionRole(tab.collectionId);
  const canSend = canRole(role, 'send');
  const canSave = canRole(role, 'edit');
  const sendNow = () => {
    if (!canSend) return useStore.getState().toast('You are a Viewer of this collection: you can read its requests but not send them', 'error');
    setAttempted(true);
    if (issues.some((i) => i.level === 'error')) return;
    send(tab.id);
  };
  // Ctrl/Cmd+Enter (shortcuts.js) goes through the same checks as the Send button
  const sendRef = useRef(sendNow);
  sendRef.current = sendNow;
  useEffect(() => {
    const onSend = (e) => {
      if (e.detail?.tabId !== tab.id) return;
      e.detail.handled = true;
      sendRef.current();
    };
    window.addEventListener('dispatch:send', onSend);
    return () => window.removeEventListener('dispatch:send', onSend);
  }, [tab.id]);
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
                <button className="btn btn-sm btn-secondary" disabled={!canSave} onClick={() => saveTab(tab.id)} title={canSave ? 'Save (Ctrl+S)' : `${roleLabel(role)}s cannot change this collection`}>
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
                <button className="btn btn-send" disabled={!canSend} onClick={sendNow} title={canSend ? 'Send (Ctrl+Enter)' : 'Viewers cannot send requests of this collection'}>
                  Send
                </button>
                <button
                  className="btn btn-send btn-split"
                  aria-label="More send options"
                  onClick={(e) =>
                    openMenu(e.currentTarget, [
                      { label: 'Copy as cURL', hint: 'Ctrl+Shift+C', onClick: () => copyAsCurl(tab.draft, tab.collectionId) },
                      { divider: true },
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
          <RoleBanner collectionId={tab.collectionId} name={chain[0]?.name} />
          {shownIssues.length > 0 && (
            <ul className="req-issues" aria-live="polite">
              {shownIssues.slice(0, 3).map((x, n) => (
                <li key={n} className={x.level}>
                  <Icon name={x.level === 'error' ? 'alert' : 'info'} size={12} />
                  <span>{x.message}</span>
                  {x.field !== 'url' && (
                    <button className="link-btn" onClick={() => setTabUi(tab.id, { reqTab: x.field === 'headers' ? 'headers' : x.field === 'body' ? 'body' : 'params' })}>
                      Open {x.field}
                    </button>
                  )}
                </li>
              ))}
              {shownIssues.length > 3 && <li className="more">+{shownIssues.length - 3} more</li>}
            </ul>
          )}

          <div className="req-resp" style={{ gridTemplateRows: `minmax(120px, ${fraction}fr) 6px minmax(120px, ${1 - fraction}fr)` }}>
            <div className="req-tabs">
              <SubTabs
                value={reqTab}
                onChange={(v) => setTabUi(tab.id, { reqTab: v })}
                tabs={[
                  { id: 'params', label: 'Params', badge: enabledCount(draft.params) || null },
                  { id: 'auth', label: 'Authorization', dot: draft.auth?.type !== 'inherit' && draft.auth?.type !== 'noauth' },
                  { id: 'headers', label: 'Headers', badge: enabledCount(draft.headers) + autoHeaders.filter((h) => h.checked).length },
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
                    <KeyValueEditor
                      title="Headers"
                      titleExtra={
                        <button
                          className="link-btn auto-toggle"
                          onClick={() => {
                            LS.set('showAutoHeaders', !showAuto);
                            setShowAuto(!showAuto);
                          }}
                          title={showAuto ? 'Hide auto-generated headers' : 'Show auto-generated headers'}
                        >
                          <Icon name={showAuto ? 'eyeOff' : 'eye'} size={13} /> {showAuto ? 'Hide auto-generated headers' : `${autoHeaders.length} hidden`}
                        </button>
                      }
                      prefixRows={
                        showAuto
                          ? autoHeaders.map((h) => ({
                              ...h,
                              description: h.locked ? `Calculated by ${NAME}` : `Added by ${NAME}`,
                              onToggle: (on) =>
                                update((d) => {
                                  const k = h.key.toLowerCase();
                                  const set = new Set(d.disabledAutoHeaders || []);
                                  if (on) set.delete(k);
                                  else set.add(k);
                                  d.disabledAutoHeaders = [...set];
                                }),
                            }))
                          : []
                      }
                      rows={draft.headers}
                      onChange={(rows) => update((d) => void (d.headers = rows))}
                    />
                    {draft.auth?.type && draft.auth.type !== 'noauth' && <div className="hint pad">Authorization headers or params from the Authorization tab are added when the request is sent.</div>}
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
                      collectionId={tab.collectionId}
                      goTo={ui.goTo?.kind === (ui.scriptTab || 'pre') ? ui.goTo : null}
                      onGoToDone={() => setTabUi(tab.id, { goTo: null })}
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

const TLS_PROTOCOLS = ['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'];
const SETTING_TOGGLES = [
  ['verifySSL', 'Enable SSL certificate verification', 'Verify SSL certificates when sending a request. Verification failures will result in the request being aborted.', true],
  ['followRedirects', 'Automatically follow redirects', 'Follow HTTP 3xx responses as redirects.', true],
  ['followOriginalMethod', 'Follow original HTTP Method', 'Redirect with the original HTTP method instead of the default behavior of redirecting with GET.', false],
  ['followAuthHeader', 'Follow Authorization header', 'Retain authorization header when a redirect happens to a different hostname.', false],
  ['removeRefererOnRedirect', 'Remove referer header on redirect', 'Remove the referer header when a redirect happens.', false],
  ['encodeUrl', 'Encode URL automatically', "Encode the URL's path and query parameters. Turn off to send the URL exactly as typed.", true],
  ['disableCookies', 'Disable cookie jar', 'Prevent cookies used in this request from being stored in the cookie jar. Existing cookies in the cookie jar will not be added as headers for this request.', false],
];

function RequestSettings({ settings, onChange }) {
  const set = (k, v) => onChange({ ...settings, [k]: v });
  const on = (k, def) => (settings[k] === undefined ? def : !!settings[k]);
  const disabled = settings.disabledTlsProtocols || [];
  return (
    <div className="settings-list">
      {SETTING_TOGGLES.map(([k, title, hint, def]) => (
        <div className="setting" key={k}>
          <div>
            <div className="setting-title">{title}</div>
            <div className="hint">{hint}</div>
          </div>
          <Toggle checked={on(k, def)} onChange={(v) => set(k, v)} />
        </div>
      ))}
      <div className="setting">
        <div>
          <div className="setting-title">Maximum number of redirects</div>
          <div className="hint">Set a cap on the maximum number of redirects to follow.</div>
        </div>
        <input className="input num" type="number" min={0} value={settings.maxRedirects ?? 10} onChange={(e) => set('maxRedirects', Math.max(0, Number(e.target.value) || 0))} />
      </div>
      <div className="setting">
        <div>
          <div className="setting-title">TLS protocols disabled during handshake</div>
          <div className="hint">Specify the SSL and TLS protocol versions to be disabled during handshake. All other protocols will be enabled.</div>
        </div>
        <div className="setting-checks">
          {TLS_PROTOCOLS.map((p) => (
            <label key={p} className="radio">
              <input type="checkbox" checked={disabled.includes(p)} onChange={(e) => set('disabledTlsProtocols', e.target.checked ? [...disabled, p] : disabled.filter((x) => x !== p))} />
              {p}
            </label>
          ))}
        </div>
      </div>
      {disabled.length === TLS_PROTOCOLS.length && <div className="field-error">All TLS versions are disabled; HTTPS requests will fail.</div>}
      <div className="setting">
        <div>
          <div className="setting-title">Cipher suite selection</div>
          <div className="hint">Order of cipher suites that the SSL server profile uses to establish a secure connection (OpenSSL format, colon-separated). Leave empty for the default.</div>
        </div>
        <input className="input" style={{ width: 260 }} placeholder="e.g. ECDHE-RSA-AES128-GCM-SHA256:..." value={settings.ciphers || ''} onChange={(e) => set('ciphers', e.target.value)} />
      </div>
      <div className="setting">
        <div>
          <div className="setting-title">Request timeout (ms)</div>
          <div className="hint">0 uses the global setting.</div>
        </div>
        <input className="input num" type="number" min={0} value={settings.timeout ?? 0} onChange={(e) => set('timeout', Math.max(0, Number(e.target.value) || 0))} />
      </div>
    </div>
  );
}
