# Changelog

## Unreleased

### Dispatch is now Portside
- The app has a new name, **Portside**, and lives at github.com/owujib/portside. Entries below this one use the old name.
- The `dispatch` command is now `portside`; downloads are `Portside-*`; the sync server image is
  `ghcr.io/owujib/portside-sync`; environment variables are `PORTSIDE_*` (the old `DISPATCH_*` names still work).
- Your data comes along: on first start the desktop app moves its `Dispatch` folders to `Portside`, and
  `dispatch.db`, its backups, `dispatch-defaults.json` and a portable `Dispatch Data` folder are still found.
  Workspace backups and sync servers from before the rename keep working, and so does end-to-end encrypted sharing.

### Downloads for every system
- Dispatch is now open source under the **MIT license** (`LICENSE`).
- Ready-made apps for **Windows** (x64 .exe), **macOS** (Apple silicon and Intel .dmg with `Dispatch.app`) and **Linux**
  (x64 and arm64 .tar.gz with an `install.sh` that adds it to the app menu), built by GitHub Actions on each version tag
  and published with SHA-256 checksums. `scripts/package-release.mjs` (`npm run package`) makes the download for the
  system you're on after `npm run build:exe`.
- The sync server image is published to GitHub's container registry (`ghcr.io/owujib/dispatch-sync`, amd64 and arm64).
- CI runs the tests on Windows, macOS and Linux for every push and pull request.

### Website
- A short project website in `site/`: what Portside is, six feature cards that link into the docs, and a download
  button for the visitor's system, with the HTML docs at `/docs/`. `npm run site:build` puts the website and docs in
  one folder (`build/website`), published by Netlify (`netlify.toml`) or GitHub Pages. `npm run site` previews it
  locally; `scripts/site-images.mjs` renders the social preview image.
- New guides: **Getting started** (download, install on each system, first request, coming from Postman), a
  **Feature tour** with screenshots and an **FAQ**. The HTML docs link back to the website and its downloads, and
  links to files outside `docs/` now open on GitHub.
- `CONTRIBUTING.md`, `SECURITY.md`, issue forms and a pull request template.

### Docs
- Part 2 of the video course, *What's new* (`docs/video/dispatch-whats-new.webm`, `npm run docs:video2`): OpenAPI
  import and contract checks, updating a collection from a newer spec, export to OpenAPI, Socket.IO, MQTT and gRPC,
  forks and change requests. Narrated with Windows' OneCore voice, paced with SSML pauses.
- `examples/bookstore-v1.openapi.yaml` and `bookstore-v1.1.openapi.yaml`: a small spec in two versions to try
  updating a collection from a newer spec; `scripts/demo-servers.mjs` runs gRPC, MQTT and Socket.IO servers to try
  the connection requests against.

## v2.3.0 (2026-11-27)

### Forks and change requests
- **Fork…** a collection (into this or another workspace): a copy with its own ids that remembers its original.
- From the fork's new **Change requests** tab: see your changes and the original's since the fork, **propose**
  them as a change request (title, description), and **update the fork from the original**.
- On the original: open change requests in the sidebar and its Change requests tab, every change with a
  side-by-side diff, comments, **Merge** (three-way, item by item, keeping changes made meanwhile; a choice per
  conflicting item), **Decline**, reopen.
- Synced in shared workspaces: Viewers and Testers propose and comment, only Editors merge; the sync server
  enforces it and records who proposed, commented and merged.

### Export to OpenAPI
- Right-click a collection › **Export as OpenAPI 3.0**, or **Export as OpenAPI** on the API spec tab: requests
  become operations (path templates, query, header and path parameters, request bodies with inferred schemas),
  saved examples become responses, folders tags, auth a security scheme and `baseUrl` the server.
- A collection with an API spec keeps that spec's response schemas and components in the export.
- `dispatch openapi <collection> [-o openapi.yaml|json]` on the command line.

### Socket.IO, MQTT and gRPC
- Connection requests now speak four protocols, picked next to the URL: WebSocket, **Socket.IO** (Socket.IO 2–4,
  namespaces, auth payload, events with acknowledgements), **MQTT 3.1.1** (TCP, TLS and WebSocket; QoS 0–2,
  retained messages, subscriptions with wildcards, last will) and **gRPC** (unary, server, client and
  bidirectional streaming; metadata, deadlines, status and trailers).
