import { expect, test } from 'vitest';
import { headerDetailReportDefinition, modelDocumentSchema } from '@xtea/model';
import { applicationFromLegacy, exportRuntimeFunctionsXml, importLegacyFiles } from './index';
import { headerDetailReportFixture } from '../../../tests/fixtures/header-detail-report';

function importXml(xml: string) {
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
  const imported = importXml(exportRuntimeFunctionsXml(f.document));
  expect(imported.tables.find((t) => t.id === f.lines.id)!.references[0]!.alias).toBe('unit');
  expect(imported.tables.find((t) => t.id === f.table.id)!.scripts).toHaveLength(5);
  expect(imported.editorSystem!.printFonts[0]!.id).toBe('BODY');
  const report = imported.functions.find((fn) => fn.type === 'XF390')!;
  report.details.reverse();
  report.details[0]!.name = 'Edited first';
  report.details[0]!.attributes.FontStyle = 'BOLDITALIC';
  report.phrases!.at(-1)!.attributes.SpacingAfter = '-10';
  const persisted = modelDocumentSchema.parse(JSON.parse(JSON.stringify(imported)));
  const again = importXml(exportRuntimeFunctionsXml(persisted));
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
