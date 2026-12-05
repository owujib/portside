// A gRPC client on node:http2: unary, server streaming, client streaming and bidirectional calls, with the
// service definition from .proto text or from the server itself (gRPC server reflection, v1 or v1alpha).
import http2 from 'node:http2';
import zlib from 'node:zlib';
import { parseProtos, encode, decode, template, DESCRIPTOR_PROTO, descriptorsToProto } from './protobuf.js';

const STATUS = ['OK', 'CANCELLED', 'UNKNOWN', 'INVALID_ARGUMENT', 'DEADLINE_EXCEEDED', 'NOT_FOUND', 'ALREADY_EXISTS', 'PERMISSION_DENIED', 'RESOURCE_EXHAUSTED', 'FAILED_PRECONDITION', 'ABORTED', 'OUT_OF_RANGE', 'UNIMPLEMENTED', 'INTERNAL', 'UNAVAILABLE', 'DATA_LOSS', 'UNAUTHENTICATED'];
export const statusName = (code) => STATUS[code] || `status ${code}`;

/** "grpcs://host:443", "host:50051", "https://host" -> an http2 authority and whether it's TLS. */
export function grpcTarget(raw) {
  let s = String(raw || '').trim();
  let tls = false;
  const m = /^([a-z][a-z0-9+.-]*):\/\//i.exec(s);
  if (m) {
    tls = ['grpcs', 'https'].includes(m[1].toLowerCase());
    s = s.slice(m[0].length);
  }
  s = s.replace(/\/.*$/, '');
  if (!s) throw new Error('Enter the server address, e.g. grpc://localhost:50051');
  if (!/:\d+$/.test(s) && !s.startsWith('[')) s += tls ? ':443' : ':80';
  return { authority: `${tls ? 'https' : 'http'}://${s}`, tls, host: s };
}

const frame = (payload) => {
  const head = Buffer.alloc(5);
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
};

/** Splits the length-prefixed messages out of a gRPC response body as it arrives. */
function deframer(onMessage, encodingOf) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 5) {
      const len = buf.readUInt32BE(1);
      if (buf.length < 5 + len) break;
      let msg = buf.subarray(5, 5 + len);
      if (buf[0] === 1) msg = encodingOf() === 'deflate' ? zlib.inflateSync(msg) : zlib.gunzipSync(msg);
      buf = buf.subarray(5 + len);
      onMessage(Buffer.from(msg));
    }
  };
}

export class GrpcClient {
  constructor(address, { verifySSL = true, metadata = [], timeout = 15000 } = {}) {
    this.target = grpcTarget(address);
    this.metadata = metadata;
    this.timeout = timeout;
    this.session = http2.connect(this.target.authority, { rejectUnauthorized: verifySSL, ALPNProtocols: ['h2'] });
    this.session.on('error', () => {}); // reported through the calls and connected()
    this.root = null;
    this.services = [];
  }

