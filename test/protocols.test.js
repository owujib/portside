// Socket.IO, MQTT and gRPC clients against small servers written here, and through the app's relay.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http2 from 'node:http2';
import { WebSocketServer } from 'ws';
import { parseProtos, encode, decode, template, DESCRIPTOR_PROTO } from '../server/protocols/protobuf.js';
import { GrpcClient, grpcTarget } from '../server/protocols/grpc.js';
import { MqttClient, packet, packetReader, parsePublish } from '../server/protocols/mqtt.js';
import { SocketIoClient, parsePacket, socketIoTarget } from '../server/protocols/socketio.js';
import { openProtocol } from '../server/protocols/relay.js';

const closers = [];
after(() => Promise.all(closers.map((c) => c())));
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
const once = (em, ev) => new Promise((resolve, reject) => {
  em.once(ev, resolve);
  if (ev !== 'error') em.once('error', reject);
});
const waitFor = async (fn, ms = 3000) => {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};
const fakeStore = { settings: { verifySSL: true } };

// ---------------- protobuf ----------------

test('protobuf: the encoding examples from the protobuf docs, and a round trip of every kind of field', () => {
  const root = parseProtos(`
    syntax = "proto3";
    package demo;
    import "google/protobuf/timestamp.proto";
    // comments /* and */ things are skipped
    message Test1 { int32 a = 1; }
    message Test3 { Test1 c = 3; }
    message Test4 { repeated int32 d = 4; }
    enum Color { RED = 0; GREEN = 1; }
    message Big {
      option deprecated = true;
      reserved 20 to 25;
      int64 n = 1; sint32 z = 2; map<string, int32> m = 3; Color color = 4;
      google.protobuf.Timestamp at = 5;
      oneof o { string s = 6; int32 i = 7; }
      bytes raw = 8; double d = 9; google.protobuf.Struct meta = 10;
      repeated Nested list = 11 [json_name = "items"];
      message Nested { int32 a = 1; }
      optional string maybe = 12;
    }`);
  assert.equal(encode(root, 'demo.Test1', { a: 150 }).toString('hex'), '089601');
  assert.equal(encode(root, 'demo.Test3', { c: { a: 150 } }).toString('hex'), '1a03089601');
  assert.equal(encode(root, 'demo.Test4', { d: [3, 270, 86942] }).toString('hex'), '2206038e029ea705');
  const big = { n: '-5', z: -3, m: { x: 1 }, color: 'GREEN', at: '2026-01-02T03:04:05.123Z', i: 7, raw: 'AQI=', d: 1.5, meta: { a: 1, b: [true, null, 'x'], c: { d: 'e' } }, items: [{ a: 1 }, { a: 2 }] };
  assert.deepEqual(decode(root, 'demo.Big', encode(root, 'demo.Big', big)), big);
  // proto3 fields left at their default still show, so the response has its whole shape
  assert.deepEqual(decode(root, 'demo.Test1', Buffer.alloc(0)), { a: 0 });
  assert.throws(() => encode(root, 'demo.Test1', { b: 1 }), /Test1 has no field "b"/);
  assert.throws(() => encode(root, 'demo.Big', { color: 'BLUE' }), /not one of RED, GREEN/);
  assert.deepEqual(Object.keys(template(root, 'demo.Big')), ['n', 'z', 'm', 'color', 'at', 's', 'raw', 'd', 'meta', 'items', 'maybe']);
  assert.throws(() => parseProtos('syntax = "proto3"; message A { Missing b = 1; }'), /Unknown type "Missing"/);
});

// ---------------- gRPC ----------------

