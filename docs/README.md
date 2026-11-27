# Dispatch documentation

Dispatch is a self-hosted API client in the spirit of Postman: requests, collections, environments, scripts and
tests, mock servers and a collection runner, all on your own computers. An optional sync server you run yourself
lets teams share workspaces. Nothing goes to a cloud service.

![Dispatch with the demo Payments API collection](images/03-request-response.png)

> **Prefer a web page?** Open [`site/index.html`](site/index.html) in your browser: the same guides with navigation,
> search, light/dark theme and zoomable screenshots. Rebuild it after editing the guides with `npm run docs:site`.

## Where to start

| You are… | Read |
| --- | --- |
| **Learning to use it well**, hands-on | [Pro course](PRO-COURSE.md): 12 lessons with a companion collection you import and run, from first request to data-driven tests in CI, plus a [narrated video](video/dispatch-pro-course.webm) and [part 2 on what's new](video/dispatch-whats-new.webm) |
| **Someone using Dispatch** to send and test API requests | [User guide](USER-GUIDE.md): install, first request, collections, environments, auth, scripts, runner, mocks, sharing with your team |
| **Setting it up for others** (IT, team lead, platform team) | [Self-hosting guide](SELF-HOSTING.md): choosing a setup, rolling out the desktop app, a shared team server, the sync server with Docker or systemd, accounts, security, backups, upgrades |
| **Adapting it to your company** | [Customizing](CUSTOMIZING.md): your name, colours and icon (`branding.json`), company-wide defaults such as proxy and certificates (`dispatch-defaults.json`), theme, limits, extending the code |
| **Integrating with or auditing the sync server** | [Sync reference](SYNC.md): what is synced, the security model, the full HTTP protocol |
| **Checking how version 2 was tested** | [QA report](QA-REPORT.md) |

## Quick start

| | |
| --- | --- |
| **Just try it** | Double-click `Dispatch.exe` (or run `npm run launch` in the source folder) and follow [section 3 of the user guide](USER-GUIDE.md#3-send-your-first-request). |
| **Roll it out to a company** | Build the app (`npm run build:exe`), add `branding.json` and `dispatch-defaults.json`, deploy the sync server with `docker compose up -d`: [self-hosting guide, setup A](SELF-HOSTING.md#3-setup-a-the-desktop-app-for-every-employee) and [section 6](SELF-HOSTING.md#6-the-sync-server). |

The screenshots in these guides are generated from the real app by `scripts/docs-screenshots.mjs`; run it again
after customizing so they show your branding.
