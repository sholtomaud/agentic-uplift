import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { GitHubClient } from '../../src/adapters/github-client.ts';
import { collectGitHubTelemetry } from '../../src/adapters/github-collector.ts';
import { detectDefaultBranch, scanLocalRepository } from '../../src/core/local-scanner.ts';
import type { RepoProfile } from '../../src/shared/audit-types.ts';

function git(cwd: string, ...args: string[]): void {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
}

/** A bare "remote" whose default branch is `defaultBranch`, cloned, with a feature branch checked out. */
function cloneOnFeatureBranch(defaultBranch: string): { root: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), 'uplift-default-branch-'));
  const seed = path.join(dir, 'seed');
  const bare = path.join(dir, 'remote.git');
  const clone = path.join(dir, 'clone');
  git(dir, 'init', '-q', '-b', defaultBranch, seed);
  writeFileSync(path.join(seed, 'README.md'), '# seed\n');
  git(seed, 'add', '.');
  git(seed, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'seed');
  git(dir, 'clone', '-q', '--bare', seed, bare);
  git(dir, 'clone', '-q', bare, clone);
  git(clone, 'checkout', '-q', '-b', 'claude/feature-branch');
  return { root: clone, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('local default branch is the remote default, not the checked-out feature branch', () => {
  const { root, cleanup } = cloneOnFeatureBranch('main');
  try {
    assert.equal(detectDefaultBranch(root), 'main');
    assert.equal(scanLocalRepository(root).defaultBranch, 'main');
  } finally {
    cleanup();
  }
});

test('local default branch follows origin/HEAD when the default is not main', () => {
  const { root, cleanup } = cloneOnFeatureBranch('trunk');
  try {
    assert.equal(detectDefaultBranch(root), 'trunk');
  } finally {
    cleanup();
  }
});

test('local default branch falls back to origin/main when origin/HEAD is unset (CI checkouts)', () => {
  const { root, cleanup } = cloneOnFeatureBranch('main');
  try {
    git(root, 'remote', 'set-head', 'origin', '--delete');
    assert.equal(detectDefaultBranch(root), 'main');
  } finally {
    cleanup();
  }
});

test('a repository with no remote falls back to a local main or master, never the feature branch', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'uplift-default-branch-'));
  try {
    git(dir, 'init', '-q', '-b', 'master', '.');
    writeFileSync(path.join(dir, 'README.md'), '# local\n');
    git(dir, 'add', '.');
    git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'seed');
    git(dir, 'checkout', '-q', '-b', 'feature');
    assert.equal(detectDefaultBranch(dir), 'master');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a directory that is not a git repository defaults to main', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'uplift-default-branch-'));
  try {
    assert.equal(detectDefaultBranch(dir), 'main');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('GitHub mode reads branch data from the repository default_branch', async () => {
  const requested: string[] = [];
  const client: GitHubClient = {
    async rest(endpoint: string): Promise<unknown> {
      const res = await this.restWithStatus(endpoint);
      return res.ok ? res.data : null;
    },
    async restWithStatus(endpoint: string) {
      requested.push(endpoint);
      if (endpoint.endsWith('/repos/o/r')) {
        return { status: 200, ok: true, data: { full_name: 'o/r', default_branch: 'trunk' } };
      }
      if (endpoint.includes('/actions/runs')) {
        return { status: 200, ok: true, data: { workflow_runs: [] } };
      }
      return { status: 200, ok: true, data: [] };
    },
  };
  const base = { defaultBranch: 'feature' } as unknown as RepoProfile;
  const telemetry = await collectGitHubTelemetry(client, base, 'o/r');
  assert.equal(telemetry.profile.defaultBranch, 'trunk');
  const branchCalls = requested.filter((e) =>
    /branch=|\/branches\/|sha=|\/rules\/branches\//.test(e)
  );
  assert.equal(branchCalls.length, 4);
  for (const e of branchCalls) {
    assert.match(e, /trunk/);
    assert.doesNotMatch(e, /feature/);
  }
});
