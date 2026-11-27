// WebSocket relay: the browser talks to /api/ws-relay, the server talks to the target.
// Lets you set custom headers / skip TLS verification, which browsers cannot do directly.
import WebSocket, { WebSocketServer } from 'ws';
import { openProtocol } from './protocols/relay.js';

export function attachWsRelay(server, store, guard) {
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (!req.url.startsWith('/api/ws-relay') || (guard && !guard.upgrade(req))) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (client) => wss.emit('connection', client, req));
  });

  wss.on('connection', (client) => {
    let target = null;
    let other = null; // a Socket.IO, MQTT or gRPC connection
    const send = (obj) => client.readyState === WebSocket.OPEN && client.send(JSON.stringify({ ts: Date.now(), ...obj }));

    client.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return send({ type: 'error', message: 'Bad control message' });
      }
      if (msg.type === 'connect' && msg.protocol && msg.protocol !== 'websocket') {
        target?.terminate();
        target = null;
        other?.close();
        other = openProtocol(msg, send, store);
        return;
      }
      if (other) {
        if (msg.type === 'disconnect') {
          other.close();
          other = null;
        } else other.handle(msg);
        return;
      }
      if (msg.type === 'connect') {
        if (target) target.terminate();
        const headers = Object.fromEntries((msg.headers || []).filter((h) => h.key).map((h) => [h.key, h.value]));
        const protocols = (msg.protocols || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        let url = String(msg.url || '').trim();
        if (!/^wss?:\/\//i.test(url)) url = url.replace(/^https?:\/\//i, (m) => (m.toLowerCase() === 'https://' ? 'wss://' : 'ws://'));
        if (!/^wss?:\/\//i.test(url)) url = 'ws://' + url;
        const started = Date.now();
        try {
          target = new WebSocket(url, protocols, {
            headers,
            rejectUnauthorized: msg.verifySSL !== false && store.settings.verifySSL !== false,
            handshakeTimeout: 15000,
          });
        } catch (e) {
          return send({ type: 'error', message: e.message });
        }
        target.on('upgrade', (res) => send({ type: 'handshake', status: res.statusCode, headers: res.rawHeaders }));
        target.on('open', () => send({ type: 'open', url, protocol: target.protocol, time: Date.now() - started }));
        target.on('message', (data, isBinary) =>
          send({ type: 'message', direction: 'in', binary: isBinary, data: isBinary ? Buffer.from(data).toString('base64') : data.toString(), size: data.length })
        );
        target.on('close', (code, reason) => {
          send({ type: 'close', code, reason: reason.toString() });
          target = null;
        });
        target.on('error', (e) => send({ type: 'error', message: e.message }));
        target.on('unexpected-response', (req, res) => {
          send({ type: 'error', message: `Unexpected server response: ${res.statusCode} ${res.statusMessage}` });
        });
      } else if (msg.type === 'send') {
        if (!target || target.readyState !== WebSocket.OPEN) return send({ type: 'error', message: 'Not connected' });
        const payload = msg.binary ? Buffer.from(msg.data, 'base64') : String(msg.data ?? '');
        target.send(payload, { binary: !!msg.binary }, (err) => {
          if (err) send({ type: 'error', message: err.message });
          else send({ type: 'message', direction: 'out', binary: !!msg.binary, data: msg.data, size: payload.length });
        });
      } else if (msg.type === 'ping') {
        target?.ping();
      } else if (msg.type === 'disconnect') {
        if (target) target.close(Number(msg.code) || 1000, msg.reason || '');
      }
    });
    client.on('close', () => {
      target?.terminate();
      other?.close();
    });
  });
}
