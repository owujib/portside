// Connection requests: a plain WebSocket, Socket.IO, MQTT or gRPC. The server holds the real connection
// (see server/ws-relay.js and server/protocols/), the app talks to it over /api/ws-relay.
import React, { useState, useSyncExternalStore } from 'react';
import { uid, PROTOCOLS, protocolOf, newWsRequest } from '@shared/model.js';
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

function connect(tabId, opts) {
  disconnect(tabId);
  const relay = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws-relay`);
  setConn(tabId, { status: 'connecting', socket: relay, services: null, calling: false, protocol: opts.protocol, subscribed: [] });
  relay.onopen = () => relay.send(JSON.stringify({ type: 'connect', ...opts }));
  relay.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'open') {
      setConn(tabId, { status: 'open' });
      pushLog(tabId, { kind: 'info', text: `Connected to ${m.url}${m.protocol ? ` (${m.protocol})` : ''} in ${m.time} ms` });
    } else if (m.type === 'handshake') {
      pushLog(tabId, { kind: 'info', text: `Handshake ${m.status}`, detail: (m.headers || []).reduce((s, v, i, a) => (i % 2 ? s : s + `${v}: ${a[i + 1]}\n`), '') });
    } else if (m.type === 'message') pushLog(tabId, { kind: m.direction, text: m.data, binary: m.binary, size: m.size, meta: m.meta });
    else if (m.type === 'services') setConn(tabId, { services: m.services, servicesSource: m.source, protoText: m.protoText });
    else if (m.type === 'call-end') {
      setConn(tabId, { calling: false });
      pushLog(tabId, { kind: m.ok ? 'info' : 'error', text: m.text, detail: Object.entries(m.trailers || {}).map(([k, v]) => `${k}: ${v}`).join('\n') });
    } else if (m.type === 'info') {
      const c = getConn(tabId);
      if (m.meta?.subscribed) setConn(tabId, { subscribed: [...new Set([...c.subscribed, m.meta.subscribed])] });
      if (m.meta?.unsubscribed) setConn(tabId, { subscribed: c.subscribed.filter((t) => t !== m.meta.unsubscribed) });
      pushLog(tabId, { kind: 'info', text: m.text, detail: m.detail });
    } else if (m.type === 'close') {
      setConn(tabId, { status: 'closed', calling: false });
      pushLog(tabId, { kind: 'info', text: `Disconnected${m.code ? ` (code ${m.code}${m.reason ? ', ' + m.reason : ''})` : m.reason ? `: ${m.reason}` : ''}` });
    } else if (m.type === 'error') pushLog(tabId, { kind: 'error', text: m.message });
  };
  relay.onclose = () => {
    if (getConn(tabId).status !== 'closed') setConn(tabId, { status: 'closed', calling: false });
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
const control = (tabId, msg) => {
  const c = getConn(tabId);
  if (c.socket?.readyState === WebSocket.OPEN) c.socket.send(JSON.stringify(msg));
};

const resolveRows = (vars, rows) => (rows || []).filter((h) => h.enabled !== false && h.key).map((h) => ({ key: vars.resolve(h.key), value: vars.resolve(h.value) }));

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
  const protocol = protocolOf(draft);
  const P = PROTOCOLS[protocol];
  const ui = tab.ui || {};
  const update = (fn) => updateDraft(tab.id, fn);
  const msgIdx = Math.min(ui.msgIdx || 0, draft.messages.length - 1);
  const msg = draft.messages[msgIdx];
  const [format, setFormat] = useState(protocol === 'grpc' ? 'json' : 'text');
  const sio = draft.socketio || {};
  const mq = draft.mqtt || {};
  const g = draft.grpc || {};
  const setPart = (part, patch) => update((d) => void (d[part] = { ...(d[part] || {}), ...patch }));

  const switchProtocol = (p) => {
    if (p === protocol) return;
    disconnect(tab.id);
    setConn(tab.id, { log: [], services: null });
    const defaults = newWsRequest({ protocol: p });
    update((d) => {
      d.protocol = p;
      for (const k of ['socketio', 'mqtt', 'grpc']) if (defaults[k] && !d[k]) d[k] = defaults[k];
      if (/^New (WebSocket|Socket\.IO|MQTT|gRPC)/.test(d.name)) d.name = defaults.name;
    });
    setFormat(p === 'grpc' ? 'json' : 'text');
    setTabUi(tab.id, { reqTab: 'message' });
  };

  const doConnect = () => {
    const base = { protocol, url: vars.resolve(draft.url), headers: resolveRows(vars, draft.headers), verifySSL: draft.settings?.verifySSL !== false };
    if (protocol === 'websocket') return connect(tab.id, { ...base, protocols: vars.resolve(draft.protocols || '') });
    if (protocol === 'socketio') return connect(tab.id, { ...base, socketio: { path: sio.path, version: Number(sio.version) || 4, auth: vars.resolve(sio.auth || '') } });
    if (protocol === 'mqtt')
      return connect(tab.id, {
        ...base,
        mqtt: {
          clientId: vars.resolve(mq.clientId || ''),
          username: vars.resolve(mq.username || ''),
          password: vars.resolve(mq.password || ''),
          keepalive: Number(mq.keepalive ?? 60),
          clean: mq.clean !== false,
          will: mq.willTopic ? { topic: vars.resolve(mq.willTopic), message: vars.resolve(mq.willMessage || ''), qos: Number(mq.willQos) || 0, retain: !!mq.willRetain } : undefined,
          subscriptions: (mq.subscriptions || []).filter((s) => s.topic).map((s) => ({ topic: vars.resolve(s.topic), qos: Number(s.qos) || 0, enabled: s.enabled !== false })),
        },
      });
    connect(tab.id, { ...base, grpc: { reflection: g.reflection !== false || !String(g.proto || '').trim(), proto: g.proto || '' } });
  };

  const text = () => (format === 'base64' ? msg.text : vars.resolve(msg.text));
  const sendMsg = () => {
    const c = getConn(tab.id);
    if (c.status !== 'open') return;
    if (protocol === 'websocket') return c.socket.send(JSON.stringify({ type: 'send', data: text(), binary: format === 'base64' }));
    if (protocol === 'socketio') return control(tab.id, { type: 'send', event: vars.resolve(msg.event || 'message'), data: text(), ack: !!msg.ack, spread: !!msg.spread });
    if (protocol === 'mqtt') return control(tab.id, { type: 'send', topic: vars.resolve(msg.topic || ''), data: text(), qos: Number(msg.qos) || 0, retain: !!msg.retain, binary: format === 'base64' });
    // gRPC: a new call, or the next message of a client stream that's open
    const streaming = c.calling && currentMethod?.clientStreaming;
    if (!streaming) setConn(tab.id, { calling: true });
    control(tab.id, streaming ? { type: 'send', data: text() } : { type: 'invoke', method: g.method, data: text(), metadata: [], deadline: Number(g.deadline) || 0 });
  };
  const open = conn.status === 'open';
  const methods = (conn.services || []).flatMap((s) => s.methods.map((m) => ({ ...m, service: s.name })));
  const currentMethod = methods.find((m) => m.path === g.method);
  const shown = conn.log.filter((l) => !filter || `${l.text} ${l.meta?.topic || ''} ${l.meta?.event || ''}`.toLowerCase().includes(filter.toLowerCase()));

  const tabs = [{ id: 'message', label: 'Message' }];
  if (protocol === 'mqtt') tabs.push({ id: 'subscriptions', label: 'Subscriptions', badge: (mq.subscriptions || []).filter((s) => s.topic && s.enabled !== false).length || null }, { id: 'connection', label: 'Connection' });
  if (protocol === 'grpc') tabs.push({ id: 'definition', label: 'Service definition' });
  if (protocol !== 'mqtt' || /^wss?:/i.test(draft.url)) tabs.push({ id: 'headers', label: protocol === 'grpc' ? 'Metadata' : 'Headers', badge: draft.headers.filter((h) => h.enabled !== false && h.key).length || null });
  tabs.push({ id: 'settings', label: 'Settings' });
  const reqTab = tabs.some((t) => t.id === ui.reqTab) ? ui.reqTab : 'message';

  const sendLabel = protocol === 'grpc' ? (conn.calling && currentMethod?.clientStreaming ? 'Send' : 'Invoke') : protocol === 'mqtt' ? 'Publish' : 'Send';
  const canSend = open && (protocol !== 'grpc' || (currentMethod && (!conn.calling || currentMethod.clientStreaming)));

  return (
    <VarContext.Provider value={{ collectionId: tab.collectionId }}>
      <div className="request-editor">
        <div className="request-main">
          <Breadcrumb tab={tab} chain={chain} onRename={(name) => update((d) => void (d.name = name))} right={<button className="btn btn-sm" onClick={() => saveTab(tab.id)}>Save</button>} />
          <div className="url-bar">
            <div className="url-group">
              <Select
                className={`method-dd protocol-dd conn-${conn.status}`}
                variant="ghost"
                value={protocol}
                menuWidth={150}
                onChange={switchProtocol}
                options={Object.entries(PROTOCOLS).map(([value, p]) => ({ value, label: p.label, color: 'var(--m-ws)' }))}
                title="Protocol"
              />
              <div className="url-divider" />
              <VarInput className="url-input" value={draft.url} placeholder={`Enter URL, e.g. ${P.placeholder}`} onChange={(v) => update((d) => void (d.url = v))} onKeyDown={(e) => e.key === 'Enter' && !open && doConnect()} />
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
          {protocol === 'grpc' && (
            <div className="grpc-method-bar">
              <span className="hint">Method</span>
              {methods.length ? (
                <Select
                  value={g.method || ''}
                  searchable
                  menuWidth={360}
                  onChange={(v) => {
                    const m = methods.find((x) => x.path === v);
                    setPart('grpc', { method: v });
                    // an empty message: start from the method's request shape
                    if (m && !String(msg?.text || '').trim()) update((d) => void (d.messages[msgIdx].text = m.template));
                  }}
                  options={methods.map((m) => ({ value: m.path, label: `${m.service.split('.').pop()} / ${m.name}${m.clientStreaming || m.serverStreaming ? `  (${m.clientStreaming && m.serverStreaming ? 'bidi' : m.clientStreaming ? 'client' : 'server'} stream)` : ''}` }))}
                  placeholder="Select a method"
                />
              ) : (
                <input className="input" placeholder={open || conn.status === 'connecting' ? 'Loading methods…' : 'Connect to load the methods (package.Service/Method)'} value={g.method || ''} onChange={(e) => setPart('grpc', { method: e.target.value })} />
              )}
              {currentMethod && (
                <>
                  <span className="hint mono">
                    {currentMethod.input.split('.').pop()} → {currentMethod.output.split('.').pop()}
                  </span>
                  {(
                    <button className="link-btn" onClick={() => update((d) => void (d.messages[msgIdx].text = currentMethod.template))} title="Replace the message with every field of the request type">
                      Use example message
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          <div className="req-resp" style={{ gridTemplateRows: 'minmax(160px, 0.45fr) 6px minmax(160px, 0.55fr)' }}>
            <div className="req-tabs">
              <SubTabs value={reqTab} onChange={(v) => setTabUi(tab.id, { reqTab: v })} tabs={tabs} />
              <div className="req-tab-body">
                {reqTab === 'message' && (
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
                      <button
                        className="link-btn"
                        onClick={() =>
                          update((d) => void d.messages.push({ id: uid(), name: `Message ${d.messages.length + 1}`, text: '', ...(protocol === 'socketio' && { event: msg?.event || 'message' }), ...(protocol === 'mqtt' && { topic: msg?.topic || '', qos: msg?.qos || 0 }) }))
                        }
                      >
                        + New message
                      </button>
                    </div>
                    <div className="ws-msg-editor">
                      {protocol === 'socketio' && (
                        <div className="ws-msg-fields">
                          <label>
                            Event
                            <VarInput className="input" value={msg?.event ?? 'message'} onChange={(v) => update((d) => void (d.messages[msgIdx].event = v))} placeholder="message" />
                          </label>
                          <Toggle checked={!!msg?.spread} onChange={(v) => update((d) => void (d.messages[msgIdx].spread = v))} label="A JSON list is the list of arguments" />
                          <Toggle checked={!!msg?.ack} onChange={(v) => update((d) => void (d.messages[msgIdx].ack = v))} label="Ask for an acknowledgement" />
                        </div>
                      )}
                      {protocol === 'mqtt' && (
                        <div className="ws-msg-fields">
                          <label>
                            Topic
                            <VarInput className="input" value={msg?.topic || ''} onChange={(v) => update((d) => void (d.messages[msgIdx].topic = v))} placeholder="sensors/kitchen/temperature" />
                          </label>
                          <label>
                            QoS
                            <Select value={Number(msg?.qos) || 0} onChange={(v) => update((d) => void (d.messages[msgIdx].qos = v))} options={[0, 1, 2].map((q) => ({ value: q, label: String(q) }))} />
                          </label>
                          <Toggle checked={!!msg?.retain} onChange={(v) => update((d) => void (d.messages[msgIdx].retain = v))} label="Retain" />
                        </div>
                      )}
                      <CodeEditor value={msg?.text} onChange={(v) => update((d) => void (d.messages[msgIdx].text = v))} lang={format === 'json' ? 'json' : 'text'} />
                      <div className="ws-send-row">
                        {protocol !== 'grpc' && protocol !== 'socketio' && (
                          <Select value={format} onChange={setFormat} options={[{ value: 'text', label: 'Text' }, { value: 'json', label: 'JSON' }, { value: 'base64', label: 'Binary (Base64)' }]} />
                        )}
                        {protocol === 'socketio' && <Select value={format} onChange={setFormat} options={[{ value: 'text', label: 'Text' }, { value: 'json', label: 'JSON' }]} />}
                        {protocol === 'grpc' && <span className="hint">The message as JSON{currentMethod ? `, a ${currentMethod.input}` : ''}</span>}
                        <div className="spacer" />
                        {protocol === 'grpc' && conn.calling && (
                          <>
                            {currentMethod?.clientStreaming && (
                              <button className="btn btn-sm" onClick={() => control(tab.id, { type: 'end' })}>
                                End stream
                              </button>
                            )}
                            <button className="btn btn-sm" onClick={() => control(tab.id, { type: 'cancel' })}>
                              Cancel call
                            </button>
                          </>
                        )}
                        <button className="btn btn-primary" disabled={!canSend} onClick={sendMsg}>
                          {sendLabel}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
                {reqTab === 'subscriptions' && (
                  <div className="settings-list">
                    <p className="hint">Subscribed to when you connect. While connected, subscribe and unsubscribe right away. + matches one level, # every level below.</p>
                    {(mq.subscriptions || []).map((s, i) => {
                      const on = conn.subscribed?.includes(vars.resolve(s.topic));
                      const setSub = (patch) => update((d) => void Object.assign(d.mqtt.subscriptions[i], patch));
                      return (
                        <div className="mqtt-sub" key={s.id}>
                          <Toggle checked={s.enabled !== false} onChange={(v) => setSub({ enabled: v })} />
                          <VarInput className="input" value={s.topic} onChange={(v) => setSub({ topic: v })} placeholder="topic/#" />
                          <Select value={Number(s.qos) || 0} onChange={(v) => setSub({ qos: v })} options={[0, 1, 2].map((q) => ({ value: q, label: `QoS ${q}` }))} />
                          {open && (
                            <button className="btn btn-sm" disabled={!s.topic} onClick={() => control(tab.id, on ? { type: 'unsubscribe', topic: vars.resolve(s.topic) } : { type: 'subscribe', topic: vars.resolve(s.topic), qos: Number(s.qos) || 0 })}>
                              {on ? 'Unsubscribe' : 'Subscribe'}
                            </button>
                          )}
                          <IconButton icon="x" title="Remove" onClick={() => update((d) => void d.mqtt.subscriptions.splice(i, 1))} />
                        </div>
                      );
                    })}
                    <button className="link-btn" onClick={() => update((d) => void (d.mqtt = { ...(d.mqtt || {}), subscriptions: [...(d.mqtt?.subscriptions || []), { id: uid(), topic: '', qos: 0, enabled: true }] }))}>
                      + Add subscription
                    </button>
                  </div>
                )}
                {reqTab === 'connection' && (
                  <div className="settings-list">
                    <Field title="Client ID" hint="Empty: a random one for each connection">
                      <VarInput className="input" value={mq.clientId || ''} onChange={(v) => setPart('mqtt', { clientId: v })} />
                    </Field>
                    <Field title="User name">
                      <VarInput className="input" value={mq.username || ''} onChange={(v) => setPart('mqtt', { username: v })} />
                    </Field>
                    <Field title="Password" hint="Use a {{variable}} to keep it out of the collection">
                      <VarInput className="input" value={mq.password || ''} onChange={(v) => setPart('mqtt', { password: v })} />
                    </Field>
                    <Field title="Keep alive" hint="Seconds between pings; 0 turns them off">
                      <input className="input" type="number" min="0" value={mq.keepalive ?? 60} onChange={(e) => setPart('mqtt', { keepalive: Number(e.target.value) })} />
                    </Field>
                    <Field title="Clean session" hint="Off: the broker keeps your subscriptions and queued messages between connections">
                      <Toggle checked={mq.clean !== false} onChange={(v) => setPart('mqtt', { clean: v })} />
                    </Field>
                    <Field title="Last will topic" hint="Published by the broker if this client drops without disconnecting">
                      <VarInput className="input" value={mq.willTopic || ''} onChange={(v) => setPart('mqtt', { willTopic: v })} />
                    </Field>
                    {mq.willTopic && (
                      <Field title="Last will message">
                        <VarInput className="input" value={mq.willMessage || ''} onChange={(v) => setPart('mqtt', { willMessage: v })} />
                      </Field>
                    )}
                  </div>
                )}
                {reqTab === 'definition' && (
                  <div className="settings-list grpc-definition">
                    <Field title="Use server reflection" hint="Ask the server for its services. Off, or when the server doesn't support it: the .proto below.">
                      <Toggle checked={g.reflection !== false} onChange={(v) => setPart('grpc', { reflection: v })} />
                    </Field>
                    <div className="setting-title">.proto</div>
                    <div className="hint">
                      Paste the service's .proto file; to use several files, paste them one after another. The google/protobuf well-known types are built in.
                      {conn.protoText && !String(g.proto || '').trim() && (
                        <>
                          {' '}
                          <button className="link-btn" onClick={() => setPart('grpc', { proto: conn.protoText })}>
                            Save the definition from reflection here
                          </button>
                        </>
                      )}
                    </div>
                    <CodeEditor value={g.proto || ''} onChange={(v) => setPart('grpc', { proto: v })} lang="text" />
                  </div>
                )}
                {reqTab === 'headers' && <KeyValueEditor rows={draft.headers} onChange={(rows) => update((d) => void (d.headers = rows))} />}
                {reqTab === 'settings' && (
                  <div className="settings-list">
                    {protocol === 'websocket' && (
                      <Field title="Subprotocols" hint="Comma separated, sent as Sec-WebSocket-Protocol">
                        <input className="input" value={draft.protocols || ''} onChange={(e) => update((d) => void (d.protocols = e.target.value))} />
                      </Field>
                    )}
                    {protocol === 'socketio' && (
                      <>
                        <Field title="Path" hint="Where the server listens, /socket.io/ unless it was changed">
                          <input className="input" value={sio.path ?? '/socket.io/'} onChange={(e) => setPart('socketio', { path: e.target.value })} />
                        </Field>
                        <Field title="Server version">
                          <Select value={Number(sio.version) || 4} onChange={(v) => setPart('socketio', { version: v })} options={[{ value: 4, label: 'Socket.IO 3 and 4' }, { value: 2, label: 'Socket.IO 2' }]} />
                        </Field>
                        <Field title="Auth" hint="Sent when connecting (socket.handshake.auth), as JSON: {&quot;token&quot;: &quot;{{token}}&quot;}">
                          <VarInput className="input" value={sio.auth || ''} onChange={(v) => setPart('socketio', { auth: v })} />
                        </Field>
                      </>
                    )}
                    {protocol === 'grpc' && (
                      <Field title="Deadline" hint="Milliseconds a call may take; 0 for no deadline">
                        <input className="input" type="number" min="0" value={g.deadline || 0} onChange={(e) => setPart('grpc', { deadline: Number(e.target.value) })} />
                      </Field>
                    )}
                    <Field title="Enable SSL certificate verification" hint={protocol === 'grpc' ? 'For grpcs:// servers' : protocol === 'mqtt' ? 'For mqtts:// and wss:// brokers' : ''}>
                      <Toggle checked={draft.settings?.verifySSL !== false} onChange={(v) => update((d) => void (d.settings = { ...d.settings, verifySSL: v }))} />
                    </Field>
                  </div>
                )}
              </div>
            </div>
            <div className="splitter splitter-row static" />
            <div className="response">
              <div className="subtabs">
                <span className="subtab active">{protocol === 'grpc' ? 'Response' : 'Messages'}</span>
                <span className={`ws-badge ${conn.status}`}>{conn.calling ? 'calling' : conn.status}</span>
                <div className="spacer" />
                <input className="input small" placeholder="Search" value={filter} onChange={(e) => setFilter(e.target.value)} />
                <IconButton icon="trash" title="Clear messages" onClick={() => setConn(tab.id, { log: [] })} />
              </div>
              <div className="ws-log">
                {shown.length === 0 && <div className="hint center">{protocol === 'grpc' ? 'Connect, pick a method and invoke it: the messages and the call status appear here' : 'Messages sent and received will appear here'}</div>}
                {[...shown].reverse().map((l) => (
                  <div key={l.id} className={`ws-log-row ${l.kind}`} onClick={() => setExpanded({ ...expanded, [l.id]: !expanded[l.id] })}>
                    <span className="ws-dir">{l.kind === 'in' ? '↓' : l.kind === 'out' ? '↑' : l.kind === 'error' ? '!' : 'i'}</span>
                    <span className={`ws-text ${expanded[l.id] ? 'full' : ''}`}>
                      {l.meta?.topic && <span className="ws-chip">{l.meta.topic}</span>}
                      {l.meta?.event && <span className="ws-chip">{l.meta.event}</span>}
                      {l.meta?.qos ? <span className="ws-chip dim">QoS {l.meta.qos}</span> : null}
                      {l.meta?.retain && <span className="ws-chip dim">retained</span>}
                      {expanded[l.id] ? pretty(l.text) : String(l.text).slice(0, 300)}
                    </span>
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

function Field({ title, hint, children }) {
  return (
    <div className="setting">
      <div>
        <div className="setting-title">{title}</div>
        {hint && <div className="hint">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

function pretty(t) {
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return t;
  }
}
