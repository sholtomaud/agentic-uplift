# Changelog

All notable changes to `agentic-uplift` are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). Cryptographic proof attestations
live separately in [`PROOF_CHANGELOG.md`](./PROOF_CHANGELOG.md).

## [Unreleased]

### Changed

- **Proof lock and attestations move to SHA-384** (#34): `proof lock` now
  writes `proof-lock.json` as `schemaVersion: 2` with `"algorithm": "sha384"`
  (per-file `digest`, `rootDigest`; the root payload names the algorithm), and
  `proof attest` appends SHA-384 entries to `PROOF_CHANGELOG.md`. SHA-384 keeps
  about 192 bits of preimage resistance against Grover-style quantum search,
  where SHA-256 drops to about 128. Legacy `schemaVersion: 1` SHA-256 locks are
  still verified with SHA-256, so the PR tamper gate keeps working against a
  base branch that has not migrated yet. Historical SHA-256 attestations stay
  valid, the first SHA-384 entry chains onto the last SHA-256 one, and the
  chain is rejected if it ever drops back to SHA-256. `proof attest` refuses to
  run against a legacy lock until it is re-sealed. Proof and status JSON gain
  `hash_algorithm` and `root_digest`; `root_sha256` is deprecated and is null
  for SHA-384 locks.

### Added

- **gh secure manual task and weekly drift check** (#28): the cockpit's
  Manual Uplift Tasks now list "Run gh secure" (install
  `GitHubSecurityLab/gh-secure`, then `--dry-run`, then `--yes` with admin
  access) and show which of its five settings are on, off or unreadable. A new
  `security-baseline` CLI command reads those settings with GET requests only,
  and `.github/workflows/security-baseline.yml` runs it weekly, opening or
  updating a drift issue and failing when a setting is off. Settings the
  default token cannot read are reported as unknown; an optional read-only
  `SECURITY_BASELINE_TOKEN` (action input `security-token`) reads them.
  `SECURITY.md` now explains private reporting, scope and these settings.
- **Public launch & Marketplace readiness** (#18): tightened root `action.yml`
  description to <= 125 characters with a unit test guarding GitHub Marketplace
  metadata constraints (`tests/unit/action-marketplace.test.ts`), added
  `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, a live cockpit preview
  (`docs/cockpit-preview.png`) and social preview (`docs/social-preview.png`),
  and expanded `README.md` with complete copy-pasteable workflow examples.
- **Issue-linked commits** (#16): a sealed `.githooks/commit-msg` hook runs
  `issue-link check`, which blocks a commit unless its branch name or message
  references a GitHub issue carrying a "Picking up as branch <branch>"
  comment for the current branch. Offline or unauthenticated runs warn and
  allow unless `UPLIFT_ISSUE_LINK_STRICT=1`. Pure policy in
  `src/domain/issue-link.ts`, GitHub reads in
  `src/adapters/issue-link-collector.ts`; `hooks install` now also writes
  `commit-msg`.
- **Secret-reachability audit checks** (#9) under *Supply chain and security*:
  `install-scripts`, `secrets-in-package-jobs`, `agent-jobs-isolated` and
  `checkout-persist-credentials`, backed by per-job workflow analysis
  (`src/domain/workflow-jobs.ts`). Only workflow and job names are reported;
  secret names never reach JSON or the cockpit.
- **`socket-firewall` check** (#7): flags CI package installs (npm, Python,
  Cargo) not screened by Socket Firewall and emits a pinned
  `SocketDev/action` firewall-mode snippet with the cache caveat. Not
  applicable to zero-dependency repositories.
- **Fix-snippet round-trip tests** (#10): every whole-file fix emitted by
  `runUpliftAudit` is applied to synthetic npm, Python, Go, Rust,
  multi-ecosystem and zero-dep repositories, re-scanned, and must turn its
  check green with zero regressions. Negative canaries cover unpinned
  actions, missing permissions, persisted checkout credentials, incomplete
  CODEOWNERS and mismatched ruleset check names.
- **Measured attribution coverage** (#6): `status.attribution` records
  sources, sample sizes and a lower-bound caveat (`basis: "measured"`), shown
  on the cockpit beside agent counts. New issue metrics
  `closed_agent_assisted` and `opened_by_agent`.
- **People vs agents economics** (#2, #4): `data/economics.json` (schema
  `schemas/economics-v1.json`) compares issues resolved by people and agents:
  measured elapsed time, time to first PR, review rounds, reverts, reopens,
  CI minutes and process compliance, plus modeled $ per issue, hands-on
  hours, human and agentic monthly budgets (spend, pace, month-end
  projection), an all-human counterfactual, monthly savings and an uplift
  pay-off history. Modeled figures are always `{ low, high }` ranges and the
  report lists which figures are measured and which are modeled.
- **Dated, sourced LLM price table** (#3): `src/domain/price-table.ts` covers
  Anthropic, Google Gemini and GitHub Copilot plans with source URLs and
  effective dates; negotiated rates go in `uplift.config.json` →
  `costs.priceOverrides`.
- **`Agent-Usage:` line**: agents can report tokens and run time in PR
  descriptions or squash commits so their cost is measured, not modeled.
- **People vs Agents cockpit panel** (#5): cost and time ranges, budget fuel
  dials with month-end projection, quality against best-in-class targets,
  compliance shares, savings against the counterfactual with assumptions
  shown, a readiness-vs-savings pay-off chart, and a table view of every
  figure. Selected dark-mode series colours.
- **Isolated visual snapshot workflow** (#8): `.github/workflows/visual.yml`
  runs Playwright screenshot diffs (1024 px and 390 px, light and dark) in a
  digest-pinned container against frozen fixture data, with a baseline
  regeneration flow. The root `package.json` stays dependency-free.
- Root action inputs `monthly-human-budget`, `human-hourly-rate`,
  `copilot-seats` and `agent-model`.
- `CHANGELOG.md`.

### Changed

- **Mobile-first cockpit**: `site/styles.css` now starts from phone
  layouts and widens at 40rem (tablet), 64rem (desktop) and 90rem (wide),
  using only `min-width` queries. Touch targets are at least 44px on coarse
  pointers, the nav scrolls sideways on phones, safe-area insets are
  respected, and the economics grid goes 1 → 2 → 3 columns.
- **Chart forms matched to the data**: pillar readiness is a meter list with
  the supervised/autonomous thresholds marked (was six mini dials); the proof
  seal is a status stamp with a segmented bar of sealed files by zone (was a
  gauge of a binary state); audit checks gain a segmented status bar; monthly
  budgets are bullet charts with spent, projected, measured and limit marks
  (were dials); process compliance is a People-vs-Agents dumbbell; monthly
  savings gets a diverging bar centred on $0.

- The resolve gate's agentic spend now defaults to **measured** spend
  (reported token usage and CI minutes this month) in `--github` mode when
  `MONTHLY_AGENTIC_SPEND` is not set.
- Agent attribution (#6) matches agent names as whole tokens (no more
  `/claude/i` substring matches on human logins), recognises more agents
  (Antigravity, Gemini, Jules, Roo Code, Amp, OpenHands), reads
  `Co-Authored-By` / `Assisted-by` / `Generated-by` trailers and structured
  commit authors, and attributes issue closures through merged PRs,
  squash-merge commits and default-branch commits.
- `agent_resolution_share` now counts human-directed agent-assisted
  closures as well as direct agent closures.
- The generated branch ruleset requires the status-check names that the
  repository's pull-request proof-gate workflows actually produce, instead
  of a hard-coded context.

### Fixed

- A malformed `uplift.config.json` is no longer silently replaced by the
  defaults (#30). Missing sections and fields now fall back to defaults one
  field at a time, so a config that only sets `proofLock` works. A field with
  the wrong type, a bad `schemaVersion` or invalid JSON makes `proof check`
  fail with an `invalid-config` violation naming the field, and `proof lock`
  refuses to seal.
- The proof gate no longer trusts the PR's own `proof-lock.json` when the base
  ref is not in the clone (#31). Before, a depth-1 checkout without
  `origin/<base>` was treated as "no lock on the base branch yet", so a PR
  could edit a test and re-seal in the same change. `proof check --base` now
  bootstraps only when the base ref resolves and has no lock; an unresolvable
  base ref fails closed with an `unresolved-base-ref` violation.
  `actions/proof-gate` fetches `origin/<base>` itself when it is missing, and
  the suggested proof-gate workflow checks out with `fetch-depth: 0`.
- The `branch-protection` check no longer reports "No branch protection
  detected" for a default branch protected only by a repository ruleset.
  The GitHub collector now also reads `/repos/{repo}/rules/branches/{branch}`
  (readable with the default `GITHUB_TOKEN`) and counts a `pull_request` or
  `required_status_checks` rule as protection. The legacy
  `/branches/{branch}/protection` endpoint answers 404 for ruleset-only
  branches, which was mapped to `missing`.
- `deploy-pages` no longer fails with "No artifacts named github-pages were
  found" right after REST indexing (#11): the root action matches the
  uploaded `artifact_id`, settles for 5s, and retries `deploy-pages` once
  after 15s. `page-url` is wired to either attempt.
- The `pr-tamper-gate` workflow fix pinned `actions/proof-gate@v1` instead of
  a 40-character SHA, failing the audit's own `pinned-actions` check (#10).
- The `uplift-config` fix narrowed test discovery (dropped `.test.js` and the
  `test/`, `src/`, `e2e/` roots), regressing the `tests` check (#10).
