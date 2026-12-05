# Portside documentation

Portside is a self-hosted API client in the spirit of Postman: requests, collections, environments, scripts and
tests, mock servers and a collection runner, all on your own computers. An optional sync server you run yourself
lets teams share workspaces. Nothing goes to a cloud service.

![Portside with the demo Payments API collection](images/03-request-response.png)

> **New here?** Start with [Getting started](GETTING-STARTED.md): download, install and send your first request in
> two minutes. Then take the [feature tour](FEATURES.md).
>
> These guides are also on the website, with search: [owujib.github.io/portside/docs](https://owujib.github.io/portside/docs/).

## Where to start

| You are… | Read |
| --- | --- |
| **Trying it for the first time** | [Getting started](GETTING-STARTED.md): download, install, first request, importing from Postman |
| **Curious what it can do** | [Feature tour](FEATURES.md): every feature in a few lines, with screenshots |
| **Looking for a quick answer** | [FAQ](FAQ.md) |
| **Learning to use it well**, hands-on | [Pro course](PRO-COURSE.md): 12 lessons with a companion collection you import and run, from first request to data-driven tests in CI, plus a [narrated video](video/portside-pro-course.webm) and [part 2 on what's new](video/portside-whats-new.webm) |
| **Someone using Portside** to send and test API requests | [User guide](USER-GUIDE.md): install, first request, collections, environments, auth, scripts, runner, mocks, sharing with your team |
| **Setting it up for others** (IT, team lead, platform team) | [Self-hosting guide](SELF-HOSTING.md): choosing a setup, rolling out the desktop app, a shared team server, the sync server with Docker or systemd, accounts, security, backups, upgrades |
| **Adapting it to your company** | [Customizing](CUSTOMIZING.md): your name, colours and icon (`branding.json`), company-wide defaults such as proxy and certificates (`portside-defaults.json`), theme, limits, extending the code |
| **Integrating with or auditing the sync server** | [Sync reference](SYNC.md): what is synced, the security model, the full HTTP protocol |
| **Checking how version 2 was tested** | [QA report](QA-REPORT.md) |

## Quick start

| | |
| --- | --- |
| **Just try it** | [Download the app](GETTING-STARTED.md#1-download) (or run `npm run launch` in the source folder) and follow [Getting started](GETTING-STARTED.md#3-send-your-first-request). |
| **Roll it out to a company** | Build the app (`npm run build:exe`), add `branding.json` and `portside-defaults.json`, deploy the sync server with `docker compose up -d`: [self-hosting guide, setup A](SELF-HOSTING.md#3-setup-a-the-desktop-app-for-every-employee) and [section 6](SELF-HOSTING.md#6-the-sync-server). |

The screenshots in these guides are generated from the real app by `scripts/docs-screenshots.mjs`; run it again
after customizing so they show your branding.
