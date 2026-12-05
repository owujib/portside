// Protocol Buffers without a code generator: parses .proto text (proto2 and proto3), and encodes and decodes
// messages to and from their JSON form (the proto3 JSON mapping: lowerCamelCase names, 64-bit integers as
// strings, enums by name, bytes as base64, and the well-known types as their JSON values).

// ---------------- parsing .proto text ----------------

function tokenize(src) {
  const out = [];
  const re = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|([A-Za-z_][\w.]*|\.[A-Za-z_][\w.]*)|(-?(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|inf|nan))|([{}\[\]()<>;=,:\-+.\/])/y;
  let m;
  re.lastIndex = 0;
  while (re.lastIndex < src.length) {
    const at = re.lastIndex;
    m = re.exec(src);
    if (!m) throw new Error(`Unexpected character "${src[at]}" in the .proto at line ${src.slice(0, at).split('\n').length}`);
    if (m[1]) out.push({ t: 'str', v: m[1].slice(1, -1).replace(/\\(.)/g, '$1') });
    else if (m[2]) out.push({ t: 'id', v: m[2] });
    else if (m[3]) out.push({ t: 'num', v: m[3] });
    else if (m[4]) out.push({ t: 'sym', v: m[4] });
  }
  return out;
}

const SCALARS = new Set(['double', 'float', 'int32', 'int64', 'uint32', 'uint64', 'sint32', 'sint64', 'fixed32', 'fixed64', 'sfixed32', 'sfixed64', 'bool', 'string', 'bytes']);
const camel = (s) => s.replace(/_([a-z0-9])/g, (m, c) => c.toUpperCase());

/** A set of .proto files: messages, enums and services by full name. */
export class Root {
  constructor() {
    this.types = new Map(); // full name (no leading dot) -> message or enum
    this.services = [];
    this.pending = []; // fields whose type names resolve once every file is in
  }

