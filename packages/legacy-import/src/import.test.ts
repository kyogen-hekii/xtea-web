import { buttonDefinitions, definitionInspection } from '@xtea/model';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vite-plus/test';
import {
  importLegacyFiles,
  applicationFromLegacy,
  exportLegacyDocument,
  parseXml,
  LegacyImportError,
  LegacyXmlLimitError,
} from './index';

test('projects PDF Menu/Option@Name and writes edited captions back through the source spelling', () => {
  const input = (xml: string) => ({
    name: 'Menu dialect',
    files: [{ name: 'menu.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const xml = `<System Name="Menu dialect"><Subsystem ID="S" Name="Functions"/><Function Type="XF000" ID="A" SubsystemID="S" Name="Action" Script="// script"/><Menu ID="M" Name="Run"><Option Index="0" FunctionID="A" Name="PDF" Future="keep"/><Option Index="1" FunctionID="A" Name="both" OptionName="Java"/></Menu></System>`;
  const project = (value: string) => {
    const { bundle, sources } = importLegacyFiles(input(value));
    return applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map(({ tree, document }) => [document.id, tree])),
    ).documents[0]!;
  };
  const doc = project(xml);
  expect(doc.menus[0]!.options!.map(({ optionName }) => optionName)).toEqual(['PDF', 'Java']);
  doc.menus[0]!.options![0]!.optionName = 'Edited PDF';
  doc.menus[0]!.options![1]!.optionName = 'Edited Java';
  const exported = Buffer.from(exportLegacyDocument(doc)).toString('utf8');
  const [pdf, java] = parseXml(exported).children.find(({ name }) => name === 'Menu')!.children;
  expect(pdf!.attributes).toMatchObject({ Name: 'Edited PDF', Future: 'keep' });
  expect(pdf!.attributes).not.toHaveProperty('OptionName');
  expect(java!.attributes).toMatchObject({ Name: 'both', OptionName: 'Edited Java' });
  expect(project(exported).menus[0]!.options!.map(({ optionName }) => optionName)).toEqual([
    'Edited PDF',
    'Edited Java',
  ]);
});

test('imports and exports an edited EUC-JP definition without replacing unencodable text', () => {
  const original = Buffer.concat([
    Buffer.from('<?xml version="1.0" encoding="EUC-JP"?><System Name="'),
    Buffer.from([0xc6, 0xfc, 0xcb, 0xdc]), // 日本
    Buffer.from('"><Extension Meta="keep"/></System>'),
  ]);
  function read(bytes: Uint8Array) {
    const { bundle, sources } = importLegacyFiles({
      name: 'EUC',
      files: [{ name: 'system.xeaf', base64: Buffer.from(bytes).toString('base64') }],
    });
    return applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map(({ tree, document }) => [document.id, tree])),
    ).documents[0]!;
  }
  const doc = read(original);
  expect(doc.name).toBe('日本');
  doc.name = '日本語';
  const bytes = exportLegacyDocument(doc, original);
  expect(new TextDecoder('euc-jp').decode(bytes)).toContain('encoding="EUC-JP"');
  expect(read(bytes).name).toBe('日本語');
  expect(read(bytes).sourceTree).toContain('keep');
  expect(() => exportLegacyDocument({ ...doc, name: 'New 🌏' }, original)).toThrow('EUC-JP');
});

