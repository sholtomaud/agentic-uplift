/**
 * Filesystem and Git-Ref I/O adapter for Tier-0 Proof-Lock & Changelog Attestation.
 * Layer 2 (`src/core/`): injects `node:crypto` SHA-384 (and legacy SHA-256) into pure `src/domain/proof-verifier.ts`.
 */
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  createChangelogEntry,
  formatProofChangelogMarkdown,
  genesisAttestation,
  normalizeLineEndings,
  sealProofLockfile,
  verifyFloorRatchet,
  verifyProofChangelogMarkdown,
  verifySnapshotAgainstLock,
  type HashFn,
  type ProofHashers,
} from '../domain/proof-verifier.ts';
import {
  DEFAULT_HARNESS_PATHS,
  DEFAULT_TEST_PATTERNS,
  DEFAULT_TEST_ROOTS,
  isRecord,
  parseUpliftConfig,
  type UpliftConfig,
} from '../shared/contracts.ts';
import {
  changelogEntryAttestation,
  CURRENT_PROOF_HASH_ALGORITHM,
  isProofLockfile,
  lockAlgorithm,
  lockRootDigest,
  type ChangelogVerificationResult,
  type DigestLockedFileEntry,
  type DigestProofChangelogEntry,
  type MetricFloors,
  type ObservedMetrics,
  type ProofHashAlgorithm,
  type ProofLockfile,
  type ProofVerificationReport,
  type TamperViolation,
} from '../shared/proof-types.ts';

function digestText(algorithm: ProofHashAlgorithm, text: string): string {
  return crypto
    .createHash(algorithm)
    .update(normalizeLineEndings(text), 'utf8')
    .digest('hex');
}

/** Legacy digest: verifies schemaVersion 1 locks and pre-migration attestations. */
export function sha256Text(text: string): string {
  return digestText('sha256', text);
}

/** Current digest for new seals and attestations. */
export function sha384Text(text: string): string {
  return digestText('sha384', text);
}

export const PROOF_HASHERS: ProofHashers = {
  sha256: sha256Text,
  sha384: sha384Text,
};

export function hasherFor(algorithm: ProofHashAlgorithm): HashFn {
  return PROOF_HASHERS[algorithm];
}

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

export { DEFAULT_HARNESS_PATHS, DEFAULT_TEST_PATTERNS, DEFAULT_TEST_ROOTS };

export type UpliftConfigLoad =
  | { readonly status: 'missing' }
  | { readonly status: 'ok'; readonly config: UpliftConfig }
  | { readonly status: 'invalid'; readonly errors: readonly string[] };

/** Reads uplift.config.json and says whether it is missing, valid or malformed. */
export function readUpliftConfig(root: string): UpliftConfigLoad {
  const cfgPath = path.join(root, 'uplift.config.json');
  if (!fs.existsSync(cfgPath)) return { status: 'missing' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      status: 'invalid',
      errors: [`uplift.config.json is not valid JSON: ${reason}`],
    };
  }
  const result = parseUpliftConfig(parsed);
  return result.ok
    ? { status: 'ok', config: result.config }
    : { status: 'invalid', errors: result.errors };
}

/**
 * The repository's config with defaults filled in, or null when the file is
 * missing or malformed. Commands that seal or check the proof lock must use
 * readUpliftConfig instead, so a malformed config is reported.
 */
export function loadUpliftConfig(root: string): UpliftConfig | null {
  const loaded = readUpliftConfig(root);
  return loaded.status === 'ok' ? loaded.config : null;
}

/** Throws when uplift.config.json exists but is malformed. */
export function requireValidUpliftConfig(root: string): UpliftConfig | null {
  const loaded = readUpliftConfig(root);
  if (loaded.status === 'invalid') {
    throw new Error(
      `uplift.config.json is invalid, refusing to fall back to defaults:\n  - ${loaded.errors.join('\n  - ')}`
    );
  }
  return loaded.status === 'ok' ? loaded.config : null;
}

/** True when the ref names a commit that exists in this clone. */
export function gitRefResolves(root: string, gitRef: string): boolean {
  const res = spawnSync(
    'git',
    ['rev-parse', '--verify', '--quiet', `${gitRef}^{commit}`],
    { cwd: root, encoding: 'utf8' }
  );
  return res.status === 0;
}

export function hashVirtualOrFile(
  root: string,
  entryPath: string,
  hashFn: HashFn = hasherFor(CURRENT_PROOF_HASH_ALGORITHM)
): string | null {
  if (entryPath === 'package.json#scripts') {
    const pkgPath = path.join(root, 'package.json');
    if (!fs.existsSync(pkgPath)) return null;
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (!isRecord(raw) || !isRecord(raw.scripts)) return null;
      const sortedEntries = Object.entries(raw.scripts)
        .filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string'
        )
        .sort(([a], [b]) => a.localeCompare(b));
      return hashFn(JSON.stringify(Object.fromEntries(sortedEntries)));
    } catch {
      return null;
    }
  }

  const fullPath = path.join(root, entryPath);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) return null;
  return hashFn(fs.readFileSync(fullPath, 'utf8'));
}

