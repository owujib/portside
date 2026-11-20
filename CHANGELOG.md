# Changelog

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