test('ISO-2022-JP import and edited export preserve state transitions and refuse unsupported edits', () => {
  const original = Buffer.from(
    '<?xml version="1.0" encoding="ISO-2022-JP"?><System Name="\x1b$B$"\x1b(B"><Future X="keep"/></System>',
    'ascii',
  );
  const read = (input: Uint8Array) => {
    const { bundle, sources } = importLegacyFiles({
      name: 'ISO-2022-JP test',
      files: [{ name: 'test.xeaf', base64: Buffer.from(input).toString('base64') }],
    });
    return applicationFromLegacy(bundle, { [sources[0]!.document.id]: sources[0]!.tree })
      .documents[0]!;
  };
  const doc = read(original);
  expect(doc.name).toBe('あ');
  const output = exportLegacyDocument({ ...doc, name: 'あ¥\\日本語‾~い' }, original);
  expect(read(output).name).toBe('あ¥\\日本語‾~い');
  expect(read(output).sourceTree).toContain('keep');
  expect(() => exportLegacyDocument({ ...doc, name: '🌏' }, original)).toThrow('ISO-2022-JP');
  const damaged = Buffer.from(original);
  damaged[damaged.indexOf(0x1b) + 2] = 0x5a;
  expect(() => read(damaged)).toThrow(LegacyImportError);
});

test.each([
  [true, true],
  [false, false],
] as const)('preserves edited UTF-32 (little=%s, BOM=%s)', (little, bom) => {
  const text = `<?xml version="1.0" encoding="UTF-32${bom ? '' : 'BE'}"?><System Name="日本🌏"><Future X="keep"/></System>`;
  const values = [...(bom ? '\uFEFF' + text : text)];
  const bytes = Buffer.alloc(values.length * 4);
  for (const [index, char] of values.entries()) {
    if (little) bytes.writeUInt32LE(char.codePointAt(0)!, index * 4);
    else bytes.writeUInt32BE(char.codePointAt(0)!, index * 4);
  }
  const read = (input: Uint8Array) => {
    const { bundle, sources } = importLegacyFiles({
      name: 'UTF-32 test',
      files: [{ name: 'test.xeaf', base64: Buffer.from(input).toString('base64') }],
    });
    return applicationFromLegacy(bundle, { [sources[0]!.document.id]: sources[0]!.tree })
      .documents[0]!;
  };
  const doc = read(bytes);
  expect(doc.name).toBe('日本🌏');
  const output = exportLegacyDocument({ ...doc, name: '編集済み 🌏' }, bytes);
  expect(Buffer.from(output.subarray(0, 4))).toEqual(bytes.subarray(0, 4));
  expect(read(output).name).toBe('編集済み 🌏');
  expect(read(output).sourceTree).toContain('keep');
  expect(() => read(bytes.subarray(0, -1))).toThrow(LegacyImportError);
  const broken = Buffer.from(bytes);
  if (little) broken.writeUInt32LE(0xd800, 8);
  else broken.writeUInt32BE(0xd800, 8);
  expect(() => read(broken)).toThrow(LegacyImportError);
});