const GREETER = `
syntax = "proto3";
package hello;
service Greeter {
  rpc SayHello (HelloRequest) returns (HelloReply);
  rpc Count (CountRequest) returns (stream HelloReply);
  rpc Chat (stream HelloRequest) returns (stream HelloReply);
  rpc Fail (HelloRequest) returns (HelloReply);
}
message HelloRequest { string name = 1; int32 times = 2; }
message CountRequest { int32 to = 1; }
message HelloReply { string message = 1; repeated string tags = 2; }
`;
// what a server sends over reflection for that file
const GREETER_DESCRIPTOR = {
  name: 'hello.proto',
  package: 'hello',
  syntax: 'proto3',
  messageType: [
    { name: 'HelloRequest', field: [{ name: 'name', number: 1, label: 1, type: 9, jsonName: 'name' }, { name: 'times', number: 2, label: 1, type: 5, jsonName: 'times' }] },
    { name: 'CountRequest', field: [{ name: 'to', number: 1, label: 1, type: 5, jsonName: 'to' }] },
    { name: 'HelloReply', field: [{ name: 'message', number: 1, label: 1, type: 9, jsonName: 'message' }, { name: 'tags', number: 2, label: 3, type: 9, jsonName: 'tags' }] },
  ],
  service: [
    {
      name: 'Greeter',
      method: [
        { name: 'SayHello', inputType: '.hello.HelloRequest', outputType: '.hello.HelloReply' },
        { name: 'Count', inputType: '.hello.CountRequest', outputType: '.hello.HelloReply', serverStreaming: true },
        { name: 'Chat', inputType: '.hello.HelloRequest', outputType: '.hello.HelloReply', clientStreaming: true, serverStreaming: true },
        { name: 'Fail', inputType: '.hello.HelloRequest', outputType: '.hello.HelloReply' },
      ],
    },
  ],
};
const REFLECTION = `
syntax = "proto3";
package reflection;
message Request { string host = 1; oneof r { string file_by_filename = 3; string file_containing_symbol = 4; string list_services = 7; } }
message Response { string valid_host = 1; oneof r { FDR file_descriptor_response = 4; LSR list_services_response = 6; } }
message FDR { repeated bytes file_descriptor_proto = 1; }
message LSR { repeated SR service = 1; }
message SR { string name = 1; }
`;

async function grpcServer({ reflection = true } = {}) {
  const root = parseProtos(GREETER);
  const rroot = parseProtos([DESCRIPTOR_PROTO, REFLECTION]);
  const fdBytes = encode(rroot, 'google.protobuf.FileDescriptorProto', GREETER_DESCRIPTOR).toString('base64');
  const frame = (buf) => {
    const head = Buffer.alloc(5);
    head.writeUInt32BE(buf.length, 1);
    return Buffer.concat([head, buf]);
  };
  const server = http2.createServer();
  const seen = [];
  server.on('stream', (stream, headers) => {
    const path = headers[':path'];
    seen.push({ path, headers });
    const [svc, method] = path.slice(1).split('/');
    let buf = Buffer.alloc(0);
    const messages = [];
    const reply = (type, obj) => stream.write(frame(encode(type === 'r' ? rroot : root, type === 'r' ? 'reflection.Response' : 'hello.HelloReply', obj)));
    stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true });
    let status = [0, ''];
    stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': String(status[0]), ...(status[1] && { 'grpc-message': encodeURIComponent(status[1]) }) }));
    const onMessage = (b) => {
      if (svc.startsWith('grpc.reflection.')) {
        if (!reflection || svc !== 'grpc.reflection.v1alpha.ServerReflection') return;
        const req = decode(rroot, 'reflection.Request', b);
        if (req.listServices !== undefined) reply('r', { listServicesResponse: { service: [{ name: 'hello.Greeter' }, { name: 'grpc.reflection.v1alpha.ServerReflection' }] } });
        else reply('r', { fileDescriptorResponse: { fileDescriptorProto: [fdBytes] } });
        return;
      }
      const type = method === 'Count' ? 'hello.CountRequest' : 'hello.HelloRequest';
      const m = decode(root, type, b);
      messages.push(m);
      if (method === 'SayHello') reply('h', { message: `Hello ${m.name}`, tags: [headers['x-team'] || 'none'] });
      if (method === 'Count') for (let i = 1; i <= m.to; i++) reply('h', { message: String(i) });
      if (method === 'Chat') reply('h', { message: `echo ${m.name}` });
      if (method === 'Fail') status = [5, 'no such greeting: ünïcode'];
    };
    stream.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 5 && buf.length >= 5 + buf.readUInt32BE(1)) {
        const len = buf.readUInt32BE(1);
        onMessage(buf.subarray(5, 5 + len));
        buf = buf.subarray(5 + len);
      }
    });
    stream.on('end', () => {
      if (svc.startsWith('grpc.reflection.') && (!reflection || svc !== 'grpc.reflection.v1alpha.ServerReflection')) status = [12, 'unknown service ' + svc];
      if (method === 'Chat') reply('h', { message: `${messages.length} messages` });
      stream.end();
    });
  });
  const port = await listen(server);
  closers.push(() => new Promise((r) => server.close(r)));
  return { port, seen };
}

