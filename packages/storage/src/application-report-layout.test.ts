import { expect, test } from 'vitest';
import {
  canMergePhraseChunks,
  PhraseChunkSequence,
  wrapReportAtoms,
  type PhraseChunkFont,
  type PhraseTextChunk,
} from './application-report-layout';
import { renderReportPdf } from './application-report-pdf';
import { reportFixture } from '../../../tests/fixtures/report-pdf';
import { reportDefinition } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { renderReportGraphic } from './application-report-graphics';
import { reportImageBase64 } from '../../../tests/fixtures/report-graphics';
import { inspectO09Fonts } from '../../../tests/fixtures/o09-font-inspection';
import { inspectPdf, spacedPdfText } from '../../../tests/fixtures/pdf-inspection';
import { PDFDocument, StandardFonts } from 'pdf-lib';

type Atom = { text?: string; width: number; color?: string };
const blank = { text: ' ', width: 1 };
const atoms = (text: string, color?: string): Atom[] =>
  Array.from(text, (text) => ({ text, width: text === '\n' ? 0 : 1, color }));
const lines = (input: Atom[], width: number) => {
  // These are preassembled glyph fixtures, not source tokens. Assign identity
  // to each declared text/color run; production must use PhraseChunkSequence.
  let chunk = {},
    previous: Atom | undefined;
  const compiled = input.map((atom) => {
    if (
      !previous ||
      atom.text === undefined ||
      previous.text === undefined ||
      atom.color !== previous.color
    )
      chunk = {};
    previous = atom;
    return { ...atom, chunk };
  });
  return wrapReportAtoms(compiled, width, { ...blank, chunk: {} }).map((line) =>
    line.map((a) => a.text ?? '[image]').join(''),
  );
};

test.each([
  ['alpha beta gamma', 9, ['alpha', 'beta', 'gamma']],
  ['alpha-beta', 7, ['alpha-', 'beta']],
  ['ab‐cdef', 5, ['ab‐', 'cdef']],
  ['abcdefghij', 4, ['abcd', 'efgh', 'ij']],
  ['abc defghijk', 6, ['abc', 'defghi', 'jk']],
  ['日本語日本語', 4, ['日本語日', '本語']],
  ['ｱｲｳｴｵｶ', 4, ['ｱｲｳｴ', 'ｵｶ']],
  ['a\nb\n', 10, ['a', 'b']],
  ['\n\na', 10, [' ', ' ', 'a']],
  ['alpha  beta', 6, ['alpha', 'beta']],
  ['   ', 1, [' ']],
  ['   abc def', 2, ['ab', 'c', 'de', 'f']],
  ['alpha beta ', 20, ['alpha beta ']],
] as const)('native split/truncate %j width=%i', (text, width, expected) => {
  expect(lines(atoms(text), width)).toEqual(expected);
});

test('an unsplittable text chunk moves off a populated line before character truncation; colors and graphics delimit chunks', () => {
  expect(lines([{ width: 3 }, ...atoms('abcdef')], 6)).toEqual(['[image]', 'abcdef']);
  expect(lines([{ width: 0 }, ...atoms('abcdef')], 4)).toEqual(['[image]abcd', 'ef']);
  expect(lines([...atoms('ab', 'red'), ...atoms('cdef', 'blue')], 4)).toEqual(['ab', 'cdef']);
  expect(lines([...atoms('a ', 'red'), ...atoms('  abc', 'blue')], 4)).toEqual(['a', 'abc']);
  expect(lines([...atoms('ab', 'red'), ...atoms('cdef', 'red')], 4)).toEqual(['abcd', 'ef']);
  expect(lines([...atoms('ab'), { width: 3 }, ...atoms('cd')], 4)).toEqual(['ab', '[image]', 'cd']);
  expect(lines([...atoms('ab'), { width: 0 }, ...atoms('cdef')], 4)).toEqual(['ab[image]', 'cdef']);
  expect(() => lines([{ width: 5 }], 4)).toThrow('印字幅');
});

