import { afterEach, expect, test } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import reference from '../../../docs/inventory/driver-output-fields-1113a-reference.json';
import { outputFieldModel, type OutputFieldCase } from '../../../tests/fixtures/o09-output-fields';
import { inspectO09Fonts } from '../../../tests/fixtures/o09-font-inspection';
import {
  nativeOutputBarcodePayload,
  outputImagePositions,
} from '../../../tests/fixtures/o09-output-fields-inspection';
import { inspectReportGraphics } from '../../../tests/fixtures/report-graphics-inspection';
import { ProjectStore } from './index';
const stores: { store: ProjectStore; path: string }[] = [];
afterEach(async () => {
  for (const { store, path } of stores.splice(0)) {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
});
const hash = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
function artifact(a: { sha256: string; bytes: number }) {
  const alias = reference.o09Provenance.artifacts.find((x) => x.sha256 === a.sha256);
  if (!alias) throw Error('Missing committed byte alias');
  const b = readFileSync(alias.file);
  expect(b.length).toBe(a.bytes);
  expect(hash(b)).toBe(a.sha256);
  return b;
}
function businessLines(pdf: Awaited<ReturnType<typeof inspectO09Fonts>>) {
  return pdf.pageLines.map((lines, i) =>
    lines.filter((line) => line !== '--' + (i + 1) + '--' && line !== 'Field boundary'),
  );
}
function businessPages(pdf: Awaited<ReturnType<typeof inspectO09Fonts>>) {
  return pdf.pageTexts.map((p, i) =>
    p.replace('--' + (i + 1) + '--', '').replace('Field boundary', ''),
  );
}
async function startReport(imported: boolean, item: OutputFieldCase, missingFont = false) {
  const model = outputFieldModel(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-output-field-')),
    store = new ProjectStore(path);
  stores.push({ store, path });
  const id = store.create({ name: 'Field output' }).id;
  const assets = [
    {
      path: 'pictures/mark.png',
      name: 'mark.png',
      kind: 'image',
      mime: 'image/png',
      bytes: artifact(reference.binary.imageInput),
    },
    {
      path: 'fonts/jp.ttf',
      name: 'jp.ttf',
      kind: 'font',
      mime: 'font/ttf',
      bytes: artifact(reference.binary.fontInput),
    },
    {
      path: 'pictures/bad.png',
      name: 'bad.png',
      // Identical unrecognized bytes are retained as an attachment: the public
      // asset boundary refuses these as image. Do not claim a Web decoder run.
      kind: 'attachment',
      mime: 'image/png',
      bytes: artifact(reference.o09Provenance.generatedInputs.binary),
    },
  ] as const;
  let assetRevision = 0;
  for (const input of assets) {
    if (missingFont && input.kind === 'font') continue;
    store.putAsset(id, assetRevision++, {
      path: input.path,
      name: input.name,
      kind: input.kind,
      mime: input.mime,
      metadata: {},
      base64: input.bytes.toString('base64'),
    });
  }
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  store.writeApplicationRecord(id, model.form, 'create', {
    definitionRevision: 1,
    values: model.values,
  });
  const before = store.applicationRecord(id, model.form, { ID: 'one' }, 'owner');
  const state = await store.startExecution(
    id,
    model.report,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { ID: 'one' } },
    'owner',
  );
  expect(['completed', 'failed']).toContain(state.status);
  expect(store.applicationRecord(id, model.form, { ID: 'one' }, 'owner')).toEqual(before);
  return { store, id, model, before, state };
}
async function observe(imported: boolean, item: OutputFieldCase) {
  const { store, id, model, before, state } = await startReport(imported, item);
  expect(state.status, state.error).toBe('completed');
  expect(state.outputs).toHaveLength(1);
  const delivered = store.executionOutput(id, state.id, state.outputs![0]!.id, 'owner'),
    web = await inspectO09Fonts(delivered.bytes);
  expect(store.applicationRecord(id, model.form, { ID: 'one' }, 'owner')).toEqual(before);
  const native = await inspectO09Fonts(artifact(item.artifact)),
    pinnedItem = reference.pinned.pdfOutputs.find((p) => p.case === item.case)!,
    pinned = await inspectO09Fonts(artifact(pinnedItem.artifact));
  expect(item.rowsAfter).toEqual(item.rowsBefore);
  expect(pinnedItem.rowsAfter).toEqual(pinnedItem.rowsBefore);
  const projection = (p: typeof web) => ({
    pages: businessPages(p),
    lines: businessLines(p),
    images: p.pages.flatMap(outputImagePositions),
  });
  expect(projection(pinned)).toEqual(projection(native));
  const graphics =
    item.case === 'pdf417-unicode' ? await inspectReportGraphics(delivered.bytes) : undefined;
  const barcode =
    item.case === 'pdf417-unicode'
      ? {
          native: await nativeOutputBarcodePayload(native),
          pinned: await nativeOutputBarcodePayload(pinned),
          web: graphics!.decoded,
          webHex: graphics!.decodedBytes,
        }
      : undefined;
  const directory =
    '.scratch/o09-native/web-output-fields/' +
    item.case +
    '-' +
    (imported ? 'imported' : 'authored');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'actual.pdf'), delivered.bytes);
  writeFileSync(join(directory, 'definition.json'), JSON.stringify(model.definition));
  const observed = {
    native: projection(native),
    pinned: projection(pinned),
    web: projection(web),
    barcode,
    warnings: state.outputs![0]!.warnings ?? [],
    dbBefore: before.values,
    dbAfter: store.applicationRecord(id, model.form, { ID: 'one' }, 'owner').values,
  };
  writeFileSync(join(directory, 'observation.json'), JSON.stringify(observed, null, 2));
  writeFileSync(
    join(directory, 'manifest.json'),
    JSON.stringify({
      kind: 'diagnostic-artifact-not-verdict',
      capture: hash(readFileSync('docs/inventory/driver-output-fields-1113a-reference.json')),
      definition: hash(JSON.stringify(model.definition)),
      pdf: hash(delivered.bytes),
    }),
  );
  return { native, pinned, web, observed };
}
for (const item of reference.binary.pdfOutputs.filter((p) => p.case !== 'null-fields'))
  test.each([false, true])(
    `O09 1113a field output control ${item.case} imported=%s`,
    async (imported) => {
      const r = await observe(imported, item);
      expect(r.web.pages.length).toBeGreaterThan(0);
      if (item.case === 'japanese-wrap') {
        expect(r.native.text).toContain('日本語');
        expect(r.observed.web.pages).toEqual(r.observed.native.pages);
        expect(r.web.pages).toHaveLength(4);
      }
      if (item.case === 'missing-image' || item.case === 'undecodable-image') {
        expect(r.observed.web.pages).toEqual(r.observed.native.pages);
        expect(r.observed.web.images).toEqual([]);
        expect(r.observed.warnings).toHaveLength(1);
      }
      if (item.case === 'large-fields') {
        expect(r.web.text).toContain('Big[9,007,199,254,740,993]');
        expect(r.native.text).toContain('Big[9,007,199,254,740,993]');
      }
      if (item.case === 'blank-image') {
        expect(r.observed.native.pages).toEqual(['before-resource']);
        expect(r.observed.web.pages).toEqual(['before-resourceafter-resource']);
      }
      if (item.case === 'pdf417-unicode') expect(r.observed.barcode!.native).toHaveLength(1);
    },
  );
