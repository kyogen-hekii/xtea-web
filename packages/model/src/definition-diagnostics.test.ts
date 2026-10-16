import { expect, test } from 'vite-plus/test';
import { applicationSchema, newFunction, newTable } from './application';
import {
  definitionDiagnostics,
  definitionInspection,
  definitionUsages,
  scriptIdentifiers,
} from './definition-diagnostics';
import { diagnosticFixture } from './definition-diagnostics.fixture';

test('all structured targets, menu root, cycles and self references are counted without running scripts', () => {
  const doc = diagnosticFixture();
  const before = JSON.stringify(doc);
  const result = definitionDiagnostics(doc);
  expect(result.filter((item) => item.kind === 'missing').map((item) => item.path)).toEqual([
    'filters[1] (TABLE.SEARCH)',
    'scripts[BAD].callFunction@50',
  ]);
  expect(result.filter((item) => item.kind === 'advisory').map((item) => item.location.id)).toEqual(
    ['ISOLATED'],
  );
  expect(
    definitionUsages(doc).some((item) => item.id === 'ROOT' && item.path === 'options[1]'),
  ).toBe(true);
  expect(result.some((item) => item.path === 'details[TAB].buttons[1]')).toBe(true);
  expect(result.some((item) => item.path === 'scope')).toBe(true);
  expect((globalThis as Record<string, unknown>).__diagnosticsExecuted).toBeUndefined();
  expect(JSON.stringify(doc)).toBe(before);
});

test('missing references, malformed call, renamed IDs and imported/created definitions share scan', () => {
  const doc = diagnosticFixture();
  const imported = applicationSchema.parse({ formatVersion: 2, documents: [doc], mappings: [] })
    .documents[0]!;
  imported.functions[0]!.id = 'RENAMED';
  imported.functions[0]!.buttons.push({ caption: '', action: 'CALL(' });
  imported.functions[0]!.buttons.push({ caption: '', action: 'CALL(UNKNOWN)' });
  imported.functions[0]!.fields.push({
    source: 'TABLE.ID',
    caption: '',
    visible: true,
    options: 'PROMPT_CALL(UNKNOWN)',
  });
  imported.functions[0]!.filters[0]!.options = 'PROMPT_CALL(UNKNOWN)';
  imported.menus[0]!.options![0]!.functionId = 'MISSING_MENU';
  imported.functions[1]!.attributes.HeaderFunction = 'UNKNOWN';
  imported.functions[2]!.attributes.FunctionAfterInsert = 'UNKNOWN';
  imported.functions[1]!.details[0]!.attributes.DetailFunction = 'UNKNOWN';
  imported.functions[1]!.details[0]!.buttons[0]!.action = 'CALL(UNKNOWN)';
  const issues = definitionDiagnostics(imported);
  expect(
    issues
      .filter((item) => item.kind === 'missing')
      .map((item) => `${item.location.kind}:${item.location.id}/${item.path}`),
  ).toEqual([
    'menu:MENU/options[1]',
    'function:RENAMED/function.buttons[3]',
    'function:RENAMED/fields[1] (TABLE.ID)',
    'function:RENAMED/fields[1] (TABLE.ID).PROMPT_CALL',
    'function:RENAMED/filters[1] (TABLE.SEARCH)',
    'function:RENAMED/filters[1] (TABLE.SEARCH).PROMPT_CALL',
    'function:CHILD/HeaderFunction',
    'function:CHILD/details[TAB].DetailFunction',
    'function:CHILD/details[TAB].buttons[1]',
    'function:AFTER/FunctionAfterInsert',
    'function:ISOLATED/scripts[BAD].callFunction@50',
  ]);
  expect(
    issues.some((item) => item.kind === 'malformed' && item.path === 'function.buttons[2]'),
  ).toBe(true);
  expect(issues.some((item) => item.kind === 'missing' && item.message.includes('ROOT'))).toBe(
    false,
  );
  expect(imported.menus[0]!.options![0]!.attributes?.Future).toBe('keep');
});

