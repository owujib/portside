// Code snippet generators. Input is a fully resolved request:
// { method, url, headers: [{key,value}], body: { mode, raw, urlencoded:[{key,value}], formdata:[{key,value,type,fileName}] } }

const sq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
const dq = (s) => JSON.stringify(String(s));
const tryJson = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};
const bodyMode = (r) => (r.body && r.body.mode !== 'none' ? r.body.mode : null);
const enc = encodeURIComponent;
const formStr = (pairs) => pairs.map((p) => `${enc(p.key)}=${enc(p.value)}`).join('&');

function curl(r) {
  const parts = [`curl --location --request ${r.method} ${sq(r.url)}`];
  for (const h of r.headers) parts.push(`--header ${sq(`${h.key}: ${h.value}`)}`);
  const m = bodyMode(r);
  if (m === 'raw') parts.push(`--data-raw ${sq(r.body.raw)}`);
  if (m === 'urlencoded') for (const p of r.body.urlencoded) parts.push(`--data-urlencode ${sq(`${p.key}=${p.value}`)}`);
  if (m === 'formdata')
    for (const p of r.body.formdata) parts.push(p.type === 'file' ? `--form ${sq(`${p.key}=@"${p.fileName || 'file'}"`)}` : `--form ${sq(`${p.key}="${p.value}"`)}`);
  if (m === 'binary') parts.push(`--data-binary ${sq('@' + (r.body.binary?.fileName || 'file'))}`);
  return parts.join(' \\\n');
}

/**
 * cURL for Windows cmd.exe (curl.exe ships with Windows 10+): double quotes, ^ line continuation.
 * Inside double quotes curl.exe needs \" for a quote; cmd needs %% only in batch files, so % is left alone.
 */
