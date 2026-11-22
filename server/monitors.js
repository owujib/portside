// Local scheduled collection runs ("monitors"), executed by this server process.
import { runCollection } from './runner.js';

export class MonitorScheduler {
  constructor(store) {
    this.store = store;
    this.timers = new Map();
    this.running = new Set();
  }

  start() {
    for (const w of this.store.listWorkspaces()) for (const m of this.store.list(w.id, 'monitors')) this.schedule(w.id, m);
  }

  key(wid, id) {
    return wid + ':' + id;
  }

  schedule(wid, monitor) {
    this.unschedule(wid, monitor.id);
    if (!monitor.enabled) return;
    const ms = Math.max(1, Number(monitor.intervalMinutes) || 60) * 60000;
    const t = setInterval(() => this.run(wid, monitor.id).catch(() => {}), ms);
    t.unref?.();
    this.timers.set(this.key(wid, monitor.id), t);
  }

  unschedule(wid, id) {
    const k = this.key(wid, id);
    if (this.timers.has(k)) clearInterval(this.timers.get(k));
    this.timers.delete(k);
  }

  async run(wid, id) {
    const k = this.key(wid, id);
    if (this.running.has(k)) return null;
    const m = this.store.get(wid, 'monitors', id);
    if (!m) return null;
    if (this.allowed && !this.allowed(wid, m.collectionId)) return null; // your role on the collection does not let you run it
    this.running.add(k);
    try {
      let summary;
      try {
        summary = await runCollection({
          store: this.store,
          wid,
          collectionId: m.collectionId,
          folderId: m.folderId || null,
          environmentId: m.environmentId || null,
          iterations: 1,
          persist: !!m.persistVariables,
        });
      } catch (e) {
        summary = { error: e.message, requests: 0, failedRequests: 0, tests: { passed: 0, failed: 0 }, duration: 0, results: [] };
      }
      const run = {
        ts: Date.now(),
        ok: !summary.error && summary.failedRequests === 0 && summary.tests.failed === 0,
        error: summary.error || null,
        requests: summary.requests,
        failedRequests: summary.failedRequests,
        passed: summary.tests.passed,
        failed: summary.tests.failed,
        duration: summary.duration,
        avgResponseTime: summary.avgResponseTime || 0,
        failures: (summary.results || [])
          .flatMap((r) => [
            ...(r.error ? [`${r.name}: ${r.error.message}`] : []),
            ...r.tests.filter((t) => !t.passed).map((t) => `${r.name} › ${t.name}: ${t.error}`),
          ])
          .slice(0, 50),
      };
      const fresh = this.store.get(wid, 'monitors', id);
      if (fresh) {
        fresh.runs = [run, ...(fresh.runs || [])].slice(0, 50);
        this.store.put(wid, 'monitors', fresh);
      }
      return run;
    } finally {
      this.running.delete(k);
    }
  }
}
