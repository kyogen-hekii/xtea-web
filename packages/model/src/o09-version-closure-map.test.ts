import { expect, test } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import map from '../../../docs/inventory/o09-version-closure-map.json';
import manifest from '../../../docs/inventory/sources.json';
import { pointer, provenanceErrors, sha256 } from '../../../tools/o09-comparison';
import { captureCommandErrors } from '../../../tools/o09-capture-command';
import { inspectO09Fonts } from '../../../tests/fixtures/o09-font-inspection';
import {
  outputImagePositions,
  nativeOutputBarcodePayload,
} from '../../../tests/fixtures/o09-output-fields-inspection';
import { inspectO09Xlsx } from '../../../tests/fixtures/o09-output-inspection';
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
test('W01 exactly six domains preserve pins, all four classifications and explicit next pointers', () => {
  expect(map.domains.map((d) => d.id)).toEqual([
    'call',
    'numbering',
    'Evaluator',
    'events',
    'report',
    'relationship',
  ]);
  expect(map.distribution).toEqual(manifest.distribution);
  expect(map.publicSourcePins).toEqual(manifest.publicSourcePins);
  expect(sha256(readFileSync(map.sourceManifest.file))).toBe(map.sourceManifest.sha256);
  expect(map.purpose).toContain('NOT');
  type Row = (typeof map.domains)[number]['rows'][number];
  const rows = map.domains.flatMap<Row>((d) => d.rows);
  expect(new Set(rows.map((r) => r.classification))).toEqual(
    new Set(['same', 'different', 'unverified', 'after-M1']),
  );
  expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  for (const d of map.domains) {
    expect(d.rows.length).toBeGreaterThan(0);
    for (const r of d.rows) {
      expect(r.scope.length).toBeGreaterThan(40);
      expect(r.next.owner).not.toBe('');
      expect(r.next.scope).not.toBe('');
      expect(r.next.pointer).toMatch(/^(planned:|docs\/inventory\/)/);
      if (r.classification === 'after-M1') {
        if (r.next.owner === 'X2') {
          expect(d.id).toBe('relationship');
        } else {
          // The coordinator's 2026-11-25 D21(a) deferral: an uncaptured original
          // comparison kept visible, never open Web work named as the next capture.
          expect(r.next.owner).toBe('D21');
          expect(r.basis).toBe('uncaptured-original');
          expect(r.next.pointer.startsWith('planned:')).toBe(true);
        }
      }
      if ('webBoundary' in r && r.webBoundary) {
        // A recorded Web non-comparison boundary is attached to a measured row and
        // stays a recorded fact - never an unverified row whose next work is a Web
        // counterpart capture, and never mixed into the D21 remainder rows.
        expect(r.classification).toBe('same');
        expect(r.webBoundary.record).toBe('non-comparison');
        expect(r.webBoundary.scope.length).toBeGreaterThan(40);
        expect(r.webBoundary.reader.endsWith('.test.ts')).toBe(true);
        expect(existsSync(r.webBoundary.reader)).toBe(true);
        expect(r.webBoundary.scope).toContain('non-comparison');
      }
      if (r.next.pointer.startsWith('docs/')) {
        const [file, p] = r.next.pointer.split('#');
        expect(pointer(read(file!), p!)).toBeDefined();
      }
    }
  }
});
test('W01 exact help/source positions are hash-bound to the existing version manifest', () => {
  for (const d of map.domains)
    for (const r of d.rows) {
      expect(r.help.length).toBeGreaterThan(0);
      expect(r.sources.length).toBeGreaterThan(0);
      for (const citation of [...r.help, ...r.sources]) {
        const entry = manifest.items.find((x) => x.id === citation.id);
        expect(entry, citation.id).toBeDefined();
        expect(citation.sha256).toBe(entry!.sha256);
        expect(citation.start).toBeGreaterThan(0);
        expect(citation.end).toBeGreaterThanOrEqual(citation.start);
      }
      for (const source of r.sources) {
        const project = source.id.split('/')[0]! as keyof typeof manifest.publicSourcePins;
        expect(source.pin).toBe(manifest.publicSourcePins[project].commit);
        expect(source.version).toBe(manifest.publicSourcePins[project].version);
      }
    }
});
for (const d of map.domains)
  test(`W01 ${d.id} captured branches classify only measured projections`, () => {
    for (const row of d.rows)
      for (const c of row.captures) {
        const value = read(c.file);
        expect(sha256(readFileSync(c.file))).toBe(c.sha256);
        const { o09Provenance: _o09Provenance, ...payload } = value;
        expect(sha256(JSON.stringify(payload))).toBe(c.payloadSha256);
        expect(value.o09Provenance.versions).toEqual(c.versions);
        expect(value.o09Provenance.probe).toEqual(c.probe);
        expect(c.versions).toEqual({ binary: '1.3.36', pinned: '1.3.34' });
        expect(c.exactCommandKnown).toBe(captureCommandErrors(value).length === 0);
        for (const p of c.pointers) expect(pointer(value, p)).toBeDefined();
        if (row.classification === 'same' && c.projection === 'exact-json')
          for (const p of c.pointers.filter((p) => p.startsWith('/binary/')))
            expect(pointer(value, p.replace('/binary/', '/pinned/')), c.file + p).toEqual(
              pointer(value, p),
            );
        if (c.projection === 'read-semantic-json' || c.projection === 'write-semantic-json') {
          expect(row.classification).toBe('same');
          expect(c.exactCommandKnown).toBe(true);
          const [binary, pinned] = c.pointers.map((at) => pointer(value, at));
          expect(c.pointers[1]).toBe(c.pointers[0]!.replace('/binary/', '/pinned/'));
          const project = (items: unknown) => {
            expect(Array.isArray(items)).toBe(true);
            return (items as Record<string, unknown>[]).map(
              ({ exceptionTrace, notificationStacks, ...item }) => {
                expect(typeof exceptionTrace).toBe('string');
                expect(notificationStacks).toHaveLength(item.notifications as number);
                if (c.projection === 'read-semantic-json') expect(item.rootException).toBe('');
                return item;
              },
            );
          };
          expect(project(binary)).toEqual(project(pinned));
        }
        if (c.projection === 'removal-semantic-json') {
          expect(row.classification).toBe('same');
          expect(c.exactCommandKnown).toBe(true);
          const [binary, pinned] = c.pointers.map((at) => pointer(value, at));
          const project = (items: unknown) => {
            expect(Array.isArray(items)).toBe(true);
            return (items as RemovalVersionCase[]).map(projectRemoval);
          };
          expect(project(binary)).toEqual(project(pinned));
        }
        if (c.projection === 'different-json') {
          expect(row.classification).toBe('different');
          expect(
            c.pointers
              .filter((p) => p.startsWith('/binary/'))
              .every(
                (p) =>
                  !isDeepStrictEqual(
                    pointer(value, p),
                    pointer(value, p.replace('/binary/', '/pinned/')),
                  ),
              ),
          ).toBe(true);
          expect(c.exactCommandKnown).toBe(false);
        }
      }
  });
