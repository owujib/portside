// Data model shared by server and client.

export const uid = () =>
  globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2);

export const USER_AGENT = 'Dispatch/2 (self-hosted API client)';

/** Headers Dispatch adds automatically (Postman's "hidden" headers). locked = cannot be turned off. */
export const AUTO_HEADERS = [
  { key: 'Content-Type', locked: false },
  { key: 'Content-Length', locked: true },
  { key: 'Host', locked: true },
  { key: 'User-Agent', locked: false },
  { key: 'Accept', locked: false },
  { key: 'Accept-Encoding', locked: false },
  { key: 'Cache-Control', locked: false },
];

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE', 'CONNECT'];

export const kv = (key = '', value = '', extra = {}) => ({ id: uid(), key, value, enabled: true, description: '', ...extra });

export const defaultBody = () => ({
  mode: 'none', // none | raw | urlencoded | formdata | binary | graphql
  raw: '',
  rawLang: 'json', // json | text | xml | html | javascript
  urlencoded: [],
  formdata: [], // {key, value, type: 'text'|'file', fileId, fileName, contentType}
  binary: null, // {fileId, fileName}
  graphql: { query: '', variables: '' },
});

export const defaultSettings = () => ({
  followRedirects: true,
  maxRedirects: 10,
  verifySSL: true,
  timeout: 0, // ms, 0 = global default
  disableCookies: false,
  followOriginalMethod: false,
  followAuthHeader: false,
  removeRefererOnRedirect: false,
  encodeUrl: true,
  disabledTlsProtocols: [],
  ciphers: '',
});

export function newRequest(partial = {}) {
  return normalizeRequest({ id: uid(), type: 'request', name: 'New Request', ...partial });
}

export function normalizeRequest(r) {
  return {
    id: r.id || uid(),
    type: 'request',
    name: r.name ?? 'New Request',
    description: r.description ?? '',
    method: (r.method || 'GET').toUpperCase(),
    url: r.url ?? '',
    params: r.params ?? [],
    pathVars: r.pathVars ?? [],
    headers: r.headers ?? [],
    body: { ...defaultBody(), ...(r.body || {}), graphql: { query: '', variables: '', ...(r.body?.graphql || {}) } },
    auth: r.auth ?? { type: 'inherit' },
    scripts: { pre: '', test: '', ...(r.scripts || {}) },
    settings: { ...defaultSettings(), ...(r.settings || {}) },
    disabledAutoHeaders: r.disabledAutoHeaders ?? [], // lower-case names of auto headers turned off
    examples: r.examples ?? [],
    // set by an OpenAPI import, so a re-import of the spec can merge instead of duplicating
    ...(r.specOp ? { specOp: r.specOp, specBase: r.specBase } : {}),
  };
}

// The protocols of a connection item (type 'ws'): a plain WebSocket, or Socket.IO, MQTT or gRPC.
export const PROTOCOLS = {
  websocket: { label: 'WebSocket', badge: 'WS', placeholder: 'wss://echo.example.com' },
  socketio: { label: 'Socket.IO', badge: 'SIO', placeholder: 'http://localhost:3000/namespace' },
  mqtt: { label: 'MQTT', badge: 'MQTT', placeholder: 'mqtt://broker.example.com:1883' },
  grpc: { label: 'gRPC', badge: 'gRPC', placeholder: 'grpc://localhost:50051' },
};
export const protocolOf = (item) => (PROTOCOLS[item?.protocol] ? item.protocol : 'websocket');
/** The short label shown in the sidebar and tabs for a connection item. */
export const connBadge = (item) => PROTOCOLS[protocolOf(item)].badge;

export function newWsRequest(partial = {}) {
  const protocol = PROTOCOLS[partial.protocol] ? partial.protocol : 'websocket';
  return {
    id: uid(),
    type: 'ws',
    protocol,
    name: `New ${PROTOCOLS[protocol].label}${protocol === 'websocket' || protocol === 'grpc' ? ' request' : ' connection'}`,
    description: '',
    url: '',
    headers: [],
    protocols: '',
    messages: [{ id: uid(), name: 'Message 1', text: '', ...(protocol === 'socketio' && { event: 'message' }), ...(protocol === 'mqtt' && { topic: '', qos: 0, retain: false }) }],
    settings: { verifySSL: true },
    ...(protocol === 'socketio' && { socketio: { path: '/socket.io/', version: 4, auth: '' } }),
    ...(protocol === 'mqtt' && { mqtt: { clientId: '', username: '', password: '', keepalive: 60, clean: true, subscriptions: [{ id: uid(), topic: '#', qos: 0, enabled: true }] } }),
    ...(protocol === 'grpc' && { grpc: { reflection: true, proto: '', method: '', deadline: 0 } }),
    ...partial,
  };
}

export function newFolder(partial = {}) {
  return {
    id: uid(),
    type: 'folder',
    name: 'New Folder',
    description: '',
    auth: { type: 'inherit' },
    scripts: { pre: '', test: '' },
    items: [],
    ...partial,
  };
}

export function newCollection(partial = {}) {
  return {
    id: uid(),
    type: 'collection',
    name: 'New Collection',
    description: '',
    auth: { type: 'noauth' },
    scripts: { pre: '', test: '' },
    variables: [],
    items: [],
    ...partial,
  };
}

export function newEnvironment(name = 'New Environment', values = []) {
  return { id: uid(), name, values };
}

/** Path of nodes from root to the node with the given id (inclusive), or null. */
export function findPath(root, id, trail = []) {
  const here = [...trail, root];
  if (root.id === id) return here;
  for (const child of root.items || []) {
    const p = findPath(child, id, here);
    if (p) return p;
  }
  return null;
}

export function findItem(root, id) {
  const p = findPath(root, id);
  return p ? p[p.length - 1] : null;
}

export function walk(node, fn, parent = null) {
  fn(node, parent);
  for (const c of node.items || []) walk(c, fn, node);
}

/** Ordered list of HTTP request items under a node (depth first). */
export function flattenRequests(node) {
  const out = [];
  walk(node, (n) => {
    if (n.type === 'request') out.push(n);
  });
  return out;
}

export function removeItem(root, id) {
  const items = root.items || [];
  const i = items.findIndex((x) => x.id === id);
  if (i >= 0) return items.splice(i, 1)[0];
  for (const c of items) {
    const r = removeItem(c, id);
    if (r) return r;
  }
  return null;
}

/** Insert item under parentId (root if parentId == root.id or null). */
export function insertItem(root, parentId, item, index = -1) {
  const parent = !parentId || parentId === root.id ? root : findItem(root, parentId);
  if (!parent || !parent.items) return false;
  if (index < 0 || index > parent.items.length) parent.items.push(item);
  else parent.items.splice(index, 0, item);
  return true;
}

export function cloneWithNewIds(item) {
  const c = structuredClone(item);
  walk(c, (n) => {
    n.id = uid();
    for (const ex of n.examples || []) ex.id = uid();
  });
  return c;
}

/** Resolve effective auth given an ancestor chain [collection, ...folders, request]. */
export function resolveAuth(chain) {
  for (let i = chain.length - 1; i >= 0; i--) {
    const a = chain[i]?.auth;
    if (a && a.type && a.type !== 'inherit') return { auth: a, source: chain[i] };
  }
  return { auth: { type: 'noauth' }, source: null };
}
