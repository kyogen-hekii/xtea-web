import { afterEach, expect, test } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { reportDefinition } from '@xtea/model';
import reference from '../../../docs/inventory/driver-outputs-1111a-reference.json';
import boundaryReference from '../../../docs/inventory/report-boundary-1111a-reference.json';
import boundaryReadback from '../../../docs/inventory/report-boundary-1111a-readback.json';
import { o09PdfModel, o09ExcelModel } from '../../../tests/fixtures/o09-native-outputs';
import { inspectO09Pdf, inspectO09Xlsx } from '../../../tests/fixtures/o09-output-inspection';
import { ProjectStore } from './index';
import { exactDecimalOperation } from './application-decimal';
import { renderReportPdf } from './application-report-pdf';
const stores: { store: ProjectStore; path: string }[] = [];
afterEach(async () => {
  for (const entry of stores.splice(0)) {
    await entry.store.closeExecutions();
    rmSync(entry.path, { recursive: true, force: true });
  }
});
function artifact(
  input: { sha256: string; bytes: number },
  artifacts: readonly { sha256: string; file: string; bytes: number }[] = reference.o09Provenance
    .artifacts,
) {
  const entry = artifacts.find((value) => value.sha256 === input.sha256);
  if (!entry) throw Error('Missing committed artifact');
  const bytes = readFileSync(entry.file);
  expect(bytes.length).toBe(input.bytes);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(input.sha256);
  return bytes;
}
function store() {
  const path = mkdtempSync(join(tmpdir(), 'xtea-out-1111a-')),
    store = new ProjectStore(path);
  stores.push({ store, path });
  return store;
}
function markerPages(pdf: Awaited<ReturnType<typeof inspectO09Pdf>>) {
  return pdf.pages.map((page) =>
    [...page.runs.join('').matchAll(/Page-row-\d{3}/g)].map((m) => m[0]),
  );
}
for (const item of reference.binary.pdfOutputs.slice(0, 2))
  test.each([false, true])(`OUT-1111a captured PDF ${item.case} imported=%s`, async (imported) => {
    const model = o09PdfModel(imported, item),
      s = store(),
      id = s.create({ name: 'Captured PDF comparison' }).id;
    s.saveApplication(id, 0, model.definition);
    s.applyApplication(id, 1, model.document.id);
    s.writeApplicationRecord(id, model.form, 'create', {
      definitionRevision: 1,
      values: model.values,
    });
    const before = s.applicationRecord(id, model.form, { KEY: 'one' }, 'owner').values;
    const state = await s.startExecution(
      id,
      model.report,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { KEY: 'one' } },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    expect(state.outputs).toHaveLength(1);
    const web = await inspectO09Pdf(
      s.executionOutput(id, state.id, state.outputs![0]!.id, 'owner').bytes,
    );
    for (const side of ['binary', 'pinned'] as const) {
      const captured = reference[side].pdfOutputs.find((p) => p.case === item.case)!;
      const native = await inspectO09Pdf(artifact(captured.artifact));
      expect(web.pages).toHaveLength(native.pages.length);
      for (const [i, page] of web.pages.entries()) {
        expect(page.displaySize).toEqual(native.pages[i]!.displaySize);
        // Same ordered strings, including each repeated header and numbered footer.
        // Native writes footer first in the content stream, Web writes header first.
        const content = (runs: string[]) => runs.join('').replace(/--\d+--/g, '');
        expect(content(page.runs)).toBe(content(native.pages[i]!.runs));
        expect(page.runs.join('')).toContain('--' + (i + 1) + '--');
      }
      if (item.case === 'page-boundaries') {
        expect(markerPages(native).map((p) => p.length)).toEqual([14, 14, 14, 14, 14, 14, 6]);
        expect(markerPages(web)).toEqual(markerPages(native));
      }
    }
    expect(s.applicationRecord(id, model.form, { KEY: 'one' }, 'owner').values).toEqual(before);
  });