- gRPC services come from server reflection (v1 and v1alpha) or from pasted `.proto` files; messages are written
  and shown as protobuf JSON, and the editor fills in an example message for the chosen method.
- No new dependencies: the protocols run on Node's own `http2`, `net` and `tls` and the WebSocket library
  Dispatch already uses.

### Update a collection from a newer spec
- Re-importing an OpenAPI / Swagger spec updates the collection that came from it instead of making a copy: the
  Import dialog offers it when the spec's title matches, and the API spec tab has **Update from a newer version…**.
- A three-way merge: what you haven't edited since the import takes the spec's new version (name, description,
  URL and parameters, headers, body, saved examples); what you edited stays. Scripts, auth, settings and your own
  examples and requests are never touched. New operations go in the folder of their tag.
- A preview lists what will be added, updated, kept and is gone from the spec before anything is saved; removing
  operations that left the spec is opt-in.

### Fixes
- Postman import and export keep the request headers of saved examples (`originalRequest`).

## v2.2.0 (2026-11-26)

### Pro course
- `docs/PRO-COURSE.md`: a hands-on course (12 lessons, exercises, a `pm` cheat sheet and recipes) with a companion
  collection, environment and data file in `examples/`, all run by the test suite against the built-in `/echo` endpoint.
- A narrated, captioned video of the course recorded from the real app (`npm run docs:video`, Windows: uses the
  built-in speech voice; `--no-voice` for captions only). The recorder runs an isolated browser (no extensions or
  sync) and `scripts/webm-seekable.mjs` adds the duration and seek index that browser recordings leave out.

### Contract tests
- Collections imported from OpenAPI or Swagger keep the spec, and every response is checked against it: status
  code documented, Content-Type documented, JSON body matches the schema, required headers present. The checks
  show with your tests (marked CONTRACT) and fail runs and CI like any test, with messages such as
  `$.price should be number, got string`.
- Understands OpenAPI 3.0 (`nullable`, boolean `exclusiveMinimum`), 3.1 (JSON Schema 2020-12) and Swagger 2.0;
  requests are matched by method and path, with or without the base path or behind a gateway prefix.
- A collection's new **API spec** tab shows the spec, turns checking on or off, and attaches or replaces a spec
  on any collection (file, paste or link).
- Command line: `--spec <file>` checks any collection against a spec, `--no-contract` turns the checks off.

### OpenAPI / Swagger import
- Every response becomes a saved example: one per named example and content type, with the status text, declared
  response headers and `Content-Type`; `4XX`-style ranges and `default` responses get a real status code.
- Examples are linked to the request they answer, using the parameter and request body examples of the same name.
- Schema samples leave out `readOnly` fields in requests and `writeOnly` ones in responses; XML responses get XML.
- Swagger 2 `x-example` / `x-examples` on parameters and bodies are used.
- Postman export keeps an example's original request with the request's headers, auth and body.

### Fixes
- The command-line runner could crash with "store.vault is not a function" (its file mode had no vault).
- The runner showed "21/15 requests" when `pm.execution.setNextRequest` repeated requests.
- Variables set by a pre-request script (of the request, its folder or collection) were flagged as unresolved.
- Help › About shows the address the app is served at, with a Copy button.

## v2.1.0 (2026-11-22)

### Roles and permissions on collections
- Each collection in a synced workspace has its own members: **Viewer** (read), **Tester** (also send and run),
  **Editor** (also change), **Admin** (also delete and decide who has access), given to people, teams or the
  whole organization from the collection's new **Access** tab.
- New collections are **closed**: only their creator and the workspace admins have them until people are added.
  Collections can be opened to the whole workspace. Collections that existed before the upgrade stay open.
- Enforced by the sync server: non-members never receive a collection (no name, no contents, no history), and
  changes a role does not allow are refused. People added only to a collection get just that collection.