test('word-content inspection adds only physical baseline separators; raw strings and same-line splits remain exact', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([200, 200]);
  page.drawText('A', { x: 10, y: 100, size: 12, font });
  page.drawText('B', { x: 20, y: 100, size: 12, font });
  page.drawText('C', { x: 10, y: 82, size: 12, font });
  page.drawText(' a  b ', { x: 10, y: 64, size: 12, font });
  const read = await inspectPdf(await pdf.save({ useObjectStreams: false }));
  expect(read.text).toBe('ABC a  b ');
  expect(spacedPdfText(read)).toBe('AB C a  b ');
});

for (const type of ['XF290', 'XF390'] as const)
  test(`${type} uses shared paragraph word wrapping and 18pt baselines in delivered PDF`, async () => {
    const f = reportFixture('SharedWords');
    f.report.type = type;
    f.report.attributes = { PageSize: 'A6', Margins: '24;24;24;24' };
    f.report.phrases = [
      {
        id: 'words',
        attributes: {
          Block: 'PARAGRAPH',
          FontID: 'BODY',
          FontSize: '12',
          FontStyle: 'NORMAL',
          Alignment: 'LEFT',
          Value: '&Text(alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu)',
        },
      },
    ];
    const pdf = await inspectO09Fonts(
      await renderReportPdf({
        document: f.document,
        fn: f.report,
        definition: reportDefinition(f.document, f.report),
        assets: [],
        text: (token) => ({ text: token.args[0]! }),
      }),
    );
    expect(pdf.pageLines, JSON.stringify(pdf.pageLines)).toEqual([
      [
        // Helvetica/12 unkerned width: 246.144pt <= 249pt; adding
        // " iota" is 268.824pt > 249pt. Native wraps before that word.
        'alpha beta gamma delta epsilon zeta eta theta',
        'iota kappa lambda mu',
      ],
    ]);
    const positions = pdf.positionedPageLines[0]!;
    expect(positions[0]!.y - positions[1]!.y).toBe(18);
  });

for (const type of ['XF290', 'XF390'] as const)
  for (const geometry of ['Line', 'Rect'] as const)
    for (const suffix of ['CDEF', 'CDEFGH'])
      test.each([false, true])(
        `RV-FIX-1113a-1111A-01 ${type} ${geometry} preserves Courier chunks and page membership ${suffix} imported=%s`,
        async (imported) => {
          const f = reportFixture('NonFlowWords');
          f.report.type = type;
          f.document.editorSystem!.printFonts[0]!.attributes.PDFFontName = 'Courier';
          // A6 width297: 30pt flow width, 54pt body height. Courier/12 is
          // 7.2pt per glyph, so four glyphs fit. A third wrapped line would
          // change page membership; the following Z must be on page2 alone.
          f.report.attributes = { PageSize: 'A6', Margins: '24;243;24;342' };
          const shape = geometry === 'Line' ? '&Line(10;10;20;10)' : '&Rect(10;10;20;20)';
          const phrase = (id: string, value: string) => ({
            id,
            attributes: {
              Block: 'PARAGRAPH',
              FontID: 'BODY',
              FontSize: '12',
              FontStyle: 'NORMAL',
              Alignment: 'LEFT',
              SpacingAfter: '0',
              Value: value,
            },
          });
          f.report.phrases = [
            phrase('wrapped', '&Text(AB)' + shape + '&Text(' + suffix + ')'),
            phrase('tail', '&Text(Z)'),
          ];
          let document = f.document,
            fn = f.report;
          if (imported) {
            const { bundle, sources } = importLegacyFiles({
              name: 'Non-flow words',
              files: [
                {
                  name: 'non-flow.xeaf',
                  base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
                },
              ],
            });
            document = applicationFromLegacy(
              bundle,
              Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
            ).documents[0]!;
            fn = document.functions.find((candidate) => candidate.id === fn.id)!;
          }
          const read = await inspectO09Fonts(
            await renderReportPdf({
              document,
              fn,
              definition: reportDefinition(document, fn),
              assets: [],
              text: (token) => ({ text: token.args[0]! }),
              graphics: renderReportGraphic,
            }),
          );
          expect(read.pageLines).toEqual([['ABCD', suffix === 'CDEF' ? 'EF' : 'EFGH'], ['Z']]);
          const drawing = geometry === 'Line' ? '10 10 m\n20 10 l' : '1 0 0 1 10 10 cm';
          expect(read.pages[0]!.streams.join('\n')).toContain(drawing);
          expect(read.pages[1]!.streams.join('\n')).not.toContain(drawing);
        },
      );

