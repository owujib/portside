// Socket.IO, MQTT and gRPC behind the app's connection relay (see ws-relay.js): the app sends control messages,
// and gets back the same open / message / info / error / close messages as for a plain WebSocket.
import { SocketIoClient } from './socketio.js';
import { MqttClient } from './mqtt.js';
import { GrpcClient, statusName } from './grpc.js';
import { encode } from './protobuf.js';

const parseArg = (text) => {
  const t = String(text ?? '');
  if (!t.trim()) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
};
const show = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
const headersOf = (list) => Object.fromEntries((list || []).filter((h) => h.key).map((h) => [h.key, h.value]));

export function openProtocol(msg, send, store) {
  const verifySSL = msg.verifySSL !== false && store.settings.verifySSL !== false;
  const started = Date.now();
  try {
    if (msg.protocol === 'socketio') return socketIo(msg, send, verifySSL, started);
    if (msg.protocol === 'mqtt') return mqtt(msg, send, verifySSL, started);
    if (msg.protocol === 'grpc') return grpc(msg, send, verifySSL, started);
    throw new Error(`Unknown protocol ${msg.protocol}`);
  } catch (e) {
    send({ type: 'error', message: e.message });
    send({ type: 'close', code: 0, reason: '' });
    return { handle() {}, close() {} };
  }
}

function socketIo(msg, send, verifySSL, started) {
  const o = msg.socketio || {};
  const c = new SocketIoClient(msg.url, { path: o.path, eio: o.version === 2 ? 3 : 4, auth: parseArg(o.auth), headers: headersOf(msg.headers), verifySSL });
  c.on('connect', ({ sid }) => send({ type: 'open', url: msg.url, protocol: `namespace ${c.namespace}${sid ? `, sid ${sid}` : ''}`, time: Date.now() - started }));
  c.on('event', ({ event, args, id, binary }) => {
    const data = args.length === 1 ? show(args[0]) : JSON.stringify(args);
    send({ type: 'message', direction: 'in', data, size: Buffer.byteLength(data), meta: { event, ...(id !== null && { ackId: id }), ...(binary && { binary: true }) } });
    // the server asked for an acknowledgement: answer it so it isn't left waiting
    if (id !== null && o.autoAck !== false) c.ackEvent(id, []);
  });
  c.on('ack', ({ id, args, event }) => {
    const data = args.length === 1 ? show(args[0]) : JSON.stringify(args);
    send({ type: 'message', direction: 'in', data, size: Buffer.byteLength(data), meta: { event: event ? `ack of ${event}` : 'ack', ackId: id } });
  });
  c.on('error', (e) => send({ type: 'error', message: e.message }));
  c.on('disconnect', (reason) => send({ type: 'close', code: 0, reason }));
  return {
    handle(m) {
      if (m.type !== 'send') return;
      try {
        const arg = parseArg(m.data);
        const args = m.spread && Array.isArray(arg) ? arg : arg === undefined ? [] : [arg];
        c.emitEvent(m.event, args, { ack: !!m.ack });
        send({ type: 'message', direction: 'out', data: String(m.data ?? ''), size: Buffer.byteLength(String(m.data ?? '')), meta: { event: m.event, ...(m.ack && { ack: true }) } });
      } catch (e) {
        send({ type: 'error', message: e.message });
      }
    },
    close: () => c.close(),
  };
}

function mqtt(msg, send, verifySSL, started) {
  const o = msg.mqtt || {};
  const c = new MqttClient(msg.url, {
    clientId: o.clientId,
    username: o.username,
    password: o.password,
    keepalive: o.keepalive ?? 60,
    clean: o.clean !== false,
    will: o.will?.topic ? o.will : undefined,
    verifySSL,
    headers: headersOf(msg.headers),
  });
  c.on('connect', async (present) => {
    send({ type: 'open', url: msg.url, protocol: `client id ${c.clientId}${present ? ', session resumed' : ''}`, time: Date.now() - started });
    for (const s of o.subscriptions || []) if (s.topic && s.enabled !== false) sub(s.topic, s.qos);
  });
  const sub = (topic, qos = 0) =>
    c.subscribe(topic, qos).then(
      (granted) => send({ type: 'info', text: `Subscribed to ${topic} (QoS ${granted})`, meta: { subscribed: topic } }),
      (e) => send({ type: 'error', message: e.message })
    );
  c.on('message', (m) => {
    const data = m.payload.toString('utf8');
    const binary = Buffer.from(data, 'utf8').length !== m.payload.length || /[\x00-\x08\x0e-\x1f]/.test(data);
    send({ type: 'message', direction: 'in', binary, data: binary ? m.payload.toString('base64') : data, size: m.payload.length, meta: { topic: m.topic, qos: m.qos, ...(m.retain && { retain: true }) } });
  });
  c.on('error', (e) => send({ type: 'error', message: e.message }));
  c.on('close', (reason) => send({ type: 'close', code: 0, reason }));
  return {
    handle(m) {
      if (m.type === 'subscribe') return sub(m.topic, m.qos);
      if (m.type === 'unsubscribe')
        return c.unsubscribe(m.topic).then(
          () => send({ type: 'info', text: `Unsubscribed from ${m.topic}`, meta: { unsubscribed: m.topic } }),
          (e) => send({ type: 'error', message: e.message })
        );
      if (m.type !== 'send') return;
      if (!c.open) return send({ type: 'error', message: 'Not connected' });
      const payload = m.binary ? Buffer.from(String(m.data || ''), 'base64') : String(m.data ?? '');
      const meta = { topic: m.topic, qos: Number(m.qos) || 0, ...(m.retain && { retain: true }) };
      c.publish(m.topic, payload, { qos: m.qos, retain: !!m.retain }).then(
        () => send({ type: 'message', direction: 'out', binary: !!m.binary, data: String(m.data ?? ''), size: Buffer.byteLength(payload), meta }),
        (e) => send({ type: 'error', message: e.message })
      );
    },
    close: () => c.end(),
  };
}

