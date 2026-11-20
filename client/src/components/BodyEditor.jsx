import React, { useState } from 'react';
import { getIntrospectionQuery, buildClientSchema, printSchema } from 'graphql';
import CodeEditor from './CodeEditor.jsx';
import KeyValueEditor from './KeyValueEditor.jsx';
import { Select, Modal, fmtBytes } from './ui.jsx';
import { api } from '../api.js';
import { useStore } from '../store.js';

const MODES = [
  ['none', 'none'],
  ['formdata', 'form-data'],
  ['urlencoded', 'x-www-form-urlencoded'],
  ['raw', 'raw'],
  ['binary', 'binary'],
  ['graphql', 'GraphQL'],
];

function beautify(text, lang) {
  if (lang === 'json') return JSON.stringify(JSON.parse(text), null, 2);
  if (lang === 'xml' || lang === 'html') {
    let indent = 0;
    return text
      .replace(/>\s*</g, '><')
      .replace(/</g, '\n<')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        if (/^<\//.test(line)) indent = Math.max(0, indent - 1);
        const out = '  '.repeat(indent) + line;
        if (/^<[^!?/][^>]*[^/]>$/.test(line) && !/<\/[^>]+>$/.test(line)) indent++;
        return out;
      })
      .join('\n');
  }
  return text;
}

export default function BodyEditor({ tab, draft, update }) {
  const body = draft.body;
  const toast = useStore((s) => s.toast);
  const wid = useStore((s) => s.wid);
  const activeEnvId = useStore((s) => s.activeEnvId);
  const [schema, setSchema] = useState(null);
  const [schemaOpen, setSchemaOpen] = useState(false);
  const setBody = (patch) => update((d) => void Object.assign(d.body, patch));

  const pickBinary = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.onchange = async () => {
      const f = input.files[0];
      if (!f) return;
      try {
        const up = await api.upload(f);
        setBody({ binary: { fileId: up.id, fileName: up.name, size: up.size } });
      } catch (e) {
        toast(e.message, 'error');
      }
    };
    input.click();
  };

  const introspect = async () => {
    try {
      const req = structuredClone(draft);
      req.method = 'POST';
      req.scripts = { pre: '', test: '' };
      req.body = { ...req.body, mode: 'graphql', graphql: { query: getIntrospectionQuery(), variables: '' } };
      const { result } = await api.send(wid, { request: req, collectionId: tab.collectionId, parentId: tab.parentId, environmentId: activeEnvId });
      if (result.error) throw new Error(result.error.message);
      const text = new TextDecoder().decode(Uint8Array.from(atob(result.response.bodyBase64), (c) => c.charCodeAt(0)));
      const json = JSON.parse(text);
      if (!json.data) throw new Error(json.errors?.[0]?.message || 'Introspection returned no data');
      setSchema(printSchema(buildClientSchema(json.data)));
      setSchemaOpen(true);
    } catch (e) {
      toast('Schema fetch failed: ' + e.message, 'error');
    }
  };

  return (
    <div className="body-editor">
      <div className="body-modes">
        {MODES.map(([m, label]) => (
          <label key={m} className="radio">
            <input type="radio" checked={body.mode === m} onChange={() => setBody({ mode: m })} />
            {label}
          </label>
        ))}
        {body.mode === 'raw' && (
          <>
            <Select
              className="raw-lang"
              value={body.rawLang}
              onChange={(v) => setBody({ rawLang: v })}
              options={[
                { value: 'text', label: 'Text' },
                { value: 'javascript', label: 'JavaScript' },
                { value: 'json', label: 'JSON' },
                { value: 'html', label: 'HTML' },
                { value: 'xml', label: 'XML' },
              ]}
            />
            <div className="spacer" />
            <button
              className="link-btn"
              onClick={() => {
                try {
                  setBody({ raw: beautify(body.raw, body.rawLang) });
                } catch (e) {
                  toast('Cannot beautify: ' + e.message, 'error');
                }
              }}
            >
              Beautify
            </button>
          </>
        )}
        {body.mode === 'graphql' && (
          <>
            <div className="spacer" />
            <button className="link-btn" onClick={introspect}>
              Fetch schema
            </button>
            {schema && (
              <button className="link-btn" onClick={() => setSchemaOpen(true)}>
                View schema
              </button>
            )}
          </>
        )}
      </div>
      <div className="body-content">
        {body.mode === 'none' && <div className="hint center">This request does not have a body</div>}
        {body.mode === 'raw' && <CodeEditor value={body.raw} onChange={(raw) => setBody({ raw })} lang={body.rawLang} />}
        {body.mode === 'urlencoded' && <KeyValueEditor rows={body.urlencoded} onChange={(urlencoded) => setBody({ urlencoded })} />}
        {body.mode === 'formdata' && <KeyValueEditor rows={body.formdata} onChange={(formdata) => setBody({ formdata })} files />}
        {body.mode === 'binary' && (
          <div className="binary-pick">
            <button className="btn" onClick={pickBinary}>
              {body.binary?.fileId ? 'Change file' : 'Select file'}
            </button>
            {body.binary?.fileName && (
              <span>
                {body.binary.fileName} {body.binary.size ? `(${fmtBytes(body.binary.size)})` : ''} {!body.binary.fileId && <span className="warn">— select the file again to upload it</span>}
              </span>
            )}
          </div>
        )}
        {body.mode === 'graphql' && (
          <div className="graphql">
            <div className="gql-pane">
              <div className="pane-label">QUERY</div>
              <CodeEditor value={body.graphql.query} onChange={(query) => setBody({ graphql: { ...body.graphql, query } })} lang="text" placeholder="query { ... }" />
            </div>
            <div className="gql-pane">
              <div className="pane-label">GRAPHQL VARIABLES</div>
              <CodeEditor value={body.graphql.variables} onChange={(variables) => setBody({ graphql: { ...body.graphql, variables } })} lang="json" placeholder='{ "id": 1 }' />
            </div>
          </div>
        )}
      </div>
      {schemaOpen && (
        <Modal title="GraphQL Schema" onClose={() => setSchemaOpen(false)} width={800}>
          <div style={{ height: '65vh' }}>
            <CodeEditor value={schema} readOnly lang="text" />
          </div>
        </Modal>
      )}
    </div>
  );
}
