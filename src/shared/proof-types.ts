/**
 * Cryptographic Proof-Lock, Changelog Attestation, and Verification Report contracts.
 * Layer 0 (`src/shared/`).
 */
import { isBoolean, isFiniteNumber, isRecord, isString } from './contracts.ts';

export type ProofLockZone = 'harness' | 'tests';

/**
 * Digest algorithms the proof lock understands. `sha256` is the legacy
 * (schemaVersion 1) format and stays verifiable; new seals use
 * `CURRENT_PROOF_HASH_ALGORITHM`. SHA-384 keeps a ~192-bit preimage margin
 * against Grover-style quantum search (SHA-256 drops to ~128 bits).
 */
export type ProofHashAlgorithm = 'sha256' | 'sha384';

export const CURRENT_PROOF_HASH_ALGORITHM: ProofHashAlgorithm = 'sha384';

export const PROOF_DIGEST_HEX_LENGTH: Readonly<
  Record<ProofHashAlgorithm, number>
> = {
  sha256: 64,
  sha384: 96,
};

/** Legacy schemaVersion 1 entry (SHA-256). */
export interface LegacyLockedFileEntry {
  readonly path: string;
  readonly zone: ProofLockZone;
  readonly sha256: string;
}

/** schemaVersion 2 entry; the digest uses the lockfile's `algorithm`. */
export interface DigestLockedFileEntry {
  readonly path: string;
  readonly zone: ProofLockZone;
  readonly digest: string;
}

export type LockedFileEntry = LegacyLockedFileEntry | DigestLockedFileEntry;

export interface MetricFloors {
  readonly minUnitTests: number;
  readonly minPropertyTests: number;
  readonly minArchRules: number;
  readonly maxSkippedTests: number;
}

/** Legacy SHA-256 lockfile. Still verifiable; no longer written by `proof lock`. */
export interface LegacyProofLockfile {
  readonly schemaVersion: 1;
  readonly rootSha256: string;
  readonly metricFloors: MetricFloors;
  readonly files: readonly LegacyLockedFileEntry[];
}

export interface DigestProofLockfile {
  readonly schemaVersion: 2;
  readonly algorithm: 'sha384';
  readonly rootDigest: string;
  readonly metricFloors: MetricFloors;
  readonly files: readonly DigestLockedFileEntry[];
}

export type ProofLockfile = LegacyProofLockfile | DigestProofLockfile;

export function lockAlgorithm(lock: ProofLockfile): ProofHashAlgorithm {
  return lock.schemaVersion === 1 ? 'sha256' : lock.algorithm;
}

export function lockRootDigest(lock: ProofLockfile): string {
  return lock.schemaVersion === 1 ? lock.rootSha256 : lock.rootDigest;
}

export function entryDigest(entry: LockedFileEntry): string {
  return 'digest' in entry ? entry.digest : entry.sha256;
}

export type TamperViolationCode =
  | 'invalid-lockfile'
  | 'missing-lockfile'
  | 'root-hash-mismatch'
  | 'modified-harness-file'
  | 'deleted-harness-file'
  | 'modified-test-file'
  | 'deleted-test-file'
  | 'weakened-test-directive'
  | 'metric-floor-regression'
  | 'skip-ceiling-exceeded'
  | 'broken-changelog-chain'
  | 'invalid-config'
  | 'unresolved-base-ref';

export interface TamperViolation {
  readonly code: TamperViolationCode;
  readonly path: string;
  readonly message: string;
}

export interface ObservedMetrics {
  readonly unitTests: number;
  readonly propertyTests: number;
  readonly archRules: number;
  readonly skippedTests: number;
}

/** Legacy SHA-256 attestation entry. Historical entries keep this shape. */
export interface LegacyProofChangelogEntry {
  readonly commit: string;
  readonly timestamp: string;
  readonly rootSha256: string;
  readonly summary: string;
  readonly verdict: string;
  readonly previousAttestation: string;
  readonly attestationSha256: string;
}

/** Attestation entry hashed with `algorithm` (SHA-384 for new entries). */
export interface DigestProofChangelogEntry {
  readonly algorithm: 'sha384';
  readonly commit: string;
  readonly timestamp: string;
  readonly rootDigest: string;
  readonly summary: string;
  readonly verdict: string;
  readonly previousAttestation: string;
  readonly attestationDigest: string;
}

