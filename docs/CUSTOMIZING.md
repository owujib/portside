# Customizing Portside

How to make Portside your own: your company's name, colours and icon, settings that every installation starts
with, the look of the app, limits, and where to change behaviour in the code. Start with the first two sections:
they need no programming.

| I want to… | Where | Needs a rebuild |
| --- | --- | --- |
| Use our product name, colour and icon | [`branding.json`](#1-branding-name-colours-icon) | Yes |
| Give everyone our proxy, CA certificate, timeouts and sync server | [`portside-defaults.json`](#2-organization-defaults) | No |
| Change colours beyond the accent, fonts, spacing | [Theme tokens](#3-look-and-feel) | Yes |
| Change what a new workspace contains | [Starter content](#4-starter-content) | Depends |
| Change limits (history size, backups, script timeout…) | [Limits](#5-limits-and-behaviour) | Yes |
| Add a code-snippet language, importer, dynamic variable… | [Extending](#6-extending-the-code) | Yes |
| Tune the sync server | [Sync server](#7-sync-server) | Restart |

After any change that needs a rebuild: [build, test and refresh the screenshots](#8-build-test-and-refresh-the-docs).

---

## 1. Branding: name, colours, icon

Edit **`branding.json`** at the top of the repository:

```json
{
  "productName": "Acme API Studio",
  "companyName": "Acme Corp",
  "description": "Acme's internal API client",
  "accentColor": "#2563eb",
  "accentHoverColor": "#1d4ed8",
  "appFolderName": "Acme API Studio"
}
```

| Field | Used for |
| --- | --- |
| `productName` | Window and tab title, the welcome screen, *About*, *Quit*, messages, the web app manifest, the binary's file name (`AcmeAPIStudio.exe`, spaces removed) and its Windows version information, and the portable-mode folder (`Acme API Studio Data`) |
| `companyName` | *Company* in the Windows file properties |
| `description` | Web app manifest |
| `accentColor`, `accentHoverColor` | Primary buttons, checkboxes, the active tab, highlights, and the generated icon. Hex colours like `#2563eb`. |
| `appFolderName` | The desktop app's data and log folders (`%APPDATA%\<name>\data`, `%LOCALAPPDATA%\<name>\logs`). **Changing it on machines that already ran the app starts them with empty data**: keep the old name, or move the folder. |
| `iconPng`, `iconIco` (optional) | Your own icon: paths (relative to the repository) to a 512×512 PNG and a Windows `.ico`. Without them, an icon is drawn in `accentColor`. |

Then rebuild:

```bash
npm run build          # the web UI (Setups B and C)
npm run build:exe      # the desktop app, with the new name, icon and file properties
```

The result, with the example above:

![Portside rebuilt with "Acme API Studio" branding in blue](images/33-branding-example.png)

The window icon and title, the Windows file properties and the folders follow:

```
release\AcmeAPIStudio.exe   ProductName: Acme API Studio · CompanyName: Acme Corp
%APPDATA%\Acme API Studio\data   %LOCALAPPDATA%\Acme API Studio\logs
```

Some technical texts keep the name *Portside* on purpose: the *Portside sync server* (a separate component), the
`portside` command-line runner, the `User-Agent` header (`Portside/2`, change `USER_AGENT` in `shared/model.js`
if needed) and file names such as `portside.db` and `portside-defaults.json`.

## 2. Organization defaults

A JSON file with the settings every installation starts with. Users can still change any of them in Settings;
whatever they have not changed follows your file, also when you change it later. No rebuild needed.

**Where Portside looks** (the first one found is used):

1. the path in the `PORTSIDE_DEFAULTS` environment variable;
2. `portside-defaults.json` **next to the desktop binary** (for example `C:\Program Files\Portside\`);
3. `portside-defaults.json` in the data folder (Setups B and C).

**Example** with every option:

```json
{
  "settings": {
    "requestTimeout": 30000,
    "maxResponseSize": 50,
    "followRedirects": true,
    "verifySSL": true,
    "sendNoCacheHeader": true,
    "autoUserAgent": true,
    "historyEnabled": true,
    "persistVariables": false,
    "vaultInScripts": false,
    "proxy": {
      "enabled": true,
      "url": "http://proxy.corp.example:3128",
      "bypass": "localhost,127.0.0.1,*.corp.example",
      "auth": { "username": "", "password": "" }
    },
    "certificates": {
      "ca": { "path": "C:/Corp/Certificates/root-ca.pem", "name": "Corp Root CA" },
      "clients": [
        { "host": "*.partner-bank.example", "cert": { "path": "C:/Corp/mtls/client.crt" }, "key": { "path": "C:/Corp/mtls/client.key" } }
      ]
    }
  },
  "syncServer": "https://portside-sync.corp.example"
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `requestTimeout` | `0` | Milliseconds before a request is abandoned; `0` = no limit |
| `maxResponseSize` | `50` | Largest response body kept, in MB |
| `followRedirects` | `true` | Follow 3xx redirects |
| `verifySSL` | `true` | Verify server certificates |
| `sendNoCacheHeader` | `true` | Add `Cache-Control: no-cache` |
| `autoUserAgent` | `true` | Add the `User-Agent` header |
| `historyEnabled` | `true` | Keep a history of sent requests |
| `persistVariables` | `false` | When scripts set a variable, also copy it into the initial (shared) value |
| `vaultInScripts` | `false` | Let scripts read vault secrets (`pm.vault`) |
| `proxy` | off | `enabled`, `url`, `bypass` (comma-separated hosts, `*.domain` allowed), `auth` |
| `certificates.ca` | none | A CA certificate (PEM) trusted in addition to the system ones: `{ "path": "…", "name": "…" }` |
| `certificates.clients` | none | Client certificates for mutual TLS, per host: `cert` + `key` (PEM) or `pfx` + `passphrase`, each `{ "path": "…" }` |
| `syncServer` | none | Pre-filled address in the Sync window's *Connect* form |

Notes:

- Paths are read when a request is sent, so you can update a certificate file in place. Use forward slashes or
  doubled backslashes in JSON.
- The file is plain text: avoid putting passwords in it (for example proxy credentials). Users can enter their
  own in Settings, where they are encrypted.
- A file with a JSON error is ignored and reported at the top of Settings, so Portside still starts.
- Users see a note in Settings listing which settings come from the organization.

![Settings, which show a note when organization defaults apply](images/21-settings-general.png)

## 3. Look and feel

All colours, sizes and fonts are CSS variables (design tokens) at the top of `client/src/styles.css`:

- `:root, :root[data-theme='dark']` — the dark theme (default)
- `:root[data-theme='light']` — the light theme

The most useful ones:

| Token | What it colours |
| --- | --- |
| `--base-color-brand`, `--highlight-color-brand` | Accent and its hover (set these with `branding.json` instead) |
| `--background-color-primary`, `-secondary`, `-tertiary` | Main area, sidebar and panels, inputs |
| `--content-color-primary`, `-secondary`, `-tertiary` | Text: normal, secondary, hints |
| `--border-color-default`, `--border-color-strong` | Lines and outlines |
| `--content-color-success`, `-error`, `-warning`, `-info` | Status colours (200s, errors, warnings, links) |
| `--spacing-*`, `--radius`, `--control-h` | Spacing scale, corner radius, height of buttons and inputs |

**Fonts** are Inter (UI) and JetBrains Mono (code), bundled with the app (imported in `client/src/main.jsx`). To use
others, change the `font` rule of `body` and the `font-family` of `code, .mono, pre, kbd` and `.code-editor .cm-scroller` in
`styles.css` (search for `Inter` and `JetBrains Mono`).

Change them, then `npm run build` (and `npm run build:exe`). The light theme screenshot shows both sets at work:

![The light theme](images/32-light-theme.png)

## 4. Starter content

**What a new workspace contains:** an environment named *Local* with `baseUrl = http://localhost:4000`. Change it in
`server/store.js` (search for `newEnvironment('Local'`), then rebuild.

**Ready-made collections for everyone** (no code change), in order of preference:

1. **A shared workspace on the sync server** (recommended): put your company's collections, environments and
   examples in a workspace and share it with the organization as *Can view*. Everyone opens it from the Sync
   window and always has the latest version.
2. **Files to import:** export collections and environments (Postman v2.1 format) and publish them on your
   intranet or in a repository. Users import them with **File › Import** (also from a link).
3. **A demo:** `examples/demo.postman_collection.json` targets Portside's built-in `/echo` endpoint and works
   offline.

## 5. Limits and behaviour

These are constants in the code; change the number and rebuild.

| What | Default | Where |
| --- | --- | --- |
| History entries kept per workspace | 1000 | `HISTORY_CAP` in `server/store.js` |
| Saved responses per request | 10 | `RESPONSE_CAP` in `server/store.js` |
| Runner results kept per collection | 50 | `RUNS_CAP` in `server/store.js` |
| Automatic daily backups kept | 5 | `BACKUPS_KEPT` in `server/store.js` |
| Response size shown without asking | 10 MB | `LARGE_BODY` in `client/src/components/ResponsePane.jsx` |
| Script time limit | 60 s | `ctx.timeoutMs \|\| 60000` in `server/sandbox.js` |
| Script memory | 512 MB | `MEMORY_MB` in `server/script-runner.js` |
| Libraries scripts can `require` | lodash, chai, crypto-js, ajv, uuid, xml2js, … | `modules` in `server/sandbox.js` (add a package to `package.json`, import it, list it there) |
| Automatic headers | User-Agent, Accept, … | `AUTO_HEADERS` and `USER_AGENT` in `shared/model.js` |
| HTTP methods offered | GET … CONNECT | `METHODS` in `shared/model.js` (users can type any method anyway) |
| Automatic sync timing | every 30 s, 2 s after edits | `startAuto({ tick, every, settle })` in `server/sync/engine.js` |
| Keyboard shortcuts | see Ctrl+/ | `SHORTCUTS` in `client/src/shortcuts.js` (the shortcuts dialog reads the same list) |
| App menu items | File/Edit/View/Help | `sections()` in `client/src/components/AppMenu.jsx` |

## 6. Extending the code

The code is plain JavaScript (Node.js server, React UI), no build step for the server.

| Add… | How |
| --- | --- |
| **A code-snippet language** | Write a function `(request) => string` in `shared/codegen.js` and add it to `generators` (`{ id, label, lang, fn }`). It appears in the snippet panel. `test/codegen.test.js` checks every generator. |
| **A dynamic variable** (`{{$something}}`) | Add a function to `dynamicVariables` in `shared/variables.js`. |
| **An import format** | Detect and convert it in `importAny` in `server/convert/index.js` (the converters next to it are examples). |
| **An authorization type** | Sign the request in `server/auth.js` (add the type to `AUTH_TYPES`), and add its form in `client/src/components/AuthEditor.jsx`. Fields that hold secrets go in `SECRET_AUTH_FIELDS` in `server/secrets.js`, so they are encrypted and left out of exports and sync. |
| **A setting** | Default value in `defaultSettings()` in `server/store.js` (organization defaults then work for it too), UI in `SettingsModal` in `client/src/components/Modals.jsx`, and use it where requests are built (`server/executor.js`). |
| **A sidebar section, menu item or shortcut** | `RAIL` in `client/src/components/Sidebar.jsx`, `sections()` in `AppMenu.jsx`, `SHORTCUTS` in `client/src/shortcuts.js`. |

Project layout:

```
server/          API, HTTP engine, auth, script sandbox, runner, mocks, monitors, storage, sync client
server/convert/  importers and the Postman exporter
shared/          data model, variables, URL helpers, cURL parser, code generators (server and UI)
client/          React UI (Vite)
desktop/         desktop app entry (window, single instance, folders)
sync-server/     the optional sync server (no dependencies)
scripts/         build of the desktop app, icon, branding, docs screenshots
test/            automated tests (npm test)
```

## 7. Sync server

Environment variables are in [SELF-HOSTING.md › Reference](SELF-HOSTING.md#sync-server-environment-variables).
Limits in the code:

| What | Default | Where |
| --- | --- | --- |
| Versions kept per document | 50 | `REVISIONS_KEPT` in `sync-server/db.js` |
| Largest request | 25 MB | `MAX_BODY` in `sync-server/server.js` |
| Changes per push | 5000 | `/push` route in `sync-server/server.js` |
| Sign-in throttling | 5 failures, then 30 s doubling up to 15 min | `Throttle` in `sync-server/server.js` |
| Minimum password length | 8 | `createUser` / `setPassword` in `sync-server/db.js` |

The sync protocol is plain HTTP + JSON ([SYNC.md › Protocol reference](SYNC.md#protocol-reference)), so you can also
put your own gateway in front of it (for example one that checks your SSO before passing requests through) or
write a compatible server.

## 8. Build, test and refresh the docs

```bash
npm test                                   # all automated tests (about 90)
npm run build                              # web UI
npm run build:exe                          # desktop app for this OS (release/)
node scripts/docs-screenshots.mjs          # regenerate docs/images from the real app
node scripts/docs-screenshots.mjs --only 03-request-response,19-app-menu
```

`docs-screenshots.mjs` starts throwaway servers with a demo collection, drives a headless Edge or Chrome
(`PORTSIDE_BROWSER` to choose one) and rewrites the PNGs, so the guides match your branding and version. It never
touches real data.

**Keeping your changes when you upgrade Portside:** keep `branding.json` and `portside-defaults.json` in your own
repository (they are separate from the code), and keep code changes on a branch that you merge new releases into.
