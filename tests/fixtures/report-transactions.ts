import {
  newDetail,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { reportFixture, reportRule } from './report-pdf';
import { headerDetailFixture } from './header-detail';
import { legacyHeaderDetailXml } from './header-detail-report-legacy';

export const transactionReportKinds = ['XF290', 'XF390-modern', 'XF390-legacy'] as const;
export type TransactionReportKind = (typeof transactionReportKinds)[number];

/** Shared-checkpoint content, not production dispatch: report + compound-key parent. */
export function reportTransactionFixture(
  prefix = 'ReportTx',
  imported = false,
  kind: TransactionReportKind = 'XF290',
) {
  const f = reportFixture(prefix);
  f.table.fields.unshift({ ...newField('TENANT', 'Tenant'), nullable: false });
  f.table.keys = [{ type: 'PK', fields: ['TENANT', 'KEY'] }];
  f.edit.fields.unshift({
    source: f.table.id + '.TENANT',
    caption: 'Tenant',
    options: '',
    visible: true,
  });
  f.table.scripts = [];
  f.report.attributes.KeyFields = 'TENANT;KEY';
  f.report.phrases = [
    {
      ...f.report.phrases![1]!,
      attributes: {
        ...f.report.phrases![1]!.attributes,
        Value: `&DataSource(${f.table.id}.TITLE)`,
      },
    },
  ];
  const aggregate = headerDetailFixture(prefix + 'Parent').documents[0]!;
  f.document.tables.push(...aggregate.tables);
  f.document.functions.push(...aggregate.functions);
  if (kind !== 'XF290') {
    f.report.type = 'XF390';
    delete f.report.attributes.KeyFields;
    f.report.headerKeys = ['TENANT', 'KEY'];
    const lines = newTable(prefix + '_OutputRows', 'Output rows');
    lines.fields = [
      { ...newField('ORG', 'Organization'), nullable: false },
      { ...newField('OWNER', 'Owner'), nullable: false },
      { ...newField('SEQ', 'Sequence'), type: 'INTEGER', nullable: false },
      newField('TEXT', 'Output text'),
    ];
    lines.keys = [{ type: 'PK', fields: ['ORG', 'OWNER', 'SEQ'] }];
    const detail = newDetail('output', f.table, lines);
    detail.headerFields = ['TENANT', 'KEY'];
    detail.keyFields = ['ORG', 'OWNER', 'SEQ'];
    detail.attributes = { FontID: 'BODY', FontSize: '10' };
    detail.columns = [
      {
        source: lines.id + '.TEXT',
        caption: 'Output text',
        options: '',
        visible: true,
        attributes: { Width: '60' },
      },
    ];
    f.report.details = [detail];
    f.report.phrases.push({
      id: 'lateHeader',
      attributes: {
        ...f.report.phrases[0]!.attributes,
        Block: 'FOOTER',
        Value: `&DataSource(${f.table.id}.TITLE)`,
      },
    });
    f.document.tables.push(lines);
    f.document.functions.push(newFunction(prefix + '_OutputEdit', lines, 'XF200'));
  }
  let definition: ApplicationDefinition = f.definition;
  if (imported || kind === 'XF390-legacy') {
    const { bundle, sources } = importLegacyFiles({
      name: prefix,
      files: [
        {
          name: 'transaction.xeaf',
          base64: Buffer.from(
            kind === 'XF390-legacy'
              ? legacyHeaderDetailXml(f.document)
              : exportRuntimeFunctionsXml(f.document),
          ).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
  }
  const document = definition.documents[0]!;
  // Runtime-functions export omits supporting system elements; add fonts through
  // the same Web-editable canonical model after importing native functions/tables.
  document.editorSystem = structuredClone(f.document.editorSystem);
  // Function-only export does not include Refer elements. Restore those through
  // the canonical Web edit too, so detail columns have valid alias bindings.
  if (imported || kind === 'XF390-legacy')
    for (const table of document.tables)
      table.references = structuredClone(
        f.document.tables.find((original) => original.id === table.id)!.references,
      );
  const table = document.tables.find((t) => t.id === f.table.id)!;
  const lookup = document.tables.find((t) => t.id === f.lookup.id)!;
  const root = document.functions.find((fn) => fn.id === f.root.id)!;
  const report = document.functions.find((fn) => fn.id === f.report.id)!;
  const parent = document.functions.find((fn) => fn.type === 'XF310')!;
  const note = (code: string) =>
    `var op=instance.createTableOperator('Insert','${lookup.id}');op.setValueOf('CODE','${code}');op.setValueOf('LABEL','${code}');op.execute();`;
  const call = `instance.parmMap.put('TENANT','2026');instance.parmMap.put('KEY','one');instance.callFunction('${report.id}');`;
  const wait = (title: string) =>
    `var d=session.getOptionDialog();d.addOption('Continue');d.request('${title}');`;
  const pending = `${note('PARENT')}session.setAttribute('parent','pending');`;
  root.scripts = [
    reportRule(
      'root',
      'execute',
      '',
      `${pending}${call}${note('LATER')}session.setAttribute('later','discard');${wait('Parent after report')}`,
    ),
  ];
  document.menus = [{ id: 'MAIN', name: 'Main', functions: [root.id] }];
  return {
    definition,
    document,
    table,
    lookup,
    root,
    report,
    parent,
    note,
    call,
    wait,
    pending,
    prefix,
    kind,
    detailTable: document.tables.find((t) => t.id === prefix + '_OutputRows'),
  };
}
