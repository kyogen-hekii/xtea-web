import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import map from '../../../docs/inventory/o09-version-closure-map.json';
import manifest from '../../../docs/inventory/sources.json';
import { pointer, sha256 } from '../../../tools/o09-comparison';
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
        expect(d.id).toBe('relationship');
        expect(r.next.owner).toBe('X2');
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
        expect(c.versions).toEqual({ binary: '1.3.36', pinned: '1.3.34' });
        const expectedCommand =
          value.o09Provenance.commandFormat === 'argv-json' &&
          typeof value.o09Provenance.exactCommand === 'string' &&
          value.o09Provenance.exactCommand !== 'unknown';
        expect(c.exactCommandKnown).toBe(expectedCommand);
        for (const p of c.pointers) expect(pointer(value, p)).toBeDefined();
        if (row.classification === 'same' && c.projection === 'exact-json')
          for (const p of c.pointers.filter((p) => p.startsWith('/binary/')))
            expect(pointer(value, p.replace('/binary/', '/pinned/')), c.file + p).toEqual(
              pointer(value, p),
            );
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
