import { expect, test } from 'vitest';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  recordInput,
  screenDialogSize,
  screenItemLayout,
  sourceField,
  type MenuPreparation,
  type ModelDocument,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { runtimePresentation } from './runtime-presentation';
const summary: MenuPreparation = {
  skipped: false,
  requested: ['LIST', 'CHILD', 'MISSING'],
  prepared: [{ functionId: 'LIST', type: 'XF100' }],
  diagnostics: [{ functionId: 'MISSING', status: 'failed', message: 'diagnostic-secret' }],
};
function documentFixture(imported: boolean): ModelDocument {
  let document: ModelDocument;
  if (imported) {
    const xml = `<System Name="Native" DatabasePassword="system-secret" UserTable="USERS">
      <SubDB ID="remote" Name="jdbc:example" Password="subdb-secret"/>
      <Table ID="ITEMS" Name="Items"><Field ID="ID" Type="CHAR" Size="10"/><Key Type="PK" Fields="ID"/></Table>
      <Function ID="OLD" Name="Old" Type="XF100" PrimaryTable="ITEMS" Script="source-secret"/>
    </System>`;
    const { bundle, sources } = importLegacyFiles({
      name: 'imported',
      files: [{ name: 'imported.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    document = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    ).documents[0]!;
  } else {
    document = newDocument('runtime', 'WEB', 'Web');
    document.editorSystem = {
      format: 1,
      subDBs: [{ id: 'remote', attributes: { Password: 'subdb-secret' } }],
      printFonts: [],
    };
  }
  document.attributes = {
    ...document.attributes,
    UserTable: 'USERS',
    DatabasePassword: 'system-secret',
    EditorUserPassword: 'editor-secret',
    SmtpPassword: 'smtp-secret',
    HashFormat: 'hash-metadata-secret',
    ImageFileFolder: 'images',
    DateFormat: 'jp11',
    Future: 'unknown-system-secret',
  };
  const table = newTable('ITEMS', 'Items');
  table.fields = [newField('ID', 'Id'), newField('PHOTO', 'Photo')];
  table.fields[1]!.attributes = { TypeOptions: 'IMAGE', Future: 'unknown-field-secret' };
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const users = newTable('USERS', 'Users');
  users.fields = [newField('IDUSER', 'User'), newField('TXPASSWORD', 'Password')];
  users.keys = [{ type: 'PK', fields: ['IDUSER'] }];
  table.references = [
    {
      id: 'user-reference',
      target: users.id,
      alias: 'owner',
      fields: ['ID'],
      targetFields: ['IDUSER'],
      displayFields: ['IDUSER'],
      enforce: false,
      attributes: { Future: 'reference-secret' },
    },
  ];
  table.scripts = [
    { id: 'hidden', name: '', event: 'AR', phase: '', text: 'table-script-secret', attributes: {} },
  ];
  const list = newFunction('LIST', table, 'XF100');
  list.columns.push({
    source: 'owner.TXPASSWORD',
    caption: 'Do not show',
    options: '',
    visible: true,
  });
  list.attributes = {
    InitialListing: 'T',
    Script: 'function-script-secret',
    Future: 'function-unknown-secret',
  };
  list.description = 'Repeated system-secret in visible description';
  list.buttons = [{ caption: 'Close', action: 'EXIT', attributes: { Future: 'button-secret' } }];
  const child = newFunction('CHILD', table, 'XF200');
  const privateFn = newFunction('PRIVATE', users, 'XF200');
  document.tables = [table, users];
  document.functions = [list, child, privateFn];
  document.menus = [
    {
      id: 'VISIBLE',
      name: 'Visible',
      functions: ['PRIVATE'],
      options: [
        { functionId: 'LIST', optionName: 'Browse', attributes: { Future: 'option-secret' } },
        { functionId: 'MISSING' },
      ],
      helpUrl: 'docs/help.txt',
      attributes: { Future: 'menu-secret' },
    },
    { id: 'HIDDEN', name: 'Hidden menu', functions: ['PRIVATE'], helpUrl: 'docs/private.txt' },
  ];
  return document;
}

for (const imported of [false, true]) {
  test(`${imported ? 'imported' : 'Web-created'} presentation is an allowlist, not a redacted full definition`, () => {
    const document = documentFixture(imported);
    const before = structuredClone(document);
    const result = runtimePresentation(
      document,
      7,
      { role: 'runtime', menuGrant: 'VISIBLE' },
      summary,
    );
    expect(result.document).toEqual({ id: document.id, name: document.name });
    expect(result.revision).toBe(7);
    expect(result.developerLaunch).toBe(false);
    expect(result.menus).toEqual([
      {
        id: 'VISIBLE',
        name: 'Visible',
        help: { kind: 'project' },
        options: [{ functionId: 'LIST', optionName: 'Browse' }],
      },
    ]);
    expect(result.functions.map((fn) => [fn.id, fn.access])).toEqual([['LIST', 'direct']]);
    expect(result.functions[0]!.columns.map((field) => field.source)).toEqual([
      'ITEMS.ID',
      'ITEMS.PHOTO',
    ]);
    expect(result.functions[0]!.description).toBe('Repeated [redacted] in visible description');
    expect(result.tables.map((table) => table.id)).toEqual(['ITEMS', 'USERS']);
    expect(result.tables[0]!.fields[1]).toMatchObject({
      id: 'PHOTO',
      attributes: { TypeOptions: 'IMAGE' },
    });
    expect(result.tables[0]!.references[0]).toMatchObject({
      target: 'USERS',
      fields: ['ID'],
      targetFields: ['IDUSER'],
    });
    expect(result.tables[1]!.fields.map((field) => field.id)).toEqual(['IDUSER']);
    expect(result.display).toEqual({ DateFormat: 'jp11', ImageFileFolder: 'images' });
    expect(result.preload).toEqual({
      ...summary,
      diagnostics: [{ functionId: 'MISSING', status: 'failed' }],
    });
    const wire = JSON.stringify(result);
    for (const forbidden of [
      'system-secret',
      'subdb-secret',
      'editor-secret',
      'smtp-secret',
      'source-secret',
      'table-script-secret',
      'function-script-secret',
      'unknown-field-secret',
      'unknown-system-secret',
      'button-secret',
      'option-secret',
      'menu-secret',
      'reference-secret',
      'hash-metadata-secret',
      'diagnostic-secret',
      'TXPASSWORD',
      'sourceTree',
      'editorSystem',
      'nativeDefinitions',
      'scripts',
      'workspace',
      'assets',
      'definition',
      'HIDDEN',
      'PRIVATE',
      'docs/help.txt',
    ])
      expect(wire, forbidden).not.toContain(forbidden);
    expect(document).toEqual(before);
    const child = runtimePresentation(
      document,
      7,
      { role: 'runtime', menuGrant: 'VISIBLE' },
      summary,
      ['CHILD', 'unknown'],
    );
    expect(child.functions.map((fn) => [fn.id, fn.access])).toEqual([
      ['LIST', 'direct'],
      ['CHILD', 'child'],
    ]);
    const empty = runtimePresentation(
      document,
      7,
      { role: 'runtime', menuGrant: '' },
      { ...summary, requested: [], prepared: [], diagnostics: [] },
    );
    expect(empty.menus).toEqual([]);
    expect(empty.functions).toEqual([]);
    expect(empty.tables).toEqual([]);
    const owner = runtimePresentation(document, 7, { role: 'owner' }, summary);
    expect(owner.developerLaunch).toBe(true);
    expect(owner.functions.map((fn) => fn.id)).toEqual(['LIST', 'CHILD', 'PRIVATE']);
    expect(JSON.stringify(owner)).not.toContain('TXPASSWORD');
  });
}

test.each([false, true])(
  'canonical duplicate and empty option links never expand a grant (imported=%s)',
  (imported) => {
    const document = documentFixture(imported);
    const menu = document.menus[0]!;
    menu.options = [
      { identity: crypto.randomUUID(), functionId: 'LIST', index: '10', optionName: 'Later' },
      { identity: crypto.randomUUID(), functionId: '', index: '5', optionName: 'Empty' },
      { identity: crypto.randomUUID(), functionId: 'LIST', index: '2', optionName: 'First' },
      { identity: crypto.randomUUID(), functionId: 'MISSING', index: '8' },
    ];
    // Deliberately stale legacy projection must not grant PRIVATE.
    menu.functions = ['PRIVATE'];
    const before = structuredClone(document);
    const result = runtimePresentation(
      document,
      1,
      { role: 'runtime', menuGrant: 'VISIBLE' },
      summary,
    );
    expect(result.menus[0]!.options).toEqual([
      { functionId: 'LIST', optionName: 'First' },
      { functionId: 'LIST', optionName: 'Later' },
    ]);
    expect(result.functions.map((fn) => [fn.id, fn.access])).toEqual([['LIST', 'direct']]);
    expect(document).toEqual(before); // Stable Editor identities survive projection unchanged.
  },
);

test('an unmodified native-imported menu, screen fields and button project without its XML or passwords', () => {
  const xml = `<System Name="Imported" DatabasePassword="native-db-secret" ImageFileFolder="images">
    <SubDB ID="sub" Name="jdbc:test" Password="native-sub-secret"/>
    <Table ID="T" Name="Items"><Field ID="ID" Name="Identifier" Type="CHAR" Size="10"/><Field ID="PIC" Name="Photo" Type="CHAR" Size="80" TypeOptions="IMAGE"/><Key Type="PK" Fields="ID"/></Table>
    <Function ID="OPEN" Name="Browse" Type="XF100" PrimaryTable="T" Size="720;540" Future="function-secret"><Column DataSource="T.ID"/><Column DataSource="T.PIC" FieldOptions="WIDTH(250)"/><Button Position="1" Number="6" Caption="Close" Action="EXIT" Future="button-secret"/></Function>
    <Menu ID="M" Name="Main" HelpURL="docs/help.html" FunctionsToBeLoaded="OPEN"><Option Index="10" FunctionID="OPEN" OptionName="Again"/><Option Index="5" FunctionID=""/><Option Index="1" FunctionID="OPEN" OptionName="Go"/></Menu>
  </System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'native',
    files: [{ name: 'native.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const document = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
  const nativeOptions = structuredClone(document.menus[0]!.options);
  expect(new Set(nativeOptions!.map((option) => option.sourceNodeId)).size).toBe(3);
  const projection = runtimePresentation(
    document,
    3,
    { role: 'runtime', menuGrant: 'M' },
    {
      skipped: false,
      requested: ['OPEN'],
      prepared: [{ functionId: 'OPEN', type: 'XF100' }],
      diagnostics: [],
    },
  );
  expect(projection.menus[0]).toMatchObject({
    id: 'M',
    help: { kind: 'project' },
    options: [
      { functionId: 'OPEN', optionName: 'Go' },
      { functionId: 'OPEN', optionName: 'Again' },
    ],
  });
  expect(document.menus[0]!.options).toEqual(nativeOptions);
  expect(projection.functions.map((fn) => fn.id)).toEqual(['OPEN']);
  expect(projection.functions[0]).toMatchObject({
    id: 'OPEN',
    attributes: { Size: '720;540' },
    columns: [{ source: 'T.ID' }, { source: 'T.PIC', options: 'WIDTH(250)' }],
    buttons: [{ caption: 'Close', action: 'EXIT', number: '6', position: 1 }],
  });
  expect(
    projection.tables[0]!.fields.find((field) => field.id === 'PIC')?.attributes.TypeOptions,
  ).toBe('IMAGE');
  // Existing runtime layout interpreters need only this presentation subset;
  // the CP2C2 client must build an explicit adapter, not request sourceTree.
  const documentView = {
    tables: projection.tables,
    functions: projection.functions,
    attributes: projection.display,
  } as unknown as ModelDocument;
  const fn = documentView.functions[0]!;
  const table = documentView.tables[0]!;
  expect(screenDialogSize(fn)).toMatchObject({ width: 720, height: 540 });
  expect(screenItemLayout(documentView, table.id, fn.columns[1]!, 'columns').width).toBe(250);
  expect(
    recordInput(sourceField(documentView, table, fn.columns[1]!.source)!.field, fn.columns[1]!)
      .kind,
  ).toBe('image');
  const wire = JSON.stringify(projection);
  for (const secret of [
    'native-db-secret',
    'native-sub-secret',
    'function-secret',
    'button-secret',
    'sourceTree',
    'docs/help.html',
  ])
    expect(wire).not.toContain(secret);
});

test('exact grant tokens and unsafe image folders never broaden presentation', () => {
  const document = documentFixture(false);
  document.attributes.ImageFileFolder = 'C:\\private\\images';
  const project = (grant: string) =>
    runtimePresentation(document, 1, { role: 'runtime', menuGrant: grant }, summary);
  expect(project('ALL').menus.map((menu) => menu.id)).toEqual(['VISIBLE', 'HIDDEN']);
  expect(project('VISIBLE,VISIBLE,UNKNOWN').menus.map((menu) => menu.id)).toEqual(['VISIBLE']);
  expect(project('VISIBLE, HIDDEN').menus.map((menu) => menu.id)).toEqual(['VISIBLE']);
  expect(project('ALL,VISIBLE').functions).toEqual([]);
  expect(project('UNKNOWN').functions).toEqual([]);
  expect(project('ALL').display).not.toHaveProperty('ImageFileFolder');
  expect(JSON.stringify(project('ALL'))).not.toContain('C:\\\\private');
  document.menus[0]!.helpUrl = 'https://help.example.test/guide';
  expect(project('VISIBLE').menus[0]!.help).toEqual({
    kind: 'external',
    url: 'https://help.example.test/guide',
  });
  for (const url of [
    'https://help.example.test/?token=system-secret',
    'https://help.example.test/?unrelated=system%2Dsecret',
    'https://help.example.test/system-secret/guide',
    'https://help.example.test/guide#system-secret',
  ]) {
    document.menus[0]!.helpUrl = url;
    expect(project('VISIBLE').menus[0]!.help).toEqual({ kind: 'blocked' });
  }
  document.menus[0]!.helpUrl = 'file:///C:/private/help.html';
  expect(JSON.stringify(project('VISIBLE'))).not.toContain('C:/private');
  document.menus.push({ ...document.menus[0]!, name: 'Ambiguous' });
  expect(project('VISIBLE').menus).toEqual([]);
  expect(project('ALL').menus.map((menu) => menu.id)).toEqual(['HIDDEN']);
});

test('an ambiguous credential alias is refused before selecting the first reference', () => {
  const document = documentFixture(false);
  const table = document.tables.find((item) => item.id === 'ITEMS')!;
  table.references.unshift({ ...table.references[0]!, id: 'duplicate-alias', target: 'ITEMS' });
  expect(() =>
    runtimePresentation(document, 1, { role: 'runtime', menuGrant: 'VISIBLE' }, summary),
  ).toThrow('実行状態を安全に表示できません');
});

test('short secrets colliding with DTO keys, sources, IDs and formats preserve the wire contract', () => {
  const document = newDocument('runtime', 'a1', 'ZZZ');
  document.attributes = {
    DatabasePassword: 'a',
    EditorUserPassword: '1',
    DateFormat: 'a1',
    ImageFileFolder: 'a1',
  };
  const table = newTable('a', 'ZZZ');
  const field = newField('1', 'ZZZ');
  field.attributes.TypeOptions = 'VALUES(a;1)';
  table.fields = [field];
  table.keys = [{ type: 'PK', fields: ['1'] }];
  const fn = newFunction('a1', table, 'XF100');
  fn.name = 'ZZZ';
  fn.attributes = { Size: '1;1' };
  fn.columns[0]!.options = 'WIDTH(1)';
  document.tables = [table];
  document.functions = [fn];
  document.menus = [
    { id: 'a', name: 'ZZZ', functions: ['a1'], helpUrl: 'https://example.test/a1' },
  ];
  const projected = runtimePresentation(
    document,
    1,
    { role: 'runtime', menuGrant: 'a' },
    {
      skipped: false,
      requested: ['a1'],
      prepared: [{ functionId: 'a1', type: 'XF100' }],
      diagnostics: [],
    },
  );
  expect(Object.keys(projected)).toEqual([
    'format',
    'revision',
    'document',
    'developerLaunch',
    'menus',
    'functions',
    'tables',
    'display',
    'preload',
  ]);
  expect(projected.document.id).toBe('a1');
  expect(projected.menus[0]).toMatchObject({
    id: 'a',
    help: { kind: 'external', url: 'https://example.test/a1' },
    options: [{ functionId: 'a1' }],
  });
  expect(projected.functions[0]).toMatchObject({
    id: 'a1',
    table: 'a',
    attributes: { Size: '1;1' },
    columns: [{ source: 'a.1', options: 'WIDTH(1)' }],
  });
  expect(projected.tables[0]).toMatchObject({
    id: 'a',
    fields: [{ id: '1', attributes: { TypeOptions: 'VALUES(a;1)' } }],
    keys: [{ fields: ['1'] }],
  });
  expect(projected.display).toEqual({ DateFormat: 'a1', ImageFileFolder: 'a1' });
  expect(projected.preload.prepared).toEqual([{ functionId: 'a1', type: 'XF100' }]);
  document.menus[0]!.helpUrl = 'https://example.test/a1?ordinary=a';
  const refused = runtimePresentation(document, 1, { role: 'runtime', menuGrant: 'a' }, summary);
  expect(refused.menus[0]!.help).toEqual({ kind: 'blocked' });
  expect(refused.menus[0]!.id).toBe('a');
  expect(refused.functions[0]!.id).toBe('a1');
});
