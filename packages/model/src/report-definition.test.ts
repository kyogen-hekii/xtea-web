import { expect, test } from 'vitest';
import { reportDefinition, reportReadTable } from './report-definition';
import { reportEventsFixture } from '../../../tests/fixtures/report-events';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { newField } from './application';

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
    const plan = reportReadTable(f.document, f.report, reportDefinition(f.document, f.report));
    expect(plan.references).toEqual([]);
    expect(plan.fields.map((field) => field.id)).toEqual(['KEY', 'TITLE']);
  });

for (const event of ['BR', 'AR'])
  test(`RV-INT-01 ${event}: key getter retains only processing keys, phrase/direct bindings and active-reference keys`, () => {
    const f = reportEventsFixture();
    f.table.fields.push({ ...newField('UNUSED', 'Unused nullable number'), type: 'INTEGER' });
    f.table.scripts = [];
    f.report.scripts = [
      reportRule(
        'dependencies',
        event,
        event === 'BR' ? '' : 'BR()',
        `instance.getFieldObjectByID('${f.table.id}','KEY');${f.table.id}_COMPUTED.value='direct';alpha_LABEL.value='used';`,
      ),
      reportRule(
        'decoys',
        event,
        '',
        `// ${f.table.id}_UNUSED\nvar quoted='${f.table.id}_UNUSED';`,
      ),
      {
        ...reportRule('held', event, '', `${f.table.id}_UNUSED.value=1;`),
        attributes: { Hold: 'T' },
      },
      reportRule('not-read', 'BU', '', `${f.table.id}_UNUSED.value=1;`),
    ];
    f.report.phrases![1]!.attributes.Value = `&DataSource(${f.table.id}.TITLE)`;
    const plan = reportReadTable(f.document, f.report, reportDefinition(f.document, f.report));
    expect(plan.fields.map((field) => field.id)).toEqual(['KEY', 'TITLE', 'COMPUTED', 'NEXT']);
    expect(plan.references).toEqual([f.table.references[1]]);
    expect(plan.references[0]!.displayFields).toEqual(['LABEL', 'VIRTUAL']);
  });

test('RV-INT-01 phrase dependencies retain chained reference keys without materializing unrelated primary fields', () => {
  const f = reportEventsFixture();
  f.table.references[1]!.fields = ['zed.LABEL'];
  f.table.scripts = [];
  f.report.scripts = [
    reportRule('getter', 'BR', '', `instance.getFieldObjectByID('${f.table.id}','KEY');`),
  ];
  f.report.phrases![1]!.attributes.Value = '&DataSource(alpha.LABEL)';
  const plan = reportReadTable(f.document, f.report, reportDefinition(f.document, f.report));
  expect(plan.fields.map((field) => field.id)).toEqual(['KEY', 'LOOKUP']);
  expect(plan.references).toEqual(f.table.references);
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
