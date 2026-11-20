import { newRequest, kv } from './model.js';
import { syncParamsFromUrl, syncPathVars, splitUrl } from './url.js';

export function tokenize(cmd) {
  let s = cmd;
  if (/\^"/.test(s)) s = s.replace(/\^\r?\n/g, ' ').replace(/\^(.)/g, '$1'); // Windows cmd escaping
  s = s.replace(/\\\r?\n/g, ' ').replace(/`\r?\n/g, ' ');
  const tokens = [];
  let cur = '';
  let inTok = false;
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      if (inTok) tokens.push(cur);
      cur = '';
      inTok = false;
      i++;
      continue;
    }
    inTok = true;
    if (c === '$' && s[i + 1] === "'") {
      i += 2;
      while (i < s.length && s[i] !== "'") {
        if (s[i] === '\\' && i + 1 < s.length) {
          const n = s[i + 1];
          cur += { n: '\n', t: '\t', r: '\r', "'": "'", '\\': '\\', '"': '"' }[n] ?? '\\' + n;
          i += 2;
        } else cur += s[i++];
      }
      i++;
    } else if (c === "'") {
      const j = s.indexOf("'", i + 1);
      cur += s.slice(i + 1, j < 0 ? s.length : j);
      i = j < 0 ? s.length : j + 1;
    } else if (c === '"') {
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && '"\\$`'.includes(s[i + 1])) {
          cur += s[i + 1];
          i += 2;
        } else cur += s[i++];
      }
      i++;
    } else if (c === '\\' && i + 1 < s.length) {
      cur += s[i + 1];
      i += 2;
    } else {
      cur += c;
      i++;
    }
  }
  if (inTok) tokens.push(cur);
  return tokens;
}

export function looksLikeCurl(text) {
  return /^\s*curl(\.exe)?\s/i.test(text || '');
}

export function parseCurl(cmd) {
  const t = tokenize(cmd.trim());
  if (!t.length || !/curl(\.exe)?$/i.test(t[0])) throw new Error('Not a cURL command');
  let method = null;
  let url = null;
  const headers = [];
  const data = [];
  const urlencoded = [];
  const form = [];
  let user = null;
  let get = false;
  let isJson = false;
  let insecure = false;
  let follow = false;

  for (let i = 1; i < t.length; i++) {
    let a = t[i];
    let val;
    if (a.startsWith('--') && a.includes('=')) {
      val = a.slice(a.indexOf('=') + 1);
      a = a.slice(0, a.indexOf('='));
    } else if (/^-[XHdFuAbe]./.test(a)) {
      val = a.slice(2);
      a = a.slice(0, 2);
    }
    const take = () => (val !== undefined ? val : t[++i] ?? '');
    switch (a) {
      case '-X': case '--request': method = take().toUpperCase(); break;
      case '-H': case '--header': {
        const h = take();
        const ci = h.indexOf(':');
        if (ci > 0) headers.push(kv(h.slice(0, ci).trim(), h.slice(ci + 1).trim()));
        break;
      }
      case '-d': case '--data': case '--data-raw': case '--data-binary': case '--data-ascii': data.push(take()); break;
      case '--data-urlencode': urlencoded.push(take()); break;
      case '--json': data.push(take()); isJson = true; break;
      case '-F': case '--form': case '--form-string': form.push(take()); break;
      case '-u': case '--user': user = take(); break;
      case '-A': case '--user-agent': headers.push(kv('User-Agent', take())); break;
      case '-e': case '--referer': headers.push(kv('Referer', take())); break;
      case '-b': case '--cookie': headers.push(kv('Cookie', take())); break;
      case '--url': url = take(); break;
      case '-G': case '--get': get = true; break;
      case '-I': case '--head': method = 'HEAD'; break;
      case '-k': case '--insecure': insecure = true; break;
      case '-L': case '--location': follow = true; break;
      case '-o': case '--output': case '-m': case '--max-time': case '--connect-timeout': case '-w': case '--write-out':
      case '--retry': case '-x': case '--proxy': case '--cacert': case '--cert': case '--key': case '-c': case '--cookie-jar':
        take(); break;
      default:
        if (!a.startsWith('-') && !url) url = a;
    }
  }
  if (!url) throw new Error('No URL found in cURL command');
  if (!/^[a-z]+:\/\//i.test(url) && !url.startsWith('{{')) url = 'http://' + url;

  const hasHeader = (n) => headers.some((h) => h.key.toLowerCase() === n.toLowerCase());
  const req = newRequest({ name: url.replace(/^[a-z]+:\/\//i, '').split('?')[0].slice(0, 60) });
  const body = req.body;

  if (get && (data.length || urlencoded.length)) {
    const extra = [...data, ...urlencoded].join('&');
    url += (splitUrl(url).query || url.includes('?') ? '&' : '?') + extra;
  } else if (form.length) {
    body.mode = 'formdata';
    body.formdata = form.map((f) => {
      const i = f.indexOf('=');
      const key = f.slice(0, i);
      let value = f.slice(i + 1);
      if (value.startsWith('@')) {
        const fileName = value.slice(1).split(';')[0].replace(/^"|"$/g, '');
        return kv(key, '', { type: 'file', fileName, fileId: null });
      }
      value = value.replace(/^"|"$/g, '');
      return kv(key, value, { type: 'text' });
    });
  } else if (data.length || urlencoded.length) {
    const ct = headers.find((h) => h.key.toLowerCase() === 'content-type')?.value || '';
    const joined = data.join('&');
    const trimmed = joined.trim();
    const jsonish = isJson || /json/i.test(ct) || ((trimmed.startsWith('{') || trimmed.startsWith('[')) && !/x-www-form-urlencoded/i.test(ct));
    if (jsonish) {
      body.mode = 'raw';
      body.rawLang = 'json';
      try {
        body.raw = JSON.stringify(JSON.parse(joined), null, 2);
      } catch {
        body.raw = joined;
      }
      if (isJson && !hasHeader('content-type')) headers.push(kv('Content-Type', 'application/json'));
      if (isJson && !hasHeader('accept')) headers.push(kv('Accept', 'application/json'));
    } else if ((!ct || /x-www-form-urlencoded/i.test(ct)) && (urlencoded.length || /^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(joined))) {
      body.mode = 'urlencoded';
      const pairs = [];
      for (const part of [...(joined ? joined.split('&') : []), ...urlencoded]) {
        const i = part.indexOf('=');
        const k = i < 0 ? part : part.slice(0, i);
        const v = i < 0 ? '' : part.slice(i + 1);
        let dv = v;
        try { dv = decodeURIComponent(v.replace(/\+/g, ' ')); } catch {}
        pairs.push(kv(k, dv));
      }
      body.urlencoded = pairs;
      headers.splice(headers.findIndex((h) => h.key.toLowerCase() === 'content-type') >>> 0, 1);
    } else {
      body.mode = 'raw';
      body.rawLang = /xml/i.test(ct) ? 'xml' : /html/i.test(ct) ? 'html' : 'text';
      body.raw = joined;
    }
  }

  if (user != null) {
    const i = user.indexOf(':');
    req.auth = { type: 'basic', username: i < 0 ? user : user.slice(0, i), password: i < 0 ? '' : user.slice(i + 1) };
  }
  req.method = method || (body.mode !== 'none' ? 'POST' : 'GET');
  req.url = url;
  req.params = syncParamsFromUrl(url, []);
  req.pathVars = syncPathVars(url, []);
  req.headers = headers;
  req.settings.verifySSL = !insecure;
  req.settings.followRedirects = follow || true;
  return req;
}
