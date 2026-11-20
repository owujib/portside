// {{variable}} interpolation + Postman-style dynamic variables ({{$guid}} etc.)

const rint = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = (a) => a[rint(0, a.length - 1)];
const hex = (n) => Array.from({ length: n }, () => rint(0, 15).toString(16)).join('');
const cap = (s) => s[0].toUpperCase() + s.slice(1);

const FIRST = ['James', 'Mary', 'John', 'Patricia', 'Robert', 'Jennifer', 'Michael', 'Linda', 'Ada', 'Chinedu', 'Amara', 'Kenji', 'Sofia', 'Liam', 'Noah', 'Emma', 'Olivia', 'Mateo', 'Zara', 'Ravi'];
const LAST = ['Smith', 'Johnson', 'Brown', 'Garcia', 'Okafor', 'Nakamura', 'Rossi', 'Muller', 'Silva', 'Kim', 'Patel', 'Nguyen', 'Adeyemi', 'Lopez', 'Wilson', 'Clark'];
const WORDS = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim minim veniam quis nostrud exercitation ullamco laboris nisi aliquip commodo consequat'.split(' ');
const CITIES = ['Lagos', 'London', 'Tokyo', 'Paris', 'Berlin', 'Nairobi', 'Toronto', 'Sydney', 'Lima', 'Seoul', 'Cairo', 'Madrid'];
const COUNTRIES = [['Nigeria', 'NG'], ['United Kingdom', 'GB'], ['Japan', 'JP'], ['France', 'FR'], ['Germany', 'DE'], ['Kenya', 'KE'], ['Canada', 'CA'], ['Australia', 'AU'], ['Peru', 'PE'], ['Brazil', 'BR']];
const COLORS = ['red', 'green', 'blue', 'yellow', 'purple', 'orange', 'teal', 'magenta', 'cyan', 'black', 'white', 'gray'];
const DOMAINS = ['example.com', 'example.org', 'example.net', 'test.dev'];
const JOBS = ['Engineer', 'Designer', 'Product Manager', 'Analyst', 'Architect', 'Consultant', 'Developer', 'Director'];
const STREETS = ['Main St', 'Oak Ave', 'Pine Rd', 'Maple Dr', 'Cedar Ln', 'Elm St', 'Broad St'];
const COMPANY = ['Group', 'Inc', 'LLC', 'Labs', 'Systems', 'Solutions', 'Partners'];
const CURRENCIES = ['USD', 'EUR', 'GBP', 'NGN', 'JPY', 'CAD', 'AUD', 'CHF'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const EXT = [['pdf', 'application/pdf'], ['png', 'image/png'], ['json', 'application/json'], ['txt', 'text/plain'], ['csv', 'text/csv'], ['jpg', 'image/jpeg']];
const words = (n) => Array.from({ length: n }, () => pick(WORDS)).join(' ');
const alnum = (n) => Array.from({ length: n }, () => pick('abcdefghijklmnopqrstuvwxyz0123456789'.split(''))).join('');
const uuid = () =>
  globalThis.crypto?.randomUUID?.() ?? `${hex(8)}-${hex(4)}-4${hex(3)}-${pick(['8', '9', 'a', 'b'])}${hex(3)}-${hex(12)}`;

export const dynamicVariables = {
  guid: uuid,
  randomUUID: uuid,
  timestamp: () => Math.floor(Date.now() / 1000),
  isoTimestamp: () => new Date().toISOString(),
  randomInt: () => rint(0, 1000),
  randomAlphaNumeric: () => alnum(1),
  randomBoolean: () => Math.random() < 0.5,
  randomColor: () => pick(COLORS),
  randomHexColor: () => '#' + hex(6),
  randomIP: () => [rint(1, 255), rint(0, 255), rint(0, 255), rint(1, 254)].join('.'),
  randomIPV6: () => Array.from({ length: 8 }, () => hex(4)).join(':'),
  randomMACAddress: () => Array.from({ length: 6 }, () => hex(2)).join(':'),
  randomPassword: () => alnum(15),
  randomSemver: () => `${rint(0, 9)}.${rint(0, 20)}.${rint(0, 50)}`,
  randomLocale: () => pick(['en', 'fr', 'de', 'ja', 'es', 'yo', 'ig']),
  randomFirstName: () => pick(FIRST),
  randomLastName: () => pick(LAST),
  randomFullName: () => `${pick(FIRST)} ${pick(LAST)}`,
  randomNamePrefix: () => pick(['Mr.', 'Mrs.', 'Ms.', 'Dr.']),
  randomJobTitle: () => pick(['Senior', 'Lead', 'Junior', 'Principal']) + ' ' + pick(JOBS),
  randomPhoneNumber: () => `${rint(200, 999)}-${rint(200, 999)}-${rint(1000, 9999)}`,
  randomCity: () => pick(CITIES),
  randomCountry: () => pick(COUNTRIES)[0],
  randomCountryCode: () => pick(COUNTRIES)[1],
  randomStreetAddress: () => `${rint(1, 9999)} ${pick(STREETS)}`,
  randomLatitude: () => (Math.random() * 180 - 90).toFixed(4),
  randomLongitude: () => (Math.random() * 360 - 180).toFixed(4),
  randomCompanyName: () => `${pick(LAST)} ${pick(COMPANY)}`,
  randomEmail: () => `${pick(FIRST).toLowerCase()}.${pick(LAST).toLowerCase()}${rint(1, 99)}@${pick(DOMAINS)}`,
  randomExampleEmail: () => `${pick(FIRST).toLowerCase()}${rint(1, 99)}@example.com`,
  randomUserName: () => `${pick(FIRST).toLowerCase()}_${pick(LAST).toLowerCase()}${rint(1, 99)}`,
  randomUrl: () => `https://${pick(WORDS)}.${pick(DOMAINS)}`,
  randomDomainName: () => `${pick(WORDS)}.${pick(DOMAINS)}`,
  randomWord: () => pick(WORDS),
  randomWords: () => words(rint(2, 5)),
  randomLoremWord: () => pick(WORDS),
  randomLoremWords: () => words(3),
  randomLoremSentence: () => cap(words(rint(6, 12))) + '.',
  randomLoremParagraph: () => Array.from({ length: 4 }, () => cap(words(rint(6, 12))) + '.').join(' '),
  randomPrice: () => (Math.random() * 1000).toFixed(2),
  randomCurrencyCode: () => pick(CURRENCIES),
  randomDateFuture: () => new Date(Date.now() + rint(1, 365) * 864e5).toISOString(),
  randomDatePast: () => new Date(Date.now() - rint(1, 365) * 864e5).toISOString(),
  randomDateRecent: () => new Date(Date.now() - rint(1, 3) * 864e5).toISOString(),
  randomMonth: () => pick(MONTHS),
  randomWeekday: () => pick(DAYS),
  randomFileName: () => `${pick(WORDS)}.${pick(EXT)[0]}`,
  randomFileExtension: () => pick(EXT)[0],
  randomMimeType: () => pick(EXT)[1],
};

export const VAR_RE = /\{\{([^{}]+?)\}\}/g;

/**
 * layers: highest priority first. Each layer is an array of {key, value, enabled}
 * or a plain object, or a function(name) -> value|undefined.
 */
export function layeredLookup(layers) {
  return (name) => {
    for (const l of layers) {
      if (!l) continue;
      if (typeof l === 'function') {
        const v = l(name);
        if (v !== undefined) return v;
      } else if (Array.isArray(l)) {
        for (let i = l.length - 1; i >= 0; i--) if (l[i].key === name && l[i].enabled !== false) return l[i].value;
      } else if (Object.prototype.hasOwnProperty.call(l, name)) return l[name];
    }
    return undefined;
  };
}

export function interpolate(input, lookup, depth = 0) {
  if (typeof input !== 'string' || !input.includes('{{')) return input;
  const out = input.replace(VAR_RE, (m, raw) => {
    const name = raw.trim();
    if (name.startsWith('$')) {
      const fn = dynamicVariables[name.slice(1)];
      return fn ? String(fn()) : m;
    }
    const v = lookup(name);
    if (v === undefined || v === null) return m;
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
  if (out !== input && depth < 10 && out.includes('{{')) return interpolate(out, lookup, depth + 1);
  return out;
}

export function interpolateDeep(obj, lookup) {
  if (typeof obj === 'string') return interpolate(obj, lookup);
  if (Array.isArray(obj)) return obj.map((x) => interpolateDeep(x, lookup));
  if (obj && typeof obj === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(obj)) o[k] = interpolateDeep(v, lookup);
    return o;
  }
  return obj;
}

export function findVars(str = '') {
  const names = [];
  for (const m of String(str).matchAll(VAR_RE)) names.push(m[1].trim());
  return names;
}

// ---------------- initial vs current values ----------------
// Each variable row keeps `value` (the CURRENT value: used when sending, changed by scripts, local to this
// device) and `initial` (the INITIAL value: what export and sync share). Rows created before v2 have no
// `initial`; for them the initial value equals the current value.

export const initialOf = (v) => (v.initial === undefined ? v.value : v.initial);
const str = (x) => (x == null ? '' : typeof x === 'object' ? JSON.stringify(x) : String(x));
/** True when the current value differs from the initial value. */
export const isModified = (v) => v.initial !== undefined && str(v.initial) !== str(v.value);
/** Pins down the initial value before the current value is changed (mutates the row). */
export function freezeInitial(v) {
  if (v.initial === undefined) v.initial = v.value;
  return v;
}
/** Copies current values into initial values (mutates). Optional `ids` limits it to those rows. */
export function persistValues(values, ids) {
  for (const v of values) if (!ids || ids.has(v.id)) v.initial = v.value;
  return values;
}
/** Restores current values from initial values (mutates). */
export function resetValues(values, ids) {
  for (const v of values) if ((!ids || ids.has(v.id)) && v.initial !== undefined) v.value = v.initial;
  return values;
}

/** Scopes in resolution order, highest priority first (matches Postman). */
export const PRECEDENCE = ['Local', 'Data', 'Environment', 'Collection', 'Global'];

/** Snapshot of current values, used to find what a script run changed. */
export const snapshotValues = (values) => new Map(values.map((v) => [v.key, str(v.value)]));
/** "Automatically persist variable values": copies into initial only the values that changed since `snap`. */
export function persistChanged(values, snap) {
  for (const v of values) if (!snap.has(v.key) || snap.get(v.key) !== str(v.value)) v.initial = v.value;
  return values;
}