test('absolute adapter graphics do not create chunk boundaries, contribute width/leading or follow paragraph admission', async () => {
  const f = reportFixture('AbsoluteAdapter');
  f.document.editorSystem!.printFonts[0]!.attributes.PDFFontName = 'Courier';
  f.report.attributes = { PageSize: 'A6', Margins: '24;243;24;342' };
  const phrase = (id: string, value: string) => ({
    id,
    attributes: {
      Block: 'PARAGRAPH',
      FontID: 'BODY',
      FontSize: '12',
      FontStyle: 'NORMAL',
      Alignment: 'LEFT',
      Value: value,
    },
  });
  f.report.phrases = [
    phrase('before', '&Text(X)'),
    phrase('absolute', '&Text(AB)&Image(absolute)&Text(CDEFGH)'),
  ];
  const read = await inspectO09Fonts(
    await renderReportPdf({
      document: f.document,
      fn: f.report,
      definition: reportDefinition(f.document, f.report),
      assets: [],
      text: (token) => ({ text: token.args[0]! }),
      graphics: async () => ({
        positioning: 'absolute',
        width: 300,
        height: 400,
        draw: (page, x, y) =>
          page.drawLine({ start: { x: x + 10, y: y + 10 }, end: { x: x + 20, y: y + 10 } }),
      }),
    }),
  );
  expect(read.pageLines).toEqual([['X'], ['ABCD', 'EFGH']]);
  expect(read.pages[0]!.streams.join('\n')).toContain('10 10 m\n20 10 l');
  expect(read.pages[1]!.streams.join('\n')).not.toContain('10 10 m\n20 10 l');
});

const baseFace = {},
  otherFace = {};
