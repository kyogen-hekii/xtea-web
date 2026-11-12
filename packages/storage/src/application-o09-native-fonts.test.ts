import { afterEach, expect, test } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import reference from '../../../docs/inventory/driver-fonts-1111a-reference.json';
import { o09PdfModel } from '../../../tests/fixtures/o09-native-outputs';
import { inspectO09Fonts } from '../../../tests/fixtures/o09-font-inspection';
import { ProjectStore } from './index';
const stores: ProjectStore[] = [];
afterEach(async () => {
  for (const s of stores.splice(0)) {
    await s.closeExecutions();
    rmSync(s.root, { recursive: true, force: true });
  }
});
const hash = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');
function artifact(input: { sha256: string; bytes: number }) {
  const entry = reference.o09Provenance.artifacts.find((v) => v.sha256 === input.sha256);
  if (!entry) throw Error('Missing committed font artifact');
  const bytes = readFileSync(entry.file);
  expect(bytes.length).toBe(input.bytes);
  expect(hash(bytes)).toBe(input.sha256);
  return bytes;
}
async function web(imported: boolean, item: (typeof reference.binary.pdfOutputs)[number]) {
  const model = o09PdfModel(imported, item, [
      {
        id: 'JP',
        attributes: { ID: 'JP', PDFFontName: 'fonts/japanese.ttf', PDFEncoding: 'Identity-H' },
      },
    ]),
    s = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o09-font-')));
  stores.push(s);
  const id = s.create({ name: 'Font readback' }).id;
  s.putAsset(id, 0, {
    path: 'fonts/japanese.ttf',
    name: 'japanese.ttf',
    kind: 'font',
    mime: 'font/ttf',
    metadata: {},
    base64: artifact(reference.binary.fontInput).toString('base64'),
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
  const output = state.outputs![0]!,
    delivered = s.executionOutput(id, state.id, output.id, 'owner');
  expect(delivered.mime).toBe('application/pdf');
  expect(output.warnings ?? []).toEqual([]);
  expect(s.applicationRecord(id, model.form, { KEY: 'one' }, 'owner')).toEqual(before);
  const directory =
    '.scratch/o09-native/web-fonts/' + item.case + '-' + (imported ? 'imported' : 'authored');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'output.pdf'), delivered.bytes);
  writeFileSync(join(directory, 'definition.json'), JSON.stringify(model.definition));
  writeFileSync(
    join(directory, 'manifest.json'),
    JSON.stringify({
      kind: 'diagnostic-readback-not-verdict',
      captureSha256: hash(readFileSync('docs/inventory/driver-fonts-1111a-reference.json')),
      definitionSha256: hash(JSON.stringify(model.definition)),
      pdfSha256: hash(delivered.bytes),
      inputFontSha256: reference.binary.fontInput.sha256,
    }),
  );
  return inspectO09Fonts(delivered.bytes);
}
async function compareFonts(imported: boolean, index: number) {
  const item = reference.binary.pdfOutputs[index]!;
  const native = await inspectO09Fonts(artifact(item.artifact)),
    pinned = await inspectO09Fonts(artifact(reference.pinned.pdfOutputs[index]!.artifact)),
    actual = await web(imported, item);
  const projection = (v: typeof native) => ({
    text: v.text,
    bold: v.bold,
    italic: v.italic,
    underline: v.horizontalStrokes > 0,
    glyphs: v.glyphs,
  });
  const directory =
    '.scratch/o09-native/web-fonts/' + item.case + '-' + (imported ? 'imported' : 'authored');
  writeFileSync(
    join(directory, 'observation.json'),
    JSON.stringify(
      {
        native: projection(native),
        pinned: projection(pinned),
        web: projection(actual),
        nativeFaces: native.faces,
        webFaces: actual.faces,
      },
      null,
      2,
    ),
  );
  expect(projection(pinned)).toEqual(projection(native));
  expect(actual.pages).toHaveLength(native.pages.length);
  expect(actual.text).toBe(native.text);
  expect(actual.bold).toBe(native.bold);
  expect(actual.italic).toBe(native.italic);
  expect(actual.horizontalStrokes > 0).toBe(native.horizontalStrokes > 0);
  if (item.case === 'japanese') {
    expect(artifact(reference.pinned.fontInput)).toEqual(artifact(reference.binary.fontInput));
    expect(native.glyphs.map((g) => g.text)).toEqual(['日', '本', '語']);
    expect(actual.glyphs).toEqual(native.glyphs);
    expect(native.glyphs.every((g) => g.outline.length > 0)).toBe(true);
  }
}
test.each([false, true])('O09 font style-NORMAL authored/imported %s', (imported) =>
  compareFonts(imported, 0),
);
test.each([false, true])('O09 font style-BOLD authored/imported %s', (imported) =>
  compareFonts(imported, 1),
);
test.each([false, true])('O09 font style-ITALIC authored/imported %s', (imported) =>
  compareFonts(imported, 2),
);
test.each([false, true])('O09 font style-BOLDITALIC authored/imported %s', (imported) =>
  compareFonts(imported, 3),
);
test.each([false, true])('O09 font style-UNDERLINE authored/imported %s', (imported) =>
  compareFonts(imported, 4),
);
test.each([false, true])('O09 font japanese authored/imported %s', (imported) =>
  compareFonts(imported, 5),
);
