import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeCiHealth } from '../../src/domain/metrics.ts';
import type { RawCiRunSample } from '../../src/domain/metrics.ts';

function run(workflowName: string, conclusion: string | null): RawCiRunSample {
  return { workflowName, conclusion };
}

test('skipped runs neither fail CI health nor count toward the pass rate', () => {
  const ci = computeCiHealth([
    run('Agent triage', 'skipped'),
    run('CI', 'success'),
    run('Agent triage', 'skipped'),
    run('CI', 'success'),
  ]);
  assert.deepEqual(ci.failing_workflows, []);
  assert.equal(ci.total_runs, 2);
  assert.equal(ci.pass_rate, 1);
});

test('a workflow whose latest real run failed is still failing behind a skipped run', () => {
  const ci = computeCiHealth([
    run('CI', 'skipped'),
    run('CI', 'failure'),
    run('Docs', 'success'),
  ]);
  assert.deepEqual(ci.failing_workflows, ['CI']);
  assert.equal(ci.pass_rate, 0.5);
});

test('a workflow with only skipped runs reports no pass rate', () => {
  const ci = computeCiHealth([run('Agent triage', 'skipped')]);
  assert.equal(ci.pass_rate, null);
  assert.deepEqual(ci.failing_workflows, []);
});