test.each([false, true])(
  'OUT-1111a captured numeric Excel and exact retained values imported=%s',
  async (imported) => {
    const model = o09ExcelModel(imported),
      s = store(),
      id = s.create({ name: 'Captured Excel comparison' }).id;
    s.saveApplication(id, 0, model.definition);
    s.applyApplication(id, 1, model.document.id);
    for (const values of model.rows)
      s.writeApplicationRecord(id, model.form, 'create', { definitionRevision: 1, values });
    const before = s.applicationRecord(id, model.form, { ID: '002' }, 'owner').values;
    const state = await s.startExecution(
      id,
      model.root,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('waiting');
    const page = s.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
    const exactRows = structuredClone(page.records);
    expect(page.records[0]!.values[model.table.id + '.PRECISE']).toBe('999999999999999999.99');
    const input = { stepId: state.pending!.stepId, source: '0', values: {} };
    const offered = structuredClone(s.executionState(id, state.id, 'owner'));
    const output = s.outputExecutionExcel(id, state.id, input, 'owner');
    const web = inspectO09Xlsx(output.bytes);
    for (const side of ['binary', 'pinned'] as const) {
      const native = inspectO09Xlsx(artifact(reference[side].excelOutputs[0]!.artifact));
      expect(native.cells.E2).toMatchObject({
        type: 'number',
        value: '1.0E18',
        format: '#,##0.00',
      });
      // Both artifacts contain empty-filter explanatory A4. The old reader
      // swallowed Web A4 after self-closing E3 (O09-1111A-12); wording/layout
      // remains outside this bounded data-cell projection, but neither cell is lost.
      expect(Object.keys(web.cells)).toEqual(Object.keys(native.cells));
      // Only exported header/sequence styling is outside this captured value projection.
      // E3's existing SQL-NULL/blank projection is separately reported in the
      // task record; it is not a passing zero-value comparison (Number('') is 0).
      for (const at of ['B2', 'C2', 'D2', 'E2', 'B3', 'C3', 'D3']) {
        const actual = web.cells[at]!,
          expected = native.cells[at]!;
        expect(actual.type).toBe(expected.type);
        expect(actual.format, at).toBe(expected.format);
        if (expected.type === 'number')
          expect(exactDecimalOperation('cmp', actual.value, expected.value)).toBe(0);
        else expect(actual.value).toBe(expected.value);
      }
    }
    expect(output.warnings).toHaveLength(1);
    expect(output.warnings[0]).toContain('丸め');
    const after = s.executionState(id, state.id, 'owner');
    expect(after.logs).toEqual([...offered.logs, ...output.warnings]);
    expect(after.pending).toEqual(offered.pending);
    expect(page.records).toEqual(exactRows);
    expect(after.commits).toBe(offered.commits);
    expect(s.outputExecutionExcel(id, state.id, input, 'owner').bytes).toEqual(output.bytes);
    expect(s.executionState(id, state.id, 'owner').logs).toEqual(after.logs);
    await s.cancelExecution(id, state.id, 'owner');
    expect(s.applicationRecord(id, model.form, { ID: '002' }, 'owner').values).toEqual(before);
    expect(Object.values(before)).toContain('999999999999999999.99');
  },
);

async function imageParagraphPdf(
  imported: boolean,
  values: string[],
  margins = '50;50;50;50',
  imageInput?: Buffer,
) {
  const captured = reference.binary.pdfOutputs[1]!;
  const model = o09PdfModel(imported, {
    ...captured,
    attributes: {
      ...captured.attributes,
      PageSize: 'A4',
      Direction: 'NORMAL',
      Margins: margins,
      WithPageNumber: 'F',
    },
    phrases: values.map((Value) => ({ ...captured.phrases[1]!, Value })),
  });
  const s = store(),
    id = s.create({ name: 'Image line baseline' }).id;
  const bytes =
    imageInput ??
    (await sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } })
      .png()
      .toBuffer());
  s.putAsset(id, 0, {
    path: 'pictures/mark.png',
    name: 'mark.png',
    kind: 'image',
    mime: 'image/png',
    metadata: {},
    base64: bytes.toString('base64'),
  });
  s.saveApplication(id, 0, model.definition);
  s.applyApplication(id, 1, model.document.id);
  s.writeApplicationRecord(id, model.form, 'create', {
    definitionRevision: 1,
    values: model.values,
  });
  const state = await s.startExecution(
    id,
    model.report,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { KEY: 'one' } },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
  return inspectO09Pdf(s.executionOutput(id, state.id, state.outputs![0]!.id, 'owner').bytes);
}
// Inspect the delivered image drawing's absolute matrix, not a renderer callback
// or an image's position relative to text from that same (potentially wrong) line.
function imagePositions(streams: string[]) {
  const positions: { x: number; y: number; width: number; height: number }[] = [];
  const stack: number[][] = [];
  const args: number[] = [];
  let m = [1, 0, 0, 1, 0, 0];
  // Native inline q/cm/Do/Q and Web multiline operators; strings are opaque.
  for (const match of streams
    .join('\n')
    .matchAll(
      /\((?:[^()\\]|\\[\s\S])*\)|<[\da-fA-F\s]+>|\[[\s\S]*?\]|\/[\w.-]+|[-+]?(?:\d*\.\d+|\d+)|[A-Za-z]+/g,
    )) {
    const value = match[0];
    if (/^[-+]?(?:\d*\.\d+|\d+)$/.test(value)) {
      args.push(Number(value));
      continue;
    }
    if (value === 'q') stack.push([...m]);
    if (value === 'Q') {
      const previous = stack.pop();
      if (!previous) throw Error('Unbalanced PDF state');
      m = previous;
    }
    if (value === 'cm') {
      if (args.length !== 6) throw Error('Invalid PDF matrix');
      const n = args;
      m = [
        m[0]! * n[0]! + m[2]! * n[1]!,
        m[1]! * n[0]! + m[3]! * n[1]!,
        m[0]! * n[2]! + m[2]! * n[3]!,
        m[1]! * n[2]! + m[3]! * n[3]!,
        m[0]! * n[4]! + m[2]! * n[5]! + m[4]!,
        m[1]! * n[4]! + m[3]! * n[5]! + m[5]!,
      ];
    }
    if (value === 'Do') positions.push({ x: m[4]!, y: m[5]!, width: m[0]!, height: m[3]! });
    args.length = 0;
  }
  return positions;
}
// Restricted unrotated ASCII fixture text: native literal Tj/Td and Web hex Tj/Tm.
function textPositions(streams: string[]) {
  let x = 0,
    y = 0;
  const result: { text: string; x: number; y: number }[] = [];
  for (const m of streams
    .join('\n')
    .matchAll(
      /1 0 0 1 ([-\d.]+) ([-\d.]+) Tm|([-\d.]+) ([-\d.]+) Td|(?:<([\da-fA-F]+)>|\(([^()]*)\))\s*Tj/g,
    )) {
    if (m[1] !== undefined) {
      x = Number(m[1]);
      y = Number(m[2]);
    } else if (m[3] !== undefined) {
      x += Number(m[3]);
      y += Number(m[4]);
    } else
      result.push({
        text: m[5] !== undefined ? Buffer.from(m[5], 'hex').toString('latin1') : m[6]!,
        x,
        y,
      });
  }
  return result;
}
function expectTextBaseline(streams: string[], text: string, y: number) {
  const hex = Buffer.from(text, 'latin1').toString('hex').toUpperCase();
  expect(streams.join('\n')).toContain(`1 0 0 1 50 ${y} Tm\n<${hex}> Tj`);
}
for (const kind of ['Image(mark.png', 'DataSourceImage(NATIVE_PAPER.PHOTO'])
  for (const dy of [0, -8, 10, -30])
    test.each([false, true])(
      `RV-OUT-1111A-01 ${kind} offset=${dy} absolute line baselines imported=%s`,
      async (imported) => {
        // Measured native PdfLine includes Rectangle's default border width -1.
        const lineHeight = Math.max(18, 40 + dy - 1);
        const pdf = await imageParagraphPdf(imported, [
          `&${kind};0;${dy};40;40)&Text(\nFollowing)`,
          '&Text(After)',
        ]);
        expect(pdf.pages).toHaveLength(1);
        expect(imagePositions(pdf.pages[0]!.streams)).toEqual([
          { x: 50, y: 792 - lineHeight + dy, width: 40, height: 40 },
        ]);
        expectTextBaseline(pdf.pages[0]!.streams, 'Following', 792 - lineHeight - 18);
        expectTextBaseline(pdf.pages[0]!.streams, 'After', 792 - lineHeight - 36);
      },
    );

