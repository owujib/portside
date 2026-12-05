# Getting started

Download Portside, open it, and send your first request in about two minutes. No account, nothing to sign up for.

## 1. Download

| Your computer | Download |
| --- | --- |
| Windows 10 or 11 | [Portside-windows-x64.exe](https://github.com/owujib/portside/releases/latest/download/Portside-windows-x64.exe) |
| Mac with Apple silicon (M1 and later) | [Portside-macos-arm64.dmg](https://github.com/owujib/portside/releases/latest/download/Portside-macos-arm64.dmg) |
| Mac with an Intel processor | [Portside-macos-x64.dmg](https://github.com/owujib/portside/releases/latest/download/Portside-macos-x64.dmg) |
| Linux, x64 | [Portside-linux-x64.tar.gz](https://github.com/owujib/portside/releases/latest/download/Portside-linux-x64.tar.gz) |
| Linux, arm64 | [Portside-linux-arm64.tar.gz](https://github.com/owujib/portside/releases/latest/download/Portside-linux-arm64.tar.gz) |

Not sure which Mac you have? Open the Apple menu › About This Mac: it says *Chip: Apple M…* or *Processor: Intel*.

Older versions and SHA-256 checksums are on the [releases page](https://github.com/owujib/portside/releases).

## 2. Install

**Windows.** There's nothing to install: save `Portside-windows-x64.exe` anywhere (your Desktop is fine) and double-click it.
The app isn't code-signed yet, so the first time Windows SmartScreen may say it "protected your PC". Click
**More info**, then **Run anyway**. You only do this once.

**macOS.** Open the `.dmg` and drag **Portside** onto **Applications**. The first time you open it, macOS says it
can't check the app for malicious software, because the app isn't notarized yet. Go to **System Settings › Privacy &
Security**, scroll down and click **Open Anyway**. You only do this once.

**Linux.** Unpack it and run the installer, which adds Portside to your app menu:

```bash
tar -xzf Portside-linux-x64.tar.gz
cd Portside-*-linux-x64
./install.sh            # or just run ./Portside
```

**What it needs.** Windows 10 or 11, macOS 13.5 or later, or a 64-bit Linux with glibc 2.28 or newer (Ubuntu 20.04,
Debian 10, Fedora 29 and later). The window is drawn by a Chromium-based browser you already have (Edge, Chrome,
Chromium or Brave), in its own app window. Windows always has Edge. Without one, Portside opens in your default browser.

> **Rather build it yourself?** You need Node.js 22.13 or newer:
> `git clone https://github.com/owujib/portside.git && cd portside && npm install && npm run build:exe`.
> The app lands in `release/`. See [Contributing](https://github.com/owujib/portside/blob/main/CONTRIBUTING.md).

## 3. Send your first request

1. Click **+** next to your open tabs and choose **HTTP request**, or press <kbd>Ctrl</kbd>+<kbd>T</kbd>.
2. Type a URL, for example `https://httpbin.org/get`, and press <kbd>Ctrl</kbd>+<kbd>Enter</kbd> to send it.
3. The response appears below: body, headers, cookies, timings.
4. Press <kbd>Ctrl</kbd>+<kbd>S</kbd> to save the request into a collection.

![A request and its response](images/03-request-response.png)

Tip: paste a cURL command straight into the URL bar and it becomes a request.

## 4. Coming from Postman?

Click **Import** and drop in your exported files: collections (v2.0 and v2.1), environments, globals, or a full
Postman data dump. Pre-request and test scripts written with `pm.*` run as they are. You can export back to Postman
v2.1 at any time, so trying Portside doesn't lock you in.

Portside also imports OpenAPI 3 and Swagger 2 specs, Insomnia, HAR files and cURL commands.

## 5. Where next

| I want to… | Read |
| --- | --- |
| See everything Portside can do | [Feature tour](FEATURES.md) |
| Learn it properly, hands-on | [Pro course](PRO-COURSE.md), with two narrated videos |
| Look up how something works | [User guide](USER-GUIDE.md) |
| Share collections with my team | [User guide: work with your team](USER-GUIDE.md#14-work-with-your-team-sync) and [Self-hosting](SELF-HOSTING.md) |
| Get an answer quickly | [FAQ](FAQ.md) |

Your data is stored on your computer only: `%APPDATA%\Portside\data` on Windows,
`~/Library/Application Support/Portside/data` on macOS and `~/.local/share/Portside/data` on Linux.
