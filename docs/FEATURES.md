# Feature tour

A quick look at what Portside does, with a screenshot of each. Every section links to the full explanation in the
[user guide](USER-GUIDE.md). New here? Start with [Getting started](GETTING-STARTED.md).

## Requests and responses

Params that stay in sync with the URL, every body type (JSON, XML, form data, files, GraphQL), and a dozen auth
methods (Basic, Bearer, API key, JWT, Digest, OAuth 1 and 2, AWS Signature, Hawk, NTLM, Akamai, ASAP), inherited from
folders and collections. Hover any `{{variable}}` to see its value and edit it in place.

- Requests are sent by Portside's own local server, not the browser, so there are no CORS errors.
- The response shows pretty JSON, headers, cookies, test results and a timeline (DNS, TCP, TLS, first byte).
- Search big responses, or filter them with JSONPath. Compare a response with an older one, side by side.
- Code snippets in 15 languages; paste a cURL command into the URL bar to import it.

![A request and its JSON response](images/03-request-response.png)

More: [user guide §3](USER-GUIDE.md#3-send-your-first-request), [§6 Authorization](USER-GUIDE.md#6-authorization), [§9 Read the response](USER-GUIDE.md#9-read-the-response).

## Scripts and tests

Pre-request and test scripts use the same `pm` API as Postman: `pm.test`, `pm.expect`, `pm.sendRequest`,
`pm.environment`, visualizers and more. lodash, crypto-js, chai and ajv are built in. Errors point at the script and
the line, and scripts run in a separate sandboxed process that can't write your files or start programs.

![Test results, all passing](images/04-test-results.png)

More: [user guide §8](USER-GUIDE.md#8-scripts-and-tests) and the [pro course, lessons 5 and 6](PRO-COURSE.md#5-scripts-automate-the-boring-parts).

## Collection runner and the command line

Run a whole collection or one folder, with an environment, iterations and a CSV or JSON data file, and watch the
results stream in. The same run works in CI:

```bash
npx portside run payments.postman_collection.json -e staging.json --reporter-json results.json
```

![The collection runner](images/14-runner.png)

More: [user guide §10](USER-GUIDE.md#10-run-a-whole-collection).

## Mock servers and monitors

Save an example response, and Portside serves it from a local mock URL, matched by method and path, so the frontend
can start before the API exists. Monitors run a collection on a schedule and chart response times.

![A mock server](images/16-mock-server.png)

More: [user guide §11](USER-GUIDE.md#11-mock-servers).

## WebSocket, Socket.IO, MQTT and gRPC

Connection requests live next to your HTTP requests, in the same collections.

- **gRPC:** services from server reflection or `.proto` files, messages as JSON, unary and streaming calls, metadata and deadlines.
- **Socket.IO:** v2 to v4, namespaces, auth payloads, events with acknowledgements.
- **MQTT:** 3.1.1 over TCP, TLS or WebSocket, QoS 0 to 2, retained messages, wildcard subscriptions, a last will.
- **WebSocket:** headers, subprotocols, saved messages, text, JSON or binary.

![A gRPC streaming call](images/grpc.png)

More: [user guide, WebSocket, Socket.IO, MQTT and gRPC](USER-GUIDE.md#websocket-socketio-mqtt-and-grpc).

## OpenAPI

Import an OpenAPI 3 or Swagger 2 spec and every operation becomes a request, with tags as folders. Responses are then
checked against the spec (contract tests) in the app, the runner and the CLI. When a newer version of the spec ships,
you see exactly what will change before anything does, and your own edits stay. Any collection, even one built by
hand, can be exported back to OpenAPI 3.

![Updating a collection from a newer spec](images/openapi-update.png)

More: [user guide, contract tests](USER-GUIDE.md#check-responses-against-your-api-spec-contract-tests) and [§13 Import and export](USER-GUIDE.md#13-import-and-export).

## Teams, on your own server

Portside works on its own. To share, run the small sync server yourself, on a laptop, a VM or with Docker, and
invite your team: organizations, teams, private-by-default workspaces and roles per workspace and collection.

- **Forks and change requests:** fork a collection, change it, propose the change. Reviewers see a side-by-side diff, comment and merge, item by item.
- **Secrets stay yours:** secret values never leave your computer, unless you turn on end-to-end encrypted sharing with a passphrase.

```bash
docker run -d --name portside-sync -p 4800:4800 \
  -e SYNC_SETUP_TOKEN=choose-a-secret \
  -v portside-sync:/data ghcr.io/owujib/portside-sync:latest
```

Pick your own setup token: you need it to create the first account.

![A change request ready to merge](images/change-request.png)

More: [user guide §14](USER-GUIDE.md#14-work-with-your-team-sync) and the [self-hosting guide](SELF-HOSTING.md).

## Private by design

API clients see your tokens, your customers' data and your unreleased endpoints. Portside keeps all of it on your computer.

| | |
| --- | --- |
| **No account** | Open it and start. There's no sign-in, ever. |
| **No telemetry** | Nothing is sent anywhere except the requests you make. |
| **One file** | Everything lives in one SQLite database you can back up or move. |
| **Encrypted secrets** | Secrets, tokens, history and responses are encrypted with AES-256-GCM. |
| **Daily backups** | Automatic backups, restored from Settings › Data. |
| **Export anytime** | Postman v2.1, OpenAPI 3, or a full workspace backup. |
| **Works offline** | Test local and internal APIs with no internet at all. |
| **Open source** | MIT licensed: read every line that touches your data. |

More: [user guide §17](USER-GUIDE.md#17-your-data-backups-and-privacy).

## And the rest

Environments with initial and current values · a `{{vault:key}}` vault · history by day · Ctrl+K search ·
generated docs for collections · HTTP proxies, custom CAs and client certificates · a cookie manager ·
light and dark themes · keyboard shortcuts for everything · your own name, colors and company-wide defaults
([Customizing](CUSTOMIZING.md)).

![Portside in the light theme](images/03-request-response-light.png)

## Watch it

Two narrated videos, recorded from the real app:

- [Part 1: the pro course](video/portside-pro-course.webm): requests, variables, auth, scripts, the runner, mocks and sync.
- [Part 2: what's new](video/portside-whats-new.webm): OpenAPI, Socket.IO, MQTT, gRPC, forks and change requests.
