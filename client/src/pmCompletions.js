// Autocomplete for pre-request / post-response scripts: the pm.* API the sandbox actually implements
// (server/sandbox.js), sandbox globals, require() module names and variable names inside get("…").
import { javascriptLanguage } from '@codemirror/lang-javascript';

const fn = (detail, info) => ({ type: 'function', detail, info });
const prop = (detail, info) => ({ type: 'property', detail, info });
const ns = (children, info) => ({ type: 'namespace', children, info });

const scope = (label) => ({
  get: fn('(name)', `Value of a ${label} variable`),
  set: fn('(name, value)', `Set a ${label} variable (current value)`),
  unset: fn('(name)', `Remove a ${label} variable`),
  has: fn('(name)', `true when the ${label} variable exists`),
  clear: fn('()', `Remove all ${label} variables`),
  toObject: fn('()', `All ${label} variables as an object`),
  replaceIn: fn('(text)', 'Replace {{variables}} in a string'),
});
const propertyList = (what) => ({
  get: fn('(key)', `Value of a ${what}`),
  has: fn('(key)', `true when the ${what} exists`),
  add: fn('({ key, value })', `Add a ${what}`),
  upsert: fn('({ key, value })', `Add or replace a ${what}`),
  remove: fn('(key)', `Remove a ${what}`),
  toObject: fn('()', `All ${what}s as an object`),
  all: fn('()', `All ${what}s as an array`),
  each: fn('(callback)', `Iterate over ${what}s`),
  count: fn('()', `Number of ${what}s`),
});
const cookieList = {
  get: fn('(name)', 'Cookie value'),
  has: fn('(name)', 'true when the cookie exists'),
  toObject: fn('()', 'All cookies as an object'),
  all: fn('()', 'All cookies'),
  count: fn('()', 'Number of cookies'),
  each: fn('(callback)', 'Iterate over cookies'),
};

export const PM_API = {
  pm: ns(
    {
      info: ns({
        eventName: prop('string', '"prerequest" or "test"'),
        iteration: prop('number', 'Current iteration (runner)'),
        iterationCount: prop('number', 'Total iterations (runner)'),
        requestName: prop('string', 'Name of the running request'),
        requestId: prop('string', 'Id of the running request'),
      }),
      environment: ns({ ...scope('environment'), name: prop('string', 'Name of the active environment') }, 'Active environment variables'),
      globals: ns(scope('global'), 'Global variables'),
      collectionVariables: ns(scope('collection'), 'Collection variables'),
      variables: ns({ get: fn('(name)', 'Resolve a variable across all scopes'), set: fn('(name, value)', 'Set a local variable (this run only)'), unset: fn('(name)', 'Remove a local variable'), has: fn('(name)', 'true when defined in any scope'), toObject: fn('()', 'All variables, resolved'), replaceIn: fn('(text)', 'Replace {{variables}} in a string') }, 'Variables from every scope, highest priority first'),
      iterationData: ns({ get: fn('(name)', 'Value from the current data-file row'), has: fn('(name)', ''), toObject: fn('()', 'Current data-file row') }, 'Data file row (collection runner)'),
      vault: ns({ get: fn('(name) → Promise', 'Read a vault secret (needs "Allow scripts to use the vault")'), set: fn('(name, value) → Promise', 'Store a vault secret'), unset: fn('(name) → Promise', 'Delete a vault secret') }, 'Encrypted secrets on this device'),
      request: ns(
        {
          url: ns({
            toString: fn('()', 'Full URL'),
            update: fn('(url)', 'Replace the URL'),
            getHost: fn('()', 'Host name'),
            getPath: fn('()', 'Path'),
            getPathWithQuery: fn('()', 'Path and query string'),
            getQueryString: fn('()', 'Query string'),
            getRemote: fn('(forcePort?)', 'host:port'),
            addQueryParams: fn('(params)', 'Add query parameters'),
            removeQueryParams: fn('(names)', 'Remove query parameters'),
            query: ns(propertyList('query parameter')),
            variables: ns(propertyList('path variable')),
            protocol: prop('string'),
            host: prop('string[]'),
            path: prop('string[]'),
            port: prop('string'),
            hash: prop('string'),
          }),
          method: prop('string', 'HTTP method (can be changed)'),
          headers: ns(propertyList('header'), 'Request headers'),
          body: ns({ mode: prop('string'), raw: prop('string'), urlencoded: ns(propertyList('field')), formdata: ns(propertyList('field')), graphql: prop('object'), update: fn('(body)', 'Replace the body'), isEmpty: fn('()', ''), toString: fn('()', '') }),
          auth: prop('object', 'Auth settings of the request'),
          name: prop('string'),
          id: prop('string'),
          addHeader: fn('({ key, value })'),
          removeHeader: fn('(key)'),
          upsertHeader: fn('({ key, value })'),
          toJSON: fn('()'),
        },
        'The request being sent (changes in pre-request scripts are applied)'
      ),
      response: ns(
        {
          code: prop('number', 'Status code'),
          status: prop('string', 'Status text'),
          headers: ns(propertyList('header')),
          responseTime: prop('number', 'Milliseconds'),
          responseSize: prop('number', 'Body bytes'),
          text: fn('()', 'Body as text'),
          json: fn('()', 'Body parsed as JSON'),
          cookies: ns(cookieList),
          size: fn('()', '{ body, header, total }'),
          contentInfo: fn('()', '{ mimeType, charset, fileName, fileExtension }'),
          dataURI: fn('()', 'Body as a data: URI'),
          reason: fn('()', 'Status text'),
          to: prop('Assertion', 'pm.response.to.have.status(200), .to.be.ok, .to.have.header(…), .to.have.jsonBody(…), .to.have.jsonSchema(…)'),
        },
        'The response (post-response scripts)'
      ),
      cookies: ns({ ...cookieList, jar: fn('()', 'Cookie jar: get/getAll/set/unset/clear for a URL') }),
      test: fn('(name, fn)', 'Define a test'),
      expect: fn('(value)', 'Chai assertion'),
      sendRequest: fn('(request, callback?) → Promise', 'Send another HTTP request'),
      execution: ns({ setNextRequest: fn('(nameOrId | null)', 'Runner: choose the next request (null stops the run)'), skipRequest: fn('()', 'Pre-request: do not send this request'), location: prop('string[]', 'Collection › request; .current is the request name') }),
      visualizer: ns({ set: fn('(template, data, options?)', 'Render a Handlebars template in the Visualize tab'), clear: fn('()') }),
      require: fn('(name)', 'Package library (not available locally)'),
    },
    'Postman scripting API'
  ),
  console: ns({ log: fn('(...args)'), info: fn('(...args)'), warn: fn('(...args)'), error: fn('(...args)'), debug: fn('(...args)') }, 'Output goes to the Console'),
  require: fn('(module)', 'Bundled modules'),
  CryptoJS: prop('object', 'crypto-js'),
  _: prop('object', 'lodash'),
  xml2Json: fn('(xml)', 'Parse XML to an object'),
  atob: fn('(base64)'),
  btoa: fn('(text)'),
  postman: ns({ setNextRequest: fn('(name)'), setEnvironmentVariable: fn('(k, v)'), getEnvironmentVariable: fn('(k)'), setGlobalVariable: fn('(k, v)'), getGlobalVariable: fn('(k)'), getResponseHeader: fn('(name)') }, 'Legacy API'),
};

