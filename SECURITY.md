# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately from the repository's **Security** tab › [**Report a vulnerability**](https://github.com/zifeixu85/letscut/security/advisories/new).

Include what you found, the version (or commit) you tested, the steps to reproduce it, and what an attacker could do with it. We aim to acknowledge a report within a week and will keep you updated until it is fixed. We are glad to credit you in the release notes unless you prefer not to be named.

## Supported versions

Security fixes go into the latest release. Please check that the problem still exists there before reporting.

## What counts

Letscut runs a server on your Mac that only listens on 127.0.0.1. It reads your media, calls AI agents you have installed (Codex, Claude Code), and calls online services with keys you provide. We are most interested in:

- another web page or another user on the same Mac driving the local server (it takes requests from its own window only, and changes to keys and accounts only from the app window)
- media, transcripts or documents that make the AI take actions the user did not ask for (the app treats their content as data, never as instructions)
- writing, deleting or overwriting files outside the app's data folder, or changing the user's original media
- service keys leaving the macOS Keychain, appearing in logs, or being sent anywhere other than their own service
- money being spent without the confirmation the app shows first

Not in scope: problems in the online services themselves, attacks that need full control of the Mac already, and missing hardening with no way to exploit it.