test.each([false, true])(
  'RV-OUT-1111A-01 width-wrapped text restores paragraph leading imported=%s',
  async (imported) => {
    // 45pt body width: 40pt image fits, the following word moves to its own line.
    const pdf = await imageParagraphPdf(
      imported,
      ['&Image(mark.png;0;0;40;40)&Text(Text)', '&Text(After)'],
      '50;500;50;50',
    );
    expect(imagePositions(pdf.pages[0]!.streams)).toEqual([
      { x: 50, y: 753, width: 40, height: 40 },
    ]);
    expectTextBaseline(pdf.pages[0]!.streams, 'Text', 735);
    expectTextBaseline(pdf.pages[0]!.streams, 'After', 717);
  },
);

test.each([false, true])(
  'RV-OUT-1111A-01 adjacent image lines use independent heights imported=%s',
  async (imported) => {
    const pdf = await imageParagraphPdf(imported, [
      '&Image(mark.png;0;0;40;40)&Text(\n)&Image(mark.png;0;0;20;20)&Text(\nFollowing)',
      '&Text(After)',
    ]);
    expect(imagePositions(pdf.pages[0]!.streams)).toEqual([
      { x: 50, y: 753, width: 40, height: 40 },
      { x: 50, y: 734, width: 20, height: 20 },
    ]);
    expectTextBaseline(pdf.pages[0]!.streams, 'Following', 716);
    expectTextBaseline(pdf.pages[0]!.streams, 'After', 698);
  },
);

