import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import type { GitHubClient, GitHubRestResponse } from '../../src/adapters/github-client.ts';
import { collectSecurityBaseline } from '../../src/adapters/security-baseline-collector.ts';
import { buildManualUpliftCommands, runUpliftAudit } from '../../src/domain/audit-engine.ts';
import {
  evaluateSecurityBaseline,
  remediationCommand,
  renderSecurityDriftIssue,
} from '../../src/domain/security-baseline.ts';
import type { RepoProfile } from '../../src/shared/audit-types.ts';
import type {
  RawRestAnswer,
  SecurityBaselineSignals,
  SecuritySettingStatus,
} from '../../src/shared/security-baseline-types.ts';

const NOW = new Date('2026-12-09T00:00:00Z');
const FORBIDDEN: RawRestAnswer = { status: 403, ok: false, data: null };
const NOT_FOUND: RawRestAnswer = { status: 404, ok: false, data: null };
const ok = (data: unknown, status = 200): RawRestAnswer => ({ status, ok: true, data });

/** What the default GITHUB_TOKEN sees: no admin read, but security-events: read. */
function defaultTokenSignals(overrides: Partial<SecurityBaselineSignals> = {}): SecurityBaselineSignals {
  return {
    branchProtection: true,
    repo: ok({ full_name: 'o/r', default_branch: 'main' }),
    privateVulnerabilityReporting: FORBIDDEN,
    vulnerabilityAlerts: FORBIDDEN,
    automatedSecurityFixes: FORBIDDEN,
    codeScanningDefaultSetup: FORBIDDEN,
    codeqlAnalyses: ok([{ id: 1, tool: { name: 'CodeQL' } }]),
    ...overrides,
  };
}

const ADMIN_REPO = ok({
  full_name: 'o/r',
  default_branch: 'main',
  security_and_analysis: {
    secret_scanning: { status: 'enabled' },
    secret_scanning_push_protection: { status: 'enabled' },
    dependabot_security_updates: { status: 'enabled' },
  },
});

/** What a read-only Administration: read token sees when everything is on. */
function allOnSignals(overrides: Partial<SecurityBaselineSignals> = {}): SecurityBaselineSignals {
  return {
    branchProtection: true,
    repo: ADMIN_REPO,
    privateVulnerabilityReporting: ok({ enabled: true }),
    vulnerabilityAlerts: ok(null, 204),
    automatedSecurityFixes: ok({ enabled: true, paused: false }),
    codeScanningDefaultSetup: ok({ state: 'not-configured' }),
    codeqlAnalyses: ok([{ id: 1 }]),
    ...overrides,
  };
}

function stateOf(signals: SecurityBaselineSignals, id: string): string | undefined {
  return evaluateSecurityBaseline('o/r', signals, NOW).settings.find((s) => s.id === id)?.state;
}

test('security baseline: every setting on with an admin-read token reports ok', () => {
  const report = evaluateSecurityBaseline('o/r', allOnSignals(), NOW);
  assert.equal(report.status, 'ok');
  assert.deepEqual(report.off, []);
  assert.deepEqual(report.unknown, []);
  assert.equal(report.settings.length, 5);
  assert.equal(report.generated_at, '2026-12-09T00:00:00Z');
});

test('security baseline: the default token reports unreadable settings as unknown, never off', () => {
  const report = evaluateSecurityBaseline('o/r', defaultTokenSignals(), NOW);
  assert.equal(report.status, 'incomplete');
  assert.deepEqual(report.off, []);
  assert.deepEqual(report.unknown, [
    'private-vulnerability-reporting',
    'secret-scanning',
    'dependabot',
  ]);
  assert.equal(stateOf(defaultTokenSignals(), 'branch-protection'), 'on');
  assert.equal(stateOf(defaultTokenSignals(), 'code-scanning'), 'on');
});

test('security baseline: a 404 from vulnerability-alerts is only "off" when the token has admin read', () => {
  assert.equal(
    stateOf(defaultTokenSignals({ vulnerabilityAlerts: NOT_FOUND }), 'dependabot'),
    'unknown'
  );
  assert.equal(stateOf(allOnSignals({ vulnerabilityAlerts: NOT_FOUND }), 'dependabot'), 'off');
});