const collect = (client, path, messages, metadata = []) =>
  new Promise((resolve) => {
    const out = [];
    const call = client.start(path, metadata, { onMessage: (m) => out.push(m), onEnd: (st) => resolve({ out, st }) });
    for (const m of messages) call.write(m);
    call.end();
  });

test('gRPC: addresses', () => {
  assert.deepEqual(grpcTarget('grpcs://api.test'), { authority: 'https://api.test:443', tls: true, host: 'api.test:443' });
  assert.deepEqual(grpcTarget('localhost:50051'), { authority: 'http://localhost:50051', tls: false, host: 'localhost:50051' });
});

test('gRPC: unary, server streaming, bidirectional and an error status, with the .proto', async () => {
  const { port, seen } = await grpcServer();
  const c = new GrpcClient(`grpc://127.0.0.1:${port}`, { metadata: [{ key: 'x-team', value: 'core' }] });
  await c.connected();
  const services = c.useProto(GREETER);
  assert.deepEqual(services[0].methods.map((m) => [m.name, m.clientStreaming, m.serverStreaming]), [['SayHello', false, false], ['Count', false, true], ['Chat', true, true], ['Fail', false, false]]);
  assert.deepEqual(JSON.parse(services[0].methods[0].template), { name: '', times: 0 });

  let r = await collect(c, 'hello.Greeter/SayHello', [{ name: 'Ada' }]);
  assert.deepEqual(r.out, [{ message: 'Hello Ada', tags: ['core'] }]);
  assert.equal(r.st.code, 0);
  assert.equal(seen.at(-1).headers['content-type'], 'application/grpc+proto');
  assert.equal(seen.at(-1).headers.te, 'trailers');

  r = await collect(c, 'hello.Greeter/Count', [{ to: 3 }]);
  assert.deepEqual(r.out.map((m) => m.message), ['1', '2', '3']);

  r = await collect(c, 'hello.Greeter/Chat', ['{"name":"a"}', '{"name":"b"}']);
  assert.deepEqual(r.out.map((m) => m.message), ['echo a', 'echo b', '2 messages']);

  r = await collect(c, 'hello.Greeter/Fail', [{}]);
  assert.equal(r.st.code, 5);
  assert.equal(r.st.message, 'no such greeting: ünïcode');
  c.close();
});

test('gRPC: the services come from server reflection, falling back from v1 to v1alpha', async () => {
  const { port } = await grpcServer();
  const c = new GrpcClient(`127.0.0.1:${port}`);
  await c.connected();
  const services = await c.reflect();
  assert.deepEqual(services.map((s) => s.name), ['hello.Greeter']);
  assert.match(c.protoText, /rpc Chat \(stream \.hello\.HelloRequest\) returns \(stream \.hello\.HelloReply\)/);
  const r = await collect(c, 'hello.Greeter/SayHello', [{ name: 'Bo' }]);
  assert.equal(r.out[0].message, 'Hello Bo');
  c.close();

  const { port: p2 } = await grpcServer({ reflection: false });
  const c2 = new GrpcClient(`127.0.0.1:${p2}`);
  await c2.connected();
  await assert.rejects(c2.reflect(), /does not support reflection/);
  c2.close();
});

