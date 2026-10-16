import { expect, test, vi } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { reportGraphicsReviewFixture } from '../../../tests/fixtures/report-graphics-review';
import { reportBarcodeCases, reportImageBase64 } from '../../../tests/fixtures/report-graphics';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { inspectReportGraphics } from '../../../tests/fixtures/report-graphics-inspection';

function setup(ids: string[]) {
  const f = reportGraphicsReviewFixture();
  f.report.phrases = f.report.phrases!.filter((phrase) => ids.includes(phrase.id));
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-r16-review-')));
  const id = store.create({ name: 'Review graphics' }).id;
  store.putAsset(id, 0, {
    path: 'pictures/mark.png',
    name: 'mark.png',
    kind: 'image',
    mime: 'image/png',
    metadata: {},
    base64: reportImageBase64,
  });
  store.putAsset(id, 1, {
    path: 'fonts/japanese.ttf',
    name: 'japanese.ttf',
    kind: 'font',
    mime: 'font/ttf',
    metadata: {},
    base64: readFileSync('tests/fixtures/fonts/noto-sans-jp-three-glyphs.ttf').toString('base64'),
  });
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  return {
    ...f,
    store,
    id,
    stored() {
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        const query = db.prepare(
          'SELECT * FROM ' + quoteIdentifier(physicalTable(db, f.document.id, f.table.id)),
        );
        query.setReadBigInts(true);
        return query.get()!;
      } finally {
        db.close();
      }
    },
    async pdf() {
      const state = await store.startExecution(
        id,
        f.root.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
      expect(state.status, state.error).toBe('completed');
      return store.executionOutput(id, state.id, state.outputs![0]!.id, 'owner').bytes;
    },
  };
}
function pixels(pdf: Awaited<ReturnType<typeof inspectPdf>>) {
  return pdf.pdf.context
    .enumerateIndirectObjects()
    .flatMap(([, obj]) =>
      obj instanceof PDFRawStream &&
      obj.dict.get(PDFName.of('Subtype'))?.toString() === '/Image' &&
      obj.dict.get(PDFName.of('ColorSpace'))?.toString() === '/DeviceRGB'
        ? [[...decodePDFRawStream(obj).decode()]]
        : [],
    );
}

test('R16-RV01: empty Date/DateTime retain native ISO seconds/unpadded millis while DATE field falls back to nonempty System DateFormat', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 1, 12, 34, 56, 7));
  try {
    const f = setup(['reviewDate']);
    expect(f.document.attributes.DateFormat).toBe('jp10');
    const pdf = await inspectPdf(await f.pdf());
    expect(pdf.text).toContain('DATE=2026-10-01|TIME=2026-10-01 12:34:56.7|FIELD=2026/10/01');
  } finally {
    vi.useRealTimers();
  }
});

test('R16-RV02 barcode: six independently decoded PDF symbols use uncommitted KUBUN labels for final AR values, not stored codes', async () => {
  const f = setup(reportBarcodeCases.map((_, i) => 'reviewBarcode' + i));
  const pdf = await inspectReportGraphics(await f.pdf());
  expect(pdf.decoded.sort()).toEqual(reportBarcodeCases.map(([, value]) => value).sort());
  const stored = f.stored();
  for (let i = 0; i < reportBarcodeCases.length; i++) expect(stored['BAR' + i]).toBe('A');
});

test('R16-RV02 image: decoded PDF image bytes resolve the uncommitted KUBUN label for final AR value, not stored code', async () => {
  const f = setup(['reviewImage']);
  const pdf = await inspectPdf(await f.pdf());
  expect(pixels(pdf)).toEqual([[255, 0, 0, 255, 0, 0]]);
  expect(pdf.operators.join('\n').match(/\/Image-[\d]+ Do/g)).toHaveLength(1);
  expect(f.stored().PHOTO).toBe('A');
});

test('R16-RV03: Helvetica PDF keeps BOOLEAN true/false internal values while ordinary screen choices keep Japanese labels', async () => {
  const f = setup(['reviewBoolean']);
  const pdf = await inspectPdf(await f.pdf());
  expect(pdf.text).toContain('YES=Y|NO=N');
  const record = f.store.applicationRecord(f.id, 'Review_Edit', { KEY: 'one' }, 'owner');
  for (const source of ['YES', 'NO'])
    expect(record.fieldChoices?.[f.table.id + '.' + source]?.items).toEqual([
      { value: 'Y', label: 'はい' },
      { value: 'N', label: 'いいえ' },
    ]);
});

test('R16-RV04: multipage HEADER excludes Line/Rect/Barcode but retains images; PARAGRAPH geometry still draws once at absolute points', async () => {
  const f = setup(['reviewHeader', 'reviewGeometry', 'reviewPages']);
  const pdf = await inspectPdf(await f.pdf());
  expect(pdf.pdf.getPageCount()).toBeGreaterThan(2);
  for (const operators of pdf.operators) {
    expect(operators).not.toContain('12 20 m\n200 20 l');
    expect(operators).not.toContain('220 20 cm');
    expect(operators.match(/\/Image-[\d]+ Do/g)).toHaveLength(1);
    expect(operators).toContain('<48> Tj'); // repeated H
  }
  const operators = pdf.operators.join('\n');
  expect(operators.match(/30 50 m\n180 50 l/g)).toHaveLength(1);
  expect(operators.match(/300 50 cm/g)).toHaveLength(1);
  expect(pixels(pdf)).toEqual([[255, 0, 0, 255, 0, 0]]);
});
