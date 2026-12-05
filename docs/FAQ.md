# FAQ

## Is it really free?

Yes. Portside is MIT licensed, with no paid tier, no seat limits and no request limits. The sync server is free too,
because you run it.

## Why does Windows or macOS warn me the first time?

The apps aren't code-signed yet, so your system doesn't know who made them. On **Windows**, click **More info ›
Run anyway** in the SmartScreen box. On **macOS**, open the app once, then go to **System Settings › Privacy &
Security** and click **Open Anyway**. You only do this once. If you'd rather not, build it yourself from source: see
[Getting started](GETTING-STARTED.md#2-install).

## Can I import my Postman collections?

Yes: collections (v2.0 and v2.1), environments, globals and full data dumps. Scripts written for Postman's `pm` API
run as they are. You can export back to Postman v2.1 at any time.

## What does it need to run?

Windows 10 or 11, macOS 13.5 or later, or a 64-bit Linux with glibc 2.28 or newer. The window is drawn by a
Chromium-based browser you already have (Edge, Chrome, Chromium or Brave), in its own app window. Windows always has
Edge. On macOS and Linux, if none is installed, Portside opens in your default browser instead.

## Where is my data?

In one folder on your computer: `%APPDATA%\Portside\data` on Windows, `~/Library/Application Support/Portside/data`
on macOS and `~/.local/share/Portside/data` on Linux. **App menu › File › Open data folder** takes you there.
See [user guide §17](USER-GUIDE.md#17-your-data-backups-and-privacy) for backups.

## Does it phone home?

No. There's no telemetry, no analytics, no account and no update check. The only network traffic is the requests you
send, and sync if you set up your own server.

## Can my team use it?

Yes. Run the sync server on your own machine or with Docker, and share workspaces with organizations, teams and roles.
Companies can also pre-configure the app for everyone with a defaults file. See the [self-hosting guide](SELF-HOSTING.md).

## Does it update itself?

Not yet. On GitHub, use **Watch › Custom › Releases** on the [repository](https://github.com/owujib/portside) to hear
about new versions. Your data carries over when you replace the app.

## Something else?

[Ask on GitHub](https://github.com/owujib/portside/issues).