test('native preload, linked, batch, scripts, fields and source-only login uses share incoming index', () => {
  const doc = diagnosticFixture();
  doc.tables[0]!.fields.push({
    id: 'ID',
    name: '',
    type: 'CHAR',
    size: 1,
    scale: 0,
    nullable: false,
    virtual: false,
    description: '',
    attributes: {},
  });
  doc.tables[0]!.fields.push({
    id: 'SEARCH',
    name: '',
    type: 'CHAR',
    size: 1,
    scale: 0,
    nullable: false,
    virtual: false,
    description: '',
    attributes: {},
  });
  doc.menus[0]!.attributes = {
    FunctionsToBeLoaded: 'AFTER;GONE',
    CrossCheckersToBeLoaded: 'TABLE;GONE_TABLE',
  };
  doc.functions[0]!.columns.push({
    source: 'TABLE.ID',
    caption: '',
    visible: true,
    options: 'LINKED_CALL(ISOLATED)',
  });
  doc.functions[0]!.buttons.push({ caption: '', action: 'ADD' });
  doc.functions[1]!.details[0]!.buttons.push({ caption: '', action: 'HEADER' });
  doc.functions[1]!.attributes.HeaderFunction = '';
  doc.functions[2]!.attributes.BatchRecordFunction = 'ISOLATED';
  doc.functions[3]!.scripts[0]!.text = `// instance.callFunction('DECOY')\nconst quoted = "instance.callFunction('DECOY')"; instance.callFunction('CH\\u0049LD'); instance.callFunction(dynamic); instance.functionID == 'ROOT'; instance.setPrompter('AFTER');`;
  doc.sourceTree = JSON.stringify({
    name: 'System',
    id: 'sys',
    attributes: {},
    children: [
      {
        name: 'Login',
        id: 'login',
        attributes: {},
        children: [
          {
            name: 'Script',
            id: 'src-script',
            attributes: { Text: "instance.callFunction('ISOLATED')" },
            children: [],
          },
        ],
      },
    ],
  });
  const before = JSON.stringify(doc);
  const result = definitionDiagnostics(doc);
  expect(result.filter((d) => d.kind === 'missing').map((d) => d.message)).toEqual([
    'function の参照先がありません: GONE',
    'table の参照先がありません: GONE_TABLE',
  ]);
  expect(result.filter((d) => d.kind === 'malformed').map((d) => d.path)).toEqual([
    'details[TAB].buttons[2]',
  ]);
  expect(result.filter((d) => d.kind === 'limited').some((d) => d.message.includes('動的'))).toBe(
    true,
  );
  expect(result.some((d) => d.message.includes('DECOY'))).toBe(false);
  expect(result.some((d) => d.kind === 'advisory' && d.location.id === 'ISOLATED')).toBe(false);
  expect(
    definitionUsages(doc)
      .filter((u) => u.id === 'ISOLATED' && u.target === 'function')
      .map((u) => u.path),
  ).toEqual([
    'columns[1] (TABLE.ID).LINKED_CALL',
    'BatchRecordFunction',
    'sourceTree.Login.Script[src-script].callFunction@9',
  ]);
  expect(JSON.stringify(doc)).toBe(before);
});

test('canonical draft overrides stale original; reordered nodes, malformed original and dynamic uses stay advisory', () => {
  const doc = diagnosticFixture();
  doc.functions[0]!.attributes.DetailFunction = '';
  doc.menus[0]!.options![0]!.functionId = 'AFTER';
  doc.sourceTree = JSON.stringify({
    name: 'System',
    id: 'root',
    attributes: {},
    children: [
      {
        name: 'Function',
        id: 'old',
        attributes: { ID: 'ROOT', DetailFunction: 'STALE' },
        children: [
          {
            name: 'Script',
            id: 'stale',
            attributes: { Text: "instance.callFunction('STALE')" },
            children: [],
          },
        ],
      },
    ],
  });
  expect(definitionDiagnostics(doc).some((d) => d.message.includes('STALE'))).toBe(false);
  doc.sourceTree = '{';
  expect(
    definitionDiagnostics(doc).some((d) => d.path === 'sourceTree' && d.kind === 'limited'),
  ).toBe(true);
  doc.functions.reverse();
  expect(
    definitionUsages(doc).some(
      (u) => u.location.id === 'CHILD' && u.path === 'details[TAB].DetailFunction',
    ),
  ).toBe(true);
});