test.each(['nodes', 'depth'] as const)(
  'XML %s quota keeps the original bound/base error and exposes typed host provenance',
  (kind) => {
    const xml = (count: number) =>
      kind === 'nodes'
        ? '<System>' + '<v/>'.repeat(count - 1) + '</System>'
        : '<System>' + '<v>'.repeat(count - 1) + '</v>'.repeat(count - 1) + '</System>';
    const bound = kind === 'nodes' ? 100000 : 64;
    expect(parseXml(xml(bound)).name).toBe('System');
    let failure: unknown;
    try {
      parseXml(xml(bound + 1));
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(LegacyImportError);
    expect(failure).toBeInstanceOf(LegacyXmlLimitError);
    expect(failure).toMatchObject({
      limit: kind,
      message: 'XMLの要素数または階層が上限を超えています。',
    });
  },
);

test('shared XML parser permits an explicit non-System response root without weakening import or entity limits', () => {
  expect(
    parseXml('<ZIP_result><value state="A &amp; B"/></ZIP_result>', null).children[0]!.attributes
      .state,
  ).toBe('A & B');
  expect(() => parseXml('<ZIP_result/>')).toThrow('System');
  expect(() =>
    parseXml('<!DOCTYPE ZIP_result SYSTEM "http://never.test/entity"><ZIP_result/>', null),
  ).toThrow('DOCTYPE');
  expect(() => parseXml('<ZIP_result>&unknown;</ZIP_result>', null)).toThrow('XML');
  expect(() => parseXml('<ZIP_result>', null)).toThrow('XML');
});

const fixture = (name: string) => ({
  name,
  base64: readFileSync(new URL('../../../tests/fixtures/legacy/' + name, import.meta.url)).toString(
    'base64',
  ),
});
const file = (text: string, name = 'test.xeaf') => ({
  name,
  base64: Buffer.from(text).toString('base64'),
});
test('preserves unknown mixed content and document instructions after a typed runtime heading edit', () => {
  const text =
    '<?xml version="1.0" encoding="UTF-16"?><?vendor config?>' +
    '<System Name="更新"><MaintenanceLog ID="3" Header="前" Descriptions="一#EOL#二" SortKey="01" Ext="残す">a<![CDATA[<角>&x]]><Future><Script Text="not a table rule"/></Future><!--tail-->b</MaintenanceLog></System><!--outside-->';
  const original = Buffer.concat([
    Buffer.from([0xfe, 0xff]),
    Buffer.from(text, 'utf16le').swap16(),
  ]);
  const imported = importLegacyFiles({
    name: 'mixed',
    files: [{ name: 'mixed.xeaf', base64: original.toString('base64') }],
  });
  const [source] = imported.sources;
  expect(source!.bytes).toEqual(original);
  expect(source!.document.scripts).toEqual([]);
  expect(source!.document.retained).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'attribute', name: 'Ext' }),
      expect.objectContaining({ kind: 'element', path: '/System/MaintenanceLog/Future/Script' }),
    ]),
  );
  const doc = applicationFromLegacy(imported.bundle, { [source!.document.id]: source!.tree })
    .documents[0]!;
  expect(doc.maintenanceLogs?.[0]).toMatchObject({ headder: '前', description: '一\n二' });
  doc.maintenanceLogs![0]!.headder = '後';
  const edited = Buffer.from(exportLegacyDocument(JSON.parse(JSON.stringify(doc)), original));
  expect([...edited.subarray(0, 2)]).toEqual([0xfe, 0xff]);
  const decoded = new TextDecoder('utf-16be').decode(edited);
  expect(decoded).toContain('Header="後"');
  expect(decoded).toContain('Ext="残す"');
  expect(decoded).toContain('<?vendor config?>');
  expect(decoded).toContain(
    'a<![CDATA[<角>&x]]><Future><Script Text="not a table rule"></Script></Future><!--tail-->b',
  );
  expect(decoded).toContain('</System>\n<!--outside-->');
});

