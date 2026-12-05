import React, { useEffect, useMemo, useRef } from 'react';
import { EditorView } from '@codemirror/view';
import CodeEditor from './CodeEditor.jsx';
import { useVars } from './VarInput.jsx';
import { scriptCompletions } from '../pmCompletions.js';

const PRE = [
  ['Get an environment variable', 'pm.environment.get("variable_key");'],
  ['Get a global variable', 'pm.globals.get("variable_key");'],
  ['Get a variable', 'pm.variables.get("variable_key");'],
  ['Get a collection variable', 'pm.collectionVariables.get("variable_key");'],
  ['Set an environment variable', 'pm.environment.set("variable_key", "variable_value");'],
  ['Set a global variable', 'pm.globals.set("variable_key", "variable_value");'],
  ['Set a collection variable', 'pm.collectionVariables.set("variable_key", "variable_value");'],
  ['Clear an environment variable', 'pm.environment.unset("variable_key");'],
  ['Add a header', 'pm.request.headers.add({ key: "X-Request-Id", value: pm.variables.replaceIn("{{$guid}}") });'],
  ['Generate HMAC signature', 'const ts = Date.now().toString();\nconst sig = CryptoJS.HmacSHA256(ts + pm.request.body.raw, pm.environment.get("secret")).toString();\npm.request.headers.upsert({ key: "X-Signature", value: sig });\npm.request.headers.upsert({ key: "X-Timestamp", value: ts });'],
  ['Send a request', 'const res = await pm.sendRequest("https://postman-echo.com/get");\nconsole.log(res.json());'],
  ['Fetch & store auth token', 'const res = await pm.sendRequest({\n  url: pm.environment.get("baseUrl") + "/auth/token",\n  method: "POST",\n  header: { "Content-Type": "application/json" },\n  body: { mode: "raw", raw: JSON.stringify({ username: pm.environment.get("user"), password: pm.environment.get("pass") }) }\n});\npm.environment.set("token", res.json().token);'],
  ['Skip this request', 'pm.execution.skipRequest();'],
];

const TEST = [
  ['Status code is 200', 'pm.test("Status code is 200", function () {\n  pm.response.to.have.status(200);\n});'],
  ['Response time is less than 200ms', 'pm.test("Response time is less than 200ms", function () {\n  pm.expect(pm.response.responseTime).to.be.below(200);\n});'],
  ['Response body: JSON value check', 'pm.test("Your test name", function () {\n  const jsonData = pm.response.json();\n  pm.expect(jsonData.value).to.eql(100);\n});'],
  ['Response body: Contains string', 'pm.test("Body matches string", function () {\n  pm.expect(pm.response.text()).to.include("string_you_want_to_search");\n});'],
  ['Response body: Is equal to a string', 'pm.test("Body is correct", function () {\n  pm.response.to.have.body("response_body_string");\n});'],
  ['Response headers: Content-Type header check', 'pm.test("Content-Type is present", function () {\n  pm.response.to.have.header("Content-Type");\n});'],
  ['Successful POST request', 'pm.test("Successful POST request", function () {\n  pm.expect(pm.response.code).to.be.oneOf([201, 202]);\n});'],
  ['Status code: Code name has string', 'pm.test("Status code name has string", function () {\n  pm.response.to.have.status("Created");\n});'],
  ['Validate JSON schema', 'const schema = {\n  type: "object",\n  required: ["id"],\n  properties: { id: { type: "number" } }\n};\n\npm.test("Schema is valid", function () {\n  pm.response.to.have.jsonSchema(schema);\n});'],
  ['Save value to environment', 'const jsonData = pm.response.json();\npm.environment.set("token", jsonData.token);'],
  ['Visualize response as table', 'const template = `\n<table style="border-collapse:collapse">\n  <tr><th>Key</th><th>Value</th></tr>\n  {{#each rows}}<tr><td>{{this.k}}</td><td>{{this.v}}</td></tr>{{/each}}\n</table>`;\nconst data = pm.response.json();\npm.visualizer.set(template, { rows: Object.entries(data).map(([k, v]) => ({ k, v: JSON.stringify(v) })) });'],
  ['Set next request', 'pm.execution.setNextRequest("Request name");'],
  ['Stop the run', 'pm.execution.setNextRequest(null);'],
  ['Convert XML body to JSON', 'const jsonObject = xml2Json(pm.response.text());'],
  ['Use Tiny Validator / Ajv', 'const Ajv = require("ajv");\nconst ajv = new Ajv();\nconst validate = ajv.compile({ type: "object" });\npm.test("valid", () => pm.expect(validate(pm.response.json())).to.be.true);'],
];

/** goTo: { line, column, nonce } moves the cursor to a script error (from the response pane or runner). */
export default function ScriptEditor({ value, onChange, kind = 'pre', goTo, onGoToDone, collectionId }) {
  const view = useRef(null);
  const vars = useVars(collectionId);
  const varsRef = useRef(vars);
  varsRef.current = vars;
  const completions = useMemo(() => scriptCompletions(() => varsRef.current.names), []);
  const jump = () => {
    const v = view.current;
    if (!v || !goTo?.line) return;
    const line = v.state.doc.line(Math.min(Math.max(1, goTo.line), v.state.doc.lines));
    const pos = Math.min(line.from + Math.max(0, (goTo.column || 1) - 1), line.to);
    v.dispatch({ selection: { anchor: line.from, head: line.to > line.from ? line.to : pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    v.focus();
    onGoToDone?.();
  };
  useEffect(jump, [goTo?.nonce]);
  const insert = (code) => {
    const v = view.current;
    if (!v) return onChange((value ? value + '\n' : '') + code);
    const pos = v.state.selection.main.head;
    const prefix = pos > 0 && v.state.doc.sliceString(pos - 1, pos) !== '\n' ? '\n' : '';
    v.dispatch({ changes: { from: pos, insert: prefix + code + '\n' }, selection: { anchor: pos + prefix.length + code.length + 1 } });
    v.focus();
  };
  const snippets = kind === 'pre' ? PRE : [...TEST, ...PRE.slice(0, 7)];
  return (
    <div className="script-editor">
      <div className="script-code">
        <CodeEditor value={value} onChange={onChange} lang="javascript" extensions={completions} onCreateEditor={(v) => ((view.current = v), setTimeout(jump))} placeholder={kind === 'pre' ? '// Runs before the request is sent. Use pm.* to read/set variables or modify pm.request.' : '// Runs after the response is received. Use pm.test() and pm.expect() to write tests.'} />
      </div>
      <div className="snippets">
        <div className="snippets-head">Snippets</div>
        {snippets.map(([label, code]) => (
          <button key={label} className="snippet" onClick={() => insert(code)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