test('declared join alias fields resolve to target and ambiguous aliases stay unresolved', () => {
  const doc = diagnosticFixture();
  const other = newTable('OTHER', 'Other');
  other.fields.push({
    id: 'CODE',
    name: '',
    type: 'CHAR',
    size: 4,
    scale: 0,
    nullable: true,
    virtual: false,
    description: '',
    attributes: {},
  });
  doc.tables.push(other);
  doc.tables[0]!.references.push({
    id: 'R',
    target: 'OTHER',
    alias: 'JOINED',
    fields: [],
    targetFields: [],
    displayFields: [],
    enforce: false,
    attributes: {},
  });
  doc.functions[0]!.columns.push({
    source: 'JOINED.CODE',
    caption: '',
    options: '',
    visible: true,
  });
  expect(
    definitionUsages(doc).some(
      (u) => u.target === 'field' && u.id === 'OTHER.CODE' && u.path.includes('JOINED.CODE'),
    ),
  ).toBe(true);
  doc.tables[0]!.references.push({ ...doc.tables[0]!.references[0]!, id: 'R2' });
  expect(
    definitionDiagnostics(doc).some(
      (d) => d.kind === 'limited' && d.message.includes('曖昧な結合エイリアス'),
    ),
  ).toBe(true);
});

test('script table operators and datasource fields use literal scope, not comments or stale bindings', () => {
  const doc = diagnosticFixture();
  doc.tables[0]!.fields.push({
    id: 'CODE',
    name: '',
    type: 'CHAR',
    size: 4,
    scale: 0,
    nullable: true,
    virtual: false,
    description: '',
    attributes: {},
  });
  doc.functions[0]!.scripts.push({
    id: 'S',
    name: '',
    event: '',
    phase: '',
    attributes: {},
    text: `
    // instance.createTableOperator('SELECT','GHOST')
    let op = instance.createTableOperator('SELECT','TABLE');
    op.addValue('CODE'); TABLE_CODE.getValue();
    const quoted = "TABLE_FAKE.getValue()";
    op = replacement; op.addValue('NOT_A_FIELD');
    instance.createTableEvaluator(dynamicTable);
    instance.createTableOperator('SELECT',otherTable);
  `,
  });
  const uses = definitionUsages(doc);
  expect(
    uses.filter((u) => u.target === 'field' && u.id === 'TABLE.CODE').map((u) => u.path),
  ).toEqual([
    expect.stringContaining('scripts[S].addValue@'),
    expect.stringContaining('scripts[S].source@'),
  ]);
  expect(
    definitionDiagnostics(doc).some(
      (d) =>
        d.message.includes('NOT_A_FIELD') ||
        d.message.includes('GHOST') ||
        d.message.includes('FAKE'),
    ),
  ).toBe(false);
  expect(
    definitionDiagnostics(doc).filter((d) => d.kind === 'limited' && d.message.includes('動的な'))
      .length,
  ).toBe(2);
});