  connected() {
    if (this.session.connected) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`Could not connect to ${this.target.host} in ${this.timeout / 1000} s`)), this.timeout);
      this.session.once('connect', () => (clearTimeout(t), resolve()));
      this.session.once('error', (e) => (clearTimeout(t), reject(new Error(e.code === 'ECONNREFUSED' ? `Connection refused by ${this.target.host}` : e.message))));
    });
  }

  close() {
    try {
      this.session.close();
      setTimeout(() => this.session.destroy(), 500).unref();
    } catch {}
  }

  /** Uses the services of .proto text (one file, or several joined). */
  useProto(texts) {
    this.root = parseProtos(texts);
    this.services = this.root.services;
    if (!this.services.length) throw new Error('The .proto has no services');
    return this.describe();
  }

  /** Asks the server for its services (server reflection). */
  async reflect() {
    const droot = parseProtos([DESCRIPTOR_PROTO, REFLECTION_PROTO]);
    let lastError;
    for (const svc of ['grpc.reflection.v1.ServerReflection', 'grpc.reflection.v1alpha.ServerReflection']) {
      try {
        const ask = (req) => this.rawCall(`/${svc}/ServerReflectionInfo`, [encode(droot, 'reflection.Request', req)]).then((rs) => rs.map((b) => decode(droot, 'reflection.Response', b, { defaults: false })));
        const [list] = await ask({ listServices: '' });
        if (list?.errorResponse) throw new Error(list.errorResponse.errorMessage || 'reflection error');
        const names = (list?.listServicesResponse?.service || []).map((s) => s.name).filter((n) => !n.startsWith('grpc.reflection.'));
        const files = new Map();
        const queue = [];
        for (const name of names) {
          const [r] = await ask({ fileContainingSymbol: name });
          if (r?.errorResponse) throw new Error(r.errorResponse.errorMessage);
          queue.push(...(r?.fileDescriptorResponse?.fileDescriptorProto || []));
          // the files they import, which may not have come with them
          while (queue.length) {
            const fd = decode(droot, 'google.protobuf.FileDescriptorProto', Buffer.from(queue.shift(), 'base64'), { defaults: false });
            if (files.has(fd.name)) continue;
            files.set(fd.name, fd);
            for (const dep of fd.dependency || []) {
              if (files.has(dep) || dep.startsWith('google/protobuf/')) continue;
              const [d] = await ask({ fileByFilename: dep });
              queue.push(...(d?.fileDescriptorResponse?.fileDescriptorProto || []));
            }
          }
        }
        const texts = descriptorsToProto([...files.values()].filter((f) => !String(f.name).startsWith('google/protobuf/')));
        this.root = parseProtos(texts.map((t) => t.text));
        this.services = this.root.services.filter((s) => names.includes(s.fullName));
        this.protoText = texts.map((t) => `// ${t.name}\n${t.text}`).join('\n\n');
        return this.describe();
      } catch (e) {
        lastError = e;
        if (!/UNIMPLEMENTED|unknown service/i.test(e.message)) break;
      }
    }
    throw new Error(/UNIMPLEMENTED|unknown service/i.test(lastError?.message) ? 'This server does not support reflection. Add its .proto file under Service definition.' : lastError?.message);
  }

  describe() {
    return this.services.map((s) => ({
      name: s.fullName,
      methods: s.methods.map((m) => ({
        name: m.name,
        path: `${s.fullName}/${m.name}`,
        input: m.input,
        output: m.output,
        clientStreaming: m.clientStreaming,
        serverStreaming: m.serverStreaming,
        template: JSON.stringify(template(this.root, m.input), null, 2),
      })),
    }));
  }

  method(path) {
    const [svc, name] = String(path).replace(/^\//, '').split('/');
    const s = this.services.find((x) => x.fullName === svc);
    const m = s?.methods.find((x) => x.name === name);
    if (!m) throw new Error(`Unknown method ${path}`);
    return m;
  }

  headers(path, metadata = []) {
    const h = { ':method': 'POST', ':path': path, 'content-type': 'application/grpc+proto', te: 'trailers', 'user-agent': 'portside-grpc/2' };
    for (const { key, value } of [...this.metadata, ...metadata]) {
      if (!key) continue;
      const k = key.toLowerCase();
      if (k.endsWith('-bin')) h[k] = Buffer.from(String(value)).toString('base64');
      else h[k] = h[k] ? [].concat(h[k], String(value)) : String(value);
    }
    return h;
  }

  /** A call with raw messages, all sent at once; resolves with the raw responses (used for reflection). */
  rawCall(path, messages) {
    return new Promise((resolve, reject) => {
      const out = [];
      const call = this.start(path, [], {
        onMessage: (b) => out.push(b),
        onEnd: (st) => (st.code === 0 ? resolve(out) : reject(new Error(`${statusName(st.code)}: ${st.message || ''}`))),
      }, { raw: true });
      for (const m of messages) call.write(m);
      call.end();
    });
  }

  /**
   * Starts a call. Events: onHeaders(headers), onMessage(json or buffer), onEnd({code, message, trailers}).
   * Returns { write(json), end(), cancel() }.
   */
  start(path, metadata, events, { raw = false, deadline = 0 } = {}) {
    const m = raw ? null : this.method(path);
    const stream = this.session.request(this.headers('/' + String(path).replace(/^\//, ''), metadata), { endStream: false });
    let encoding = 'identity';
    let headers = {};
    let ended = false;
    const finish = (st) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      events.onEnd?.(st);
    };
    const timer = deadline ? setTimeout(() => (stream.close(http2.constants.NGHTTP2_CANCEL), finish({ code: 4, message: `Deadline of ${deadline} ms exceeded`, trailers: {} })), deadline) : null;
    const push = deframer((buf) => {
      try {
        events.onMessage?.(raw ? buf : decode(this.root, m.output, buf), buf.length);
      } catch (e) {
        events.onError?.(new Error(`Could not decode the response as ${m.output}: ${e.message}`));
      }
    }, () => encoding);
    stream.on('response', (h) => {
      headers = h;
      encoding = h['grpc-encoding'] || 'identity';
      events.onHeaders?.(h);
      // a trailers-only response: the status is in the headers
      if (h['grpc-status'] !== undefined && h[':status'] && stream.endAfterHeaders) finish(statusOf(h));
    });
    stream.on('data', (chunk) => {
      try {
        push(chunk);
      } catch (e) {
        events.onError?.(e);
      }
    });
    stream.on('trailers', (t) => finish(statusOf(t)));
    stream.on('close', () => {
      if (ended) return;
      if (headers['grpc-status'] !== undefined) return finish(statusOf(headers));
      const http = headers[':status'];
      finish({ code: http && http !== 200 ? 2 : 14, message: http && http !== 200 ? `HTTP ${http}: not a gRPC response` : stream.rstCode ? `Stream closed (code ${stream.rstCode})` : 'The connection closed before the call finished', trailers: {} });
    });
    stream.on('error', (e) => finish({ code: 14, message: e.message, trailers: {} }));
    return {
      write: (msg) => stream.write(frame(raw ? msg : encode(this.root, m.input, typeof msg === 'string' ? JSON.parse(msg || '{}') : msg))),
      end: () => stream.end(),
      cancel: () => {
        stream.close(http2.constants.NGHTTP2_CANCEL);
        finish({ code: 1, message: 'Cancelled', trailers: {} });
      },
      get method() {
        return m;
      },
    };
  }
}

const statusOf = (t) => {
  const code = Number(t['grpc-status'] ?? 2);
  let message = t['grpc-message'] || '';
  try {
    message = decodeURIComponent(message);
  } catch {}
  const trailers = Object.fromEntries(Object.entries(t).filter(([k]) => !k.startsWith(':') && k !== 'grpc-status' && k !== 'grpc-message'));
  return { code, message, trailers };
};

// the reflection service, both versions have the same messages (only the package differs)
const REFLECTION_PROTO = `
syntax = "proto3";
package reflection;
message Request {
  string host = 1;
  oneof message_request { string file_by_filename = 3; string file_containing_symbol = 4; string list_services = 7; }
}
message Response {
  string valid_host = 1;
  oneof message_response {
    FileDescriptorResponse file_descriptor_response = 4;
    ListServiceResponse list_services_response = 6;
    ErrorResponse error_response = 7;
  }
}
message FileDescriptorResponse { repeated bytes file_descriptor_proto = 1; }
message ListServiceResponse { repeated ServiceResponse service = 1; }
message ServiceResponse { string name = 1; }
message ErrorResponse { int32 error_code = 1; string error_message = 2; }
`;
