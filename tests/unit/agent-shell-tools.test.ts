import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeWorkflowJobs } from '../../src/domain/workflow-jobs.ts';

function agentJob(withLines: string): string {
  return `on: issues
jobs:
  agent:
    runs-on: ubuntu-latest
    steps:
      - uses: anthropics/claude-code-action@0000000000000000000000000000000000000000
        with:
          anthropic_api_key: \${{ secrets.ANTHROPIC_API_KEY }}
${withLines}
`;
}

test('a Bash tool that is only disallowed does not count as granted', () => {
  for (const line of [
    "          claude_args: '--disallowedTools Bash'",
    '          claude_args: --disallowedTools "Bash"',
    '          claude_args: --disallowedTools=Bash',
    '          disallowed_tools: Bash',
  ]) {
    const [job] = summarizeWorkflowJobs(agentJob(line));
    assert.equal(job.agentShellTools, false, line);
  }
});

test('Bash granted alongside a disallowed list still counts', () => {
  for (const line of [
    "          claude_args: '--disallowedTools WebFetch --allowedTools Bash(git:*)'",
    "          claude_args: '--disallowedTools Bash --dangerously-skip-permissions'",
    '          allowed_tools: Bash',
  ]) {
    const [job] = summarizeWorkflowJobs(agentJob(line));
    assert.equal(job.agentShellTools, true, line);
  }
});
