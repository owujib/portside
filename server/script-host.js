// Child process that executes pre-request / post-response scripts.
// Started by script-runner.js with Node's permission model (--permission): no file writes, no child
// processes, no worker threads or native addons, and (outside the desktop exe) reads limited to the app folder.
// It holds no secrets beyond the variables passed in for one run, and talks to the server only over IPC:
//   parent -> child  {type:'run', id, code, event, vars, work, response, info, environmentName, timeoutMs}
//   child  -> parent {type:'call', id, callId, op, args}   (pm.sendRequest, cookie jar)
//   parent -> child  {type:'reply', callId, ok, value | error}
//   child  -> parent {type:'log', id, entry} and finally {type:'done', id, out, vars, work}
import { runScript, createScopes } from './sandbox.js';

const SCOPES = ['globals', 'collection', 'environment', 'data', 'local'];
const calls = new Map();
let nextCall = 1;

const toBuf = (b) => (b == null ? b : Buffer.isBuffer(b) ? b : Buffer.from(b.buffer ?? b, b.byteOffset ?? 0, b.byteLength ?? b.length));
const fixRes = (r) => r && { ...r, body: toBuf(r.body) };

function call(runId, op, ...args) {
  const callId = nextCall++;
  return new Promise((resolve, reject) => {
    calls.set(callId, { resolve, reject });
    process.send({ type: 'call', id: runId, callId, op, args });
  });
}

async function run(msg) {
  const scopes = createScopes({
    globals: msg.vars.globals,
    collection: msg.vars.collection,
    environment: msg.vars.environment,
    local: msg.vars.local,
    data: {},
  });
  scopes.data.values.splice(0, Infinity, ...(msg.vars.data || []));
  const jar = {
    getCookies: (url) => call(msg.id, 'jar.getCookies', url),
    setCookie: (cookie, url) => call(msg.id, 'jar.setCookie', cookie, url),
    store: { removeCookie: (domain, path, key) => call(msg.id, 'jar.removeCookie', domain, path, key) },
  };
  const out = await runScript(msg.code, {
    event: msg.event,
    scopes,
    work: msg.work,
    response: fixRes(msg.response),
    info: msg.info,
    environmentName: msg.environmentName,
    timeoutMs: msg.timeoutMs,
    jar,
    vault: msg.vault ? { get: (k) => call(msg.id, 'vault.get', k).then((v) => v ?? undefined), set: (k, v) => call(msg.id, 'vault.set', k, v), unset: (k) => call(msg.id, 'vault.unset', k) } : undefined,
    sendRequest: async (def) => fixRes(await call(msg.id, 'sendRequest', def)),
    log: (entry) => process.send({ type: 'log', id: msg.id, entry }),
  });
  const vars = {};
  for (const s of SCOPES) vars[s] = { values: scopes[s].values, changed: scopes[s].changed };
  // functions / class instances in the visualizer data cannot cross IPC
  if (out.visualizer) out.visualizer = JSON.parse(JSON.stringify(out.visualizer));
  return { out, vars, work: msg.work };
}

process.on('message', async (msg) => {
  if (msg?.type === 'reply') {
    const c = calls.get(msg.callId);
    if (!c) return;
    calls.delete(msg.callId);
    if (msg.ok) c.resolve(msg.value);
    else c.reject(new Error(msg.error));
    return;
  }
  if (msg?.type !== 'run') return;
  try {
    process.send({ type: 'done', id: msg.id, ...(await run(msg)) });
  } catch (e) {
    process.send({ type: 'done', id: msg.id, fatal: String(e?.stack || e) });
  }
});
process.on('disconnect', () => process.exit(0));
process.send?.({ type: 'ready', permission: !!process.permission });
