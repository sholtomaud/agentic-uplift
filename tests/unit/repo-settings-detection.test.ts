import assert from 'node:assert/strict';
import test from 'node:test';
import type { GitHubClient } from '../../src/adapters/github-client.ts';
import { collectGitHubTelemetry } from '../../src/adapters/github-collector.ts';
import { buildManualUpliftCommands, runUpliftAudit } from '../../src/domain/audit-engine.ts';
import type { RepoProfile } from '../../src/shared/audit-types.ts';

const TAMPER_LABELS = ['allow-test-change', 'allow-harness-change', 'agentic-uplift', 'agent-ready'];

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

function commandStatus(p: RepoProfile, id: string): string | undefined {
  return buildManualUpliftCommands(p, runUpliftAudit(p, 'github')).find((c) => c.id === id)
    ?.status;
}

function settingsClient(settings: {
  readonly labels: readonly string[];
  readonly pages: boolean;
  readonly allowAutoMerge?: boolean;
}): GitHubClient {
  return {
    async rest(endpoint: string): Promise<unknown> {
      const res = await this.restWithStatus(endpoint);
      return res.ok ? res.data : null;
    },
    async restWithStatus(endpoint: string) {
      if (endpoint.endsWith('/repos/sholtomaud/boba')) {
        return {
          status: 200,
          ok: true,
          data:
            settings.allowAutoMerge === undefined
              ? { full_name: 'sholtomaud/boba' }
              : { full_name: 'sholtomaud/boba', allow_auto_merge: settings.allowAutoMerge },
        };
      }
      if (endpoint.includes('/labels')) {
        return { status: 200, ok: true, data: settings.labels.map((name) => ({ name })) };
      }
      if (endpoint.endsWith('/pages')) {
        return settings.pages
          ? { status: 200, ok: true, data: { build_type: 'workflow', html_url: 'https://x.github.io/boba/' } }
          : { status: 404, ok: false, data: null };
      }
      if (endpoint.includes('/actions/runs')) {
        return { status: 200, ok: true, data: { workflow_runs: [] } };
      }
      return { status: 200, ok: true, data: [] };
    },
  };
}

test('the collector reads labels, Pages and allow_auto_merge from GitHub', async () => {
  const on = await collectGitHubTelemetry(
    settingsClient({ labels: [...TAMPER_LABELS, 'bug'], pages: true, allowAutoMerge: true }),
    profile(),
    'sholtomaud/boba'
  );
  assert.deepEqual([...(on.profile.labelNames ?? [])].sort(), [...TAMPER_LABELS, 'bug'].sort());
  assert.equal(on.profile.pagesEnabled, true);
  assert.equal(on.profile.allowAutoMerge, true);

  const off = await collectGitHubTelemetry(
    settingsClient({ labels: [], pages: false }),
    profile(),
    'sholtomaud/boba'
  );
  assert.equal(off.profile.pagesEnabled, false);
  assert.equal(off.profile.allowAutoMerge, null, 'a token that cannot see the setting reports unknown');
});

test('tamper-labels is done once every label exists, and recommended while any is missing', () => {
  assert.equal(commandStatus(profile({ labelNames: TAMPER_LABELS }), 'tamper-labels'), 'done');
  assert.equal(
    commandStatus(profile({ labelNames: ['allow-test-change'] }), 'tamper-labels'),
    'recommended'
  );
  assert.equal(commandStatus(profile(), 'tamper-labels'), 'recommended');
});

test('github-pages is done when Pages is enabled', () => {
  assert.equal(commandStatus(profile({ pagesEnabled: true }), 'github-pages'), 'done');
  assert.equal(commandStatus(profile({ pagesEnabled: false }), 'github-pages'), 'recommended');
});

test('a Dependabot repository gets an allow-auto-merge command that is done once the setting is on', () => {
  assert.equal(commandStatus(profile({ allowAutoMerge: true }), 'allow-auto-merge'), 'done');
  assert.equal(commandStatus(profile({ allowAutoMerge: false }), 'allow-auto-merge'), 'recommended');
  assert.equal(commandStatus(profile({ allowAutoMerge: null }), 'allow-auto-merge'), 'recommended');
  assert.equal(
    commandStatus(profile({ hasDependabot: false }), 'allow-auto-merge'),
    undefined,
    'not suggested without Dependabot'
  );
});
