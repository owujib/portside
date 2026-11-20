import React, { useMemo } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { json } from '@codemirror/lang-json';
import { javascript } from '@codemirror/lang-javascript';
import { xml } from '@codemirror/lang-xml';
import { html } from '@codemirror/lang-html';
import { EditorView } from '@codemirror/view';
import { useStore } from '../store.js';

const langs = {
  json: () => json(),
  javascript: () => javascript(),
  xml: () => xml(),
  html: () => html(),
};

export default function CodeEditor({ value, onChange, lang = 'text', readOnly = false, height = '100%', placeholder, wrap = true, minHeight, className = '', onCreateEditor, extensions: extra }) {
  const theme = useStore((s) => s.theme);
  const extensions = useMemo(() => {
    const ext = [];
    if (langs[lang]) ext.push(langs[lang]());
    if (wrap) ext.push(EditorView.lineWrapping);
    if (extra) ext.push(...[].concat(extra));
    return ext;
  }, [lang, wrap, extra]);
  return (
    <CodeMirror
      className={'code-editor ' + className}
      value={value ?? ''}
      onChange={onChange}
      extensions={extensions}
      theme={theme === 'dark' ? 'dark' : 'light'}
      readOnly={readOnly}
      editable={!readOnly}
      height={height}
      minHeight={minHeight}
      placeholder={placeholder}
      onCreateEditor={onCreateEditor}
      basicSetup={{ foldGutter: true, highlightActiveLine: !readOnly, autocompletion: !readOnly, lineNumbers: true, tabSize: 2 }}
    />
  );
}
