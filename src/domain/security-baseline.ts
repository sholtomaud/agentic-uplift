/**
 * Pure evaluation of the five `gh secure` settings from read-only REST
 * answers. A setting is `off` only when an answer proves it; anything the
 * token cannot see is `unknown`, so a least-privilege job never raises a
 * false alarm.
 * Layer 1 (`src/domain/`).
 */
import { isRecord } from '../shared/contracts.ts';
import type {
  RawRestAnswer,
  SecurityBaselineReport,
  SecurityBaselineSignals,
  SecuritySettingId,
  SecuritySettingState,
  SecuritySettingStatus,
} from '../shared/security-baseline-types.ts';

const ADMIN_READ_HINT =
  'Unreadable with this token: it needs Administration: read. Store a read-only fine-grained token as the SECURITY_BASELINE_TOKEN secret to check it.';

export const SECURITY_SETTING_TITLES: Readonly<Record<SecuritySettingId, string>> = {
  'branch-protection': 'Branch protection',
  'private-vulnerability-reporting': 'Private vulnerability reporting',
  'secret-scanning': 'Secret scanning with push protection',
  dependabot: 'Dependabot alerts and security updates',
  'code-scanning': 'Code scanning with CodeQL',
};

/** gh secure's short feature names, for a targeted remediation command. */
const GH_SECURE_FEATURE: Readonly<Record<SecuritySettingId, string>> = {
  'branch-protection': 'branch-protection',
  'private-vulnerability-reporting': 'vulnerability-reporting',
  'secret-scanning': 'secret-scanning',
  dependabot: 'dependabot',
  'code-scanning': 'code-scanning',
};

export const GH_SECURE_INSTALL = 'gh extension install GitHubSecurityLab/gh-secure';

function status(
  id: SecuritySettingId,
  state: SecuritySettingState,
  evidence: string
): SecuritySettingStatus {
  return { id, title: SECURITY_SETTING_TITLES[id], state, evidence };
}

/** `security_and_analysis.<key>.status` as on/off, or null when absent. */
function analysisFlag(repo: RawRestAnswer, key: string): boolean | null {
  if (!repo.ok || !isRecord(repo.data)) return null;
  const sa = repo.data.security_and_analysis;
  if (!isRecord(sa)) return null;
  const entry = sa[key];
  if (!isRecord(entry)) return null;
  if (entry.status === 'enabled') return true;
  if (entry.status === 'disabled') return false;
  return null;
}

function enabledFlag(answer: RawRestAnswer): boolean | null {
  return answer.ok && isRecord(answer.data) && typeof answer.data.enabled === 'boolean'
    ? answer.data.enabled
    : null;
}

/**
 * The token has admin read when GitHub shows it `security_and_analysis` or
 * the vulnerability-reporting setting. Only then is a 404 from an
 * admin-only endpoint a real "off" rather than a hidden resource.
 */
function hasAdminRead(signals: SecurityBaselineSignals): boolean {
  return (
    (signals.repo.ok &&
      isRecord(signals.repo.data) &&
      isRecord(signals.repo.data.security_and_analysis)) ||
    enabledFlag(signals.privateVulnerabilityReporting) !== null
  );
}

function both(a: boolean | null, b: boolean | null): SecuritySettingState {
  if (a === false || b === false) return 'off';
  if (a === true && b === true) return 'on';
  return 'unknown';
}

function evaluateBranchProtection(s: SecurityBaselineSignals): SecuritySettingStatus {
  const id = 'branch-protection';
  if (s.branchProtection === true) {
    return status(id, 'on', 'The default branch has branch protection or a ruleset requiring pull requests or status checks.');
  }
  if (s.branchProtection === false) {
    return status(id, 'off', 'The default branch has no branch protection and no ruleset requiring pull requests or status checks.');
  }
  return status(id, 'unknown', ADMIN_READ_HINT);
}

function evaluatePrivateReporting(s: SecurityBaselineSignals): SecuritySettingStatus {
  const id = 'private-vulnerability-reporting';
  const enabled = enabledFlag(s.privateVulnerabilityReporting);
  if (enabled === true) return status(id, 'on', 'Private vulnerability reporting is enabled.');
  if (enabled === false) return status(id, 'off', 'Private vulnerability reporting is disabled.');
  return status(id, 'unknown', ADMIN_READ_HINT);
}

function evaluateSecretScanning(s: SecurityBaselineSignals): SecuritySettingStatus {
  const id = 'secret-scanning';
  const scanning = analysisFlag(s.repo, 'secret_scanning');
  const push = analysisFlag(s.repo, 'secret_scanning_push_protection');
  const state = both(scanning, push);
  if (state === 'on') return status(id, 'on', 'Secret scanning and push protection are enabled.');
  if (state === 'off') {
    const off = [scanning === false ? 'secret scanning' : '', push === false ? 'push protection' : '']
      .filter(Boolean)
      .join(' and ');
    return status(id, 'off', `Disabled: ${off}.`);
  }
  return status(id, 'unknown', ADMIN_READ_HINT);
}

