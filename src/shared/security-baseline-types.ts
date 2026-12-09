/**
 * Security baseline contracts: the five repository settings `gh secure`
 * (GitHubSecurityLab/gh-secure) turns on, read back without write access so
 * a scheduled job can warn when one drifts off.
 * Layer 0 (`src/shared/`).
 */

export const SECURITY_SETTING_IDS = [
  'branch-protection',
  'private-vulnerability-reporting',
  'secret-scanning',
  'dependabot',
  'code-scanning',
] as const;

export type SecuritySettingId = (typeof SECURITY_SETTING_IDS)[number];

/** `unknown` means the token could not read the setting, never that it is off. */
export type SecuritySettingState = 'on' | 'off' | 'unknown';

export interface SecuritySettingStatus {
  readonly id: SecuritySettingId;
  readonly title: string;
  readonly state: SecuritySettingState;
  readonly evidence: string;
}

/** `drift`: a setting is confirmed off. `incomplete`: none off, some unreadable. */
export type SecurityBaselineStatus = 'ok' | 'drift' | 'incomplete';

export interface SecurityBaselineReport {
  readonly schema_version: 1;
  readonly generated_at: string;
  readonly repository: string;
  readonly status: SecurityBaselineStatus;
  readonly settings: readonly SecuritySettingStatus[];
  readonly off: readonly SecuritySettingId[];
  readonly unknown: readonly SecuritySettingId[];
  /** The `gh secure` commands that turn the settings back on (needs admin). */
  readonly remediation: string;
}

/** One REST answer as the collector saw it (403/404 arrive with `ok: false`). */
export interface RawRestAnswer {
  readonly status: number;
  readonly ok: boolean;
  readonly data: unknown;
}

/** Everything the evaluator needs, gathered with read-only calls. */
export interface SecurityBaselineSignals {
  /** true protected, false unprotected, null unreadable. */
  readonly branchProtection: boolean | null;
  /** GET /repos/{r}: `security_and_analysis` appears only for admin-read tokens. */
  readonly repo: RawRestAnswer;
  /** GET /repos/{r}/private-vulnerability-reporting -> { enabled }. */
  readonly privateVulnerabilityReporting: RawRestAnswer;
  /** GET /repos/{r}/vulnerability-alerts -> 204 on, 404 off. */
  readonly vulnerabilityAlerts: RawRestAnswer;
  /** GET /repos/{r}/automated-security-fixes -> { enabled }. */
  readonly automatedSecurityFixes: RawRestAnswer;
  /** GET /repos/{r}/code-scanning/default-setup -> { state }. */
  readonly codeScanningDefaultSetup: RawRestAnswer;
  /** GET /repos/{r}/code-scanning/analyses?tool_name=CodeQL -> array. */
  readonly codeqlAnalyses: RawRestAnswer;
}
