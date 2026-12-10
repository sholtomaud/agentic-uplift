import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  appendProofChangelogEntry,
  generateAndWriteProofLock,
  loadAndVerifyProofChangelog,
  loadLockfileFromDisk,
  PROOF_HASHERS,
  sha256Text,
  sha384Text,
  verifyRepositoryProof,
} from '../../src/core/proof-io.ts';
import {
  buildProofLockfile,
  checkProofLockInvariants,
  computeRootDigest,
  createChangelogEntry,
  formatProofChangelogMarkdown,
  GENESIS_ATTESTATION,
  genesisAttestation,
  sealProofLockfile,
  verifyProofChangelogMarkdown,
  verifySnapshotAgainstLock,
} from '../../src/domain/proof-verifier.ts';
import {
  CURRENT_PROOF_HASH_ALGORITHM,
  isProofLockfile,
} from '../../src/shared/proof-types.ts';

const FLOORS = {
  minUnitTests: 5,
  minPropertyTests: 2,
  minArchRules: 9,
  maxSkippedTests: 0,
};

function write(root: string, rel: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), content);
}

function git(cwd: string, ...args: string[]): void {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
}

test('new seals default to SHA-384', () => {
  assert.equal(CURRENT_PROOF_HASH_ALGORITHM, 'sha384');
  assert.equal(sha384Text('x').length, 96);
  assert.equal(sha256Text('x').length, 64);
});

test('sealProofLockfile writes a schemaVersion 2 SHA-384 lock that verifies', () => {
  const harness = sha384Text('harness-v1');
  const tests = sha384Text('test-v1');
  const lock = sealProofLockfile(
    [
      { path: 'tests/a.test.ts', zone: 'tests', digest: tests },
      { path: '.githooks/pre-commit', zone: 'harness', digest: harness },
    ],
    FLOORS,
    'sha384',
    sha384Text
  );
  assert.equal(lock.schemaVersion, 2);
  assert.ok(isProofLockfile(lock));
  assert.deepEqual(checkProofLockInvariants(lock, sha384Text), []);

  const ok = verifySnapshotAgainstLock(
    {
      lock,
      lockedFileHashes: new Map([
        ['.githooks/pre-commit', harness],
        ['tests/a.test.ts', tests],
      ]),
      currentTestFiles: [],
    },
    sha384Text
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.algorithm, 'sha384');

  const tampered = verifySnapshotAgainstLock(
    {
      lock,
      lockedFileHashes: new Map([
        ['.githooks/pre-commit', sha384Text('weakened')],
        ['tests/a.test.ts', tests],
      ]),
      currentTestFiles: [],
    },
    sha384Text
  );
  assert.ok(tampered.violations.some((v) => v.code === 'modified-harness-file'));
});

test('the SHA-384 root binds the algorithm, so it differs from a plain payload hash', () => {
  const files = [{ path: 'a', zone: 'tests' as const, digest: sha384Text('a') }];
  const bound = computeRootDigest(files, FLOORS, 'sha384', sha384Text);
  const unbound = computeRootDigest(files, FLOORS, 'sha256', sha384Text);
  assert.notEqual(bound, unbound);
});

test('isProofLockfile accepts legacy v1 and v2 SHA-384 locks, and rejects mixed shapes', () => {
  const legacy = buildProofLockfile(
    [{ path: 'tests/a.test.ts', zone: 'tests', sha256: sha256Text('a') }],
    FLOORS,
    sha256Text
  );
  assert.ok(isProofLockfile(legacy));
  assert.deepEqual(checkProofLockInvariants(legacy, sha256Text), []);

  const modern = sealProofLockfile(
    [{ path: 'tests/a.test.ts', zone: 'tests', digest: sha384Text('a') }],
    FLOORS,
    'sha384',
    sha384Text
  );
  assert.ok(isProofLockfile(modern));

  // v2 with SHA-256-length digests, or an unknown algorithm, is not a lock.
  assert.equal(
    isProofLockfile({ ...modern, files: legacy.files.map((f) => ({ path: f.path, zone: f.zone, digest: f.sha256 })) }),
    false
  );
  assert.equal(isProofLockfile({ ...modern, algorithm: 'sha256' }), false);
  assert.equal(isProofLockfile({ ...modern, schemaVersion: 3 }), false);
  assert.equal(isProofLockfile({ ...legacy, algorithm: 'sha384' }), false);
});

test('a SHA-384 attestation chains onto legacy SHA-256 history and stays tamper-evident', () => {
  const e1 = createChangelogEntry(
    {
      commit: 'aaa1111',
      timestamp: '2026-11-21T00:00:00Z',
      rootSha256: sha256Text('root-1'),
      summary: 'Legacy seal',
      verdict: 'PASS',
      previousAttestation: GENESIS_ATTESTATION,
    },
    sha256Text
  );
  const e2 = createChangelogEntry(
    {
      algorithm: 'sha384',
      commit: 'bbb2222',
      timestamp: '2026-12-10T00:00:00Z',
      rootDigest: sha384Text('root-2'),
      summary: 'Migrate to SHA-384',
      verdict: 'PASS',
      previousAttestation: e1.attestationSha256,
    },
    sha384Text
  );
  assert.equal(e2.attestationDigest.length, 96);

  const md = formatProofChangelogMarkdown([e1, e2]);
  assert.match(md, /Attestation SHA-384:/);
  const result = verifyProofChangelogMarkdown(md, PROOF_HASHERS);
  assert.equal(result.valid, true, result.errors.join('\n'));
  assert.equal(result.entries.length, 2);
  assert.equal(result.headAttestation, e2.attestationDigest);

  const tampered = md.replace('Migrate to SHA-384', 'Something else');
  assert.equal(verifyProofChangelogMarkdown(tampered, PROOF_HASHERS).valid, false);

  // A SHA-256-only verifier cannot vouch for SHA-384 entries.
  assert.equal(verifyProofChangelogMarkdown(md, sha256Text).valid, false);
});

