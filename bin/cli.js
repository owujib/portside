#!/usr/bin/env node
// Portside CLI: run collections from the terminal / CI (Newman-style).
//
//   portside run <collection.json | "Collection Name"> [options]
//
// Options:
//   -e, --environment <file|name>   Postman environment file, or environment name in the workspace
//   -g, --globals <file>            Postman globals file
//   -n, --iterations <n>            Number of iterations
//   -d, --data <file.csv|file.json> Iteration data
//   --folder <name>                 Run only this folder
//   --delay <ms>                    Delay between requests
//   --bail                          Stop on first failure
//   --insecure                      Disable SSL verification
//   --timeout <ms>                  Request timeout
//   --workspace <name>              Workspace to look collections up in (default: first)
//   --reporter-json <file>          Write a JSON report
//   --env-var key=value             Override an environment variable (repeatable)
//   --spec <openapi.yaml|json>      Check every response against this OpenAPI/Swagger spec (contract tests)
//   --no-contract                   Don't check responses against the collection's spec
//
//   portside openapi <collection.json | "Collection Name"> [-o openapi.yaml]
//
//   Writes the collection as an OpenAPI 3.0 document (YAML, or JSON when the output file ends in .json).
import '../shared/legacy-env.js';
import fs from 'node:fs';
import path from 'node:path';
import { CookieJar } from 'tough-cookie';
import { parse as parseCsv } from 'csv-parse/sync';
import { Store } from '../server/store.js';
import { runCollection } from '../server/runner.js';
import { importAny } from '../server/convert/index.js';
import { parseSpec, makeApiSpec } from '../server/contract.js';
import { exportOpenApi, toYaml } from '../server/convert/openapi-export.js';
import { walk } from '../shared/model.js';

const c = (n) => (s) => (process.stdout.isTTY ? `\x1b[${n}m${s}\x1b[0m` : String(s));
const green = c(32), red = c(31), dim = c(2), bold = c(1), yellow = c(33);

function parseArgs(argv) {
  const o = { _: [], envVars: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '-e' || a === '--environment') o.environment = next();
    else if (a === '-g' || a === '--globals') o.globals = next();
    else if (a === '-n' || a === '--iterations') o.iterations = Number(next());
    else if (a === '-d' || a === '--data') o.data = next();
    else if (a === '--folder') o.folder = next();
    else if (a === '--delay') o.delay = Number(next());
    else if (a === '--bail') o.bail = true;
    else if (a === '--insecure' || a === '-k') o.insecure = true;
    else if (a === '--timeout') o.timeout = Number(next());
    else if (a === '--workspace') o.workspace = next();
    else if (a === '--reporter-json') o.reportJson = next();
    else if (a === '--env-var') o.envVars.push(next());
    else if (a === '--spec') o.spec = next();
    else if (a === '--no-contract') o.noContract = true;
    else if (a === '-o' || a === '--output') o.output = next();
    else if (a === '-h' || a === '--help') o.help = true;
    else o._.push(a);
  }
  return o;
}

/** Store-compatible in-memory backend for running files without touching the data dir. */
class MemoryStore {
  constructor(settings) {
    this.settings = settings;
    this.state = { collections: [], environments: [], globals: { values: [] } };
    this._jar = new CookieJar();
  }
  ws() {
    return this.state;
  }
  get(wid, kind, id) {
    return this.state[kind].find((x) => x.id === id) || null;
  }
  put() {}
  saveWs() {}
  jar() {
    return this._jar;
  }
  saveJar() {}
  readFile() {
    return null;
  }
  // the vault belongs to a person's data folder; a collection file run has none
  vault() {
    return [];
  }
  setVault() {}
}

const usage = () =>
  console.log(`Usage: portside run <collection.json | "Collection Name"> [-e env] [-n iterations] [-d data.csv] [--folder name] [--bail] [--insecure] [--spec openapi.yaml] [--no-contract] [--reporter-json out.json]
       portside openapi <collection.json | "Collection Name"> [-o openapi.yaml]`);

