/**
 * Reads the five `gh secure` settings with GET requests only, so the
 * scheduled drift check never needs a token that can change settings.
 * Layer 3 (`src/adapters/`).
 */
import { evaluateSecurityBaseline } from '../domain/security-baseline.ts';
import type {
  RawRestAnswer,
  SecurityBaselineReport,
  SecurityBaselineSignals,
} from '../shared/security-baseline-types.ts';
import { isRecord } from '../shared/contracts.ts';
import type { GitHubClient } from './github-client.ts';
import { rulesetProtects } from './github-collector.ts';

/** A GET that cannot throw: any unexpected HTTP error reads as "unknown" (status 0). */
async function read(client: GitHubClient, endpoint: string): Promise<RawRestAnswer> {
  try {
    return await client.restWithStatus(endpoint);
  } catch {
    return { status: 0, ok: false, data: null };
  }
}

export async function collectSecurityBaselineSignals(
  client: GitHubClient,
  repository: string,
  fallbackBranch: string
): Promise<SecurityBaselineSignals> {
  // The repository's own default branch wins over the caller's guess.
  const repo = await read(client, `/repos/${repository}`);
  const reported =
    repo.ok && isRecord(repo.data) && typeof repo.data.default_branch === 'string'
      ? repo.data.default_branch
      : '';
  const branch = encodeURIComponent(reported || fallbackBranch);
  const [
    protection,
    rules,
    privateVulnerabilityReporting,
    vulnerabilityAlerts,
    automatedSecurityFixes,
    codeScanningDefaultSetup,
    codeqlAnalyses,
  ] = await Promise.all([
    read(client, `/repos/${repository}/branches/${branch}/protection`),
    read(client, `/repos/${repository}/rules/branches/${branch}`),
    read(client, `/repos/${repository}/private-vulnerability-reporting`),
    read(client, `/repos/${repository}/vulnerability-alerts`),
    read(client, `/repos/${repository}/automated-security-fixes`),
    read(client, `/repos/${repository}/code-scanning/default-setup`),
    read(
      client,
      `/repos/${repository}/code-scanning/analyses?tool_name=CodeQL&per_page=1`
    ),
  ]);
  // Same rule as the audit: a ruleset counts, legacy 404 means unprotected,
  // anything else (403) means the token cannot tell.
  const branchProtection =
    protection.ok || rulesetProtects(rules.ok ? rules.data : null)
      ? true
      : protection.status === 404
        ? false
        : null;
  return {
    branchProtection,
    repo,
    privateVulnerabilityReporting,
    vulnerabilityAlerts,
    automatedSecurityFixes,
    codeScanningDefaultSetup,
    codeqlAnalyses,
  };
}

export async function collectSecurityBaseline(
  client: GitHubClient,
  repository: string,
  defaultBranch: string,
  now = new Date()
): Promise<SecurityBaselineReport> {
  const signals = await collectSecurityBaselineSignals(client, repository, defaultBranch);
  return evaluateSecurityBaseline(repository, signals, now);
}
