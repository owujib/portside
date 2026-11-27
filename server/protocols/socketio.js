// A Socket.IO client over WebSocket: Engine.IO 4 (Socket.IO 3 and 4 servers) or 3 (Socket.IO 2), namespaces,
// a connection auth payload, events with acknowledgements, and binary events (shown as their placeholders).
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

/** http(s)/ws(s)://host:port/namespace?query -> the Engine.IO WebSocket URL and the namespace. */
export function socketIoTarget(raw, { path = '/socket.io/', eio = 4 } = {}) {
  let s = String(raw || '').trim();
  if (!/^[a-z]+:\/\//i.test(s)) s = 'http://' + s;
  const u = new URL(s);
  const secure = u.protocol === 'https:' || u.protocol === 'wss:';
  const ns = u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '/';
  const p = '/' + String(path || '/socket.io/').replace(/^\/+|\/+$/g, '') + '/';
  const q = new URLSearchParams(u.search);
  q.set('EIO', String(eio));
  q.set('transport', 'websocket');
  return { url: `${secure ? 'wss' : 'ws'}://${u.host}${p}?${q}`, namespace: ns };
}

/** Parses a Socket.IO packet (the part after Engine.IO's "4"). */
export function parsePacket(s) {
  const type = Number(s[0]);
  let i = 1;
  let attachments = 0;
  if (type === 5 || type === 6) {
    const dash = s.indexOf('-', i);
    attachments = Number(s.slice(i, dash));
    i = dash + 1;
  }
  let nsp = '/';
  if (s[i] === '/') {
    const comma = s.indexOf(',', i);
    nsp = comma < 0 ? s.slice(i) : s.slice(i, comma);
    i = comma < 0 ? s.length : comma + 1;
  }
  let id = null;
  const m = /^\d+/.exec(s.slice(i));
  if (m) {
    id = Number(m[0]);
    i += m[0].length;
  }
  let data;
  const rest = s.slice(i);
  if (rest) {
    try {
      data = JSON.parse(rest);
    } catch {
      data = rest;
    }
  }
  return { type, nsp, id, data, attachments };
}

/**
 * Events: 'connect' ({sid}), 'event' ({event, args, id}), 'ack' ({id, args}), 'disconnect' (reason), 'error' (Error).
 */
export class SocketIoClient extends EventEmitter {
  constructor(url, { path, eio = 4, auth, headers = {}, verifySSL = true } = {}) {
    super();
    this.eio = Number(eio) === 3 ? 3 : 4;
    const t = socketIoTarget(url, { path, eio: this.eio });
    this.namespace = t.namespace;
    this.auth = auth;
    this.nextAck = 0;
    this.acks = new Map();
    this.ws = new WebSocket(t.url, { headers, rejectUnauthorized: verifySSL, handshakeTimeout: 15000 });
    this.ws.on('message', (d, binary) => !binary && this.onFrame(d.toString()));
    this.ws.on('close', (code) => this.closed(code === 1000 ? 'closed' : `transport closed (${code})`));
    this.ws.on('error', (e) => this.emit('error', e));
    this.ws.on('unexpected-response', (req, res) => this.emit('error', new Error(`The server answered ${res.statusCode} ${res.statusMessage}: is it a Socket.IO server, and is the path right?`)));
    this.prefix = this.namespace === '/' ? '' : this.namespace + ',';
  }

  onFrame(f) {
    const kind = f[0];
    if (kind === '0') {
      // Engine.IO open
      const info = JSON.parse(f.slice(1) || '{}');
      this.engine = info;
      if (this.eio === 3) {
        this.pinger = setInterval(() => this.raw('2'), info.pingInterval || 25000); // in EIO 3 the client pings
        if (this.namespace !== '/') this.raw('40' + this.prefix);
      } else this.raw('40' + this.prefix + (this.auth !== undefined && this.auth !== null && this.auth !== '' ? JSON.stringify(this.auth) : ''));
    } else if (kind === '2') this.raw('3' + f.slice(1)); // ping from the server (EIO 4)
    else if (kind === '3') {
      /* pong (EIO 3) */
    } else if (kind === '1') this.closed('the server closed the connection');
    else if (kind === '4') this.onPacket(parsePacket(f.slice(1)));
  }

  onPacket(p) {
    if (p.nsp !== this.namespace) {
      // EIO 3 connects the default namespace by itself
      if (!(this.eio === 3 && p.type === 0 && p.nsp === '/')) return;
      if (this.namespace === '/') this.emit('connect', { sid: this.engine?.sid });
      return;
    }
    switch (p.type) {
      case 0:
        this.connected = true;
        this.emit('connect', { sid: p.data?.sid || this.engine?.sid });
        break;
      case 1:
        this.closed('the server disconnected the socket');
        break;
      case 2:
      case 5: {
        const [event, ...args] = Array.isArray(p.data) ? p.data : [p.data];
        this.emit('event', { event, args, id: p.id, binary: p.type === 5 });
        break;
      }
      case 3:
      case 6: {
        const done = this.acks.get(p.id);
        this.acks.delete(p.id);
        this.emit('ack', { id: p.id, args: Array.isArray(p.data) ? p.data : [p.data], event: done?.event });
        break;
      }
      case 4:
        this.emit('error', new Error(`The server refused the connection: ${p.data?.message || JSON.stringify(p.data)}`));
        break;
    }
  }

  raw(s) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(s);
  }

  /** Emits an event with its arguments; with ack, the server's acknowledgement comes as an 'ack' event. Returns the ack id. */
  emitEvent(event, args = [], { ack = false } = {}) {
    if (!event) throw new Error('An event name is required');
    let id = '';
    if (ack) {
      id = this.nextAck++;
      this.acks.set(id, { event });
    }
    this.raw('42' + this.prefix + id + JSON.stringify([event, ...args]));
    return ack ? id : null;
  }

  /** Answers an event the server sent with an ack id. */
  ackEvent(id, args = []) {
    this.raw('43' + this.prefix + id + JSON.stringify(args));
  }

  close() {
    this.raw('41' + this.prefix);
    this.ws.close(1000);
    setTimeout(() => this.ws.terminate(), 1000).unref();
  }

  closed(reason) {
    if (this.done) return;
    this.done = true;
    clearInterval(this.pinger);
    this.emit('disconnect', reason);
    try {
      this.ws.close(1000);
    } catch {}
  }
}
