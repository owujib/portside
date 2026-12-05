// Organization defaults: one JSON file that an IT team ships with Portside so every install starts with the
// company's proxy, CA certificate, timeouts and sync server. Users can still change any setting; whatever
// they have not changed follows the file, also when the file is updated later. See docs/CUSTOMIZING.md.
//
// Looked for in this order (the first one found is used):
//   1. the path in PORTSIDE_DEFAULTS
//      (the desktop app sets it to portside-defaults.json next to Portside.exe when that file exists)
//   2. portside-defaults.json in the data folder
//
// {
//   "settings": { "proxy": { "enabled": true, "url": "http://proxy.corp:3128", "bypass": "localhost,127.0.0.1,*.corp" },
//                 "certificates": { "ca": { "path": "C:/corp/root-ca.pem" } }, "requestTimeout": 30000 },
//   "syncServer": "https://portside-sync.corp.example"
// }
import fs from 'node:fs';
import path from 'node:path';

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

export function loadOrgDefaults(dataDir) {
  const candidates = [process.env.PORTSIDE_DEFAULTS, path.join(dataDir, 'portside-defaults.json'), path.join(dataDir, 'dispatch-defaults.json') /* name before the rename */].filter(Boolean);
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { file, settings: isObj(j.settings) ? j.settings : {}, syncServer: typeof j.syncServer === 'string' ? j.syncServer.trim() : '', error: null };
    } catch (e) {
      console.error(`Organization defaults ignored: ${file}: ${e.message}`);
      return { file, settings: {}, syncServer: '', error: `Could not read ${file}: ${e.message}` };
    }
  }
  return { file: null, settings: {}, syncServer: '', error: null };
}

/** Built-in defaults with the organization's on top (nested objects merged one level deep). */
export function mergeDefaults(builtIn, org = {}) {
  const out = { ...builtIn };
  for (const [k, v] of Object.entries(org)) out[k] = isObj(v) && isObj(builtIn[k]) ? { ...builtIn[k], ...v, ...(isObj(v.auth) && isObj(builtIn[k].auth) ? { auth: { ...builtIn[k].auth, ...v.auth } } : {}) } : v;
  return out;
}