  /** Adds the text of one .proto file (call resolve() after the last one). */
  addProto(text) {
    const tk = tokenize(text);
    let i = 0;
    const peek = (o = 0) => tk[i + o];
    const next = () => tk[i++];
    const is = (v) => tk[i]?.v === v;
    const eat = (v) => {
      const t = next();
      if (!t || t.v !== v) throw new Error(`Expected "${v}" in the .proto, found "${t ? t.v : 'the end'}"`);
      return t;
    };
    const skipStatement = () => {
      let depth = 0;
      while (i < tk.length) {
        const t = next();
        if (t.v === '{') depth++;
        else if (t.v === '}') {
          if (--depth <= 0 && depth === 0) {
            if (is(';')) next();
            return;
          }
        } else if (t.v === ';' && depth === 0) return;
      }
    };
    const fieldOptions = () => {
      const opts = {};
      if (!is('[')) return opts;
      next();
      let depth = 1;
      let key = null;
      while (i < tk.length && depth) {
        const t = next();
        if (t.v === '[' || t.v === '{') depth++;
        else if (t.v === ']' || t.v === '}') depth--;
        else if (depth === 1 && t.t === 'id' && peek()?.v === '=') {
          key = t.v;
          next();
          const v = next();
          opts[key] = v.v;
        }
      }
      return opts;
    };
    let pkg = '';
    const full = (scope, name) => (scope ? `${scope}.${name}` : name);

    const parseEnum = (scope) => {
      const name = next().v;
      const e = { kind: 'enum', name, fullName: full(scope, name), values: {}, byNumber: {} };
      eat('{');
      while (!is('}')) {
        const t = peek();
        if (t.v === 'option' || t.v === 'reserved') skipStatement();
        else if (t.v === ';') next();
        else {
          const vname = next().v;
          eat('=');
          let n = next().v;
          if (n === '-') n = '-' + next().v;
          fieldOptions();
          eat(';');
          const num = Number(n);
          e.values[vname] = num;
          if (!(num in e.byNumber)) e.byNumber[num] = vname;
        }
      }
      eat('}');
      if (is(';')) next();
      this.types.set(e.fullName, e);
      return e;
    };

    const parseField = (msg, scope, label, oneof) => {
      let type = next().v;
      let map = null;
      if (type === 'map') {
        eat('<');
        const key = next().v;
        eat(',');
        const value = next().v;
        eat('>');
        map = { key, value };
        type = 'map';
      }
      const name = next().v;
      eat('=');
      const number = Number(next().v);
      const opts = fieldOptions();
      eat(';');
      const f = { name, jsonName: opts.json_name || camel(name), number, type, repeated: label === 'repeated', optional: label === 'optional', oneof: oneof || null, map, packed: opts.packed, scope, syntax: msg.syntax };
      if (map) {
        f.repeated = true;
        this.pending.push([f, 'mapValue', map.value, scope]);
      } else if (!SCALARS.has(type)) this.pending.push([f, 'type', type, scope]);
      msg.fields.push(f);
    };

    const parseMessage = (scope, syntax) => {
      const name = next().v;
      const m = { kind: 'message', name, fullName: full(scope, name), fields: [], syntax, oneofs: [] };
      this.types.set(m.fullName, m);
      eat('{');
      while (!is('}')) {
        const t = peek();
        if (!t) throw new Error(`Unclosed message ${name} in the .proto`);
        if (t.v === ';') next();
        else if (t.v === 'message') {
          next();
          parseMessage(m.fullName, syntax);
        } else if (t.v === 'enum') {
          next();
          parseEnum(m.fullName);
        } else if (['option', 'reserved', 'extensions', 'extend'].includes(t.v)) skipStatement();
        else if (t.v === 'oneof') {
          next();
          const oname = next().v;
          m.oneofs.push(oname);
          eat('{');
          while (!is('}')) {
            if (is('option')) skipStatement();
            else if (is(';')) next();
            else parseField(m, m.fullName, '', oname);
          }
          eat('}');
        } else if (t.v === 'group') throw new Error('proto2 groups are not supported');
        else if (['repeated', 'optional', 'required'].includes(t.v)) {
          next();
          parseField(m, m.fullName, t.v);
        } else parseField(m, m.fullName, '');
      }
      eat('}');
      if (is(';')) next();
      return m;
    };

    const parseService = () => {
      const name = next().v;
      const s = { name, fullName: full(pkg, name), methods: [] };
      eat('{');
      while (!is('}')) {
        const t = peek();
        if (t.v === 'rpc') {
          next();
          const mname = next().v;
          eat('(');
          const cs = is('stream') && peek(1)?.t === 'id' && peek(1)?.v !== ')' ? (next(), true) : false;
          const input = next().v;
          eat(')');
          eat('returns');
          eat('(');
          const ss = is('stream') && peek(1)?.t === 'id' && peek(1)?.v !== ')' ? (next(), true) : false;
          const output = next().v;
          eat(')');
          const method = { name: mname, input, output, clientStreaming: cs, serverStreaming: ss };
          this.pending.push([method, 'input', input, pkg], [method, 'output', output, pkg]);
          s.methods.push(method);
          if (is('{')) skipStatement();
          else eat(';');
        } else skipStatement();
      }
      eat('}');
      if (is(';')) next();
      this.services.push(s);
    };

    let syntax = 'proto2';
    while (i < tk.length) {
      const t = next();
      if (t.v === ';') continue;
      if (t.v === 'syntax') {
        eat('=');
        syntax = next().v;
        eat(';');
      } else if (t.v === 'edition') {
        eat('=');
        next();
        syntax = 'proto3'; // editions behave like proto3 for what we do here
        eat(';');
      } else if (t.v === 'package') {
        pkg = next().v;
        eat(';');
      } else if (t.v === 'import' || t.v === 'option' || t.v === 'extend') {
        i--;
        skipStatement();
      } else if (t.v === 'message') parseMessage(pkg, syntax);
      else if (t.v === 'enum') parseEnum(pkg);
      else if (t.v === 'service') parseService();
      else throw new Error(`Unexpected "${t.v}" in the .proto`);
    }
    return this;
  }

  /** Resolves type names the protobuf way: innermost scope first, then outwards. */
  lookup(name, scope) {
    if (name.startsWith('.')) return this.types.get(name.slice(1));
    const parts = scope ? scope.split('.') : [];
    for (let n = parts.length; n >= 0; n--) {
      const t = this.types.get([...parts.slice(0, n), name].join('.'));
      if (t) return t;
    }
    return null;
  }

