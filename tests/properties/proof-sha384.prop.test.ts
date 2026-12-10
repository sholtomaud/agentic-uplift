import assert from 'node:assert/strict';
import test from 'node:test';
import { sha384Text } from '../../src/core/proof-io.ts';
import {
  checkProofLockInvariants,
  sealProofLockfile,
  verifySnapshotAgainstLock,
} from '../../src/domain/proof-verifier.ts';
import { isProofLockfile } from '../../src/shared/proof-types.ts';
import { assertProperty } from '../lib/property.ts';

test('property: any SHA-384 lockfile satisfies invariants and rejects unauthorized single-file tamper', () => {
  assertProperty(
    'proof-lock-sha384-tamper-resistance',
    {
      sample: (rng) => {
        const count = rng.int(1, 6);
        const byPath = new Map<
          string,
          { readonly path: string; readonly zone: 'harness' | 'tests'; readonly content: string }
        >();
        for (let i = 0; i < count; i += 1) {
          const idx = rng.int(1, 50);
          const zone = rng.bool() ? ('harness' as const) : ('tests' as const);
          const filePath =
            zone === 'harness' ? `scripts/h${idx}.ts` : `tests/t${idx}.test.ts`;
          byPath.set(filePath, {
            path: filePath,
            zone,
            content: `content-${idx}-${rng.int(0, 9999)}`,
          });
        }
        return {
          files: [...byPath.values()],
          floors: {
            minUnitTests: rng.int(0, 50),
            minPropertyTests: rng.int(0, 20),
            minArchRules: rng.int(0, 15),
            maxSkippedTests: rng.int(0, 3),
          },
          tamperIdx: rng.int(0, Math.max(0, byPath.size - 1)),
        };
      },
    },
    ({ files, floors, tamperIdx }) => {
      const entries = files.map((f) => ({
        path: f.path,
        zone: f.zone,
        digest: sha384Text(f.content),
      }));
      const lock = sealProofLockfile(entries, floors, 'sha384', sha384Text);
      assert.ok(isProofLockfile(JSON.parse(JSON.stringify(lock))));
      assert.deepEqual(checkProofLockInvariants(lock, sha384Text), []);

      const clean = new Map(entries.map((e) => [e.path, e.digest]));
      assert.equal(
        verifySnapshotAgainstLock(
          { lock, lockedFileHashes: clean, currentTestFiles: [] },
          sha384Text
        ).ok,
        true
      );

      const target = lock.files[tamperIdx % lock.files.length];
      const tampered = new Map(clean);
      tampered.set(target.path, sha384Text('mutated-by-unsupervised-agent'));
      assert.equal(
        verifySnapshotAgainstLock(
          { lock, lockedFileHashes: tampered, currentTestFiles: [] },
          sha384Text
        ).ok,
        false
      );
    },
    { runs: 120 }
  );
});