test('gRPC through the relay: services, a call, a bad message and the call status', async () => {
  const { port } = await grpcServer();
  const sent = [];
  const conn = openProtocol({ protocol: 'grpc', url: `grpc://127.0.0.1:${port}`, grpc: { reflection: true } }, (m) => sent.push(m), fakeStore);
  const services = await waitFor(() => sent.find((m) => m.type === 'services'));
  assert.equal(services.source, 'server reflection');
  assert.match(sent.find((m) => m.type === 'open').protocol, /4 methods from server reflection/);
  conn.handle({ type: 'invoke', method: 'hello.Greeter/SayHello', data: '{"name": "Cy"}' });
  const end = await waitFor(() => sent.find((m) => m.type === 'call-end'));
  assert.equal(end.ok, true);
  assert.deepEqual(JSON.parse(sent.find((m) => m.type === 'message' && m.direction === 'in').data), { message: 'Hello Cy', tags: ['none'] });
  conn.handle({ type: 'invoke', method: 'hello.Greeter/SayHello', data: '{"nam": "x"}' });
  assert.match(sent.at(-1).message, /HelloRequest has no field "nam"/);
  conn.handle({ type: 'invoke', method: 'hello.Greeter/SayHello', data: '{oops' });
  assert.match(sent.at(-1).message, /not valid JSON/);
  conn.close();
});

// ---------------- MQTT ----------------

/** A tiny broker: CONNECT, SUBSCRIBE (exact topics and #), PUBLISH at QoS 0/1/2, retained messages. */
async function broker({ password } = {}) {
  const subs = new Map(); // socket -> [{topic, qos}]
  const retained = new Map();
  const connects = [];
  const match = (filter, topic) => filter === '#' || filter === topic || (filter.endsWith('/#') && topic.startsWith(filter.slice(0, -1)));
  const str = (s) => Buffer.concat([Buffer.from([0, Buffer.byteLength(s)]), Buffer.from(s)]);
  const deliver = (topic, payload, retain) => {
    for (const [sock, list] of subs) {
      const s = list.find((x) => match(x.topic, topic));
      if (s) sock.write(packet(3, retain ? 1 : 0, str(topic), payload));
    }
  };
  const server = net.createServer((sock) => {
    sock.on('error', () => {});
    sock.on('data', packetReader((p) => {
      if (p.type === 1) {
        const b = p.body;
        const flags = b[7];
        let off = 10;
        const read = () => {
          const n = b.readUInt16BE(off);
          const v = b.subarray(off + 2, off + 2 + n).toString();
          off += 2 + n;
          return v;
        };
        const c = { level: b[6], clean: !!(flags & 2), keepalive: b.readUInt16BE(8), clientId: read() };
        if (flags & 4) c.will = { topic: read(), message: read() };
        if (flags & 0x80) c.username = read();
        if (flags & 0x40) c.password = read();
        connects.push(c);
        sock.write(packet(2, 0, Buffer.from([0, password && c.password !== password ? 4 : 0])));
      } else if (p.type === 8) {
        const id = p.body.readUInt16BE(0);
        const n = p.body.readUInt16BE(2);
        const topic = p.body.subarray(4, 4 + n).toString();
        const qos = p.body[4 + n];
        subs.set(sock, [...(subs.get(sock) || []), { topic, qos }]);
        sock.write(packet(9, 0, Buffer.from([id >> 8, id & 255, topic === 'forbidden' ? 0x80 : qos])));
        for (const [t, v] of retained) if (match(topic, t)) sock.write(packet(3, 1, str(t), v));
      } else if (p.type === 3) {
        const m = parsePublish(p);
        if (m.qos === 1) sock.write(packet(4, 0, Buffer.from([m.id >> 8, m.id & 255])));
        if (m.qos === 2) sock.write(packet(5, 0, Buffer.from([m.id >> 8, m.id & 255])));
        if (m.retain) retained.set(m.topic, m.payload);
        deliver(m.topic, m.payload, false);
      } else if (p.type === 6) sock.write(packet(7, 0, p.body));
      else if (p.type === 10) sock.write(packet(11, 0, p.body.subarray(0, 2)));
      else if (p.type === 12) sock.write(packet(13, 0));
      else if (p.type === 14) sock.end();
    }));
    sock.on('close', () => subs.delete(sock));
  });
  const port = await listen(server);
  closers.push(() => new Promise((r) => server.close(r)));
  return { port, connects, retained };
}

