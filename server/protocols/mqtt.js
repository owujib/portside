// An MQTT 3.1.1 client: mqtt:// and mqtts:// (TCP and TLS) or ws:// and wss:// (MQTT over WebSocket),
// QoS 0, 1 and 2 both ways, retained messages, last will, and keepalive pings.
import net from 'node:net';
import tls from 'node:tls';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

const T = { CONNECT: 1, CONNACK: 2, PUBLISH: 3, PUBACK: 4, PUBREC: 5, PUBREL: 6, PUBCOMP: 7, SUBSCRIBE: 8, SUBACK: 9, UNSUBSCRIBE: 10, UNSUBACK: 11, PINGREQ: 12, PINGRESP: 13, DISCONNECT: 14 };
const CONNACK_ERRORS = { 1: 'the broker does not support MQTT 3.1.1', 2: 'the client id was rejected', 3: 'the broker is unavailable', 4: 'bad user name or password', 5: 'not authorized' };

const str = (s) => {
  const b = Buffer.from(String(s ?? ''), 'utf8');
  const out = Buffer.alloc(2 + b.length);
  out.writeUInt16BE(b.length);
  b.copy(out, 2);
  return out;
};
const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
};
function remainingLength(n) {
  const bytes = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n) b |= 0x80;
    bytes.push(b);
  } while (n);
  return Buffer.from(bytes);
}
export const packet = (type, flags, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([(type << 4) | flags]), remainingLength(body.length), body]);
};

/** Reads whole MQTT packets out of a byte stream. */
export function packetReader(onPacket) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      let len = 0;
      let mul = 1;
      let i = 1;
      let complete = false;
      for (; i < 5 && i < buf.length; i++) {
        len += (buf[i] & 0x7f) * mul;
        mul *= 128;
        if (!(buf[i] & 0x80)) {
          complete = true;
          break;
        }
      }
      if (!complete) return;
      const start = i + 1;
      if (buf.length < start + len) return;
      onPacket({ type: buf[0] >> 4, flags: buf[0] & 15, body: buf.subarray(start, start + len) });
      buf = buf.subarray(start + len);
    }
  };
}

export function parsePublish(p) {
  const qos = (p.flags >> 1) & 3;
  const tlen = p.body.readUInt16BE(0);
  const topic = p.body.subarray(2, 2 + tlen).toString('utf8');
  let off = 2 + tlen;
  let id = null;
  if (qos) {
    id = p.body.readUInt16BE(off);
    off += 2;
  }
  return { topic, qos, retain: !!(p.flags & 1), dup: !!(p.flags & 8), id, payload: Buffer.from(p.body.subarray(off)) };
}

/**
 * Events: 'connect' (sessionPresent), 'message' ({topic, payload, qos, retain}), 'subscribed' ({topic, qos, granted}),
 * 'published' ({topic, qos, id}), 'close' (reason), 'error' (Error).
 */