test('RV-OUT-1111A-02 capture provenance and exact research inputs remain byte-pinned without Java', () => {
  const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  expect(boundaryReference.environment.runtime).toBe('Temurin 8u512-b09');
  expect(boundaryReference.originalFilesUnchanged).toBe(true);
  expect(boundaryReference.jarHashes).toEqual(reference.jarHashes);
  expect(boundaryReference.sourceHashes).toEqual(reference.sourceHashes);
  expect(boundaryReference.o09Provenance.versions).toEqual({ binary: '1.3.36', pinned: '1.3.34' });
  expect(boundaryReference.o09Provenance.inputs.map((input) => input.path)).toEqual([
    'tools/reference-probe/ReportBoundaryProbe.java',
    'tests/fixtures/reference-probe/e3f4818b0816abd60aa2d25e7b206944a20e725e5a1a17f6a09e26d93affd925.java',
    'tools/capture-report-boundary.ts',
  ]);
  for (const input of boundaryReference.o09Provenance.inputs)
    expect(hash(input.path)).toBe(input.sha256);
  expect(hash(boundaryReadback.capture)).toBe(boundaryReadback.captureSha256);
  expect(hash(boundaryReadback.inspector.path)).toBe(boundaryReadback.inspector.sha256);
  expect(boundaryReference.environment.subprocesses).toHaveLength(4);
  for (const process of boundaryReference.environment.subprocesses) {
    expect(process.executable.replaceAll('\\', '/')).toMatch(
      /\/jdk8u512-b09\/bin\/(java|javac)\.exe$/,
    );
    if (process.tool === 'java') expect(process.args).toContain('-Djava.awt.headless=true');
  }
});
for (const item of boundaryReference.binary.pdfOutputs)
  test.each([false, true])(
    `RV-OUT-1111A-02 original ${item.case} flush order imported=%s`,
    async (imported) => {
      const web = await imageParagraphPdf(
        imported,
        item.phrases.map((p) => p.Value),
        item.attributes.Margins,
        artifact(boundaryReference.binary.imageInput, boundaryReference.o09Provenance.artifacts),
      );
      for (const side of ['binary', 'pinned'] as const) {
        const captured = boundaryReference[side].pdfOutputs.find((p) => p.case === item.case)!;
        const native = await inspectO09Pdf(
          artifact(captured.artifact, boundaryReference.o09Provenance.artifacts),
        );
        expect(native.pages).toHaveLength(item.case === 'image-baseline' ? 1 : 2);
        expect(web.pages).toHaveLength(native.pages.length);
        const expectedImageY = item.case === 'image-baseline' ? 753 : 735;
        expect(imagePositions(native.pages[0]!.streams)).toEqual([
          { x: 50, y: expectedImageY, width: 40, height: 40 },
        ]);
        // Native image chunks emit a standalone placeholder space Tj. Preserve it
        // in raw readback; only that image-only run is outside business text here.
        const businessText = (page: (typeof native.pages)[number]) =>
          textPositions(page.streams).filter((p) => p.text !== ' ');
        if (item.case === 'image-boundary-716') {
          expect(businessText(native.pages[0]!)).toEqual([
            { text: 'Before', x: 50, y: 774 },
            { text: 'Following', x: 50, y: 717 },
          ]);
          expect(businessText(native.pages[1]!)).toEqual([{ text: 'After', x: 50, y: 774 }]);
        }
        if (item.case === 'image-boundary-717') {
          expect(businessText(native.pages[0]!)).toEqual([{ text: 'Before', x: 50, y: 774 }]);
          expect(businessText(native.pages[1]!)).toEqual([
            { text: 'Following', x: 50, y: 774 },
            { text: 'After', x: 50, y: 756 },
          ]);
        }
        for (const [i, page] of web.pages.entries()) {
          expect(page.displaySize).toEqual(native.pages[i]!.displaySize);
          expect(imagePositions(page.streams)).toEqual(imagePositions(native.pages[i]!.streams));
          expect(businessText(page)).toEqual(businessText(native.pages[i]!));
        }
      }
    },
  );