test('MQTT: connect, subscribe, publish at every QoS, retained messages and a last will', async () => {
  const b = await broker({ password: 's3cret' });
  const c = new MqttClient(`mqtt://127.0.0.1:${b.port}`, { clientId: 'tester', username: 'ann', password: 's3cret', keepalive: 30, will: { topic: 'status', message: 'gone', qos: 1 } });
  await once(c, 'connect');
  assert.deepEqual(b.connects[0], { level: 4, clean: true, keepalive: 30, clientId: 'tester', will: { topic: 'status', message: 'gone' }, username: 'ann', password: 's3cret' });
  assert.equal(await c.subscribe('sensors/#', 1), 1);
  await assert.rejects(c.subscribe('forbidden'), /refused the subscription/);
  const got = [];
  c.on('message', (m) => got.push(`${m.topic}=${m.payload}`));
  await c.publish('sensors/a', '1');
  await c.publish('sensors/b', '2', { qos: 1 });
  await c.publish('sensors/c', '3', { qos: 2, retain: true });
  await waitFor(() => got.length === 3);
  assert.deepEqual(got.sort(), ['sensors/a=1', 'sensors/b=2', 'sensors/c=3']);
  assert.equal(String(b.retained.get('sensors/c')), '3');
  await assert.rejects(c.publish('a/+', 'x'), /cannot contain/);
  await c.unsubscribe('sensors/#');
  c.end();
  await once(c, 'close');

  const bad = new MqttClient(`127.0.0.1:${b.port}`, { username: 'ann', password: 'wrong' });
  const err = await once(bad, 'error');
  assert.match(err.message, /bad user name or password/);
});

