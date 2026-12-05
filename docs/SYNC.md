# Sync (optional, self-hosted)

Portside works fully without a server. Sync is an opt-in add-on: you run the small **Portside sync server**
(`sync-server/`) yourself, and link individual workspaces to it to share them with a team or between your
own computers. Nothing leaves a computer until a workspace is linked.

- [Running the server](#running-the-server)
- [Using it from Portside](#using-it-from-portside)
- [What is synced, and what never is](#what-is-synced-and-what-never-is)
- [Organizations, teams and permissions](#organizations-teams-and-permissions)
- [How syncing works](#how-syncing-works)
- [Security model](#security-model)
- [Protocol reference](#protocol-reference)

## Running the server

The server uses only Node.js (22.13+) and its built-in SQLite. It has no npm dependencies and shares no code
with the client, so it can be deployed (or replaced) on its own.

```sh
cd sync-server
node main.js                       # http://127.0.0.1:4800, data in ./sync-data
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `SYNC_PORT` | `4800` | Port |
| `SYNC_HOST` | `127.0.0.1` | Address to listen on. Use `0.0.0.0` to serve a network. |
| `SYNC_DATA` | `sync-data` | Folder for `sync.db` |
| `SYNC_SETUP_TOKEN` | (none) | When set, creating the first account requires this token. Set it whenever the server is reachable by others before you have set it up. |
| `SYNC_TLS_CERT`, `SYNC_TLS_KEY` | (none) | PEM files: serve HTTPS directly |
| `SYNC_LOG` | (off) | `1` logs each request (method, path, user; never bodies) |

With Docker:

```sh
cd sync-server
# edit SYNC_SETUP_TOKEN in docker-compose.yml first
docker compose up -d
```

The image runs as the unprivileged `node` user, keeps its data in the `/data` volume and has a health check
on `/v1/health`.

For anything beyond a trusted LAN, serve it over HTTPS: set `SYNC_TLS_CERT`/`SYNC_TLS_KEY` or put a reverse
proxy (Caddy, nginx, Traefik) in front. Portside warns before signing in over plain HTTP to a non-local
address.

**Backups:** stop the server (or use `sqlite3 sync.db ".backup copy.db"`) and copy `sync.db`. Every client also
keeps a full local copy of each linked workspace.

## Using it from Portside

Click **Sync** in the status bar (bottom right). The status bar always shows the state of the current
workspace: *Local only*, *Synced*, *N changes not synced*, *Syncing…*, *N sync conflicts*, *Sync failed* or
*Signed out*.

1. **Connect**: enter the server address and press *Check*. On a new server, create the first account (it
   becomes the owner of a new organization; enter the setup token if the server has one). Otherwise sign in.
   Your password is not stored: the computer keeps an encrypted session token.
2. **Link a workspace**: *This workspace › Link workspace* creates a **private** workspace on the server and
   sends this workspace's collections, environments and globals.
3. **Share it**: *Sharing* grants a user, a team or the whole organization the *viewer*, *editor* or *admin*
   role.
4. **Open a shared workspace on another computer**: *This workspace › Open a workspace from the server*
   creates a new local workspace linked to it.
5. **Sync**: *Sync now*, or turn on *Sync automatically* (off by default) to sync a few seconds after local
   changes settle and check the server every 30 seconds.

Other tabs: **History** (every change on the server with who made it and from which computer, plus this
computer's sync log), **Organization** (members, roles, teams; admins only can change them) and **Account**
(sign out, change password; changing it signs out every device).

*Unlink* stops syncing; the local data and the server copy are both kept.

## What is synced, and what never is

Synced: **collections** (folders, requests, scripts, examples, variables, auth settings), **environments** and
**globals** of linked workspaces.

Never synced:

| Data | Why |
| --- | --- |
| Secret values: auth credentials (passwords, tokens, keys, client secrets…) and variables of type *secret* | They are sent **empty**. Each person keeps their own. Only "Share secret values" (below) changes this, and then they are end-to-end encrypted. |
| OAuth 2.0 token lists | Personal, short-lived |
| *Current* values of variables | Like Postman: only *initial* values are shared, your current value stays local |
| History, saved responses, cookies, the vault, mock servers, monitors, UI state | Local to each computer |

Receiving a synced copy keeps this computer's secrets, modified current values and OAuth tokens.

**Share secret values** (per workspace, off by default): enter a passphrase and confirm. Secret values are
then encrypted on this computer with AES-256-GCM before they are sent, under a key derived with scrypt from
the passphrase and the workspace id. The server only stores ciphertext (`e2e:v1:…`) and never sees the
passphrase. Teammates who enter the same passphrase see the values; those who don't keep their own. An
empty local value never wipes a shared one, and a value encrypted with a different passphrase is left
untouched rather than overwritten.

## Organizations, teams and permissions

- **Organization roles**: *member* (can create their own workspaces), *admin* (manages members and teams),
  *owner* (also manages admins and owners; an organization always keeps at least one owner).
- **Workspace roles**: *viewer*, *editor*, *admin* (also sharing, rename, delete, and every collection in it).
  The workspace's owner is always admin. A person with no workspace role who was added to one of its collections
  is a *guest*: they get those collections, plus the workspace's environments and globals read only.
- **Collection roles** (each collection has its own members): *viewer* (read), *tester* (also send and run),
  *editor* (also change), *admin* (also delete and manage access). A collection is either **closed** (only its
  members, plus workspace admins) or **open** (everyone with the workspace: workspace editor → editor, workspace
  viewer → tester; collection grants can add more). **New collections are closed**, with their creator as admin.
  Collections that existed before the server was upgraded to 1.1 stay open.
- **Grants** give a role to a *user*, a *team* or the whole *organization*; the highest applicable role wins.
- **Private by default**: a workspace without grants is visible to its owner only. Organization admins and
  owners cannot see it either: the server answers 404, not 403, so its existence is not revealed.
- Removing someone from the organization removes their access everywhere in it at once. Collections they could
  only view or test are deleted from their computer at their next sync (with their open tabs); what they could
  edit stays on their computer.
- Self-hosted account model: admins add members, creating an account with a first password if needed.

## How syncing works

Each document (one collection, one environment, or the globals) has a revision number on the server. Each
client keeps, per linked workspace, a **base**: the last version it synced of every document, and a
**cursor**: the last change it has seen.

A sync is:

1. **Pull** every document changed since the cursor. For each one, compared with the local copy and the
   base:
   - unchanged locally → take the server version;
   - changed on both sides → **three-way merge**. Objects merge key by key; lists whose items have ids
     (requests and folders, variables, headers…) merge item by item, keeping both sides' additions and the
     other side's reordering. So two people editing different requests in one collection, or the same request's
     URL and headers, merge automatically;
   - the same part changed differently on both sides → a **conflict**. Nothing is overwritten. The document
     is not synced until someone chooses *Keep mine* (overwrite the server), *Keep theirs* (take the server's)
     or *Keep both* (take the server's, and add mine as a copy named "… (my copy)"). *Compare* shows both
     side by side.
2. **Push** local changes, each naming the revision it was based on. If someone pushed in between, the
   server refuses that document and returns its current version, which goes through step 1 again (up to three
   rounds). Only changes your roles allow are sent (workspace editor for environments and globals, collection
   editor for a collection, collection admin to delete one, workspace editor to add one); the rest stays on your
   computer and is listed in the Sync window. The server checks the same rules and answers `forbidden`.

Collections you may not see come back from the change feed as `{ hidden: true }` without a name or data. A client
that had a copy deletes it (you were removed); others ignore it. Changing who has access moves the affected
collections to the end of the feed, so every client re-reads them, gaining or losing them.

Deletes sync too, and also go through conflict detection (deleted on one side, edited on the other is a
conflict).

## Security model

- Passwords: scrypt with a per-user salt, at least 8 characters. Sign-in failures are throttled per
  username and address (after 5 failures, an exponentially growing lockout up to 15 minutes).
- Sessions: random bearer tokens (`dsy_…`); the server stores only their SHA-256. Signing out revokes the
  token; changing the password revokes all of them. A token rejected by the server signs the client out.
  On the client the token is stored encrypted with the rest of Portside's secrets.
- The first account can be created only while there are no users, and only with `SYNC_SETUP_TOKEN` when one
  is set.
- Every workspace endpoint checks the caller's effective role, and every collection is filtered by the caller's
  collection role before anything is returned (changes, history, old revisions, access lists): non-members get
  neither names nor contents. Changes are checked one by one before the current version is revealed. Requests
  are limited to 25 MB and 5,000 changes per push. Responses are `no-store`.
- The Portside app additionally refuses to send requests for a viewer and to save, delete or export for viewers
  and testers. This is a convenience on the user's own computer; the boundary is what the server sends and
  accepts, and credentials kept in a collection only reach its members.
- The server is trusted with collection contents (URLs, bodies, scripts, initial variable values) but never
  receives secret values in clear text, current values or OAuth tokens. Use HTTPS so they are also protected
  in transit.
- Portside's own UI talks to the sync server only through the local Portside server, which allows a fixed
  list of sync endpoints.

## Protocol reference

Protocol version 1. HTTP + JSON, every path under `/v1`. Signed-in requests send
`Authorization: Bearer <token>`. Errors are `{ "error": "message" }` with a 4xx/5xx status (401 = not signed
in, 403 = role too low, 404 = not found *or no access*, 409 = conflict with server state, 429 = throttled).
Any server that implements these endpoints works with Portside.

### Public

| Method & path | Body | Response |
| --- | --- | --- |
| `GET /v1/health` | | `{ ok, server: "portside-sync", version, protocol: 1, features: ["collection-access"], setupNeeded }` |
| `POST /v1/setup` | `{ username, password, name?, org?, setupToken?, device? }` | `{ user, org, token }` (409 once set up) |
| `POST /v1/auth/login` | `{ username, password, device? }` | `{ token, user }` |

### Account

| Method & path | Body | Response |
| --- | --- | --- |
| `POST /v1/auth/logout` | | `{ ok }` |
| `GET /v1/me` | | `{ user, device, orgs: [{ id, name, role }] }` |
| `POST /v1/me/password` | `{ current, password }` | `{ ok, signedOut: true }` |

### Organizations and teams

| Method & path | Body | Needs |
| --- | --- | --- |
| `GET /v1/orgs/:org` → `{ id, name, role, members, teams }` | | member |
| `POST /v1/orgs/:org/members` | `{ username, name?, password? (new accounts), role }` | admin |
| `PATCH /v1/orgs/:org/members/:uid` | `{ role }` | admin (owner for owners) |
| `DELETE /v1/orgs/:org/members/:uid` | | admin, or yourself |
| `POST /v1/orgs/:org/teams` | `{ name }` → `{ id, name }` | admin |
| `DELETE /v1/teams/:team` | | admin |
| `PUT` / `DELETE /v1/teams/:team/members/:uid` | | admin |

### Workspaces

A workspace object is
`{ id, name, orgId, owner, ownerId, role, visibility: "private"|"shared", grants: [{ type, principal, role }], cursor, updated }`.

| Method & path | Body | Needs |
| --- | --- | --- |
| `GET /v1/workspaces` → workspaces you can see | | |
| `POST /v1/workspaces` | `{ name, orgId? }` | org member |
| `GET /v1/workspaces/:wid` | | guest |
| `PATCH /v1/workspaces/:wid` | `{ name }` | admin |
| `DELETE /v1/workspaces/:wid` | | admin |
| `PUT /v1/workspaces/:wid/access` | `{ grants: [{ type: "user"\|"team"\|"org", principal, role }] }` (replaces all) | admin |

### Collection access

| Method & path | Body | Needs |
| --- | --- | --- |
| `GET /v1/workspaces/:wid/collections/:id/access` → `{ mode, grants, role, roles }` | | any collection role |
| `PUT /v1/workspaces/:wid/collections/:id/access` | `{ mode: "closed"\|"open", grants: [{ type: "user"\|"team"\|"org", principal, role: "viewer"\|"tester"\|"editor"\|"admin" }] }` (replaces all) | collection admin |

A collection you may not see answers 404, like a workspace.

### Documents

`kind` is `collections`, `environments`, `globals` (id `globals`) or `reviews` (change requests, see below).

**Change requests** (`reviews`) belong to their target collection (`data.target`): you see one only if you may see
that collection (otherwise it comes as an opaque `hidden` marker, like a collection). Anyone who can see the
collection may create one and comment; only its author changes `title`, `description`, `proposed`, `base` and
`source`; setting `status` to `merged` needs the Editor role on the collection, and closing or reopening needs it
too unless you are the author; `target` never changes. Only the author or an admin of the collection deletes one.
The server sets `author`, the author of each new comment, `merged.by` and `closed.by` from the account that pushes;
other people's comments cannot be changed (except by editors).

`GET /v1/workspaces/:wid/changes?since=<cursor>` (guest). Collections carry your `role` and their `mode`; the ones
you may not see are opaque markers:

```json
{ "cursor": 42, "docs": [
  { "kind": "collections", "id": "…", "rev": 3, "deleted": false, "data": { }, "role": "tester", "mode": "closed", "updated": 1763700000000 },
  { "kind": "collections", "id": "…", "rev": 7, "deleted": true, "hidden": true, "data": null, "updated": 1763700000000 }] }
```

`POST /v1/workspaces/:wid/push` (guest; every change is checked against your roles):

```json
{ "device": "LAPTOP-1",
  "changes": [{ "kind": "collections", "id": "…", "op": "put", "baseRev": 2, "data": { } },
              { "kind": "environments", "id": "…", "op": "delete", "baseRev": 5 }] }
```

Response: `{ "results": [{ kind, id, status: "ok", rev, role?, mode? } | { kind, id, status: "conflict", rev, deleted, data } | { kind, id, status: "forbidden", message }], cursor }`.
A change is accepted only if your role allows it and `baseRev` equals the current revision (0 for a new
document). A new collection becomes closed, with you as its admin.

`GET /v1/workspaces/:wid/history?limit=&kind=&id=` (guest; only what you may see) → `[{ seq, ts, kind, id, rev, op: "create"|"update"|"delete"|"access", name, device, user }]`.

`GET /v1/workspaces/:wid/docs/:kind/:id/revisions/:rev` (guest; collections you may see) → `{ rev, deleted, data, ts, device, user }`. The
last 50 revisions of each document are kept.

Documents are the client's synced form (see `server/sync/transform.js`): secret fields are `""` or an
`e2e:v1:` ciphertext, and variables carry `initial` but no current `value`.
