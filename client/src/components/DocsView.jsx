import React, { useMemo, useState } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { resolveAuth, connBadge } from '@shared/model.js';
import { useStore } from '../store.js';
import { MethodBadge, statusClass } from './ui.jsx';
import { AUTH_LABELS } from './AuthEditor.jsx';

export function Markdown({ text, className = '' }) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(text || '', { gfm: true, breaks: true })), [text]);
  return <div className={'markdown ' + className} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Description editor with Edit / Preview toggle. */
export function DescriptionEditor({ value, onChange, placeholder }) {
  const [mode, setMode] = useState(value ? 'preview' : 'edit');
  return (
    <div className="desc-editor">
      <div className="desc-tabs">
        <button className={`seg-btn ${mode === 'edit' ? 'on' : ''}`} onClick={() => setMode('edit')}>
          Edit
        </button>
        <button className={`seg-btn ${mode === 'preview' ? 'on' : ''}`} onClick={() => setMode('preview')}>
          Preview
        </button>
        <span className="hint">Markdown supported</span>
      </div>
      {mode === 'edit' ? (
        <textarea className="docs-text" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} autoFocus={!!value} />
      ) : value ? (
        <div className="docs-preview" onDoubleClick={() => setMode('edit')} title="Double-click to edit">
          <Markdown text={value} />
        </div>
      ) : (
        <div className="hint pad">No description yet.</div>
      )}
    </div>
  );
}

const slug = (id) => 'doc-' + id;

function Section({ title, children }) {
  return (
    <div className="doc-section">
      <div className="doc-section-title">{title}</div>
      {children}
    </div>
  );
}

function KvTable({ rows }) {
  const list = (rows || []).filter((r) => r.key && r.enabled !== false);
  if (!list.length) return null;
  return (
    <table className="data-table doc-table">
      <tbody>
        {list.map((r, i) => (
          <tr key={i}>
            <td className="mono">{r.key}</td>
            <td className="mono wrap">{r.type === 'file' ? `[file] ${r.fileName || ''}` : r.value}</td>
            {list.some((x) => x.description) && <td className="dim">{r.description}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function bodyText(b) {
  if (!b || b.mode === 'none') return null;
  if (b.mode === 'raw') {
    if (b.rawLang === 'json') {
      try {
        return JSON.stringify(JSON.parse(b.raw), null, 2);
      } catch {}
    }
    return b.raw;
  }
  if (b.mode === 'graphql') return b.graphql?.query + (b.graphql?.variables ? '\n\n# variables\n' + b.graphql.variables : '');
  return null;
}

function RequestDoc({ item, chain, colId }) {
  const s = useStore.getState();
  const { auth, source } = resolveAuth([...chain, item]);
  const body = bodyText(item.body);
  return (
    <article className="doc-request" id={slug(item.id)}>
      <h3>
        <MethodBadge method={item.type === 'ws' ? connBadge(item) : item.method} short={false} /> <span>{item.name}</span>
        <button className="link-btn" onClick={() => s.openItem(colId, item.id)}>
          Open request
        </button>
      </h3>
      <pre className="doc-url">{item.url || '(no URL)'}</pre>
      {item.description && <Markdown text={item.description} />}
      {auth.type !== 'noauth' && (
        <Section title="Authorization">
          <div className="dim">
            {AUTH_LABELS[auth.type] || auth.type}
            {source && source.id !== item.id ? ` · inherited from ${source.name}` : ''}
          </div>
        </Section>
      )}
      {(item.pathVars || []).length > 0 && (
        <Section title="Path variables">
          <KvTable rows={item.pathVars} />
        </Section>
      )}
      {(item.params || []).some((p) => p.key && p.enabled !== false) && (
        <Section title="Query params">
          <KvTable rows={item.params} />
        </Section>
      )}
      {(item.headers || []).some((p) => p.key && p.enabled !== false) && (
        <Section title="Headers">
          <KvTable rows={item.headers} />
        </Section>
      )}
      {item.body && item.body.mode !== 'none' && (
        <Section title={`Body · ${item.body.mode === 'raw' ? item.body.rawLang : item.body.mode}`}>
          {body != null ? <pre className="raw-block">{body}</pre> : <KvTable rows={item.body[item.body.mode]} />}
        </Section>
      )}
      {(item.examples || []).length > 0 && (
        <Section title="Examples">
          {item.examples.map((ex) => (
            <details key={ex.id} className="doc-example">
              <summary>
                <span className={'status ' + statusClass(ex.code)}>{ex.code}</span> {ex.name}
              </summary>
              <pre className="raw-block">{(() => {
                try {
                  return JSON.stringify(JSON.parse(ex.body), null, 2);
                } catch {
                  return ex.body;
                }
              })()}</pre>
            </details>
          ))}
        </Section>
      )}
    </article>
  );
}

/** Generated documentation for a collection or folder. */
export default function DocsView({ collectionId, nodeId }) {
  const col = useStore((s) => s.collections.find((c) => c.id === collectionId));
  if (!col) return null;
  const find = (n, trail) => (n.id === nodeId ? { n, trail } : (n.items || []).reduce((acc, c) => acc || find(c, [...trail, n]), null));
  const hit = find(col, []);
  if (!hit) return null;
  const root = hit.n;
  const blocks = [];
  const toc = [];
  const walkDocs = (node, chain, depth) => {
    for (const c of node.items || []) {
      if (c.type === 'folder') {
        toc.push({ id: c.id, name: c.name, depth, folder: true });
        blocks.push(
          <section key={c.id} className="doc-folder" id={slug(c.id)}>
            <h2>{c.name}</h2>
            {c.description && <Markdown text={c.description} />}
          </section>
        );
        walkDocs(c, [...chain, c], depth + 1);
      } else {
        toc.push({ id: c.id, name: c.name, depth, method: c.type === 'ws' ? connBadge(c) : c.method });
        blocks.push(<RequestDoc key={c.id} item={c} chain={chain} colId={col.id} />);
      }
    }
  };
  walkDocs(root, [...hit.trail, root], 0);
  return (
    <div className="docs-view">
      <nav className="docs-toc">
        <div className="docs-toc-title">{root.name}</div>
        {toc.map((t) => (
          <a key={t.id} href={'#' + slug(t.id)} style={{ paddingLeft: 8 + t.depth * 12 }} className={t.folder ? 'toc-folder' : ''} onClick={(e) => (e.preventDefault(), document.getElementById(slug(t.id))?.scrollIntoView({ behavior: 'smooth', block: 'start' }))}>
            {t.method && <MethodBadge method={t.method} />} {t.name}
          </a>
        ))}
      </nav>
      <div className="docs-content">
        <h1>{root.name}</h1>
        {root.description ? <Markdown text={root.description} /> : <p className="hint">No description. Add one in the Overview tab.</p>}
        {root.type === 'collection' && (root.variables || []).length > 0 && (
          <Section title="Collection variables">
            <KvTable rows={root.variables} />
          </Section>
        )}
        {blocks}
        {!toc.length && <p className="hint">Nothing to document yet.</p>}
      </div>
    </div>
  );
}
