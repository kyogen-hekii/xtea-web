import { expect, test } from 'vitest';
import { reportDefinition, reportReadTable } from './report-definition';
import { reportEventsFixture } from '../../../tests/fixtures/report-events';
import { headerDetailReportFixture } from '../../../tests/fixtures/header-detail-report';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { newField, type ModelFunction } from './application';
import { referenceProblems } from './reference-editing';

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

test('E08-RV-01 implicit prerequisite fields activate only the used downstream dependency closure', () => {
  const f = reportEventsFixture();
  f.table.scripts = [];
  f.report.scripts = [];
  f.table.references[0]!.displayFields = [];
  f.table.references[1]!.fields = ['zed.LABEL'];
  f.table.references.push(
    { ...structuredClone(f.table.references[0]!), id: 'unrelated', alias: 'unused' },
    {
      ...structuredClone(f.table.references[1]!),
      id: 'unused-dependent',
      alias: 'unusedLeaf',
      fields: ['unused.LABEL'],
    },
  );
  f.report.phrases![1]!.attributes.Value = '&DataSource(alpha.LABEL)';
  const before = structuredClone(f.table);
  expect(
    referenceProblems(f.document, f.table).filter((issue) => issue.severity === 'error'),
  ).toEqual([]);
  expect(
    referenceProblems(f.document, f.table).some((issue) => issue.message.includes('自動取得')),
  ).toBe(true);
  const plan = reportReadTable(f.document, f.report, reportDefinition(f.document, f.report));
  expect(plan.references.map((ref) => ref.alias)).toEqual(['zed', 'alpha']);
  expect(plan.fields.map((field) => field.id)).toEqual(['KEY', 'LOOKUP']);
  expect(f.table).toEqual(before); // activation never rewrites explicit fetched fields/metadata
});

for (const implicitKey of [false, true])
  for (const usage of ['phrase', 'script'] as const)
    test(`E08-RV-03 ${usage}/PK fallback=${implicitKey}: lookup-only target keys do not activate references, even with dormant dependents`, () => {
      const f = reportEventsFixture();
      f.table.scripts = [];
      f.report.scripts =
        usage === 'script' ? [reportRule('key-only', 'AR', 'AR()', 'alpha_CODE.value;')] : [];
      const ref = f.table.references[1]!;
      ref.targetFields = implicitKey ? [] : ['CODE'];
      f.table.references = [ref];
      f.report.phrases![1]!.attributes.Value =
        usage === 'phrase' ? '&DataSource(alpha.CODE)' : `&DataSource(${f.table.id}.TITLE)`;
      const plan = () =>
        reportReadTable(f.document, f.report, reportDefinition(f.document, f.report));
      // XF290:279–299 activates from Fields, not ToKeyFields/target PK (:1542–1558).
      expect(plan().references).toEqual([]);
      f.table.references.push({
        ...structuredClone(ref),
        id: 'dormant-dependent',
        alias: 'unused',
        fields: ['alpha.CODE'],
      });
      expect(plan().references).toEqual([]); // only an enabled dependent may require this key
      ref.displayFields.push('CODE');
      expect(plan().references).toEqual([ref]); // explicitly declared Fields still activate
    });

test('E08-RV-03 lookup-only target keys still activate when required by an enabled downstream reference', () => {
  const f = reportEventsFixture();
  f.table.scripts = [];
  f.report.scripts = [];
  f.table.references[0]!.displayFields = [];
  f.table.references[1]!.fields = ['zed.CODE'];
  f.report.phrases![1]!.attributes.Value = '&DataSource(alpha.LABEL)';
  const plan = reportReadTable(f.document, f.report, reportDefinition(f.document, f.report));
  expect(plan.references).toEqual(f.table.references);
  expect(plan.fields.map((field) => field.id)).toEqual(['KEY', 'LOOKUP']);
});

for (const owner of ['table', 'function'] as const)
  for (const active of [false, true])
    test(`R24 RV-01 ${owner} direct identifiers only collect declared reference fields, active=${active}`, () => {
      const f = headerDetailReportFixture('DeclaredDependencies');
      const ref = f.lines.references[0]!;
      ref.alias = 'party';
      f.lookup.fields.push(newField('UNDECLARED', 'Unlisted non-key field'));
      f.lines.scripts = [];
      const scoped: ModelFunction = {
        ...f.report,
        table: f.lines.id,
        details: [],
        headerKeys: f.first.keyFields,
        scripts: [],
      };
      const script = reportRule(
        'dependencies',
        'AR',
        'AR()',
        `party_CODE;party_UNDECLARED;${f.lines.id}_TEXT.value;${active ? 'party_LABEL.value;' : ''}`,
      );
      if (owner === 'table') f.lines.scripts.push(script);
      else scoped.scripts = [script];
      const definition = { ...reportDefinition(f.document, scoped), phrases: [] };
      const before = structuredClone(f.lines);
      const plan = reportReadTable(f.document, scoped, definition);
      expect(plan.references).toEqual(active ? [ref] : []);
      expect(plan.fields.map((field) => field.id)).toEqual([
        'OWNER',
        'SEQ',
        'TEXT',
        ...(active ? ['LOOKUP'] : []),
      ]);
      expect(f.lines).toEqual(before);
    });

test('R24 RV-01 explicit output/order sources and active downstream keys still collect undeclared reference dependencies', () => {
  const f = reportEventsFixture();
  f.report.type = 'XF390';
  f.table.scripts = [];
  f.report.scripts = [reportRule('direct', 'AR', 'AR()', 'zed_CODE;alpha_LABEL;')];
  // The same DataSource tokens carry explicit header/column/order dependencies.
  f.report.phrases![1]!.attributes.Value = '&DataSource(zed.LABEL)&DataSource(zed.CODE)';
  const plan = () => reportReadTable(f.document, f.report, reportDefinition(f.document, f.report));
  expect(plan().references[0]!.displayFields).toEqual(['LABEL', 'VIRTUAL', 'CODE']);
  f.report.phrases![1]!.attributes.Value = '&DataSource(zed.LABEL)';
  expect(plan().references[0]!.displayFields).toEqual(['LABEL', 'VIRTUAL']);
  f.table.references[1]!.fields = ['zed.CODE'];
  expect(plan().references[0]!.displayFields).toEqual(['LABEL', 'VIRTUAL', 'CODE']);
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