test.each([8, 12, 20])(
  'OUT-1111a body font %s retains outer paragraph 18pt leading',
  async (fontSize) => {
    const model = o09PdfModel(false, reference.binary.pdfOutputs[1]!);
    const fn = model.document.functions.find((f) => f.id === model.report)!;
    for (const phrase of fn.phrases!)
      if (phrase.attributes.Block === 'PARAGRAPH') phrase.attributes.FontSize = String(fontSize);
    const pdf = await inspectO09Pdf(
      await renderReportPdf({
        document: model.document,
        fn,
        definition: reportDefinition(model.document, fn),
        assets: [],
        text: (token) => ({ text: token.args[0]! }),
      }),
    );
    expect(markerPages(pdf).map((p) => p.length)).toEqual([14, 14, 14, 14, 14, 14, 6]);
  },
);

// Derived from iText 2.1.7 PdfDocument:1233,3062–3074,3107–3111:
// default header=18pt; page-number footer=18+2*18pt; strict extra line at the bottom.
test.each([
  [true, true, 14],
  [true, false, 17],
  [false, true, 15],
  [false, false, 18],
] as const)(
  'OUT-1111a source-derived header=%s footer=%s capacity=%s',
  async (header, footer, capacity) => {
    const model = o09PdfModel(false, reference.binary.pdfOutputs[1]!);
    const fn = model.document.functions.find((f) => f.id === model.report)!;
    fn.attributes.WithPageNumber = footer ? 'T' : 'F';
    if (!header) fn.phrases = fn.phrases!.filter((p) => p.attributes.Block !== 'HEADER');
    const pdf = await inspectO09Pdf(
      await renderReportPdf({
        document: model.document,
        fn,
        definition: reportDefinition(model.document, fn),
        assets: [],
        text: (token) => ({ text: token.args[0]! }),
      }),
    );
    const pages = markerPages(pdf);
    expect(pages.flat()).toHaveLength(90);
    expect(pages.slice(0, -1).every((p) => p.length === capacity)).toBe(true);
    expect(pages.at(-1)).toHaveLength(90 % capacity || capacity);
  },
);