test('projects XF300 tabs and XF310 columns with separate header/detail key scopes', () => {
  const { bundle, sources } = importLegacyFiles({
    name: '見出し・明細',
    files: [
      file(`<?xml version="1.0"?><System Name="Keys">
    <Table ID="P" Name="Parent"><Field ID="CODE" Name="Code" Type="CHAR" Size="8"/><Key Type="PK" Fields="CODE"/></Table>
    <Table ID="C" Name="Child"><Field ID="REF" Name="Owner" Type="CHAR" Size="8"/><Field ID="N" Name="Line" Type="INTEGER" Size="6"/><Key Type="PK" Fields="REF;N"/></Table>
    <Function ID="INQ" Name="Tabs" Type="XF300" HeaderTable="P"><Field DataSource="P.CODE"/><Detail Order="1" Caption="Second" Table="C" HeaderKeyFields="CODE" KeyFields="REF;N"><Column DataSource="C.N"/></Detail><Detail Order="0" Caption="First" Table="C"><Button Caption="Edit" Action="HEADER" Number="12" Position="3" Custom="preserved"/><Column DataSource="C.REF"/><Unknown Preserve="yes"/></Detail></Function>
    <Function ID="EDIT" Name="Update" Type="XF310" HeaderTable="P" HeaderKeyFields="CODE" DetailTable="C" DetailKeyFields="REF;N"><Field DataSource="P.CODE"/><Column DataSource="C.N"/></Function>
  </System>`),
    ],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const [inquiry, edit] = definition.documents[0]!.functions;
  expect(inquiry!.details.map((detail) => detail.name)).toEqual(['First', 'Second']);
  expect(inquiry!.details[0]!.buttons[0]).toMatchObject({
    caption: 'Edit',
    action: 'HEADER',
    number: '12',
    position: 3,
    attributes: { Custom: 'preserved', Number: '12', Position: '3' },
  });
  expect(
    JSON.parse(JSON.stringify(definition)).documents[0].functions[0].details[0].buttons,
  ).toEqual(inquiry!.details[0]!.buttons);
  expect(inquiry!.details[1]).toMatchObject({
    table: 'C',
    headerFields: ['CODE'],
    keyFields: ['REF', 'N'],
  });
  expect(edit!.details[0]).toMatchObject({
    table: 'C',
    headerFields: ['CODE'],
    keyFields: ['REF', 'N'],
    columns: [{ source: 'C.N' }],
  });
  expect(definition.documents[0]!.sourceTree).toContain('Unknown');
});

test('imports native menu numeric Index, captions and HelpURL without changing the source tree', () => {
  const { bundle, sources } = importLegacyFiles({
    name: 'Menu',
    files: [
      file(`<?xml version="1.0"?><System Name="Menu">
    <Menu ID="M" Name="Tools" HelpURL="https://example.org/help" Future="keep" FunctionsToBeLoaded="A;B" CrossCheckersToBeLoaded="T">
      <Option FunctionID="B" Index="10" OptionName="Second" Future="yes"/>
      <Option FunctionID="A" Index="02" OptionName=""/>
      <Option FunctionID="missing" Index="20"/><Option Index="30" Future="orphan"/>
    </Menu><Function ID="A" Name="First" Type="XF000"/><Function ID="B" Name="Second" Type="XF000"/>
  </System>`),
    ],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const doc = definition.documents[0]!;
  expect(doc.menus[0]).toMatchObject({
    name: 'Tools',
    helpUrl: 'https://example.org/help',
    attributes: { FunctionsToBeLoaded: 'A;B', CrossCheckersToBeLoaded: 'T', Future: 'keep' },
    functions: ['A', 'B', 'missing'],
    options: [
      { functionId: 'A', index: '02', optionName: '' },
      { functionId: 'B', index: '10', optionName: 'Second', attributes: { Future: 'yes' } },
      { functionId: 'missing', index: '20' },
      { functionId: '', index: '30', attributes: { Future: 'orphan' } },
    ],
  });
  expect(JSON.parse(doc.sourceTree)).toEqual(sources[0]!.tree);
});

test('E15 reads projected BatchField and native XF390 Detail with canonical precedence', () => {
  const { bundle, sources } = importLegacyFiles({
    name: 'Native categories',
    files: [
      file(`<?xml version="1.0"?><System Name="Native">
    <Table ID="T" Name="T"><Field ID="CODE" Name="Code" Type="CHAR" Size="8"/><Key Type="PK" Fields="CODE"/></Table>
    <Table ID="U" Name="U"><Field ID="CODE" Name="Code" Type="CHAR" Size="8"/></Table>
    <Function ID="BATCH" Type="XF110" PrimaryTable="T"><BatchField DataSource="T.CODE" FieldOptions="PROMPT_CALL(TARGET)"/><BatchField DataSource="T.CODE" FieldOptions="PROMPT_CALL(MISSING_BATCH)"/></Function>
    <Function ID="UPDATE" Type="XF310" HeaderTable="T" DetailTable="U"><Button Action="ADD"/><Button Action="CALL_TO_ADD(TARGET)"/><Button Action="CALL_TO_ADD(MISSING_ADD)"/></Function>
    <Function ID="LIST" Type="XF100" PrimaryTable="T" KeyFields="CODE;UNKNOWN_KEY" OrderBy="T.CODE(A);T.UNKNOWN_ORDER(D)"><Filter DataSource="T.CODE" FieldOptions="PROMPT_CALL_TO_PUT(T.CODE;T.UNKNOWN_PUT),PROMPT_CALL_TO_GET_TO(T.CODE)"/></Function>
    <Function ID="PRINT" Type="XF390" HeaderTable="T"><Detail Table="U" KeyFields="CODE;UNKNOWN_DETAIL"><Column DataSource="U.CODE" FieldOptions="PROMPT_CALL(TARGET)"/><Column DataSource="U.CODE" FieldOptions="PROMPT_CALL(MISSING_DETAIL)"/></Detail><Detail Table="MISSING_TABLE"/></Function>
    <Function ID="TARGET" Type="XF000"/>
  </System>`),
    ],
  });
  const doc = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
  const { diagnostics, usages } = definitionInspection(doc);
  expect(diagnostics.filter((d) => d.kind === 'missing').map((d) => d.message)).toEqual([
    'function の参照先がありません: MISSING_BATCH',
    'function の参照先がありません: MISSING_ADD',
    'field の参照先がありません: T.UNKNOWN_KEY',
    'field の参照先がありません: T.UNKNOWN_ORDER',
    'field の参照先がありません: T.UNKNOWN_PUT',
    'field の参照先がありません: U.UNKNOWN_DETAIL',
    'function の参照先がありません: MISSING_DETAIL',
    'table の参照先がありません: MISSING_TABLE',
  ]);
  expect(diagnostics.some((d) => d.kind === 'malformed' && d.location.id === 'UPDATE')).toBe(false);
  expect(diagnostics.some((d) => d.kind === 'advisory' && d.location.id === 'TARGET')).toBe(false);
  expect(usages.filter((u) => u.id === 'TARGET').map((u) => u.path)).toEqual([
    expect.stringContaining('batchFields'),
    'function.buttons[2]',
    expect.stringContaining('details['),
  ]);
  expect(
    usages.some((u) => u.target === 'table' && u.id === 'U' && u.path.includes('details[')),
  ).toBe(true);
  expect(
    usages.some(
      (u) => u.target === 'field' && u.id === 'T.CODE' && u.path.includes('PROMPT_CALL_TO_GET_TO'),
    ),
  ).toBe(true);
  expect(
    usages.some(
      (u) => u.target === 'field' && u.id === 'T.CODE' && u.path.includes('PROMPT_CALL_TO_PUT'),
    ),
  ).toBe(true);
  expect(
    usages.some((u) => u.target === 'field' && u.id === 'T.CODE' && u.path.includes('OrderBy')),
  ).toBe(true);
  const edited = structuredClone(doc);
  edited.functions.find((fn) => fn.id === 'PRINT')!.details = [
    {
      id: 'CURRENT',
      name: '',
      table: 'T',
      headerFields: [],
      keyFields: [],
      columns: [],
      filters: [],
      buttons: [],
      scripts: [],
      attributes: {},
    },
  ];
  edited.functions.find((fn) => fn.id === 'BATCH')!.id = 'RENAMED';
  const projected = definitionInspection(edited);
  expect(
    projected.usages.some((u) => u.location.id === 'RENAMED' && u.path.includes('batchFields')),
  ).toBe(true);
  expect(
    projected.usages.some((u) => u.location.id === 'PRINT' && u.path.includes('sourceTree.Detail')),
  ).toBe(false);
});

test('editable definitions preserve complete unknown source trees through a JSON round trip', () => {
  const { bundle, sources } = importLegacyFiles({
    name: '編集用モデル',
    files: [fixture('mini.xead'), fixture('mini.xeaf')],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const copy = JSON.parse(JSON.stringify(definition));
  for (const source of sources)
    expect(
      JSON.parse(
        copy.documents.find((document: { id: string }) => document.id === source.document.id)
          .sourceTree,
      ),
    ).toEqual(source.tree);
  expect(definition.mappings.every((mapping) => !mapping.confirmed)).toBe(true);
});

test('keeps design/runtime IDs separate, resolves dictionary types and emits unconfirmed mapping candidates', () => {
  const { bundle } = importLegacyFiles({
    name: '両方',
    files: [fixture('mini.xead'), fixture('mini.xeaf')],
  });
  const [design, runtime] = bundle.documents;
  expect(design?.tables[0]?.id).toBe('7');
  expect(design?.tables[0]?.fields[0]).toMatchObject({
    id: '001',
    length: '005',
    dataType: 'String',
    nullable: false,
    primaryKey: true,
  });
  expect(runtime?.tables[0]?.id).toBe('AT010');
  expect(runtime?.tables[0]?.fields[0]?.length).toBe('005');
  expect(runtime?.functions.find((fn) => fn.id === 'AF010')).toMatchObject({
    tableIds: ['AT010'],
    calledFunctionIds: ['AF011', 'AF012'],
    execution: 'unsupported',
  });
  expect(runtime?.functions.find((fn) => fn.id === 'AF011')?.calledFunctionIds).toEqual([]);
  expect(runtime?.warnings).toEqual([]);
  expect(bundle.mappingCandidates).toHaveLength(2);
  expect(bundle.mappingCandidates).toContainEqual(
    expect.objectContaining({
      kind: 'table',
      designId: '7',
      runtimeId: 'AT010',
      status: 'unconfirmed',
    }),
  );
});

test('preserves original bytes, unknown elements/attributes, CDATA and all script sources without executing them', () => {
  const input = fixture('mini.xeaf');
  const { bundle, sources } = importLegacyFiles({ name: '原文', files: [input] });
  const document = bundle.documents[0]!;
  expect(sources[0]?.bytes.toString('base64')).toBe(input.base64);
  expect(document.scripts).toHaveLength(4);
  expect(document.scripts.find((script) => script.kind === 'element')?.text).toContain('1 < 2');
  expect(document.retained).toContainEqual(
    expect.objectContaining({
      kind: 'element',
      name: 'FutureExtension',
      count: 1,
      scope: 'System/FutureExtension',
      documented: false,
    }),
  );
  expect(document.retained).toContainEqual(
    expect.objectContaining({ kind: 'attribute', name: 'CustomHint', count: 1 }),
  );
  expect(
    sources[0]?.tree.children.find((node) => node.name === 'FutureExtension')?.children[0]?.text,
  ).toBe('<内容を保持>');
  expect(JSON.stringify(document)).not.toContain('fixture-password');
  expect((globalThis as Record<string, unknown>).legacyMustNotRun).toBeUndefined();
});

test('does not infer a match from equal internal IDs and retains duplicate IDs as warnings', () => {
  const { bundle } = importLegacyFiles({
    name: '一致させない',
    files: [
      file(
        '<System><Table ID="7" Name="設計" SortKey="DIFFERENT"/><Table ID="7" Name="重複"/></System>',
        'a.xead',
      ),
      file('<System><Table ID="7" Name="実行"/></System>'),
    ],
  });
  expect(bundle.mappingCandidates).toEqual([]);
  expect(bundle.documents[0]?.tables).toHaveLength(2);
  expect(bundle.documents[0]?.warnings.join(' ')).toContain('重複');
});

test.each([
  '<System><Table></System>',
  '<System/><System/>',
  '<System Name="a" Name="b"/>',
  '<!DOCTYPE System [<!ENTITY x SYSTEM "file:///private">]><System>&x;</System>',
  '<System>&missing;</System>',
  '<Other/>',
  '<System>' + '<Deep>'.repeat(70) + '</Deep>'.repeat(70) + '</System>',
])('rejects malformed XML, DTDs, missing entities, wrong roots and excessive depth', (text) => {
  expect(() => importLegacyFiles({ name: '拒否', files: [file(text)] })).toThrow();
});

test('menu-only definitions respect the chosen kind; runtime table fields still contradict a design extension', () => {
  const xml =
    '<System FormatVersion="1.2"><Subsystem ID="1"/><Function ID="2" SubsystemID="1"/><Menu ID="M"><Option FunctionID="2" Index="0"/></Menu></System>';
  for (const kind of ['xead', 'xeaf']) {
    const { bundle } = importLegacyFiles({
      name: 'Shared menus',
      files: [file(xml, `menus.${kind}`)],
    });
    expect(bundle.documents[0]!.kind).toBe(kind === 'xead' ? 'design' : 'runtime');
    expect(bundle.documents[0]!.menus[0]!.functionIds).toEqual(['2']);
  }
  expect(() =>
    importLegacyFiles({
      name: 'Wrong dialect',
      files: [file('<System><Table ID="T"><Field ID="F"/></Table></System>', 'runtime.xead')],
    }),
  ).toThrow('拡張子');
});

test('rejects wrong extension/dialect, invalid transport, duplicate kinds and invalid bytes', () => {
  expect(() =>
    importLegacyFiles({ name: '拒否', files: [{ ...fixture('mini.xead'), name: 'wrong.xeaf' }] }),
  ).toThrow('拡張子');
  expect(() =>
    importLegacyFiles({
      name: '拒否',
      files: [file('<System/>'), file('<System/>', 'other.xeaf')],
    }),
  ).toThrow('1ファイル');
  expect(() =>
    importLegacyFiles({ name: '拒否', files: [{ name: 'bad.xeaf', base64: '%%%=' }] }),
  ).toThrow('送信形式');
  expect(() =>
    importLegacyFiles({
      name: '拒否',
      files: [{ name: 'bad.xeaf', base64: Buffer.from([0xff, 0xff]).toString('base64') }],
    }),
  ).toThrow('文字コード');
});

test('decodes UTF-16 while preserving its original bytes', () => {
  const bytes = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from('<?xml version="1.0" encoding="UTF-16"?><System Name="日本語"/>', 'utf16le'),
  ]);
  const { sources, bundle } = importLegacyFiles({
    name: 'UTF16',
    files: [{ name: 'utf16.xeaf', base64: bytes.toString('base64') }],
  });
  expect(bundle.documents[0]?.systemName).toBe('日本語');
  expect(sources[0]?.bytes.equals(bytes)).toBe(true);
});

test('older projections recover unchanged button numbers from preserved XML without changing the stored definition', () => {
  const { bundle, sources } = importLegacyFiles({
    name: 'Old buttons',
    files: [
      file(
        `<System><Table ID="P"><Field ID="ID" Type="CHAR" Size="8"/><Key Type="PK" Fields="ID"/></Table><Function ID="EDIT" Type="XF200" PrimaryTable="P"><Button Caption="Edit" Action="EDIT" Number="2" Position="4" Custom="keep"/></Function></System>`,
      ),
    ],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const document = definition.documents[0]!,
    fn = document.functions[0]!;
  fn.buttons = fn.buttons.map(({ caption, action }) => ({ caption, action }));
  const before = JSON.stringify(definition);
  expect(buttonDefinitions(document, fn)[0]).toMatchObject({
    number: '2',
    position: 4,
    attributes: { Custom: 'keep' },
  });
  expect(JSON.stringify(definition)).toBe(before);
  fn.buttons[0]!.caption = 'Edited';
  expect(buttonDefinitions(document, fn)[0]!.number).toBeUndefined();
  fn.buttons[0]!.caption = 'Edit';
  fn.buttons[0]!.attributes = {};
  expect(buttonDefinitions(document, fn)[0]!.number).toBeUndefined();
});
