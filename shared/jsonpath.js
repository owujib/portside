// Minimal JSONPath: $, .key, ['key'], [n], [-n], [*], .*, ..key, [a,b], [start:end], [?(@.k == v)]
// Returns an array of matches. Throws on syntax errors.

function tokenize(path) {
  let p = path.trim();
  if (p.startsWith('$')) p = p.slice(1);
  else if (p && !p.startsWith('.') && !p.startsWith('[')) p = '.' + p;
  const tokens = [];
  let i = 0;
  while (i < p.length) {
    if (p.startsWith('..', i)) {
      i += 2;
      const m = p.slice(i).match(/^(\*|[\w$-]+)/);
      if (m) {
        tokens.push({ type: 'descend', key: m[1] });
        i += m[1].length;
      } else if (p[i] === '[') tokens.push({ type: 'descend', key: null });
      else throw new Error(`Bad recursive descent at ${i}`);
    } else if (p[i] === '.') {
      i++;
      const m = p.slice(i).match(/^(\*|[\w$-]+)/);
      if (!m) throw new Error(`Expected a property name at position ${i}`);
      tokens.push(m[1] === '*' ? { type: 'wild' } : { type: 'key', key: m[1] });
      i += m[1].length;
    } else if (p[i] === '[') {
      const end = findClose(p, i);
      const inner = p.slice(i + 1, end).trim();
      i = end + 1;
      if (inner === '*') tokens.push({ type: 'wild' });
      else if (inner.startsWith('?(')) tokens.push({ type: 'filter', expr: inner.slice(2, -1) });
      else if (/^-?\d*:-?\d*$/.test(inner)) {
        const [a, b] = inner.split(':');
        tokens.push({ type: 'slice', start: a === '' ? null : Number(a), end: b === '' ? null : Number(b) });
      } else tokens.push({ type: 'union', keys: splitUnion(inner) });
    } else throw new Error(`Unexpected "${p[i]}" at position ${i}`);
  }
  return tokens;
}

function findClose(p, i) {
  let depth = 0;
  let q = null;
  for (let j = i; j < p.length; j++) {
    const c = p[j];
    if (q) {
      if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'") q = c;
    else if (c === '[') depth++;
    else if (c === ']' && --depth === 0) return j;
  }
  throw new Error('Unclosed [');
}

function splitUnion(s) {
  return s.split(',').map((x) => {
    x = x.trim();
    if (/^['"].*['"]$/.test(x)) return x.slice(1, -1);
    if (/^-?\d+$/.test(x)) return Number(x);
    return x;
  });
}

const children = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []);

function descendants(v, out = []) {
  out.push(v);
  for (const c of children(v)) descendants(c, out);
  return out;
}

function evalFilter(expr, item) {
  // supports: @.a.b OP literal  |  @.a (truthy)   OP: == != < <= > >= =~
  const m = expr.match(/^\s*@((?:\.[\w$-]+|\[\d+\])*)\s*(==|!=|<=|>=|<|>|=~)?\s*(.*?)\s*$/);
  if (!m) throw new Error(`Unsupported filter: ${expr}`);
  const [, path, op, lit] = m;
  let val = item;
  for (const part of path.match(/\.[\w$-]+|\[\d+\]/g) || []) {
    if (val == null) break;
    val = part.startsWith('.') ? val[part.slice(1)] : val[Number(part.slice(1, -1))];
  }
  if (!op) return !!val;
  let rhs;
  if (op === '=~') {
    const rm = lit.match(/^\/(.*)\/(\w*)$/);
    return rm ? new RegExp(rm[1], rm[2]).test(String(val)) : false;
  }
  try {
    rhs = JSON.parse(lit.replace(/^'(.*)'$/, '"$1"'));
  } catch {
    rhs = lit;
  }
  switch (op) {
    case '==': return val === rhs;
    case '!=': return val !== rhs;
    case '<': return val < rhs;
    case '<=': return val <= rhs;
    case '>': return val > rhs;
    case '>=': return val >= rhs;
  }
  return false;
}

export function jsonPath(data, path) {
  let cur = [data];
  for (const t of tokenize(path)) {
    const next = [];
    for (const v of cur) {
      if (t.type === 'key') {
        if (v != null && typeof v === 'object' && t.key in v) next.push(v[t.key]);
      } else if (t.type === 'wild') next.push(...children(v));
      else if (t.type === 'union') {
        for (const k of t.keys) {
          if (Array.isArray(v) && typeof k === 'number') {
            const idx = k < 0 ? v.length + k : k;
            if (idx >= 0 && idx < v.length) next.push(v[idx]);
          } else if (v != null && typeof v === 'object' && k in v) next.push(v[k]);
        }
      } else if (t.type === 'slice') {
        if (Array.isArray(v)) next.push(...v.slice(t.start ?? 0, t.end ?? v.length));
      } else if (t.type === 'filter') {
        for (const c of children(v)) if (evalFilter(t.expr, c)) next.push(c);
      } else if (t.type === 'descend') {
        for (const d of descendants(v)) {
          if (t.key === null) next.push(d);
          else if (t.key === '*') next.push(...children(d));
          else if (d != null && typeof d === 'object' && !Array.isArray(d) && t.key in d) next.push(d[t.key]);
        }
      }
    }
    cur = next;
  }
  return cur;
}
