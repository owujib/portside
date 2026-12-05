# Launch kit

Drafts and a checklist for announcing Portside. Edit them in your own voice before posting.

- Website: https://owujib.github.io/portside/
- Repo: https://github.com/owujib/portside
- Preview image for posts: [site/og.png](../site/og.png) (1200×630). Screenshots: [site/shots/](../site/shots/)

## Checklist

**Before you announce**

1. [ ] Make the repository public (Settings › General › Danger zone › Change visibility).
2. [ ] Merge `v2` into `main`: the website deploys from `main`, and visitors land on the default branch.
3. [ ] Put the website online, on **Netlify** or GitHub Pages (pick one):
   - **Netlify:** Add new site › Import an existing project › GitHub › `owujib/portside`. Netlify reads
     `netlify.toml`, so there's nothing to fill in: it runs `node scripts/build-site.mjs` and publishes
     `build/website`. Every push to the main branch updates the site. Then, in Site configuration, change the site
     name (for example `portside` gives portside.netlify.app) or add your own domain.
   - **Netlify without connecting GitHub:** run `npm run site:build` and drag the `build/website` folder onto
     [app.netlify.com/drop](https://app.netlify.com/drop). Repeat after each change.
   - **GitHub Pages:** Settings › Pages › Source: **GitHub Actions**, then Actions › Website › Run workflow.
   - Using Netlify? Replace `owujib.github.io/portside` in the links below and in README.md with your Netlify address.
4. [ ] Turn on private vulnerability reporting: Settings › Security › Private vulnerability reporting.
5. [ ] Turn on Discussions (Settings › General › Features), since the issue form links to it.
6. [ ] Add a description, the website link and topics on the repo's main page (⚙ next to About):
   `api-client`, `postman-alternative`, `rest-client`, `grpc`, `mqtt`, `socket-io`, `self-hosted`, `local-first`, `developer-tools`.
7. [ ] Upload `site/og.png` as the social preview: Settings › General › Social preview.
8. [ ] Release: move the **Unreleased** notes in CHANGELOG.md under a new version, then
   `git tag v2.3.0` (or the next version) and `git push origin v2.3.0`.
   The Release workflow builds every system and publishes the release, about 15 minutes.
9. [ ] Download each file from the release and open it once, on real Windows, macOS and Linux if you can.
10. [ ] After the first release, make the sync server package public: your profile › Packages › portside-sync › Package settings › Change visibility.
11. [ ] Check that every link on the website works, especially the download buttons.

**On launch day**

- Post on one or two places, not everywhere at once, so you can answer every comment.
- Answer questions quickly and kindly, including critical ones. Turn real bugs into issues.
- Weekday mornings in US time (around 8 to 10 am Eastern) get the most readers on Hacker News and Reddit.

## Show HN

**Title** (80 characters max):

> Show HN: Portside – a free, local-first Postman alternative with gRPC and MQTT

**Text:**

> Hi HN. I built Portside because I wanted an API client that doesn't need an account and doesn't send my requests, tokens and responses to someone's cloud.
>
> It's a single app for Windows, macOS and Linux. A local Node server sends the requests, so there are no CORS problems and you get real timings. The UI is React. Everything lives in one SQLite file on your disk, and secrets are encrypted.
>
> What it can do:
> - Import Postman collections and environments. Pre-request and test scripts using `pm.*` run unchanged, in a sandboxed process.
> - HTTP, GraphQL, WebSocket, Socket.IO, MQTT and gRPC (reflection or .proto, streaming).
> - Collection runner with data files, a CLI for CI, mock servers and scheduled monitors.
> - OpenAPI import with contract checks. When the spec changes, it updates the collection without losing your edits. It can also export to OpenAPI.
> - Optional teams: a small sync server you host yourself (Docker image included), with forks, change requests and side-by-side diffs.
>
> It's MIT licensed. The apps aren't code-signed yet, so you'll see a SmartScreen or Gatekeeper warning the first time.
>
> Website: https://owujib.github.io/portside/
> Code: https://github.com/owujib/portside
>
> I'd love feedback, especially from people who moved off Postman: what's missing for you?

## Reddit: r/selfhosted

**Title:** I made a self-hosted, open-source Postman alternative. Teams sync through a server you run yourself.

> Portside is an API client that keeps everything local: no account, no telemetry, one SQLite file. If you want to share collections with a team, there's a tiny sync server you host yourself. It has no npm dependencies, and the Docker image runs on amd64 and arm64, so a Raspberry Pi works. You get organizations, roles, private workspaces, and change requests with diffs. Secrets never leave your machine unless you turn on end-to-end encrypted sharing.
>
> `docker run -d -p 4800:4800 -e SYNC_SETUP_TOKEN=choose-a-secret -v portside-sync:/data ghcr.io/owujib/portside-sync:latest`
>
> The desktop app is one file for Windows, macOS and Linux, and imports Postman collections, scripts included. MIT licensed.
>
> Site: https://owujib.github.io/portside/ · Code: https://github.com/owujib/portside
>
> Feedback welcome. This is my first public release.

## Reddit: r/webdev, r/node, r/programming

**Title:** Portside: a free, open-source API client that runs your Postman collections and scripts, with no account

> I've been building an API client that keeps everything on your machine. It runs Postman collections and `pm.*` scripts unchanged, and also speaks GraphQL, WebSocket, Socket.IO, MQTT and gRPC. It includes a collection runner, a CLI for CI, mock servers and OpenAPI contract tests.
>
> Under the hood it's Node 24 (Express, built-in SQLite) and React. It ships as a Node single-executable app: one file per OS that opens in your installed Chromium browser's app mode, so there's no Electron.
>
> Site with screenshots and two video walkthroughs: https://owujib.github.io/portside/
> Code (MIT): https://github.com/owujib/portside

(For r/node, lead with the technical part: single-executable apps, the sandbox under Node's permission model, and `node:sqlite`.)

## X / Bluesky / Mastodon

> I built Portside: a free, open-source API client that stays on your machine.
>
> → Runs your Postman collections and pm scripts
> → HTTP, GraphQL, WebSocket, Socket.IO, MQTT, gRPC
> → Runner, CLI, mocks, OpenAPI contract tests
> → No account. No cloud. One file for Windows, macOS and Linux.
>
> https://owujib.github.io/portside/

Attach `site/og.png`, or a short screen recording cut from `docs/video/portside-whats-new.webm` (the gRPC streaming part works well).

## LinkedIn

> I've just released Portside, a free and open-source API client I've been building.
>
> I wanted something that treats API work as private by default. Requests, tokens and responses often contain customer data and unreleased endpoints, and they don't need to live in a vendor's cloud. Portside keeps everything on your computer. Teams can share through a sync server they host themselves.
>
> It imports Postman collections (scripts included), supports REST, GraphQL, WebSocket, Socket.IO, MQTT and gRPC, and has a collection runner, a CLI for CI pipelines, mock servers and OpenAPI contract testing.
>
> It's MIT licensed and available for Windows, macOS and Linux: https://owujib.github.io/portside/
>
> I'd be grateful for feedback, and a star on GitHub helps others find it.

## dev.to / Hashnode article outline

**Title:** I built a local-first Postman alternative as a single Node.js executable

1. Why: accounts, cloud sync of secrets, and pricing pushed me to build my own.
2. Architecture: a local Express server and a React UI, with the browser's `--app` mode as the window, so no Electron.
3. Shipping one file: Node single-executable apps, embedding the UI as SEA assets, and building on every OS in GitHub Actions.
4. Running untrusted `pm.*` scripts safely: a separate process under Node's permission model.
5. Postman compatibility: what was easy and what was hard.
6. gRPC without a big dependency: reflection and a small protobuf codec.
7. Sync without a SaaS: three-way merge, conflicts, and forks with change requests.
8. What's next, and how to contribute.