const fieldCase = (name: string) => {
  const item = reference.binary.pdfOutputs.find((p) => p.case === name);
  if (!item) throw Error('Missing original case ' + name);
  return item;
};
test.each([false, true])(
  'O09 1113a NULL setup settles without DB mutation imported=%s',
  async (imported) => {
    const r = await startReport(imported, fieldCase('null-fields'));
    expect(r.before.values['OUTPUT_FIELDS.AMOUNT']).toBeNull();
    expect(fieldCase('null-fields').formatted.AMOUNT.display).toBe('0.0');
  },
);
test.each([false, true])(
  'O09-1113A-01 NULL numeric fields deliver the native PDF imported=%s',
  async (imported) => {
    const r = await observe(imported, fieldCase('null-fields'));
    expect(r.observed.web.pages).toEqual(r.observed.native.pages);
  },
);
test.each([false, true])(
  'O09-1113A-02 large decimal retains rounded Web value under ADR 0009 imported=%s',
  async (imported) => {
    const r = await observe(imported, fieldCase('large-fields'));
    const value = (p: string[]) => /^Amount\[([^\]]*)\]/.exec(p.join(''))?.[1];
    // Independent artifact assertions: do not disguise the native data loss as parity.
    expect(value(r.observed.native.pages)).toBe('0.0');
    expect(value(r.observed.web.pages)).toBe('1,000,000,000,000,000,000.0');
  },
);
test.each([false, true])(
  'O09-1113A-03 Latin word wrapping and page membership match native imported=%s',
  async (imported) => {
    const r = await observe(imported, fieldCase('long-wrap'));
    expect(r.observed.web.lines).toEqual(r.observed.native.lines);
  },
);
test.each([false, true])(
  'O09-1113A-04 mixed image absolute placement matches native imported=%s',
  async (imported) => {
    const r = await observe(imported, fieldCase('image-placement'));
    expect(r.observed.web.images).toHaveLength(r.observed.native.images.length);
    for (const [i, p] of r.observed.native.images.entries())
      for (const key of ['x', 'y', 'width', 'height'] as const)
        expect(Math.abs(r.observed.web.images[i]![key] - p[key])).toBeLessThanOrEqual(0.01);
  },
);
test.each([false, true])(
  'O09-1113A-05 non-ASCII PDF417 decoded payload matches native imported=%s',
  async (imported) => {
    const r = await observe(imported, fieldCase('pdf417-unicode'));
    expect(r.observed.barcode!.web).toEqual(r.observed.barcode!.native.map((p) => p.text));
    expect(r.observed.barcode!.webHex).toEqual(r.observed.barcode!.native.map((p) => p.hex));
  },
);
test.each([false, true])(
  'O09 1113a missing registered font remains an explicit boundary imported=%s',
  async (imported) => {
    const r = await startReport(imported, fieldCase('japanese-wrap'), true);
    expect(reference.binary.resourceBoundaries[0]!.loadError).toBe('java.io.IOException');
    mkdirSync('.scratch/o09-native', { recursive: true });
    writeFileSync(
      '.scratch/o09-native/1113a-missing-font-' + imported + '.json',
      JSON.stringify({
        state: r.state.status,
        error: r.state.error,
        warnings: r.state.outputs?.[0]?.warnings,
        scope:
          'Web actual registered JP asset absent; original font-file loader fails, Session initialization modal/fallback not captured as a Web-match oracle',
      }),
    );
  },
);