export class MqttClient extends EventEmitter {
  constructor(url, { clientId, username, password, keepalive = 60, clean = true, will, verifySSL = true, headers = {} } = {}) {
    super();
    this.url = url;
    this.opts = { clientId: clientId || `dispatch-${Math.random().toString(16).slice(2, 10)}`, username, password, keepalive, clean, will };
    this.nextId = 1;
    this.inflight = new Map(); // packet id -> {kind, resolve, ...}
    this.incomingQos2 = new Set();
    this.open = false;
    const u = new URL(/^[a-z]+:\/\//i.test(url) ? url : `mqtt://${url}`);
    this.clientId = this.opts.clientId;
    const read = packetReader((p) => this.onPacket(p));
    const scheme = u.protocol.replace(':', '').toLowerCase();
    if (scheme === 'ws' || scheme === 'wss') {
      this.ws = new WebSocket(u.href.replace(/^mqtts?:/, 'ws:'), ['mqtt'], { rejectUnauthorized: verifySSL, headers, handshakeTimeout: 15000 });
      this.ws.binaryType = 'nodebuffer';
      this.ws.on('open', () => this.sendConnect());
      this.ws.on('message', (d) => read(Buffer.from(d)));
      this.ws.on('close', () => this.closed('the connection closed'));
      this.ws.on('error', (e) => this.emit('error', e));
      this.write = (b) => this.ws.readyState === WebSocket.OPEN && this.ws.send(b);
    } else {
      const port = Number(u.port) || (scheme === 'mqtts' || scheme === 'ssl' ? 8883 : 1883);
      const secure = scheme === 'mqtts' || scheme === 'ssl' || scheme === 'tls';
      const host = u.hostname.replace(/^\[|\]$/g, '');
      this.sock = secure ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: verifySSL }) : net.connect({ host, port });
      this.sock.setTimeout(15000, () => !this.open && this.sock.destroy(new Error(`Could not connect to ${host}:${port} in 15 s`)));
      this.sock.on(secure ? 'secureConnect' : 'connect', () => this.sendConnect());
      this.sock.on('data', read);
      this.sock.on('close', () => this.closed('the connection closed'));
      this.sock.on('error', (e) => this.emit('error', e.code === 'ECONNREFUSED' ? new Error(`Connection refused by ${host}:${port}`) : e));
      this.write = (b) => !this.sock.destroyed && this.sock.write(b);
    }
  }

  sendConnect() {
    const o = this.opts;
    let flags = o.clean ? 2 : 0;
    const payload = [str(o.clientId)];
    if (o.will?.topic) {
      flags |= 4 | ((Number(o.will.qos) & 3) << 3) | (o.will.retain ? 0x20 : 0);
      payload.push(str(o.will.topic), str(o.will.message ?? ''));
    }
    if (o.username) {
      flags |= 0x80;
      payload.push(str(o.username));
      if (o.password != null && o.password !== '') {
        flags |= 0x40;
        payload.push(str(o.password));
      }
    }
    this.write(packet(T.CONNECT, 0, str('MQTT'), Buffer.from([4, flags]), u16(Number(o.keepalive) || 0), ...payload));
  }

  onPacket(p) {
    switch (p.type) {
      case T.CONNACK: {
        const code = p.body[1];
        if (code) {
          this.emit('error', new Error(`The broker refused the connection: ${CONNACK_ERRORS[code] || `code ${code}`}`));
          return this.end();
        }
        this.open = true;
        const ka = Number(this.opts.keepalive) || 0;
        if (ka) this.pinger = setInterval(() => this.write(packet(T.PINGREQ, 0)), ka * 750);
        this.emit('connect', !!(p.body[0] & 1));
        break;
      }
      case T.PUBLISH: {
        const m = parsePublish(p);
        if (m.qos === 1) this.write(packet(T.PUBACK, 0, u16(m.id)));
        if (m.qos === 2) {
          this.write(packet(T.PUBREC, 0, u16(m.id)));
          if (this.incomingQos2.has(m.id)) return; // a resend: deliver once
          this.incomingQos2.add(m.id);
        }
        this.emit('message', m);
        break;
      }
      case T.PUBREL: {
        const id = p.body.readUInt16BE(0);
        this.incomingQos2.delete(id);
        this.write(packet(T.PUBCOMP, 0, u16(id)));
        break;
      }
      case T.PUBACK:
      case T.PUBCOMP:
        this.settle(p.body.readUInt16BE(0));
        break;
      case T.PUBREC: {
        const id = p.body.readUInt16BE(0);
        this.write(packet(T.PUBREL, 2, u16(id)));
        break;
      }
      case T.SUBACK:
        this.settle(p.body.readUInt16BE(0), [...p.body.subarray(2)]);
        break;
      case T.UNSUBACK:
        this.settle(p.body.readUInt16BE(0));
        break;
      case T.PINGRESP:
        break;
    }
  }

  settle(id, value) {
    const w = this.inflight.get(id);
    if (!w) return;
    this.inflight.delete(id);
    w.resolve(value);
  }

  id() {
    for (;;) {
      const id = this.nextId;
      this.nextId = (this.nextId % 65535) + 1;
      if (!this.inflight.has(id)) return id;
    }
  }

  wait(id, what) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => (this.inflight.delete(id), reject(new Error(`No answer from the broker to ${what} in 15 s`))), 15000);
      this.inflight.set(id, { resolve: (v) => (clearTimeout(t), resolve(v)), reject });
    });
  }

  publish(topic, payload, { qos = 0, retain = false } = {}) {
    if (!topic) return Promise.reject(new Error('A topic is required to publish'));
    if (/[#+]/.test(topic)) return Promise.reject(new Error('Topics to publish to cannot contain + or #'));
    qos = Number(qos) & 3;
    const id = qos ? this.id() : null;
    const done = qos ? this.wait(id, `the message on ${topic}`) : Promise.resolve();
    this.write(packet(T.PUBLISH, (qos << 1) | (retain ? 1 : 0), str(topic), qos ? u16(id) : Buffer.alloc(0), Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload ?? ''), 'utf8')));
    return done;
  }

  async subscribe(topic, qos = 0) {
    const id = this.id();
    const done = this.wait(id, `subscribing to ${topic}`);
    this.write(packet(T.SUBSCRIBE, 2, u16(id), str(topic), Buffer.from([Number(qos) & 3])));
    const [granted] = await done;
    if (granted === 0x80) throw new Error(`The broker refused the subscription to ${topic}`);
    return granted;
  }

  async unsubscribe(topic) {
    const id = this.id();
    const done = this.wait(id, `unsubscribing from ${topic}`);
    this.write(packet(T.UNSUBSCRIBE, 2, u16(id), str(topic)));
    await done;
  }

  end() {
    if (this.open) this.write(packet(T.DISCONNECT, 0));
    this.open = false;
    clearInterval(this.pinger);
    if (this.ws) this.ws.close();
    else this.sock?.end();
    setTimeout(() => (this.ws ? this.ws.terminate() : this.sock?.destroy()), 1000).unref();
  }

  closed(reason) {
    if (this.done) return;
    this.done = true;
    this.open = false;
    clearInterval(this.pinger);
    for (const w of this.inflight.values()) w.reject(new Error('Disconnected'));
    this.inflight.clear();
    this.emit('close', reason);
  }
}