  resolve() {
    for (const [obj, key, name, scope] of this.pending) {
      if (key === 'mapValue' && SCALARS.has(name)) continue;
      const t = this.lookup(name, scope);
      if (!t) throw new Error(`Unknown type "${name}" in the .proto${scope ? ` (in ${scope})` : ''}. Add the .proto file that defines it.`);
      if (key === 'mapValue') obj.map.value = t.fullName;
      else obj[key] = t.fullName;
      if (key === 'type' && t.kind === 'enum') obj.enum = true;
      if (key === 'mapValue' && t.kind === 'enum') obj.map.enum = true;
    }
    this.pending = [];
    return this;
  }

  type(name) {
    const t = this.types.get(String(name).replace(/^\./, ''));
    if (!t) throw new Error(`Unknown message type ${name}`);
    return t;
  }
}

// the well-known types, so imports of google/protobuf/*.proto resolve without the files
const WELL_KNOWN = `
syntax = "proto3";
package google.protobuf;
message Empty {}
message Timestamp { int64 seconds = 1; int32 nanos = 2; }
message Duration { int64 seconds = 1; int32 nanos = 2; }
message DoubleValue { double value = 1; }
message FloatValue { float value = 1; }
message Int64Value { int64 value = 1; }
message UInt64Value { uint64 value = 1; }
message Int32Value { int32 value = 1; }
message UInt32Value { uint32 value = 1; }
message BoolValue { bool value = 1; }
message StringValue { string value = 1; }
message BytesValue { bytes value = 1; }
message FieldMask { repeated string paths = 1; }
message Any { string type_url = 1; bytes value = 2; }
message Struct { map<string, Value> fields = 1; }
message Value {
  oneof kind { NullValue null_value = 1; double number_value = 2; string string_value = 3; bool bool_value = 4; Struct struct_value = 5; ListValue list_value = 6; }
}
enum NullValue { NULL_VALUE = 0; }
message ListValue { repeated Value values = 1; }
`;

/** Parses one or more .proto texts (with the well-known types available). */
export function parseProtos(texts) {
  const root = new Root().addProto(WELL_KNOWN);
  for (const t of [].concat(texts)) if (String(t || '').trim()) root.addProto(String(t));
  return root.resolve();
}

// ---------------- wire format ----------------

class Writer {
  constructor() {
    this.parts = [];
  }
  varint(v) {
    let n = BigInt.asUintN(64, BigInt(v));
    const bytes = [];
    do {
      let b = Number(n & 0x7fn);
      n >>= 7n;
      if (n) b |= 0x80;
      bytes.push(b);
    } while (n);
    this.parts.push(Buffer.from(bytes));
  }
  tag(num, wire) {
    this.varint((num << 3) | wire);
  }
  bytes(buf) {
    this.varint(buf.length);
    this.parts.push(buf);
  }
  fixed32(v, kind) {
    const b = Buffer.alloc(4);
    if (kind === 'float') b.writeFloatLE(v);
    else if (kind === 'sfixed32') b.writeInt32LE(v);
    else b.writeUInt32LE(v >>> 0);
    this.parts.push(b);
  }
  fixed64(v, kind) {
    const b = Buffer.alloc(8);
    if (kind === 'double') b.writeDoubleLE(v);
    else if (kind === 'sfixed64') b.writeBigInt64LE(BigInt(v));
    else b.writeBigUInt64LE(BigInt.asUintN(64, BigInt(v)));
    this.parts.push(b);
  }
  finish() {
    return Buffer.concat(this.parts);
  }
}

class Reader {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
  }
  get done() {
    return this.pos >= this.buf.length;
  }
  varint() {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      if (this.pos >= this.buf.length) throw new Error('Truncated protobuf message');
      const b = this.buf[this.pos++];
      result |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return result;
      shift += 7n;
      if (shift > 70n) throw new Error('Bad varint in protobuf message');
    }
  }
  bytes() {
    const n = Number(this.varint());
    if (this.pos + n > this.buf.length) throw new Error('Truncated protobuf message');
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  take(n) {
    if (this.pos + n > this.buf.length) throw new Error('Truncated protobuf message');
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.take(8);
    else if (wire === 2) this.bytes();
    else if (wire === 5) this.take(4);
    else throw new Error(`Unsupported wire type ${wire}`);
  }
}

