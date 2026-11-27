# Dispatch user guide

A step-by-step guide to working with Dispatch, a self-hosted API client in the spirit of Postman. It is written
for everyone who sends API requests: developers, testers, support engineers. Your administrator may have set up
parts of it for you (a proxy, a company certificate, a sync server); this guide tells you where.

> The screenshots use a demo **Payments API** collection that is served by Dispatch's own mock server, so you
> can reproduce every step offline. They were generated from the real app with `scripts/docs-screenshots.mjs`.

**Contents**

1. [Install and start](#1-install-and-start)
2. [A tour of the window](#2-a-tour-of-the-window)
3. [Send your first request](#3-send-your-first-request)
4. [Organize requests in collections](#4-organize-requests-in-collections)
5. [Use environments and variables](#5-use-environments-and-variables)
6. [Authorization](#6-authorization)
7. [Bodies, headers and path variables](#7-bodies-headers-and-path-variables)
8. [Scripts and tests](#8-scripts-and-tests)
9. [Read the response](#9-read-the-response)
10. [Run a whole collection](#10-run-a-whole-collection)
11. [Mock servers](#11-mock-servers)
12. [History, search and code snippets](#12-history-search-and-code-snippets)
13. [Import and export](#13-import-and-export)
14. [Work with your team (sync)](#14-work-with-your-team-sync)
15. [Settings](#15-settings)
16. [The app menu and keyboard shortcuts](#16-the-app-menu-and-keyboard-shortcuts)
17. [Your data, backups and privacy](#17-your-data-backups-and-privacy)
18. [Troubleshooting](#18-troubleshooting)

---

## 1. Install and start

You need one of these, depending on what your company gives you:

| You have | Do this |
| --- | --- |
| **`Dispatch.exe`** (Windows) or **`Dispatch`** (macOS / Linux) | Double-click it. It opens in its own window. On Windows, if SmartScreen says *Windows protected your PC*, choose **More info → Run anyway** (it is shown for apps that are not signed by a publisher). |
| **The source folder** | Install [Node.js](https://nodejs.org) 22.13 or newer, then double-click `start.cmd` (Windows) or run `./start.sh` (macOS/Linux). The first start installs and builds for about a minute; later starts take a second. Dispatch opens at `http://localhost:4000`. |
| **A web address** from your team (for example `https://dispatch.corp.example`) | Open it in your browser and sign in with the user name and password your administrator gave you. |

Starting it a second time just opens another window on the running app. Closing the window (or **File › Quit**)
stops it.

The first time, you see an empty workspace:

![Dispatch on first start: an empty workspace with "Create collection" and "New HTTP request"](images/01-first-start.png)

## 2. A tour of the window

![The main window with a collection, an open request and its response](images/03-request-response.png)

| Area | What it is |
| --- | --- |
| **☰ menu** (top left) | File, Edit, View and Help. Press **Alt** to open it from the keyboard. |
| **Home / Workspaces** | Switch between workspaces. A workspace holds its own collections, environments and history. |
| **Search** (Ctrl+K) | Find any request, folder, collection, environment, variable or history entry. |
| **Sidebar** | Collections, Environments, History, Mock servers and Monitors. Hide it with Ctrl+\\. |
| **Tabs** | Every open request, folder, collection or environment. A dot means unsaved changes. |
| **Environment selector** (top right) | Which variable set is used when you send. The eye opens a quick look at its values. |
| **Request editor** | Method, URL, Send, and the Params / Authorization / Headers / Body / Scripts / Settings / Docs tabs. |
| **Response** | Body, cookies, headers, test results and timing. Drag the bar between request and response to resize. |
| **Status bar** | Show/hide sidebar, Console, Cookies, Vault, sync status, keyboard shortcuts. |

## 3. Send your first request

1. Click **New HTTP request** (or press **Ctrl+T**).
2. Type a URL, for example `http://localhost:4000/echo?hello=world` (Dispatch's built-in echo endpoint, which
   returns what it receives). Query parameters appear in the **Params** table as you type, and edits in the
   table update the URL.
3. Pick a method from the drop-down next to the URL, or type your own (for example `PURGE`).
4. Press **Send** or **Ctrl+Enter**.

If something is wrong before sending (an empty URL, a variable that is not defined, a space in the URL, a header
name with invalid characters, JSON that does not parse), a message appears under the URL bar and, for errors, the
request is not sent.

**Tip:** paste a whole `curl` command into the URL bar. Dispatch turns it into a request with its method,
headers, authentication and body.

To keep the request, press **Ctrl+S**: choose a name and a collection (or create one).

### WebSocket, Socket.IO, MQTT and gRPC

**New › WebSocket**, **Socket.IO**, **MQTT** or **gRPC** opens a connection request; the drop-down left of the
URL switches between them. Press **Connect**, then send messages: everything sent (↑) and received (↓) is listed
below with its time, and a click expands a message. Connection requests are saved in collections like any other
request, and `{{variables}}` work in URLs, messages, topics, events and metadata.

| Protocol | URL | What you send |
| --- | --- | --- |
| WebSocket | `ws://` or `wss://` | Text, JSON or binary (Base64) messages; headers and subprotocols in their tabs |
| Socket.IO | `http://host:port/namespace` | Events: an event name and its data (JSON or text). *Ask for an acknowledgement* shows the server's answer; with *A JSON list is the list of arguments*, `[1, 2]` sends two arguments. Settings: the path (`/socket.io/`), the server version (3–4 or 2) and the `auth` payload. Events the server sends show with their names, and acknowledgements it asks for are answered. |
| MQTT | `mqtt://`, `mqtts://`, `ws://`, `wss://` | Messages to a topic at QoS 0, 1 or 2, optionally retained. The **Subscriptions** tab lists the topics subscribed to on connect (`+` and `#` wildcards); while connected, subscribe and unsubscribe right away. **Connection**: client ID, user name and password, keep alive, clean session and a last will. MQTT 3.1.1. |
| gRPC | `grpc://host:port`, `grpcs://` for TLS | Pick a method, write the request message as JSON (**Use example message** fills in every field), press **Invoke**. Server streams list each response; for client and bidirectional streams, **Send** adds messages and **End stream** finishes. The status (`0 OK`, `5 NOT_FOUND`…) and trailers end each call. Metadata goes in the **Metadata** tab, a deadline in Settings. |

**gRPC services.** By default Dispatch asks the server for its services (*server reflection*). For servers
without reflection, paste the `.proto` files on the **Service definition** tab (one after another if there are
several; the `google/protobuf` well-known types are built in). After a reflection connect, *Save the definition
from reflection here* keeps it with the request. Messages use the protobuf JSON mapping: field names in
lowerCamelCase, 64-bit numbers as strings, enums by name, bytes as Base64, timestamps as dates.

**Trying them out.** `node scripts/demo-servers.mjs` (from a source checkout) starts small local servers to connect
to: gRPC with reflection at `grpc://localhost:4910` (`hello.Greeter`: unary, server stream, bidirectional stream and
an error), an MQTT broker at `mqtt://localhost:4911` and Socket.IO at `http://localhost:4912`.

## 4. Organize requests in collections

A **collection** is a folder of saved requests, with optional sub-folders, and its own variables, authorization,
scripts and documentation.

![A collection's overview with its documentation and the Run button](images/02-collection-overview.png)

- **Create:** the **+** in the Collections panel, **New › Collection**, or **File › New collection**.
- **Open:** click a collection or folder to open its settings tab (and expand it). Click a request to open it.
- **Add items:** right-click a collection or folder: *Add request*, *Add folder*, *Run*, *Rename*, *Duplicate*,
  *Move…*, *Export*, *Delete*.
- **Rearrange:** drag requests and folders, also into other collections.
- **Keyboard:** arrow keys move in the tree, **Enter** opens, **F2** renames, **Ctrl+D** duplicates, **Delete**
  deletes (with a confirmation).
- **Examples:** a request can keep saved example responses (**Save › Save response as example**). They appear
  under the request in the tree, document the API and feed [mock servers](#11-mock-servers).

## 5. Use environments and variables

Variables let one request work against several servers and keep secrets out of URLs. Write `{{name}}` anywhere:
URL, params, headers, body, auth fields. Defined variables are shown in green, unknown ones in red; hover one to
see its value and where it comes from.

![The Staging environment: a secret apiKey is masked, a value set by a script is marked as modified](images/12-environment.png)

**Create an environment:** Environments panel → **+**, name it (for example *Staging*), add variables, **Save**.
**Use it:** pick it in the environment selector (top right), or click the circle next to it in the panel.

Each variable has:

| Column | Meaning |
| --- | --- |
| **Type** | `default`, or `secret`: masked on screen, encrypted on disk, never exported or synced unless you ask. |
| **Initial value** | The shared value: exported, and synced to your team. |
| **Current value** | Your own value on this computer. Scripts change current values. A changed current value is marked, with buttons to *persist* it as the initial value or *reset* it. |

The eye button next to the selector shows every active value at a glance:

![The environment quick look](images/13-environment-quick-look.png)

**Where a value comes from**, highest priority first (as in Postman): local variables set by a script for one
run › iteration data from a runner data file › the active **environment** › **collection** variables ›
**globals**. Dynamic variables generate a value on every send: `{{$guid}}`, `{{$timestamp}}`,
`{{$isoTimestamp}}`, `{{$randomInt}}`, `{{$randomEmail}}` and about 50 more (type `{{$` to see them).

**The vault** (status bar › Vault) stores secrets that belong to you rather than to a workspace. Use them as
`{{vault:name}}`. Scripts can read them only if you allow it in Settings and for domains you list.

## 6. Authorization

Open the **Authorization** tab of a request, folder or collection and pick a type. Dispatch builds the header (or
query parameter) when you send; the **Headers** tab shows what was added.

![A collection using Bearer Token with {{apiKey}}](images/10-auth-collection.png)

**Inheritance:** requests and folders are set to *Inherit auth from parent* by default. Set authorization once on
the collection and every request uses it; the request tells you where it comes from:

![A request inheriting the collection's Bearer token](images/09-auth-inherited.png)

Available types: No auth, Basic, Bearer token, API key (header or query), JWT bearer, Digest, OAuth 1.0,
OAuth 2.0, AWS Signature, Hawk, NTLM, Akamai EdgeGrid, ASAP (Atlassian).

**OAuth 2.0:** fill in the grant type (authorization code, with or without PKCE, implicit, password, client
credentials), the URLs and the client details, then **Get New Access Token**. Tokens are kept per request or
collection with a name and an expiry; with *Auto-refresh* on, an expired token is refreshed before the request is
sent. For the authorization-code flows a window opens for you to sign in; the callback URL to register with the
provider is shown in the form.

**Keep secrets in variables:** put `{{apiKey}}` in the token field and the value in a *secret* environment
variable. Secret fields are masked, encrypted at rest and left out of exports unless you choose to include them.

## 7. Bodies, headers and path variables

![A POST request with a JSON body and the 201 response](images/05-post-body.png)

- **Body** modes: *none*, *form-data* (text fields and file uploads, several files per key), *x-www-form-urlencoded*,
  *raw* (JSON, XML, HTML, JavaScript, text; **Beautify** formats it), *binary* (a file), *GraphQL* (query and
  variables, with schema fetching).
- **Headers:** your headers, plus the ones Dispatch adds automatically (User-Agent, Accept, Content-Type…), shown
  when you click *N hidden*. Untick an automatic header to stop sending it; Host and Content-Length are always
  calculated.

![Headers, with the automatically added ones hidden](images/06-headers.png)

- **Path variables:** write `/payments/:id` in the URL and fill `id` in the **Path Variables** table that appears
  under Params:

![Path variables in the Params tab](images/08-path-variables.png)

- **Settings** (per request): SSL certificate verification, follow redirects (and how many), keep the method and
  Authorization header across redirects, cookie jar on/off, URL encoding, TLS versions and ciphers, timeout.

## 8. Scripts and tests

Scripts are JavaScript, compatible with Postman's `pm` API. **Pre-request** scripts run before the request is sent
(set variables, add headers, sign the request); **Post-response** scripts run after it (tests, extract values).
They exist on collections, folders and requests and run in that order.

![A post-response script with three tests and an environment variable, and the test results](images/11-scripts.png)

```js
pm.test('Status is 200', () => pm.response.to.have.status(200));
pm.test('Returns payments', () => pm.expect(pm.response.json().data).to.have.length.above(0));
pm.environment.set('lastPaymentId', pm.response.json().data[0].id); // used by "Get payment"
```

- Click a **snippet** on the right to insert common code; press **Ctrl+Space** for `pm.*` autocomplete.
- `console.log` output goes to the **Console** (status bar, or Ctrl+\`).
- `pm.sendRequest`, Chai assertions, JSON schema checks, `pm.visualizer`, `require('lodash' | 'crypto-js' | 'chai' |
  'ajv' | 'uuid' | 'xml2js')` and the older `tests[...]` style all work.
- An error stops the request and tells you where it is, for example *Pre-request script · Login · line 4*, with a
  link that opens the script at that line.
- Scripts run in a separate, locked-down process: they cannot read or write your files or start programs, and a
  script that never ends is stopped. Only run collections you trust: scripts can still send network requests.

## 9. Read the response

![Test results of a response](images/04-test-results.png)

- **Status, time and size** at the top right; hover them for a breakdown.
- **Body:** *Pretty* (formatted, foldable), *Raw*, *Preview* (HTML, images, PDF, audio/video), and *Visualize* when a
  script set a visualizer. **Ctrl+F** searches the body; the filter icon applies a JSONPath such as
  `$.data[*].id`. Very large bodies (over 10 MB) are not drawn automatically: save them to a file or choose *Show
  anyway*.
- **Cookies, Headers, Test Results, Timeline** (DNS, TCP, TLS, time to first byte, download, and every redirect).
- The clock icon keeps the last 10 responses of each request: open an older one or compare two side by side.
- When sending fails, Dispatch says why (connection refused, host not found, timeout, certificate problem, script
  error) and what to try, with **Retry** and **View in Console**.

## 10. Run a whole collection

Open a collection or folder and press **Run** (or right-click › *Run collection*). Choose the environment, the
requests and their order, iterations, a delay, and optionally a CSV or JSON **data file** (one iteration per row;
its columns become variables). Results stream in as requests finish:

![The runner after a run: 6 requests, 7 tests passed](images/14-runner.png)

Each run is saved: the collection's **Runs** tab lists them. **Export results** saves a JSON report. To run from
a terminal or CI pipeline, use the command-line runner:

```bash
# with files exported from Dispatch (collection › Export, environment › Export)
npx dispatch run payments.postman_collection.json -e staging.postman_environment.json --reporter-json report.json
```

It exits with code 1 when a request or test fails, so a pipeline stops. It can also run a collection by name from
a data folder: `DISPATCH_DATA=<data folder> npx dispatch run "Payments API" -e Staging`.

### Check responses against your API spec (contract tests)

A collection imported from **OpenAPI or Swagger** keeps the spec, and every response you get is checked against
it, with no scripts to write. The checks appear in **Test Results** next to your own tests, marked *CONTRACT*:

| Check | Fails when |
| --- | --- |
| `Contract: status 200 is documented for GET /pets/{petId}` | the status code isn't in the spec for that operation (`4XX` ranges and `default` count) |
| `Contract: Content-Type application/json is documented` | the response's type isn't one the spec lists for that status |
| `Contract: body matches the schema` | the JSON body breaks the schema, e.g. `$.price should be number, got string` |
| `Contract: required response headers are present` | a header the spec marks `required` is missing |

A failed check fails the run like a failed test, in the runner and on the command line, so CI catches an API
that drifts from its documentation. Requests are matched to the spec by method and path (with or without the
spec's base path, or behind another prefix such as a gateway); requests that aren't in the spec show as
*not checked*. XML and text bodies have their status and type checked, not their content.

The collection's **API spec** tab shows the spec, turns the checks on or off, and lets you replace it with a
newer version or **attach a spec to any collection** (a file, pasted text or a link), including one imported
from Postman. On the command line:

```bash
# check a Postman collection file against a spec
npx dispatch run payments.postman_collection.json -e staging.postman_environment.json --spec openapi.yaml
# skip the checks for a collection that has a spec
npx dispatch run "Payments API" --no-contract
```

The spec isn't included when you export a collection to Postman format; use `--spec` in CI instead.

**Monitors** (sidebar) run a collection on a schedule while Dispatch is running and keep a history with response
times.

## 11. Mock servers

A mock server answers with the saved examples of a collection, so front-end work and tests can go on before the
real API exists. Create one from the Mock panel (**+**) or by right-clicking a collection:

![The Payments mock: its URL and the endpoints it serves](images/16-mock-server.png)

Requests to the mock URL are matched by method and path (`:id` and `{{var}}` segments match anything). Send the
header `x-mock-response-name` or `x-mock-response-code` to pick a specific example. Mock URLs work from any tool on
this computer (`curl`, your app under development…).

## 12. History, search and code snippets

**History** lists every request you sent, grouped by day. Search it, click an entry to open it again (then
**Save** it to a collection if you want to keep it), or delete entries. Turn history off in Settings if you prefer.

![History](images/15-history.png)

**Search everything** (Ctrl+K, or the search box at the top) finds requests by name or URL, folders,
collections, environments, variables and history, and also runs actions:

![Search results for "payment"](images/18-search.png)

**Code snippets:** the `</>` button next to Save shows the request as code: cURL (bash or Windows cmd), PowerShell,
HTTPie, wget, JavaScript fetch, Node (axios or native), Python, Go, Java, C#, PHP, Ruby, Rust, Swift. *Replace
variables* fills in their current values. **Ctrl+Shift+C** copies the request as cURL.

![The cURL snippet of the Create payment request](images/07-code-snippet.png)

## 13. Import and export

**Import** (Ctrl+O, the Import button, or **File › Import**) accepts a file, pasted text or a link:

![The import dialog](images/17-import.png)

| Format | Notes |
| --- | --- |
| Postman collections v2.0 / v2.1 | Folders, auth, scripts, examples, variables |
| Postman environments, globals, data dumps | A data dump brings a whole Postman account export |
| OpenAPI 3.x, Swagger 2.0 (JSON or YAML) | Folders by tag, path variables, example bodies, and a saved example for every response (see below) |
| Insomnia v4, HAR, cURL | |
| Dispatch workspace backup | Everything in a workspace |

**Example responses from OpenAPI.** Each response in the spec becomes a saved example under its request, ready
for docs and mock servers:

- one example per named example (`examples:` in OpenAPI 3) and per content type, so a `200` with *available* and
  *sold* examples in JSON and XML gives four;
- the status code and text (`404 Not Found`; `4XX` becomes 400, `default` becomes 500 when there are success
  responses), the declared response headers and the right `Content-Type`;
- a body from the spec's example, or a sample built from the schema when it has none (XML for XML responses;
  `readOnly` fields are left out of request bodies and `writeOnly` ones out of responses);
- the request it answers: when a parameter or request body has an example with the same name as the response
  example (*sold* and *sold*), the saved example uses those inputs, and the mock server and Postman export keep them.

**When the spec changes.** Import the new version the same way. If a collection already came from that spec
(same title), Dispatch asks whether to **update it** or import a new copy; you can also use **Update from a
newer version…** on the collection's *API spec* tab. Before anything is saved you see what will change:

- new operations are added, in the folder of their tag;
- a request's name, description, URL and parameters, headers and body take the spec's new version **only if you
  haven't edited them since the import**; parts you edited keep your version and are listed as *kept*;
- saved examples from the spec are updated, added or removed the same way; examples you edited or saved yourself
  stay;
- scripts, auth, settings and your own requests are never touched, and the collection keeps its name;
- operations gone from the spec are listed, and only removed if you turn on *Remove them from the collection*.

*Only replace the spec* leaves the requests as they are and only changes the spec that responses are checked
against. Collections imported before this feature are matched by method and path; their requests are kept as
they are, and from then on they update field by field.

**Export:** right-click a collection › *Export* (Postman v2.1, so it opens in Postman too), an environment ›
*Export*, or a whole workspace from **File › Workspaces and export** or Settings › Data. Secrets are left out
unless you tick *Include secrets*. Postman's format has no Socket.IO, MQTT or gRPC requests, so those are left
out of a Postman export (a workspace backup keeps them).

**Export as OpenAPI.** Right-click a collection › *Export as OpenAPI 3.0* (or **Export as OpenAPI** on its *API
spec* tab) writes a YAML spec of its HTTP requests:

- each request is an operation: the path from its URL (`:id` and `{{id}}` become `{id}`), its query parameters,
  headers and body with their values as examples and a schema worked out from them;
- saved examples become the documented responses, with their status, headers and bodies (several examples of
  one status become named examples);
- folders become tags, the collection's auth a security scheme (requests with their own auth, or none, say so),
  and the `baseUrl` variable the server;
- when the collection has an API spec (imported from OpenAPI, or attached), the responses keep that spec's
  schemas, descriptions and components, so an imported spec survives the round trip.

From the command line: `dispatch openapi "My API" -o openapi.yaml` (a `.json` name writes JSON; without `-o`
the spec goes to the screen), also for a collection file.

## 14. Work with your team (sync)

Dispatch keeps everything on your computer. If your company runs a **Dispatch sync server**, you can share
workspaces with colleagues or between your own computers. Nothing is shared until you link a workspace, and you
choose who sees it.

The status bar always tells you where you stand: *Local only*, *Synced*, *N changes not synced*, *Syncing…*,
*N sync conflicts*, *Sync failed* or *Signed out*. Click it to open the Sync window.

![Sync window of a workspace that is not linked yet](images/26-sync-local-only.png)

### Connect

1. Click **Connect to a sync server** and enter the address your administrator gave you (it may already be filled
   in), then **Check**.
2. **Sign in** with your user name and password. On a brand-new server, the first person creates the first
   account instead: it becomes the owner of the organization.

![Connecting to a new sync server: creating the first account](images/27-sync-setup.png)

Your password is not stored; the computer keeps an encrypted session token. Dispatch warns you if the address
uses plain `http://` over the network.

### Share a workspace

1. In the workspace you want to share, open the Sync window and click **Link workspace**. It becomes a workspace
   on the server that **only you** can see.

![A linked workspace: shared, synced, with automatic sync and secret sharing options](images/28-sync-linked.png)

2. Open **Sharing** and give access to a person, a team or the whole organization: **Can view** (read only),
   **Can edit**, or **Admin** (can also share).

![Sharing the workspace with a team](images/29-sync-sharing.png)

3. Colleagues open it from **This workspace › Open a workspace from the server**. It appears as a new workspace on
   their computer.
4. **Add people to each collection** (next section). A collection you create is only for you until you do: sharing
   the workspace alone does not give anyone its collections.

### Who can use each collection (roles)

Every collection in a shared workspace has its own members. **A new collection is closed:** only you (its admin) and
the workspace admins have it. Colleagues who were not added do not receive it at all: it is not on their computer,
so they cannot open, send, run or change it. Open the collection and choose the **Access** tab:

![The Access tab of a collection: only added people, with the Payments team as Editors](images/34-collection-access.png)

| Role | Can |
| --- | --- |
| **Viewer** | Read the requests. Cannot send them, run the collection or change anything. |
| **Tester** | Also send its requests and run it (runner, monitors). Cannot change it. |
| **Editor** | Also change requests, folders, scripts, variables and settings. |
| **Admin** | Also delete the collection and decide who has access. |

- **Add** a person, a team or everyone in the organization, with a role. They receive the collection at their next
  sync. Changing a role or removing someone also takes effect at their next sync; **a removed person's copy is
  deleted from their computer**, and its open tabs close.
- **Only people added below / Everyone in this workspace:** an *open* collection is for everyone who has the
  workspace: workspace editors can edit it, workspace viewers can send and run it (Tester). People you add can get
  more.
- Collections that existed before your company upgraded to this version stay open, so nobody lost access.
- The sidebar marks collections that are only for their members with a lock, and shows your role when it limits
  you. Someone added to a collection of a workspace they are not in still gets the workspace, with only that
  collection in it.

What a Viewer sees: the request is readable, **Send** and **Save** are disabled, and a banner says why:

![A request seen by a Viewer: Send and Save disabled](images/35-collection-viewer.png)

**Credentials:** keep a collection's tokens and keys in the collection itself (its Authorization tab or its
variables) rather than in a shared environment. Environments are shared with the whole workspace; a collection's
own settings only reach its members.

### Forks and change requests

To change a collection you can't edit, or to work on a bigger change before it goes live, **fork** it:
right-click the collection › **Fork…**, give the fork a name and pick a workspace (one of your own keeps it
private). The fork is your copy: change, send and run it freely.

When it's ready, open the fork's **Change requests** tab: it shows where the fork came from, how many changes it
has, and how many the original had since. **Propose changes…** asks for a title and a description, lists your
changes, and sends a *change request* to the original. Proposing again later updates the open request.
**Update from *original*…** brings the original's changes into your fork; your own changes stay.

On the original, the sidebar shows the number of open change requests, and its **Change requests** tab lists them.
A change request shows every change (added, removed, changed with the parts that changed, moved), each with a
side-by-side diff, and comments.

- **Merge** (Editors and Admins of the collection) brings the changes in, item by item, against the version the
  fork started from: **changes made to the collection meanwhile are kept**. A request changed on both sides in
  different places (say, its body in the fork and a header in the collection) gets both.
- When both sides changed the same part, or one side removed what the other changed, the item is marked, and you
  choose for each one: keep the collection's version or take the proposed one.
- **Decline** closes the request (Editors, or its author to withdraw it); it can be reopened. Its author can
  delete a closed one.

In a shared workspace, change requests sync like the collection and are seen by everyone who can see the
collection: Viewers and Testers can propose changes and comment, and only Editors merge. The sync server records
who proposed, commented on and merged each one.

### Day to day

- Press **Sync now**, or turn on **Sync automatically** (a few seconds after you change something, and every 30
  seconds).
- Changes to different requests, or to different parts of one request, are combined automatically.
- If you and a colleague changed the **same thing**, nothing is overwritten. The status bar shows a conflict; open
  it, **Compare** the two versions, and choose **Keep mine**, **Keep theirs** or **Keep both** (yours is added as
  a copy):

![A conflict: the same URL changed on both computers, compared side by side](images/31-sync-conflict.png)

- **History** in the Sync window shows every change on the server: who, when, from which computer.

### What is shared, and what is not

Shared: the collections each person was added to, and the workspace's environments and globals (variables'
**initial** values). Never shared: secret values (each
person keeps their own), current values, OAuth tokens, history, saved responses, cookies, the vault. If your team
wants to share secret values, turn on **Share secret values** for the workspace and agree on a passphrase: values
are then encrypted on your computer and the server cannot read them. Teammates enter the same passphrase.

Admins manage members and teams in the **Organization** tab:

![The Organization tab](images/30-sync-organization.png)

## 15. Settings

Open with **Ctrl+,**, the gear menu or **File › Settings**. If your company provides defaults (proxy, certificate,
timeouts), a note at the top says so; what you change is kept for you.

![Settings: General](images/21-settings-general.png)

| Tab | What you can set |
| --- | --- |
| **General** | Theme, request timeout, maximum response size, SSL verification, redirects, the no-cache and User-Agent headers, whether scripts may persist variables or use the vault, history on/off |
| **Proxy** | An HTTP/HTTPS proxy with optional user name and password, and hosts that bypass it (`*.corp.example` allowed) |
| **Certificates** | A CA certificate to trust (for company or self-signed certificates), and client certificates per host (PEM certificate + key, or PFX + passphrase) for mutual TLS |
| **Data** | Where your data is, backups (create, restore), export of the whole workspace |

![Settings: Proxy](images/22-settings-proxy.png)

![Settings: Certificates](images/23-settings-certificates.png)

## 16. The app menu and keyboard shortcuts

The **☰** menu at the top left (or **Alt**) has everything in one place:

![The app menu: File](images/19-app-menu.png)

![The app menu: View, with zoom and full screen](images/20-app-menu-view.png)

| Keys | Action |
| --- | --- |
| Ctrl+Enter | Send (also from inside the body and script editors) |
| Ctrl+S | Save |
| Ctrl+T / Ctrl+W | New tab / close tab |
| Ctrl+Shift+T | Reopen the last closed tab |
| Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+1…9 | Switch tabs |
| Ctrl+L | Focus the URL bar |
| Ctrl+K | Search everything |
| Ctrl+F | Find in the response |
| Ctrl+O | Import |
| Ctrl+, | Settings |
| Ctrl+\\ | Show/hide the sidebar |
| Ctrl+\` | Console |
| Ctrl+Shift+C | Copy the request as cURL |
| Ctrl+= / Ctrl+- / Ctrl+0 | Zoom in / out / actual size |
| Ctrl+/ | List of all shortcuts |
| Alt | Open the app menu |
| Ctrl+Q | Quit (desktop app) |

On macOS use ⌘ instead of Ctrl.

## 17. Your data, backups and privacy

- Everything is stored in one database on your computer (**Help › Open data folder**). Secrets, history, saved
  responses and run results are encrypted; on Windows the key is protected by your Windows account.
- A backup is made automatically once a day (the last 5 are kept), before every upgrade and before a restore.
  Restore one from **Settings › Data**:

![Settings: Data, with backups](images/24-settings-data.png)

- Unsaved changes survive closing the window and restarting: they come back as drafts.
- **Moving to a new computer:** export your workspaces with *Include secrets* (Settings › Data or File ›
  Workspaces and export) and import them there, or use a sync server. Copying the data folder alone is not enough
  on Windows: the secrets are tied to your Windows account.
- Dispatch contacts nothing on its own: no telemetry, no update checks, no cloud. Only the requests you send, and
  the sync server if you connect to one.

## 18. Troubleshooting

| You see | What to do |
| --- | --- |
| *Connection refused* | Nothing is listening at that host and port: is the service running, is the port right? |
| *Host not found* | A typo, a VPN you are not connected to, or a variable that resolves to the wrong value (hover it). |
| *SSL error* | A company or self-signed certificate: add the CA in **Settings › Certificates** (ask IT for the file), or, for a quick test only, turn off SSL verification in the request's Settings. |
| *Unresolved variable* | Select the environment that defines it, or add it (hover the red variable to add it in place). |
| *Request timed out* | Raise the timeout in the request's Settings or in Settings › General. |
| Requests work in the browser but not here | You may need the company proxy: Settings › Proxy. |
| *Dispatch is not responding* | The app was closed or crashed. Start it again and reload the window (Ctrl+R). |
| *Session expired* | Dispatch was restarted: open it again from its window or start menu entry. |
| Sync says *Signed out* | Your session ended (for example after a password change): sign in again in the Sync window. |
| Something else | **Help › About** shows the version and the data and log folders; **Copy details** gives your administrator what they need. |

![Help › About, with Copy details](images/25-about.png)

**About this guide:** the screenshots come from `scripts/docs-screenshots.mjs`. After customizing or upgrading
Dispatch, run it again to refresh them (see [CUSTOMIZING.md](CUSTOMIZING.md)).
