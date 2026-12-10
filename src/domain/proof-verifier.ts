/**
 * Pure cryptographic proof-lock, multi-language test-weakening, metric-floor,
 * and hash-chained changelog verification engine.
 * Layer 1 (`src/domain/`): zero Node/DOM imports; accepts `HashFn` via dependency injection.
 *
 * Two formats are understood: legacy SHA-256 (lock schemaVersion 1 and
 * `rootSha256`/`attestationSha256` changelog entries), which stays verifiable,
 * and SHA-384 (lock schemaVersion 2 and `rootDigest`/`attestationDigest`
 * entries), which every new seal and attestation uses.
 */
import {
  changelogEntryAlgorithm,
  changelogEntryAttestation,
  entryDigest,
  lockAlgorithm,
  lockRootDigest,
  PROOF_DIGEST_HEX_LENGTH,
  type ChangelogVerificationResult,
  type DigestLockedFileEntry,
  type DigestProofChangelogEntry,
  type LegacyLockedFileEntry,
  type LegacyProofChangelogEntry,
  type LegacyProofLockfile,
  type LockedFileEntry,
  type MetricFloors,
  type ObservedMetrics,
  type ProofChangelogEntry,
  type ProofHashAlgorithm,
  type ProofLockfile,
  type TamperViolation,
} from '../shared/proof-types.ts';

export type HashFn = (text: string) => string;

/** One hash function per supported algorithm. */
export type ProofHashers = Readonly<Record<ProofHashAlgorithm, HashFn>>;

/** Genesis link of a legacy SHA-256 chain. */
export const GENESIS_ATTESTATION =
  '0000000000000000000000000000000000000000000000000000000000000000';

export function genesisAttestation(algorithm: ProofHashAlgorithm): string {
  return '0'.repeat(PROOF_DIGEST_HEX_LENGTH[algorithm]);
}

export interface FileSnapshot {
  readonly path: string;
  readonly content: string;
  readonly sha256: string;
}

export interface LockVerificationInput {
  readonly lock: ProofLockfile;
  readonly lockedFileHashes: ReadonlyMap<string, string | null>;
  readonly currentTestFiles: readonly {
    readonly path: string;
    readonly content: string;
  }[];
  readonly allowTestChange?: boolean;
  readonly allowHarnessChange?: boolean;
  readonly observedMetrics?: ObservedMetrics;
}

export interface LockVerificationResult {
  readonly ok: boolean;
  readonly algorithm: ProofHashAlgorithm;
  readonly rootDigest: string;
  readonly violations: readonly TamperViolation[];
  readonly addedTestFiles: readonly string[];
  readonly authorizedChanges: readonly string[];
}

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

/**
 * Root digest over every locked entry and the metric floors. Non-legacy
 * algorithms prefix the payload with `algorithm:<name>` so a root cannot be
 * reinterpreted under a different digest.
 */
export function computeRootDigest(
  files: readonly LockedFileEntry[],
  metricFloors: MetricFloors,
  algorithm: ProofHashAlgorithm,
  hashFn: HashFn
): string {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  const payload = [
    ...(algorithm === 'sha256' ? [] : [`algorithm:${algorithm}`]),
    ...sorted.map((f) => `${f.zone}:${f.path}:${entryDigest(f)}`),
    `floors:${JSON.stringify({
      minUnitTests: metricFloors.minUnitTests,
      minPropertyTests: metricFloors.minPropertyTests,
      minArchRules: metricFloors.minArchRules,
      maxSkippedTests: metricFloors.maxSkippedTests,
    })}`,
  ].join('\n');
  return hashFn(normalizeLineEndings(payload));
}

/** Legacy SHA-256 root. Equivalent to `computeRootDigest(..., 'sha256', hashFn)`. */
export function computeRootSha256(
  files: readonly LockedFileEntry[],
  metricFloors: MetricFloors,
  hashFn: HashFn
): string {
  return computeRootDigest(files, metricFloors, 'sha256', hashFn);
}

function computeLockRoot(lock: ProofLockfile, hashFn: HashFn): string {
  return computeRootDigest(
    lock.files,
    lock.metricFloors,
    lockAlgorithm(lock),
    hashFn
  );
}