function grpc(msg, send, verifySSL, started) {
  const o = msg.grpc || {};
  const c = new GrpcClient(msg.url, { verifySSL, metadata: msg.headers || [] });
  let call = null;
  let closed = false;
  c.session.on('close', () => !closed && ((closed = true), send({ type: 'close', code: 0, reason: 'the server closed the connection' })));
  (async () => {
    try {
      await c.connected();
      let services;
      let source;
      const proto = [].concat(o.proto || []).filter((t) => String(t).trim());
      if (proto.length && !o.reflection) {
        services = c.useProto(proto);
        source = 'the .proto';
      } else {
        try {
          services = await c.reflect();
          source = 'server reflection';
        } catch (e) {
          if (!proto.length) throw e;
          services = c.useProto(proto);
          source = 'the .proto';
        }
      }
      send({ type: 'open', url: msg.url, protocol: `${services.reduce((n, s) => n + s.methods.length, 0)} methods from ${source}`, time: Date.now() - started });
      send({ type: 'services', services, source, protoText: c.protoText || '' });
    } catch (e) {
      send({ type: 'error', message: e.message });
      closed = true;
      c.close();
      send({ type: 'close', code: 0, reason: '' });
    }
  })();
  const startCall = (m) => {
    const method = c.method(m.method);
    const t0 = Date.now();
    let count = 0;
    call = c.start(m.method, m.metadata || [], {
      onHeaders: (h) => send({ type: 'info', text: `Response headers`, detail: Object.entries(h).filter(([k]) => !k.startsWith(':')).map(([k, v]) => `${k}: ${v}`).join('\n') }),
      onMessage: (json, size) => {
        count++;
        send({ type: 'message', direction: 'in', data: JSON.stringify(json, null, 2), size, meta: { method: method.name } });
      },
      onError: (e) => send({ type: 'error', message: e.message }),
      onEnd: (st) => {
        call = null;
        const ok = st.code === 0;
        send({
          type: 'call-end',
          status: st.code,
          statusName: statusName(st.code),
          message: st.message,
          trailers: st.trailers,
          time: Date.now() - t0,
          count,
          text: `${method.name}: ${st.code} ${statusName(st.code)}${st.message ? ` · ${st.message}` : ''} · ${count} message${count === 1 ? '' : 's'} in ${Date.now() - t0} ms`,
          ok,
        });
      },
    }, { deadline: Number(m.deadline) || 0 });
  };
  // a message that isn't valid for the method fails here, with a clear error, before anything is sent
  const check = (method, data) => {
    let v = {};
    if (String(data ?? '').trim())
      try {
        v = JSON.parse(data);
      } catch (e) {
        throw new Error(`The message is not valid JSON: ${e.message}`);
      }
    encode(c.root, method.input, v);
  };
  const write = (data) => {
    call.write(String(data ?? '').trim() ? data : '{}');
    const text = String(data ?? '') || '{}';
    send({ type: 'message', direction: 'out', data: text, size: Buffer.byteLength(text), meta: { method: call.method.name } });
  };
  return {
    handle(m) {
      try {
        if (m.type === 'invoke' || (m.type === 'send' && !call)) {
          if (!c.root) return send({ type: 'error', message: 'Still loading the services' });
          const method = c.method(m.method);
          check(method, m.data);
          call?.cancel();
          startCall(m);
          write(m.data);
          // unary and server streaming send one message; streams from the client stay open for more
          if (!method.clientStreaming) call.end();
        } else if (m.type === 'send') {
          check(call.method, m.data);
          write(m.data);
        }
        else if (m.type === 'end') call?.end();
        else if (m.type === 'cancel') call?.cancel();
      } catch (e) {
        send({ type: 'error', message: e.message });
      }
    },
    close() {
      call?.cancel();
      closed = true;
      c.close();
      send({ type: 'close', code: 0, reason: '' });
    },
  };
}