const WIRE = { double: 1, float: 5, fixed32: 5, sfixed32: 5, fixed64: 1, sfixed64: 1, string: 2, bytes: 2 };
const wireOf = (type, isEnum) => (isEnum ? 0 : WIRE[type] ?? (SCALARS.has(type) ? 0 : 2));
const LONG = new Set(['int64', 'uint64', 'sint64', 'fixed64', 'sfixed64']);
const zigzag = (v, bits) => (bits === 64 ? (BigInt(v) << 1n) ^ (BigInt(v) >> 63n) : ((v << 1) ^ (v >> 31)) >>> 0);

// ---------------- JSON <-> message ----------------

const toInt = (v, field) => {
  if (typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v))) v = Number(v);
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${field}: expected a number, got ${JSON.stringify(v)}`);
  return Math.trunc(v);
};
const toLong = (v, field) => {
  try {
    return BigInt(typeof v === 'number' ? Math.trunc(v) : String(v).trim());
  } catch {
    throw new Error(`${field}: expected an integer, got ${JSON.stringify(v)}`);
  }
};
const toFloat = (v, field) => {
  if (v === 'NaN' || v === 'Infinity' || v === '-Infinity') return Number(v);
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || isNaN(n)) throw new Error(`${field}: expected a number, got ${JSON.stringify(v)}`);
  return n;
};

function writeScalar(w, type, v, path) {
  switch (type) {
    case 'double':
    case 'float':
      return type === 'double' ? w.fixed64(toFloat(v, path), 'double') : w.fixed32(toFloat(v, path), 'float');
    case 'fixed32':
    case 'sfixed32':
      return w.fixed32(toInt(v, path), type);
    case 'fixed64':
    case 'sfixed64':
      return w.fixed64(toLong(v, path), type);
    case 'int32':
    case 'uint32':
      return w.varint(toInt(v, path));
    case 'int64':
    case 'uint64':
      return w.varint(toLong(v, path));
    case 'sint32':
      return w.varint(zigzag(toInt(v, path), 32));
    case 'sint64':
      return w.varint(zigzag(toLong(v, path), 64));
    case 'bool':
      if (typeof v !== 'boolean' && v !== 'true' && v !== 'false') throw new Error(`${path}: expected true or false, got ${JSON.stringify(v)}`);
      return w.varint(v === true || v === 'true' ? 1 : 0);
    case 'string':
      return w.bytes(Buffer.from(String(v), 'utf8'));
    case 'bytes':
      return w.bytes(Buffer.from(String(v), 'base64'));
  }
}

function enumNumber(root, typeName, v, path) {
  const e = root.type(typeName);
  if (typeof v === 'number') return v;
  if (v === null) return 0;
  if (String(v) in e.values) return e.values[v];
  if (/^-?\d+$/.test(String(v))) return Number(v);
  throw new Error(`${path}: "${v}" is not one of ${Object.keys(e.values).join(', ')}`);
}

const WKT = 'google.protobuf.';

// well-known types written from their JSON form
function wellKnownToMessage(root, name, v, path) {
  const short = name.slice(WKT.length);
  if (short === 'Timestamp' && typeof v === 'string') {
    const ms = Date.parse(v);
    if (isNaN(ms)) throw new Error(`${path}: "${v}" is not an RFC 3339 date`);
    const frac = /\.(\d+)/.exec(v)?.[1] || '';
    const nanos = frac ? Number(frac.padEnd(9, '0').slice(0, 9)) : 0;
    return { seconds: String(Math.floor(ms / 1000)), nanos };
  }
  if (short === 'Duration' && typeof v === 'string') {
    const m = /^(-?)(\d+)(?:\.(\d+))?s$/.exec(v.trim());
    if (!m) throw new Error(`${path}: "${v}" is not a duration like "1.5s"`);
    const nanos = Number((m[3] || '').padEnd(9, '0').slice(0, 9));
    return { seconds: m[1] + m[2], nanos: m[1] ? -nanos : nanos };
  }
  if (short.endsWith('Value') && !['Value', 'ListValue'].includes(short) && root.type(name).fields.length === 1 && (v === null || typeof v !== 'object')) return { value: v };
  if (short === 'FieldMask' && typeof v === 'string') return { paths: v.split(',').filter(Boolean) };
  // Struct, Value and ListValue: one level at a time; the values inside go through here again as they're written
  if (short === 'Struct' && v && typeof v === 'object' && !Array.isArray(v)) return { fields: v };
  if (short === 'ListValue' && Array.isArray(v)) return { values: v };
  if (short === 'Value')
    return v === null || v === undefined
      ? { nullValue: 'NULL_VALUE' }
      : typeof v === 'number'
        ? { numberValue: v }
        : typeof v === 'string'
          ? { stringValue: v }
          : typeof v === 'boolean'
            ? { boolValue: v }
            : Array.isArray(v)
              ? { listValue: v }
              : { structValue: v };
  return null;
}

/** Encodes the JSON form of a message. */
export function encode(root, typeName, obj, path = '') {
  const t = root.type(typeName);
  if (t.fullName.startsWith(WKT)) {
    const wk = wellKnownToMessage(root, t.fullName, obj, path || t.name);
    if (wk) obj = wk;
  }
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) throw new Error(`${path || t.name}: expected an object for ${t.name}`);
  const w = new Writer();
  const byName = new Map();
  for (const f of t.fields) byName.set(f.jsonName, f).set(f.name, f);
  for (const [k, v] of Object.entries(obj)) {
    const f = byName.get(k);
    const p = path ? `${path}.${k}` : k;
    if (!f) throw new Error(`${p}: ${t.name} has no field "${k}" (fields: ${t.fields.map((x) => x.jsonName).join(', ') || 'none'})`);
    if (v === null && !(f.type === `${WKT}Value`)) continue;
    if (f.map) {
      for (const [mk, mv] of Object.entries(v || {})) {
        const e = new Writer();
        const keyType = f.map.key;
        e.tag(1, wireOf(keyType));
        writeScalar(e, keyType, keyType === 'bool' ? mk === 'true' : mk, `${p}.${mk}`);
        writeOne(root, e, 2, f.map.value, !!f.map.enum, mv, `${p}.${mk}`);
        w.tag(f.number, 2);
        w.bytes(e.finish());
      }
    } else if (f.repeated) {
      if (!Array.isArray(v)) throw new Error(`${p}: expected a list`);
      const packable = (SCALARS.has(f.type) && !['string', 'bytes'].includes(f.type)) || f.enum;
      if (packable && f.packed !== 'false' && (f.syntax === 'proto3' || f.packed === 'true')) {
        const e = new Writer();
        for (const [i, x] of v.entries()) f.enum ? e.varint(enumNumber(root, f.type, x, `${p}[${i}]`)) : writeScalar(e, f.type, x, `${p}[${i}]`);
        w.tag(f.number, 2);
        w.bytes(e.finish());
      } else for (const [i, x] of v.entries()) writeOne(root, w, f.number, f.type, !!f.enum, x, `${p}[${i}]`);
    } else writeOne(root, w, f.number, f.type, !!f.enum, v, p);
  }
  return w.finish();
}

function writeOne(root, w, number, type, isEnum, v, path) {
  if (isEnum) {
    w.tag(number, 0);
    return w.varint(enumNumber(root, type, v, path));
  }
  if (SCALARS.has(type)) {
    w.tag(number, wireOf(type));
    return writeScalar(w, type, v, path);
  }
  w.tag(number, 2);
  w.bytes(encode(root, type, v, path));
}

function readScalar(r, type, wire) {
  switch (type) {
    case 'double':
      return r.take(8).readDoubleLE();
    case 'float':
      return Math.fround(r.take(4).readFloatLE());
    case 'fixed32':
      return r.take(4).readUInt32LE();
    case 'sfixed32':
      return r.take(4).readInt32LE();
    case 'fixed64':
      return r.take(8).readBigUInt64LE().toString();
    case 'sfixed64':
      return r.take(8).readBigInt64LE().toString();
    case 'int32':
      return Number(BigInt.asIntN(32, r.varint()));
    case 'uint32':
      return Number(BigInt.asUintN(32, r.varint()));
    case 'int64':
      return BigInt.asIntN(64, r.varint()).toString();
    case 'uint64':
      return BigInt.asUintN(64, r.varint()).toString();
    case 'sint32': {
      const n = Number(BigInt.asUintN(32, r.varint()));
      return (n >>> 1) ^ -(n & 1);
    }
    case 'sint64': {
      const n = BigInt.asUintN(64, r.varint());
      return ((n >> 1n) ^ -(n & 1n)).toString();
    }
    case 'bool':
      return r.varint() !== 0n;
    case 'string':
      return r.bytes().toString('utf8');
    case 'bytes':
      return Buffer.from(r.bytes()).toString('base64');
  }
  return wire;
}

const defaultOf = (root, f) => {
  if (f.map) return {};
  if (f.repeated) return [];
  if (f.enum) return root.type(f.type).byNumber[0] ?? 0;
  if (!SCALARS.has(f.type)) return undefined;
  if (f.type === 'bool') return false;
  if (f.type === 'string' || f.type === 'bytes') return '';
  return LONG.has(f.type) ? '0' : 0;
};

/** Decodes a message to its JSON form. opts.defaults: include proto3 fields left at their default (on by default). */
export function decode(root, typeName, buf, opts = {}) {
  const t = root.type(typeName);
  const r = new Reader(buf);
  const out = {};
  const byNumber = new Map(t.fields.map((f) => [f.number, f]));
  while (!r.done) {
    const key = Number(r.varint());
    const num = key >>> 3;
    const wire = key & 7;
    const f = byNumber.get(num);
    if (!f) {
      r.skip(wire);
      continue;
    }
    if (f.map) {
      const entry = new Reader(r.bytes());
      let k = f.map.key === 'bool' ? false : f.map.key === 'string' ? '' : 0;
      let v;
      while (!entry.done) {
        const ek = Number(entry.varint());
        if (ek >>> 3 === 1) k = readScalar(entry, f.map.key, ek & 7);
        else if (ek >>> 3 === 2) v = readValue(root, entry, f.map.value, !!f.map.enum, ek & 7, opts);
        else entry.skip(ek & 7);
      }
      (out[f.jsonName] ||= {})[String(k)] = v ?? (SCALARS.has(f.map.value) ? defaultOf(root, { type: f.map.value }) : f.map.enum ? root.type(f.map.value).byNumber[0] : {});
      continue;
    }
    const packed = wire === 2 && (f.enum || (SCALARS.has(f.type) && !['string', 'bytes'].includes(f.type)));
    if (packed) {
      const inner = new Reader(r.bytes());
      const list = (out[f.jsonName] ||= []);
      while (!inner.done) list.push(readValue(root, inner, f.type, !!f.enum, wireOf(f.type, f.enum), opts));
      continue;
    }
    const v = readValue(root, r, f.type, !!f.enum, wire, opts);
    if (f.repeated) (out[f.jsonName] ||= []).push(v);
    else {
      if (f.oneof) for (const o of t.fields) if (o.oneof === f.oneof && o !== f) delete out[o.jsonName];
      out[f.jsonName] = v;
    }
  }
  if (opts.defaults !== false)
    for (const f of t.fields) if (!(f.jsonName in out) && !f.oneof && !f.optional && (f.repeated || f.syntax === 'proto3')) {
      const d = defaultOf(root, f);
      if (d !== undefined) out[f.jsonName] = d;
    }
  return t.fullName.startsWith(WKT) ? wellKnownToJson(t.fullName, out) : out;
}

function readValue(root, r, type, isEnum, wire, opts) {
  if (isEnum) {
    const n = Number(BigInt.asIntN(32, r.varint()));
    return root.type(type).byNumber[n] ?? n;
  }
  if (SCALARS.has(type)) return readScalar(r, type, wire);
  return decode(root, type, r.bytes(), opts);
}

function wellKnownToJson(name, m) {
  switch (name.slice(WKT.length)) {
    case 'Timestamp': {
      const ms = Number(m.seconds || 0) * 1000 + Math.floor((m.nanos || 0) / 1e6);
      return new Date(ms).toISOString();
    }
    case 'Duration': {
      const s = BigInt(m.seconds || 0);
      const n = Math.abs(m.nanos || 0);
      return `${s < 0n || (m.nanos || 0) < 0 ? '-' : ''}${(s < 0n ? -s : s).toString()}${n ? '.' + String(n).padStart(9, '0').replace(/0+$/, '') : ''}s`;
    }
    case 'Empty':
      return {};
    case 'FieldMask':
      return (m.paths || []).join(',');
    case 'Struct':
      return m.fields || {};
    case 'ListValue':
      return m.values || [];
    case 'Value': {
      if ('nullValue' in m) return null;
      for (const k of ['numberValue', 'stringValue', 'boolValue', 'structValue', 'listValue']) if (k in m) return m[k];
      return null;
    }
    case 'Any':
      return { '@type': m.typeUrl, value: m.value };
    default:
      return 'value' in m && Object.keys(m).length === 1 ? m.value : m;
  }
}

/** A JSON message with every field at a sample value, to start from in the editor. */
export function template(root, typeName, depth = 0) {
  const t = root.type(typeName);
  if (t.fullName.startsWith(WKT)) {
    const short = t.fullName.slice(WKT.length);
    if (short === 'Timestamp') return new Date(0).toISOString();
    if (short === 'Duration') return '1s';
    if (short === 'Empty') return {};
    if (short === 'Struct') return {};
    if (short === 'Value') return null;
    if (short === 'ListValue') return [];
    if (short === 'FieldMask') return '';
    if (t.fields.length === 1 && t.fields[0].name === 'value') return defaultOf(root, t.fields[0]) ?? null;
  }
  const out = {};
  const oneofs = new Set();
  for (const f of t.fields) {
    if (f.oneof) {
      if (oneofs.has(f.oneof)) continue;
      oneofs.add(f.oneof);
    }
    if (f.map) out[f.jsonName] = {};
    else if (!SCALARS.has(f.type) && !f.enum) {
      const v = depth < 4 ? template(root, f.type, depth + 1) : {};
      out[f.jsonName] = f.repeated ? [v] : v;
    } else {
      const v = defaultOf(root, { ...f, repeated: false });
      out[f.jsonName] = f.repeated ? [v] : v;
    }
  }
  return out;
}

// ---------------- descriptors (for server reflection) ----------------

// enough of google/protobuf/descriptor.proto to read what a server sends over reflection
export const DESCRIPTOR_PROTO = `
syntax = "proto2";
package google.protobuf;
message FileDescriptorProto {
  optional string name = 1; optional string package = 2; repeated string dependency = 3;
  repeated DescriptorProto message_type = 4; repeated EnumDescriptorProto enum_type = 5;
  repeated ServiceDescriptorProto service = 6; optional string syntax = 12; optional string edition_str = 13;
}
message DescriptorProto {
  optional string name = 1; repeated FieldDescriptorProto field = 2; repeated DescriptorProto nested_type = 3;
  repeated EnumDescriptorProto enum_type = 4; repeated OneofDescriptorProto oneof_decl = 8; optional MessageOptions options = 7;
}
message MessageOptions { optional bool map_entry = 7; }
message FieldDescriptorProto {
  optional string name = 1; optional int32 number = 3; optional int32 label = 4; optional int32 type = 5;
  optional string type_name = 6; optional int32 oneof_index = 9; optional string json_name = 10;
  optional FieldOptions options = 8; optional bool proto3_optional = 17;
}
message FieldOptions { optional bool packed = 2; }
message OneofDescriptorProto { optional string name = 1; }
message EnumDescriptorProto { optional string name = 1; repeated EnumValueDescriptorProto value = 2; }
message EnumValueDescriptorProto { optional string name = 1; optional int32 number = 2; }
message ServiceDescriptorProto { optional string name = 1; repeated MethodDescriptorProto method = 2; }
message MethodDescriptorProto {
  optional string name = 1; optional string input_type = 2; optional string output_type = 3;
  optional bool client_streaming = 5; optional bool server_streaming = 6;
}
`;
const FIELD_TYPES = { 1: 'double', 2: 'float', 3: 'int64', 4: 'uint64', 5: 'int32', 6: 'fixed64', 7: 'fixed32', 8: 'bool', 9: 'string', 11: 'message', 12: 'bytes', 13: 'uint32', 14: 'enum', 15: 'sfixed32', 16: 'sfixed64', 17: 'sint32', 18: 'sint64' };

/** Turns decoded FileDescriptorProtos (JSON form) into .proto text, so they go through the same parser. */
export function descriptorsToProto(files) {
  return files.map((fd) => {
    const syntax = fd.syntax === 'proto3' || fd.syntax === 'editions' ? 'proto3' : 'proto2';
    const lines = [`syntax = "${syntax}";`];
    if (fd.package) lines.push(`package ${fd.package};`);
    const enumText = (e, ind) => `${ind}enum ${e.name} {\n${(e.value || []).map((v) => `${ind}  ${v.name} = ${v.number ?? 0};`).join('\n')}\n${ind}}`;
    const msgText = (m, ind) => {
      const body = [];
      const maps = new Map((m.nestedType || []).filter((n) => n.options?.mapEntry).map((n) => [n.name, n]));
      for (const n of m.nestedType || []) if (!n.options?.mapEntry) body.push(msgText(n, ind + '  '));
      for (const e of m.enumType || []) body.push(enumText(e, ind + '  '));
      const typeOf = (f) => (f.type === 11 || f.type === 14 ? f.typeName : FIELD_TYPES[f.type] || 'bytes');
      const fieldText = (f) => {
        const short = String(f.typeName || '').split('.').pop();
        const entry = f.type === 11 && f.label === 3 && maps.get(short);
        const opts = [f.jsonName && f.jsonName !== camel(f.name) ? `json_name = "${f.jsonName}"` : '', f.options?.packed === false ? 'packed = false' : f.options?.packed ? 'packed = true' : ''].filter(Boolean);
        const o = opts.length ? ` [${opts.join(', ')}]` : '';
        if (entry) {
          const [k, v] = [entry.field.find((x) => x.number === 1), entry.field.find((x) => x.number === 2)];
          return `map<${typeOf(k)}, ${typeOf(v)}> ${f.name} = ${f.number}${o};`;
        }
        const label = f.label === 3 ? 'repeated ' : f.label === 2 ? 'required ' : f.proto3Optional || (syntax === 'proto2' && f.label === 1) ? 'optional ' : '';
        return `${label}${typeOf(f)} ${f.name} = ${f.number}${o};`;
      };
      const oneofs = (m.oneofDecl || []).map((o) => o.name);
      const real = new Set();
      for (const f of m.field || []) if (f.oneofIndex !== undefined && !f.proto3Optional) real.add(f.oneofIndex);
      for (const f of m.field || []) if (f.oneofIndex === undefined || f.proto3Optional || !real.has(f.oneofIndex)) body.push(ind + '  ' + fieldText(f));
      for (const idx of real) body.push(`${ind}  oneof ${oneofs[idx]} {\n${(m.field || []).filter((f) => f.oneofIndex === idx && !f.proto3Optional).map((f) => ind + '    ' + fieldText(f)).join('\n')}\n${ind}  }`);
      return `${ind}message ${m.name} {\n${body.join('\n')}\n${ind}}`;
    };
    for (const m of fd.messageType || []) lines.push(msgText(m, ''));
    for (const e of fd.enumType || []) lines.push(enumText(e, ''));
    for (const s of fd.service || [])
      lines.push(
        `service ${s.name} {\n${(s.method || [])
          .map((m) => `  rpc ${m.name} (${m.clientStreaming ? 'stream ' : ''}${m.inputType}) returns (${m.serverStreaming ? 'stream ' : ''}${m.outputType});`)
          .join('\n')}\n}`
      );
    return { name: fd.name, text: lines.join('\n') };
  });
}
