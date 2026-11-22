# Dispatch v2: QA report (Phase 11)

Date: 2026-11-21 · Build: `release/Dispatch-2.0.0.exe` (Windows, Node 24.19, 91.9 MB) · Branch: `v2`

The rule for this phase was to verify what each feature actually does, not that its screen exists. Every
item below was checked by sending real traffic or by reading back stored data; the "How" column says which.

## How it was tested

| Method | What it covers |
| --- | --- |
| **Automated suite** (`npm test`): 81 tests, all passing | Engine, auth signatures against published test vectors, script isolation, storage and recovery, sync between two installations, plus end-to-end tests against a real server process |
| **Browser pass** against a local test server | The built app at desktop and narrow widths, dark and light, sending to an echo/edge-case server (`/echo`, status codes, cookies, redirects, slow, large, HTML, image, Basic/Bearer, OAuth token endpoint, connection drop). What the server *received* was read from its log, not from the app |
| **Two-person sync** in the browser | Two app instances and the sync server: organization, team, sharing, opening a shared workspace, conflict, compare, keep both, history |
| **Desktop exe smoke test** | The built `.exe` started with throwaway app-data folders and no window: health, version, token lock, a request with pre-request and test scripts through the isolated script host, data location, clean exit when the window closes |
| **Docker** | Sync server image built and run: setup token, persistence across restart, non-root user, health check |
| **At-rest check** | The SQLite files searched for secrets, tokens, response bodies and history URLs after use |

## Results by phase

| Phase | Verified | How | Result |
| --- | --- | --- | --- |
| 1 Shell | Workspace switcher, tabs (open, switch, reopen, scroll into view), sidebar collapse, resizable request/response split, themes, narrow-window overlay sidebar, context menus | Browser | Pass after fixes 5, 8 |
| 2 Request builder | Method, URL ↔ params sync, space warning, headers with `{{$randomInt}}`, raw JSON body, `{{base_url}}` interpolation, validation blocks sending an empty URL | Browser; server log shows decoded query, resolved header, exact body | Pass after fixes 1, 2, 3 |
| 3 Response viewer | Pretty/Raw/Preview, sandboxed HTML preview, images, status colours, Timeline with redirect chain, Ctrl+F search in a 6 MB body (Pretty view in ~0.4 s), refused / reset / timeout / cancelled errors | Browser | Pass after fixes 7, 9 |
| 4 Collections | Save to new collection, add folder, drag request into folder, duplicate, delete with confirmation, collection runner (2 iterations, 6/6 requests, tests counted) | Browser; persistence read back through the API after a restart | Pass after fix 4 |
| 5 Environments | Create, secret type masked, Set active, script-set variable appears in quick look, collection variables from an import, isolation between workspaces | Browser | Pass |
| 6 Auth | Bearer inherited from the collection (server received `Bearer qa-token`); OAuth 2.0 client credentials fetched a real token from the test server's token endpoint and used it; Basic from an imported cURL; NTLM, Hawk, EdgeGrid, ASAP, Digest, OAuth 1, JWT, AWS by automated tests | Browser + test suite | Pass |
| 7 Scripting | Post-response test passes 1/1 and sets an environment value; pre-request error stops the send and names "line 2"; script host isolation in the dev server and in the exe | Browser + exe smoke + test suite | Pass |
| 8 Extras | Ctrl+K search, history search and reopen, paste-cURL import, code snippet, Postman v2.1 import by paste (folder, collection variable, test run), Settings timeout really enforced | Browser | Pass after fix 6 |
| 9 Persistence | Server stopped and restarted: collections, auth, environments, secret values, history and open drafts all back; secrets, tokens, response bodies and history not readable in the database files; key protected by DPAPI | Browser + file inspection | Pass |
| 10 Sync | See [SYNC.md](SYNC.md); verified with two instances in the browser, 11 sync tests, and Docker | Browser + tests + Docker | Pass (fix in Phase 10: own push counted as a merge) |
| Settings | Request timeout; **HTTP proxy with auth and bypass list**; **custom CA and client certificate (mTLS)**. Proxy and certificates had no tests before this phase: two end-to-end tests were added and pass | Test suite (new) | Pass |

## Bugs found and fixed in this phase

| # | Bug | Fix |
| --- | --- | --- |
| 1 | Ctrl+Enter inside the body or script editor also inserted a blank line, so the body sent had a trailing newline | CodeMirror's own Mod-Enter is swallowed; the app shortcut still sends |
| 2 | Ctrl+Enter skipped the validation the Send button does: an empty URL produced a "Could not send request" error instead of the inline message | The shortcut now goes through the editor's send (same checks as the button) |
| 3 | Ctrl+L focused the method box instead of the URL, so typing replaced the method | Targets the URL field |
| 4 | Clicking a collection or folder only expanded it; its settings tab needed a double-click (unlike Postman) | Click opens it and toggles; the chevron only toggles |
| 5 | The active tab could be outside the visible tab strip (after opening from history, many tabs) | The strip scrolls the active tab into view |
| 6 | Importing a cURL command reformatted a JSON body, changing the bytes sent (breaks signed bodies) | Body kept byte for byte (test updated) |
| 7 | When Dispatch's own server was down, the error blamed the target URL and proxy | Says Dispatch is not responding (or the session expired) and what to do |
| 8 | Closing the overlay sidebar in a narrow window was saved as the preference, so it stayed hidden after widening | Narrow-window toggles are not saved |
| 9 | Error and auth texts: repeated "Request cancelled", "This request…" on the collection auth tab, missing space between "Pre-request" and "Post-response" | Fixed |

