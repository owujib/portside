<p align="center"><img src="site/icon.png" width="80" alt=""></p>

<h1 align="center">Portside</h1>

<p align="center"><b>The API client that stays on your side.</b><br>Free and open source. Postman-compatible collections and scripts, gRPC, MQTT, Socket.IO, mock servers and a runner. No account, no cloud.</p>

<p align="center">
  <a href="https://github.com/owujib/portside/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/owujib/portside?color=ff6c37"></a>
  <a href="https://github.com/owujib/portside/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/owujib/portside/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <img alt="Windows, macOS, Linux" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555">
</p>

<p align="center">
  <a href="https://owujib.github.io/portside/"><b>Website</b></a> ·
  <a href="https://owujib.github.io/portside/#download"><b>Download</b></a> ·
  <a href="docs/USER-GUIDE.md">User guide</a> ·
  <a href="docs/PRO-COURSE.md">Video course</a>
</p>

![Portside showing a request and its JSON response](docs/images/03-request-response.png)

## Download

| System | Download |
| --- | --- |
| Windows 10 and 11 | [Portside-windows-x64.exe](https://github.com/owujib/portside/releases/latest/download/Portside-windows-x64.exe) |
| macOS, Apple silicon | [Portside-macos-arm64.dmg](https://github.com/owujib/portside/releases/latest/download/Portside-macos-arm64.dmg) |
| macOS, Intel | [Portside-macos-x64.dmg](https://github.com/owujib/portside/releases/latest/download/Portside-macos-x64.dmg) |
| Linux x64 | [Portside-linux-x64.tar.gz](https://github.com/owujib/portside/releases/latest/download/Portside-linux-x64.tar.gz) |
| Linux arm64 | [Portside-linux-arm64.tar.gz](https://github.com/owujib/portside/releases/latest/download/Portside-linux-arm64.tar.gz) |

The apps aren't code-signed yet, so Windows and macOS warn you the first time you open one: on Windows click *More info › Run anyway*; on macOS use *System Settings › Privacy & Security › Open Anyway*. The app window uses a Chromium-based browser you already have (Edge, Chrome, Chromium or Brave). Checksums are on the [releases page](https://github.com/owujib/portside/releases).

## What it is

A self-hosted API client in the spirit of Postman (version 2). Runs entirely on your machine: a Node server sends the requests (no CORS limits, real timings, cookies, proxies, client certificates) and a React UI in your browser. There is no cloud and no account; an optional sync server you host yourself can share workspaces with a team (see [docs/SYNC.md](docs/SYNC.md)). Data is stored in a local SQLite database under `./data`, with secrets encrypted.

**Documentation:** [getting started](docs/GETTING-STARTED.md) · [feature tour](docs/FEATURES.md) · [FAQ](docs/FAQ.md) · [pro course](docs/PRO-COURSE.md) ([video](docs/video/portside-pro-course.webm), [part 2: what's new](docs/video/portside-whats-new.webm)) · [user guide](docs/USER-GUIDE.md) · [self-hosting for companies](docs/SELF-HOSTING.md) · [customizing](docs/CUSTOMIZING.md) · [all docs](docs/README.md) · [on the website](https://owujib.github.io/portside/docs/)

## Quick start

Needs [Node.js](https://nodejs.org) 22.13 or newer.

**Windows:** double-click `start.cmd`. **macOS/Linux:** run `./start.sh`. Or from any terminal:

```bash
npm run launch     # installs + builds on first run, starts the server, opens http://localhost:4000
```

The first launch installs dependencies and builds the UI (about a minute); later launches start in a second and rebuild the UI only when its source changed.

Manual steps, if you prefer:

```bash
npm install
npm run build      # build the UI
npm start          # http://localhost:4000
```

Development (hot reload for UI and server):

```bash
npm run dev        # UI on http://localhost:5173, API on :4000
```

### Build your own desktop app (Windows, macOS, Linux)

Build a single file you can double-click, with no browser tab, terminal or install. Build it on the computer that will run it: each OS gets its own binary.

1. Install Node.js **22.13 or newer** from [nodejs.org](https://nodejs.org) or a version manager (nvm, fnm, Volta). On Linux, avoid distro Node packages: they are often too old or built without single-executable support.
2. Get the source (clone or unzip this folder), then in it run:

```bash
npm install
npm run build:exe
```

| OS | Output | Run it |
| --- | --- | --- |
| Windows | `release\Portside.exe` | Double-click. SmartScreen may say "Windows protected your PC" the first time: **More info → Run anyway** |
| macOS | `release/Portside` (ad-hoc signed during the build) | Double-click, or `./release/Portside`. Because you built it yourself, Gatekeeper does not block it |
| Linux | `release/Portside` | `./release/Portside`, or make a desktop launcher that runs it |

How it behaves:

- Opens in its own window using a Chromium-based browser in "app mode": Edge (built into Windows), Chrome, Chromium, Brave or Vivaldi. Set `PORTSIDE_BROWSER` to a browser binary to pick one. With none installed it opens your default browser instead. Closing the window quits Portside.
- The server and UI are inside the binary, which picks a free local port each time, so it never clashes with other apps. Launching it again opens another window on the running instance.
- About 90 MB, because it carries its own Node.js runtime; nothing else is needed to run it.
- **Portable mode:** create a folder named `Portside Data` next to the binary and everything is stored there instead (handy on a USB stick).

| | Windows | macOS | Linux |
| --- | --- | --- | --- |
| Data | `%APPDATA%\Portside\data` | `~/Library/Application Support/Portside/data` | `~/.local/share/Portside/data` |
| Logs | `%LOCALAPPDATA%\Portside\logs\portside.log` | `~/Library/Caches/Portside/logs/portside.log` | `~/.cache/Portside/logs/portside.log` |
| Secret key protection | Windows account (DPAPI) | key file readable only by you | key file readable only by you |

Environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4000` | HTTP port |
| `HOST` | `127.0.0.1` | Bind address. Only change it if you set `PORTSIDE_AUTH` too |
| `PORTSIDE_DATA` | `./data` | Where workspaces, history, cookies and uploaded files are stored |
| `PORTSIDE_AUTH` | (none) | `user:pass`. Requires HTTP basic auth for the whole UI/API (mock URLs stay open) |
| `PORTSIDE_DEFAULTS` | (none) | Organization defaults file (proxy, CA, sync server…), see [docs/CUSTOMIZING.md](docs/CUSTOMIZING.md#2-organization-defaults) |

Try it offline: import `examples/demo.postman_collection.json`, create an environment with `baseUrl = http://localhost:4000`, and run it. It targets the built-in `/echo` endpoint.

## Features

**Requests**
- HTTP methods GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS, TRACE, CONNECT
- Query params kept in sync with the URL (disabled params kept), path variables (`/users/:id`), headers with auto-generated header preview, bulk edit
- Bodies: none, form-data (text + file uploads), x-www-form-urlencoded, raw (JSON / XML / HTML / JS / text, with beautify), binary file, GraphQL (query + variables, schema introspection)
- Per-request settings: SSL verification, follow redirects, max redirects, strip auth on cross-host redirect, cookie jar on/off, timeout
- Paste a cURL command into the URL bar to import it
- Cancel in-flight requests

**Authorization** (request, folder or collection level, with inheritance)
- No auth, Basic, Bearer, API Key (header/query), JWT Bearer (HS/RS/PS/ES), Digest (automatic challenge), OAuth 1.0 (HMAC/RSA/PLAINTEXT), OAuth 2.0 (authorization code, PKCE, implicit, password, client credentials; token manager with named tokens, expiry and automatic refresh before sending), AWS Signature v4, Hawk, NTLM (v2, handshake on one connection), Akamai EdgeGrid, ASAP (Atlassian)
- Secret fields are masked, encrypted on disk and left out of exports unless you ask for them

**Variables**
- Globals, collection variables, environments (with secret type), iteration data and local variables, with Postman's precedence
- `{{var}}` highlighting (resolved / missing), autocomplete when typing `{{`, hover to see the value and scope
- Dynamic variables: `{{$guid}}`, `{{$timestamp}}`, `{{$isoTimestamp}}`, `{{$randomInt}}`, `{{$randomEmail}}`, `{{$randomFullName}}` and ~50 more
- Environment quick look with inline editing
- Initial and current values (scripts change current values; only initial values are exported or synced), Persist / Reset
- Vault: `{{vault:name}}` secrets stored encrypted on this computer, optionally readable by scripts for allowed domains

**Scripts** (Postman-compatible `pm` API)
- Pre-request and post-response (test) scripts at collection, folder and request level, run in that order, in an isolated process (see Security notes)
- Errors point at the script and line (`Pre-request script · Login · line 4`), with a link that opens the script there; `pm.*` autocomplete in the editor
- `pm.environment / globals / collectionVariables / variables / iterationData`, `pm.request` (mutate URL, query, headers, body, method), `pm.response` (`json()`, `text()`, `headers`, `code`, `responseTime`), `pm.cookies` and `pm.cookies.jar()`
- `pm.test`, `pm.expect` (Chai), `pm.response.to.have.status/header/body/jsonBody/jsonSchema`, `pm.response.to.be.ok/success/clientError/...`
- `pm.sendRequest` (callback or `await`), top-level `await`, `setTimeout`
- `pm.execution.setNextRequest` / `skipRequest`, `pm.visualizer.set` (Handlebars templates), `console.*`
- `require('lodash' | 'crypto-js' | 'chai' | 'ajv' | 'uuid' | 'xml2js')`, `CryptoJS`, `_`, `atob/btoa`, `xml2Json`
- Legacy `tests[...]`, `responseBody`, `postman.setEnvironmentVariable` etc.
- Snippet sidebar

**Responses**
- Pretty (syntax-highlighted, foldable), Raw, Preview (HTML / images / PDF / media), Visualize
- Headers, cookies, test results with filters, timeline (DNS / TCP / TLS / TTFB / download), redirects, TLS certificate info, the exact request sent
- Status, time and size with breakdowns; save response to file; save as example

**Organizing**
- Workspaces, collections, nested folders, drag and drop (reorder or move between collections), duplicate, rename
- Saved examples per request (editable)
- Tabs with unsaved-change tracking (drafts survive a page reload), duplicate tab, middle-click close
- History grouped by day, searchable, re-open or save to a collection
- Forks and change requests: fork a collection, propose your changes, review them with a side-by-side diff and comments, and merge (three-way, item by item); update a fork from its original
- Collection and folder descriptions, request docs

**Everyday use**
- App menu (☰ at the top left, or press Alt): File, Edit, View and Help, like Postman's desktop menu. In the desktop app it also has Quit and opens the data and logs folders; View has zoom (Ctrl+= / Ctrl+- / Ctrl+0) and full screen
- Ctrl+K search across requests, folders, collections, environments, history and actions
- Hover any `{{variable}}` to see its value and scope, edit it in place, or add an unresolved one to the environment, collection or globals
- Search the response body (Ctrl+F) and filter JSON with JSONPath (`$.items[*].name`, `$..id`, `$.items[?(@.price > 10)]`)
- Response history per request (last 10, stored locally): view an older response or compare two side by side
- The last response comes back after a reload; unsaved drafts are kept and flushed when the page closes
- Revert unsaved changes from the tab menu or the request header
- Generated documentation for any collection or folder; Markdown descriptions with preview
- Tree keyboard control: arrows, Enter, Space, F2 rename, Delete, Ctrl+D duplicate
- Collapsible sidebar (Ctrl+\); narrow windows get an overlay sidebar and stacked layout
- Pane sizes, console height, sidebar width and open tabs are remembered

**Running and automation**
- Collection runner: entire collection or one folder, choose and order requests, iterations, delay, CSV/JSON data files, persist variables or not, stop on first failure, streamed live results, export results as JSON
- Monitors: scheduled collection runs from the server with a run history and response-time chart
- Mock servers: serve saved examples at `http://localhost:4000/mock/<id>/...`, matched by method and path, select with `x-mock-response-name` / `x-mock-response-code`, optional delay
- CLI runner for CI (see below)

**Other protocols**
- WebSocket client (custom headers, subprotocols, saved messages, text/JSON/binary, message log)
- Socket.IO (v2–4, namespaces, auth payload, events with acknowledgements)
- MQTT 3.1.1 over TCP, TLS or WebSocket (QoS 0–2, retained messages, wildcard subscriptions, last will)
- gRPC: unary and streaming calls, metadata, deadlines, status and trailers; services from server reflection or `.proto` files, messages as protobuf JSON
- GraphQL over HTTP with schema fetching

**Import / export**
- Import: Postman collections v2.0/v2.1, Postman environments, globals and data dumps, OpenAPI 3.x and Swagger 2.0 (JSON/YAML, from file, text or URL), Insomnia v4, HAR, cURL
- Export: Postman collection v2.1, OpenAPI 3.0 (YAML/JSON), Postman environment/globals, full workspace backup
- OpenAPI specs stay attached to the collection: responses are checked against them (contract tests), and a newer version of the spec updates the collection without losing your edits
- Code snippets: cURL, HTTPie, wget, PowerShell, JS fetch, Node axios, Node native, Python requests, Go, Java OkHttp, C# HttpClient, PHP cURL, Ruby, Rust reqwest, Swift

**Storage and safety**
- One SQLite database per data folder, with transactions, an integrity check at start-up, and daily automatic backups (restore from Settings → Data)
- Secrets, history, saved responses and run results are encrypted (AES-256-GCM); on Windows the key is protected by your Windows account (DPAPI)
- A damaged database or document is set aside and reported instead of taking the app down
- Unsaved drafts, open tabs and pane sizes survive restarts

**Settings**
- Global timeout, max response size, SSL verification, redirects, default headers, history on/off
- HTTP/HTTPS proxy with auth and bypass list
- Custom CA certificate and per-host client certificates (PEM cert/key or PFX + passphrase)
- Cookie manager (view, add, delete per domain)
- Dark and light themes, resizable panes, console panel, keyboard shortcuts

## CLI

```bash
# run a collection file (Postman/OpenAPI/etc.)
npx portside run examples/demo.postman_collection.json --env-var baseUrl=http://localhost:4000

# run a collection saved in your workspace, by name
npx portside run "Portside Demo" -e "Local" -n 3 -d data.csv --reporter-json report.json
```

Options: `-e/--environment <file|name>`, `-g/--globals <file>`, `-n/--iterations`, `-d/--data <csv|json>`, `--folder <name>`, `--delay <ms>`, `--bail`, `--insecure`, `--timeout <ms>`, `--workspace <name>`, `--env-var key=value`, `--spec <openapi.yaml>` (check responses against a spec), `--no-contract`, `--reporter-json <file>`. Exits with code 1 when any test or request fails, including responses that break the collection's OpenAPI spec.

Export a collection as an OpenAPI 3.0 spec:

```bash
npx portside openapi "Portside Demo" -o openapi.yaml   # .json for JSON; without -o it prints YAML
```

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| Ctrl+K | Search everything |
| Ctrl+F | Search in response body |
| Ctrl+\ | Toggle sidebar |
| Ctrl+Enter | Send (also from inside the body and script editors) |
| Ctrl+L | Focus the URL bar |
| Ctrl+S | Save |
| Ctrl+Shift+C | Copy request as cURL |
| Ctrl+T | New request |
| Ctrl+W | Close tab |
| Ctrl+Shift+T | Reopen closed tab |
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous tab |
| Ctrl+` | Console |
| Ctrl+O | Import |
| Ctrl+, | Settings |
| Ctrl+/ | All shortcuts |
| Alt | Open the app menu (arrow keys and Enter to choose) |
| Ctrl+= / Ctrl+- / Ctrl+0 | Zoom in / out / actual size |
| Ctrl+Q | Quit (desktop app) |
| F2 / Delete / Ctrl+D | Rename / delete / duplicate the focused tree item |

## Security notes

- Scripts run in a separate Node process under Node's permission model: they cannot write files, start programs or read outside the app folder, and a runaway script is stopped after its timeout. Scripts can still make network requests (`pm.sendRequest`), so only run collections you trust.
- The server binds to `127.0.0.1` by default and its API only answers the app window: requests need the per-launch session token, and other origins and host names are refused. If you expose it on a network, also set `PORTSIDE_AUTH`.
- Secret values (auth credentials, secret variables, vault, OAuth tokens), history, saved responses and run results are encrypted at rest. Collections themselves (URLs, bodies, scripts) are stored readable.

## Optional sync server

`sync-server/` is a separate, dependency-free server you can run yourself (`node sync-server/main.js` or `docker compose up -d` in that folder) to share workspaces between computers and with a team: organizations, teams, per-workspace roles, private-by-default workspaces, automatic merging, conflict resolution and change history. Secret values are never sent unless you turn on end-to-end encrypted sharing with a passphrase. See [docs/SYNC.md](docs/SYNC.md).

## Not included (yet)

- Hosted cloud services: comments, public API network, published documentation (team sharing is available through the optional self-hosted [sync server](docs/SYNC.md))
- Postman Flows, a visual API design editor, Postbot
- Proxy/interceptor capture of browser traffic

## Project layout

```
server/        Express API, HTTP engine, auth, pm.* sandbox, runner, mocks, monitors, WS relay
server/convert Postman / OpenAPI / Insomnia / HAR / cURL importers, Postman and OpenAPI exporters
server/protocols  Socket.IO, MQTT and gRPC clients (with a protobuf codec)
shared/        Data model, URL + variable helpers, cURL parser, code generators (used by server and UI)
client/        React UI (Vite)
server/sync    Sync client: synced form, three-way merge, sync engine
sync-server/   Optional self-hosted sync server (no dependencies, Dockerfile)
docs/SYNC.md   Sync guide, security model and protocol
docs/QA-REPORT.md  How v2 was verified, bugs fixed, what is not verified
docs/USER-GUIDE.md, SELF-HOSTING.md, CUSTOMIZING.md   Guides (screenshots in docs/images, made by scripts/docs-screenshots.mjs)
branding.json      Product name, colours, icon for builds
bin/cli.js     Command-line runner
test/          node:test unit and end-to-end tests  (npm test)
examples/      Demo collection, OpenAPI specs
site/          The website (GitHub Pages), served locally with npm run site
.github/       CI, release builds for every OS, the sync server image, website deploy
```

## Contributing

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to set up the code and run the tests, and [SECURITY.md](SECURITY.md) to report a vulnerability privately.

## License

[MIT](LICENSE)
