import { expect, test } from 'vitest';
import { reportDefinition, reportReadTable } from './report-definition';
import { reportEventsFixture } from '../../../tests/fixtures/report-events';
import { reportRule } from '../../../tests/fixtures/report-pdf';

for (const getter of [
  (primary: string) => `instance.getFieldObjectByID('${primary}','KEY')`,
  () => "instance.getFieldObjectByID('alpha','LABEL')",
  () => "instance.getFieldObjectByID(instance.parmMap.get('alias'),'LABEL')",
])
  test(`S02-1016-RV02 getter ${getter('Primary')} does not declare unrelated references`, () => {
    const f = reportEventsFixture();
    f.table.scripts = [reportRule('getter', 'AR', 'BR()', getter(f.table.id) + ';')];
    f.report.scripts = [];
    f.report.phrases![1]!.attributes.Value = `&DataSource(${f.table.id}.TITLE)`;
    expect(
      reportReadTable(f.document, f.report, reportDefinition(f.document, f.report)).references,
    ).toEqual([]);
  });

test('S02-1016-RV02 phrase/direct dependencies retain every declared field on active references only', () => {
  const f = reportEventsFixture();
  f.table.scripts = [
    reportRule(
      'primary-getter',
      'AR',
      'BR()',
      `instance.getFieldObjectByID('${f.table.id}','KEY');`,
    ),
    reportRule('direct', 'AR', 'BR()', "alpha_LABEL.value='used';"),
    reportRule('decoys', 'AR', 'BR()', "// zed_LABEL.value\nvar quoted='zed_LABEL.value';"),
    { ...reportRule('held', 'AR', 'BR()', "zed_LABEL.value='held';"), attributes: { Hold: 'T' } },
    reportRule('not-read', 'BU', 'BR()', "zed_LABEL.value='write only';"),
  ];
  f.report.scripts = [];
  f.report.phrases![1]!.attributes.Value = `&DataSource(${f.table.id}.TITLE)`;
  const declared = structuredClone(f.table.references[1]!);
  const direct = reportReadTable(f.document, f.report, reportDefinition(f.document, f.report));
  expect(direct.references).toEqual([declared]);
  expect(direct.references[0]!.displayFields).toEqual(['LABEL', 'VIRTUAL']);
  f.table.scripts = [];
  f.report.phrases![1]!.attributes.Value = '&DataSource(alpha.LABEL)';
  expect(
    reportReadTable(f.document, f.report, reportDefinition(f.document, f.report)).references,
  ).toEqual([declared]);
});