/** Builds a legacy schemaVersion 1 (SHA-256) lockfile. New seals use `sealProofLockfile`. */
export function buildProofLockfile(
  files: readonly LegacyLockedFileEntry[],
  metricFloors: MetricFloors,
  hashFn: HashFn
): LegacyProofLockfile {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  return {
    schemaVersion: 1,
    rootSha256: computeRootSha256(sorted, metricFloors, hashFn),
    metricFloors,
    files: sorted,
  };
}

/**
 * Seals a lockfile with `algorithm`: schemaVersion 2 for SHA-384, the legacy
 * schemaVersion 1 shape for SHA-256. `hashFn` must implement `algorithm`.
 */
export function sealProofLockfile(
  files: readonly DigestLockedFileEntry[],
  metricFloors: MetricFloors,
  algorithm: ProofHashAlgorithm,
  hashFn: HashFn
): ProofLockfile {
  if (algorithm === 'sha256') {
    return buildProofLockfile(
      files.map((f) => ({ path: f.path, zone: f.zone, sha256: f.digest })),
      metricFloors,
      hashFn
    );
  }
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  return {
    schemaVersion: 2,
    algorithm,
    rootDigest: computeRootDigest(sorted, metricFloors, algorithm, hashFn),
    metricFloors,
    files: sorted,
  };
}

/**
 * Multi-language test-weakening directives (JS/TS, Python, Go, Rust).
 * Prevents agents from silencing tests via `.only`, `.skip`, `#[ignore]`, etc.
 */
