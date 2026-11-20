// File-based persistence. Everything lives under DATA_DIR (default ./data).
import fs from 'node:fs';
import path from 'node:path';
import { CookieJar } from 'tough-cookie';
import { uid, newEnvironment } from '../shared/model.js';

export const DATA_DIR = path.resolve(process.env.DISPATCH_DATA || 'data');
const KINDS = ['collections', 'environments', 'mocks', 'monitors'];
const HISTORY_CAP = 1000;
const RESPONSE_CAP = 10;

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

const defaultSettings = () => ({
  requestTimeout: 0,
  maxResponseSize: 50, // MB
  followRedirects: true,
  verifySSL: true,
  sendNoCacheHeader: true,
  autoUserAgent: true,
  proxy: { enabled: false, url: '', bypass: 'localhost,127.0.0.1', auth: { username: '', password: '' } },
  certificates: { ca: null, clients: [] }, // clients: [{host, cert:{fileId}, key:{fileId}, pfx:{fileId}, passphrase}]
  historyEnabled: true,
});

export class Store {
  constructor(dir = DATA_DIR) {
    this.dir = dir;
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
    this.metaFile = path.join(dir, 'workspaces.json');
    this.meta = readJson(this.metaFile, null);
    if (!this.meta) {
      this.meta = { workspaces: [{ id: uid(), name: 'My Workspace' }] };
      writeJson(this.metaFile, this.meta);
    }
    this.settingsFile = path.join(dir, 'settings.json');
    this.settings = { ...defaultSettings(), ...readJson(this.settingsFile, {}) };
    this.cache = new Map();
    this.jars = new Map();
  }

  // ---- workspaces ----
  listWorkspaces() {
    return this.meta.workspaces;
  }
  createWorkspace(name) {
    const w = { id: uid(), name: name || 'Workspace' };
    this.meta.workspaces.push(w);
    writeJson(this.metaFile, this.meta);
    return w;
  }
  renameWorkspace(id, name) {
    const w = this.meta.workspaces.find((x) => x.id === id);
    if (w) {
      w.name = name;
      writeJson(this.metaFile, this.meta);
    }
    return w;
  }
  deleteWorkspace(id) {
    if (this.meta.workspaces.length <= 1) throw new Error('Cannot delete the last workspace');
    this.meta.workspaces = this.meta.workspaces.filter((x) => x.id !== id);
    writeJson(this.metaFile, this.meta);
    this.cache.delete(id);
    fs.rmSync(path.join(this.dir, 'workspaces', id), { recursive: true, force: true });
  }
  hasWorkspace(id) {
    return this.meta.workspaces.some((w) => w.id === id);
  }

  wsDir(wid) {
    if (!/^[\w-]+$/.test(wid)) throw new Error('bad workspace id');
    return path.join(this.dir, 'workspaces', wid);
  }

  ws(wid) {
    if (!this.hasWorkspace(wid)) throw Object.assign(new Error('Workspace not found'), { status: 404 });
    if (!this.cache.has(wid)) {
      const st = readJson(path.join(this.wsDir(wid), 'state.json'), {});
      for (const k of KINDS) st[k] ??= [];
      st.globals ??= { values: [] };
      st.collectionOrder ??= null;
      if (!st.environments.length && !st._seeded) {
        st.environments.push(newEnvironment('Local', [{ id: uid(), key: 'baseUrl', value: 'http://localhost:4000', enabled: true, type: 'default' }]));
        st._seeded = true;
      }
      this.cache.set(wid, st);
    }
    return this.cache.get(wid);
  }

  saveWs(wid) {
    writeJson(path.join(this.wsDir(wid), 'state.json'), this.ws(wid));
  }