export function discoverTestFiles(
  root: string,
  config: UpliftConfig | null = loadUpliftConfig(root)
): string[] {
  const roots = config?.proofLock.testRoots ?? DEFAULT_TEST_ROOTS;
  const patterns = config?.proofLock.testFilePatterns ?? DEFAULT_TEST_PATTERNS;
  const found = new Set<string>();

  const walk = (dir: string): void => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.name === 'node_modules' ||
        entry.name === '.git' ||
        entry.name === 'dist'
      ) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = toPosix(path.relative(root, full));
        if (patterns.some((suffix) => rel.endsWith(suffix))) {
          found.add(rel);
        }
      }
    }
  };

  for (const testRoot of roots) {
    walk(path.join(root, testRoot));
  }
  return [...found].sort();
}

export function generateAndWriteProofLock(
  root: string,
  floors: MetricFloors
): ProofLockfile {
  const config = requireValidUpliftConfig(root);
  const harnessPaths = config?.proofLock.harnessPaths ?? DEFAULT_HARNESS_PATHS;
  const algorithm = CURRENT_PROOF_HASH_ALGORITHM;
  const hashFn = hasherFor(algorithm);
  const entries: DigestLockedFileEntry[] = [];
  const seen = new Set<string>();

  for (const hPath of harnessPaths) {
    if (seen.has(hPath)) continue;
    const hash = hashVirtualOrFile(root, hPath, hashFn);
    if (hash !== null) {
      entries.push({ path: hPath, zone: 'harness', digest: hash });
      seen.add(hPath);
    }
  }

  for (const tPath of discoverTestFiles(root, config)) {
    if (seen.has(tPath)) continue;
    const hash = hashVirtualOrFile(root, tPath, hashFn);
    if (hash !== null) {
      entries.push({ path: tPath, zone: 'tests', digest: hash });
      seen.add(tPath);
    }
  }

  const lock = sealProofLockfile(entries, floors, algorithm, hashFn);
  fs.writeFileSync(
    path.join(root, 'proof-lock.json'),
    `${JSON.stringify(lock, null, 2)}\n`
  );
  return lock;
}