const chunkFont: PhraseChunkFont = {
  baseFont: baseFace,
  family: -1,
  size: 12,
  style: 0,
  color: null,
};
const textChunk = (content = 'AB', changes: Partial<PhraseTextChunk> = {}): PhraseTextChunk => ({
  content,
  font: { ...chunkFont },
  ...changes,
});
const sharedAttributes = {};
test.each([
  ['no previous Chunk', undefined, textChunk(), false],
  ['same effective Font and ordinary content', textChunk(), textChunk('CD'), true],
  ['incoming attributes even when empty', textChunk(), textChunk('CD', { attributes: {} }), false],
  [
    'previous attributes even when empty',
    textChunk('AB', { attributes: {} }),
    textChunk('CD'),
    false,
  ],
  [
    'equal attribute identity does not allow merging',
    textChunk('AB', { attributes: sharedAttributes }),
    textChunk('CD', { attributes: sharedAttributes }),
    false,
  ],
  [
    'null attribute maps are absent',
    textChunk('AB', { attributes: null }),
    textChunk('CD', { attributes: null }),
    true,
  ],
  ['previous empty content', textChunk(''), textChunk('CD'), false],
  ['incoming empty content', textChunk(), textChunk(''), false],
  ['previous Java whitespace', textChunk(' \t\r\n'), textChunk('CD'), false],
  ['incoming Java whitespace', textChunk(), textChunk(' \t\r\n'), false],
  ['NBSP is not trimmed by Java', textChunk('\u00a0'), textChunk('CD'), true],
  ['incoming null Font OR', textChunk(), textChunk('CD', { font: null }), true],
  [
    'previous null Font is not equal to concrete incoming',
    textChunk('AB', { font: null }),
    textChunk('CD'),
    false,
  ],
  ['both null Font', textChunk('AB', { font: null }), textChunk('CD', { font: null }), true],
  [
    'different base Font',
    textChunk(),
    textChunk('CD', { font: { ...chunkFont, baseFont: otherFace } }),
    false,
  ],
  [
    'Font.compareTo incoming-null-base asymmetry',
    textChunk(),
    textChunk('CD', { font: { ...chunkFont, baseFont: null } }),
    true,
  ],
  [
    'Font.compareTo concrete incoming base differs from previous null',
    textChunk('AB', { font: { ...chunkFont, baseFont: null } }),
    textChunk('CD'),
    false,
  ],
  ['different family', textChunk(), textChunk('CD', { font: { ...chunkFont, family: 0 } }), false],
  ['different size', textChunk(), textChunk('CD', { font: { ...chunkFont, size: 14 } }), false],
  ['different style', textChunk(), textChunk('CD', { font: { ...chunkFont, style: 1 } }), false],
  [
    'different color',
    textChunk('AB', { font: { ...chunkFont, color: '1,0,0' } }),
    textChunk('CD', { font: { ...chunkFont, color: '0,0,1' } }),
    false,
  ],
  [
    'default-null color differs from explicit black',
    textChunk(),
    textChunk('CD', { font: { ...chunkFont, color: '0,0,0' } }),
    false,
  ],
] as const)('RV-FIX-1113a-1111A-03 Phrase.addChunk: %s', (_label, previous, incoming, expected) => {
  expect(canMergePhraseChunks(previous, incoming)).toBe(expected);
});

test('Phrase chunk sequencing retains the previous Font on append and preserves empty/non-Chunk barriers', () => {
  const sequence = new PhraseChunkSequence();
  const first = sequence.add(textChunk());
  expect(sequence.add(textChunk('CD', { font: null }))).toBe(first);
  expect(sequence.add(textChunk('EF'))).toBe(first); // previous Font was not replaced by null
  const empty = sequence.add(textChunk(''));
  expect(empty).not.toBe(first);
  const next = sequence.add(textChunk('GH'));
  expect(next).not.toBe(empty);
  expect(next).not.toBe(first);
  sequence.barrier(); // inline image/attribute-bearing or non-Chunk predecessor
  expect(sequence.add(textChunk('IJ'))).not.toBe(next);
});

