// Collection runner (used by the UI runner, monitors and the CLI).
import { findItem, findPath, flattenRequests } from '../shared/model.js';
import { createScopes } from './sandbox.js';
import { snapshotValues, persistChanged } from '../shared/variables.js';
import { executeRequest, applyAuthUpdate } from './executor.js';

const sleep = (ms, signal) =>
  new Promise((r) => {
    const t = setTimeout(r, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      r();
    }, { once: true });
  });

/**
 * opts: { store, wid, collectionId, folderId, environmentId, iterations, delay, data: [{}],
 *         persist, stopOnError, requestIds, bail }
 * emit(event) receives: start | iteration | result | done
 */
export async function runCollection(opts, emit = () => {}, signal) {
  const { store, wid } = opts;
  const col = typeof opts.collection === 'object' ? opts.collection : store.get(wid, 'collections', opts.collectionId);
  if (!col) throw new Error('Collection not found');
  const root = opts.folderId ? findItem(col, opts.folderId) : col;
  if (!root) throw new Error('Folder not found');
  let items = flattenRequests(root);
  if (Array.isArray(opts.requestIds) && opts.requestIds.length) {
    const set = new Set(opts.requestIds);
    items = items.filter((i) => set.has(i.id));
  }
  const env = opts.environmentId ? store.get(wid, 'environments', opts.environmentId) : null;
  const ws = store.ws(wid);
  const persist = opts.persist !== false;

  // Work on copies; write back at end if persist.
  const globals = structuredClone(ws.globals.values || []);
  const colVars = structuredClone(col.variables || []);
  const envVals = structuredClone(env?.values || []);
  const snaps = [globals, colVars, envVals].map((v) => [v, snapshotValues(v)]);
  const local = [];
  const data = Array.isArray(opts.data) ? opts.data : [];
  const iterations = Math.max(1, Number(opts.iterations) || (data.length || 1));
  const delay = Math.max(0, Number(opts.delay) || 0);

  const summary = {
    collection: col.name,
    folder: opts.folderId ? root.name : null,
    environment: env?.name || null,
    iterations,
    startedAt: Date.now(),
    requests: 0,
    failedRequests: 0,
    tests: { passed: 0, failed: 0, skipped: 0 },
    totalResponseTime: 0,
    results: [],
    stoppedEarly: false,
  };
  emit({ type: 'start', total: items.length * iterations, iterations, collection: col.name });

  outer: for (let it = 0; it < iterations; it++) {
    if (signal?.aborted) break;
    emit({ type: 'iteration', iteration: it });
    let idx = 0;
    let steps = 0;
    while (idx < items.length) {
      if (signal?.aborted) break outer;
      if (++steps > items.length * 50) {
        emit({ type: 'log', level: 'warn', message: 'Stopped iteration: too many setNextRequest jumps (possible infinite loop)' });
        break;
      }
      const item = items[idx];
      const chain = findPath(col, item.id).slice(0, -1);
      const scopes = createScopes({ globals, collection: colVars, environment: envVals, data: data.length ? data[it % data.length] : {}, local });
      const r = await executeRequest({
        store,
        wid,
        item,
        chain,
        scopes,
        environmentName: env?.name,
        info: { iteration: it, iterationCount: iterations },
        signal,
      });
      if (r.authUpdate) applyAuthUpdate(col, r.authUpdate); // later requests reuse the new token
      summary.requests++;
      if (r.error) summary.failedRequests++;
      for (const t of r.tests) {
        if (t.skipped) summary.tests.skipped++;
        else if (t.passed) summary.tests.passed++;
        else summary.tests.failed++;
      }
      if (r.response) summary.totalResponseTime += r.response.time;
      const row = {
        iteration: it,
        itemId: item.id,
        name: item.name,
        method: item.method,
        url: r.request?.url || item.url,
        status: r.response?.status ?? null,
        statusText: r.response?.statusText ?? '',
        time: r.response?.time ?? null,
        size: r.response?.size?.body ?? null,
        tests: r.tests,
        error: r.error,
        skipped: r.skipped,
        scriptErrors: r.scriptErrors,
        console: r.console,
        request: r.request,
        response: opts.keepResponses ? r.response : r.response ? { ...r.response, bodyBase64: r.response.bodyBase64.length < 200000 ? r.response.bodyBase64 : '' } : null,
      };
      summary.results.push(row);
      emit({ type: 'result', result: row });

      if (opts.stopOnError && (r.error || r.tests.some((t) => !t.passed))) {
        summary.stoppedEarly = true;
        break outer;
      }
      if (r.nextRequest !== undefined) {
        if (r.nextRequest === null) break;
        const target = items.findIndex((x) => x.name === r.nextRequest || x.id === r.nextRequest);
        if (target < 0) {
          emit({ type: 'log', level: 'warn', message: `setNextRequest: "${r.nextRequest}" not found, ending iteration` });
          break;
        }
        idx = target;
      } else idx++;
      if (delay && idx < items.length) await sleep(delay, signal);
    }
  }

  summary.finishedAt = Date.now();
  summary.duration = summary.finishedAt - summary.startedAt;
  summary.avgResponseTime = summary.requests ? Math.round(summary.totalResponseTime / summary.requests) : 0;
  summary.aborted = !!signal?.aborted;

  if (persist && typeof opts.collection !== 'object') {
    if (store.settings.persistVariables) for (const [vals, snap] of snaps) persistChanged(vals, snap);
    ws.globals.values = globals;
    if (env) {
      env.values = envVals;
      store.put(wid, 'environments', env);
    }
    col.variables = colVars;
    store.put(wid, 'collections', col);
    store.saveWs(wid);
  }
  emit({ type: 'done', summary: { ...summary, results: undefined } });
  return summary;
}
