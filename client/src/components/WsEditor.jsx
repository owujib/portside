import React, { useState, useSyncExternalStore } from 'react';
import { uid } from '@shared/model.js';
import { useStore } from '../store.js';
import VarInput, { VarContext, useVars } from './VarInput.jsx';
import KeyValueEditor from './KeyValueEditor.jsx';
import CodeEditor from './CodeEditor.jsx';
import { Breadcrumb, useChain } from './RequestEditor.jsx';
import { SubTabs, Toggle, IconButton, Select } from './ui.jsx';

// Connections live outside React so they survive tab switches.
const conns = new Map();
const listeners = new Set();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l) => (listeners.add(l), () => listeners.delete(l));
const getConn = (id) => conns.get(id) || EMPTY;
const EMPTY = { status: 'idle', log: [] };

function setConn(id, patch) {
  conns.set(id, { ...getConn(id), ...patch });
  emit();
}
function pushLog(id, entry) {
  const c = getConn(id);
  setConn(id, { log: [...c.log, { id: uid(), ts: Date.now(), ...entry }].slice(-2000) });
}

function connect(tabId, { url, headers, protocols, verifySSL }) {
  disconnect(tabId);
  const relay = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws-relay`);
  setConn(tabId, { status: 'connecting', socket: relay });
  relay.onopen = () => relay.send(JSON.stringify({ type: 'connect', url, headers, protocols, verifySSL }));
  relay.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'open') {
      setConn(tabId, { status: 'open' });
      pushLog(tabId, { kind: 'info', text: `Connected to ${m.url}${m.protocol ? ` (protocol ${m.protocol})` : ''} in ${m.time} ms` });
    } else if (m.type === 'handshake') {
      pushLog(tabId, { kind: 'info', text: `Handshake ${m.status}`, detail: (m.headers || []).reduce((s, v, i, a) => (i % 2 ? s : s + `${v}: ${a[i + 1]}\n`), '') });
    } else if (m.type === 'message') pushLog(tabId, { kind: m.direction, text: m.data, binary: m.binary, size: m.size });
    else if (m.type === 'close') {
      setConn(tabId, { status: 'closed' });
      pushLog(tabId, { kind: 'info', text: `Disconnected (code ${m.code}${m.reason ? ', ' + m.reason : ''})` });
    } else if (m.type === 'error') pushLog(tabId, { kind: 'error', text: m.message });
  };
  relay.onclose = () => {
    if (getConn(tabId).status !== 'closed') setConn(tabId, { status: 'closed' });
  };
}
function disconnect(tabId) {
  const c = conns.get(tabId);
  if (c?.socket) {
    try {
      c.socket.send(JSON.stringify({ type: 'disconnect' }));
      c.socket.close();
    } catch {}
  }
}

export default function WsEditor({ tab }) {
  const updateDraft = useStore((s) => s.updateDraft);
  const setTabUi = useStore((s) => s.setTabUi);
  const saveTab = useStore((s) => s.saveTab);
  const chain = useChain(tab);
  const conn = useSyncExternalStore(subscribe, () => getConn(tab.id));
  const vars = useVars(tab.collectionId);
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState({});
  const draft = tab.draft;
  const ui = tab.ui || {};
  const update = (fn) => updateDraft(tab.id, fn);
  const msgIdx = Math.min(ui.msgIdx || 0, draft.messages.length - 1);
  const msg = draft.messages[msgIdx];
  const [format, setFormat] = useState('text');

  const doConnect = () =>
    connect(tab.id, {
      url: vars.resolve(draft.url),
      headers: draft.headers.filter((h) => h.enabled !== false && h.key).map((h) => ({ key: vars.resolve(h.key), value: vars.resolve(h.value) })),
      protocols: vars.resolve(draft.protocols || ''),
      verifySSL: draft.settings?.verifySSL !== false,
    });
  const sendMsg = () => {
    const c = getConn(tab.id);
    if (c.status !== 'open') return;
    c.socket.send(JSON.stringify({ type: 'send', data: format === 'base64' ? msg.text : vars.resolve(msg.text), binary: format === 'base64' }));
  };
  const open = conn.status === 'open';
  const shown = conn.log.filter((l) => !filter || String(l.text).toLowerCase().includes(filter.toLowerCase()));

  return (
    <VarContext.Provider value={{ collectionId: tab.collectionId }}>
      <div className="request-editor">
        <div className="request-main">
          <Breadcrumb tab={tab} chain={chain} onRename={(name) => update((d) => void (d.name = name))} right={<button className="btn btn-sm" onClick={() => saveTab(tab.id)}>Save</button>} />
          <div className="url-bar">
            <div className="url-group">
              <span className={`ws-status ${conn.status}`}>WebSocket</span>
              <VarInput className="url-input" value={draft.url} placeholder="Enter URL, e.g. wss://echo.example.com" onChange={(v) => update((d) => void (d.url = v))} onKeyDown={(e) => e.key === 'Enter' && !open && doConnect()} />
            </div>
            {open || conn.status === 'connecting' ? (
              <button className="btn btn-send btn-cancel" onClick={() => disconnect(tab.id)}>
                Disconnect
              </button>
            ) : (
              <button className="btn btn-send" onClick={doConnect}>
                Connect
              </button>
            )}
          </div>
          <div className="req-resp" style={{ gridTemplateRows: 'minmax(160px, 0.45fr) 6px minmax(160px, 0.55fr)' }}>
            <div className="req-tabs">
              <SubTabs
                value={ui.reqTab || 'message'}
                onChange={(v) => setTabUi(tab.id, { reqTab: v })}
                tabs={[
                  { id: 'message', label: 'Message' },
                  { id: 'headers', label: 'Headers', badge: draft.headers.filter((h) => h.enabled !== false && h.key).length || null },
                  { id: 'settings', label: 'Settings' },
                ]}
              />
              <div className="req-tab-body">
                {(ui.reqTab || 'message') === 'message' && (
                  <div className="ws-compose">
                    <div className="ws-msg-list">
                      {draft.messages.map((m, i) => (
                        <div key={m.id} className={`ws-msg-item ${i === msgIdx ? 'active' : ''}`} onClick={() => setTabUi(tab.id, { msgIdx: i })}>
                          <input className="plain" value={m.name} onChange={(e) => update((d) => void (d.messages[i].name = e.target.value))} />
                          {draft.messages.length > 1 && (
                            <IconButton
                              icon="x"
                              title="Remove"
                              onClick={(e) => {
                                e.stopPropagation();
                                update((d) => void d.messages.splice(i, 1));
                              }}
                            />
                          )}
                        </div>
                      ))}
                      <button className="link-btn" onClick={() => update((d) => void d.messages.push({ id: uid(), name: `Message ${d.messages.length + 1}`, text: '' }))}>
                        + New message
                      </button>
                    </div>
                    <div className="ws-msg-editor">
                      <CodeEditor value={msg?.text} onChange={(v) => update((d) => void (d.messages[msgIdx].text = v))} lang={format === 'json' ? 'json' : 'text'} />
                      <div className="ws-send-row">
                        <Select value={format} onChange={setFormat} options={[{ value: 'text', label: 'Text' }, { value: 'json', label: 'JSON' }, { value: 'base64', label: 'Binary (Base64)' }]} />
                        <div className="spacer" />
                        <button className="btn btn-primary" disabled={!open} onClick={sendMsg}>
                          Send
                        </button>
                      </div>
                    </div>
                  </div>
                )}
                {ui.reqTab === 'headers' && <KeyValueEditor rows={draft.headers} onChange={(rows) => update((d) => void (d.headers = rows))} />}
                {ui.reqTab === 'settings' && (
                  <div className="settings-list">
                    <div className="setting">
                      <div>
                        <div className="setting-title">Subprotocols</div>
                        <div className="hint">Comma separated, sent as Sec-WebSocket-Protocol</div>
                      </div>
                      <input className="input" value={draft.protocols || ''} onChange={(e) => update((d) => void (d.protocols = e.target.value))} />
                    </div>
                    <div className="setting">
                      <div className="setting-title">Enable SSL certificate verification</div>
                      <Toggle checked={draft.settings?.verifySSL !== false} onChange={(v) => update((d) => void (d.settings = { ...d.settings, verifySSL: v }))} />
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div className="splitter splitter-row static" />
            <div className="response">
              <div className="subtabs">
                <span className="subtab active">Messages</span>
                <span className={`ws-badge ${conn.status}`}>{conn.status}</span>
                <div className="spacer" />
                <input className="input small" placeholder="Search" value={filter} onChange={(e) => setFilter(e.target.value)} />
                <IconButton icon="trash" title="Clear messages" onClick={() => setConn(tab.id, { log: [] })} />
              </div>
              <div className="ws-log">
                {shown.length === 0 && <div className="hint center">Messages sent and received will appear here</div>}
                {[...shown].reverse().map((l) => (
                  <div key={l.id} className={`ws-log-row ${l.kind}`} onClick={() => setExpanded({ ...expanded, [l.id]: !expanded[l.id] })}>
                    <span className="ws-dir">{l.kind === 'in' ? '↓' : l.kind === 'out' ? '↑' : l.kind === 'error' ? '!' : 'i'}</span>
                    <span className={`ws-text ${expanded[l.id] ? 'full' : ''}`}>{expanded[l.id] ? pretty(l.text) : String(l.text).slice(0, 300)}</span>
                    {l.detail && expanded[l.id] && <pre className="mono small">{l.detail}</pre>}
                    <span className="ws-time">{new Date(l.ts).toLocaleTimeString()}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </VarContext.Provider>
  );
}

function pretty(t) {
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return t;
  }
}