test('the attestation chain cannot downgrade back to SHA-256', () => {
  const modern = createChangelogEntry(
    {
      algorithm: 'sha384',
      commit: 'ccc3333',
      timestamp: '2026-12-10T00:00:00Z',
      rootDigest: sha384Text('root'),
      summary: 'SHA-384 genesis',
      verdict: 'PASS',
      previousAttestation: genesisAttestation('sha384'),
    },
    sha384Text
  );
  const legacy = createChangelogEntry(
    {
      commit: 'ddd4444',
      timestamp: '2026-12-11T00:00:00Z',
      rootSha256: sha256Text('root'),
      summary: 'Downgrade',
      verdict: 'PASS',
      previousAttestation: modern.attestationDigest,
    },
    sha256Text
  );
  const fresh = verifyProofChangelogMarkdown(
    formatProofChangelogMarkdown([modern]),
    PROOF_HASHERS
  );
  assert.equal(fresh.valid, true, fresh.errors.join('\n'));

  const downgraded = verifyProofChangelogMarkdown(
    formatProofChangelogMarkdown([modern, legacy]),
    PROOF_HASHERS
  );
  assert.equal(downgraded.valid, false);
  assert.ok(downgraded.errors.some((e) => e.includes('downgrades')));
});

test('a legacy SHA-256 base lock still gates the PR that migrates to SHA-384', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uplift-sha384-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'test');
  git(root, 'config', 'commit.gpgsign', 'false');
  const content = 'test("a", () => { expect(1).toBe(1); });\n';
  write(root, 'tests/a.test.ts', content);
  const legacy = buildProofLockfile(
    [{ path: 'tests/a.test.ts', zone: 'tests', sha256: sha256Text(content) }],
    { minUnitTests: 0, minPropertyTests: 0, minArchRules: 0, maxSkippedTests: 0 },
    sha256Text
  );
  write(root, 'proof-lock.json', `${JSON.stringify(legacy, null, 2)}\n`);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'legacy seal');

  const before = verifyRepositoryProof(root);
  assert.equal(before.ok, true, JSON.stringify(before.violations));
  assert.equal(before.hash_algorithm, 'sha256');
  assert.equal(before.root_sha256, legacy.rootSha256);

  git(root, 'checkout', '-q', '-b', 'pr');
  generateAndWriteProofLock(root, legacy.metricFloors);
  const resealed = loadLockfileFromDisk(root);
  assert.equal(resealed?.schemaVersion, 2);

  const local = verifyRepositoryProof(root);
  assert.equal(local.ok, true, JSON.stringify(local.violations));
  assert.equal(local.hash_algorithm, 'sha384');
  assert.equal(local.root_digest?.length, 96);
  assert.equal(local.root_sha256, null);

  // Against the legacy base lock, the untouched test still matches...
  const gated = verifyRepositoryProof(root, { baseRef: 'main' });
  assert.equal(gated.ok, true, JSON.stringify(gated.violations));
  assert.equal(gated.hash_algorithm, 'sha256');

  // ...and a weakened test is still caught.
  write(root, 'tests/a.test.ts', 'test("a", () => {});\n');
  const weakened = verifyRepositoryProof(root, { baseRef: 'main' });
  assert.ok(weakened.violations.some((v) => v.code === 'modified-test-file'));
});

test('appendProofChangelogEntry writes SHA-384 entries after legacy history', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uplift-attest-'));
  const legacy = createChangelogEntry(
    {
      commit: 'eee5555',
      timestamp: '2026-11-21T00:00:00Z',
      rootSha256: sha256Text('root-1'),
      summary: 'Legacy seal',
      verdict: 'PASS',
      previousAttestation: GENESIS_ATTESTATION,
    },
    sha256Text
  );
  write(root, 'PROOF_CHANGELOG.md', formatProofChangelogMarkdown([legacy]));

  const entry = appendProofChangelogEntry(root, {
    commit: 'fff6666',
    timestamp: '2026-12-10T00:00:00Z',
    rootDigest: sha384Text('root-2'),
    summary: 'Migrate',
    verdict: 'PASS',
  });
  assert.equal(entry.algorithm, 'sha384');
  assert.equal(entry.previousAttestation, legacy.attestationSha256);

  const chain = loadAndVerifyProofChangelog(root);
  assert.equal(chain.valid, true, chain.errors.join('\n'));
  assert.equal(chain.entries.length, 2);
  assert.equal(chain.headAttestation, entry.attestationDigest);
});
