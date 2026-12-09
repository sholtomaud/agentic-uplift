import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  generateAndWriteProofLock,
  gitRefResolves,
  verifyRepositoryProof,
} from '../../src/core/proof-io.ts';

const FLOORS = {
  minUnitTests: 0,
  minPropertyTests: 0,
  minArchRules: 0,
  maxSkippedTests: 0,
};

function git(cwd: string, ...args: string[]): string {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

function write(root: string, rel: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), content);
}

/** A repo with main sealed, plus a PR branch that edits a test and re-seals. */
function tamperedRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uplift-base-ref-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'test');
  git(root, 'config', 'commit.gpgsign', 'false');
  write(root, 'tests/a.test.ts', 'test("a", () => { expect(1).toBe(1); });\n');
  generateAndWriteProofLock(root, FLOORS);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'seal');
  git(root, 'checkout', '-q', '-b', 'pr');
  write(root, 'tests/a.test.ts', 'test("a", () => {});\n');
  generateAndWriteProofLock(root, FLOORS);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'weaken and re-seal');
  return root;
}

test('gitRefResolves only accepts refs that exist in the clone', () => {
  const root = tamperedRepo();
  assert.equal(gitRefResolves(root, 'main'), true);
  assert.equal(gitRefResolves(root, 'origin/main'), false);
});

test('an unfetched base ref fails closed instead of trusting the PR lock', () => {
  const root = tamperedRepo();
  const report = verifyRepositoryProof(root, { baseRef: 'origin/main' });
  assert.equal(report.ok, false);
  assert.equal(report.source, 'unresolved:origin/main');
  assert.deepEqual(
    report.violations.map((v) => v.code),
    ['unresolved-base-ref']
  );
});

test('a fetched base ref catches a PR that edits a test and re-seals', () => {
  const root = tamperedRepo();
  const report = verifyRepositoryProof(root, { baseRef: 'main' });
  assert.equal(report.ok, false);
  assert.equal(report.source, 'git:main');
  assert.ok(report.violations.some((v) => v.code === 'modified-test-file'));
});

test('a base ref without a lock file still bootstraps from the local lock', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uplift-bootstrap-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'test');
  git(root, 'config', 'commit.gpgsign', 'false');
  write(root, 'README.md', 'x\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  write(root, 'tests/a.test.ts', 'test("a", () => {});\n');
  generateAndWriteProofLock(root, FLOORS);
  const report = verifyRepositoryProof(root, { baseRef: 'main' });
  assert.equal(report.source, 'local (bootstrap: no lockfile on main)');
  assert.equal(report.ok, true, JSON.stringify(report.violations));
});