const phraseCases = [
  {
    name: 'independent leading space',
    value: '&Text( )&Text(ABCDEF)',
    pages: [[' ', 'ABCD'], ['EF'], ['Z']],
  },
  { name: 'single token leading space', value: '&Text( ABCDEF)', pages: [['ABCD', 'EF'], ['Z']] },
  {
    name: 'two independent spaces',
    value: '&Text( )&Text( )&Text(ABCDEF)',
    pages: [['  ', 'ABCD'], ['EF'], ['Z']],
  },
  {
    name: 'independent middle space',
    value: '&Text(AB)&Text( )&Text(CDEF)',
    pages: [['AB ', 'CDEF'], ['Z']],
  },
  { name: 'single token middle space', value: '&Text(AB CDEF)', pages: [['AB', 'CDEF'], ['Z']] },
  {
    name: 'empty token is a chunk barrier',
    value: '&Text(AB)&Text()&Text(CDEF)',
    pages: [['AB', 'CDEF'], ['Z']],
  },
  {
    name: 'NBSP tokens may merge',
    value: '&Text(\u00a0)&Text(ABCDEF)',
    pages: [['\u00a0ABC', 'DEF'], ['Z']],
  },
  { name: 'same inherited Font', value: '&Text(AB)&Text(CDEF)', pages: [['ABCD', 'EF'], ['Z']] },
  {
    name: 'null versus explicit black Font',
    value: '&Text(AB)&DataSource(TITLE)',
    pages: [['AB', 'CDEF'], ['Z']],
  },
  {
    name: 'same explicit black Font',
    value: '&DataSource(TITLE)&DataSource(LOOKUP)',
    colors: ['black', '#000000'],
    pages: [['ABCD', 'EF'], ['Z']],
  },
  {
    name: 'different explicit Font colors',
    value: '&DataSource(TITLE)&DataSource(LOOKUP)',
    colors: ['red', 'blue'],
    pages: [['AB', 'CDEF'], ['Z']],
  },
  {
    name: 'same explicit Font color aliases',
    value: '&DataSource(TITLE)&DataSource(LOOKUP)',
    colors: ['red', '#ff0000'],
    pages: [['ABCD', 'EF'], ['Z']],
  },
  {
    name: 'attribute-bearing image separates chunks',
    value: '&Text(AB)&Image(pixel.png;0;0;1;1)&Text(CDEF)',
    pages: [['AB', 'CDEF'], ['Z']],
  },
];
for (const type of ['XF290', 'XF390'] as const)
  for (const item of phraseCases)
    test.each([false, true])(
      `RV-FIX-1113a-1111A-03 ${type} ${item.name} real PDF imported=%s`,
      async (imported) => {
        const f = reportFixture('ChunkConditions');
        f.report.type = type;
        f.document.editorSystem!.printFonts[0]!.attributes.PDFFontName = 'Courier';
        f.report.attributes = { PageSize: 'A6', Margins: '24;243;24;342' };
        const value = item.value
          .replaceAll('DataSource(TITLE)', 'DataSource(' + f.table.id + '.TITLE)')
          .replaceAll('DataSource(LOOKUP)', 'DataSource(' + f.table.id + '.LOOKUP)');
        const phrase = (id: string, text: string) => ({
          id,
          attributes: {
            Block: 'PARAGRAPH',
            FontID: 'BODY',
            FontSize: '12',
            FontStyle: 'NORMAL',
            Alignment: 'LEFT',
            SpacingAfter: '0',
            Value: text,
          },
        });
        f.report.phrases = [phrase('chunks', value), phrase('tail', '&Text(Z)')];
        let document = f.document,
          fn = f.report;
        if (imported) {
          const { bundle, sources } = importLegacyFiles({
            name: 'Chunk conditions',
            files: [
              {
                name: 'chunks.xeaf',
                base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
              },
            ],
          });
          document = applicationFromLegacy(
            bundle,
            Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
          ).documents[0]!;
          fn = document.functions.find((candidate) => candidate.id === fn.id)!;
        }
        const isPair = item.value.startsWith('&DataSource');
        const pdf = await inspectO09Fonts(
          await renderReportPdf({
            document,
            fn,
            definition: reportDefinition(document, fn),
            assets: [
              {
                path: 'pixel.png',
                name: 'pixel.png',
                mime: 'image/png',
                kind: 'image',
                base64: reportImageBase64,
                metadata: {},
              },
            ],
            text: (token) =>
              token.kind !== 'DataSource'
                ? { text: token.args[0]! }
                : {
                    text: token.args[0]!.endsWith('.TITLE') ? (isPair ? 'AB' : 'CDEF') : 'CDEF',
                    color: item.colors?.[token.args[0]!.endsWith('.TITLE') ? 0 : 1],
                  },
            graphics: renderReportGraphic,
          }),
        );
        expect(pdf.pageLines).toEqual(item.pages);
        expect(pdf.positionedPageLines.map((lines) => lines.map((line) => line.y))).toEqual(
          item.pages.map((lines) => lines.map((_, i) => 378 - i * 18)),
        );
        expect(pdf.pages.map((page) => page.size)).toEqual(
          item.pages.map(() => ({ width: 297, height: 420 })),
        );
      },
    );
