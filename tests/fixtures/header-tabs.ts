import {
  newDocument,
  newTable,
  newField,
  newFunction,
  newDetail,
  type ApplicationDefinition,
  type ModelDetail,
  type ModelScript,
  type ModelTable,
} from '@xtea/model';

export const headerRule = (text: string, event = 'AR', phase = ''): ModelScript => ({
  id: 'rule',
  name: 'rule',
  event,
  phase,
  attributes: event === 'BR' ? { ReadScope: 'QUERY' } : {},
  text,
});

/** Give a detail an editable search condition without InitialListing, so the original XF300
 * leaves it for an explicit LIST action and clears it on an all-tab refresh. */
export function deferDetailListing(detail: ModelDetail, source: string, caption: string) {
  detail.filters = [{ source, caption, options: 'SCAN', visible: true }];
  delete detail.attributes.InitialListing;
}

/** A detail BR rule that counts every listing of its tab into the return map. */
export const readCounter = (variant: string, key: string): ModelScript =>
  headerRule(
    `var n=(instance.getVariant('${variant}')||0)+1;instance.setVariant('${variant}',n);instance.returnMap.put('${key}',n);`,
    'BR',
  );

type DetailTableSpec = {
  short: string;
  caption: string;
  keyFields: [string, string][];
  referenceFields: string[];
  referenceTargets: string[];
  extraFields: { id: string; name: string; type?: string; size?: number }[];
};

const baseDetailSpecs: DetailTableSpec[] = [
  // Composite year/owner key over a char+integer pair.
  {
    short: 'TASK',
    caption: '作業',
    keyFields: [
      ['YEAR', 'INTEGER'],
      ['OWNER', 'CHAR'],
      ['SEQ', 'INTEGER'],
    ],
    referenceFields: ['YEAR', 'OWNER'],
    referenceTargets: ['TENANT', 'CODE'],
    extraFields: [{ id: 'LABEL', name: '作業名', size: 60 }],
  },
  // Single alias key (REF -> CODE) with a date primary key.
  {
    short: 'LOG',
    caption: '履歴',
    keyFields: [
      ['DAY', 'DATE'],
      ['REF', 'CHAR'],
    ],
    referenceFields: ['REF'],
    referenceTargets: ['CODE'],
    extraFields: [{ id: 'TEXT', name: '履歴', size: 200 }],
  },
  // Fully composite alias keys (TENANT+CODE -> TENANT+CODE).
  {
    short: 'MEMO',
    caption: 'メモ',
    keyFields: [
      ['TENANT', 'INTEGER'],
      ['CODE', 'CHAR'],
      ['LINE', 'INTEGER'],
    ],
    referenceFields: ['TENANT', 'CODE'],
    referenceTargets: ['TENANT', 'CODE'],
    extraFields: [{ id: 'MEMO', name: 'メモ', size: 100 }],
  },
  // Unrelated generic key schema.
  {
    short: 'PLAN',
    caption: '計画',
    keyFields: [
      ['KEYA', 'CHAR'],
      ['KEYB', 'INTEGER'],
    ],
    referenceFields: ['KEYA'],
    referenceTargets: ['CODE'],
    extraFields: [{ id: 'LABEL', name: '計画名', size: 60 }],
  },
];

function buildDetailTable(prefix: string, spec: DetailTableSpec): ModelTable {
  const table = newTable(prefix + '_' + spec.short, spec.caption);
  table.fields = [
    ...spec.keyFields.map(([id, type]) => ({
      ...newField(id, id),
      type,
      ...(type === 'CHAR' ? { size: 8 } : { size: 4 }),
      nullable: false,
    })),
    ...spec.extraFields.map((field) => ({
      ...newField(field.id, field.name),
      ...(field.type ? { type: field.type } : {}),
      ...(field.size ? { size: field.size } : {}),
    })),
  ];
  table.keys = [{ type: 'PK', fields: spec.keyFields.map(([id]) => id) }];
  table.references = [
    {
      id: 'owner',
      target: prefix + '_PROJECT',
      alias: 'header',
      fields: spec.referenceFields,
      targetFields: spec.referenceTargets,
      displayFields: ['TITLE'],
      enforce: true,
      attributes: {},
    },
  ];
  return table;
}

