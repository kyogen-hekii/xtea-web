import { afterEach, expect, test } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import reference from '../../../docs/inventory/driver-outputs-1111a-reference.json';
import { o09PdfModel, o09ExcelModel } from '../../../tests/fixtures/o09-native-outputs';
import {
  inspectO09Pdf,
  decodeO09NativeBarcodes,
  inspectO09Xlsx,
} from '../../../tests/fixtures/o09-output-inspection';
import { inspectReportGraphics } from '../../../tests/fixtures/report-graphics-inspection';
import { ProjectStore } from './index';
const stores: { store: ProjectStore; path: string }[] = [];
afterEach(async () => {
  for (const entry of stores.splice(0)) {
    await entry.store.closeExecutions();
    rmSync(entry.path, { recursive: true, force: true });
  }
});
function artifact(input: { sha256: string; bytes: number }) {
  const entry = reference.o09Provenance.artifacts.find((value) => value.sha256 === input.sha256);
  if (!entry) throw Error('Missing committed artifact');
  expect(entry.file).toMatch(/^tests\/fixtures\/o09-native-outputs\/[a-f0-9]{64}\.(pdf|xlsx|png)$/);
  const bytes = readFileSync(entry.file);
  expect(bytes.length).toBe(input.bytes);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(input.sha256);
  return bytes;
}
function store() {
  const path = mkdtempSync(join(tmpdir(), 'xtea-o09-output-')),
    store = new ProjectStore(path);
  stores.push({ store, path });
  return store;
}
function markerPages(pdf: Awaited<ReturnType<typeof inspectO09Pdf>>) {
  return pdf.pages.map((page) =>
    [...page.runs.join('').matchAll(/Page-row-\d{3}/g)].map((m) => m[0]),
  );
}
// Restricted actual-output path interpreter: q/Q/cm plus m/l/re and stroke; text is
// tokenized as opaque strings. Account for iText's MediaBox+Rotate representation.
function strokeBoxes(pdf: Awaited<ReturnType<typeof inspectO09Pdf>>) {
  const boxes: number[][] = [];
  const multiply = (a: number[], b: number[]) => [
    a[0]! * b[0]! + a[2]! * b[1]!,
    a[1]! * b[0]! + a[3]! * b[1]!,
    a[0]! * b[2]! + a[2]! * b[3]!,
    a[1]! * b[2]! + a[3]! * b[3]!,
    a[0]! * b[4]! + a[2]! * b[5]! + a[4]!,
    a[1]! * b[4]! + a[3]! * b[5]! + a[5]!,
  ];
  for (const page of pdf.pages) {
    if (![0, 90].includes(page.rotation)) throw Error('Unadmitted page rotation');
    let matrix = page.rotation === 90 ? [0, -1, 1, 0, 0, page.size.width] : [1, 0, 0, 1, 0, 0];
    const stack: number[][] = [],
      args: number[] = [];
    let points: number[][] = [];
    const point = (x: number, y: number) => [
      matrix[0]! * x + matrix[2]! * y + matrix[4]!,
      matrix[1]! * x + matrix[3]! * y + matrix[5]!,
    ];
    for (const token of page.streams
      .join('\n')
      .matchAll(
        /\((?:[^()\\]|\\[\s\S])*\)|<[\da-fA-F\s]+>|\[[\s\S]*?\]|\/[\w-]+|[-+]?(?:\d*\.\d+|\d+)|[A-Za-z]+/g,
      )) {
      const value = token[0];
      if (/^[-+]?(?:\d*\.\d+|\d+)$/.test(value)) {
        args.push(Number(value));
        continue;
      }
      if (value === 'q') stack.push([...matrix]);
      if (value === 'Q') {
        const saved = stack.pop();
        if (!saved) throw Error('Unbalanced graphics state');
        matrix = saved;
      }
      if (value === 'cm') {
        if (args.length !== 6) throw Error('Invalid matrix');
        matrix = multiply(matrix, args);
      }
      if (value === 'm' || value === 'l') {
        if (args.length !== 2) throw Error('Invalid line');
        points.push(point(args[0]!, args[1]!));
      }
      if (value === 're') {
        const [x, y, w, h] = args;
        if (args.length !== 4) throw Error('Invalid rectangle');
        points.push(point(x!, y!), point(x! + w!, y! + h!));
      }
      if (value === 'c' || value === 'v' || value === 'y')
        throw Error('Curved paths outside inspection scope');
      if (value === 'S' || value === 's') {
        if (points.length) {
          const xs = points.map((p) => p[0]!),
            ys = points.map((p) => p[1]!);
          boxes.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
        }
        points = [];
      }
      if (['f', 'F', 'n'].includes(value)) points = [];
      args.length = 0;
    }
  }
  return boxes;
}
function captureWebOutput(
  name: string,
  imported: boolean,
  extension: string,
  bytes: Buffer,
  definition: unknown,
) {
  const directory =
    '.scratch/o09-native/web-outputs/' + name + '-' + (imported ? 'imported' : 'authored');
  mkdirSync(directory, { recursive: true });
  const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
  const sources = [
    'packages/storage/src/application-o09-native-outputs.test.ts',
    'tests/fixtures/o09-native-outputs.ts',
    'tests/fixtures/o09-output-inspection.ts',
    'tests/fixtures/report-graphics-inspection.ts',
  ];
  const file = directory + '/actual.' + extension;
  writeFileSync(file, bytes);
  writeFileSync(directory + '/definition.json', JSON.stringify(definition, null, 2));
  writeFileSync(
    directory + '/manifest.json',
    JSON.stringify(
      {
        format: 'o09-output-readback',
        version: 1,
        case: name,
        route: imported ? 'imported' : 'authored',
        capture: 'docs/inventory/driver-outputs-1111a-reference.json',
        captureSha256: hash(readFileSync('docs/inventory/driver-outputs-1111a-reference.json')),
        inputHashes: Object.fromEntries(sources.map((file) => [file, hash(readFileSync(file))])),
        definitionSha256: hash(JSON.stringify(definition)),
        artifact: { file, bytes: bytes.length, sha256: hash(bytes) },
        status:
          'Diagnostic artifact only. Fresh unit JSON plus gate provenance bind runtime inputs; no verdict is inferred from this file.',
      },
      null,
      2,
    ),
  );
}
function observation(name: string, value: unknown) {
  mkdirSync('.scratch/o09-native', { recursive: true });
  writeFileSync(
    '.scratch/o09-native/output-observed-' + name + '.json',
    JSON.stringify(value, null, 2),
  );
}
async function pdfOutput(imported: boolean, item: (typeof reference.binary.pdfOutputs)[number]) {
  const model = o09PdfModel(imported, item),
    s = store(),
    id = s.create({ name: 'O09 PDF' }).id;
  s.putAsset(id, 0, {
    path: 'pictures/mark.png',
    name: 'mark.png',
    kind: 'image',
    mime: 'image/png',
    metadata: {},
    base64: artifact(reference.binary.imageInput).toString('base64'),
  });
  s.saveApplication(id, 0, model.definition);
  s.applyApplication(id, 1, model.document.id);
  s.writeApplicationRecord(id, model.form, 'create', {
    definitionRevision: 1,
    values: model.values,
  });
  const before = s.applicationRecord(id, model.form, { KEY: 'one' }, 'owner');
  const state = await s.startExecution(
    id,
    model.report,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { KEY: 'one' } },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
  expect(state.outputs).toHaveLength(1);
  const bytes = s.executionOutput(id, state.id, state.outputs![0]!.id, 'owner').bytes,
    web = await inspectO09Pdf(bytes);
  expect(s.applicationRecord(id, model.form, { KEY: 'one' }, 'owner').values).toEqual(
    before.values,
  );
  return { model, s, id, bytes, web };
}
for (const item of reference.binary.pdfOutputs)
  test.each([false, true])(`O09 output ${item.case} authored/imported %s`, async (imported) => {
    const { model, bytes, web } = await pdfOutput(imported, item);
    for (const side of ['binary', 'pinned'] as const) {
      const captured = reference[side].pdfOutputs.find((p) => p.case === item.case)!;
      const native = await inspectO09Pdf(artifact(captured.artifact));
      expect(reference[side].businessRowsAfter).toEqual([]);
      // Named A5 landscape: iText portrait+Rotate90 and Web landscape MediaBox are equivalent
      // representations. Raw geometry remains observable; tolerance is sub-point paper conversion.
      expect(native.pages[0]!.displaySize).toEqual({ width: 595, height: 420 });
      expect(
        Math.abs(web.pages[0]!.displaySize.width - native.pages[0]!.displaySize.width),
      ).toBeLessThan(0.5);
      expect(
        Math.abs(web.pages[0]!.displaySize.height - native.pages[0]!.displaySize.height),
      ).toBeLessThan(0.5);
      const sourceText = native.pages.map((p) => p.runs.join('')).join('\n'),
        webText = web.pages.map((p) => p.runs.join('')).join('\n');
      if (item.case === 'text-numbers') {
        for (const text of ['Native header', 'Value: -1,234.50 / 9007199254740993']) {
          expect(sourceText).toContain(text);
          expect(webText).toContain(text);
        }
        expect(web.pages).toHaveLength(native.pages.length);
      } else if (item.case === 'page-boundaries') {
        const expected = markerPages(native),
          actual = markerPages(web);
        expect(actual.flat()).toEqual(expected.flat());
        expect(expected.map((p) => p.length)).toEqual([14, 14, 14, 14, 14, 14, 6]);
        for (const page of [...native.pages, ...web.pages])
          expect(page.runs.join('')).toContain('Page header');
        for (const pdf of [native, web])
          pdf.pages.forEach((page, index) =>
            expect(page.runs.join('')).toContain('--' + (index + 1) + '--'),
          );
        if (!imported && side === 'binary')
          observation('page-boundaries', {
            native: expected.map((p) => p.length),
            web: actual.map((p) => p.length),
            nativeText: sourceText,
            webText,
          });
      } else if (item.case === 'geometry-images') {
        for (const box of [
          [12, 20, 200, 20],
          [220, 20, 260, 40],
        ]) {
          expect(strokeBoxes(native)).toContainEqual(box);
          expect(strokeBoxes(web)).toContainEqual(box);
        }
        expect(artifact(reference[side].imageInput)).toEqual(artifact(reference.binary.imageInput));
        const pixels = (value: typeof native) => [
          ...new Set(
            value.images.filter((i) => i.width === 2 && i.height === 1).map((i) => i.pixels),
          ),
        ];
        expect(pixels(native)).toEqual(['ff000000ff00']);
        expect(pixels(web)).toEqual(pixels(native));
        expect(
          native.pages
            .flatMap((p) => p.streams)
            .join('')
            .match(/\/img\d+ Do/g),
        ).toHaveLength(2);
        // Resource deduplication is not a missing image: inspect actual drawing occurrences.
        expect(
          web.pages
            .flatMap((p) => p.streams)
            .join('')
            .match(/\/[\w.-]+\s+Do/g),
        ).toHaveLength(2);
        expect(webText).toContain('Anchor');
      } else {
        const expected = await decodeO09NativeBarcodes(native),
          actual = (await inspectReportGraphics(bytes)).decoded;
        const code = (captured.displays as Record<string, string>)['NATIVE_PAPER.CODE'];
        expect(expected).toEqual([code]);
        expect(actual).toEqual(expected);
      }
    }
    captureWebOutput(item.case, imported, 'pdf', Buffer.from(bytes), model.definition);
  });