export function loadLockfileFromDisk(root: string): ProofLockfile | null {
  const lockPath = path.join(root, 'proof-lock.json');
  if (!fs.existsSync(lockPath)) return null;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    return isProofLockfile(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function loadLockfileFromGitRef(
  root: string,
  gitRef: string
): ProofLockfile | null {
  const res = spawnSync('git', ['show', `${gitRef}:proof-lock.json`], {
    cwd: root,
    encoding: 'utf8',
  });
  if (res.status !== 0 || !res.stdout) return null;
  try {
    const parsed: unknown = JSON.parse(res.stdout);
    return isProofLockfile(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function loadAndVerifyProofChangelog(
  root: string
): ChangelogVerificationResult {
  const filePath = path.join(root, 'PROOF_CHANGELOG.md');
  if (!fs.existsSync(filePath)) {
    return { valid: true, entries: [], headAttestation: null, errors: [] };
  }
  const markdown = fs.readFileSync(filePath, 'utf8');
  return verifyProofChangelogMarkdown(markdown, PROOF_HASHERS);
}

/**
 * Appends a SHA-384 attestation. `rootDigest` must come from a SHA-384 lock;
 * re-seal a legacy lock with `proof lock` first.
 */
export function appendProofChangelogEntry(
  root: string,
  fields: Omit<
    DigestProofChangelogEntry,
    'algorithm' | 'previousAttestation' | 'attestationDigest'
  >
): DigestProofChangelogEntry {
  const current = loadAndVerifyProofChangelog(root);
  if (!current.valid) {
    throw new Error(
      `Cannot append to tampered PROOF_CHANGELOG.md: ${current.errors.join('; ')}`
    );
  }
  const algorithm = CURRENT_PROOF_HASH_ALGORITHM;
  if (algorithm !== 'sha384') {
    throw new Error(`Unsupported attestation algorithm: ${algorithm}`);
  }
  const head = current.entries.at(-1);
  const previousAttestation = head
    ? changelogEntryAttestation(head)
    : genesisAttestation(algorithm);
  const nextEntry = createChangelogEntry(
    { algorithm, ...fields, previousAttestation },
    hasherFor(algorithm)
  );
  const nextMarkdown = formatProofChangelogMarkdown([
    ...current.entries,
    nextEntry,
  ]);
  fs.writeFileSync(path.join(root, 'PROOF_CHANGELOG.md'), nextMarkdown);
  return nextEntry;
}

export function currentGitCommitShort(root: string): string {
  const res = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
  });
  return res.status === 0 && res.stdout.trim()
    ? res.stdout.trim()
    : 'uncommitted';
}

export interface ProofCheckOptions {
  readonly baseRef?: string;
  readonly allowTestChange?: boolean;
  readonly allowHarnessChange?: boolean;
  readonly observedMetrics?: ObservedMetrics;
  readonly now?: Date;
}

export function verifyRepositoryProof(
  root: string,
  options: ProofCheckOptions = {}
): ProofVerificationReport {
  const checkedAt = (options.now ?? new Date())
    .toISOString()
    .replace(/\.\d+Z$/, 'Z');
  const changelog = loadAndVerifyProofChangelog(root);
  const configLoad = readUpliftConfig(root);
  const config = configLoad.status === 'ok' ? configLoad.config : null;
  const configViolations: TamperViolation[] =
    configLoad.status === 'invalid'
      ? configLoad.errors.map((message) => ({
          code: 'invalid-config',
          path: 'uplift.config.json',
          message,
        }))
      : [];

  // A base ref that is not in the clone (e.g. a depth-1 PR checkout) must not
  // be mistaken for "no lockfile on the base branch yet": that would let the
  // PR's own proof-lock.json vouch for itself.
  const baseUnresolved =
    options.baseRef !== undefined && !gitRefResolves(root, options.baseRef);
  const baseLock =
    options.baseRef && !baseUnresolved
      ? loadLockfileFromGitRef(root, options.baseRef)
      : null;
  const localLock = baseUnresolved ? null : loadLockfileFromDisk(root);
  const lock = baseLock ?? localLock;
  const source = baseUnresolved
    ? `unresolved:${options.baseRef}`
    : baseLock
      ? `git:${options.baseRef}`
      : options.baseRef
        ? `local (bootstrap: no lockfile on ${options.baseRef})`
        : 'local:proof-lock.json';

  if (!lock) {
    const violations: TamperViolation[] = baseUnresolved
      ? [
          {
            code: 'unresolved-base-ref',
            path: 'proof-lock.json',
            message: `Base ref ${options.baseRef} is not in this clone, so the trusted proof-lock.json cannot be read. Fetch it first (actions/checkout with fetch-depth: 0, or git fetch origin <base-branch>).`,
          },
        ]
      : [
          {
            code: 'missing-lockfile',
            path: 'proof-lock.json',
            message: 'proof-lock.json is missing or invalid.',
          },
        ];
    violations.push(...configViolations);
    if (!changelog.valid) {
      for (const err of changelog.errors) {
        violations.push({
          code: 'broken-changelog-chain',
          path: 'PROOF_CHANGELOG.md',
          message: err,
        });
      }
    }
    return {
      schema_version: 1,
      checked_at: checkedAt,
      ok: false,
      source,
      hash_algorithm: null,
      root_digest: null,
      root_sha256: null,
      locked_files: 0,
      harness_files: 0,
      test_files: 0,
      metric_floors: null,
      added_test_files: [],
      authorized_changes: [],
      violations,
      changelog: {
        valid: changelog.valid,
        count: changelog.entries.length,
        head_attestation: changelog.headAttestation,
        errors: changelog.errors,
      },
    };
  }

  // Hash with the lock's own algorithm, so a legacy SHA-256 base lock still
  // gates the PR that migrates it.
  const algorithm = lockAlgorithm(lock);
  const lockHashFn = hasherFor(algorithm);
  const lockedFileHashes = new Map<string, string | null>();
  for (const entry of lock.files) {
    lockedFileHashes.set(
      entry.path,
      hashVirtualOrFile(root, entry.path, lockHashFn)
    );
  }

  const currentTestPaths = discoverTestFiles(root, config);
  const currentTestFiles = currentTestPaths.map((rel) => ({
    path: rel,
    content: fs.readFileSync(path.join(root, rel), 'utf8'),
  }));

  const snapResult = verifySnapshotAgainstLock(
    {
      lock,
      lockedFileHashes,
      currentTestFiles,
      allowTestChange: options.allowTestChange,
      allowHarnessChange: options.allowHarnessChange,
      observedMetrics: options.observedMetrics,
    },
    lockHashFn
  );

  const allViolations: TamperViolation[] = [
    ...configViolations,
    ...snapResult.violations,
  ];

  if (baseLock && localLock && !options.allowHarnessChange) {
    allViolations.push(
      ...verifyFloorRatchet(baseLock.metricFloors, localLock.metricFloors)
    );
  }

  if (!changelog.valid) {
    for (const err of changelog.errors) {
      allViolations.push({
        code: 'broken-changelog-chain',
        path: 'PROOF_CHANGELOG.md',
        message: err,
      });
    }
  }

  const harnessFiles = lock.files.filter((f) => f.zone === 'harness').length;
  const testFiles = lock.files.filter((f) => f.zone === 'tests').length;

  return {
    schema_version: 1,
    checked_at: checkedAt,
    ok: allViolations.length === 0,
    source,
    hash_algorithm: algorithm,
    root_digest: lockRootDigest(lock),
    root_sha256: algorithm === 'sha256' ? lockRootDigest(lock) : null,
    locked_files: lock.files.length,
    harness_files: harnessFiles,
    test_files: testFiles,
    metric_floors: lock.metricFloors,
    added_test_files: snapResult.addedTestFiles,
    authorized_changes: snapResult.authorizedChanges,
    violations: allViolations,
    changelog: {
      valid: changelog.valid,
      count: changelog.entries.length,
      head_attestation: changelog.headAttestation,
      errors: changelog.errors,
    },
  };
}