function buildDetail(
  prefix: string,
  spec: DetailTableSpec,
  table: ModelTable,
  header: ModelTable,
): ModelDetail {
  return newDetail(spec.short.toLowerCase(), header, table);
}

/** Four unrelated detail schemas with composite and alias keys for the per-tab timing tests. */
export function headerTabsFixture(prefix = 'XTABS'): {
  definition: ApplicationDefinition;
  document: ReturnType<typeof newDocument>;
  details: ModelDetail[];
  header: ReturnType<typeof newFunction>;
  headerId: string;
  root: ReturnType<typeof newFunction>;
  rootId: string;
  childId: string;
  editIds: string[];
  projectEditId: string;
  headerTableId: string;
} {
  const document = newDocument('runtime', prefix, 'タブ読取の親子');
  const header = newTable(prefix + '_PROJECT', 'プロジェクト');
  header.fields = [
    { ...newField('TENANT', '年度'), type: 'INTEGER', size: 4, nullable: false },
    { ...newField('CODE', 'コード'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('TITLE', 'プロジェクト名'), nullable: false },
  ];
  header.keys = [{ type: 'PK', fields: ['TENANT', 'CODE'] }];
  document.tables = [header];
  const specs = baseDetailSpecs.map((spec) => ({ ...spec }));
  const editIds: string[] = [];
  const child = newFunction(prefix + '_CHILD', header, 'XF000');
  child.name = '子の処理';
  child.scripts = [
    headerRule(
      "instance.parmMap.put('CHILD_CHANGED','yes');instance.returnMap.put('RETURN_MESSAGE','child result');instance.returnMap.put('RETURN_CODE', instance.parmMap.get('CHILD_CODE') || '00');",
      'execute',
    ),
  ];
  for (const spec of specs) {
    const table = buildDetailTable(prefix, spec);
    document.tables.push(table);
    const edit = newFunction(prefix + '_' + spec.short + '_EDIT', table, 'XF200');
    edit.name = spec.caption + 'の編集';
    editIds.push(edit.id);
    document.functions.push(edit);
  }
  const fn = newFunction(prefix + '_VIEW', header, 'XF300');
  fn.name = 'タブ読取の照会';
  fn.attributes.HeaderFunction = prefix + '_PROJECT_EDIT';
  fn.details = specs.map((spec) => {
    const detail = buildDetail(
      prefix,
      spec,
      document.tables.find((table) => table.id === prefix + '_' + spec.short)!,
      header,
    );
    detail.attributes.DetailFunction = child.id;
    detail.buttons = [
      { caption: '見出しを編集', action: 'HEADER', number: '2', position: 4 },
      { caption: '子の追加処理', action: 'ADD', number: '3', position: 1 },
      { caption: '子を呼び出す', action: `CALL(${child.id})`, number: '8', position: 3 },
      { caption: '終了する', action: 'EXIT', number: '10', position: 6 },
    ];
    return detail;
  });
  const projectEdit = newFunction(prefix + '_PROJECT_EDIT', header, 'XF200');
  projectEdit.name = 'プロジェクトの編集';
  document.functions.push(projectEdit);
  const list = newFunction(prefix + '_LIST', header, 'XF100');
  list.name = 'プロジェクト一覧';
  list.attributes.DetailFunction = fn.id;
  document.functions.push(list);
  document.functions.push(fn);
  const root = newFunction(prefix + '_START', header, 'XF000');
  root.name = 'タブ読取の呼出';
  root.scripts = [
    headerRule(
      `
    instance.parmMap.put('TENANT',2026); instance.parmMap.put('CODE','A');
    var result = instance.callFunction('${fn.id}');
    instance.returnMap.putAll(result);
  `,
      'execute',
    ),
  ];
  document.functions.unshift(root);
  document.functions.push(child);
  return {
    definition: { formatVersion: 2, documents: [document], mappings: [] },
    document,
    details: fn.details,
    header: fn,
    headerId: fn.id,
    root,
    rootId: root.id,
    childId: child.id,
    editIds,
    projectEditId: projectEdit.id,
    headerTableId: header.id,
  };
}

/** A definition with `count` generated details sharing one generic (unrelated) schema shape. */
export function headerTabsManyFixture(
  prefix = 'XMANY',
  count = 20,
): {
  definition: ApplicationDefinition;
  document: ReturnType<typeof newDocument>;
  details: ModelDetail[];
  header: ReturnType<typeof newFunction>;
  headerId: string;
  root: ReturnType<typeof newFunction>;
  editIds: string[];
  projectEditId: string;
  headerTableId: string;
  buttonSource: { header: string; add: string; call: string };
} {
  const document = newDocument('runtime', prefix, '多タブの親子');
  const header = newTable(prefix + '_PROJECT', 'プロジェクト');
  header.fields = [
    { ...newField('TENANT', '年度'), type: 'INTEGER', size: 4, nullable: false },
    { ...newField('CODE', 'コード'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('TITLE', 'プロジェクト名'), nullable: false },
  ];
  header.keys = [{ type: 'PK', fields: ['TENANT', 'CODE'] }];
  document.tables = [header];
  const fn = newFunction(prefix + '_VIEW', header, 'XF300');
  fn.name = '多タブの照会';
  const child = newFunction(prefix + '_CHILD', header, 'XF000');
  fn.attributes.HeaderFunction = child.id;
  child.name = '子の処理';
  child.scripts = [
    headerRule(
      "instance.returnMap.put('RETURN_CODE', instance.parmMap.get('CHILD_CODE') || '00');",
      'execute',
    ),
  ];
  const editIds: string[] = [];
  for (let index = 0; index < count; index++) {
    const spec: DetailTableSpec = {
      short: 'D' + index,
      caption: '明細' + index,
      keyFields: [
        ['KEYA', 'CHAR'],
        ['KEYB', 'INTEGER'],
      ],
      referenceFields: ['KEYA'],
      referenceTargets: ['CODE'],
      extraFields: [{ id: 'LABEL', name: '内容', size: 40 }],
    };
    const table = buildDetailTable(prefix, spec);
    document.tables.push(table);
    const edit = newFunction(prefix + '_' + spec.short + '_EDIT', table, 'XF200');
    editIds.push(edit.id);
    document.functions.push(edit);
    const detail = buildDetail(prefix, spec, table, header);
    detail.attributes.InitialListing = 'T';
    detail.attributes.DetailFunction = child.id;
    detail.buttons = [
      { caption: '見出しを編集', action: 'HEADER', number: '2', position: 4 },
      { caption: '子の追加処理', action: 'ADD', number: '3', position: 1 },
      { caption: '子を呼び出す', action: `CALL(${child.id})`, number: '8', position: 3 },
      { caption: '終了する', action: 'EXIT', number: '10', position: 6 },
    ];
    fn.details.push(detail);
  }
  const projectEdit = newFunction(prefix + '_PROJECT_EDIT', header, 'XF200');
  document.functions.push(projectEdit);
  const root = newFunction(prefix + '_START', header, 'XF000');
  root.name = '多タブの呼出';
  root.scripts = [
    headerRule(
      `
    instance.parmMap.put('TENANT',2026); instance.parmMap.put('CODE','A');
    var result = instance.callFunction('${fn.id}');
    instance.returnMap.putAll(result);
  `,
      'execute',
    ),
  ];
  document.functions.unshift(root);
  document.functions.push(fn);
  document.functions.push(child);
  return {
    definition: { formatVersion: 2, documents: [document], mappings: [] },
    document,
    details: fn.details,
    header: fn,
    headerId: fn.id,
    root,
    editIds,
    projectEditId: projectEdit.id,
    headerTableId: header.id,
    buttonSource: { header: '0', add: '1', call: '2' },
  };
}