test('security baseline: each setting switched off is reported as drift', () => {
  const cases: ReadonlyArray<[string, Partial<SecurityBaselineSignals>]> = [
    ['branch-protection', { branchProtection: false }],
    ['private-vulnerability-reporting', { privateVulnerabilityReporting: ok({ enabled: false }) }],
    [
      'secret-scanning',
      {
        repo: ok({
          security_and_analysis: {
            secret_scanning: { status: 'enabled' },
            secret_scanning_push_protection: { status: 'disabled' },
          },
        }),
      },
    ],
    ['dependabot', { automatedSecurityFixes: ok({ enabled: false }) }],
    ['code-scanning', { codeqlAnalyses: NOT_FOUND }],
  ];
  for (const [id, overrides] of cases) {
    const report = evaluateSecurityBaseline('o/r', allOnSignals(overrides), NOW);
    assert.equal(report.status, 'drift', id);
    assert.deepEqual(report.off, [id], id);
  }
});

test('security baseline: CodeQL default setup counts as on even before any analysis', () => {
  assert.equal(
    stateOf(
      allOnSignals({ codeScanningDefaultSetup: ok({ state: 'configured' }), codeqlAnalyses: NOT_FOUND }),
      'code-scanning'
    ),
    'on'
  );
  assert.equal(stateOf(allOnSignals({ codeqlAnalyses: FORBIDDEN }), 'code-scanning'), 'unknown');
});

test('security baseline: remediation targets only the settings that are off', () => {
  assert.equal(
    remediationCommand('o/r', ['secret-scanning', 'private-vulnerability-reporting']),
    [
      'gh extension install GitHubSecurityLab/gh-secure',
      'gh secure --repo o/r secret-scanning vulnerability-reporting --dry-run',
      'gh secure --repo o/r secret-scanning vulnerability-reporting --yes',
    ].join('\n')
  );
  assert.match(remediationCommand('o/r', []), /^gh secure --repo o\/r --yes$/m);
});

test('security baseline: drift issue body lists every setting and the fix', () => {
  const report = evaluateSecurityBaseline('o/r', allOnSignals({ branchProtection: false }), NOW);
  const body = renderSecurityDriftIssue(report);
  assert.match(body, /\| Branch protection \| \*\*OFF\*\* \|/);
  assert.match(body, /\| Code scanning with CodeQL \| on \|/);
  assert.match(body, /gh secure --repo o\/r branch-protection --yes/);
});

function fakeClient(routes: Readonly<Record<string, RawRestAnswer>>): GitHubClient & { readonly seen: string[] } {
  const seen: string[] = [];
  return {
    seen,
    async rest(endpoint: string): Promise<unknown> {
      const res = await this.restWithStatus(endpoint);
      return res.ok ? res.data : null;
    },
    async restWithStatus(endpoint: string): Promise<GitHubRestResponse> {
      seen.push(endpoint);
      const key = Object.keys(routes).find((suffix) => endpoint.endsWith(suffix));
      if (key === undefined) throw new Error(`HTTP 500 for ${endpoint}`);
      return routes[key];
    },
  };
}

test('security baseline collector: only GETs, uses the repository default branch, survives errors', async () => {
  const client = fakeClient({
    '/repos/o/r': ok({ default_branch: 'trunk' }),
    '/branches/trunk/protection': FORBIDDEN,
    '/rules/branches/trunk': ok([{ type: 'pull_request' }]),
    '/private-vulnerability-reporting': FORBIDDEN,
    '/vulnerability-alerts': FORBIDDEN,
    '/automated-security-fixes': FORBIDDEN,
    // default-setup is not routed: the fake answers HTTP 500.
    '/code-scanning/analyses?tool_name=CodeQL&per_page=1': ok([{ id: 7 }]),
  });
  const report = await collectSecurityBaseline(client, 'o/r', 'main', NOW);
  assert.ok(client.seen.every((e) => !e.includes('/main/')), 'falls back to main only if the repo has no default branch');
  assert.equal(report.status, 'incomplete');
  assert.equal(report.settings.find((s) => s.id === 'branch-protection')?.state, 'on');
  assert.equal(report.settings.find((s) => s.id === 'code-scanning')?.state, 'on');
});