const cq = (s) => '"' + String(s).replace(/\\(?=\\*")/g, '\\\\').replace(/"/g, '\\"') + '"';
function curlCmd(r) {
  const parts = [`curl --location --request ${r.method} ${cq(r.url)}`];
  for (const h of r.headers) parts.push(`--header ${cq(`${h.key}: ${h.value}`)}`);
  const m = bodyMode(r);
  if (m === 'raw') parts.push(`--data-raw ${cq(r.body.raw.replace(/\r?\n/g, ' '))}`);
  if (m === 'urlencoded') for (const p of r.body.urlencoded) parts.push(`--data-urlencode ${cq(`${p.key}=${p.value}`)}`);
  if (m === 'formdata') for (const p of r.body.formdata) parts.push(p.type === 'file' ? `--form ${cq(`${p.key}=@${p.fileName || 'file'}`)}` : `--form ${cq(`${p.key}=${p.value}`)}`);
  if (m === 'binary') parts.push(`--data-binary ${cq('@' + (r.body.binary?.fileName || 'file'))}`);
  return parts.join(' ^\n  ');
}

function httpie(r) {
  const m = bodyMode(r);
  const parts = ['http', '--follow', '--timeout 3600'];
  if (m === 'urlencoded') parts.push('--form');
  if (m === 'formdata') parts.push('--multipart');
  if (m === 'raw') parts.push(`--raw ${sq(r.body.raw)}`);
  parts.push(r.method, sq(r.url));
  for (const h of r.headers) parts.push(sq(`${h.key}:${h.value}`));
  if (m === 'urlencoded') for (const p of r.body.urlencoded) parts.push(sq(`${p.key}=${p.value}`));
  if (m === 'formdata') for (const p of r.body.formdata) parts.push(p.type === 'file' ? sq(`${p.key}@${p.fileName}`) : sq(`${p.key}=${p.value}`));
  return parts.join(' \\\n  ');
}

function wget(r) {
  const parts = ['wget --no-check-certificate --quiet', `--method ${r.method}`, '--timeout=0'];
  for (const h of r.headers) parts.push(`--header ${sq(`${h.key}: ${h.value}`)}`);
  const m = bodyMode(r);
  if (m === 'raw') parts.push(`--body-data ${sq(r.body.raw)}`);
  if (m === 'urlencoded') parts.push(`--body-data ${sq(formStr(r.body.urlencoded))}`);
  parts.push(`-O - ${sq(r.url)}`);
  return parts.join(' \\\n  ');
}

// PowerShell literal strings: single quotes, '' for a quote. Double quotes would expand $variables.
const psq = (s) => "'" + String(s).replace(/'/g, "''") + "'";

function powershell(r) {
  const out = [];
  if (r.headers.length) {
    out.push('$headers = New-Object "System.Collections.Generic.Dictionary[[String],[String]]"');
    for (const h of r.headers) out.push(`$headers.Add(${psq(h.key)}, ${psq(h.value)})`);
    out.push('');
  }
  const m = bodyMode(r);
  let bodyArg = '';
  if (m === 'raw') {
    // literal here-string (no $ expansion) unless the body itself contains a line starting with '@
    const raw = r.body.raw;
    out.push(/(^|\n)'@/.test(raw) ? `$body = ${psq(raw)}` : `$body = @'\n${raw}\n'@`, '');
    bodyArg = ' -Body $body';
  } else if (m === 'urlencoded') {
    out.push(`$body = ${psq(formStr(r.body.urlencoded))}`, '');
    bodyArg = ' -Body $body';
  } else if (m === 'formdata') {
    out.push('$form = @{');
    for (const p of r.body.formdata) out.push(`    ${psq(p.key)} = ${p.type === 'file' ? `Get-Item -Path ${psq(p.fileName)}` : psq(p.value)}`);
    out.push('}', '');
    bodyArg = ' -Form $form';
  }
  out.push(`$response = Invoke-RestMethod ${psq(r.url)} -Method '${r.method}'${r.headers.length ? ' -Headers $headers' : ''}${bodyArg}`);
  out.push('$response | ConvertTo-Json -Depth 10');
  return out.join('\n');
}

function jsBody(r, lines, varName = 'raw') {
  const m = bodyMode(r);
  if (m === 'raw') {
    const j = r.body.rawLang === 'json' ? tryJson(r.body.raw) : undefined;
    lines.push(j !== undefined ? `const ${varName} = JSON.stringify(${JSON.stringify(j, null, 2)});` : `const ${varName} = ${dq(r.body.raw)};`);
    return varName;
  }
  if (m === 'urlencoded') {
    lines.push('const urlencoded = new URLSearchParams();');
    for (const p of r.body.urlencoded) lines.push(`urlencoded.append(${dq(p.key)}, ${dq(p.value)});`);
    return 'urlencoded';
  }
  if (m === 'formdata') {
    lines.push('const formdata = new FormData();');
    for (const p of r.body.formdata)
      lines.push(p.type === 'file' ? `formdata.append(${dq(p.key)}, fileInput.files[0], ${dq(p.fileName || 'file')});` : `formdata.append(${dq(p.key)}, ${dq(p.value)});`);
    return 'formdata';
  }
  return null;
}

function fetchJs(r) {
  const lines = [];
  if (r.headers.length) {
    lines.push('const myHeaders = new Headers();');
    for (const h of r.headers) lines.push(`myHeaders.append(${dq(h.key)}, ${dq(h.value)});`);
    lines.push('');
  }
  const b = jsBody(r, lines);
  if (b) lines.push('');
  lines.push('const requestOptions = {', `  method: ${dq(r.method)},`);
  if (r.headers.length) lines.push('  headers: myHeaders,');
  if (b) lines.push(`  body: ${b},`);
  lines.push('  redirect: "follow"', '};', '');
  lines.push(`fetch(${dq(r.url)}, requestOptions)`, '  .then((response) => response.text())', '  .then((result) => console.log(result))', '  .catch((error) => console.error(error));');
  return lines.join('\n');
}

function axios(r) {
  const lines = ["const axios = require('axios');"];
  const m = bodyMode(r);
  if (m === 'formdata') lines.push("const FormData = require('form-data');", "const fs = require('fs');");
  if (m === 'urlencoded') lines.push("const qs = require('qs');");
  lines.push('');
  let dataVar = null;
  if (m === 'raw') {
    const j = r.body.rawLang === 'json' ? tryJson(r.body.raw) : undefined;
    lines.push(j !== undefined ? `let data = JSON.stringify(${JSON.stringify(j, null, 2)});` : `let data = ${dq(r.body.raw)};`);
    dataVar = 'data';
  } else if (m === 'urlencoded') {
    lines.push(`let data = qs.stringify(${JSON.stringify(Object.fromEntries(r.body.urlencoded.map((p) => [p.key, p.value])), null, 2)});`);
    dataVar = 'data';
  } else if (m === 'formdata') {
    lines.push('let data = new FormData();');
    for (const p of r.body.formdata)
      lines.push(p.type === 'file' ? `data.append(${dq(p.key)}, fs.createReadStream(${dq(p.fileName || 'file')}));` : `data.append(${dq(p.key)}, ${dq(p.value)});`);
    dataVar = 'data';
  }
  lines.push('', 'let config = {', `  method: ${dq(r.method.toLowerCase())},`, '  maxBodyLength: Infinity,', `  url: ${dq(r.url)},`);
  const hdrs = r.headers.map((h) => `    ${dq(h.key)}: ${dq(h.value)}`);
  if (m === 'formdata') hdrs.push('    ...data.getHeaders()');
  if (hdrs.length) lines.push('  headers: {', hdrs.join(',\n'), '  },');
  if (dataVar) lines.push(`  data: ${dataVar}`);
  lines.push('};', '', 'axios.request(config)', '  .then((response) => console.log(JSON.stringify(response.data)))', '  .catch((error) => console.log(error));');
  return lines.join('\n');
}

const pyStr = (s) => JSON.stringify(String(s));
function pythonRequests(r) {
  const lines = ['import requests'];
  const m = bodyMode(r);
  const j = m === 'raw' && r.body.rawLang === 'json' ? tryJson(r.body.raw) : undefined;
  if (j !== undefined) lines.push('import json');
  lines.push('', `url = ${pyStr(r.url)}`, '');
  let files = false;
  if (m === 'raw') lines.push(j !== undefined ? `payload = json.dumps(${pyLiteral(j)})` : `payload = ${pyStr(r.body.raw)}`);
  else if (m === 'urlencoded') lines.push(`payload = ${pyStr(formStr(r.body.urlencoded))}`);
  else if (m === 'formdata') {
    const texts = r.body.formdata.filter((p) => p.type !== 'file');
    const fl = r.body.formdata.filter((p) => p.type === 'file');
    lines.push(`payload = {${texts.map((p) => `${pyStr(p.key)}: ${pyStr(p.value)}`).join(', ')}}`);
    if (fl.length) {
      files = true;
      lines.push('files = [', ...fl.map((p) => `    (${pyStr(p.key)}, (${pyStr(p.fileName)}, open(${pyStr(p.fileName)}, 'rb'))),`), ']');
    }
  } else lines.push('payload = {}');
  lines.push('headers = {', ...r.headers.map((h) => `    ${pyStr(h.key)}: ${pyStr(h.value)},`), '}', '');
  lines.push(`response = requests.request(${pyStr(r.method)}, url, headers=headers, data=payload${files ? ', files=files' : ''})`, '', 'print(response.text)');
  return lines.join('\n');
}
function pyLiteral(v, ind = '') {
  if (v === null) return 'None';
  if (v === true) return 'True';
  if (v === false) return 'False';
  if (typeof v === 'string') return pyStr(v);
  if (typeof v === 'number') return String(v);
  const n = ind + '    ';
  if (Array.isArray(v)) return v.length ? `[\n${v.map((x) => n + pyLiteral(x, n)).join(',\n')}\n${ind}]` : '[]';
  const e = Object.entries(v);
  return e.length ? `{\n${e.map(([k, x]) => `${n}${pyStr(k)}: ${pyLiteral(x, n)}`).join(',\n')}\n${ind}}` : '{}';
}

function goNative(r) {
  const m = bodyMode(r);
  const raw = m === 'raw' ? r.body.raw : m === 'urlencoded' ? formStr(r.body.urlencoded) : null;
  const lit = raw == null ? null : raw.includes('`') ? JSON.stringify(raw) : '`' + raw + '`';
  return [
    'package main',
    '',
    'import (',
    '  "fmt"',
    raw != null ? '  "strings"' : null,
    '  "net/http"',
    '  "io"',
    ')',
    '',
    'func main() {',
    '',
    `  url := ${dq(r.url)}`,
    `  method := ${dq(r.method)}`,
    '',
    raw != null ? `  payload := strings.NewReader(${lit})\n` : null,
    '  client := &http.Client{}',
    `  req, err := http.NewRequest(method, url, ${raw != null ? 'payload' : 'nil'})`,
    '',
    '  if err != nil {',
    '    fmt.Println(err)',
    '    return',
    '  }',
    ...r.headers.map((h) => `  req.Header.Add(${dq(h.key)}, ${dq(h.value)})`),
    '',
    '  res, err := client.Do(req)',
    '  if err != nil {',
    '    fmt.Println(err)',
    '    return',
    '  }',
    '  defer res.Body.Close()',
    '',
    '  body, err := io.ReadAll(res.Body)',
    '  if err != nil {',
    '    fmt.Println(err)',
    '    return',
    '  }',
    '  fmt.Println(string(body))',
    '}',
  ]
    .filter((x) => x !== null)
    .join('\n');
}

function javaOkHttp(r) {
  const m = bodyMode(r);
  const ct = r.headers.find((h) => h.key.toLowerCase() === 'content-type')?.value || (m === 'urlencoded' ? 'application/x-www-form-urlencoded' : 'text/plain');
  const lines = ['OkHttpClient client = new OkHttpClient().newBuilder()', '  .build();'];
  let body = 'null';
  if (m === 'raw' || m === 'urlencoded') {
    lines.push(`MediaType mediaType = MediaType.parse(${dq(ct)});`);
    lines.push(`RequestBody body = RequestBody.create(mediaType, ${dq(m === 'raw' ? r.body.raw : formStr(r.body.urlencoded))});`);
    body = 'body';
  } else if (m === 'formdata') {
    lines.push('RequestBody body = new MultipartBody.Builder().setType(MultipartBody.FORM)');
    for (const p of r.body.formdata)
      lines.push(
        p.type === 'file'
          ? `  .addFormDataPart(${dq(p.key)}, ${dq(p.fileName)}, RequestBody.create(MediaType.parse("application/octet-stream"), new File(${dq(p.fileName)})))`
          : `  .addFormDataPart(${dq(p.key)}, ${dq(p.value)})`
      );
    lines.push('  .build();');
    body = 'body';
  } else if (!['GET', 'HEAD'].includes(r.method)) {
    lines.push('MediaType mediaType = MediaType.parse("text/plain");', 'RequestBody body = RequestBody.create(mediaType, "");');
    body = 'body';
  }
  lines.push('Request request = new Request.Builder()', `  .url(${dq(r.url)})`, `  .method(${dq(r.method)}, ${body})`);
  for (const h of r.headers) lines.push(`  .addHeader(${dq(h.key)}, ${dq(h.value)})`);
  lines.push('  .build();', 'Response response = client.newCall(request).execute();');
  return lines.join('\n');
}

function csharp(r) {
  const m = bodyMode(r);
  const lines = ['var client = new HttpClient();', `var request = new HttpRequestMessage(HttpMethod.${cap(r.method.toLowerCase())}, ${dq(r.url)});`];
  const ct = r.headers.find((h) => h.key.toLowerCase() === 'content-type')?.value;
  for (const h of r.headers) if (h.key.toLowerCase() !== 'content-type') lines.push(`request.Headers.Add(${dq(h.key)}, ${dq(h.value)});`);
  if (m === 'raw') lines.push(`var content = new StringContent(${dq(r.body.raw)}, null, ${dq(ct || 'text/plain')});`, 'request.Content = content;');
  if (m === 'urlencoded') {
    lines.push('var collection = new List<KeyValuePair<string, string>>();');
    for (const p of r.body.urlencoded) lines.push(`collection.Add(new(${dq(p.key)}, ${dq(p.value)}));`);
    lines.push('var content = new FormUrlEncodedContent(collection);', 'request.Content = content;');
  }
  if (m === 'formdata') {
    lines.push('var content = new MultipartFormDataContent();');
    for (const p of r.body.formdata)
      lines.push(
        p.type === 'file'
          ? `content.Add(new StreamContent(File.OpenRead(${dq(p.fileName)})), ${dq(p.key)}, ${dq(p.fileName)});`
          : `content.Add(new StringContent(${dq(p.value)}), ${dq(p.key)});`
      );
    lines.push('request.Content = content;');
  }
  lines.push('var response = await client.SendAsync(request);', 'response.EnsureSuccessStatusCode();', 'Console.WriteLine(await response.Content.ReadAsStringAsync());');
  return lines.join('\n');
}
const cap = (s) => s[0].toUpperCase() + s.slice(1);

function phpCurl(r) {
  const m = bodyMode(r);
  const ph = (s) => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
  const opts = [
    `  CURLOPT_URL => ${ph(r.url)},`,
    '  CURLOPT_RETURNTRANSFER => true,',
    "  CURLOPT_ENCODING => '',",
    '  CURLOPT_MAXREDIRS => 10,',
    '  CURLOPT_TIMEOUT => 0,',
    '  CURLOPT_FOLLOWLOCATION => true,',
    '  CURLOPT_HTTP_VERSION => CURL_HTTP_VERSION_1_1,',
    `  CURLOPT_CUSTOMREQUEST => ${ph(r.method)},`,
  ];
  if (m === 'raw') opts.push(`  CURLOPT_POSTFIELDS => ${ph(r.body.raw)},`);
  if (m === 'urlencoded') opts.push(`  CURLOPT_POSTFIELDS => ${ph(formStr(r.body.urlencoded))},`);
  if (m === 'formdata')
    opts.push(`  CURLOPT_POSTFIELDS => array(${r.body.formdata.map((p) => `${ph(p.key)} => ${p.type === 'file' ? `new CURLFILE(${ph(p.fileName)})` : ph(p.value)}`).join(', ')}),`);
  if (r.headers.length) opts.push('  CURLOPT_HTTPHEADER => array(', ...r.headers.map((h) => `    ${ph(`${h.key}: ${h.value}`)},`), '  ),');
  return ['<?php', '', '$curl = curl_init();', '', 'curl_setopt_array($curl, array(', ...opts, '));', '', '$response = curl_exec($curl);', '', 'curl_close($curl);', 'echo $response;'].join('\n');
}

function ruby(r) {
  const m = bodyMode(r);
  const klass = cap(r.method.toLowerCase());
  const lines = ['require "uri"', 'require "net/http"', '', `url = URI(${dq(r.url)})`, '', 'http = Net::HTTP.new(url.host, url.port);', 'http.use_ssl = url.scheme == "https"', `request = Net::HTTP::${klass}.new(url)`];
  for (const h of r.headers) lines.push(`request[${dq(h.key)}] = ${dq(h.value)}`);
  if (m === 'raw') lines.push(`request.body = ${dq(r.body.raw)}`);
  if (m === 'urlencoded') lines.push(`request.body = ${dq(formStr(r.body.urlencoded))}`);
  if (m === 'formdata') {
    lines.push(`form_data = [${r.body.formdata.map((p) => `[${dq(p.key)}, ${p.type === 'file' ? `File.open(${dq(p.fileName)})` : dq(p.value)}]`).join(', ')}]`);
    lines.push("request.set_form form_data, 'multipart/form-data'");
  }
  lines.push('', 'response = http.request(request)', 'puts response.read_body');
  return lines.join('\n');
}

function rust(r) {
  const m = bodyMode(r);
  const lines = ['#[tokio::main]', 'async fn main() -> Result<(), Box<dyn std::error::Error>> {', '    let client = reqwest::Client::builder()', '        .build()?;', ''];
  if (r.headers.length) {
    lines.push('    let mut headers = reqwest::header::HeaderMap::new();');
    for (const h of r.headers) lines.push(`    headers.insert(${dq(h.key)}, ${dq(h.value)}.parse()?);`);
    lines.push('');
  }
  if (m === 'raw') lines.push(`    let data = ${dq(r.body.raw)};`, '');
  if (m === 'urlencoded') {
    lines.push('    let mut params = std::collections::HashMap::new();');
    for (const p of r.body.urlencoded) lines.push(`    params.insert(${dq(p.key)}, ${dq(p.value)});`);
    lines.push('');
  }
  lines.push(`    let request = client.request(reqwest::Method::from_bytes(b${dq(r.method)})?, ${dq(r.url)})`);
  if (r.headers.length) lines.push('        .headers(headers)');
  if (m === 'raw') lines.push('        .body(data)');
  if (m === 'urlencoded') lines.push('        .form(&params)');
  lines.push('        ;', '', '    let response = request.send().await?;', '    let body = response.text().await?;', '', '    println!("{}", body);', '', '    Ok(())', '}');
  return lines.join('\n');
}

function nodeNative(r) {
  const u = (() => {
    try {
      return new URL(r.url);
    } catch {
      return null;
    }
  })();
  const mod = u?.protocol === 'http:' ? 'http' : 'https';
  const m = bodyMode(r);
  const body = m === 'raw' ? r.body.raw : m === 'urlencoded' ? formStr(r.body.urlencoded) : null;
  return [
    `const ${mod} = require('${mod}');`,
    '',
    'const options = {',
    `  method: ${dq(r.method)},`,
    `  hostname: ${dq(u?.hostname || '')},`,
    u?.port ? `  port: ${u.port},` : null,
    `  path: ${dq(u ? u.pathname + u.search : r.url)},`,
    '  headers: {',
    r.headers.map((h) => `    ${dq(h.key)}: ${dq(h.value)}`).join(',\n'),
    '  },',
    '  maxRedirects: 20',
    '};',
    '',
    `const req = ${mod}.request(options, (res) => {`,
    '  const chunks = [];',
    "  res.on('data', (chunk) => chunks.push(chunk));",
    "  res.on('end', () => console.log(Buffer.concat(chunks).toString()));",
    "  res.on('error', (error) => console.error(error));",
    '});',
    '',
    body != null ? `req.write(${dq(body)});\n` : null,
    'req.end();',
  ]
    .filter((x) => x !== null && x !== '')
    .join('\n');
}

function swift(r) {
  const m = bodyMode(r);
  const body = m === 'raw' ? r.body.raw : m === 'urlencoded' ? formStr(r.body.urlencoded) : null;
  return [
    'import Foundation',
    '',
    body != null ? `let parameters = ${dq(body)}\nlet postData = parameters.data(using: .utf8)\n` : null,
    `var request = URLRequest(url: URL(string: ${dq(r.url)})!, timeoutInterval: Double.infinity)`,
    ...r.headers.map((h) => `request.addValue(${dq(h.value)}, forHTTPHeaderField: ${dq(h.key)})`),
    '',
    `request.httpMethod = ${dq(r.method)}`,
    body != null ? 'request.httpBody = postData' : null,
    '',
    'let task = URLSession.shared.dataTask(with: request) { data, response, error in',
    '  guard let data = data else {',
    '    print(String(describing: error))',
    '    return',
    '  }',
    '  print(String(data: data, encoding: .utf8)!)',
    '}',
    '',
    'task.resume()',
  ]
    .filter((x) => x !== null)
    .join('\n');
}

export const generators = [
  { id: 'curl', label: 'cURL', lang: 'shell', fn: curl },
  { id: 'curl-cmd', label: 'cURL (Windows cmd)', lang: 'shell', fn: curlCmd },
  { id: 'httpie', label: 'HTTPie', lang: 'shell', fn: httpie },
  { id: 'wget', label: 'wget', lang: 'shell', fn: wget },
  { id: 'powershell', label: 'PowerShell', lang: 'powershell', fn: powershell },
  { id: 'fetch', label: 'JavaScript - Fetch', lang: 'javascript', fn: fetchJs },
  { id: 'axios', label: 'NodeJs - Axios', lang: 'javascript', fn: axios },
  { id: 'node', label: 'NodeJs - Native', lang: 'javascript', fn: nodeNative },
  { id: 'python', label: 'Python - Requests', lang: 'python', fn: pythonRequests },
  { id: 'go', label: 'Go - Native', lang: 'go', fn: goNative },
  { id: 'java', label: 'Java - OkHttp', lang: 'java', fn: javaOkHttp },
  { id: 'csharp', label: 'C# - HttpClient', lang: 'csharp', fn: csharp },
  { id: 'php', label: 'PHP - cURL', lang: 'php', fn: phpCurl },
  { id: 'ruby', label: 'Ruby - Net::HTTP', lang: 'ruby', fn: ruby },
  { id: 'rust', label: 'Rust - reqwest', lang: 'rust', fn: rust },
  { id: 'swift', label: 'Swift - URLSession', lang: 'swift', fn: swift },
];

export function generate(id, req) {
  const g = generators.find((x) => x.id === id) || generators[0];
  return g.fn(req);
}
