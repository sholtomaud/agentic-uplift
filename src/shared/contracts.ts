/**
 * Pure runtime type guards and JSON value contracts.
 * Layer 0 (`src/shared/`): zero imports outside `src/shared/`, zero Node/DOM globals.
 */

export const SCHEMA_VERSION = 1 as const;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonArray;
export interface JsonObject {
  readonly [key: string]: JsonValue;
}
export type JsonArray = readonly JsonValue[];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isString(value: unknown): value is string {
  return typeof value === 'string';
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

export function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export interface UpliftConfig {
  readonly schemaVersion: 1;
  readonly projectName: string;
  readonly proofLock: {
    readonly harnessPaths: readonly string[];
    readonly testRoots: readonly string[];
    readonly testFilePatterns: readonly string[];
  };
  readonly limits: {
    readonly securityDays: number;
    readonly bugDays: number;
    readonly featureDays: number;
  };
  readonly gate: {
    readonly maxOpenAgentPrs: number;
    readonly requireProofSeal: boolean;
  };
}

export function isUpliftConfig(value: unknown): value is UpliftConfig {
  if (!isRecord(value)) return false;
  if (value.schemaVersion !== 1 || !isString(value.projectName)) return false;
  if (!isRecord(value.proofLock)) return false;
  if (
    !isStringArray(value.proofLock.harnessPaths) ||
    !isStringArray(value.proofLock.testRoots) ||
    !isStringArray(value.proofLock.testFilePatterns)
  ) {
    return false;
  }
  if (!isRecord(value.limits)) return false;
  if (
    !isFiniteNumber(value.limits.securityDays) ||
    !isFiniteNumber(value.limits.bugDays) ||
    !isFiniteNumber(value.limits.featureDays)
  ) {
    return false;
  }
  if (!isRecord(value.gate)) return false;
  if (
    !isFiniteNumber(value.gate.maxOpenAgentPrs) ||
    !isBoolean(value.gate.requireProofSeal)
  ) {
    return false;
  }
  return true;
}

export const DEFAULT_HARNESS_PATHS: readonly string[] = [
  '.github/CODEOWNERS',
  '.github/workflows/verify.yml',
  '.githooks/pre-commit',
  '.githooks/pre-push',
  'package.json#scripts',
  'tsconfig.json',
  'uplift.config.json',
];

export const DEFAULT_TEST_ROOTS: readonly string[] = [
  'tests',
  'test',
  'src',
  'e2e',
];

export const DEFAULT_TEST_PATTERNS: readonly string[] = [
  '.test.ts',
  '.prop.test.ts',
  '.spec.ts',
  '.test.js',
  '_test.py',
  '_test.go',
  '_test.rs',
];

export const DEFAULT_LIMITS: UpliftConfig['limits'] = {
  securityDays: 7,
  bugDays: 30,
  featureDays: 180,
};

export const DEFAULT_GATE: UpliftConfig['gate'] = {
  maxOpenAgentPrs: 2,
  requireProofSeal: true,
};

export type UpliftConfigParseResult =
  | { readonly ok: true; readonly config: UpliftConfig }
  | { readonly ok: false; readonly errors: readonly string[] };

/**
 * Parses uplift.config.json field by field. Missing sections and fields fall
 * back to the defaults; a field that is present with the wrong type is an
 * error, so a malformed config is reported instead of silently ignored.
 */
export function parseUpliftConfig(value: unknown): UpliftConfigParseResult {
  if (!isRecord(value)) {
    return { ok: false, errors: ['uplift.config.json must be a JSON object.'] };
  }
  const errors: string[] = [];

  if (value.schemaVersion !== 1) {
    errors.push(
      `schemaVersion must be 1 (found ${JSON.stringify(value.schemaVersion) ?? 'nothing'}).`
    );
  }
  if (value.projectName !== undefined && !isString(value.projectName)) {
    errors.push('projectName must be a string.');
  }

  const section = (name: string): Record<string, unknown> => {
    const raw = value[name];
    if (raw === undefined) return {};
    if (isRecord(raw)) return raw;
    errors.push(`${name} must be an object.`);
    return {};
  };

  const stringArray = (
    obj: Record<string, unknown>,
    sectionName: string,
    key: string,
    fallback: readonly string[]
  ): readonly string[] => {
    const raw = obj[key];
    if (raw === undefined) return fallback;
    if (isStringArray(raw)) return raw;
    errors.push(`${sectionName}.${key} must be an array of strings.`);
    return fallback;
  };

  const finiteNumber = (
    obj: Record<string, unknown>,
    sectionName: string,
    key: string,
    fallback: number
  ): number => {
    const raw = obj[key];
    if (raw === undefined) return fallback;
    if (isFiniteNumber(raw)) return raw;
    errors.push(`${sectionName}.${key} must be a number.`);
    return fallback;
  };

  const proofLock = section('proofLock');
  const limits = section('limits');
  const gate = section('gate');

  const requireProofSealRaw = gate.requireProofSeal;
  if (requireProofSealRaw !== undefined && !isBoolean(requireProofSealRaw)) {
    errors.push('gate.requireProofSeal must be a boolean.');
  }

  const config: UpliftConfig = {
    schemaVersion: 1,
    projectName: isString(value.projectName) ? value.projectName : '',
    proofLock: {
      harnessPaths: stringArray(
        proofLock,
        'proofLock',
        'harnessPaths',
        DEFAULT_HARNESS_PATHS
      ),
      testRoots: stringArray(
        proofLock,
        'proofLock',
        'testRoots',
        DEFAULT_TEST_ROOTS
      ),
      testFilePatterns: stringArray(
        proofLock,
        'proofLock',
        'testFilePatterns',
        DEFAULT_TEST_PATTERNS
      ),
    },
    limits: {
      securityDays: finiteNumber(
        limits,
        'limits',
        'securityDays',
        DEFAULT_LIMITS.securityDays
      ),
      bugDays: finiteNumber(limits, 'limits', 'bugDays', DEFAULT_LIMITS.bugDays),
      featureDays: finiteNumber(
        limits,
        'limits',
        'featureDays',
        DEFAULT_LIMITS.featureDays
      ),
    },
    gate: {
      maxOpenAgentPrs: finiteNumber(
        gate,
        'gate',
        'maxOpenAgentPrs',
        DEFAULT_GATE.maxOpenAgentPrs
      ),
      requireProofSeal: isBoolean(requireProofSealRaw)
        ? requireProofSealRaw
        : DEFAULT_GATE.requireProofSeal,
    },
  };

  return errors.length > 0 ? { ok: false, errors } : { ok: true, config };
}