test('template raw text is literal but nested interpolation is executable dependency code', () => {
  const text = [
    '`raw_DECOY getFieldObjectByID \\${escaped_DECOY.value}`;',
    '`outer ${({value: `nested ${party_LABEL.value}`}).value}`;',
    '`value ${/* comment_DECOY } */ "string_DECOY }" + party_CODE.getValue()}`;',
    '`line ${ // line_DECOY }\n party_NAME.value}`;',
  ].join('\n');
  const ids = scriptIdentifiers(text);
  expect([...ids].sort()).toEqual(['getValue', 'party_CODE', 'party_LABEL', 'party_NAME', 'value']);

  const doc = diagnosticFixture();
  doc.functions[0]!.scripts.push({
    id: 'TEMPLATE',
    name: '',
    event: '',
    phase: '',
    attributes: {},
    text: '`literal instance.callFunction("DECOY") ${instance.callFunction("CHILD")}`; instance.callFunction(`${"ISOLATED"}`);',
  });
  expect(
    definitionUsages(doc)
      .filter((u) => u.path.includes('scripts[TEMPLATE]'))
      .map((u) => u.id),
  ).toEqual(['CHILD']);
  const diagnostics = definitionDiagnostics(doc);
  expect(diagnostics.some((d) => d.message.includes('DECOY'))).toBe(false);
  expect(
    diagnostics.some(
      (d) => d.kind === 'limited' && d.path.includes('scripts[TEMPLATE].callFunction'),
    ),
  ).toBe(true);
});

for (const expression of [
  '/[}]/.test("}") ? party_LABEL.value : ""',
  '/\\}\\//.test("}/") ? party_LABEL.value : ""',
  '/[}\\/\\\\]/.test("}") ? party_LABEL.value : ""',
  '12 / 3 / 2 === 2 ? party_LABEL.value : ""',
  '(12 / /* comment } comment_DECOY */ 3) / (/[}]/.test("}") ? 2 : 1) === 2 ? party_LABEL.value : ""',
  '(() => { let n=12; n /= 3; return n / 2 === 2 ? party_LABEL.value : ""; })()',
  '(() => { if (true) /[}]/.test("}"); return party_LABEL.value; })()',
  '(() => { function noop() {} /[}]/.test("}"); return party_LABEL.value; })()',
  '((function(){}) / divisor / denominator, party_LABEL.value)',
  '/[}]/.test("}") ? party_L\\u0041BEL.value : ""',
]) {
  test(`RV08: regex and division do not hide template dependencies: ${expression}`, () => {
    const ids = scriptIdentifiers('`literal_DECOY ${' + expression + '} raw_DECOY`');
    expect(ids.has('party_LABEL')).toBe(true);
    for (const decoy of ['literal_DECOY', 'raw_DECOY', 'comment_DECOY'])
      expect(ids.has(decoy)).toBe(false);
  });
}

test('regex text is inert, while division retains both operands and executable diagnostics', () => {
  expect([...scriptIdentifiers('var n=total / divisor / denominator; n /= divisor;')]).toEqual([
    'var',
    'n',
    'total',
    'divisor',
    'denominator',
  ]);
  const doc = diagnosticFixture();
  doc.functions[0]!.scripts.push({
    id: 'REGEX',
    name: '',
    event: '',
    phase: '',
    attributes: {},
    text: [
      '/instance.callFunction("REGEX_DECOY")|TABLE_FAKE.value|[}]/;',
      '`literal ${/[}]/.test("}") ? instance.callFunction("CHILD") : ""}`;',
      'var ratio=12 / 3 / 2; instance.callFunction("AFTER");',
    ].join('\n'),
  });
  expect(
    definitionUsages(doc)
      .filter((u) => u.path.includes('scripts[REGEX]'))
      .map((u) => u.id),
  ).toEqual(['CHILD', 'AFTER']);
  expect(definitionDiagnostics(doc).some((d) => /REGEX_DECOY|FAKE/.test(d.message))).toBe(false);
});

