import { expect, test } from 'vitest';
import {
  headerDetailReportDefinition,
  modelDocumentSchema,
  editFunctionAttribute,
  functionAttributeValue,
} from '@xtea/model';
import { applicationFromLegacy, exportRuntimeFunctionsXml, importLegacyFiles } from './index';
import { headerDetailReportFixture } from '../../../tests/fixtures/header-detail-report';
import { legacyHeaderDetailXml } from '../../../tests/fixtures/header-detail-report-legacy';

function importHeaderDetailXml(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Report',
    files: [{ name: 'report.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
test('R23 native and Web report definitions preserve ordered blocks/phrases, canonical edits and future metadata through export/import/save', () => {
  const f = headerDetailReportFixture('Renamed', true, 1);
  f.report.attributes.FutureFunction = 'keep';
  f.first.attributes.FutureDetail = 'keep';
  f.first.columns[0]!.attributes!.FutureColumn = 'keep';
  const imported = importHeaderDetailXml(exportRuntimeFunctionsXml(f.document));
  expect(imported.tables.find((t) => t.id === f.lines.id)!.references[0]!.alias).toBe('unit');
  expect(imported.tables.find((t) => t.id === f.table.id)!.scripts).toHaveLength(5);
  expect(imported.editorSystem!.printFonts[0]!.id).toBe('BODY');
  const report = imported.functions.find((fn) => fn.type === 'XF390')!;
  report.details.reverse();
  report.details[0]!.name = 'Edited first';
  report.details[0]!.attributes.FontStyle = 'BOLDITALIC';
  report.phrases!.at(-1)!.attributes.SpacingAfter = '-10';
  const persisted = modelDocumentSchema.parse(JSON.parse(JSON.stringify(imported)));
  const again = importHeaderDetailXml(exportRuntimeFunctionsXml(persisted));
  const plan = headerDetailReportDefinition(
    again,
    again.functions.find((fn) => fn.type === 'XF390')!,
  );
  expect(plan.blocks.map((b) => b.caption)).toEqual(['Edited first', 'Ordered items']);
  expect(plan.blocks[0]!.style).toBe('BOLDITALIC');
  expect(plan.definition.keys).toEqual(['TENANT', 'KEY']);
  expect(plan.definition.phrases.at(-1)).toMatchObject({ block: 'FOOTER', spacingAfter: -10 });
  expect(exportRuntimeFunctionsXml(again)).toContain('FutureFunction="keep"');
  expect(exportRuntimeFunctionsXml(again)).toContain('FutureDetail="keep"');
  expect(exportRuntimeFunctionsXml(again)).toContain('FutureColumn="keep"');
});

for (const alternate of [false, true]) {
  test(`R24 legacy normalization, native defaults, canonical edits/removals and reimport (${alternate})`, () => {
    const f = headerDetailReportFixture(alternate ? 'Archive' : 'Ledger', alternate, 2);
    const doc = importHeaderDetailXml(legacyHeaderDetailXml(f.document));
    const fn = doc.functions.find((n) => n.type === 'XF390')!;
    expect(fn.outputDefinitionVersion).toBe(1);
    expect(fn.columns).toEqual([]);
    expect(fn.details).toHaveLength(1);
    const normalized = headerDetailReportDefinition(doc, fn);
    expect(fn.attributes.KeyFields).toBe('');
    expect(normalized.definition.keys).toEqual(alternate ? ['TENANT', 'KEY'] : ['KEY']);
    const block = normalized.blocks[0]!;
    expect(block).toMatchObject({
      caption: '',
      fontId: 'BODY',
      fontSize: 8,
      rowNoWidth: 7,
      headerFields: f.first.headerFields,
      keyFields: f.first.keyFields,
    });
    expect(block.detail.attributes).toMatchObject({
      TableKey: 'unused-native-metadata',
      FutureLegacy: 'retained',
    });
    expect(block.order.map((o) => o.source)).toEqual(['unit.LABEL', f.lines.id + '.SEQ']);
    fn.details[0]!.columns[0]!.caption = 'Edited legacy heading';
    fn.details[0]!.columns.splice(1, 1);
    fn.details[0]!.attributes.FontSize = '9';
    fn.details[0]!.attributes.FixedWhere = '';
    const rootSnapshot = fn.attributes.OrderBy;
    fn.details = editFunctionAttribute(fn, 'DetailOrderBy', '').details;
    expect(functionAttributeValue(fn, 'DetailOrderBy')).toBe('');
    expect(fn.attributes.OrderBy).toBe(rootSnapshot);
    let again = importHeaderDetailXml(exportRuntimeFunctionsXml(doc));
    let edited = again.functions.find((n) => n.type === 'XF390')!;
    expect(edited.details[0]!.columns).toHaveLength(3);
    expect(edited.details[0]!.columns[0]!.caption).toBe('Edited legacy heading');
    expect(edited.details[0]!.attributes).toMatchObject({
      FontSize: '9',
      FixedWhere: '',
      FutureLegacy: 'retained',
    });
    edited.details = [];
    again = modelDocumentSchema.parse(again);
    expect(again.functions.find((n) => n.type === 'XF390')!.details).toEqual([]);
    again = importHeaderDetailXml(exportRuntimeFunctionsXml(again));
    edited = again.functions.find((n) => n.type === 'XF390')!;
    expect(edited.details).toEqual([]);
    expect(() => headerDetailReportDefinition(again, edited)).toThrow('1〜10');
  });
}

test('R24 modern blocks have precedence over obsolete root columns; missing/malformed old declarations fail visibly', () => {
  const f = headerDetailReportFixture('Unrelated', false, 0);
  f.report.columns = [{ ...f.first.columns[0]!, source: 'obsolete.UNKNOWN' }];
  f.report.attributes.DetailTable = 'obsolete';
  const doc = importHeaderDetailXml(exportRuntimeFunctionsXml(f.document));
  const fn = doc.functions.find((n) => n.type === 'XF390')!;
  expect(headerDetailReportDefinition(doc, fn).blocks).toHaveLength(2);
  const old = legacyHeaderDetailXml(f.document);
  const malformed = importHeaderDetailXml(
    old.replace('DetailTable="Unrelated_Lines"', 'DetailTable="missing"'),
  );
  expect(() =>
    headerDetailReportDefinition(
      malformed,
      malformed.functions.find((n) => n.type === 'XF390')!,
    ),
  ).toThrow('テーブル');
  const missing = importHeaderDetailXml(
    old.replace('DetailTable="Unrelated_Lines"', 'DetailTable=""'),
  );
  expect(() =>
    headerDetailReportDefinition(
      missing,
      missing.functions.find((n) => n.type === 'XF390')!,
    ),
  ).toThrow('1〜10');
  for (const value of ['', 'invalid']) {
    const badFont = importHeaderDetailXml(
      old.replace('TableFontSize="8"', `TableFontSize="${value}"`),
    );
    expect(() =>
      headerDetailReportDefinition(
        badFont,
        badFont.functions.find((n) => n.type === 'XF390')!,
      ),
    ).toThrow('文字サイズ');
  }
  const defaults = importHeaderDetailXml(
    old
      .replace(/HeaderKeyFields="[^"]*"/g, 'HeaderKeyFields=""')
      .replace(/\bKeyFields="[^"]*"/g, 'KeyFields=""')
      .replace(/OrderBy="[^"]*"/g, 'OrderBy=""'),
  );
  const plan = headerDetailReportDefinition(
    defaults,
    defaults.functions.find((n) => n.type === 'XF390')!,
  ).blocks[0]!;
  expect(plan.headerFields).toEqual(['KEY']);
  expect(plan.keyFields).toEqual(['OWNER', 'SEQ']);
  expect(plan.order.map((o) => o.source)).toEqual(['Unrelated_Lines.OWNER', 'Unrelated_Lines.SEQ']);
});

test('RV-03: modern canonical header keys precede retained Java-era keys; fallback and canonical removal survive export/reimport', () => {
  const f = headerDetailReportFixture('ModernKeys', false, 0);
  f.report.headerKeys = ['KEY'];
  const xml = exportRuntimeFunctionsXml(f.document).replace(
    'Type="XF390"',
    'Type="XF390" KeyFields="TITLE"',
  );
  const doc = importHeaderDetailXml(xml);
  const report = doc.functions.find((fn) => fn.type === 'XF390')!;
  expect(report.attributes.KeyFields).toBe('TITLE');
  expect(report.headerKeys).toEqual(['KEY']);
  const older = importHeaderDetailXml(xml.replace('HeaderKeyFields="KEY"', 'HeaderKeyFields=""'));
  expect(older.functions.find((fn) => fn.type === 'XF390')!.headerKeys).toEqual(['TITLE']);
  report.headerKeys = [];
  const again = importHeaderDetailXml(exportRuntimeFunctionsXml(doc));
  const saved = again.functions.find((fn) => fn.type === 'XF390')!;
  expect(saved.headerKeys).toEqual([]);
  expect(headerDetailReportDefinition(again, saved).definition.keys).toEqual(['KEY']);
  expect(report.attributes.KeyFields).toBe('TITLE'); // provenance was never mutated
});