function evaluateDependabot(s: SecurityBaselineSignals): SecuritySettingStatus {
  const id = 'dependabot';
  const admin = hasAdminRead(s);
  const alerts =
    s.vulnerabilityAlerts.ok
      ? true
      : s.vulnerabilityAlerts.status === 404 && admin
        ? false
        : null;
  const updates =
    enabledFlag(s.automatedSecurityFixes) ?? analysisFlag(s.repo, 'dependabot_security_updates');
  const state = both(alerts, updates);
  if (state === 'on') return status(id, 'on', 'Dependabot alerts and security updates are enabled.');
  if (state === 'off') {
    const off = [alerts === false ? 'Dependabot alerts' : '', updates === false ? 'Dependabot security updates' : '']
      .filter(Boolean)
      .join(' and ');
    return status(id, 'off', `Disabled: ${off}.`);
  }
  return status(id, 'unknown', ADMIN_READ_HINT);
}

function evaluateCodeScanning(s: SecurityBaselineSignals): SecuritySettingStatus {
  const id = 'code-scanning';
  const setup = s.codeScanningDefaultSetup;
  const setupState = setup.ok && isRecord(setup.data) ? setup.data.state : undefined;
  const analyses = s.codeqlAnalyses;
  const hasAnalyses = analyses.ok && Array.isArray(analyses.data) && analyses.data.length > 0;
  if (setupState === 'configured') {
    return status(id, 'on', 'CodeQL default setup is configured.');
  }
  if (hasAnalyses) {
    return status(id, 'on', 'CodeQL has uploaded code scanning analyses.');
  }
  const noAnalyses =
    analyses.status === 404 || (analyses.ok && Array.isArray(analyses.data));
  if (noAnalyses && (setupState === 'not-configured' || setupState === undefined)) {
    return status(id, 'off', 'No CodeQL analyses exist and default setup is not configured.');
  }
  return status(id, 'unknown', 'Unreadable with this token: it needs security-events: read.');
}

export function remediationCommand(
  repository: string,
  off: readonly SecuritySettingId[]
): string {
  const features = off.map((id) => GH_SECURE_FEATURE[id]).join(' ');
  const scope = `--repo ${repository}${features ? ` ${features}` : ''}`;
  return [
    GH_SECURE_INSTALL,
    `gh secure ${scope} --dry-run`,
    `gh secure ${scope} --yes`,
  ].join('\n');
}

export function evaluateSecurityBaseline(
  repository: string,
  signals: SecurityBaselineSignals,
  now: Date
): SecurityBaselineReport {
  const settings = [
    evaluateBranchProtection(signals),
    evaluatePrivateReporting(signals),
    evaluateSecretScanning(signals),
    evaluateDependabot(signals),
    evaluateCodeScanning(signals),
  ];
  const off = settings.filter((x) => x.state === 'off').map((x) => x.id);
  const unknown = settings.filter((x) => x.state === 'unknown').map((x) => x.id);
  return {
    schema_version: 1,
    generated_at: now.toISOString().replace(/\.\d+Z$/, 'Z'),
    repository,
    status: off.length > 0 ? 'drift' : unknown.length > 0 ? 'incomplete' : 'ok',
    settings,
    off,
    unknown,
    remediation: remediationCommand(repository, off),
  };
}

/** One-line state summary for the cockpit's manual task card. */
export function summarizeSecuritySettings(
  settings: readonly SecuritySettingStatus[]
): string {
  const group = (state: SecuritySettingState): string =>
    settings
      .filter((x) => x.state === state)
      .map((x) => x.title)
      .join(', ');
  return (['off', 'unknown', 'on'] as const)
    .map((state) => [state, group(state)] as const)
    .filter(([, titles]) => titles !== '')
    .map(([state, titles]) => `${state === 'unknown' ? 'Unreadable' : state === 'off' ? 'Off' : 'On'}: ${titles}.`)
    .join(' ');
}

/** Markdown body for the drift issue the scheduled workflow opens or updates. */
export function renderSecurityDriftIssue(report: SecurityBaselineReport): string {
  const icon: Readonly<Record<SecuritySettingState, string>> = {
    on: 'on',
    off: '**OFF**',
    unknown: 'unknown',
  };
  return [
    `The weekly security settings check found ${report.off.length} of the five \`gh secure\` settings switched off in \`${report.repository}\` (checked ${report.generated_at}).`,
    '',
    '| Setting | State | Evidence |',
    '| --- | --- | --- |',
    ...report.settings.map((x) => `| ${x.title} | ${icon[x.state]} | ${x.evidence.replace(/\|/g, '\\|')} |`),
    '',
    'Turn them back on from a machine with admin access to the repository:',
    '',
    '```sh',
    report.remediation,
    '```',
    '',
    'This issue is updated by `.github/workflows/security-baseline.yml`, which only reads settings. It closes itself once every setting is back on.',
  ].join('\n');
}