## Follow-up: app menu for the desktop build

The desktop exe runs in a chromeless window, so it had no menu bar. Added a Postman-style app menu (☰ at the top
left, or Alt): **File** (new request / collection / environment / WebSocket, import, workspaces and export,
settings, sync, save, close tab, Quit in the desktop app), **Edit** (undo, redo, cut, copy, paste, select all,
find in response, search), **View** (sidebar, console, theme, zoom in/out/actual size, full screen, reload),
**Help** (shortcuts, open data folder, open logs folder, About with version and paths).

| Verified | How |
| --- | --- |
| Opens by click and by Alt; arrow keys and Enter choose; Escape closes | Browser |
| Menu clicks keep the focus in the field you were typing in; Edit › Undo / Redo changed the URL field and the request followed | Browser |
| File › New request opens a tab; Find in response is disabled without a response | Browser |
| Zoom in to 110 % (menu still lines up with its button), Ctrl+0 back to 100 % | Browser |
| About shows version, how it runs, Node and the data folder | Browser |
| `/api/app`: version and paths; Quit and the logs folder are refused outside the desktop app; session token required | Test suite (82 tests) |
| In the exe: app info reports desktop, Quit available, logs folder exists; File › Quit stops the app and removes its instance lock | Exe smoke test |

Not verified: that Quit also closes the visible app window (the smoke test runs without one; the exe ends the
browser process it opened), and "Open data/logs folder" in the exe (it opens Explorer, so it was not clicked).

## Follow-up: roles and permissions on collections (v2.1.0)

| Verified | How |
| --- | --- |
| New collections are closed: a workspace editor who was not added receives no name, contents, history or old versions of them, cannot read or change their access, and cannot push to them | `test/collection-access.test.js` against the sync server's API |
| Viewer / Tester / Editor / Admin each allow exactly what they should, on the server (push refused) and in the app (send, save, delete, export refused with a clear message) | Same file, including a real Dispatch server signed in as the member |
| Removing someone, removing them from a team, or the whole workspace going away deletes their read-only copies; open collections follow the workspace role; guests get only their collections | Same file |
| Upgrading a version-1 sync database keeps existing collections open (a workspace viewer keeps sending) | Same file |
| In the browser, with two users: Access tab (add Bob as Viewer), Bob's lock and role badge, banner, Send and Save disabled; Tester can send (200) but not save; removal empties Bob's sidebar and closes his open tabs, live and after a reload | Browser, two app instances and a sync server |

Found and fixed while testing it: removing someone left the request tabs they had open, now unrestricted; those
tabs now close when their collection goes away.

Not covered: what a member already saw can be retyped elsewhere; the protection is that non-members never get the
collection, and credentials kept in it only reach its members.

## Not verified, or verified only indirectly

Stated plainly so nothing is assumed:

- **OAuth 2.0 authorization code, PKCE and implicit** need a browser popup and a real identity provider. Their request building and the token refresh are covered by tests; the interactive popup flow was not run in this phase.
- **NTLM, Hawk, Akamai EdgeGrid, ASAP** are checked against published test vectors and a local NTLM handshake, not against real enterprise servers.
- **HTTPS through a proxy** (CONNECT) is not tested; HTTP through a proxy is.
- **Mock servers, monitors, WebSocket, GraphQL** are verified by end-to-end tests against the real server, not by hand in this pass.
- **Response bodies over 10 MB** (the "save to file / show anyway" choice) were tested in Phase 3, not again here.
- **macOS and Linux** desktop builds were not built or run; only the Windows exe was.
- **The app window itself** (Edge app mode) was not opened in the exe smoke test; the server, UI files and script host inside the exe were.

## Known gaps and minor issues (not fixed)

- Not implemented: gRPC, Socket.IO, MQTT, Postman Flows, API design/spec editor, Postbot, hosted cloud features (comments, public network, published docs). Team sharing is covered by the self-hosted sync server.
- Scripts can `require` lodash, crypto-js, chai, ajv, uuid and xml2js; Postman's `moment`, `cheerio` and `tv4` are not bundled (adding packages needs an `npm install`).
- OAuth 2.0 client credentials still shows fields that grant does not use (State).
- A history entry reopens the request but not the response that was received then.
- The response view mode (Pretty / Raw / Preview) carries over to the next response.
- After switching workspaces and back, a Runner tab is not restored and the first tab becomes active.

## Running it

- Desktop: `release\Dispatch-2.0.0.exe` (double-click). The older `release\Dispatch.exe` was left untouched.
- From source: `npm run launch`, or see the README.
- Tests: `npm test` (81 tests).
