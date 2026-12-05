# Contributing to Portside

Thanks for helping. Bug reports, ideas, docs fixes and code are all welcome.

## Reporting a bug or asking for a feature

Open an [issue](https://github.com/owujib/portside/issues/new/choose) and pick a template. For bugs, include your OS, the Portside version (app menu › About) and the steps to make it happen. The log is in `%LOCALAPPDATA%\Portside\logs` on Windows, `~/Library/Caches/Portside/logs` on macOS and `~/.cache/Portside/logs` on Linux. Remove tokens and passwords before you paste it.

Security problems go privately instead: see [SECURITY.md](SECURITY.md).

## Working on the code

You need [Node.js](https://nodejs.org) 22.13 or newer (24 recommended).

```bash
git clone https://github.com/owujib/portside.git portside
cd portside
npm install
npm run dev        # UI on http://localhost:5173 with hot reload, API on :4000
npm test           # all tests (node --test)
npm run build:exe  # a desktop app for the OS you are on, in release/
```

Where things live:

| Folder | What's in it |
| --- | --- |
| `client/` | The React UI (Vite, zustand, CodeMirror) |
| `server/` | The local API: request engine, scripts sandbox, runner, mock servers, storage |
| `shared/` | Code used by both |
| `sync-server/` | The optional self-hosted sync server (no npm dependencies) |
| `desktop/` | The desktop launcher that becomes the single-file app |
| `bin/` | The `portside` command-line runner |
| `docs/` | Guides (Markdown is the source; `npm run docs:site` builds the HTML) |
| `site/` | The project website |
| `test/` | Tests |

## The website

`site/` is the landing page and `docs/*.md` are the guides (`npm run docs:site` turns them into HTML in `docs/site`).
`npm run site` previews both at http://localhost:4700. `npm run site:build` puts everything in one folder,
`build/website`, which Netlify (`netlify.toml`) and GitHub Pages (`.github/workflows/pages.yml`) publish.

## Pull requests

- Keep a pull request to one change, and say what it does and why.
- Add or update a test when you change behaviour, and run `npm test` before you push.
- If users will notice the change, add a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md) and update the guide in `docs/` that covers it.
- Don't add a dependency unless it's really needed: Portside ships as one file, and every package makes it bigger.

By contributing you agree that your work is released under the [MIT License](LICENSE).

## Making a release (maintainers)

1. Update the version in `package.json` and move the **Unreleased** notes in `CHANGELOG.md` under the new version.
2. Commit, then tag and push: `git tag v2.4.0 && git push origin v2.4.0`.
3. The **Release** workflow builds Windows, macOS (Apple silicon and Intel) and Linux (x64 and arm64), and publishes them with checksums on the GitHub Releases page. The website's download buttons always point at the latest release.
