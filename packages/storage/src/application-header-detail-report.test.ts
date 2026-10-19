import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  headerDetailReportDefinition,
  newField,
  formatReportField,
  type ExecutionState,
} from '@xtea/model';
import { PDFArray, PDFDict, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { reportImageBase64 } from '../../../tests/fixtures/report-graphics';
import { inspectReportGraphics } from '../../../tests/fixtures/report-graphics-inspection';
import { ProjectStore } from './index';
import { headerDetailReportFixture } from '../../../tests/fixtures/header-detail-report';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';

function setup(
  alternate = false,
  count = 75,
  change?: (f: ReturnType<typeof headerDetailReportFixture>) => void,
) {
  const f = headerDetailReportFixture(alternate ? 'Inspection' : 'Dispatch', alternate, count);
  change?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-xf390-')));
  const id = store.create({ name: 'Header detail PDF' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const input = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
  const start = () => store.startExecution(id, f.root.id, input, 'owner');
  const output = (state: ExecutionState) =>
    store.executionOutput(id, state.id, state.outputs![0]!.id, 'owner');
  return { ...f, store, id, input, start, output };
}
for (const alternate of [false, true]) {
  test(`XF390 ${alternate ? 'compound Inspection' : 'single Dispatch'}: multiple blocks, reference ordering, exact totals, pages, ownership and replay`, async () => {
    const f = setup(alternate);
    const state = await f.start();
    expect(state.status, state.error).toBe('completed');
    expect(state.commits).toBe(1);
    expect(state.outputs).toHaveLength(1);
    const inspected = await inspectPdf(f.output(state).bytes);
    expect(inspected.pdf.getPageCount()).toBeGreaterThan(3);
    expect(inspected.sizes.every((s) => s.width === 297 && s.height === 420)).toBe(true);
    expect(inspected.text).toContain('Uncommitted record / Reference party / computed');
    expect(inspected.text).toContain('Ordered items');
    expect(inspected.text).toContain('Independent notes');
    expect(inspected.text).toContain('Selected note');
    expect(inspected.text).not.toContain('WRONG PARENT');
    expect(inspected.text).not.toContain('EXCLUDED');
    expect(inspected.text.indexOf('Item 75')).toBeLessThan(inspected.text.indexOf('Item 74'));
    expect(inspected.text).toContain('9,007,199,254,741,067');
    expect(inspected.text).toContain('93.75');
    expect(inspected.text.indexOf('Total')).toBeLessThan(
      inspected.text.indexOf('Independent notes'),
    );
    expect(inspected.text.indexOf('Selected note')).toBeLessThan(
      inspected.text.indexOf('END OF REPORT'),
    );
    const linePages = inspected.operators.filter((p) => p.includes('4974656D20'));
    expect(linePages.length).toBeGreaterThan(3);
    for (const page of linePages) {
      expect(page).toContain('4465736372697074696F6E');
      expect(page).toContain('5265706F7274207469746C65');
      expect(page).toMatch(/0\.5 w/);
    }
    expect((await f.start()).id).toBe(state.id);
    expect(() =>
      f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'foreign'),
    ).toThrow();
    f.store.endApplicationSession(f.id, 'owner');
    expect(() => f.output(state)).toThrow();
  });
}
test('RV-01: accepted unqualified text/numeric sources retain row values and exact totals alongside qualified references', async () => {
  const f = setup(false, 3, (f) => {
    for (const column of f.first.columns)
      if (column.source.startsWith(f.lines.id + '.'))
        column.source = column.source.slice(f.lines.id.length + 1);
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  const pdf = await inspectPdf(f.output(state).bytes);
  for (const value of [
    'Item 1',
    'Item 2',
    'Item 3',
    'Reference party',
    '9,007,199,254,740,995',
    '3.75',
  ])
    expect(pdf.text).toContain(value);
});
test('RV-03: absent OrderBy uses Detail KeyFields OWNER;RANK;SEQ rather than the table PK OWNER;SEQ', async () => {
  const f = setup(false, 3, (f) => {
    f.lines.fields.push({ ...newField('RANK', 'Rank'), type: 'INTEGER' });
    f.first.keyFields = ['OWNER', 'RANK', 'SEQ'];
    f.first.attributes.OrderBy = '';
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "line.setValueOf('SEQ',i)",
      "line.setValueOf('RANK',4-i);line.setValueOf('SEQ',i)",
    );
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  const pdf = await inspectPdf(f.output(state).bytes);
  const positions = ['Item 3', 'Item 2', 'Item 1'].map((text) => pdf.text.indexOf(text));
  expect(positions.every((position) => position >= 0)).toBe(true);
  expect(positions[0]).toBeLessThan(positions[1]!);
  expect(positions[1]).toBeLessThan(positions[2]!);
  // The adapter is XF390-local: the ordinary XF100 query still defaults to table PK order.
  const list = f.store.applicationList(f.id, 'Dispatch_LinesList', {}, 'owner');
  expect(list.records.slice(0, 3).map((record) => record.values[f.lines.id + '.SEQ'])).toEqual([
    '1',
    '2',
    '3',
  ]);
});
test('XF390 empty blocks still print headings/zero totals and FOOTER; independent relationship uses its own key mapping', async () => {
  const f = setup(false, 0);
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  const pdf = await inspectPdf(f.output(state).bytes);
  expect(pdf.text).toContain('Quantity');
  expect(pdf.text).toContain('Total');
  expect(pdf.text).toContain('Selected note');
  expect(pdf.text).toContain('END OF REPORT');
});
test.each(['font', 'rule', 'fixed', 'width'])(
  'XF390 %s failure rolls back shared work and publishes no partial PDF',
  async (kind) => {
    const f = setup(false, 3, (f) => {
      if (kind === 'font') f.second.attributes.FontID = 'missing';
      if (kind === 'rule')
        f.lines.scripts.push(reportRule('fail', 'AR', 'AR()', "throw Error('detail failure');"));
      if (kind === 'fixed') f.first.attributes.FixedWhere = 'MISSING=1';
      if (kind === 'width') f.first.columns[0]!.attributes!.Width = '0';
    });
    const state = await f.start();
    expect(state.status).toBe('failed');
    expect(state.error).toBeTruthy();
    expect(state.commits).toBe(0);
    expect(state.outputs).toBeUndefined();
    expect(f.store.applicationList(f.id, 'Dispatch_List', {}, 'owner').total).toBe(0);
  },
);
test('XF390 missing key errors, missing row/header cancel closes01 without PDF and external cancellation retains no pending rows', async () => {
  const f = setup(false, 2);
  const run = (parameters: Record<string, unknown>) =>
    f.store.startExecution(
      f.id,
      f.report.id,
      { ...f.input, requestId: randomUUID(), parameters },
      'owner',
    );
  expect((await run({})).status).toBe('failed');
  const missing = await run({ KEY: 'absent' });
  expect(missing.status, missing.error).toBe('completed');
  expect(missing.result?.RETURN_CODE).toBe('01');
  expect(missing.outputs).toEqual([]);
  const cancel = setup(false, 2, (f) =>
    f.table.scripts.push(
      reportRule('cancel', 'BR', '', "instance.cancelWithMessage('no output before PDF');"),
    ),
  );
  const cancelled = await cancel.start();
  expect(cancelled.status, cancelled.error).toBe('completed');
  expect(cancelled.outputs).toEqual([]);
  const wait = setup(false, 2, (f) =>
    f.lines.scripts.push(
      reportRule('wait', 'BR', '', "session.getOptionDialog().request('Before detail');"),
    ),
  );
  const pending = await wait.start();
  expect(pending.status, pending.error).toBe('waiting');
  const stopped = await wait.store.cancelExecution(wait.id, pending.id, 'owner');
  expect(stopped.status).toBe('cancelled');
  expect(stopped.outputs).toBeUndefined();
  expect(wait.store.applicationList(wait.id, 'Dispatch_List', {}, 'owner').total).toBe(0);
});
test.each(['column', 'keys'])(
  'XF390 invalid %s definitions remain saved but cannot be published',
  (kind) => {
    expect(() =>
      setup(false, 0, (f) => {
        if (kind === 'column') f.first.columns[0]!.source = 'missing.VALUE';
        else f.first.headerFields = ['MISSING'];
      }),
    ).toThrow();
  },
);
test('XF390 native imported definitions run through canonical editing, persistence and the same engine', async () => {
  const f = headerDetailReportFixture('Native', true, 3);
  const xml = exportRuntimeFunctionsXml(f.document);
  const { bundle, sources } = importLegacyFiles({
    name: 'Native',
    files: [{ name: 'native.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  );
  const document = definition.documents[0]!;
  const report = document.functions.find((fn) => fn.type === 'XF390')!;
  report.phrases!.at(-1)!.attributes.Value = '&Text(EDITED NATIVE FOOTER)';
  report.details[1]!.name = 'Edited native notes';
  // Imported CAPTION options retain their old snapshots after canonical UI edits.
  const columns = report.details[0]!.columns;
  expect(columns[0]!.options).toContain('CAPTION(Description)');
  expect(columns[2]!.options).toContain('CAPTION(Quantity)');
  columns[0]!.caption = 'Edited heading';
  columns[2]!.caption = '';
  document.tables
    .find((table) => table.id === f.lines.id)!
    .fields.find((field) => field.id === 'QTY')!.attributes.ColumnName = 'Default quantity';
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-native390-')));
  const id = store.create({ name: 'Native' }).id;
  store.saveApplication(id, 0, definition);
  const saved = store
    .application(id)
    .definition.documents[0]!.functions.find((fn) => fn.type === 'XF390')!;
  expect(saved.details[0]!.columns[0]).toMatchObject({
    caption: 'Edited heading',
    options: expect.stringContaining('CAPTION(Description)'),
  });
  expect(saved.details[0]!.columns[2]).toMatchObject({
    caption: '',
    options: expect.stringContaining('CAPTION(Quantity)'),
  });
  store.applyApplication(id, 1, document.id);
  const state = await store.startExecution(
    id,
    f.root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
  const pdf = await inspectPdf(
    store.executionOutput(id, state.id, state.outputs![0]!.id, 'owner').bytes,
  );
  expect(pdf.text).toContain('Edited native notes');
  expect(pdf.text).toContain('EDITED NATIVE FOOTER');
  expect(pdf.text).toContain('Edited heading');
  expect(pdf.text).toContain('Default quantity');
  expect(pdf.text).not.toContain('Description');
  expect(pdf.text).not.toContain('Quantity');
  expect(pdf.text).toContain('9,007,199,254,740,995');
});
test('XF390 detail numeric NULL/default, reference NULL and exact Long overflow boundaries use shared external formatting', async () => {
  const f = setup(false, 2, (f) => {
    f.lookup.fields.push({ ...newField('SCORE', 'Score'), type: 'INTEGER' });
    f.lines.references[0]!.displayFields.push('SCORE');
    f.first.columns.push({
      source: 'unit.SCORE',
      caption: 'Score',
      visible: true,
      options: 'WITH_TOTAL',
      attributes: { Width: '12' },
    });
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "i===1?'9007199254740993':'1'",
      "i===1?null:'9223372036854775807'",
    ).replace("line.setValueOf('PRICE','1.25')", "line.setValueOf('PRICE',null)");
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  const pdf = await inspectPdf(f.output(state).bytes);
  expect(pdf.text).toContain('9,223,372,036,854,775,807');
  expect(pdf.text).not.toContain('NaN');
  expect(pdf.text).toContain('Score');
  const overflow = setup(false, 2, (f) => {
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "i===1?'9007199254740993':'1'",
      "i===1?'9223372036854775807':'1'",
    );
    f.first.columns[2]!.attributes!.Width = '45';
  });
  const done = await overflow.start();
  expect(done.status, done.error).toBe('completed');
  const result = await inspectPdf(overflow.output(done).bytes);
  const expected = formatReportField(
    overflow.lines.fields.find((field) => field.id === 'QTY')!,
    '-9223372036854775808',
    { format: 'a0', context: { now: () => new Date(0), offsetMinutes: 0 } },
  );
  expect(result.text).toContain(expected);
});
test('XF390 table cells render actual project images and decodable barcodes through the shared graphic adapter', async () => {
  const f = setup(false, 1, (f) => {
    f.lines.fields.push({ ...newField('PHOTO', 'Photo'), attributes: { TypeOptions: 'IMAGE' } });
    f.first.columns = [
      {
        source: f.lines.id + '.TEXT',
        caption: 'Barcode',
        visible: true,
        options: 'BARCODE_TYPE(128)',
        attributes: { Width: '75', Alignment: 'LEFT' },
      },
      {
        source: f.lines.id + '.PHOTO',
        caption: 'Photo',
        visible: true,
        options: '',
        attributes: { Width: '25' },
      },
    ];
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "line.setValueOf('ACTIVE',1)",
      "line.setValueOf('PHOTO','pixel.png');line.setValueOf('ACTIVE',1)",
    );
  });
  f.store.putAsset(f.id, 0, {
    path: 'pixel.png',
    name: 'pixel.png',
    kind: 'image',
    mime: 'image/png',
    metadata: {},
    base64: reportImageBase64,
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  const pdf = await inspectReportGraphics(f.output(state).bytes);
  expect(pdf.decoded).toContain('Item 1');
  expect(
    pdf.pdf.context
      .enumerateIndirectObjects()
      .some(
        ([, object]) =>
          (object instanceof PDFDict &&
            object.get(PDFName.of('Subtype'))?.toString() === '/Image') ||
          ('dict' in object &&
            object.dict instanceof PDFDict &&
            object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image'),
      ),
  ).toBe(true);
});
test('XF390 long rows split across real pages with repeated headings; total and footer follow the final fragment', async () => {
  const f = setup(false, 1, (f) => {
    f.first.columns[0]!.attributes!.Width = '60';
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "'Item '+i",
      "'BEGIN '+('long text '.repeat(600))+' FINISH'",
    );
    f.lines.fields.find((field) => field.id === 'TEXT')!.size = 10000;
    // More than one header uses the shared two-column, borderless header layout.
    f.report.phrases!.unshift({
      id: 'other-header',
      attributes: {
        ...f.report.phrases![0]!.attributes,
        Value: '&Text(SECOND HEADER)',
        Alignment: 'RIGHT',
      },
    });
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  const pdf = await inspectPdf(f.output(state).bytes);
  expect(pdf.pdf.getPageCount()).toBeGreaterThan(3);
  // Follow actual page Contents, then join emitted Tj runs: markers need not
  // fit a single line/run, and indirect-object enumeration is not page order.
  const pages = pdf.pdf.getPages().map((page) => {
    const contents = page.node.Contents();
    const streams =
      contents instanceof PDFArray
        ? contents.asArray().map((ref) => pdf.pdf.context.lookup(ref))
        : [contents];
    const content = streams
      .filter((stream): stream is PDFRawStream => stream instanceof PDFRawStream)
      .map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1'))
      .join('\n');
    return [...content.matchAll(/<([\da-f]+)>\s*Tj/gi)]
      .map((match) => Buffer.from(match[1]!, 'hex').toString('latin1'))
      .join('');
  });
  const begin = pages.findIndex((text) => text.includes('BEGIN'));
  const tail = pages.findIndex((text) => text.includes('FINISH'));
  const total = pages.findIndex((text) => text.includes('Total'));
  const footer = pages.findIndex((text) => text.includes('END OF REPORT'));
  expect(begin).toBeGreaterThanOrEqual(0);
  expect(tail).toBeGreaterThan(begin); // -1 must never pass as evidence of an emitted tail.
  expect(total).toBeGreaterThanOrEqual(tail);
  expect(footer).toBeGreaterThanOrEqual(total);
  for (let index = begin; index <= tail; index++) {
    expect(pages[index]).toContain('long text');
    for (const heading of ['No', 'Description', 'Unit', 'Quantity', 'Price'])
      expect(pages[index]).toContain(heading);
  }
  const text = pages.join('');
  expect(text).toContain('FINISH');
  expect(text.match(/Total/g)).toHaveLength(1);
  expect(text.indexOf('FINISH')).toBeLessThan(text.indexOf('Total'));
  expect(text.indexOf('Total')).toBeLessThan(text.indexOf('END OF REPORT'));
  for (const page of pages) expect(page).toContain('SECOND HEADER');
});
test('XF390 detail scripts can read qualified header/reference values; header paragraphs retain pre-detail values and footer sees changes', async () => {
  const f = setup(false, 1, (f) => {
    f.lines.scripts.push(
      reportRule(
        'header-access',
        'AR',
        'AR()',
        `if(party_LABEL.value!=='Reference party')throw Error('header reference missing'); ${f.table.id}_TITLE.value='Changed by detail';`,
      ),
    );
    f.report.phrases!.at(-1)!.attributes.Value = `&DataSource(${f.table.id}.TITLE)`;
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  const pdf = await inspectPdf(f.output(state).bytes);
  expect(pdf.text).toContain('Uncommitted record / Reference party / computed');
  expect(pdf.text).toContain('Changed by detail');
});
test('XF390 executes ten independent table blocks in canonical order without merging totals', async () => {
  const f = setup(false, 1, (f) => {
    f.report.details = Array.from({ length: 10 }, (_, i) => ({
      ...f.first,
      id: 'table' + i,
      name: 'BLOCK-' + i,
    }));
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  const pdf = await inspectPdf(f.output(state).bytes);
  expect(pdf.text.match(/Total/g)).toHaveLength(10);
  for (let i = 0; i < 10; i++) {
    expect(pdf.text).toContain('BLOCK-' + i);
    if (i)
      expect(pdf.text.indexOf('BLOCK-' + (i - 1))).toBeLessThan(pdf.text.indexOf('BLOCK-' + i));
  }
});
test('XF390 completed child output is not downloadable while caller waits and disappears on caller cancellation', async () => {
  const f = setup(false, 1, (f) => {
    f.root.scripts[0]!.text += "session.getOptionDialog().request('After PDF');";
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('waiting');
  expect(state.outputs).toBeUndefined();
  const stopped = await f.store.cancelExecution(f.id, state.id, 'owner');
  expect(stopped.status).toBe('cancelled');
  expect(stopped.outputs).toBeUndefined();
  // Native successful report close was a real shared checkpoint, not undone by parent cancellation.
  expect(f.store.applicationList(f.id, 'Dispatch_List', {}, 'owner').total).toBe(1);
});
test('XF390 accepts ten independent blocks, rejects eleven and ignores obsolete root columns', () => {
  const f = headerDetailReportFixture();
  f.report.details = Array.from({ length: 10 }, (_, i) => ({ ...f.first, id: 'block' + i }));
  expect(headerDetailReportDefinition(f.document, f.report).blocks).toHaveLength(10);
  f.report.details.push({ ...f.first, id: 'eleven' });
  expect(() => headerDetailReportDefinition(f.document, f.report)).toThrow('1〜10');
  f.report.details = [f.first];
  f.report.columns = f.first.columns;
  expect(headerDetailReportDefinition(f.document, f.report).blocks).toHaveLength(1);
});