  list(wid, kind) {
    return this.ws(wid)[kind];
  }
  get(wid, kind, id) {
    return this.ws(wid)[kind].find((x) => x.id === id) || null;
  }
  put(wid, kind, obj) {
    if (!KINDS.includes(kind)) throw new Error('bad kind');
    const arr = this.ws(wid)[kind];
    const i = arr.findIndex((x) => x.id === obj.id);
    if (i >= 0) arr[i] = obj;
    else arr.push(obj);
    this.saveWs(wid);
    return obj;
  }
  remove(wid, kind, id) {
    const st = this.ws(wid);
    st[kind] = st[kind].filter((x) => x.id !== id);
    this.saveWs(wid);
  }
  reorder(wid, kind, ids) {
    const st = this.ws(wid);
    const map = new Map(st[kind].map((x) => [x.id, x]));
    const out = ids.map((id) => map.get(id)).filter(Boolean);
    for (const x of st[kind]) if (!ids.includes(x.id)) out.push(x);
    st[kind] = out;
    this.saveWs(wid);
  }
  setGlobals(wid, values) {
    this.ws(wid).globals = { values };
    this.saveWs(wid);
  }

  // ---- history ----
  historyFile(wid) {
    return path.join(this.wsDir(wid), 'history.json');
  }
  history(wid) {
    return readJson(this.historyFile(wid), []);
  }
  addHistory(wid, entry) {
    if (!this.settings.historyEnabled) return;
    const h = this.history(wid);
    h.unshift(entry);
    writeJson(this.historyFile(wid), h.slice(0, HISTORY_CAP));
  }
  deleteHistory(wid, id) {
    writeJson(this.historyFile(wid), id ? this.history(wid).filter((x) => x.id !== id) : []);
  }

  // ---- per-request response history ----
  responsesFile(wid, reqId) {
    if (!/^[\w-]{1,100}$/.test(reqId)) return null;
    return path.join(this.wsDir(wid), 'responses', reqId + '.json');
  }
  responses(wid, reqId) {
    const f = this.responsesFile(wid, reqId);
    return f ? readJson(f, []) : [];
  }
  addResponse(wid, reqId, result) {
    const f = this.responsesFile(wid, reqId);
    if (!f || (!result.response && !result.error)) return null;
    const MAX = 2 * 1024 * 1024;
    const r = structuredClone(result);
    if (r.response?.bodyBase64?.length > MAX) {
      r.response.bodyBase64 = r.response.bodyBase64.slice(0, MAX - (MAX % 4));
      r.response.truncated = true;
    }
    const entry = { id: uid(), ts: Date.now(), result: r };
    writeJson(f, [entry, ...this.responses(wid, reqId)].slice(0, RESPONSE_CAP));
    return entry;
  }
  clearResponses(wid, reqId) {
    const f = this.responsesFile(wid, reqId);
    if (f) fs.rmSync(f, { force: true });
  }

  // ---- cookies ----
  jar(wid) {
    if (!this.jars.has(wid)) {
      const data = readJson(path.join(this.wsDir(wid), 'cookies.json'), null);
      let jar;
      try {
        jar = data ? CookieJar.deserializeSync(data) : new CookieJar();
      } catch {
        jar = new CookieJar();
      }
      this.jars.set(wid, jar);
    }
    return this.jars.get(wid);
  }
  saveJar(wid) {
    writeJson(path.join(this.wsDir(wid), 'cookies.json'), this.jar(wid).serializeSync());
  }

  // ---- settings ----
  updateSettings(patch) {
    this.settings = { ...this.settings, ...patch };
    writeJson(this.settingsFile, this.settings);
    return this.settings;
  }

  // ---- uploaded files (form-data files, binary bodies, certificates) ----
  saveFile(name, buffer, contentType) {
    const id = uid();
    fs.writeFileSync(path.join(this.dir, 'files', id), buffer);
    writeJson(path.join(this.dir, 'files', id + '.json'), { id, name, size: buffer.length, contentType: contentType || 'application/octet-stream' });
    return { id, name, size: buffer.length };
  }
  readFile(id) {
    if (!id || !/^[\w-]+$/.test(id)) return null;
    const p = path.join(this.dir, 'files', id);
    if (!fs.existsSync(p)) return null;
    const meta = readJson(p + '.json', { name: id });
    return { ...meta, buffer: fs.readFileSync(p) };
  }
}
