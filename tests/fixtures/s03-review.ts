import {
  newDocument,
  newTable,
  newField,
  newFunction,
  newDetail,
  type ExecutionState,
  type ExecutionReply,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';

export const reviewContent = ' same 日本😀 ';
export function s03ReviewFixture(owner: 'XF110' | 'XF310', imported: boolean) {
  const document = newDocument('runtime', imported ? 'ImportedReview' : 'OtherReview', 'Review');
  const header = newTable('Header', 'Header');
  header.fields = [
    { ...newField('ID', 'ID'), nullable: false },
    { ...newField('BIN', 'Binary header'), type: 'BLOB', size: 0 },
  ];
  header.keys = [{ type: 'PK', fields: ['ID'] }];
  const rows = newTable('Rows', 'Rows');
  rows.fields = [
    { ...newField('ID', 'ID'), nullable: false },
    { ...newField('CONTENT', '内容'), type: 'CLOB', size: 0 },
    newField('MODE', '状態'),
    { ...newField('PROTECTED', '固定内容'), type: 'CLOB', size: 0, attributes: { NoUpdate: 'T' } },
  ];
  rows.keys = [{ type: 'PK', fields: ['ID'] }];
  const editor = newFunction('Editor', owner === 'XF110' ? rows : header, owner);
  editor.name = 'Review ' + owner;
  editor.attributes.InitialListing = 'T';
  editor.filters = [];
  if (owner === 'XF310') editor.details = [newDetail('lines', header, rows)];
  const check = {
    id: 'check',
    name: 'check',
    event: 'BU',
    phase: 'BR()',
    attributes: {},
    text: `
    const field=Rows_CONTENT, old=field.getOldValue(), held=instance.getVariant('oldClob');
    if(!String(old).startsWith('xtea.NativeClob@') || held && held!==old)throw Error('old Clob advanced');
    instance.setVariant('oldClob',old);
    if(!String(Rows_PROTECTED.getValue()).startsWith('xtea.NativeClob@') || Rows_PROTECTED.isValueChanged())throw Error('protected CLOB echo applied as setter');
    const prior=instance.getVariant('clobField');if(prior && prior!==field)throw Error('Clob field replaced');instance.setVariant('clobField',field);
    const mode=Rows_MODE.getValue();
    if(['same','null','empty'].includes(mode)) {
      const expected=mode==='same'?${JSON.stringify(reviewContent)}:mode==='null'?null:'';
      if(field.getValue()!==expected)throw Error('explicit Clob setter '+mode+': '+String(field.getValue())+'/'+field.columnOrigin+'/'+field.ruleAssigned);
      if(expected!==null && !field.isValueChanged())throw Error('explicit Clob change flag '+mode);
    }
  `,
  };
  if (owner === 'XF310') {
    rows.scripts = [check];
    editor.scripts = [
      {
        id: 'header',
        name: 'header',
        event: 'AR;BU',
        phase: 'BR()',
        attributes: {},
        text: `
      const field=Header_BIN;field.setValue('before-read');
      if(field.getValue()!=='' || field.getOldValue()!=='' || field.isValueChanged())throw Error('XF310 BINARY header text component');
    `,
      },
    ];
  } else editor.scripts = [check];
  const launch = newFunction('Launch', header, 'XF000');
  launch.table = '';
  launch.scripts = [
    {
      id: 'launch',
      name: 'launch',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.parmMap.put('ID','A');instance.callFunction('Editor');`,
    },
  ];
  const seed = newFunction('Seed', header, 'XF000');
  seed.table = '';
  seed.scripts = [
    {
      id: 'seed',
      name: 'seed',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    const head=instance.createTableOperator('Insert','Header');head.setValueOf('ID','A');head.setValueOf('BIN','AQI=');head.execute();
    const row=instance.createTableOperator('Insert','Rows');row.setValueOf('ID','A');row.setValueOf('CONTENT',${JSON.stringify(reviewContent)});row.setValueOf('MODE','seed');row.setValueOf('PROTECTED','locked');row.execute();instance.commit();
  `,
    },
  ];
  const rowEdit = newFunction('RowEdit', rows, 'XF200');
  document.tables = [header, rows];
  document.functions = [launch, seed, editor, rowEdit];
  let definition = {
    formatVersion: 2 as const,
    documents: [document],
    mappings: [] as import('@xtea/model').ApplicationDefinition['mappings'],
  };
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Review',
      files: [
        {
          name: 'review.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
  }
  return { definition, document: definition.documents[0]!, owner };
}

export function s03ClobReply(
  state: ExecutionState,
  content: string | null,
  mode: string,
): ExecutionReply {
  const dialog = state.pending!.dialog;
  const base = { stepId: state.pending!.stepId, cancel: false, values: {} };
  if (dialog.kind === 'batch') {
    const row = dialog.rows[0]!;
    return {
      ...base,
      action: 'batchCheck',
      edits: [
        {
          key: row.key,
          revision: row.revision,
          values: { 'Rows.CONTENT': content, 'Rows.MODE': mode, 'Rows.PROTECTED': 'locked' },
        },
      ],
    };
  }
  if (dialog.kind !== 'aggregate') throw Error('missing editor');
  const snapshot = dialog.snapshot,
    row = snapshot.rows[0]!;
  return {
    ...base,
    action: 'check',
    aggregate: {
      offerRevision: snapshot.offerRevision,
      definitionRevision: 1,
      key: snapshot.header.key,
      revision: snapshot.revision,
      header: {},
      rows: [
        {
          operation: 'update',
          key: row.key,
          revision: row.revision,
          values: { CONTENT: content, MODE: mode, PROTECTED: 'locked' },
        },
      ],
    },
  };
}
