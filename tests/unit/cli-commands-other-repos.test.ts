import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAuditReport, upliftCommand } from '../../src/domain/audit-engine.ts';
import type { RepoProfile } from '../../src/shared/audit-types.ts';

function profile(repository: string): RepoProfile {
  return {
    repository,
    defaultBranch: 'main',
    ecosystems: ['npm'],
    languages: ['TypeScript'],
    fileCount: 20,
    testFileCount: 5,
    hasLockfile: true,
    hasProofLock: false,
    proofLockValid: null,
    hasProofChangelog: false,
    proofChangelogValid: null,
    hasPreCommitHook: false,
    hasPrePushHook: false,
    hooksPathConfigured: false,
    hasCodeowners: false,
    codeownersProtectsProof: false,
    hasAgentsMd: false,
    agentsMdTopics: [],
    hasClaudeMd: false,
    hasSecurityPolicy: false,
    hasIssueForms: false,
    hasPrTemplate: false,
    hasDependabot: false,
    hasDependabotCooldown: false,
    hasCodeql: false,
    hasScorecard: false,
    hasDependencyReview: false,
    hasUpliftConfig: false,
    hasZeroRuntimeDeps: true,
    branchProtectionEnabled: null,
    workflows: [],
    ciPassRate: null,
    ciFailingNow: [],
    closedIssuesCount: null,
    linkedFixShare: null,
    agentAttributionCount: null,
    costConfigured: false,
  };
}

function allCommands(repository: string): string[] {
  const report = buildAuditReport(profile(repository), 'github', new Date(0));
  return [
    ...report.checks.map((c) => c.verify_command),
    ...report.checks.flatMap((c) => c.fixes.map((f) => f.content)),
    ...report.manual_commands.map((m) => m.command),
  ];
}

test('commands for another repository run agentic-uplift from a clone beside it', () => {
  const commands = allCommands('sholtomaud/boba');
  assert.ok(
    commands.every((c) => !/(^|[\s&;])node src\/cli\.ts/.test(c)),
    'no command assumes agentic-uplift is the repository being audited'
  );
  const report = buildAuditReport(profile('sholtomaud/boba'), 'github', new Date(0));
  const gate = report.checks.find((c) => c.id === 'guarded-resolve-workflow');
  assert.equal(gate?.verify_command, 'node ../agentic-uplift/src/cli.ts gate --json --repo .');
  const hooks = report.manual_commands.find((m) => m.id === 'local-hooks');
  assert.equal(hooks?.command, 'git config core.hooksPath .githooks');
});

test('agentic-uplift itself keeps its own short commands', () => {
  const report = buildAuditReport(profile('sholtomaud/agentic-uplift'), 'github', new Date(0));
  const gate = report.checks.find((c) => c.id === 'guarded-resolve-workflow');
  assert.equal(gate?.verify_command, 'node src/cli.ts gate --json');
  assert.equal(
    report.manual_commands.find((m) => m.id === 'local-hooks')?.command,
    'node src/cli.ts hooks install'
  );
});

test('upliftCommand rewrites every CLI call in a chained command', () => {
  assert.equal(
    upliftCommand('node src/cli.ts proof lock && node src/cli.ts proof attest --summary "x"', 'o/r'),
    'node ../agentic-uplift/src/cli.ts proof lock --repo . && node ../agentic-uplift/src/cli.ts proof attest --summary "x" --repo .'
  );
  assert.equal(upliftCommand('git config core.hooksPath .githooks', 'o/r'), 'git config core.hooksPath .githooks');
});