test('MQTT through the relay: subscriptions on connect, then publish and receive', async () => {
  const b = await broker();
  const sent = [];
  const conn = openProtocol({ protocol: 'mqtt', url: `mqtt://127.0.0.1:${b.port}`, mqtt: { clientId: 'relay', subscriptions: [{ topic: 'chat/#', qos: 0 }, { topic: 'off', enabled: false }] } }, (m) => sent.push(m), fakeStore);
  await waitFor(() => sent.find((m) => m.type === 'info' && /Subscribed to chat\/#/.test(m.text)));
  assert.ok(!sent.some((m) => /Subscribed to off/.test(m.text || '')));
  conn.handle({ type: 'send', topic: 'chat/room', data: '{"hi":1}', qos: 1 });
  const msg = await waitFor(() => sent.find((m) => m.type === 'message' && m.direction === 'in'));
  assert.deepEqual(msg.meta, { topic: 'chat/room', qos: 0 });
  assert.equal(msg.data, '{"hi":1}');
  assert.ok(sent.find((m) => m.type === 'message' && m.direction === 'out' && m.meta.qos === 1));
  conn.close();
  await waitFor(() => sent.find((m) => m.type === 'close'));
});

// ---------------- Socket.IO ----------------

/** Engine.IO 4 / Socket.IO 4 over WebSocket: the handshake, namespaces, auth, events, acks and pings. */
async function socketIoServer() {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(wss, 'listening');
  const log = [];
  wss.on('connection', (ws, req) => {
    log.push({ url: req.url });
    ws.send('0' + JSON.stringify({ sid: 'eio1', pingInterval: 50, pingTimeout: 1000, upgrades: [], maxPayload: 1e6 }));
    const ping = setInterval(() => ws.send('2'), 50);
    ws.on('close', () => clearInterval(ping));
    ws.on('message', (d) => {
      const f = d.toString();
      if (f === '3') return void (log.pongs = (log.pongs || 0) + 1);
      if (f[0] !== '4') return;
      const p = parsePacket(f.slice(1));
      const ns = p.nsp === '/' ? '' : p.nsp + ',';
      if (p.type === 0) {
        log.push({ connect: p.nsp, auth: p.data });
        if (p.data?.token === 'bad') return ws.send(`44${ns}{"message":"not authorized"}`);
        ws.send(`40${ns}{"sid":"s-${p.nsp}"}`);
        ws.send(`42${ns}["welcome","hi"]`);
        ws.send(`42${ns}7["needs-ack",1]`);
      } else if (p.type === 2) {
        const [event, ...args] = p.data;
        log.push({ event, args, id: p.id });
        if (p.id !== null) ws.send(`43${ns}${p.id}${JSON.stringify(['ok', ...args])}`);
        else ws.send(`42${ns}${JSON.stringify(['echo', ...args])}`);
      } else if (p.type === 3) log.push({ acked: p.id });
    });
  });
  closers.push(() => new Promise((r) => wss.close(r)));
  return { port: wss.address().port, log };
}

test('Socket.IO: packets and addresses', () => {
  assert.deepEqual(parsePacket('2/chat,12["msg",{"a":1}]'), { type: 2, nsp: '/chat', id: 12, data: ['msg', { a: 1 }], attachments: 0 });
  assert.deepEqual(parsePacket('0'), { type: 0, nsp: '/', id: null, data: undefined, attachments: 0 });
  assert.deepEqual(parsePacket('51-["file",{"_placeholder":true,"num":0}]').attachments, 1);
  assert.deepEqual(socketIoTarget('https://api.test/admin?x=1'), { url: 'wss://api.test/socket.io/?x=1&EIO=4&transport=websocket', namespace: '/admin' });
  assert.equal(socketIoTarget('localhost:3000', { path: 'io', eio: 3 }).url, 'ws://localhost:3000/io/?EIO=3&transport=websocket');
});

test('Socket.IO: connect to a namespace with auth, events both ways, acks, and pings answered', async () => {
  const s = await socketIoServer();
  const c = new SocketIoClient(`http://127.0.0.1:${s.port}/chat`, { auth: { token: 't1' } });
  const events = [];
  c.on('event', (e) => events.push(e));
  const { sid } = await once(c, 'connect');
  assert.equal(sid, 's-/chat');
  assert.deepEqual(s.log.find((x) => x.connect), { connect: '/chat', auth: { token: 't1' } });
  c.emitEvent('say', ['hello', 2]);
  const id = c.emitEvent('ask', [{ q: 1 }], { ack: true });
  const ack = await once(c, 'ack');
  assert.deepEqual(ack, { id, args: ['ok', { q: 1 }], event: 'ask' });
  await waitFor(() => events.find((e) => e.event === 'echo'));
  assert.deepEqual(events.find((e) => e.event === 'echo').args, ['hello', 2]);
  assert.deepEqual(events.find((e) => e.event === 'needs-ack'), { event: 'needs-ack', args: [1], id: 7, binary: false });
  await waitFor(() => s.log.pongs >= 1);
  c.close();
  await once(c, 'disconnect');

  const refused = new SocketIoClient(`http://127.0.0.1:${s.port}`, { auth: { token: 'bad' } });
  assert.match((await once(refused, 'error')).message, /not authorized/);
  refused.close();
});

test('Socket.IO through the relay: events with their names, acks answered for the server', async () => {
  const s = await socketIoServer();
  const sent = [];
  const conn = openProtocol({ protocol: 'socketio', url: `http://127.0.0.1:${s.port}`, socketio: {} }, (m) => sent.push(m), fakeStore);
  await waitFor(() => sent.find((m) => m.type === 'open'));
  await waitFor(() => s.log.find((x) => x.acked === 7));
  conn.handle({ type: 'send', event: 'say', data: '{"x": 1}' });
  const echo = await waitFor(() => sent.find((m) => m.type === 'message' && m.meta?.event === 'echo'));
  assert.equal(echo.data, '{"x":1}');
  conn.handle({ type: 'send', event: 'ask', data: '[1, 2]', spread: true, ack: true });
  const ack = await waitFor(() => sent.find((m) => m.meta?.event === 'ack of ask'));
  assert.equal(ack.data, '["ok",1,2]');
  conn.close();
  await waitFor(() => sent.find((m) => m.type === 'close'));
});