test('grammar-aware tokens preserve comparison operators, decoded literals, offsets and invalid drafts', () => {
  const doc = diagnosticFixture();
  const text = [
    "if (instance.functionID == 'ROOT' && flag) {}",
    "if (instance.functionID === 'CHILD' || flag) {}",
    "instance.callFunction('CH\\u{49}LD');",
    "instance?.callFunction('AFTER');",
  ].join('\n');
  doc.functions[0]!.scripts.push({
    id: 'LEX',
    name: '',
    event: '',
    phase: '',
    attributes: {},
    text,
  });
  expect(
    definitionUsages(doc)
      .filter((u) => u.path.includes('scripts[LEX]'))
      .map((u) => [u.id, u.path]),
  ).toEqual([
    ['ROOT', `scripts[LEX].functionID@${text.indexOf('functionID')}`],
    ['CHILD', `scripts[LEX].functionID@${text.lastIndexOf('functionID')}`],
    ['CHILD', `scripts[LEX].callFunction@${text.indexOf('callFunction')}`],
    ['AFTER', `scripts[LEX].callFunction@${text.lastIndexOf('callFunction')}`],
  ]);
  expect(definitionDiagnostics(doc).some((d) => d.path === 'scripts[LEX]')).toBe(false);

  const draft = doc.functions[0]!.scripts.at(-1)!;
  draft.text = "var incomplete=; instance.callFunction('CHILD');";
  expect(
    definitionUsages(doc).some((u) => u.path.includes('scripts[LEX]') && u.id === 'CHILD'),
  ).toBe(true);
  expect(definitionDiagnostics(doc)).toContainEqual(
    expect.objectContaining({
      kind: 'limited',
      path: 'scripts[LEX]',
      message: expect.stringContaining('解析できないスクリプト'),
    }),
  );
  for (const invalid of ['`unclosed ${x', '/* unclosed', '"unclosed', '/[}']) {
    draft.text = invalid;
    expect(
      definitionDiagnostics(doc).some((d) => d.path === 'scripts[LEX]' && d.kind === 'limited'),
    ).toBe(true);
  }
});

test('computed literal prefixes remain unresolved across function, table and field APIs', () => {
  const doc = diagnosticFixture();
  doc.functions[0]!.scripts.push({
    id: 'DYN',
    name: '',
    event: '',
    phase: '',
    attributes: {},
    text: `
    instance.createTableEvaluator('T_' + suffix);
    const op = instance.createTableOperator('SELECT','TABLE');
    op.addValue('CODE_' + suffix, value);
    if (instance.functionID == 'F_' + suffix) {}
    instance.callFunction('F_' + suffix);
    instance.copyTableRecords('TABLE','DST_' + suffix);
  `,
  });
  const result = definitionDiagnostics(doc);
  expect(
    result.filter((d) => d.kind === 'missing').some((d) => /(?:T_|CODE_|F_|DST_)/.test(d.message)),
  ).toBe(false);
  expect(
    result.filter(
      (d) =>
        d.kind === 'limited' && d.path.includes('scripts[DYN]') && !d.path.endsWith('.event/phase'),
    ).length,
  ).toBe(5);
  expect(
    definitionUsages(doc).some((u) => u.path.includes('copyTableRecords[1]') && u.id === 'TABLE'),
  ).toBe(true);
});

test('copy endpoints and selected, distinct and ordered fields include unknown IDs', () => {
  const doc = diagnosticFixture();
  const other = newTable('DEST', 'Destination');
  doc.tables.push(other);
  doc.tables[0]!.fields.push({
    id: 'CODE',
    name: '',
    type: 'CHAR',
    size: 8,
    scale: 0,
    nullable: true,
    virtual: false,
    description: '',
    attributes: {},
  });
  doc.functions[0]!.scripts.push({
    id: 'OPS',
    name: '',
    event: '',
    phase: '',
    attributes: {},
    text: `
    session.copyTableRecords('TABLE','DEST');
    session.copyTableRecords('TABLE','GONE');
    var op = instance.createTableOperator('SELECT','TABLE');
    op.setSelectFields('CODE;UNKNOWN_SELECT');
    op.setDistinctFields('CODE;UNKNOWN_DISTINCT');
    op.setOrderBy('CODE(A);UNKNOWN_ORDER(D)');
  `,
  });
  const { usages, diagnostics } = definitionInspection(doc);
  expect(
    usages.filter((u) => u.path.includes('scripts[OPS]') && u.target === 'table').map((u) => u.id),
  ).toEqual(['TABLE', 'DEST', 'TABLE', 'TABLE']);
  expect(
    usages.filter((u) => u.path.includes('scripts[OPS]') && u.target === 'field').map((u) => u.id),
  ).toEqual(['TABLE.CODE', 'TABLE.CODE', 'TABLE.CODE']);
  expect(
    diagnostics
      .filter((d) => d.path.includes('scripts[OPS]') && d.kind === 'missing')
      .map((d) => d.message),
  ).toEqual([
    'table の参照先がありません: GONE',
    'field の参照先がありません: TABLE.UNKNOWN_SELECT',
    'field の参照先がありません: TABLE.UNKNOWN_DISTINCT',
    'field の参照先がありません: TABLE.UNKNOWN_ORDER',
  ]);
});