export const MODULES = ['lodash', 'chai', 'crypto-js', 'ajv', 'uuid', 'buffer', 'url', 'util', 'xml2js', 'fast-xml-parser', 'csv-parse/lib/sync', 'csv-parse/sync', 'tv4', 'path', 'assert', 'events', 'querystring', 'string_decoder'];

const SCOPE_FOR = { environment: 'Environment', globals: 'Global', collectionVariables: 'Collection', variables: null, iterationData: 'Data' };

function lookupPath(path) {
  let node = { children: PM_API };
  for (const part of path) {
    node = node.children?.[part];
    if (!node) return null;
  }
  return node;
}

/**
 * getVarNames(): [{ name, scope }] from the editor context (active environment, collection, globals).
 * Returns a CodeMirror extension that adds these completions to JavaScript.
 */
export function scriptCompletions(getVarNames = () => []) {
  const source = (ctx) => {
    // inside a string argument: variable names or module names
    const strArg = ctx.matchBefore(/(pm\.(environment|globals|collectionVariables|variables|iterationData)\.(get|set|unset|has)|require)\(\s*(["'`])([\w.$:/-]*)$/);
    if (strArg) {
      const m = /(pm\.(\w+)\.\w+|require)\(\s*(["'`])([\w.$:/-]*)$/.exec(strArg.text);
      const typed = m[4];
      const from = strArg.to - typed.length;
      if (m[1] === 'require') return { from, options: MODULES.map((label) => ({ label, type: 'text', detail: 'module' })), validFor: /^[\w./-]*$/ };
      const want = SCOPE_FOR[m[2]];
      const names = getVarNames().filter((v) => !v.name.startsWith('$') && (!want || v.scope === want));
      return { from, options: names.map((v) => ({ label: v.name, type: 'variable', detail: v.scope })), validFor: /^[\w.$:-]*$/ };
    }
    const word = ctx.matchBefore(/[\w$]+(?:\.[\w$]*)*$/);
    if (!word || (word.from === word.to && !ctx.explicit)) return null;
    const parts = word.text.split('.');
    const last = parts.pop();
    const parent = parts.length ? lookupPath(parts) : { children: PM_API };
    if (!parent?.children) return null;
    return {
      from: word.to - last.length,
      options: Object.entries(parent.children).map(([label, d]) => ({
        label,
        type: d.type === 'namespace' ? 'namespace' : d.type === 'function' ? 'function' : 'property',
        detail: d.detail || (d.type === 'namespace' ? '{…}' : ''),
        info: d.info || undefined,
        // functions insert "name()" with the cursor between the parentheses
        apply:
          d.type === 'function'
            ? (view, _c, from, to) => {
                const next = view.state.doc.sliceString(to, to + 1);
                const insert = next === '(' ? label : label + '()';
                view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + label.length + 1 } });
              }
            : label,
        boost: parts.length ? 1 : label === 'pm' ? 2 : 0,
      })),
      validFor: /^[\w$]*$/,
    };
  };
  return javascriptLanguage.data.of({ autocomplete: source });
}
