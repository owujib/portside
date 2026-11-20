import React, { useMemo } from 'react';
import { generators, generate } from '@shared/codegen.js';
import { applyPathVars } from '@shared/url.js';
import { resolveAuth } from '@shared/model.js';
import CodeEditor from './CodeEditor.jsx';
import { Select, IconButton } from './ui.jsx';
import { useVars } from './VarInput.jsx';
import { LS, useStore } from '../store.js';

const RAW_CT = { json: 'application/json', xml: 'application/xml', html: 'text/html', javascript: 'application/javascript', text: 'text/plain' };

export function prepareForCodegen(draft, resolve, chain) {
  const headers = (draft.headers || []).filter((h) => h.enabled !== false && h.key).map((h) => ({ key: resolve(h.key), value: resolve(h.value) }));
  let url = resolve(applyPathVars(draft.url, (draft.pathVars || []).map((v) => ({ ...v, value: resolve(v.value) }))));
  const has = (n) => headers.some((h) => h.key.toLowerCase() === n.toLowerCase());
  const b = draft.body || { mode: 'none' };
  const body = { mode: b.mode, rawLang: b.rawLang };
  if (b.mode === 'raw') {
    body.raw = resolve(b.raw || '');
    if (!has('content-type')) headers.push({ key: 'Content-Type', value: RAW_CT[b.rawLang] || 'text/plain' });
  } else if (b.mode === 'graphql') {
    let variables = {};
    try {
      variables = JSON.parse(resolve(b.graphql?.variables || '') || '{}');
    } catch {}
    body.mode = 'raw';
    body.rawLang = 'json';
    body.raw = JSON.stringify({ query: resolve(b.graphql?.query || ''), variables });
    if (!has('content-type')) headers.push({ key: 'Content-Type', value: 'application/json' });
  } else if (b.mode === 'urlencoded') {
    body.urlencoded = (b.urlencoded || []).filter((p) => p.enabled !== false && p.key).map((p) => ({ key: resolve(p.key), value: resolve(p.value) }));
    if (!has('content-type')) headers.push({ key: 'Content-Type', value: 'application/x-www-form-urlencoded' });
  } else if (b.mode === 'formdata') {
    body.formdata = (b.formdata || [])
      .filter((p) => p.enabled !== false && p.key)
      .flatMap((p) =>
        p.type === 'file'
          ? (p.files?.length ? p.files : [{ fileName: p.fileName }]).map((f) => ({ key: resolve(p.key), type: 'file', fileName: f.fileName || '/path/to/file' }))
          : [{ key: resolve(p.key), value: resolve(p.value || ''), type: 'text' }]
      );
  } else if (b.mode === 'binary') body.binary = b.binary;

  const { auth: a0 } = resolveAuth([...chain, draft]);
  const a = Object.fromEntries(Object.entries(a0).map(([k, v]) => [k, typeof v === 'string' ? resolve(v) : v]));
  const notes = [];
  if (a.type === 'basic') headers.push({ key: 'Authorization', value: 'Basic ' + btoa(unescape(encodeURIComponent(`${a.username || ''}:${a.password || ''}`))) });
  else if (a.type === 'bearer' && a.token) headers.push({ key: 'Authorization', value: 'Bearer ' + a.token });
  else if (a.type === 'oauth2' && a.accessToken) {
    if (a.addTokenTo === 'queryParams') url += (url.includes('?') ? '&' : '?') + 'access_token=' + encodeURIComponent(a.accessToken);
    else headers.push({ key: 'Authorization', value: `${a.headerPrefix ?? 'Bearer'} ${a.accessToken}`.trim() });
  } else if (a.type === 'apikey' && a.key) {
    if (a.in === 'query') url += (url.includes('?') ? '&' : '?') + `${encodeURIComponent(a.key)}=${encodeURIComponent(a.value || '')}`;
    else headers.push({ key: a.key, value: a.value || '' });
  } else if (!['noauth', 'inherit'].includes(a.type)) notes.push(`${a.type} auth is computed per request and is not included in this snippet.`);
  return { req: { method: draft.method, url, headers, body }, notes };
}

export default function CodePanel({ tab, chain, onClose }) {
  const vars = useVars(tab.collectionId);
  const toast = useStore((s) => s.toast);
  const [lang, setLang] = React.useState(LS.get('codegen', 'curl'));
  const [resolveVars, setResolveVars] = React.useState(LS.get('codegenResolve', true));
  const { req, notes } = useMemo(() => prepareForCodegen(tab.draft, resolveVars ? vars.resolve : (x) => String(x ?? ''), chain), [tab.draft, vars, chain, resolveVars]);
  let code;
  try {
    code = generate(lang, req);
  } catch (e) {
    code = '// Could not generate snippet: ' + e.message;
  }
  const g = generators.find((x) => x.id === lang);
  return (
    <div className="code-panel">
      <div className="code-panel-head">
        <b>Code snippet</b>
        <div className="spacer" />
        <IconButton
          icon="copy"
          title="Copy snippet"
          onClick={() => {
            navigator.clipboard.writeText(code);
            toast('Snippet copied');
          }}
        />
        <IconButton icon="x" title="Close" onClick={onClose} />
      </div>
      <Select
        value={lang}
        onChange={(v) => {
          setLang(v);
          LS.set('codegen', v);
        }}
        options={generators.map((x) => ({ value: x.id, label: x.label }))}
      />
      <label className="check-row small">
        <input
          type="checkbox"
          checked={resolveVars}
          onChange={(e) => {
            setResolveVars(e.target.checked);
            LS.set('codegenResolve', e.target.checked);
          }}
        />{' '}
        Replace {'{{variables}}'} with their values
      </label>
      {resolveVars && /\{\{vault:/.test(JSON.stringify(req)) && <div className="hint">Vault secrets are never put into snippets.</div>}
      {notes.map((n) => (
        <div key={n} className="hint warn">
          {n}
        </div>
      ))}
      <div className="code-panel-body">
        <CodeEditor value={code} readOnly lang={g?.lang === 'javascript' ? 'javascript' : 'text'} />
      </div>
    </div>
  );
}
