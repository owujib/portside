// Runs user scripts out of process (see script-host.js). Same signature as sandbox.runScript:
//   runScript(code, ctx) -> { tests, errors, nextRequest, skipRequest, visualizer }
// Variable scopes and the request (`ctx.work`) are copied to the child and the changes copied back.
// A hung or crashed script host is killed and replaced; the server process never runs script code.
import path from 'node:path';
import { fork, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SCOPES = ['globals', 'collection', 'environment', 'data', 'local'];
const MEMORY_MB = 512;

// set by desktop/entry.js when running inside the single-file Portside.exe
const isSea = process.env.PORTSIDE_SEA === '1';

let host = null; // { proc, ready: Promise, runs: Map }
let nextRun = 1;

function minimalEnv(extra) {
  const env = { ...extra };
  for (const k of ['SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'TZ', 'LANG']) if (process.env[k]) env[k] = process.env[k];
  return env;
}

function startHost() {
  const permission = ['--permission', `--max-old-space-size=${MEMORY_MB}`];
  const proc = isSea
    ? // the desktop exe re-launches itself in script-host mode (see desktop/entry.js); its code is embedded, so no file reads are granted
      spawn(process.execPath, [], {
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
        serialization: 'advanced',
        windowsHide: true,
        env: minimalEnv({ PORTSIDE_ROLE: 'script-host', NODE_OPTIONS: permission.join(' ') }),
      })
    : fork(path.join(HERE, 'script-host.js'), [], {
        execArgv: [...permission, `--allow-fs-read=${ROOT}`],
        serialization: 'advanced',
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
        env: minimalEnv({}),
      });
  const h = { proc, runs: new Map(), permission: false };
  h.ready = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Script host did not start')), 15000);
    proc.once('error', (e) => (clearTimeout(t), reject(e)));
    proc.on('message', (m) => {
      if (m?.type === 'ready') {
        clearTimeout(t);
        h.permission = m.permission;
        resolve();
      } else onMessage(h, m);
    });
  });
  h.ready.catch(() => {});
  proc.on('exit', (code, signal) => {
    if (host === h) host = null;
    for (const r of h.runs.values()) r.fail(new Error(`Script host stopped (${signal || 'exit code ' + code})`));
    h.runs.clear();
  });
  return h;
}

async function onMessage(h, m) {
  const run = h.runs.get(m?.id);
  if (!run) return;
  if (m.type === 'log') return run.ctx.log?.(m.entry);
  if (m.type === 'done') return run.finish(m);
  if (m.type === 'call') {
    let reply;
    try {
      reply = { type: 'reply', callId: m.callId, ok: true, value: await hostCall(run.ctx, m.op, m.args) };
    } catch (e) {
      reply = { type: 'reply', callId: m.callId, ok: false, error: e?.message || String(e) };
    }
    if (h.proc.connected) h.proc.send(reply);
  }
}

async function hostCall(ctx, op, args) {
  const jar = ctx.jar;
  switch (op) {
    case 'sendRequest': {
      if (!ctx.sendRequest) throw new Error('pm.sendRequest is not available here');
      const def = args[0];
      if (def.body != null && !Buffer.isBuffer(def.body)) def.body = Buffer.from(def.body);
      const r = await ctx.sendRequest(def);
      return { status: r.status, statusText: r.statusText, headers: r.headers, body: r.body, timings: r.timings };
    }
    case 'vault.get':
    case 'vault.set':
    case 'vault.unset':
      if (!ctx.vault) throw new Error('Vault access from scripts is turned off.');
      return (await ctx.vault[op.slice(6)](...args)) ?? null;
    case 'jar.getCookies':
      return jar ? (await jar.getCookies(args[0])).map((c) => ({ key: c.key, value: c.value, domain: c.domain, path: c.path, httpOnly: c.httpOnly, secure: c.secure })) : [];
    case 'jar.setCookie':
      if (jar) await jar.setCookie(args[0], args[1]);
      return null;
    case 'jar.removeCookie':
      if (jar) await jar.store.removeCookie(args[0], args[1], args[2]);
      return null;
    default:
      throw new Error('Unknown operation ' + op);
  }
}

/** Ensures a script host is running; returns whether it runs under the permission model. */
export async function scriptHostStatus() {
  host ||= startHost();
  await host.ready;
  return { pid: host.proc.pid, permission: host.permission };
}

export function stopScriptHost() {
  host?.proc.kill();
  host = null;
}

export async function runScript(code, ctx) {
  const empty = { tests: [], errors: [], nextRequest: undefined, skipRequest: false, visualizer: null };
  if (!code || !code.trim()) return empty;
  host ||= startHost();
  const h = host;
  try {
    await h.ready;
  } catch (e) {
    stopScriptHost();
    return { ...empty, errors: [{ name: 'SandboxError', message: `Could not start the script sandbox: ${e.message}`, line: null, column: null }] };
  }
  const id = nextRun++;
  const timeoutMs = ctx.timeoutMs || 60000;
  const vars = {};
  for (const s of SCOPES) vars[s] = ctx.scopes[s].values;

  return new Promise((resolve) => {
    let done = false;
    const end = (out) => {
      if (done) return;
      done = true;
      clearTimeout(killer);
      h.runs.delete(id);
      resolve(out);
    };
    // the child enforces timeoutMs itself; this is the backstop for a script that blocks the event loop
    const killer = setTimeout(() => {
      h.proc.kill();
      end({ ...empty, errors: [{ name: 'TimeoutError', message: `Script timed out after ${timeoutMs} ms`, line: null, column: null }] });
    }, timeoutMs + 3000);
    h.runs.set(id, {
      ctx,
      fail: (e) => end({ ...empty, errors: [{ name: 'SandboxError', message: e.message, line: null, column: null }] }),
      finish: (m) => {
        if (m.fatal) return end({ ...empty, errors: [{ name: 'SandboxError', message: m.fatal.split('\n')[0], line: null, column: null }] });
        for (const s of SCOPES) {
          const target = ctx.scopes[s];
          target.values.splice(0, target.values.length, ...m.vars[s].values);
          if (m.vars[s].changed) target.changed = true;
        }
        if (ctx.work) {
          for (const k of Object.keys(ctx.work)) delete ctx.work[k];
          Object.assign(ctx.work, m.work);
        }
        end(m.out);
      },
    });
    const response = ctx.response ? { status: ctx.response.status, statusText: ctx.response.statusText, headers: ctx.response.headers, body: ctx.response.body, timings: ctx.response.timings } : null;
    h.proc.send({ type: 'run', id, code, event: ctx.event, vars, work: ctx.work, response, info: ctx.info, environmentName: ctx.environmentName, timeoutMs, vault: !!ctx.vault });
  });
}