test('ADD and HEADER requirements are limited to documented action owners', () => {
  const doc = diagnosticFixture();
  doc.functions[0]!.attributes.DetailFunction = '';
  doc.functions[0]!.buttons.push({ caption: '', action: 'ADD' });
  doc.functions[1]!.details[0]!.attributes.DetailFunction = '';
  doc.functions[1]!.attributes.HeaderFunction = '';
  doc.functions[1]!.details[0]!.buttons.push({ caption: '', action: 'ADD' });
  doc.functions[1]!.details[0]!.buttons.push({ caption: '', action: 'HEADER' });
  doc.functions[2]!.buttons.push({ caption: '', action: 'ADD' });
  const update = newFunction('UPDATE', doc.tables[0]!, 'XF310');
  update.buttons.push({ caption: '', action: 'ADD' });
  doc.functions.push(update);
  expect(
    definitionDiagnostics(doc)
      .filter((d) => d.kind === 'malformed')
      .map((d) => d.path),
  ).toEqual(['function.buttons[2]', 'details[TAB].buttons[2]', 'details[TAB].buttons[3]']);
});

test('malformed nested source nodes preserve canonical inspection and provenance', () => {
  const doc = diagnosticFixture();
  doc.functions[0]!.attributes.DetailFunction = 'CANONICAL_MISSING';
  const baseline = definitionInspection(doc);
  for (const child of [
    null,
    1,
    'node',
    {},
    { name: 'Function', children: [] },
    {
      name: 'Function',
      id: 'bad',
      attributes: { ID: null },
      children: [],
    },
    {
      name: 'Function',
      id: 'bad',
      attributes: {},
      children: [null],
    },
  ]) {
    doc.sourceTree = JSON.stringify({
      name: 'System',
      id: 'root',
      attributes: {},
      children: [child],
    });
    const before = JSON.stringify(doc);
    const result = definitionInspection(doc);
    expect(result.usages).toEqual(baseline.usages);
    expect(result.diagnostics.filter((entry) => entry.path !== 'sourceTree')).toEqual(
      baseline.diagnostics,
    );
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ kind: 'limited', path: 'sourceTree' }),
    );
    expect(JSON.stringify(doc)).toBe(before);
  }
});

test('empty definitions disclose scope; NONE list/tab and blank targets are not missing', () => {
  const doc = diagnosticFixture();
  doc.functions = [];
  doc.menus = [];
  doc.tables[0]!.scripts = [];
  expect(definitionDiagnostics(doc).map((item) => item.kind)).toEqual(['limited']);
  const next = diagnosticFixture();
  next.functions[1]!.details[0]!.attributes.DetailFunction = 'NONE';
  expect(
    definitionDiagnostics(next).some((item) => item.path === 'details[TAB].DetailFunction'),
  ).toBe(false);
  const list = newFunction('DisabledList', next.tables[0]!, 'XF100');
  list.attributes.DetailFunction = 'NONE';
  list.buttons.push({ action: 'RETURN_ROWS', caption: 'rows' });
  next.functions.push(list);
  expect(definitionUsages(next).some((item) => item.id === 'NONE')).toBe(false);
  expect(
    definitionDiagnostics(next).some(
      (item) => item.location.id === list.id && item.path === 'DetailFunction',
    ),
  ).toBe(false);
});