test('W01 continuation binds all six current owner cohorts to explicit version projections', () => {
  const expected = [
    [
      'call',
      'xf100-single-and-null-menu-1118c',
      'selection-null-menu',
      'selectionNullMenu',
      12,
      'exact-json',
    ],
    [
      'call',
      'xf100-single-and-null-menu-1118c',
      'single-selection-actions',
      'singleSelectionActions',
      68,
      'exact-json',
    ],
    [
      'call',
      'local-generated-jdbc-read-1118c',
      'jdbc-read-endings',
      'jdbcReadEndings',
      34,
      'read-semantic-json',
    ],
    [
      'events',
      'actual-reference-and-as-1118c',
      'reference-phase-endings',
      'referencePhaseEndings',
      166,
      'read-semantic-json',
    ],
    [
      'events',
      'actual-reference-and-as-1118c',
      'detail-reference-endings',
      'detailReferenceEndings',
      80,
      'read-semantic-json',
    ],
    [
      'events',
      'actual-reference-and-as-1118c',
      'write-summary-endings',
      'writeSummaryEndings',
      24,
      'write-semantic-json',
    ],
  ] as const;
  const linked = map.domains.flatMap((d) =>
    d.rows
      .filter((r) => r.id.endsWith('-1118c'))
      .flatMap((r) => [...r.captures].map((c) => c.file)),
  );
  expect(linked).toHaveLength(expected.length);
  for (const [domain, id, slug, root, count, projection] of expected) {
    const file = `docs/inventory/driver-${slug}-1118-reference.json`;
    const row = map.domains.find((d) => d.id === domain)!.rows.find((r) => r.id === id)!;
    expect(row.classification).toBe('same');
    const captures = row.captures.filter((c) => c.file === file);
    expect(captures).toHaveLength(1);
    expect(captures[0]!.exactCommandKnown).toBe(true);
    expect(captures[0]!.pointers).toEqual([`/binary/${root}`, `/pinned/${root}`]);
    expect(captures[0]!.projection).toBe(projection);
    const raw = read(file);
    expect(raw.binary[root]).toHaveLength(count);
    expect(raw.pinned[root]).toHaveLength(count);
  }
});
type Choice = { reply: string; options: string | null; stack: string | null };
type RemovalVersionCase = Record<string, unknown> & {
  exceptionTrace: string;
  choiceStack: string;
  stages: (Record<string, unknown> & {
    state: Record<string, unknown> & { scriptedChoice: Choice };
  })[];
};
function projectRemoval({ exceptionTrace, choiceStack, stages, ...item }: RemovalVersionCase) {
  expect(typeof exceptionTrace).toBe('string');
  expect(choiceStack).toContain('xeadDriver.XF310.removeRow(');
  return {
    ...item,
    stages: stages.map(({ state, ...stage }, index) => {
      const { stack, ...choice } = state.scriptedChoice;
      if (index === 1) expect(stack).toBe(choiceStack);
      else expect(stack).toBeNull();
      return { ...stage, state: { ...state, scriptedChoice: choice } };
    }),
  };
}
test('W01 additional owner cohorts bind exact current captures, case counts and original projections', () => {
  const expected = [
    [
      'call',
      'generated-write-and-sublist-outcomes-1118d',
      'jdbc-write-endings',
      'jdbcWriteEndings',
      8,
      'write-semantic-json',
    ],
    [
      'call',
      'generated-write-and-sublist-outcomes-1118d',
      'batch-update-endings',
      'batchUpdateEndings',
      8,
      'write-semantic-json',
    ],
    [
      'events',
      'checked-removal-and-twenty-tab-1118d',
      'check-summary-endings',
      'checkSummaryEndings',
      24,
      'write-semantic-json',
    ],
    [
      'events',
      'checked-removal-and-twenty-tab-1118d',
      'removal-endings',
      'removalEndings',
      8,
      'removal-semantic-json',
    ],
    [
      'events',
      'checked-removal-and-twenty-tab-1118d',
      'twenty-tab-rows',
      'twentyTabRows',
      2,
      'exact-json',
    ],
  ] as const;
  expect(
    map.domains.flatMap((d) => d.rows as (typeof map.domains)[number]['rows'][number][]),
  ).toHaveLength(23);
  for (const [domain, id, slug, root, count, projection] of expected) {
    const file = `docs/inventory/driver-${slug}-1118-reference.json`;
    const row = map.domains.find((d) => d.id === domain)!.rows.find((r) => r.id === id)!;
    expect(row.classification).toBe('same');
    const links = row.captures.filter((c) => c.file === file);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      exactCommandKnown: true,
      pointers: [`/binary/${root}`, `/pinned/${root}`],
      projection,
      runtime: 'Temurin 8u512-b09',
    });
    const raw = read(file);
    expect(provenanceErrors('.', raw)).toEqual([]);
    expect(raw.binary[root]).toHaveLength(count);
    expect(raw.pinned[root]).toHaveLength(count);
  }
});
test('W01 removal projection preserves reply, counts and state, dropping only diagnostic stacks', () => {
  const a = read('docs/inventory/driver-removal-endings-1118-reference.json').binary
    .removalEndings[0] as RemovalVersionCase;
  const before = projectRemoval(a);
  const changed = structuredClone(a);
  changed.stages[1]!.state.scriptedChoice.reply = '1';
  expect(projectRemoval(changed)).not.toEqual(before);
  changed.stages[1]!.state.scriptedChoice.stack = null;
  expect(() => projectRemoval(changed)).toThrow();
});
test('W01 dispatch row separates the W06 matched range, the Web non-comparison boundary and the D21 remainder', () => {
  const call = map.domains.find((d) => d.id === 'call')!;
  const range = call.rows.find((r) => r.id === 'batch-dispatch-range-1113b')!;
  expect(range.classification).toBe('same');
  const capture = range.captures.find((c) =>
    c.file.endsWith('driver-batch-dispatch-1113b-reference.json'),
  )!;
  // The W06 capture pointer and its exact comparison range are reflected here.
  expect(capture.projection).toBe('exact-json');
  expect(capture.pointers).toEqual([
    '/binary/batchDispatchOutcomes',
    '/pinned/batchDispatchOutcomes',
  ]);
  const value = read(capture.file);
  for (const p of capture.pointers.filter((p) => p.startsWith('/binary/')))
    expect(pointer(value, p.replace('/binary/', '/pinned/'))).toEqual(pointer(value, p));
  // The Web transport/return boundary is a recorded non-comparison on the measured
  // row, distinct from the uncaptured D21 remainder row.
  const boundary = 'webBoundary' in range ? range.webBoundary : undefined;
  if (!boundary) throw Error('missing webBoundary on the range row');
  expect(boundary.record).toBe('non-comparison');
  expect(boundary.scope).toContain('batch-transport-boundary');
  expect(range.next.scope).toContain('D21');
  const remainder = call.rows.find((r) => r.id === 'batch-transport-boundary')!;
  expect(remainder.classification).toBe('after-M1');
  expect(remainder.basis).toBe('uncaptured-original');
  expect(remainder.next.owner).toBe('D21');
  expect(remainder.next.pointer.startsWith('planned:')).toBe(true);
  expect('webBoundary' in remainder).toBe(false);
  expect(remainder.captures).toHaveLength(0);
  // The stale state the review found is rejected: the historical injected boundary
  // now lives on the measured range row, and no row names a Web counterpart capture
  // as the next work for the boundary or the remainder.
  expect(range.captures.some((c) => c.file.endsWith('driver-batch-1111a-reference.json'))).toBe(
    true,
  );
  for (const row of call.rows) expect(row.next.scope).not.toMatch(/supply .*Web.*counterpart/i);
});
test('W01 no absent Modeler release or historical key javap becomes a relationship execution claim', () => {
  const relationship = map.domains.find((d) => d.id === 'relationship')!;
  expect(relationship.rows.every((r) => r.captures.length === 0)).toBe(true);
  expect(
    relationship.rows.find((r) => r.id === 'classification-and-conditional-endpoints')!
      .classification,
  ).toBe('unverified');
  const key = relationship.rows.find((r) => r.id === 'adjacent-key-metadata-bytecode')!;
  expect(key.basis).toBe('historical-static-bytecode');
  expect(key.scope).toContain('NOT full relationship');
});
// Artifact-only version check: no Web outcomes, no JVM and no ignored raw byte differences
// mistaken for a release delta. Existing Web/native expected-failure alarms stay separate.
for (const name of [
  'driver-outputs-1111a-reference',
  'driver-fonts-1111a-reference',
  'driver-output-fields-1113a-reference',
])
  test(`W01 ${name} native versions agree on delivered PDF projections`, async () => {
    const c = read('docs/inventory/' + name + '.json');
    const bytes = (a: { sha256: string }) => {
      const alias = c.o09Provenance.artifacts.find(
        (x: { sha256: string }) => x.sha256 === a.sha256,
      );
      if (!alias) throw Error('Missing artifact');
      const b = readFileSync(alias.file);
      expect(sha256(b)).toBe(a.sha256);
      return b;
    };
    for (const a of c.binary.pdfOutputs) {
      const b = c.pinned.pdfOutputs.find((x: { case: string }) => x.case === a.case);
      const left = await inspectO09Fonts(bytes(a.artifact)),
        right = await inspectO09Fonts(bytes(b.artifact));
      expect(right.pageLines).toEqual(left.pageLines);
      expect(right.pages.flatMap(outputImagePositions)).toEqual(
        left.pages.flatMap(outputImagePositions),
      );
      if (a.case === 'pdf417-unicode')
        expect(await nativeOutputBarcodePayload(right)).toEqual(
          await nativeOutputBarcodePayload(left),
        );
    }
  });
test('W01 workbook native versions agree without treating ZIP metadata as a version delta', () => {
  const c = read('docs/inventory/driver-workbook-owners-1113a-reference.json');
  const cells = (a: { sha256: string }) => {
    const alias = c.o09Provenance.artifacts.find((x: { sha256: string }) => x.sha256 === a.sha256)!;
    const b = readFileSync(alias.file);
    expect(sha256(b)).toBe(a.sha256);
    return inspectO09Xlsx(b).cells;
  };
  for (const a of c.binary.excelOutputs) {
    const b = c.pinned.excelOutputs.find((x: { case: string }) => x.case === a.case);
    expect(b.clockDay).toBe(a.clockDay);
    expect(cells(b.artifact)).toEqual(cells(a.artifact));
  }
});