function profile(overrides: Partial<RepoProfile> = {}): RepoProfile {
  return {
    repository: 'sholtomaud/boba',
    defaultBranch: 'main',
    ecosystems: ['npm'],
    languages: ['TypeScript'],
    fileCount: 20,
    testFileCount: 5,
    hasLockfile: true,
    hasProofLock: true,
    proofLockValid: true,
    hasProofChangelog: true,
    proofChangelogValid: true,
    hasPreCommitHook: true,
    hasPrePushHook: true,
    hooksPathConfigured: false,
    hasCodeowners: true,
    codeownersProtectsProof: true,
    hasAgentsMd: true,
    agentsMdTopics: [],
    hasClaudeMd: false,
    hasSecurityPolicy: true,
    hasIssueForms: true,
    hasPrTemplate: true,
    hasDependabot: true,
    hasDependabotCooldown: false,
    hasCodeql: false,
    hasScorecard: false,
    hasDependencyReview: false,
    hasUpliftConfig: true,
    hasZeroRuntimeDeps: true,
    branchProtectionEnabled: null,
    workflows: [],
    ciPassRate: null,
    ciFailingNow: [],
    closedIssuesCount: null,
    linkedFixShare: null,
    agentAttributionCount: null,
    costConfigured: false,
    ...overrides,
  };
}

function ghSecureTask(settings: readonly SecuritySettingStatus[] | undefined) {
  const p = profile({ securitySettings: settings });
  return buildManualUpliftCommands(p, runUpliftAudit(p, 'github')).find((c) => c.id === 'gh-secure');
}

test('manual tasks: gh secure is listed with install, dry run and apply commands', () => {
  const task = ghSecureTask(undefined);
  if (!task) throw new Error('gh-secure manual task missing');
  assert.equal(task.status, 'recommended');
  assert.equal(task.category, 'github-settings');
  assert.equal(
    task.command,
    [
      'gh extension install GitHubSecurityLab/gh-secure',
      'gh secure --repo sholtomaud/boba --dry-run',
      'gh secure --repo sholtomaud/boba --yes',
    ].join('\n')
  );
});

test('manual tasks: gh secure shows the live drift state', () => {
  const allOn = evaluateSecurityBaseline('sholtomaud/boba', allOnSignals(), NOW).settings;
  assert.equal(ghSecureTask(allOn)?.status, 'done');

  const partial = evaluateSecurityBaseline('sholtomaud/boba', defaultTokenSignals(), NOW).settings;
  const unread = ghSecureTask(partial);
  assert.equal(unread?.status, 'recommended');
  assert.match(unread?.why ?? '', /Unreadable: Private vulnerability reporting/);

  const drift = evaluateSecurityBaseline(
    'sholtomaud/boba',
    allOnSignals({ privateVulnerabilityReporting: ok({ enabled: false }) }),
    NOW
  ).settings;
  const task = ghSecureTask(drift);
  assert.equal(task?.status, 'required');
  assert.match(task?.why ?? '', /Off: Private vulnerability reporting\./);
  assert.match(task?.command ?? '', /gh secure --repo sholtomaud\/boba vulnerability-reporting --yes/);
});

test('security drift workflow is scheduled, read-only on settings, and pinned', () => {
  const yml = fs.readFileSync('.github/workflows/security-baseline.yml', 'utf8');
  assert.match(yml, /schedule:\n\s+- cron: '[^']+'/);
  assert.match(yml, /workflow_dispatch:/);
  assert.match(yml, /^permissions:\n\s+contents: read\n\n/m);
  assert.doesNotMatch(yml, /administration|write-all|contents: write/);
  assert.match(yml, /node src\/cli\.ts security-baseline --json/);
  for (const uses of yml.match(/uses: \S+/g) ?? []) {
    assert.match(uses, /@[0-9a-f]{40}$/, uses);
  }
});
