// Small demo servers for trying Dispatch's connection requests: gRPC (with reflection), an MQTT broker and Socket.IO.
//
//   node scripts/demo-servers.mjs [basePort]     gRPC on basePort (default 4910), MQTT on +1, Socket.IO on +2
//
// gRPC: package hello, service Greeter with SayHello (unary), Count (server stream), Chat (bidirectional) and
// Fail (returns NOT_FOUND). MQTT 3.1.1: exact topics and # subscriptions, QoS 0-2, retained messages.
// Socket.IO 4 over WebSocket: says "welcome", acknowledges events that ask for it and echoes the others.
// Used by scripts/whats-new-video.mjs; no dependencies beyond Dispatch's own.
import net from 'node:net';
import http2 from 'node:http2';
import { WebSocketServer } from 'ws';
import { parseProtos, encode, decode, DESCRIPTOR_PROTO } from '../server/protocols/protobuf.js';
import { packet, packetReader, parsePublish } from '../server/protocols/mqtt.js';
import { parsePacket } from '../server/protocols/socketio.js';
const closers = [];
const base = Number(process.argv[2]) || 4910;
let nextPort = [base, base + 1];
const listen = (server) => new Promise((r) => { const p = nextPort.shift(); server.listen(p, '127.0.0.1', () => r(p)); });
const once = (em, ev) => new Promise((r) => em.once(ev, r));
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


/** Engine.IO 4 / Socket.IO 4 over WebSocket: the handshake, namespaces, auth, events, acks and pings. */
async function socketIoServer() {
  const wss = new WebSocketServer({ port: base + 2, host: '127.0.0.1' });
  await once(wss, 'listening');
  const log = [];
  wss.on('connection', (ws, req) => {
    log.push({ url: req.url });
    ws.send('0' + JSON.stringify({ sid: 'eio1', pingInterval: 20000, pingTimeout: 1000, upgrades: [], maxPayload: 1e6 }));
    const ping = setInterval(() => ws.send('2'), 20000);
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


console.log('grpc', (await grpcServer()).port);
console.log('mqtt', (await broker()).port);
console.log('sio', (await socketIoServer()).port);