/** portside openapi: the collection as an OpenAPI 3.0 document, to stdout or a file. */
function exportCommand(target, args) {
  let collection;
  if (fs.existsSync(target)) collection = importAny(fs.readFileSync(target, 'utf8'), path.basename(target)).collections[0];
  else {
    const store = new Store();
    const ws = args.workspace ? store.listWorkspaces().find((w) => w.name === args.workspace) : store.listWorkspaces()[0];
    if (!ws) throw new Error(`Workspace "${args.workspace}" not found`);
    collection = store.list(ws.id, 'collections').find((x) => x.name === target || x.id === target);
  }
  if (!collection) throw new Error(`Collection "${target}" not found`);
  const { doc, skipped } = exportOpenApi(collection);
  const text = args.output && /\.json$/i.test(args.output) ? JSON.stringify(doc, null, 2) + '\n' : toYaml(doc);
  if (!args.output) return process.stdout.write(text);
  fs.writeFileSync(args.output, text);
  const ops = Object.values(doc.paths).reduce((n, item) => n + Object.keys(item).length, 0);
  console.error(`${green('✓')} ${ops} operation${ops === 1 ? '' : 's'} written to ${args.output}${skipped.length ? dim(` (${skipped.length} non-HTTP request${skipped.length === 1 ? '' : 's'} left out)`) : ''}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [cmd, target] = args._;
  if (cmd === 'openapi' && target && !args.help) return exportCommand(target, args);
  if (args.help || cmd !== 'run' || !target) {
    usage();
    process.exit(cmd === 'run' || args.help ? 0 : 1);
  }

  let store;
  let wid = 'cli';
  let collection;
  let envId = null;
  const fileTarget = fs.existsSync(target);
  const baseSettings = { requestTimeout: args.timeout || 0, verifySSL: !args.insecure, followRedirects: true, maxResponseSize: 50, proxy: { enabled: false } };

  if (fileTarget) {
    store = new MemoryStore(baseSettings);
    const out = importAny(fs.readFileSync(target, 'utf8'), path.basename(target));
    collection = out.collections[0];
    if (!collection) throw new Error(`No collection found in ${target}`);
    store.state.collections.push(collection);
  } else {
    store = new Store();
    Object.assign(store.settings, args.insecure ? { verifySSL: false } : {}, args.timeout ? { requestTimeout: args.timeout } : {});
    const ws = args.workspace ? store.listWorkspaces().find((w) => w.name === args.workspace) : store.listWorkspaces()[0];
    if (!ws) throw new Error(`Workspace "${args.workspace}" not found`);
    wid = ws.id;
    collection = store.list(wid, 'collections').find((x) => x.name === target || x.id === target);
    if (!collection) throw new Error(`Collection "${target}" not found in workspace "${ws.name}"`);
  }

  if (args.environment) {
    if (fs.existsSync(args.environment)) {
      const out = importAny(fs.readFileSync(args.environment, 'utf8'));
      const env = out.environments[0];
      if (!env) throw new Error('Not an environment file: ' + args.environment);
      if (store instanceof MemoryStore) store.state.environments.push(env);
      else store.ws(wid).environments.push(env); // in-memory only, persist is off
      envId = env.id;
    } else {
      const env = store.ws(wid).environments.find((e) => e.name === args.environment);
      if (!env) throw new Error(`Environment "${args.environment}" not found`);
      envId = env.id;
    }
  }
  if (args.envVars.length) {
    let env = envId ? store.get(wid, 'environments', envId) : null;
    if (!env) {
      env = { id: 'cli-env', name: 'cli', values: [] };
      store.ws(wid).environments.push(env); // in memory only: runs use persist:false
      envId = env.id;
    }
    const target = env.values;
    for (const kvp of args.envVars) {
      const i = kvp.indexOf('=');
      const key = kvp.slice(0, i);
      const value = kvp.slice(i + 1);
      const ex = target.find((v) => v.key === key);
      if (ex) ex.value = value;
      else target.push({ key, value, enabled: true });
    }
  }
  if (args.globals) {
    const out = importAny(fs.readFileSync(args.globals, 'utf8'));
    store.ws(wid).globals.values = out.globals || out.environments[0]?.values || [];
  }
  // contract tests: a spec given here replaces the one the collection has (an OpenAPI file run already has its own)
  if (args.spec) collection.apiSpec = makeApiSpec(parseSpec(fs.readFileSync(args.spec, 'utf8')), path.basename(args.spec));
  if (args.noContract && collection.apiSpec) collection.apiSpec = { ...collection.apiSpec, validate: false };
  const contract = collection.apiSpec?.spec && collection.apiSpec.validate !== false ? collection.apiSpec : null;

  let folderId = null;
  if (args.folder) {
    walk(collection, (n) => {
      if (!folderId && n.type === 'folder' && n.name === args.folder) folderId = n.id;
    });
    if (!folderId) throw new Error(`Folder "${args.folder}" not found`);
  }
  let data = [];
  if (args.data) {
    const text = fs.readFileSync(args.data, 'utf8');
    data = args.data.endsWith('.json') ? JSON.parse(text) : parseCsv(text, { columns: true, skip_empty_lines: true });
  }

  console.log(`\n${bold('portside')}\n\n${bold(collection.name)}${folderId ? ' › ' + args.folder : ''}\n`);
  if (contract) console.log(dim(`Checking responses against ${contract.title} (${contract.spec.openapi ? 'OpenAPI' : 'Swagger'} ${contract.version}, ${contract.operations} operations)\n`));
  let lastIter = -1;
  const summary = await runCollection(
    {
      store,
      wid,
      collection: fileTarget || args.spec || args.noContract ? collection : undefined,
      collectionId: collection.id,
      folderId,
      environmentId: envId,
      iterations: args.iterations,
      delay: args.delay,
      data,
      persist: false,
      stopOnError: !!args.bail,
    },
    (ev) => {
      if (ev.type === 'result') {
        const r = ev.result;
        if (r.iteration !== lastIter && (args.iterations > 1 || data.length > 1)) {
          lastIter = r.iteration;
          console.log(dim(`Iteration ${r.iteration + 1}`));
        }
        const st = r.error ? red(`[errored] ${r.error.message}`) : r.skipped ? dim('[skipped]') : `${dim('[')}${r.status >= 400 ? yellow(r.status + ' ' + r.statusText) : r.status + ' ' + r.statusText}, ${r.size}B, ${r.time}ms${dim(']')}`;
        console.log(`→ ${r.name}\n  ${r.method} ${r.url} ${st}`);
        for (const t of r.tests) console.log(t.skipped ? dim(`  - ${t.name} (skipped)`) : t.passed ? green(`  ✓ ${t.name}`) : red(`  ✗ ${t.name}\n      ${t.error}`));
        for (const e of r.scriptErrors) console.log(red(`  ! script error: ${e.split('\n')[0]}`));
        for (const l of r.console.filter((x) => x.level !== 'net')) console.log(dim(`  ${l.level}: ${l.message}`));
        console.log('');
      } else if (ev.type === 'log') console.log(yellow(ev.message));
    }
  );

  const failedTests = summary.tests.failed;
  console.log(
    [
      '┌─────────────────────────┬──────────┬──────────┐',
      '│                         │ executed │   failed │',
      '├─────────────────────────┼──────────┼──────────┤',
      `│ iterations              │ ${String(summary.iterations).padStart(8)} │ ${String(0).padStart(8)} │`,
      `│ requests                │ ${String(summary.requests).padStart(8)} │ ${String(summary.failedRequests).padStart(8)} │`,
      `│ tests                   │ ${String(summary.tests.passed + failedTests).padStart(8)} │ ${String(failedTests).padStart(8)} │`,
      '├─────────────────────────┴──────────┴──────────┤',
      `│ total run duration: ${(summary.duration + 'ms').padEnd(26)}│`,
      `│ average response time: ${(summary.avgResponseTime + 'ms').padEnd(23)}│`,
      '└───────────────────────────────────────────────┘',
    ].join('\n')
  );
  if (args.reportJson) {
    fs.writeFileSync(args.reportJson, JSON.stringify(summary, null, 2));
    console.log(dim(`report written to ${args.reportJson}`));
  }
  process.exit(failedTests || summary.failedRequests ? 1 : 0);
}

main().catch((e) => {
  console.error(red('error: ' + e.message));
  process.exit(2);
});
