# Portside Pro Course

A hands-on course that takes you from your first request to working like a pro: organizing APIs, variables and
environments, authentication, scripts, automated testing, mock servers, debugging, teamwork and speed.

**How it works.** Each lesson explains an idea, shows how to do it, and ends with an exercise and pro tips. You
practise on a ready-made collection, **Portside Pro Course**, whose requests all go to Portside's built-in `/echo`
endpoint. `/echo` answers with exactly what it received, so you always see what Portside really sent, and
everything works offline. Every script in this course is in that collection and is run by Portside's automated
tests, so all of it works as written.

> 🎬 **Prefer to watch first?** [The Pro Course video](video/portside-pro-course.webm) walks through the main
> lessons in about six minutes, with captions. It plays in any modern browser (drag the file into a tab).
> [Part 2, what's new](video/portside-whats-new.webm) shows the features added since: OpenAPI specs that stay in
> sync, export to OpenAPI, Socket.IO, MQTT and gRPC, and forks with change requests.

**Lessons**

0. [Set up the course](#0-set-up-the-course) (5 min)
1. [How Portside thinks](#1-how-portside-thinks) (5 min)
2. [Requests, fast](#2-requests-fast) (10 min)
3. [Variables and environments](#3-variables-and-environments) (15 min)
4. [Authentication done right](#4-authentication-done-right) (15 min)
5. [Scripts: automate the boring parts](#5-scripts-automate-the-boring-parts) (20 min)
6. [Testing like a pro](#6-testing-like-a-pro) (25 min)
7. [Mock servers: work before the API exists](#7-mock-servers-work-before-the-api-exists) (10 min)
8. [Debugging: find out what really happened](#8-debugging-find-out-what-really-happened) (10 min)
9. [Working as a team](#9-working-as-a-team) (10 min)
10. [Speed: work without the mouse](#10-speed-work-without-the-mouse) (5 min)
11. [The pro checklist](#11-the-pro-checklist)

[Appendix A: `pm` cheat sheet](#appendix-a-pm-cheat-sheet) · [Appendix B: recipes](#appendix-b-recipes)

---

## 0. Set up the course

You need Portside running (the desktop app, or `npm run launch` in the source folder; see the
[user guide](USER-GUIDE.md#1-install-and-start)).

1. **Import the course.** Press **Ctrl+O**, choose **File**, and select these two files from the `examples` folder
   of Portside:
   - `pro-course.postman_collection.json` → the **Portside Pro Course** collection
   - `pro-course.postman_environment.json` → the **Pro Course (local)** environment
2. **Select the environment** in the selector at the top right: *Pro Course (local)*.
3. **Point it at your Portside.** The environment's `baseUrl` is `http://localhost:4000`, which is right when you
   run Portside from source. In the desktop app, Portside uses another port: open **Help › About**, press
   **Copy** next to *Address* (for example `http://127.0.0.1:53111`), and paste it as the **current value** of
   `baseUrl` in the environment (Environments › *Pro Course (local)*, then **Save**). (Any other API you can reach works too, but the exercises expect `/echo`.)
4. **Check it.** Open *01 Basics › Get users (query params)* and press **Ctrl+Enter**. You should see `200 OK`
   and **Test Results 4/4**.

![The course collection: a request, its response and its tests](images/03-request-response.png)

## 1. How Portside thinks

Five ideas explain almost everything:

| Idea | What it means for you |
| --- | --- |
| **Workspace** | A self-contained world: its own collections, environments, globals and history. Use one per product or team. |
| **Collection** | A folder tree of saved requests, plus things every request in it shares: **variables**, **authorization**, **scripts** and **documentation**. Settings flow down: collection → folder → request. |
| **Environment** | A named set of variables for one place your API runs (Local, Staging, Production). Switching it switches every request at once. |
| **Variables** | `{{name}}` anywhere. Each value comes from the closest scope: *local (script) › data file › environment › collection › globals*. |
| **Draft vs saved** | Editing a request changes a draft (a dot on the tab). **Ctrl+S** saves it into the collection. Drafts survive restarts, so you never lose work, but only saved requests are shared, run or exported. |

Requests are sent by Portside's own engine on your computer, not by a browser: there are no CORS limits, and
proxies, certificates and cookies behave like any HTTP client.

## 2. Requests, fast

**The URL bar does more than it looks.**

- Type a URL with a query (`/users?page=2`): the **Params** tab fills in, and editing the table edits the URL.
- `:name` in a path (`/users/:id`) becomes a **path variable** with its own table.
- **Paste a whole `curl` command** into the URL bar: method, headers, auth and body are imported. (Copy one from
  your browser's network tab with *Copy as cURL*.)
- Type any method, even custom ones like `PURGE`.
- Problems are flagged *before* sending: an empty URL, an undefined variable, a space, an invalid header name, JSON
  that does not parse.

**Bodies.** *raw* JSON for most APIs (press **Beautify**), *form-data* for file uploads (several files per key
work), *x-www-form-urlencoded* for classic forms, *binary* to send a file as is, *GraphQL* with schema fetching.

**Reading the response.** Status, time and size sit at the top right; hover them for a breakdown. *Pretty* is
foldable and searchable (**Ctrl+F**); the filter icon takes a JSONPath (`$.data[*].id`) to cut a big payload down
to what you need. *Headers*, *Cookies*, *Test Results* and *Timeline* (DNS, connect, TLS, time to first byte,
download, every redirect) are one click away.

> **Exercise 2.** Run *01 Basics › Get users*. In the response, find the `x-request-id` header **you** sent
> (it was added by a collection script, lesson 5). Then open *Create user (JSON body)*, change `role` to
> `"engineer"` and send: the echo shows your change. Finally, paste this into the URL bar of a new tab and send it:
>
> ```
> curl -X POST "{{baseUrl}}/echo/hello?lang=en" -H "X-Team: payments" -d '{"hi":true}'
> ```

> **Pro tips**
> - **Ctrl+Enter** sends from anywhere, even from inside the body editor.
> - The `</>` button shows the request as code (cURL, PowerShell, Python, JavaScript, Go, Java, C#…), with variables
>   filled in. **Ctrl+Shift+C** copies it as cURL: the fastest way to hand a bug to a backend developer.
> - The clock icon in the response keeps the last 10 responses of each request: compare two side by side to see
>   what changed.

## 3. Variables and environments

**The rule: never type a host, a token or an id twice.** Put it in a variable.

| Put it in… | When | Example |
| --- | --- | --- |
| **Environment** | It changes per place the API runs | `baseUrl`, `apiKey`, test user names |
| **Collection variable** | It belongs to this API, the same everywhere | `apiVersion`, a resource id that requests pass to each other |
| **Globals** | Rarely: shared by every collection in the workspace | your own name, a debug flag |
| **Data file** | It changes per iteration of a run | test users, inputs and expected results (lesson 6) |
| **Vault** (`{{vault:name}}`) | A personal secret that should never be in a workspace | your own production token |

**Initial vs current value.** Every variable has two values. The **initial** value is the shared one (exported,
synced to your team). The **current** value is yours, on this computer, and is what requests use. Scripts change
current values. In the environment table, a changed current value is marked, with buttons to make it the initial
value (*persist*) or go back (*reset*).

**Secret type.** Mark keys and passwords as *secret*: masked on screen, encrypted on disk, never exported or synced
unless you explicitly ask.

![An environment: a secret masked, a value set by a script marked as modified](images/12-environment.png)

**Dynamic variables** generate a fresh value on every send: `{{$guid}}`, `{{$timestamp}}`, `{{$isoTimestamp}}`,
`{{$randomInt}}`, `{{$randomEmail}}`, `{{$randomFullName}}` and about 50 more (type `{{$` to list them).

**See where a value comes from.** Hover any `{{variable}}`: its value and scope appear, and you can edit it in place.
The eye button next to the environment selector shows every active value at once.

![Environment quick look](images/13-environment-quick-look.png)

> **Exercise 3.** Run *02 Variables › Dynamic variables* twice: the `id` and `createdAt` change every time. Then run
> *Where values come from*. Now open the **Pro Course (local)** environment, add a variable `courseName` with the
> value `My course`, and run it again: the test *collection value* fails, because the environment now overrides
> the collection variable (environment beats collection). Delete it again.

> **Pro tips**
> - Make one environment per target with the **same variable names** (`baseUrl`, `apiKey`…). Switching
>   environments then switches everything, and no request ever mentions a host.
> - Keep a **Production** environment with an empty secret `apiKey` and fill in its current value only when you
>   need it: nothing sensitive is ever saved or shared by accident.
> - Red `{{variables}}` are undefined. Hover one to add it to the environment, collection or globals on the spot.

## 4. Authentication done right

**Set auth once, at the top.** Put it on the collection (or a folder), and leave requests on *Inherit auth from
parent*. A request tells you where its auth comes from. Change the token in one place and every request follows.

![A request inheriting Bearer from its collection](images/09-auth-inherited.png)

| API uses… | Choose | Tip |
| --- | --- | --- |
| A token in `Authorization: Bearer …` | **Bearer Token** with `{{token}}` | Fill `token` from a login request (below) |
| A key in a header or query | **API Key** | Header name and value, or `?api_key=` |
| User name and password | **Basic** (or **Digest** if the server asks) | Values from secret variables |
| OAuth 2.0 | **OAuth 2.0** | *Get New Access Token*, then *Auto-refresh*: an expired token is renewed before sending |
| AWS (API Gateway, S3…) | **AWS Signature** | Access key, secret, region, service |
| Windows / corporate | **NTLM** | Domain, user, password |
| Also | JWT bearer (signs the JWT for you), OAuth 1.0, Hawk, Akamai EdgeGrid, ASAP | |

**The login pattern** (in *03 Auth and chaining*): the *Log in* request has no auth; its test reads the token from
the response and stores it:

```js
// Log in › Scripts › Post-response
pm.test('logged in', () => pm.response.to.have.status(200));
const token = pm.response.json().access_token; // the course derives one, /echo cannot issue tokens
pm.collectionVariables.set('token', token);
```

The folder's authorization is **Bearer `{{token}}`**, so every other request in it is signed automatically.

> **Exercise 4.** Run *Who am I (inherits Bearer)* first: its test fails (no token yet). Run *Log in*, then *Who am
> I* again: it passes, and the echoed `authorization` header shows the token. Open the folder's Authorization tab
> to see where it comes from.

> **Pro tips**
> - Store tokens in **collection variables** or the environment's **current** values, never in a request.
> - With a sync server, keep credentials in the collection (its auth or variables), not in a shared environment:
>   only the collection's members receive them (lesson 9).
> - Use **Settings › Certificates** for mutual TLS (client certificates per host) and for your company's CA instead
>   of turning SSL verification off.

## 5. Scripts: automate the boring parts

Scripts are JavaScript with Postman's `pm` API. **Pre-request** scripts run before sending; **post-response**
scripts after. Collection and folder scripts run for every request inside, before the request's own. Insert common
code from the **Snippets** list; press **Ctrl+Space** for `pm.*` autocomplete; `console.log` goes to the
**Console** (status bar).

![A post-response script and its test results](images/11-scripts.png)

**Add something to every request** (the course collection's own pre-request script):

```js
pm.request.headers.upsert({ key: 'X-Request-Id', value: pm.variables.replaceIn('{{$guid}}') });
```

**Sign a request** (*03 › Signed webhook (HMAC)*, pre-request):

```js
const timestamp = Math.floor(Date.now() / 1000).toString();
const signature = CryptoJS.HmacSHA256(timestamp + '.' + pm.request.body.raw, pm.environment.get('webhookSecret')).toString(CryptoJS.enc.Hex);
pm.variables.set('timestamp', timestamp);   // used as {{timestamp}} in a header
pm.variables.set('signature', signature);   // and {{signature}}
```

`pm.variables.set` creates a **local** variable that lives only for this send: perfect for computed values.

**Fetch something first** without a separate request (*04 › Config via pm.sendRequest*):

```js
const res = await pm.sendRequest({ url: pm.environment.get('baseUrl') + '/echo/config?region=eu-west', method: 'GET' });
pm.variables.set('region', res.json().query.region);
```

**Chain requests:** one request's test stores an id (`pm.collectionVariables.set('orderId', pm.response.json().id)`),
the next uses `{{orderId}}` in its URL.

**When a script breaks**, the request is not sent and Portside tells you where: *Pre-request script · Signed
webhook · line 3*, with a link that opens the script at that line. Scripts run in a separate, locked-down process
(no access to your files) and are stopped if they never end.

Libraries you can `require`: `lodash`, `crypto-js` (also `CryptoJS`), `chai`, `ajv`, `uuid`, `xml2js`; plus `atob`,
`btoa`, `setTimeout` and top-level `await`.

> **Exercise 5.** Open *Signed webhook (HMAC)*, send it, and compare the echoed `x-signature` with what the test
> recomputes (it passes). Change `webhookSecret` in the environment and send again: still passes, because both
> sides use the new secret. Now break the pre-request script (delete a `)`) and send: read the error and click
> **Open script**.

> **Pro tips**
> - Put cross-cutting code (request ids, signing, timing checks) in the **collection** script, not in every request.
> - Prefer `pm.variables.set` for values computed per send, `pm.collectionVariables.set` for values passed between
>   requests, and `pm.environment.set` only for things that belong to the environment.
> - `console.log` objects freely: the Console shows them expandable, next to each request's details.

## 6. Testing like a pro

**A test is one `pm.test` with a name that says what should be true.** Write tests that a teammate can read in the
results without opening the script.

```js
pm.test('status is 200', () => pm.response.to.have.status(200));
pm.test('returns the created user', () => pm.expect(pm.response.json().email).to.eql(pm.variables.get('email')));
pm.test('fast enough', () => pm.expect(pm.response.responseTime).to.be.below(500));
```

**Check the contract, not just one field** (*04 › Contract (JSON schema)*):

```js
pm.test('matches the contract', () => pm.response.to.have.jsonSchema({
  type: 'object',
  required: ['sku', 'price'],
  properties: { sku: { type: 'string', pattern: '^SKU-' }, price: { type: 'number', minimum: 0 } },
}));
```

**Test the unhappy paths too:** 4xx for bad input, 401 without a token, 404 for unknown ids, and
`pm.expect(pm.response.code).to.be.oneOf([500, 502, 503, 504])` style checks for outages.

### Run a whole collection

Open a collection or folder and press **Run** (or right-click › *Run collection*). Choose the environment, the
requests and their order, iterations, a delay between requests, and whether variable changes are kept.

![The runner: 6 requests, 7 tests passed](images/14-runner.png)

**Data-driven runs.** Add a **data file** (CSV or JSON): one iteration per row, and each column becomes a variable
for that iteration (`{{email}}`, `pm.iterationData.get('expectedStatus')`). The course data file
`examples/pro-course-data.csv`:

```csv
name,email,expectedStatus
Ada Lovelace,ada@example.com,201
Alan Turing,alan@example.com,201
No Email,,422
```

**Flow control.** `pm.execution.setNextRequest('Name')` jumps to another request (or repeats one: *04 › Poll until
ready* retries until a job is done); `pm.execution.skipRequest()` in a pre-request script skips the current one.
These work in the runner.

Every run is kept in the collection's **Runs** tab; **Export results** saves a JSON report.

**Monitors** run a collection on a schedule while Portside is running, with a history and response-time chart:
a cheap uptime and regression check for staging.

### In CI: the command line

The same collections run in a pipeline, and the run fails (exit code 1) when any request or test fails:

```bash
node bin/cli.js run tests/payments.postman_collection.json \
  -e tests/staging.postman_environment.json \
  -d tests/users.csv \
  --env-var apiKey="$STAGING_API_KEY" \
  --reporter-json results.json
```

A GitHub Actions job (your API tests, with Portside checked out next to them):

```yaml
- uses: actions/checkout@v4
- uses: actions/checkout@v4
  with: { repository: your-org/portside, path: portside }
- uses: actions/setup-node@v4
  with: { node-version: 24 }
- run: npm ci --omit=dev
  working-directory: portside
- run: node portside/bin/cli.js run tests/payments.postman_collection.json -e tests/staging.postman_environment.json --env-var apiKey="${{ secrets.STAGING_API_KEY }}" --reporter-json results.json
```

Export collections and environments from Portside (right-click › *Export*) into your repository, and pass secrets
with `--env-var` from your CI's secret store, never in the files.

> **Exercise 6.** Right-click **04 Testing** › *Run folder*, pick the course environment, select
> `pro-course-data.csv` as the data file, and run. Watch *Data-driven signup* run once per row (the third row
> expects 422), *Poll until ready* repeat itself three times, and every test pass. Then, in a terminal in the
> Portside folder, run the whole course from the command line:
>
> ```bash
> node bin/cli.js run examples/pro-course.postman_collection.json -e examples/pro-course.postman_environment.json -d examples/pro-course-data.csv
> ```

> **Pro tips**
> - Put **one assertion per idea** in its own `pm.test`: the results then say exactly what broke.
> - Add a **collection-level test** for things that must always hold (response time, no 5xx, a JSON
>   content type): every request checks it for free.
> - Keep happy-path and error-case requests in separate folders, so you can run "smoke tests" (happy paths) on every
>   deploy and the full suite nightly.

## 7. Mock servers: work before the API exists

A mock server answers with a collection's **saved examples**, so front-end work, demos and tests can start before
the real API is ready, or when it is down.

1. On a request, send it once and choose **Save › Save response as example** (or create an example by hand: name,
   status, headers, body). Add as many as you like per request: *200 found*, *404 not found*, *422 invalid*.
2. Right-click the collection › **Create mock server**. It gets a URL like
   `http://localhost:4000/mock/<id>`.
3. Point your `baseUrl` (or your app) at the mock URL. Requests are matched by method and path; `:id` segments
   match anything.
4. Pick a specific answer with the header `x-mock-response-code: 404` or `x-mock-response-name: Not found`, and
   add a delay to test loading states.

![A mock server and the endpoints it serves](images/16-mock-server.png)

> **Exercise 7.** Send *01 Basics › Create user*, save the response as an example named *Created*, then create a mock
> server from the course collection. Make a new request `POST <mock URL>/echo/users`: you get your saved example
> back, without touching `/echo`.

> **Pro tips**
> - Design first: write the examples (contract) before the backend exists, mock them, and build the front end
>   against the mock.
> - Keep examples for the error cases your UI must handle; `x-mock-response-code` lets you show each one on demand.

## 8. Debugging: find out what really happened

| Question | Where to look |
| --- | --- |
| What exactly was sent? | **Console** (status bar, **Ctrl+\`**): every request with its final URL, headers and body after variables, scripts and auth |
| Why is it slow? | Response **Timeline**: DNS, TCP, TLS, time to first byte, download, each redirect |
| Did a script run? What did it compute? | **Console** (`console.log` output, script errors with lines) |
| Which variable value was used? | Hover the `{{variable}}`, or the environment quick look |
| What changed since yesterday? | The response history (clock icon): compare two responses |
| Cookies? | **Cookies** in the status bar: view, add, delete per domain |
| Works in the browser, not here? | Proxy (**Settings › Proxy**) or a company certificate (**Settings › Certificates**) |
| A clean reproduction for someone else | **Ctrl+Shift+C** (copy as cURL) or the `</>` snippet |

When a request cannot be sent, Portside says why (connection refused, host not found, timeout, certificate problem,
script error) and what to try, with **Retry**.

> **Exercise 8.** Run *05 Debugging › Visualize as a table*: open the **Visualize** tab of the response (a table
> built by the script with `pm.visualizer.set`) and the **Console** (the logged rows). Then run *04 › Server error
> is reported* and look at its Timeline.

## 9. Working as a team

With a **sync server** (your company runs it; see the [self-hosting guide](SELF-HOSTING.md)), workspaces are shared
and every collection has its own members.

- **Link** a workspace (status bar › *Local only* › Link workspace): it is private to you until you share it.
- **Share** it with people or teams (*Sharing*), then decide **per collection** who can use it (the collection's
  **Access** tab). New collections are only for you until you add people:

| Role | Can |
| --- | --- |
| Viewer | Read the requests |
| Tester | Also send them and run the collection |
| Editor | Also change it |
| Admin | Also delete it and decide who has access |

![A collection's Access tab](images/34-collection-access.png)

- **Sync** (or turn on automatic sync). Edits to different requests merge on their own; if two people change the
  same thing, you choose *Keep mine*, *Keep theirs* or *Keep both* after comparing them.
- **Secrets stay yours**: secret values, current values and OAuth tokens are never shared unless the team turns on
  end-to-end encrypted secret sharing with a passphrase.

> **Pro tips for teams**
> - One workspace per product, one collection per API, folders per resource (`Users`, `Orders`…) and a `00 Setup`
>   folder with the login request.
> - Agree on variable names (`baseUrl`, `apiKey`, `token`) so every environment fits every collection.
> - Write the collection's **Documentation** tab (Markdown): it becomes readable docs for the whole team.
> - Review changes in the Sync window's **History**: who changed what, from which computer.

## 10. Speed: work without the mouse

| Keys | Action |
| --- | --- |
| **Ctrl+Enter** | Send |
| **Ctrl+S** | Save |
| **Ctrl+T** / **Ctrl+W** / **Ctrl+Shift+T** | New tab / close / reopen the last closed tab |
| **Ctrl+Tab**, **Ctrl+1…9** | Switch tabs |
| **Ctrl+K** | Search everything: requests, folders, environments, variables, history |
| **Ctrl+L** | Jump to the URL bar |
| **Ctrl+F** | Find in the response |
| **Ctrl+Shift+C** | Copy as cURL |
| **Ctrl+\\** / **Ctrl+\`** | Sidebar / Console |
| **F2**, **Ctrl+D**, **Delete** | Rename, duplicate, delete the selected item in the sidebar |
| **Alt** | App menu (arrows and Enter) |
| **Ctrl+/** | All shortcuts |

![Search everything](images/18-search.png)

## 11. The pro checklist

- [ ] No host, token or id typed in a request: everything is a `{{variable}}`.
- [ ] One environment per target, all with the same variable names; secrets marked *secret*.
- [ ] Auth set once on the collection (or folder); requests inherit it.
- [ ] A login request that stores the token, and scripts that pass ids between requests.
- [ ] Cross-cutting scripts and checks at collection level.
- [ ] Each request has tests: status, contract (schema), the values that matter, the error cases.
- [ ] A data file for inputs that vary; the folder runs green in the runner.
- [ ] The collection runs green from the command line in CI, with secrets from the CI secret store.
- [ ] Saved examples for the main and error responses; a mock server for front-end work.
- [ ] Collection documentation written; team members added with the right roles.

---

## Appendix A: `pm` cheat sheet

```js
// variables (get / set / unset)
pm.variables.get('x');               // resolved through every scope
pm.variables.set('x', 1);            // local: this send only
pm.environment.set('x', 1);          // active environment (current value)
pm.collectionVariables.set('x', 1);
pm.globals.set('x', 1);
pm.iterationData.get('x');           // current data-file row
pm.variables.replaceIn('{{baseUrl}}/users/{{$guid}}');

// the request (pre-request scripts can change it)
pm.request.url.toString();
pm.request.headers.upsert({ key: 'X-Trace', value: '1' });
pm.request.headers.remove('X-Old');
pm.request.body.raw;

// the response (post-response scripts)
pm.response.code;  pm.response.status;  pm.response.responseTime;
pm.response.json();  pm.response.text();
pm.response.headers.get('Content-Type');

// tests and assertions (Chai)
pm.test('name', () => { /* throws = fails */ });
pm.expect(value).to.eql(other);  .to.include(x);  .to.be.above(1);  .to.be.oneOf([..]);  .to.match(/re/);
pm.response.to.have.status(201);
pm.response.to.have.header('Location');
pm.response.to.have.jsonSchema(schema);
pm.response.to.be.ok;   // 2xx

// requests from scripts, flow control, output
const res = await pm.sendRequest({ url, method: 'POST', header: { 'Content-Type': 'application/json' }, body: { mode: 'raw', raw: '{}' } });
pm.execution.setNextRequest('Request name');   // runner
pm.execution.skipRequest();                    // pre-request
pm.visualizer.set('<b>{{x}}</b>', { x: 1 });   // Handlebars template
console.log(anything);
```

## Appendix B: recipes

**Refresh a token automatically before it expires** (collection pre-request):

```js
const expires = Number(pm.collectionVariables.get('tokenExpires') || 0);
if (Date.now() > expires - 60000) {
  const res = await pm.sendRequest({
    url: pm.environment.get('baseUrl') + '/oauth/token',
    method: 'POST',
    header: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: { mode: 'urlencoded', urlencoded: [
      { key: 'grant_type', value: 'client_credentials' },
      { key: 'client_id', value: pm.environment.get('clientId') },
      { key: 'client_secret', value: pm.environment.get('clientSecret') },
    ] },
  });
  pm.collectionVariables.set('token', res.json().access_token);
  pm.collectionVariables.set('tokenExpires', Date.now() + res.json().expires_in * 1000);
}
```

(Or simply use the **OAuth 2.0** auth type with *Auto-refresh* on.)

**Fail fast in a run when login fails** (login request, post-response):

```js
if (pm.response.code !== 200) pm.execution.setNextRequest(null); // stop this iteration
```

**Generate test data** (pre-request):

```js
pm.variables.set('email', `qa+${Date.now()}@example.com`);
pm.variables.set('amount', _.random(100, 9999));   // lodash
```

**Check that a list is sorted** (post-response):

```js
const names = pm.response.json().data.map((u) => u.name);
pm.test('sorted by name', () => pm.expect(names).to.eql([...names].sort()));
```

**Pagination: follow `next` until the end** (post-response, in the runner):

```js
const next = pm.response.json().next;
if (next) { pm.collectionVariables.set('nextUrl', next); pm.execution.setNextRequest(pm.info.requestName); }
```

(Use `{{nextUrl}}` as that request's URL, with a first value set in the collection variables.)