- Removing someone deletes their copy of collections they could only view or test, and closes its tabs.
- The app shows your role (sidebar badge, banner), disables Send for viewers and Save for viewers and testers,
  and hides menu actions your role does not allow.
- Sync server 1.1.0 (database upgrade runs automatically; protocol unchanged, older apps keep working and get only
  what their user may see).

## v2.0.0 (2026-11-21)

Version 2 rebuilds Dispatch around the layout and behaviour of the Postman desktop app, with storage, security and an optional self-hosted sync server underneath. It was developed in phases on the `v2` branch; `docs/QA-REPORT.md` records how each part was verified.

### App and editing
- Postman's design tokens, shell metrics and dark/light themes; workspace switcher, tab menu, resizable panes, narrow-window layout
- Request settings (TLS versions, ciphers, redirect rules, URL encoding), hidden auto-generated headers you can switch off, inline validation before sending
- Response viewer error states with specific advice (refused, reset, timeout, TLS, script errors, Dispatch itself not responding), large bodies (save to file or show anyway)
- Collections: Runs tab with stored run results, Move dialog, confirmations; clicking a collection or folder opens it
- Environments: initial and current values, variables table with types, Persist/Reset, precedence shown in the quick look

### Auth and scripting
- NTLM, Akamai EdgeGrid, ASAP, full Hawk; OAuth 2.0 token manager with refresh before sending
- Scripts run in an isolated process under Node's permission model; errors carry the script and line; `pm.*` autocomplete; vault secrets

### Everyday use
- Copy as cURL (bash and Windows cmd), PowerShell snippet that runs as-is, shortcut map (Ctrl+/), history search and bulk delete
- Imported cURL bodies are kept byte for byte

### Storage
- SQLite with migrations, integrity check, automatic backups and restore; secrets, history, responses and runs encrypted; Windows key protected by DPAPI; local API locked to the app window by a per-launch token

### Sync (optional)
- `sync-server/`: dependency-free, self-hosted (Node or Docker); organizations, teams, private-by-default workspaces, roles, three-way merge, conflict resolution, history; secrets never synced unless end-to-end encrypted with a passphrase (`docs/SYNC.md`)

## v0.2.0 — desktop app (2026-11-20)

- `Dispatch.exe`: single-file Windows app (`npm run build:exe`) with the server and UI embedded, its own app window, free-port startup, single instance, portable mode and logging
- App icon and web app manifest
- Browser-only libraries moved to dev dependencies (smaller server install)

## v0.1.0 — first local release (2026-11-20)

First launchable version of Dispatch, a self-hosted, local-only API client in the spirit of Postman. No cloud, no account; data lives in `./data`.

### Requests and protocols
- HTTP with every method (and custom ones), params synced with the URL, path variables, headers, cookies
- Bodies: form-data (text and multiple files per key, drag and drop), x-www-form-urlencoded, raw (JSON/XML/HTML/JS/text), binary, GraphQL with schema introspection
- WebSocket client through a local relay (custom headers, subprotocols, saved messages)
- Auth: Basic, Bearer, API Key, JWT, Digest, OAuth 1.0, OAuth 2.0 (all grants incl. PKCE), AWS SigV4, Hawk, with folder/collection inheritance

### Variables and scripts
- Globals, collection, environment, data and local scopes; `{{$dynamic}}` variables
- Highlighting, `{{` autocomplete and hover-to-edit for variables
- Postman-compatible `pm.*` pre-request and test scripts, `pm.sendRequest`, Chai, JSON schema, visualizer

### Responses
- Pretty/Raw/Preview/Visualize, search (Ctrl+F), JSONPath filter, headers, cookies, tests, timeline
- Per-request response history with side-by-side compare; last response restored after reload

### Organising and automation
- Workspaces, collections, folders, drag and drop, examples, history, Ctrl+K search
- Generated collection documentation with Markdown
- Collection runner with data files, monitors, mock servers, CLI runner for CI
- Import: Postman, OpenAPI/Swagger, Insomnia, HAR, cURL. Export: Postman v2.1, workspace backup
- Code snippets in 15 languages

### Not included yet
gRPC, Socket.IO, MQTT, Flows, NTLM auth, anything cloud.