export type ProofChangelogEntry =
  | LegacyProofChangelogEntry
  | DigestProofChangelogEntry;

export function changelogEntryAlgorithm(
  entry: ProofChangelogEntry
): ProofHashAlgorithm {
  return 'algorithm' in entry ? entry.algorithm : 'sha256';
}

export function changelogEntryAttestation(entry: ProofChangelogEntry): string {
  return 'attestationDigest' in entry
    ? entry.attestationDigest
    : entry.attestationSha256;
}

export interface ChangelogVerificationResult {
  readonly valid: boolean;
  readonly entries: readonly ProofChangelogEntry[];
  readonly headAttestation: string | null;
  readonly errors: readonly string[];
}

export interface ProofVerificationReport {
  readonly schema_version: 1;
  readonly checked_at: string;
  readonly ok: boolean;
  readonly source: string;
  /** Digest algorithm of the lock that was checked, or null without a lock. */
  readonly hash_algorithm: ProofHashAlgorithm | null;
  /** Root digest of the lock that was checked, in `hash_algorithm`. */
  readonly root_digest: string | null;
  /** @deprecated Set only for legacy SHA-256 locks; read `root_digest`. */
  readonly root_sha256: string | null;
  readonly locked_files: number;
  readonly harness_files: number;
  readonly test_files: number;
  readonly metric_floors: MetricFloors | null;
  readonly added_test_files: readonly string[];
  readonly authorized_changes: readonly string[];
  readonly violations: readonly TamperViolation[];
  readonly changelog: {
    readonly valid: boolean;
    readonly count: number;
    readonly head_attestation: string | null;
    readonly errors: readonly string[];
  };
}

function isHexDigest(value: unknown, length: number): value is string {
  return (
    isString(value) && value.length === length && /^[0-9a-f]+$/.test(value)
  );
}

function isLockZone(value: unknown): value is ProofLockZone {
  return value === 'harness' || value === 'tests';
}

export function isLegacyLockedFileEntry(
  value: unknown
): value is LegacyLockedFileEntry {
  if (!isRecord(value)) return false;
  return (
    isString(value.path) &&
    isLockZone(value.zone) &&
    isHexDigest(value.sha256, PROOF_DIGEST_HEX_LENGTH.sha256)
  );
}

export function isDigestLockedFileEntry(
  value: unknown,
  algorithm: ProofHashAlgorithm
): value is DigestLockedFileEntry {
  if (!isRecord(value)) return false;
  return (
    isString(value.path) &&
    isLockZone(value.zone) &&
    isHexDigest(value.digest, PROOF_DIGEST_HEX_LENGTH[algorithm])
  );
}

/** True for a legacy entry or a SHA-384 entry. Prefer `isProofLockfile`. */
export function isLockedFileEntry(value: unknown): value is LockedFileEntry {
  return (
    isLegacyLockedFileEntry(value) || isDigestLockedFileEntry(value, 'sha384')
  );
}

export function isMetricFloors(value: unknown): value is MetricFloors {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.minUnitTests) &&
    isFiniteNumber(value.minPropertyTests) &&
    isFiniteNumber(value.minArchRules) &&
    isFiniteNumber(value.maxSkippedTests)
  );
}

export function isProofLockfile(value: unknown): value is ProofLockfile {
  if (!isRecord(value)) return false;
  if (!isMetricFloors(value.metricFloors) || !Array.isArray(value.files)) {
    return false;
  }
  if (value.schemaVersion === 1) {
    return (
      !('algorithm' in value) &&
      isHexDigest(value.rootSha256, PROOF_DIGEST_HEX_LENGTH.sha256) &&
      value.files.every(isLegacyLockedFileEntry)
    );
  }
  if (value.schemaVersion === 2) {
    return (
      value.algorithm === 'sha384' &&
      isHexDigest(value.rootDigest, PROOF_DIGEST_HEX_LENGTH.sha384) &&
      value.files.every((f) => isDigestLockedFileEntry(f, 'sha384'))
    );
  }
  return false;
}

export function isProofVerificationOk(value: unknown): boolean {
  return isRecord(value) && isBoolean(value.ok) && value.ok;
}
