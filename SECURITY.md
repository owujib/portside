# Security policy

## Reporting a vulnerability

Please **don't open a public issue** for security problems. Report them privately with GitHub's [private vulnerability reporting](https://github.com/owujib/self-rest/security/advisories/new) instead.

Say what's affected, how to reproduce it, and what an attacker could do with it. You'll get a reply within a few days. Once a fix is out, you'll be credited in the release notes unless you'd rather not be.

## Supported versions

Fixes go into the latest release. Please update before you report.

## How Dispatch is built to be safe

- The app and its local server listen on `127.0.0.1` only by default, and the desktop app protects its API with a random per-launch token.
- Secrets (secret variables, vault values, OAuth tokens, certificate passphrases) are encrypted at rest. On Windows the key is protected with DPAPI.
- Pre-request and test scripts run in a separate sandboxed process under Node's permission model: they can't write files or start programs.
- The app sends nothing anywhere except the requests you make. There is no telemetry, no account and no update check.
- The optional sync server is something you host yourself. See [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md) for how to run it safely (HTTPS, tokens, backups).