test.each([false, true])(
  'O09-1111A-08 PDF pages match original membership authored/imported %s',
  async (imported) => {
    const item = reference.binary.pdfOutputs.find((item) => item.case === 'page-boundaries')!;
    const { web } = await pdfOutput(imported, item);
    for (const side of ['binary', 'pinned'] as const) {
      const original = reference[side].pdfOutputs.find((item) => item.case === 'page-boundaries')!;
      const native = await inspectO09Pdf(artifact(original.artifact));
      expect(markerPages(web)).toEqual(markerPages(native));
    }
  },
);

async function workbookOutput(imported: boolean) {
  const model = o09ExcelModel(imported),
    s = store(),
    id = s.create({ name: 'O09 workbook' }).id;
  s.saveApplication(id, 0, model.definition);
  s.applyApplication(id, 1, model.document.id);
  for (const values of model.rows)
    s.writeApplicationRecord(id, model.form, 'create', { definitionRevision: 1, values });
  const before = s.applicationRecord(id, model.form, { ID: '001' }, 'owner').values;
  const state = await s.startExecution(
    id,
    model.root,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('waiting');
  s.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
  const output = s.outputExecutionExcel(
    id,
    state.id,
    { stepId: state.pending!.stepId, source: '0', values: {} },
    'owner',
  );
  return { model, s, id, state, before, output, web: inspectO09Xlsx(output.bytes) };
}
test.each([false, true])('O09 output list-cells authored/imported %s', async (imported) => {
  const { model, s, id, state, before, output, web } = await workbookOutput(imported);
  for (const side of ['binary', 'pinned'] as const) {
    const captured = reference[side].excelOutputs[0]!,
      native = inspectO09Xlsx(artifact(captured.artifact));
    expect(captured.databaseRows).toEqual(reference.binary.excelOutputs[0]!.databaseRows);
    for (const location of ['B2', 'C2', 'D2', 'B3', 'C3', 'D3'])
      expect({ ...web.cells[location], storageType: '' }).toEqual({
        ...native.cells[location],
        storageType: '',
      });
    for (const row of ['2', '3']) {
      expect(native.cells['A' + row]?.type).toBe('number');
      expect(web.cells['A' + row]?.type).toBe('number');
      expect(Number(web.cells['A' + row]?.value)).toBe(Number(native.cells['A' + row]?.value));
    }
    expect(native.cells.E2).toMatchObject({ type: 'number', value: '1.0E18' });
    expect(native.cells.E3).toMatchObject({ type: 'number', value: '0.0' });
    // E3 is a separate finding12: no coercion of an absent/blank numeric lexeme to zero.
    // Ordinary matching projections deliberately exclude that cell.
    expect(
      Object.values(native.cells)
        .map((c) => c.value)
        .join(''),
    ).not.toContain('hidden-');
    expect(
      Object.values(web.cells)
        .map((c) => c.value)
        .join(''),
    ).not.toContain('hidden-');
    expect(Object.values(web.files).join('')).not.toMatch(
      /<f[ >]|<hyperlink|TargetMode="External"/,
    );
    expect(Object.values(native.files).join('')).not.toMatch(
      /<f[ >]|<hyperlink|TargetMode="External"/,
    );
    if (!imported && side === 'binary')
      observation('workbook', { native: native.cells, web: web.cells, warnings: output.warnings });
  }
  await s.cancelExecution(id, state.id, 'owner');
  expect(s.applicationRecord(id, model.form, { ID: '001' }, 'owner').values).toEqual(before);
  captureWebOutput('list-cells', imported, 'xlsx', output.bytes, model.definition);
});

// Normalize only equivalent numeric XML spellings with integer/string arithmetic,
// never coerce a large decimal through JS Number or erase its logical cell type.
function numericLexeme(text: string) {
  const m = /^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!m) throw Error('Invalid numeric cell');
  const exponent = Number(m[4] ?? 0) - (m[3]?.length ?? 0);
  if (Math.abs(exponent) > 1000) throw Error('Unbounded numeric exponent');
  let digits = BigInt(m[2]! + (m[3] ?? '')).toString();
  if (exponent >= 0) digits += '0'.repeat(exponent);
  else {
    digits = digits.padStart(1 - exponent, '0');
    digits = digits.slice(0, exponent) + '.' + digits.slice(exponent);
  }
  digits = digits.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return (m[1] === '-' && digits !== '0' ? '-' : '') + digits;
}
test.each([false, true])(
  'O09-1111A-09 Excel cell has original numeric value and type authored/imported %s',
  async (imported) => {
    const { web } = await workbookOutput(imported);
    for (const side of ['binary', 'pinned'] as const) {
      const native = inspectO09Xlsx(artifact(reference[side].excelOutputs[0]!.artifact));
      const actual = web.cells.E2!,
        original = native.cells.E2!;
      expect(actual.type).toBe(original.type);
      expect(numericLexeme(actual.value)).toBe(numericLexeme(original.value));
      expect(actual.format).toBe(original.format);
    }
  },
);
test.fails.each([false, true])(
  'O09-1111A-12 Excel NULL cell has captured numeric zero authored/imported %s',
  async (imported) => {
    const { web } = await workbookOutput(imported);
    for (const side of ['binary', 'pinned'] as const) {
      const native = inspectO09Xlsx(artifact(reference[side].excelOutputs[0]!.artifact));
      expect(web.cells.E3?.type).toBe(native.cells.E3!.type);
      expect(numericLexeme(web.cells.E3!.value)).toBe(numericLexeme(native.cells.E3!.value));
      expect(web.cells.E3!.format).toBe(native.cells.E3!.format);
    }
  },
);
test.each([false, true])(
  'O09 XLSX reader distinguishes delivered blank NULL from zero authored/imported %s',
  async (imported) => {
    const { web } = await workbookOutput(imported);
    // Artifact parser regression, not a product-policy assertion: inspect physical XML.
    const sheet = web.files['xl/worksheets/sheet1.xml']!,
      raw = /<c\b[^>]*\br="E3"[^>]*(?:\/>|>[\s\S]*?<\/c>)/.exec(sheet)?.[0];
    expect(raw).toBeDefined();
    if (!/<v(?:\s|>)/.test(raw!)) expect(web.cells.E3).toMatchObject({ type: 'blank', value: '' });
    else expect(web.cells.E3!.value).not.toBe('');
    const native = inspectO09Xlsx(artifact(reference.binary.excelOutputs[0]!.artifact));
    expect(native.cells.E3).toMatchObject({ type: 'number', value: '0.0', format: '#,##0.00' });
    expect(() => numericLexeme('')).toThrow('Invalid numeric cell');
  },
);