const WEAKENING_PATTERNS: readonly {
  readonly name: string;
  readonly extensions: readonly string[];
  readonly regex: RegExp;
}[] = [
  {
    name: 'focused JS/TS test (.only)',
    extensions: ['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs', '.tsx', '.jsx'],
    regex: /\b(?:test|it|describe)\.only\s*\(/,
  },
  {
    name: 'skipped JS/TS test (.skip / xit / xdescribe)',
    extensions: ['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs', '.tsx', '.jsx'],
    regex:
      /(?:\b(?:test|it|describe)\.skip\s*\(\s*['"`]|\b(?:xit|xdescribe|xtest)\s*\()/,
  },
  {
    name: 'skipped Python test (@pytest.mark.skip / @unittest.skip)',
    extensions: ['.py'],
    regex: /@(?:pytest\.mark\.skip|unittest\.skip)\b/,
  },
  {
    name: 'skipped Go test (t.Skip)',
    extensions: ['.go'],
    regex: /\b[tb]\.Skip(?:f|Now)?\s*\(/,
  },
  {
    name: 'ignored Rust test (#[ignore])',
    extensions: ['.rs'],
    regex: /#\[\s*ignore(?:\s*=|\s*\])/,
  },
];

function matchesExtension(
  filePath: string,
  extensions: readonly string[]
): boolean {
  return extensions.some((ext) => filePath.endsWith(ext));
}

function stripLineComment(line: string, filePath: string): string {
  if (filePath.endsWith('.py')) {
    return line.replace(/#.*$/, '');
  }
  return line.replace(/(^|[^:\\])\/\/.*$/, '$1');
}

export function scanWeakeningDirectives(
  testFiles: readonly { readonly path: string; readonly content: string }[]
): TamperViolation[] {
  const violations: TamperViolation[] = [];
  for (const file of testFiles) {
    const applicable = WEAKENING_PATTERNS.filter((p) =>
      matchesExtension(file.path, p.extensions)
    );
    if (applicable.length === 0) continue;
    const lines = normalizeLineEndings(file.content).split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const code = stripLineComment(lines[i], file.path);
      for (const pattern of applicable) {
        if (pattern.regex.test(code)) {
          violations.push({
            code: 'weakened-test-directive',
            path: `${file.path}:${i + 1}`,
            message: `Detected ${pattern.name}. Unsupervised edits may not skip or focus tests to bypass verification.`,
          });
        }
      }
    }
  }
  return violations;
}

export function verifyMetricsAgainstFloors(
  metrics: ObservedMetrics,
  floors: MetricFloors
): TamperViolation[] {
  const violations: TamperViolation[] = [];
  if (metrics.unitTests < floors.minUnitTests) {
    violations.push({
      code: 'metric-floor-regression',
      path: 'metricFloors.minUnitTests',
      message: `Unit test count regressed: observed ${metrics.unitTests} < locked floor ${floors.minUnitTests}.`,
    });
  }
  if (metrics.propertyTests < floors.minPropertyTests) {
    violations.push({
      code: 'metric-floor-regression',
      path: 'metricFloors.minPropertyTests',
      message: `Property test count regressed: observed ${metrics.propertyTests} < locked floor ${floors.minPropertyTests}.`,
    });
  }
  if (metrics.archRules < floors.minArchRules) {
    violations.push({
      code: 'metric-floor-regression',
      path: 'metricFloors.minArchRules',
      message: `Architecture rule count regressed: observed ${metrics.archRules} < locked floor ${floors.minArchRules}.`,
    });
  }
  if (metrics.skippedTests > floors.maxSkippedTests) {
    violations.push({
      code: 'skip-ceiling-exceeded',
      path: 'metricFloors.maxSkippedTests',
      message: `Skipped tests exceeded ceiling: observed ${metrics.skippedTests} > locked max ${floors.maxSkippedTests}.`,
    });
  }
  return violations;
}

export function verifyFloorRatchet(
  baseFloors: MetricFloors,
  headFloors: MetricFloors
): TamperViolation[] {
  const violations: TamperViolation[] = [];
  if (headFloors.minUnitTests < baseFloors.minUnitTests) {
    violations.push({
      code: 'metric-floor-regression',
      path: 'proof-lock.json#metricFloors.minUnitTests',
      message: `PR lowered minUnitTests floor from ${baseFloors.minUnitTests} to ${headFloors.minUnitTests}.`,
    });
  }
  if (headFloors.minPropertyTests < baseFloors.minPropertyTests) {
    violations.push({
      code: 'metric-floor-regression',
      path: 'proof-lock.json#metricFloors.minPropertyTests',
      message: `PR lowered minPropertyTests floor from ${baseFloors.minPropertyTests} to ${headFloors.minPropertyTests}.`,
    });
  }
  if (headFloors.minArchRules < baseFloors.minArchRules) {
    violations.push({
      code: 'metric-floor-regression',
      path: 'proof-lock.json#metricFloors.minArchRules',
      message: `PR lowered minArchRules floor from ${baseFloors.minArchRules} to ${headFloors.minArchRules}.`,
    });
  }
  if (headFloors.maxSkippedTests > baseFloors.maxSkippedTests) {
    violations.push({
      code: 'skip-ceiling-exceeded',
      path: 'proof-lock.json#metricFloors.maxSkippedTests',
      message: `PR raised maxSkippedTests ceiling from ${baseFloors.maxSkippedTests} to ${headFloors.maxSkippedTests}.`,
    });
  }
  return violations;
}

/**
 * Checks a snapshot against the lock. `hashFn` must implement the lock's
 * algorithm, and `lockedFileHashes` must hold digests in that algorithm.
 */
export function verifySnapshotAgainstLock(
  input: LockVerificationInput,
  hashFn: HashFn
): LockVerificationResult {
  const violations: TamperViolation[] = [];
  const authorizedChanges: string[] = [];
  const { lock } = input;
  const rootDigest = lockRootDigest(lock);

  const expectedRoot = computeLockRoot(lock, hashFn);
  if (expectedRoot !== rootDigest) {
    violations.push({
      code: 'root-hash-mismatch',
      path: 'proof-lock.json',
      message: `Lockfile root digest (${lockAlgorithm(lock)}) mismatch (expected ${expectedRoot}, found ${rootDigest}).`,
    });
  }

  const lockedPaths = new Set<string>();
  for (const entry of lock.files) {
    lockedPaths.add(entry.path);
    const actualHash = input.lockedFileHashes.get(entry.path) ?? null;

    if (actualHash === null) {
      if (entry.zone === 'tests' && input.allowTestChange) {
        authorizedChanges.push(`deleted test (authorized): ${entry.path}`);
      } else if (entry.zone === 'harness' && input.allowHarnessChange) {
        authorizedChanges.push(`deleted harness (authorized): ${entry.path}`);
      } else {
        violations.push({
          code:
            entry.zone === 'harness'
              ? 'deleted-harness-file'
              : 'deleted-test-file',
          path: entry.path,
          message:
            entry.zone === 'harness'
              ? `Locked harness file "${entry.path}" was deleted. Requires maintainer review + "allow-harness-change" PR label.`
              : `Locked test file "${entry.path}" was deleted. Agents may not delete existing tests; requires "allow-test-change" PR label.`,
        });
      }
      continue;
    }

    const lockedHash = entryDigest(entry);
    if (actualHash !== lockedHash) {
      if (entry.zone === 'tests' && input.allowTestChange) {
        authorizedChanges.push(`modified test (authorized): ${entry.path}`);
      } else if (entry.zone === 'harness' && input.allowHarnessChange) {
        authorizedChanges.push(`modified harness (authorized): ${entry.path}`);
      } else {
        violations.push({
          code:
            entry.zone === 'harness'
              ? 'modified-harness-file'
              : 'modified-test-file',
          path: entry.path,
          message:
            entry.zone === 'harness'
              ? `Locked harness file "${entry.path}" was modified (expected ${lockedHash.slice(0, 12)}, got ${actualHash.slice(0, 12)}). Requires "allow-harness-change" PR label.`
              : `Locked test file "${entry.path}" was modified (expected ${lockedHash.slice(0, 12)}, got ${actualHash.slice(0, 12)}). Fix the implementation or request "allow-test-change" PR label.`,
        });
      }
    }
  }

  const addedTestFiles = input.currentTestFiles
    .map((f) => f.path)
    .filter((p) => !lockedPaths.has(p))
    .sort();

  violations.push(...scanWeakeningDirectives(input.currentTestFiles));

  if (input.observedMetrics) {
    violations.push(
      ...verifyMetricsAgainstFloors(input.observedMetrics, lock.metricFloors)
    );
  }

  return {
    ok: violations.length === 0,
    algorithm: lockAlgorithm(lock),
    rootDigest,
    violations,
    addedTestFiles,
    authorizedChanges,
  };
}

export type LegacyChangelogFields = Omit<
  LegacyProofChangelogEntry,
  'attestationSha256'
>;
export type DigestChangelogFields = Omit<
  DigestProofChangelogEntry,
  'attestationDigest'
>;
export type ChangelogFields = LegacyChangelogFields | DigestChangelogFields;

/** Legacy SHA-256 attestation over the canonical entry fields. */
export function computeAttestationSha256(
  fields: LegacyChangelogFields,
  hashFn: HashFn
): string {
  const canonical = JSON.stringify({
    commit: fields.commit,
    timestamp: fields.timestamp,
    rootSha256: fields.rootSha256,
    summary: fields.summary,
    verdict: fields.verdict,
    previousAttestation: fields.previousAttestation,
  });
  return hashFn(canonical);
}

/** Attestation for a digest entry; the algorithm is part of the hashed payload. */
export function computeAttestationDigest(
  fields: DigestChangelogFields,
  hashFn: HashFn
): string {
  const canonical = JSON.stringify({
    algorithm: fields.algorithm,
    commit: fields.commit,
    timestamp: fields.timestamp,
    rootDigest: fields.rootDigest,
    summary: fields.summary,
    verdict: fields.verdict,
    previousAttestation: fields.previousAttestation,
  });
  return hashFn(canonical);
}

/** `hashFn` must implement the entry's algorithm (SHA-256 for legacy fields). */
export function createChangelogEntry(
  fields: LegacyChangelogFields,
  hashFn: HashFn
): LegacyProofChangelogEntry;
export function createChangelogEntry(
  fields: DigestChangelogFields,
  hashFn: HashFn
): DigestProofChangelogEntry;
export function createChangelogEntry(
  fields: ChangelogFields,
  hashFn: HashFn
): ProofChangelogEntry {
  if ('algorithm' in fields) {
    return {
      ...fields,
      attestationDigest: computeAttestationDigest(fields, hashFn),
    };
  }
  return {
    ...fields,
    attestationSha256: computeAttestationSha256(fields, hashFn),
  };
}

const DIGEST_LABEL: Readonly<Record<ProofHashAlgorithm, string>> = {
  sha256: 'SHA-256',
  sha384: 'SHA-384',
};

export function formatProofChangelogMarkdown(
  entries: readonly ProofChangelogEntry[]
): string {
  const lines: string[] = [
    '# Proof Attestation Changelog',
    '',
    'Append-only cryptographic proof ledger. Each entry chains its attestation digest to the previous entry so editing or removing historical proof records breaks the chain. Entries before the SHA-384 migration are SHA-256 and stay verifiable; the chain cannot return to SHA-256 once it has moved on.',
    '',
  ];
  for (const entry of entries) {
    lines.push(
      `## ${entry.timestamp} — \`${entry.commit}\` (${entry.verdict})`,
      '',
      `- **Commit:** \`${entry.commit}\``,
      `- **Timestamp:** \`${entry.timestamp}\``
    );
    if ('algorithm' in entry) {
      const label = DIGEST_LABEL[entry.algorithm];
      lines.push(
        `- **Hash Algorithm:** \`${entry.algorithm}\``,
        `- **Proof Lock Root ${label}:** \`${entry.rootDigest}\``,
        `- **Verdict:** \`${entry.verdict}\``,
        `- **Summary:** ${entry.summary}`,
        `- **Previous Attestation:** \`${entry.previousAttestation}\``,
        `- **Attestation ${label}:** \`${entry.attestationDigest}\``,
        ''
      );
    } else {
      lines.push(
        `- **Proof Lock Root SHA-256:** \`${entry.rootSha256}\``,
        `- **Verdict:** \`${entry.verdict}\``,
        `- **Summary:** ${entry.summary}`,
        `- **Previous Attestation:** \`${entry.previousAttestation}\``,
        `- **Attestation SHA-256:** \`${entry.attestationSha256}\``,
        ''
      );
    }
  }
  return lines.join('\n');
}

export function parseProofChangelogMarkdown(
  markdown: string
): ProofChangelogEntry[] {
  const sections = normalizeLineEndings(markdown)
    .split(/\n(?=## )/)
    .slice(1);
  const entries: ProofChangelogEntry[] = [];

  for (const section of sections) {
    const readCode = (label: string): string => {
      const match = section.match(
        new RegExp(`- \\*\\*${label}:\\*\\* \`([^\`]+)\``)
      );
      return match ? match[1].trim() : '';
    };
    const summaryMatch = section.match(/- \*\*Summary:\*\* (.+)/);
    const common = {
      commit: readCode('Commit'),
      timestamp: readCode('Timestamp'),
      verdict: readCode('Verdict'),
      summary: summaryMatch ? summaryMatch[1].trim() : '',
      previousAttestation: readCode('Previous Attestation'),
    };
    const algorithm = readCode('Hash Algorithm');
    if (algorithm === '') {
      const entry: LegacyProofChangelogEntry = {
        ...common,
        rootSha256: readCode('Proof Lock Root SHA-256'),
        attestationSha256: readCode('Attestation SHA-256'),
      };
      if (entry.commit && entry.attestationSha256) entries.push(entry);
    } else if (algorithm === 'sha384') {
      const entry: DigestProofChangelogEntry = {
        ...common,
        algorithm,
        rootDigest: readCode('Proof Lock Root SHA-384'),
        attestationDigest: readCode('Attestation SHA-384'),
      };
      if (entry.commit && entry.attestationDigest) entries.push(entry);
    } else if (common.commit) {
      // Unknown algorithm: keep the entry so verification reports it rather
      // than silently dropping a link from the chain.
      entries.push({
        ...common,
        rootSha256: '',
        attestationSha256: `unsupported-algorithm:${algorithm}`,
      });
    }
  }
  return entries;
}

function isProofHashers(value: HashFn | ProofHashers): value is ProofHashers {
  return typeof value !== 'function';
}

/**
 * Verifies the chain. Pass one hasher per algorithm; a bare `HashFn` is
 * treated as SHA-256 only (legacy chains).
 */
export function verifyProofChangelogMarkdown(
  markdown: string,
  hashers: HashFn | ProofHashers
): ChangelogVerificationResult {
  const hasherFor = (algorithm: ProofHashAlgorithm): HashFn | null =>
    isProofHashers(hashers)
      ? hashers[algorithm]
      : algorithm === 'sha256'
        ? hashers
        : null;
  const entries = parseProofChangelogMarkdown(markdown);
  const errors: string[] = [];

  let expectedPrevious: string | null = null;
  let upgradedTo: ProofHashAlgorithm | null = null;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const algorithm = changelogEntryAlgorithm(entry);
    const attestation = changelogEntryAttestation(entry);
    const label = `Entry #${i + 1} (${entry.commit})`;

    if (attestation.startsWith('unsupported-algorithm:')) {
      errors.push(
        `${label} uses an unsupported hash algorithm "${attestation.slice('unsupported-algorithm:'.length)}"`
      );
      expectedPrevious = attestation;
      continue;
    }
    if (upgradedTo !== null && algorithm !== upgradedTo) {
      errors.push(
        `${label} downgrades the chain from ${upgradedTo} to ${algorithm}`
      );
    }
    if (algorithm !== 'sha256') upgradedTo = algorithm;

    const previous: string = expectedPrevious ?? genesisAttestation(algorithm);
    if (entry.previousAttestation !== previous) {
      errors.push(
        `${label} broken chain: expected previousAttestation ${previous}, found ${entry.previousAttestation}`
      );
    }
    const hashFn = hasherFor(algorithm);
    if (hashFn === null) {
      errors.push(`${label} needs a ${algorithm} hasher to verify`);
    } else {
      const recomputed: string =
        'algorithm' in entry
          ? computeAttestationDigest(
              {
                algorithm: entry.algorithm,
                commit: entry.commit,
                timestamp: entry.timestamp,
                rootDigest: entry.rootDigest,
                summary: entry.summary,
                verdict: entry.verdict,
                previousAttestation: entry.previousAttestation,
              },
              hashFn
            )
          : computeAttestationSha256(
              {
                commit: entry.commit,
                timestamp: entry.timestamp,
                rootSha256: entry.rootSha256,
                summary: entry.summary,
                verdict: entry.verdict,
                previousAttestation: entry.previousAttestation,
              },
              hashFn
            );
      if (recomputed !== attestation) {
        errors.push(
          `${label} tampered attestation (${algorithm}): expected ${recomputed}, found ${attestation}`
        );
      }
    }
    expectedPrevious = attestation;
  }

  const head = entries.at(-1);
  return {
    valid: errors.length === 0,
    entries,
    headAttestation: head ? changelogEntryAttestation(head) : null,
    errors,
  };
}

/** Explicit formal invariant checker for ProofLockfile objects. */
export function checkProofLockInvariants(
  lock: ProofLockfile,
  hashFn: HashFn
): string[] {
  const errors: string[] = [];
  const schemaVersion: number = lock.schemaVersion;
  if (schemaVersion !== 1 && schemaVersion !== 2) {
    errors.push(`Invalid schemaVersion: ${String(schemaVersion)}`);
  }
  const digestLength = PROOF_DIGEST_HEX_LENGTH[lockAlgorithm(lock)];
  const seen = new Set<string>();
  for (let i = 0; i < lock.files.length; i += 1) {
    const f = lock.files[i];
    if (seen.has(f.path)) {
      errors.push(`Duplicate locked path: ${f.path}`);
    }
    seen.add(f.path);
    if (entryDigest(f).length !== digestLength) {
      errors.push(`Digest length does not match ${lockAlgorithm(lock)}: ${f.path}`);
    }
    if (i > 0 && lock.files[i - 1].path.localeCompare(f.path) > 0) {
      errors.push(`Locked files not sorted at ${f.path}`);
    }
  }
  if (lockRootDigest(lock) !== computeLockRoot(lock, hashFn)) {
    errors.push('Root digest does not match computed payload digest');
  }
  if (
    lock.metricFloors.minUnitTests < 0 ||
    lock.metricFloors.minPropertyTests < 0 ||
    lock.metricFloors.minArchRules < 0 ||
    lock.metricFloors.maxSkippedTests < 0
  ) {
    errors.push('Metric floors must be non-negative');
  }
  return errors;
}
