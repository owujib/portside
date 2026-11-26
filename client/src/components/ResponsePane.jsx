import React, { useEffect, useMemo, useRef, useState } from 'react';
import { openSearchPanel } from '@codemirror/search';
import { jsonPath } from '@shared/jsonpath.js';
import CodeEditor from './CodeEditor.jsx';
import { ResponseHistoryButton } from './ResponseHistory.jsx';
import { SubTabs, Select, IconButton, Empty, HoverCard, Icon, fmtBytes, fmtMs, statusClass } from './ui.jsx';
import { downloadBlob } from '../api.js';
import { useStore } from '../store.js';
import { NAME } from '../brand.js';

const LARGE_BODY = 10 * 1024 * 1024;

export function decodeBody(b64) {
  if (!b64) return { bytes: new Uint8Array(), text: '' };
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, text: new TextDecoder().decode(bytes) };
}

const kindOf = (ct = '', text = '') => {
  if (/json/i.test(ct)) return 'json';
  if (/html/i.test(ct)) return 'html';
  if (/xml/i.test(ct)) return 'xml';
  if (/javascript/i.test(ct)) return 'javascript';
  if (/^image\//i.test(ct)) return 'image';
  if (/pdf/i.test(ct)) return 'pdf';
  if (/^(audio|video)\//i.test(ct)) return 'media';
  if (/^\s*[[{]/.test(text)) {
    try {
      JSON.parse(text);
      return 'json';
    } catch {}
  }
  return 'text';
};

function Timeline({ result }) {
  const t = result.response?.timings || {};
  const total = result.response?.time || 1;
  const phases = [
    ['Socket / DNS lookup', t.dns],
    ['TCP handshake', t.tcp],
    ['SSL handshake', t.tls],
    ['Request sent', t.request],
    ['Waiting (TTFB)', t.ttfb],
    ['Content download', t.download],
  ];
  let offset = 0;
  return (
    <div className="timeline">
      <div className="section-title">Timing</div>
      {phases.map(([label, v]) => {
        const left = (offset / total) * 100;
        offset += v || 0;
        return (
          <div key={label} className="tl-row">
            <span className="tl-label">{label}</span>
            <span className="tl-bar-wrap">
              <span className="tl-bar" style={{ left: left + '%', width: Math.max(0.5, ((v || 0) / total) * 100) + '%' }} />
            </span>
            <span className="tl-val">{fmtMs(v || 0)}</span>
          </div>
        );
      })}
      <div className="tl-row total">
        <span className="tl-label">Total</span>
        <span />
        <span className="tl-val">{fmtMs(result.response?.time)}</span>
      </div>
      {result.response?.redirects?.length > 0 && (
        <>
          <div className="section-title">Redirects</div>
          {result.response.redirects.map((r, i) => (
            <div key={i} className="mono small">
              {r.status} {r.from} → {r.to}
            </div>
          ))}
        </>
      )}
      <div className="section-title">Network</div>
      <div className="mono small">
        HTTP/{result.response?.httpVersion} · Remote {result.response?.remoteAddress || '-'}
        {result.response?.tls && (
          <>
            <br />
            TLS {result.response.tls.protocol} {result.response.tls.cipher} · cert {result.response.tls.subject} by {result.response.tls.issuer} · valid until {result.response.tls.validTo}
            {!result.response.tls.authorized && <span className="warn"> · not trusted ({result.response.tls.authorizationError})</span>}
          </>
        )}
      </div>
      <div className="section-title">Request sent</div>
      <pre className="raw-block">
        {result.request?.method} {result.request?.url}
        {'\n'}
        {(result.request?.headers || []).map(([k, v]) => `${k}: ${v}`).join('\n')}
        {result.request?.body ? '\n\n' + result.request.body : ''}
      </pre>
      <div className="section-title">Response headers</div>
      <pre className="raw-block">
        HTTP/{result.response?.httpVersion} {result.response?.status} {result.response?.statusText}
        {'\n'}
        {(result.response?.headers || []).map(([k, v]) => `${k}: ${v}`).join('\n')}
      </pre>
    </div>
  );
}

const STATUS_TEXT = {
  1: 'Informational response: the request was received, continuing process.',
  2: 'Success: the request was successfully received, understood and accepted.',
  3: 'Redirection: further action needs to be taken to complete the request.',
  4: 'Client error: the request contains bad syntax or cannot be fulfilled.',
  5: 'Server error: the server failed to fulfil an apparently valid request.',
};

function TimingCard({ r }) {
  const t = r.timings;
  const total = r.time || 1;
  const rows = [
    ['Prepare', 0],
    ['Socket Initialization', 0],
    ['DNS Lookup', t.dns],
    ['TCP Handshake', t.tcp],
    ['SSL Handshake', t.tls],
    ['Transfer Start', t.request + t.ttfb],
    ['Download', t.download],
  ].filter(([, v], i) => i > 1 || v);
  let off = 0;
  return (
    <div className="hc-body timing-card">
      <div className="hc-row">
        <span>Response Time</span>
        <b>{fmtMs(r.time)}</b>
      </div>
      {rows.map(([label, v]) => {
        const left = (off / total) * 100;
        off += v || 0;
        return (
          <div key={label} className="hc-row sub tc-row">
            <span>{label}</span>
            <span className="tc-bar-wrap">
              <span className="tc-bar" style={{ left: left + '%', width: Math.max(1, ((v || 0) / total) * 100) + '%' }} />
            </span>
            <span className="tc-val">{fmtMs(v || 0)}</span>
          </div>
        );
      })}
    </div>
  );
}


/** Script errors with where they came from; "Open script" jumps to the failing line. */
export function ScriptErrors({ errors, tabId, compact = false }) {
  if (!errors?.length) return null;
  const s = useStore.getState();
  return (
    <div className={`script-errors ${compact ? 'compact' : ''}`}>
      {errors.map((e, i) => {
        if (typeof e === 'string')
          return (
            <div key={i} className="script-error">
              <span className="test-badge fail">ERROR</span>
              <pre className="mono small">{e}</pre>
            </div>
          );
        const where = `${e.event === 'test' ? 'Post-response' : 'Pre-request'} script · ${e.sourceType === 'request' ? '' : e.sourceType + ' '}${e.sourceName || ''}${e.line ? ` · line ${e.line}${e.column ? ':' + e.column : ''}` : ''}`;
        return (
          <div key={i} className="script-error">
            <span className="test-badge fail">ERROR</span>
            <div className="script-error-body">
              <div className="mono small">
                <b>{e.name}</b>: {e.message}
              </div>
              <div className="hint small">{where}</div>
            </div>
            {e.sourceId && (
              <button className="btn btn-sm btn-secondary" onClick={() => s.openScriptError(e, tabId)}>
                Open script
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Tests({ tests, scriptErrors, tabId }) {
  const [filter, setFilter] = useState('all');
  const shown = tests.filter((t) => filter === 'all' || (filter === 'passed' ? t.passed && !t.skipped : filter === 'skipped' ? t.skipped : !t.passed));
  return (
    <div className="tests">
      <SubTabs
        className="small"
        value={filter}
        onChange={setFilter}
        tabs={[
          { id: 'all', label: 'All' },
          { id: 'passed', label: 'Passed' },
          { id: 'skipped', label: 'Skipped' },
          { id: 'failed', label: 'Failed' },
        ]}
      />
      <ScriptErrors errors={scriptErrors} tabId={tabId} />
      {shown.length === 0 && !scriptErrors?.length && <div className="hint center">No tests {filter !== 'all' ? filter : ''}. Write tests in the Scripts › Post-response tab.</div>}
      {shown.map((t, i) => (
        <div key={i} className={`test-row ${t.skipped ? 'skip' : t.passed ? 'pass' : 'fail'}`}>
          <span className={`test-badge ${t.skipped ? 'skip' : t.passed ? 'pass' : 'fail'}`}>{t.skipped ? 'SKIPPED' : t.passed ? 'PASS' : 'FAIL'}</span>
          {t.source === 'contract' && <span className="test-badge contract" title="Checked against the collection's API spec">CONTRACT</span>}
          <span>{t.name}</span>
          {t.error && <span className="test-err"> | {t.error}</span>}
        </div>
      ))}
    </div>
  );
}

export default function ResponsePane({ tab }) {
  const { loading } = tab;
  const result = tab.viewing || tab.result;
  const setTabUi = useStore((s) => s.setTabUi);
  const saveExample = useStore((s) => s.saveExample);
  const cancel = useStore((s) => s.cancel);
  const toast = useStore((s) => s.toast);
  const ui = tab.ui || {};
  const resTab = ui.resTab || 'body';
  const view = ui.resView || 'pretty';
  const [wrap, setWrap] = useState(true);
  const viewRef = useRef(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [jp, setJp] = useState('');

  const decoded = useMemo(() => decodeBody(result?.response?.bodyBase64), [result?.response?.bodyBase64]);
  // Like Postman, very large bodies are not rendered until asked for (rendering can freeze the window)
  const [forceShow, setForceShow] = useState(null); // response id the user chose to render anyway
  const tooLarge = decoded.bytes.length > LARGE_BODY && forceShow !== (result?.id || result?.savedId);
  const detected = kindOf(result?.response?.contentType, decoded.text);
  const kind = ['image', 'pdf', 'media'].includes(detected) || !ui.resLang || ui.resLang === 'auto' ? detected : ui.resLang;
  const pretty = useMemo(() => {
    if (tooLarge) return '';
    if (kind === 'json') {
      try {
        return JSON.stringify(JSON.parse(decoded.text), null, 2);
      } catch {
        return decoded.text;
      }
    }
    return decoded.text;
  }, [decoded.text, kind, tooLarge]);
  const filtered = useMemo(() => {
    if (!filterOpen || !jp.trim() || kind !== 'json') return null;
    try {
      const res = jsonPath(JSON.parse(decoded.text), jp);
      return { text: JSON.stringify(res.length === 1 && !/\*|\.\.|\[\?|:|,/.test(jp) ? res[0] : res, null, 2) ?? 'undefined', count: res.length };
    } catch (e) {
      return { error: e.message };
    }
  }, [filterOpen, jp, decoded.text, kind]);
  useEffect(() => {
    const onFind = () => {
      if (resTab !== 'body') setTabUi(tab.id, { resTab: 'body' });
      if (view !== 'pretty') setTabUi(tab.id, { resView: 'pretty' });
      setTimeout(() => viewRef.current && openSearchPanel(viewRef.current), 30);
    };
    window.addEventListener('dispatch:find-response', onFind);
    return () => window.removeEventListener('dispatch:find-response', onFind);
  }, [tab.id, resTab, view]);
  const blobUrl = useMemo(() => {
    if (!['image', 'pdf', 'media'].includes(kind)) return null;
    return URL.createObjectURL(new Blob([decoded.bytes], { type: result.response.contentType }));
  }, [decoded.bytes, kind]);

  if (loading)
    return (
      <div className="response empty-state">
        <div className="spinner" />
        <div>Sending request…</div>
        <button className="btn" onClick={() => cancel(tab.id)}>
          Cancel
        </button>
      </div>
    );
  if (!result)
    return (
      <div className="response">
        <Empty icon="send" title="Response">
          Enter the URL and click Send to get a response
        </Empty>
      </div>
    );
  if (result.skipped)
    return (
      <div className="response">
        <Empty icon="x" title="Request skipped">
          pm.execution.skipRequest() was called in a pre-request script
        </Empty>
      </div>
    );
  if (result.error && !result.response) return <SendError tab={tab} error={result.error} url={result.request?.url || tab.draft?.url} scriptErrors={result.scriptErrors} />;

  const r = result.response;
  const failed = result.tests.filter((t) => !t.passed).length;
  const ext = { json: 'json', html: 'html', xml: 'xml', javascript: 'js', image: (r.contentType.split('/')[1] || 'img').split(';')[0], pdf: 'pdf' }[kind] || 'txt';

  return (
    <div className="response">
      {result.scriptErrors?.length > 0 && resTab !== 'tests' && (
        <button className="script-error-banner" onClick={() => setTabUi(tab.id, { resTab: 'tests' })}>
          <Icon name="alert" size={13} /> {result.scriptErrors.length === 1 ? 'A script failed' : `${result.scriptErrors.length} script errors`}: {typeof result.scriptErrors[0] === 'string' ? result.scriptErrors[0].split('\n')[0] : `${result.scriptErrors[0].name}: ${result.scriptErrors[0].message}`}
          <span className="link-btn">Details</span>
        </button>
      )}
      <SubTabs
        value={resTab}
        onChange={(v) => setTabUi(tab.id, { resTab: v })}
        tabs={[
          { id: 'body', label: 'Body' },
          { id: 'cookies', label: 'Cookies', badge: r.cookies.length || null },
          { id: 'headers', label: 'Headers', badge: r.headers.length },
          { id: 'tests', label: 'Test Results', badge: result.tests.length ? `${result.tests.length - failed}/${result.tests.length}` : result.scriptErrors?.length ? '!' : null, badgeClass: failed || result.scriptErrors?.length ? 'bad' : 'good' },
          { id: 'timeline', label: 'Timeline' },
          result.visualizer && { id: 'visualize', label: 'Visualize' },
        ]}
        right={
          <div className="resp-meta">
            <HoverCard
              card={
                <div className="hc-body">
                  <div className={'hc-title ' + statusClass(r.status)}>
                    {r.status} {r.statusText}
                  </div>
                  <div className="hint">{STATUS_TEXT[Math.floor(r.status / 100)]}</div>
                </div>
              }
            >
              <span className="meta-label">Status:</span> <span className={'status ' + statusClass(r.status)}>{r.status} {r.statusText}</span>
            </HoverCard>
            <HoverCard card={<TimingCard r={r} />}>
              <span className="meta-label">Time:</span> <span className="meta-val">{fmtMs(r.time)}</span>
            </HoverCard>
            <HoverCard
              card={
                <div className="hc-body">
                  <div className="hc-row">
                    <span>Response size</span>
                    <b>{fmtBytes(r.size.body + r.size.headers)}</b>
                  </div>
                  <div className="hc-row sub">
                    <span>Headers</span>
                    <span>{fmtBytes(r.size.headers)}</span>
                  </div>
                  <div className="hc-row sub">
                    <span>Body</span>
                    <span>{fmtBytes(r.size.body)}</span>
                  </div>
                  {r.size.decoded !== r.size.body && (
                    <div className="hc-row sub">
                      <span>Uncompressed</span>
                      <span>{fmtBytes(r.size.decoded)}</span>
                    </div>
                  )}
                </div>
              }
            >
              <span className="meta-label">Size:</span> <span className="meta-val">{fmtBytes(r.size.body + r.size.headers)}</span>
            </HoverCard>
            <span className="meta-sep" />
            <ResponseHistoryButton tab={tab} />
            <IconButton icon="save" title="Save as example" onClick={() => saveExample(tab.id)} />
            <IconButton icon="download" title="Save response to file" onClick={() => downloadBlob(`response.${ext}`, new Blob([decoded.bytes], { type: r.contentType }))} />
          </div>
        }
      />
      {tab.viewing && (
        <div className="viewing-banner">
          Viewing a past response from {new Date(tab.viewing.savedAt).toLocaleString()}
          <button className="link-btn" onClick={() => useStore.getState().setTab(tab.id, { viewing: null })}>
            Back to latest
          </button>
        </div>
      )}
      {r.truncated && <div className="viewing-banner warn">Stored copy of this response was truncated to 2 MB.</div>}
      <div className="response-body">
        {resTab === 'body' && (
          <div className="resp-body-wrap">
            <div className="resp-toolbar">
              <SubTabs
                className="small pills"
                value={view}
                onChange={(v) => setTabUi(tab.id, { resView: v })}
                tabs={[{ id: 'pretty', label: 'Pretty' }, { id: 'raw', label: 'Raw' }, { id: 'preview', label: 'Preview' }]}
              />
              {view !== 'preview' && !['image', 'pdf', 'media'].includes(detected) && (
                <Select
                  variant="ghost"
                  className="lang-dd"
                  value={ui.resLang || 'auto'}
                  onChange={(v) => setTabUi(tab.id, { resLang: v })}
                  renderLabel={(o) => (ui.resLang && ui.resLang !== 'auto' ? o?.label : `${detected.toUpperCase()}`)}
                  options={[{ value: 'auto', label: 'Auto' }, { value: 'json', label: 'JSON' }, { value: 'xml', label: 'XML' }, { value: 'html', label: 'HTML' }, { value: 'javascript', label: 'JavaScript' }, { value: 'text', label: 'Text' }]}
                />
              )}
              <div className="spacer" />
              {view === 'pretty' && !blobUrl && (
                <IconButton
                  icon="search"
                  title="Search in response (Ctrl+F)"
                  onClick={() => viewRef.current && openSearchPanel(viewRef.current)}
                />
              )}
              {kind === 'json' && view === 'pretty' && <IconButton icon="filter" title="Filter with JSONPath" active={filterOpen} onClick={() => setFilterOpen(!filterOpen)} />}
              <IconButton icon="wrap" title="Toggle line wrap" active={wrap} onClick={() => setWrap(!wrap)} />
              <IconButton
                icon="copy"
                title="Copy response body"
                onClick={() => {
                  navigator.clipboard.writeText(view === 'pretty' ? pretty : decoded.text);
                  toast('Copied');
                }}
              />
            </div>
            {filterOpen && kind === 'json' && view === 'pretty' && (
              <div className="jp-bar">
                <span className="jp-label">JSONPath</span>
                <input className="input jp-input mono" autoFocus placeholder="$.items[*].name   ·   $..id   ·   $.items[?(@.price > 10)]" value={jp} onChange={(e) => setJp(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setFilterOpen(false)} />
                {filtered?.error ? <span className="bad small">{filtered.error}</span> : filtered ? <span className="hint small">{filtered.count} match{filtered.count === 1 ? '' : 'es'}</span> : null}
              </div>
            )}
            <div className="resp-content">
              {tooLarge && !['image', 'pdf', 'media'].includes(kind) ? (
                <div className="large-body">
                  <Icon name="file" size={22} />
                  <div className="err-title">Response is {fmtBytes(decoded.bytes.length)}</div>
                  <p className="hint">Bodies larger than {fmtBytes(LARGE_BODY)} are not displayed automatically because rendering them can make Dispatch unresponsive. Tests, JSONPath and scripts still see the full body.</p>
                  <div className="row gap center-row">
                    <button className="btn btn-sm" onClick={() => downloadBlob(`response.${ext}`, new Blob([decoded.bytes], { type: r.contentType }))}>
                      Save response to file
                    </button>
                    <button className="btn btn-sm btn-secondary" onClick={() => setForceShow(result?.id || result?.savedId)}>
                      Show anyway
                    </button>
                  </div>
                </div>
              ) : null}
              {!tooLarge && view === 'pretty' && (blobUrl ? <MediaPreview kind={kind} url={blobUrl} /> : <CodeEditor value={filtered && !filtered.error ? filtered.text : pretty} readOnly lang={['json', 'html', 'xml', 'javascript'].includes(kind) ? kind : 'text'} wrap={wrap} onCreateEditor={(v) => (viewRef.current = v)} />)}
              {!tooLarge && view === 'raw' && <textarea className="raw-text" readOnly value={decoded.text} wrap={wrap ? 'soft' : 'off'} />}
              {!tooLarge && view === 'preview' &&
                (blobUrl ? <MediaPreview kind={kind} url={blobUrl} /> : <iframe className="preview-frame" sandbox="" title="Response preview" srcDoc={kind === 'html' ? decoded.text : `<pre style="white-space:pre-wrap;font:12px monospace">${decoded.text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`} />)}
            </div>
          </div>
        )}
        {resTab === 'headers' && (
          <table className="data-table">
            <thead>
              <tr>
                <th>Key</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              {r.headers.map(([k, v], i) => (
                <tr key={i}>
                  <td className="mono">{k}</td>
                  <td className="mono wrap">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {resTab === 'cookies' &&
          (r.cookies.length ? (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Value</th>
                  <th>Domain</th>
                  <th>Path</th>
                  <th>Expires</th>
                  <th>HttpOnly</th>
                  <th>Secure</th>
                </tr>
              </thead>
              <tbody>
                {r.cookies.map((c, i) => (
                  <tr key={i}>
                    <td className="mono">{c.name}</td>
                    <td className="mono wrap">{c.value}</td>
                    <td>{c.domain || ''}</td>
                    <td>{c.path || ''}</td>
                    <td>{c.expires || (c['max-age'] ? `max-age ${c['max-age']}` : 'Session')}</td>
                    <td>{c.httponly ? 'true' : 'false'}</td>
                    <td>{c.secure ? 'true' : 'false'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="hint center">No cookies received from the server</div>
          ))}
        {resTab === 'tests' && <Tests tests={result.tests} scriptErrors={result.scriptErrors} tabId={tab.id} />}
        {resTab === 'timeline' && <Timeline result={result} />}
        {resTab === 'visualize' && result.visualizer && <iframe className="preview-frame visualizer" sandbox="allow-scripts" title="Visualizer" srcDoc={result.visualizer} />}
      </div>
    </div>
  );
}

function MediaPreview({ kind, url }) {
  if (kind === 'image') return <div className="media-preview"><img src={url} alt="Response" /></div>;
  if (kind === 'pdf') return <iframe className="preview-frame" title="PDF" src={url} />;
  return (
    <div className="media-preview">
      <video src={url} controls />
    </div>
  );
}

// ---------------- "Could not send request" (Postman-style, with cause-specific help) ----------------
const CERT_CODES = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME|ERR_TLS/i;
function errorHelp(error, url) {
  const code = error.code || '';
  let host = '';
  try {
    host = new URL(/^\w+:\/\//.test(url) ? url : 'http://' + url).host;
  } catch {}
  if (code === 'ECONNREFUSED') return { title: 'Connection refused', tips: [`Nothing is accepting connections at ${host || 'the target'}. Check that the server is running and the port is right.`] };
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { title: 'Host not found', tips: [`The host name ${host ? '"' + host.split(':')[0] + '" ' : ''}could not be resolved. Check for typos, your network, or a variable that resolves to the wrong value.`] };
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return { title: 'Request timed out', tips: ['The server did not respond in time. Increase the timeout in the request Settings or in Settings → General.'] };
  if (code === 'ECONNRESET' || code === 'EPIPE') return { title: 'Connection reset', tips: ['The server closed the connection. It may have crashed, rejected the request size, or expect HTTPS instead of HTTP (or the reverse).'] };
  if (code === 'DISPATCH_OFFLINE') return { title: `${NAME} is not responding`, tips: [`The request was not sent: this window lost its connection to the ${NAME} app (it was closed, restarted or crashed). Start ${NAME} again, then reload this window (Ctrl+R).`] };
  if (code === 'DISPATCH_SESSION') return { title: 'Session expired', tips: [`${NAME} was restarted, so this window's session is no longer valid. Open ${NAME} again from its app window or start command.`] };
  if (code === 'ECANCELLED') return { title: 'Request cancelled', tips: [] };
  if (code === 'PRE_REQUEST_SCRIPT_ERROR') return { title: 'Pre-request script error', tips: ['Fix the script and send again. Errors are also listed in the Console.'] };
  if (code === 'UNRESOLVED_VARIABLE') return { title: 'Unresolved variable', tips: ['Select an environment that defines it, or add it to the collection variables or globals.'] };
  if (CERT_CODES.test(code) || CERT_CODES.test(error.message)) return { title: 'SSL error', cert: true, tips: ['The server certificate could not be verified (self-signed, expired or issued for another host). Add the CA in Settings → Certificates, or turn off SSL verification for this request.'] };
  return { title: 'Could not send request', tips: ['Check the URL, host and port, and the proxy configuration in Settings.'] };
}

function SendError({ tab, error, url, scriptErrors }) {
  const help = errorHelp(error, url || '');
  const s = useStore.getState();
  return (
    <div className="response">
      <div className="response-error" role="alert">
        <Icon name="alert" size={22} />
        <div className="err-title">Could not send request</div>
        <div className="err-detail">
          {help.title !== 'Could not send request' && <b>{help.title}</b>}
          {error.message !== help.title && <span className="mono">{error.message}</span>}
        </div>
        {help.tips.map((t, i) => (
          <p key={i} className="hint">
            {t}
          </p>
        ))}
        <ScriptErrors errors={scriptErrors} tabId={tab.id} compact />
        <div className="row gap center-row">
          {help.cert && tab.kind === 'request' && (
            <button
              className="btn btn-sm"
              onClick={() => {
                s.updateDraft(tab.id, (d) => void (d.settings = { ...d.settings, verifySSL: false }));
                s.send(tab.id);
              }}
            >
              Disable SSL verification and resend
            </button>
          )}
          {error.code !== 'ECANCELLED' && (
            <button className="btn btn-sm btn-secondary" onClick={() => s.send(tab.id)}>
              Retry
            </button>
          )}
          <button className="btn btn-sm btn-ghost" onClick={() => s.toggleConsole(true)}>
            View in Console
          </button>
        </div>
      </div>
    </div>
  );
}
