import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  readUpliftConfig,
  requireValidUpliftConfig,
  verifyRepositoryProof,
} from '../../src/core/proof-io.ts';
import {
  DEFAULT_GATE,
  DEFAULT_LIMITS,
  DEFAULT_TEST_ROOTS,
  parseUpliftConfig,
} from '../../src/shared/contracts.ts';

function tempRepo(config: string | null): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uplift-config-'));
  if (config !== null) {
    fs.writeFileSync(path.join(root, 'uplift.config.json'), config);
  }
  return root;
}

test('parseUpliftConfig fills missing sections and fields with defaults', () => {
  const res = parseUpliftConfig({
    schemaVersion: 1,
    projectName: 'demo',
    proofLock: { harnessPaths: ['ci.yml'] },
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.deepEqual(res.config.proofLock.harnessPaths, ['ci.yml']);
  assert.deepEqual(res.config.proofLock.testRoots, DEFAULT_TEST_ROOTS);
  assert.deepEqual(res.config.limits, DEFAULT_LIMITS);
  assert.deepEqual(res.config.gate, DEFAULT_GATE);
});

test('parseUpliftConfig keeps every declared field of a full config', () => {
  const full = {
    schemaVersion: 1,
    projectName: 'demo',
    proofLock: {
      harnessPaths: ['a'],
      testRoots: ['spec'],
      testFilePatterns: ['.spec.ts'],
    },
    limits: { securityDays: 1, bugDays: 2, featureDays: 3 },
    gate: { maxOpenAgentPrs: 5, requireProofSeal: false },
  };
  const res = parseUpliftConfig(full);
  assert.deepEqual(res, { ok: true, config: full });
});

test('parseUpliftConfig names every malformed field instead of ignoring the file', () => {
  const res = parseUpliftConfig({
    schemaVersion: 2,
    proofLock: { harnessPaths: 'ci.yml', testRoots: [1] },
    limits: { bugDays: '30' },
    gate: { requireProofSeal: 'yes' },
  });
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.deepEqual(res.errors, [
    'schemaVersion must be 1 (found 2).',
    'gate.requireProofSeal must be a boolean.',
    'proofLock.harnessPaths must be an array of strings.',
    'proofLock.testRoots must be an array of strings.',
    'limits.bugDays must be a number.',
  ]);
});

test('parseUpliftConfig rejects a non-object section', () => {
  const res = parseUpliftConfig({ schemaVersion: 1, gate: [] });
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.deepEqual(res.errors, ['gate must be an object.']);
});

test('readUpliftConfig distinguishes missing, valid and malformed files', () => {
  assert.deepEqual(readUpliftConfig(tempRepo(null)), { status: 'missing' });
  assert.equal(
    readUpliftConfig(tempRepo('{"schemaVersion":1}')).status,
    'ok'
  );
  const badJson = readUpliftConfig(tempRepo('{ not json'));
  assert.equal(badJson.status, 'invalid');
  const badField = readUpliftConfig(
    tempRepo('{"schemaVersion":1,"proofLock":{"testRoots":"tests"}}')
  );
  assert.deepEqual(badField, {
    status: 'invalid',
    errors: ['proofLock.testRoots must be an array of strings.'],
  });
});

test('requireValidUpliftConfig refuses to fall back to defaults', () => {
  assert.throws(
    () => requireValidUpliftConfig(tempRepo('{"schemaVersion":1,"gate":1}')),
    /gate must be an object/
  );
  assert.equal(requireValidUpliftConfig(tempRepo(null)), null);
});

test('proof check reports a malformed uplift.config.json as a violation', () => {
  const root = tempRepo('{"schemaVersion":1,"proofLock":{"testRoots":"tests"}}');
  const report = verifyRepositoryProof(root);
  assert.equal(report.ok, false);
  assert.ok(
    report.violations.some(
      (v) =>
        v.code === 'invalid-config' &&
        v.path === 'uplift.config.json' &&
        v.message.includes('proofLock.testRoots')
    )
  );
});
