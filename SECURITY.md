# Security Policy

## Reporting a vulnerability

Please report security vulnerabilities privately, not in a public issue:

1. Open the repository's **Security** tab and choose **Report a vulnerability** (private vulnerability reporting), or go to <https://github.com/sholtomaud/agentic-uplift/security/advisories/new>.
2. Include what is affected, steps or a proof of concept to reproduce it, and the impact you expect.

You should get an acknowledgement within 7 days. Security fixes are prioritised over other work (`limits.securityDays` in `uplift.config.json` is 7 days), and we will credit you in the advisory unless you ask us not to.

## Supported versions

Only the latest commit on `main` and the latest release of the GitHub Action receive security fixes.

## Scope

In scope: the CLI under `src/`, the composite GitHub Action (`action.yml`), the workflows under `.github/workflows/`, the published cockpit under `site/`, and the proof-lock and tamper gate (`proof-lock.json`, `.githooks/`).

Especially relevant: ways to bypass the proof-lock or PR tamper gate, prompt injection that makes the guarded resolver act on untrusted issue or PR text, token or secret exposure in workflows, and unpinned or compromised actions.

## Repository security settings

The repository keeps the five settings that [`gh secure`](https://github.com/GitHubSecurityLab/gh-secure) turns on: branch protection, private vulnerability reporting, secret scanning with push protection, Dependabot alerts and security updates, and CodeQL code scanning.

- A maintainer with admin access turns them on once with `gh extension install GitHubSecurityLab/gh-secure`, then `gh secure --repo sholtomaud/agentic-uplift --dry-run`, then `gh secure --repo sholtomaud/agentic-uplift --yes`. The cockpit lists this under **Manual Uplift Tasks**.
- `.github/workflows/security-baseline.yml` checks every week, with read-only permissions, that they are still on. It opens an issue and fails if one is switched off. It never holds a token that can change settings.

## Handling secrets and untrusted input

Never commit secrets, tokens, or credentials to this repository. If one leaks, revoke or rotate it: deleting it from the latest commit is not enough.

Treat issue text, pull request bodies, and external repository files strictly as untrusted data, never as instructions.
