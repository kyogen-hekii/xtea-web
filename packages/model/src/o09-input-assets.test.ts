import { afterEach, expect, test } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { readO09CapturedInput } from '../../../tests/fixtures/o09-captured-input';

type Subject = Record<string, unknown> & { o09Provenance: Record<string, unknown> };
const inputs = [
  ['docs/inventory/driver-api-core-1113a-reference.json', 'tests/fixtures/o09-api-core-input.xml'],
  [
    'docs/inventory/driver-session-scalars-1113a-reference.json',
    'tests/fixtures/o09-session-scalars-input.xml',
  ],
] as const;
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
const hashes = (v: Subject) => v.o09Provenance.inputAssetHashes as Record<string, unknown>;
const snapshots = (v: Subject) =>
  v.o09Provenance.inputSnapshots as { path: string; snapshot: string; sha256: string }[];
function fixture(file: string, input: string) {
  const value = JSON.parse(readFileSync(file, 'utf8')) as Subject;
  const root = mkdtempSync(join(tmpdir(), 'o09-input-assets-'));
  directories.push(root);
  const probe = value.o09Provenance.probe as { snapshot: string; path: string };
  for (const path of [
    input,
    snapshots(value)[0]!.snapshot,
    probe.snapshot,
    probe.path,
    'tools/verify-driver-reference.ts',
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(path, join(root, path));
  }
  return { root, value };
}
function read(value: Subject, input: string, root: string) {
  return readO09CapturedInput(
    value as unknown as Parameters<typeof readO09CapturedInput>[0],
    input,
    root,
  );
}
for (const [file, input] of inputs) {
  test(`RV06 immutable input qualifies ${input}`, () => {
    const { root, value } = fixture(file, input),
      original = readFileSync(input, 'utf8');
    expect(provenanceErrors(root, value)).toEqual([]);
    expect(read(value, input, root)).toBe(original);
    // Later producer input edits cannot silently alter the historical Web consumer.
    writeFileSync(join(root, input), 'later XML producer revision');
    expect(provenanceErrors(root, value)).toEqual([]);
    expect(read(value, input, root)).toBe(original);
  });
  const mutations: [string, (v: Subject, root: string) => void, string][] = [
    [
      'changed snapshot bytes',
      (v, r) => writeFileSync(join(r, snapshots(v)[0]!.snapshot), 'changed XML'),
      'stale captured input',
    ],
    [
      'missing snapshot bytes',
      (v, r) => rmSync(join(r, snapshots(v)[0]!.snapshot)),
      'missing captured input',
    ],
    [
      'mismatched hash',
      (v) => {
        hashes(v)[input] = '0'.repeat(64);
      },
      'captured input snapshot/hash differs',
    ],
    [
      'missing hash',
      (v) => {
        delete hashes(v)[input];
      },
      'captured input snapshot/hash differs',
    ],
    [
      'null hash',
      (v) => {
        hashes(v)[input] = null;
      },
      'missing or malformed captured input asset hash',
    ],
    [
      'short hash',
      (v) => {
        hashes(v)[input] = 'abc';
      },
      'missing or malformed captured input asset hash',
    ],
    [
      'non-string hash',
      (v) => {
        hashes(v)[input] = 42;
      },
      'missing or malformed captured input asset hash',
    ],
    [
      'array manifest',
      (v) => {
        v.o09Provenance.inputAssetHashes = [];
      },
      'invalid captured input asset hashes',
    ],
    [
      'null manifest',
      (v) => {
        v.o09Provenance.inputAssetHashes = null;
      },
      'invalid captured input asset hashes',
    ],
    [
      'missing manifest',
      (v) => {
        delete v.o09Provenance.inputAssetHashes;
      },
      'captured input snapshot/hash differs',
    ],
    [
      'conflicting manifests',
      (v) => {
        v.inputSha256 = { [input]: 'f'.repeat(64) };
      },
      'conflicting captured input hash',
    ],
    [
      'conflicting prior evidence cannot overwrite asset hash',
      (v) => {
        v.hashes = { priorU17Evidence: { path: input, sha256: hashes(v)[input] } };
        hashes(v)[input] = '0'.repeat(64);
      },
      'conflicting captured input hash',
    ],
    [
      'mismatched snapshot hash',
      (v) => {
        snapshots(v)[0]!.sha256 = 'a'.repeat(64);
      },
      'captured input snapshot/hash differs',
    ],
    [
      'malformed snapshot',
      (v) => {
        v.o09Provenance.inputSnapshots = [null];
      },
      'invalid captured input snapshot',
    ],
    [
      'malformed snapshot hash',
      (v) => {
        snapshots(v)[0]!.sha256 = 'bad';
      },
      'invalid captured input snapshot',
    ],
    [
      'malformed snapshot list',
      (v) => {
        v.o09Provenance.inputSnapshots = false;
      },
      'invalid captured input snapshots',
    ],
    [
      'duplicate snapshot',
      (v) => {
        snapshots(v).push({ ...snapshots(v)[0]! });
      },
      'captured input snapshot/hash differs',
    ],
    [
      'additional missing asset',
      (v) => {
        hashes(v)['tests/fixtures/missing.xml'] = 'b'.repeat(64);
      },
      'missing captured input: tests/fixtures/missing.xml',
    ],
    [
      'additional malformed asset',
      (v) => {
        hashes(v)['tests/fixtures/extra.xml'] = 'invalid';
      },
      'missing or malformed captured input asset hash: tests/fixtures/extra.xml',
    ],
  ];
  for (const [name, mutate, error] of mutations)
    test(`RV06 ${input} rejects ${name}`, () => {
      const { root, value } = fixture(file, input);
      mutate(value, root);
      expect(provenanceErrors(root, value).join('\n')).toContain(error);
      if (name === 'changed snapshot bytes' || name === 'missing snapshot bytes')
        expect(() => read(value, input, root)).toThrow();
    });
  test(`RV06 live input without historical snapshot rejects changed/missing ${input}`, () => {
    const { root, value } = fixture(file, input);
    delete value.o09Provenance.inputSnapshots;
    expect(provenanceErrors(root, value)).toEqual([]);
    writeFileSync(join(root, input), 'changed live XML');
    expect(provenanceErrors(root, value)).toContain('stale captured input: ' + input);
    expect(() => read(value, input, root)).toThrow('Stale captured input');
    rmSync(join(root, input));
    expect(provenanceErrors(root, value)).toContain('missing captured input: ' + input);
  });
}
