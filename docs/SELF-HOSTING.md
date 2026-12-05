# Self-hosting Dispatch: guide for companies and administrators

This guide is for the person who sets Dispatch up for others: an IT team rolling it out to employees, a team lead,
or a developer running it for a small group. It covers choosing a setup, installing and configuring it, the
optional sync server, accounts, security, backups, upgrades and troubleshooting.

For using the app, see the [user guide](USER-GUIDE.md). To change its name, colours or defaults, see
[customizing](CUSTOMIZING.md). The sync protocol and security model are in [SYNC.md](SYNC.md).

**Contents**

1. [How Dispatch is built](#1-how-dispatch-is-built)
2. [Choose a setup](#2-choose-a-setup)
3. [Setup A: the desktop app for every employee](#3-setup-a-the-desktop-app-for-every-employee)
4. [Setup B: run it from source](#4-setup-b-run-it-from-source)
5. [Setup C: one shared server for a team](#5-setup-c-one-shared-server-for-a-team)
6. [The sync server](#6-the-sync-server)
7. [Accounts, teams and access](#7-accounts-teams-and-access)
8. [Security checklist](#8-security-checklist)
9. [Backups and restore](#9-backups-and-restore)
10. [Upgrades](#10-upgrades)
11. [Monitoring and troubleshooting](#11-monitoring-and-troubleshooting)
12. [Reference: settings, ports, files](#12-reference-settings-ports-files)

---

## 1. How Dispatch is built

```
 ┌───────────── one computer ─────────────┐            ┌──────── optional, one per company ────────┐
 │  App window (UI)  ──►  Dispatch server  │──HTTPS──►  │  Dispatch sync server                     │
 │                       (sends requests,  │            │  accounts, organizations, teams,          │
 │                        runs scripts,     │            │  shared workspaces, change history        │
 │                        stores data)     │            │  (Node.js + SQLite, or Docker)            │
 └─────────────────────────────────────────┘            └───────────────────────────────────────────┘
                  │
                  └──► the APIs you test (internal or public)
```

- **Dispatch** is a small Node.js server plus a web UI. The desktop app is the same thing packed into one file
  that opens its own window. Requests are sent from the server process, so there are no browser CORS limits,
  and proxies, client certificates and cookies work like in any HTTP client.
- **Data** lives in one SQLite database per data folder. Secrets, history, saved responses and run results are
  encrypted with AES-256-GCM.
- **The sync server** is a separate, optional program with no dependencies besides Node.js. It shares the
  workspaces people choose to link. Without it, Dispatch never talks to anything except the APIs you call.

## 2. Choose a setup

| | **A. Desktop app per employee** (recommended) | **B. From source** | **C. Shared team server** |
| --- | --- | --- | --- |
| What people run | `Dispatch.exe` / `Dispatch` | `npm run launch` | A web address in their browser |
| Requests are sent from | Each person's computer | Each person's computer | The server |
| Data | Private to each person | Private to each person | Shared by everyone with the team password |
| Team sharing | Through the sync server (optional) | Through the sync server | Built in (one shared data set) |
| Needs Node.js on desktops | No | Yes (22.13+) | No |
| Good for | Companies; anyone handling secrets | Developers, Linux users, contributors | Small trusted teams, labs, scheduled monitors |

Most companies use **A + the sync server**: each person keeps their own credentials on their own computer, and
the team shares collections through workspaces they choose to share.

## 3. Setup A: the desktop app for every employee

### 3.1 Build the app

Build on each operating system you support (a binary only runs on the OS it was built on). You need Node.js
22.13 or newer from [nodejs.org](https://nodejs.org) on the build machine only.

```bash
git clone <your copy of the repository> dispatch && cd dispatch
npm install
npm run build:exe
```

| OS | Output | Notes |
| --- | --- | --- |
| Windows | `release\Dispatch.exe` (about 90 MB) | Not code-signed: SmartScreen shows *Windows protected your PC* on first start. Sign it with your company certificate (for example `signtool sign`) before distributing to avoid this. |
| macOS | `release/Dispatch` | Ad-hoc signed during the build, so it runs on the machine that built it. To distribute to other Macs, sign and notarize it with your Apple Developer ID. |
| Linux | `release/Dispatch` | Runs as is; create a desktop launcher if you like. |

To give it your company's name, colours and icon first, edit `branding.json` (see
[CUSTOMIZING.md](CUSTOMIZING.md#1-branding-name-colours-icon)). The file name then follows the product name.

### 3.2 What the app needs on the employee's computer

- Nothing to install. Node.js is inside the binary.
- A Chromium-based browser for the window: Microsoft Edge (built into Windows), Chrome, Brave, Chromium or
  Vivaldi. Set `DISPATCH_BROWSER` to a browser binary to choose one. Without one, it opens the default browser.
- Network access to the APIs people test (and to your proxy and sync server, if any).

### 3.3 Distribute it

Copy the binary anywhere: a shared drive, your software deployment tool, `C:\Program Files\Dispatch\`. Each user
gets their own data automatically:

| | Windows | macOS | Linux |
| --- | --- | --- | --- |
| Data | `%APPDATA%\Dispatch\data` | `~/Library/Application Support/Dispatch/data` | `~/.local/share/Dispatch/data` |
| Logs | `%LOCALAPPDATA%\Dispatch\logs\dispatch.log` | `~/Library/Caches/Dispatch/logs/dispatch.log` | `~/.cache/Dispatch/logs/dispatch.log` |
| Key protection | the user's Windows account (DPAPI) | key file readable only by the user | key file readable only by the user |

**Portable mode:** if a folder named `Dispatch Data` sits next to the binary, everything is stored there instead
(useful on a USB stick or a per-project folder).

### 3.4 Pre-configure it for everyone (organization defaults)

Put a file named **`dispatch-defaults.json` next to the binary** and every installation starts with your
company's settings: proxy, company CA certificate, timeouts, and the sync server address. Users can still change
any setting; what they have not changed follows the file, also when you update it later.

```json
{
  "settings": {
    "proxy": { "enabled": true, "url": "http://proxy.corp.example:3128", "bypass": "localhost,127.0.0.1,*.corp.example" },
    "certificates": { "ca": { "path": "C:/Corp/Certificates/root-ca.pem", "name": "Corp Root CA" } },
    "requestTimeout": 30000
  },
  "syncServer": "https://dispatch-sync.corp.example"
}
```

Full list of settings: [CUSTOMIZING.md › Organization defaults](CUSTOMIZING.md#2-organization-defaults). Users
see a note at the top of Settings saying their organization provides defaults.

### 3.5 Start-up behaviour

- Each launch picks a free local port (reusing the previous one when possible) and creates a new session token
  that only the app window receives. Other programs and web pages on the computer cannot use its API.
- Starting it again opens another window on the running instance. Closing the last window, or **File › Quit**,
  stops it.

## 4. Setup B: run it from source

For developers, Linux users without a desktop build, or anyone who wants to change the code.

```bash
npm run launch        # installs and builds on first run, then starts and opens http://localhost:4000
# or step by step
npm install && npm run build && npm start
```

On Windows you can double-click `start.cmd`; on macOS/Linux run `./start.sh`. Data goes to `./data` unless you
set `DISPATCH_DATA`. The server only listens on `127.0.0.1`, so only this computer can use it.

The command-line runner works from this folder for CI pipelines:

```bash
npx dispatch run tests/payments.postman_collection.json -e tests/staging.postman_environment.json --reporter-json report.json
```

## 5. Setup C: one shared server for a team

One Dispatch server that a team opens in the browser. Everyone shares the same workspaces, history and
environments, requests go out from the server's network, and monitors keep running when people go home.

**Know the trade-offs before choosing this:**

- There is one shared password (`DISPATCH_AUTH`), not individual accounts: everyone can see and change everything,
  including the secrets stored in it. Use Setup A + the sync server when people need their own credentials.
- Requests and scripts run **on the server**. Anyone with the password can make the server send requests to any
  address it can reach (including internal ones). Only give it to people you would give a shell on that network.
- Put it behind HTTPS (below). Without TLS the password and all traffic travel in clear text.

### 5.1 Run it

On a Linux server with Node.js 22.13+:

```bash
cd /opt/dispatch && npm install && npm run build
HOST=127.0.0.1 PORT=4000 DISPATCH_AUTH='team:a-long-random-password' DISPATCH_DATA=/var/lib/dispatch npm start
```

`HOST=127.0.0.1` keeps it reachable only through the reverse proxy on the same machine (recommended). To serve
it directly on the network instead, use `HOST=0.0.0.0` and firewall the port. A server listening beyond
`127.0.0.1` without `DISPATCH_AUTH` starts with a warning, and anyone who can reach it can use it: always set it.

### 5.2 HTTPS with a reverse proxy

**Caddy** (gets and renews a certificate automatically) — `/etc/caddy/Caddyfile`:

```
dispatch.corp.example {
    reverse_proxy 127.0.0.1:4000
}
```

**nginx** — pass the host name and allow WebSocket upgrades (used by the WebSocket client):

```nginx
server {
    listen 443 ssl;
    server_name dispatch.corp.example;
    ssl_certificate     /etc/ssl/dispatch.crt;
    ssl_certificate_key /etc/ssl/dispatch.key;
    client_max_body_size 200m;                # file uploads in requests

    location / {
        proxy_pass http://127.0.0.1:4000;
        proxy_set_header Host $host;          # keep the public host name
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 1h;                # long requests and the runner's live results
        proxy_buffering off;
    }
}
```

The browser asks for the team user name and password on first visit (HTTP basic authentication). Mock server
URLs (`/mock/...`) stay open without the password so other tools can call them.

### 5.3 Keep it running (systemd)

`/etc/systemd/system/dispatch.service`:

```ini
[Unit]
Description=Dispatch (shared team server)
After=network.target

[Service]
User=dispatch
WorkingDirectory=/opt/dispatch
Environment=HOST=127.0.0.1 PORT=4000 DISPATCH_DATA=/var/lib/dispatch
EnvironmentFile=/etc/dispatch.env          # contains DISPATCH_AUTH=team:...  (chmod 600)
ExecStart=/usr/bin/node server/index.js
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```bash
sudo useradd --system --home /var/lib/dispatch dispatch && sudo mkdir -p /var/lib/dispatch && sudo chown dispatch /var/lib/dispatch
sudo systemctl daemon-reload && sudo systemctl enable --now dispatch
```

On Linux the encryption key is a file in the data folder (`secret.key`, readable only by the service user). Keep
it with the data in backups (see [9](#9-backups-and-restore)), or set `DISPATCH_SECRET_KEY` from your secret
store to derive the key from a passphrase instead.

## 6. The sync server

The sync server lets people share workspaces (Setup A or B). It is a separate program in `sync-server/`: copy
that folder to the server, nothing else is needed.

### 6.1 Requirements

- Node.js 22.13 or newer, **or** Docker.
- A host name your users can reach, and a TLS certificate for it (or a reverse proxy that provides one).
- Disk: a few MB per workspace; it keeps the last 50 versions of each collection or environment.

### 6.2 Option 1: Docker (recommended)

```bash
cd sync-server
# 1. pick a setup token: only someone who knows it can create the first account
sed -i 's/change-me/'"$(openssl rand -hex 16)"'/' docker-compose.yml
# 2. start
docker compose up -d
docker compose logs -f     # "Dispatch sync server 1.0.0 on http://0.0.0.0:4800"
```

The image runs as an unprivileged user, keeps its data in the `dispatch-sync-data` volume and has a health check.
It serves plain HTTP on port 4800: put the reverse proxy from [6.4](#64-https) in front of it, or mount a
certificate and set `SYNC_TLS_CERT` / `SYNC_TLS_KEY`.

No need to build it yourself: each release also publishes the image to GitHub's container registry, for
`linux/amd64` and `linux/arm64`:

```bash
docker run -d --name dispatch-sync --restart unless-stopped -p 4800:4800 \
  -e SYNC_SETUP_TOKEN="$(openssl rand -hex 16)" -v dispatch-sync-data:/data ghcr.io/owujib/dispatch-sync:latest
docker inspect dispatch-sync --format '{{range .Config.Env}}{{println .}}{{end}}' | grep SYNC_SETUP_TOKEN   # the token you'll need
```

### 6.3 Option 2: Node.js and systemd

```bash
sudo mkdir -p /opt/dispatch-sync /var/lib/dispatch-sync
sudo cp -r sync-server/* /opt/dispatch-sync/
sudo useradd --system --home /var/lib/dispatch-sync dispatch-sync && sudo chown dispatch-sync /var/lib/dispatch-sync
```

`/etc/systemd/system/dispatch-sync.service`:

```ini
[Unit]
Description=Dispatch sync server
After=network.target

[Service]
User=dispatch-sync
WorkingDirectory=/opt/dispatch-sync
Environment=SYNC_DATA=/var/lib/dispatch-sync SYNC_HOST=127.0.0.1 SYNC_PORT=4800
EnvironmentFile=-/etc/dispatch-sync.env     # SYNC_SETUP_TOKEN=...  (chmod 600; remove after setup)
ExecStart=/usr/bin/node main.js
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now dispatch-sync
curl -s http://127.0.0.1:4800/v1/health     # {"ok":true,"server":"dispatch-sync",...,"setupNeeded":true}
```

**On Windows Server:** install Node.js, copy `sync-server` to `C:\dispatch-sync`, and create a scheduled task that
runs at system start-up as a service account: program `node.exe`, arguments `main.js`, start in
`C:\dispatch-sync`, with the environment variables set for that account (`SYNC_DATA`, `SYNC_HOST`, `SYNC_PORT`,
`SYNC_TLS_CERT`, `SYNC_TLS_KEY`). Open the port in Windows Firewall.

### 6.4 HTTPS

Always use HTTPS outside a lab: passwords and collections travel to this server. Either:

- **Reverse proxy** (Caddy: `dispatch-sync.corp.example { reverse_proxy 127.0.0.1:4800 }`; nginx as in
  [5.2](#52-https-with-a-reverse-proxy) with port 4800 and `client_max_body_size 25m`), or
- **Direct TLS:** `SYNC_TLS_CERT=/etc/ssl/sync.crt SYNC_TLS_KEY=/etc/ssl/sync.key` (PEM files).

If your certificate comes from a company CA, employees' Dispatch must trust it: add the CA in organization
defaults (`certificates.ca`) or in Settings › Certificates.

### 6.5 First-time setup

1. Open Dispatch, click **Local only** in the status bar, then **Connect to a sync server**, enter
   `https://dispatch-sync.corp.example` and press **Check**. It says *new server, no accounts yet*.
2. Fill in the organization name, your name, the **setup token**, a user name and a password, then **Create
   account**. You are now the owner of the organization.

![Creating the first account on a new sync server](images/27-sync-setup.png)

3. Remove `SYNC_SETUP_TOKEN` from the configuration (it can never be used again anyway: setup only works while
   there are no accounts).
4. Add your colleagues (next section), then link and share workspaces.

## 7. Accounts, teams and access

The sync server has its own accounts (user name and password). Single sign-on (SAML/OIDC/LDAP) is not built in.

**Roles in the organization** (Sync window › Organization):

| Role | Can |
| --- | --- |
| Member | Create their own workspaces, use workspaces shared with them |
| Admin | Also add and remove members, create teams, change member roles |
| Owner | Also manage admins and owners. An organization always keeps at least one owner. |

![Members, roles and teams](images/30-sync-organization.png)

**Add a person:** Organization › *Add a member*: user name, name, a first password you hand over to them, role.
They sign in from their own Dispatch and should change the password in **Sync › Account**.

**Teams:** create teams (for example *Payments team*), tick members into them, then share workspaces with the
team rather than with individuals.

**Workspace access** (Sync window › Sharing, by the workspace's owner or an admin of it): *Can view*, *Can edit*,
*Admin* (also shares, and manages every collection in it). A workspace with no sharing is **private**: not even
organization admins can see it.

![Sharing a workspace with a team](images/29-sync-sharing.png)

**Collection access** (a collection's **Access** tab, by its admins or the workspace admins). Each collection has
its own members, so one workspace can hold collections for different audiences:

| Collection role | Can |
| --- | --- |
| Viewer | Read the requests (cannot send, run or change them) |
| Tester | Also send and run them |
| Editor | Also change the collection |
| Admin | Also delete it and manage who has access |

![A collection's Access tab](images/34-collection-access.png)

- **New collections are closed**: only their creator (as Admin) and the workspace admins have them until people,
  teams or the whole organization are added. Everyone else in the workspace does not receive them at all.
- A collection can be switched to **open**: then it follows the workspace role (workspace editor → Editor,
  workspace viewer → Tester), plus anything added on top.
- **Upgrading** the sync server keeps every existing collection open, so nobody loses access on the day you
  upgrade. Close the ones that need it afterwards.
- Someone added to a collection of a workspace they have no role in becomes a **guest** of that workspace: they get
  only the collections they were added to, plus its environments and globals, read only.
- Removing someone (from the collection, its team, the workspace or the organization) deletes their copy of the
  collections they could only view or test at their next sync, and closes its tabs. Collections they could edit
  stay on their computer, as when someone leaves an organization.
- **What is enforced where:** the sync server decides what each person receives and refuses every change their role
  does not allow, whatever app they use. On their computer, the app also stops a Viewer from sending and a Tester
  from saving. Like any client, though, what someone has on screen they can retype elsewhere: give credentials
  only to the people who should call the API, by keeping them in the collection (members only) rather than in a
  shared environment.

**When someone leaves:** remove them from the organization (immediate: they lose access to everything shared in
it; their local copies stay on their computer). To block the account entirely, use the admin command below.

**Server admin command** (on the server, with access to its data folder):

```bash
node admin.js users                          # accounts, organizations, roles, open sessions
node admin.js reset-password alice           # prints a new random password; ends all of alice's sessions
node admin.js reset-password alice 'New-Pass-123'
node admin.js disable bob                    # blocks sign-in and sync at once
node admin.js enable bob
node admin.js sign-out carol                 # ends every session (e.g. a lost laptop)

# with Docker
docker compose exec dispatch-sync node admin.js users
```

Run it with the same `SYNC_DATA` as the server (the systemd unit's working directory and environment, or inside
the container).

## 8. Security checklist

**Dispatch (every setup)**

- [ ] Leave `HOST` at `127.0.0.1` for desktop and source setups. Only Setup C listens beyond it, always with
      `DISPATCH_AUTH` and HTTPS.
- [ ] Scripts run isolated (no file access, no programs, a time limit), but they can send network requests: only
      import collections from sources you trust.
- [ ] Turn SSL verification off only per request and for tests; give people the company CA instead.
- [ ] On shared or kiosk machines, use separate OS accounts: data and keys are per user.

**Sync server**

- [ ] HTTPS only (reverse proxy or `SYNC_TLS_*`). Dispatch warns users about plain `http://` on the network.
- [ ] `SYNC_SETUP_TOKEN` set until the first account exists, then removed.
- [ ] Listen on `127.0.0.1` behind the proxy, or firewall port 4800 to your network.
- [ ] Back up `sync.db` (below) and protect the backups: they contain your collections.
- [ ] Remove leavers from the organization; disable accounts with `admin.js disable`.
- [ ] Give each sensitive collection only the members who need it (new collections are closed by default; check the
      ones that existed before the upgrade, which stay open).

What the sync server **never** receives: secret values in clear text (only empty values, or ciphertext when a
team turns on *Share secret values* with a passphrase), current values of variables, OAuth tokens, history,
responses, cookies. Passwords are stored as scrypt hashes and sessions as SHA-256 hashes of random tokens; failed
sign-ins are slowed down after 5 attempts. Details: [SYNC.md › Security model](SYNC.md#security-model).

## 9. Backups and restore

### Dispatch data (each user, or the Setup C server)

- **Automatic:** a consistent copy of the database is made once a day (the last 5 are kept), before every upgrade
  and before a restore, in `<data folder>/backups`.
- **Manual / restore:** Settings › Data › *Back up now* / *Restore*.
- **Moving a user to a new computer:** export each workspace *with secrets* (Settings › Data, or File ›
  Workspaces and export) and import it on the new computer. On Windows, copying the data folder is not enough:
  the encryption key is protected by the user's Windows account and cannot be opened by another account or
  machine. (With `DISPATCH_SECRET_KEY` set to the same value, a copied folder opens anywhere.)
- **Setup C server:** back up the whole data folder (database, `backups/`, `files/` and `secret.key`, or
  your `DISPATCH_SECRET_KEY`). Without the key, the encrypted parts cannot be read.

### Sync server

All its data is one SQLite database, `sync.db`, in `SYNC_DATA`.

```bash
# online, consistent copy (sqlite3 command-line tool)
sqlite3 /var/lib/dispatch-sync/sync.db ".backup '/backups/dispatch-sync-$(date +%F).db'"

# or stop, copy, start
sudo systemctl stop dispatch-sync && cp /var/lib/dispatch-sync/sync.db* /backups/ && sudo systemctl start dispatch-sync

# Docker volume
docker compose stop && docker run --rm -v dispatch-sync-data:/data -v "$PWD":/backup alpine tar czf /backup/sync-data.tgz -C /data . && docker compose start
```

To restore, stop the server, put `sync.db` back in `SYNC_DATA` (remove any `sync.db-wal` / `sync.db-shm` next to
it), and start it. Every Dispatch that syncs also keeps a full local copy of the workspaces it linked.

## 10. Upgrades

**Dispatch:** replace the binary (or `git pull && npm install && npm run build` for source setups) and start it.
The database is upgraded automatically on first start, after a backup labelled with the new schema version. An
older version refuses to open a database upgraded by a newer one, instead of damaging it; restore the
pre-upgrade backup if you need to go back.

**Sync server:** replace the files (or rebuild the image: `docker compose build && docker compose up -d`) and
restart. Back up `sync.db` first. Clients and server speak protocol version 1; `/v1/health` reports it.

Roll out the sync server first, then the desktop apps.

## 11. Monitoring and troubleshooting

**Health checks**

| | URL | Answer |
| --- | --- | --- |
| Sync server | `GET /v1/health` | `{"ok":true,"server":"dispatch-sync","version":"1.0.0","protocol":1,"setupNeeded":false}` |
| Dispatch (Setup B/C) | `GET /api/health` | `{"ok":true,"version":"2.0.0"}` |

**Logs**

- Desktop app: the `logs` folder in the table in [3.3](#33-distribute-it) (**Help › Open logs folder**). Start-up
  problems also show a message box with the log path.
- Sync server: standard output (systemd journal, `docker compose logs`). Set `SYNC_LOG=1` to log every request
  (method, path, user; never bodies).
- Users can send you **Help › About › Copy details** (version, platform, data and log folders).

**Common problems**

| Symptom | Cause and fix |
| --- | --- |
| *Windows protected your PC* on first start | The exe is not code-signed. *More info › Run anyway*, or sign it before distributing. |
| The app opens in a normal browser tab | No Chromium-based browser found. Install Edge/Chrome, or set `DISPATCH_BROWSER`. |
| *SSL error* for internal APIs | Distribute your CA in `dispatch-defaults.json` (`certificates.ca`). |
| Internal APIs work, the internet does not (or the reverse) | Proxy settings: `proxy.url` and `proxy.bypass` in organization defaults. |
| Sync: *Check* fails | Wrong address, port blocked, or the certificate is not trusted (company CA). Try `curl https://…/v1/health` from that computer. |
| Sync: *Wrong setup token* | The token in the form must equal `SYNC_SETUP_TOKEN` on the server. |
| Sync: *Too many failed sign-ins* | Throttling after 5 failures; wait, or reset the password with `admin.js`. |
| Sync: *Signed out* for everyone | The server's database was replaced or restored: users sign in again. |
| Setup C: browser keeps asking for the password | Wrong `DISPATCH_AUTH`, or the proxy strips the `Authorization` header. |
| Setup C: actions fail with *Cross-origin requests are not allowed* | The proxy does not pass the public host name: set `proxy_set_header Host $host` (nginx). |
| *A database from a newer version* | Someone opened the data with an older Dispatch after upgrading. Use the newer version, or restore the pre-upgrade backup. |
| *The database was damaged* notice | Dispatch set the damaged file aside and restored the newest healthy backup automatically; the notice says which. |

## 12. Reference: settings, ports, files

### Dispatch environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4000` (desktop: a free port) | HTTP port |
| `HOST` | `127.0.0.1` | Address to listen on. Anything else needs `DISPATCH_AUTH`. |
| `DISPATCH_AUTH` | none | `user:password` for HTTP basic authentication of the whole UI and API (mock URLs stay open). Setup C. |
| `DISPATCH_DATA` | `./data` (desktop: per-user folder) | Data folder |
| `DISPATCH_DEFAULTS` | `dispatch-defaults.json` next to the exe, then in the data folder | Organization defaults file |
| `DISPATCH_SECRET_KEY` | none | Derive the encryption key from this passphrase instead of the key file / DPAPI. Keep it in a secret store. |
| `DISPATCH_NO_DPAPI` | unset | Windows: use a key file instead of DPAPI (for service accounts without a profile) |
| `DISPATCH_BROWSER` | auto | Desktop app: path of the Chromium-based browser for the window |

### Sync server environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `SYNC_PORT` | `4800` | Port |
| `SYNC_HOST` | `127.0.0.1` (Docker: `0.0.0.0`) | Address to listen on |
| `SYNC_DATA` | `./sync-data` (Docker: `/data`) | Folder of `sync.db` |
| `SYNC_SETUP_TOKEN` | none | Required to create the first account |
| `SYNC_TLS_CERT`, `SYNC_TLS_KEY` | none | PEM files to serve HTTPS directly |
| `SYNC_LOG` | off | `1` logs every request (method, path, user) |

### Ports

| Port | Who | Notes |
| --- | --- | --- |
| 4000 | Dispatch from source / Setup C | Desktop app: a free local port, not reachable from the network |
| 4800 | Sync server | Behind HTTPS 443 in production |

### Files in a Dispatch data folder

| Path | Content |
| --- | --- |
| `dispatch.db` (+ `-wal`, `-shm`) | Everything: workspaces, settings, history (encrypted parts inside) |
| `secret.key` | Encryption key (DPAPI-protected on Windows, owner-only file elsewhere) |
| `backups/` | Automatic, manual and pre-upgrade copies of the database |
| `files/` | Files uploaded into requests (form-data, binary bodies, certificates) |
| `dispatch-defaults.json` | Optional organization defaults |
