import { expect, test } from 'vitest';
import { runInNewContext } from 'node:vm';
import {
  applyDesignConversion,
  planDesignConversion,
  newDocument,
  newNativeDefinition,
  saveDesignFunction,
  saveTableIO,
  newTableIOValues,
  functionTableIO,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from './index';

const types = ['XF000', 'XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF310', 'XF390'];
function fixture(type: string, reversedDetailSort = false) {
  const field = (id: string, domain: string) =>
    `<TableField ID="${id}" Name="${id}" Alias="${id}" DataTypeID="${domain}" NotNull="true"/>`;
  const children = Array.from(
    { length: type === 'XF300' ? 20 : reversedDetailSort ? 2 : 1 },
    (_, index) => ({
      id: index ? 'c' + index : 'c',
      code: index ? 'CHILD_' + index : 'CHILD',
    }),
  );
  const xml = `<System Name="Function model"><DataType ID="D" Name="Code" BasicType="String" Length="10" SQLExpression="VARCHAR(10)"/><DataType ID="N" Name="Number" BasicType="UnsignedNumber" Length="8" SQLExpression="INTEGER"/>
    <FunctionType ID="type" Name="Function kind" SortKey="${type}"/>
    <Table ID="p" Name="Parent" SortKey="PARENT">${field('TENANT', 'D')}${field('NUMBER', 'N')}<TableKey ID="1" Type="PK"><TableKeyField FieldID="TENANT" SortKey="0010"/><TableKeyField FieldID="NUMBER" SortKey="0020"/></TableKey></Table>
    ${children.map((child) => `<Table ID="${child.id}" Name="Child" SortKey="${child.code}">${field('TENANT', 'D')}${field('NUMBER', 'N')}${field('LINE', 'N')}<TableKey ID="1" Type="PK"><TableKeyField FieldID="TENANT" SortKey="0010"/><TableKeyField FieldID="NUMBER" SortKey="0020"/><TableKeyField FieldID="LINE" SortKey="0030"/></TableKey></Table>`).join('')}
    <Function ID="internal-function" SortKey="RUN" Name="Function name" FunctionTypeID="type" Summary="source comment">
      <IOTable ID="1" TableID="p" Position="${['XF300', 'XF310', 'XF390'].includes(type) ? 'HEADER' : 'PRIMARY'}"/>
      ${['XF300', 'XF310', 'XF390'].includes(type) ? children.map((child, index) => `<IOTable ID="${index + 2}" TableID="${child.id}" Position="DETAIL" SortKey="${String((reversedDetailSort ? children.length - index : index + 1) * 10).padStart(4, '0')}"/>`).join('') : ''}
    </Function></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'Functions',
    files: [{ name: 'functions.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  const input = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const runtime = newDocument('runtime', 'runtime', 'Runtime');
  runtime.editorSystem!.printFonts = [
    {
      id: 'FONT',
      attributes: { ID: 'FONT', FontName: 'Body', PDFFontName: 'Helvetica', PDFEncoding: 'Cp1252' },
    },
  ];
  input.documents.push(runtime);
  return {
    input,
    request: {
      designDocument: input.documents[0]!.id,
      runtimeDocument: runtime.id,
      tables: input.documents[0]!.tables.map((table) => table.id),
      functions: ['internal-function'],
    },
  };
}

test.each(types)(
  'DIM:1711–2382 converts %s through explicit type/Primary/Header/Detail definitions and preserves source',
  (type) => {
    const { input, request } = fixture(type);
    const before = structuredClone(input.documents[0]);
    const plan = planDesignConversion(input, request);
    expect(plan.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    const next = applyDesignConversion(input, plan);
    expect(next.documents[0]).toEqual(before);
    const fn = next.documents[1]!.functions[0]!;
    expect(fn.id).toBe('RUN');
    expect(fn.type).toBe(type);
    expect(fn.sourceNodeId).toBeUndefined();
    expect(plan.entries).toContainEqual(
      expect.objectContaining({
        kind: 'function',
        designId: 'internal-function',
        runtimeId: 'RUN',
        sourceNodeId: before!.functions[0]!.sourceNodeId,
      }),
    );
    if (type === 'XF000') {
      expect(fn.table).toBe('');
      expect(fn.scripts[0]!.text).toBe('//source comment\n');
    }
    if (['XF100', 'XF110'].includes(type)) {
      expect(fn.columns.map((field) => field.source)).toEqual(['PARENT.TENANT', 'PARENT.NUMBER']);
      expect(fn.filters.map((field) => field.options)).toEqual(['', 'IGNORE_IF_ZERO']);
      expect(fn.attributes.InitialListing).toBe('T');
    }
    if (type === 'XF100') expect(fn.attributes.DetailFunction).toBe('NONE');
    if (type === 'XF110')
      expect(fn.buttons.map((button) => [button.action, button.position, button.number])).toEqual([
        ['EXIT', 0, '3'],
        ['PREV', 2, '4'],
        ['NEXT', 4, '5'],
        ['UPDATE', 4, '5'],
        ['OUTPUT', 6, '12'],
      ]);
    if (type === 'XF200') expect(fn.fields).toHaveLength(2);
    if (['XF300', 'XF310', 'XF390'].includes(type)) {
      expect(fn.table).toBe('PARENT');
      expect(fn.details[0]).toMatchObject({
        table: 'CHILD',
        keyFields: ['TENANT', 'NUMBER', 'LINE'],
        columns: [{ source: 'CHILD.LINE' }],
      });
      expect(fn.details[0]!.headerFields).toEqual(type === 'XF310' ? ['TENANT', 'NUMBER'] : []);
    }
    if (['XF290', 'XF390'].includes(type)) {
      expect(fn.phrases).toHaveLength(3);
      expect(fn.phrases![0]!.attributes.FontID).toBe('FONT');
      expect(fn.attributes.PageSize).toBe('A4');
    }
    const repeat = planDesignConversion(next, request);
    expect(repeat.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    expect(repeat.differences).toEqual([]);
  },
);

test.each(['XF310', 'XF300', 'XF390'])(
  'RV-02 %s conversion uses XML IOTable order, not reversed SortKey display order',
  (type) => {
    const { input, request } = fixture(type, true);
    const design = input.documents[0]!;
    const sourceTables = design.tables.slice(1).map((table) => table.code);
    const displayTables = functionTableIO(design, 0)
      .filter((io) => io.attributes.Position === 'DETAIL')
      .map((io) => design.tables.find((table) => table.id === io.attributes.TableID)!.code);
    expect(displayTables).toEqual([...sourceTables].reverse());
    const before = structuredClone(input);
    const plan = planDesignConversion(input, request);
    expect(plan.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    const next = applyDesignConversion(input, plan);
    expect(next.documents[1]!.functions[0]!.details.map((detail) => detail.table)).toEqual(
      type === 'XF310' ? sourceTables.slice(0, 1) : sourceTables,
    );
    expect(input).toEqual(before);
  },
);

test.each(['Summary', 'Descriptions', 'description'])(
  'RV-01 XF000 %s rejects every JavaScript/legacy line terminator atomically',
  (attribute) => {
    for (const separator of ['\r', '\n', '\u2028', '\u2029', '#EOL#']) {
      for (const existing of [false, true]) {
        const initial = fixture('XF000');
        const input = existing
          ? applyDesignConversion(
              initial.input,
              planDesignConversion(initial.input, initial.request),
            )
          : initial.input;
        if (existing) input.documents[1]!.functions[0]!.scripts = [];
        const fn = input.documents[0]!.functions[0]!;
        const payload = '説明' + separator + 'throw new Error("executed")';
        if (attribute === 'description') fn.description = payload;
        else fn.attributes[attribute] = payload;
        const before = structuredClone(input);
        const plan = planDesignConversion(input, initial.request);
        expect(plan.issues).toContainEqual(
          expect.objectContaining({
            target:
              'functions[internal-function]/' +
              (attribute === 'Summary' ? 'Summary' : 'Descriptions'),
            severity: 'error',
          }),
        );
        expect(() => applyDesignConversion(input, plan)).toThrow('変換できない');
        expect(input).toEqual(before);
        expect(plan.definition.documents[1]!.functions).toHaveLength(existing ? 1 : 0);
        if (existing) expect(plan.definition.documents[1]!.functions[0]!.scripts).toEqual([]);
      }
    }
  },
);

test('RV-01 quotes and block-comment delimiters remain inert inside generated line comments', () => {
  const { input, request } = fixture('XF000');
  const fn = input.documents[0]!.functions[0]!;
  fn.attributes.Summary = '*/ " \' ` ; globalThis.executed = true; //';
  fn.attributes.Descriptions = '/* another */ \\ value';
  const plan = planDesignConversion(input, request);
  expect(plan.issues).toEqual([]);
  const script = applyDesignConversion(input, plan).documents[1]!.functions[0]!.scripts[0]!.text;
  const context: { executed?: boolean } = {};
  runInNewContext(script, context, { timeout: 1000 });
  expect(context.executed).toBeUndefined();
});

test('Web-authored function/type/IOTable use the same conversion; explicit runtime ID is required instead of internal ID fallback', () => {
  const { input } = fixture('XF100');
  const source = input.documents[0]!;
  let web = newDocument('design', 'web', 'Web');
  web.tables = source.tables.map(({ sourceNodeId: _id, ...table }) => ({
    ...table,
    fields: table.fields.map(({ sourceNodeId: _id, ...field }) => field),
  }));
  web.domains = {
    format: 1,
    entries: source.domains!.entries.map(({ sourceId: _id, ...domain }) => domain),
  };
  web.nativeDefinitions!.entries = [
    newNativeDefinition('FunctionType', '$system', { ID: 'type', Name: 'List', SortKey: 'XF100' }),
  ];
  web = saveDesignFunction(web, {
    ID: 'design-function',
    Name: 'Web list',
    FunctionTypeID: 'type',
    Descriptions: '',
    DocFile: '',
  });
  web = saveTableIO(web, 0, { ...newTableIOValues(web, 0, 'p'), Position: 'PRIMARY' });
  input.documents[0] = web;
  const request = {
    designDocument: web.id,
    runtimeDocument: 'runtime',
    tables: ['p', 'c'],
    functions: ['design-function'],
  };
  expect(planDesignConversion(input, request).issues).toContainEqual(
    expect.objectContaining({
      target: 'functions[design-function]/id',
      message: expect.stringContaining('内部IDからは推測しません'),
    }),
  );
  const plan = planDesignConversion(input, {
    ...request,
    functionIds: { 'design-function': 'explicit-runtime' },
  });
  expect(plan.issues).toEqual([]);
  expect(applyDesignConversion(input, plan).documents[1]!.functions[0]).toMatchObject({
    id: 'EXPLICIT-RUNTIME',
    type: 'XF100',
    table: 'PARENT',
  });
});

test('missing/unknown type, missing Header, unresolved table alias and missing print fonts refuse atomically with positions', () => {
  for (const change of ['type', 'header', 'table', 'font']) {
    const { input, request } = fixture('XF390');
    const design = input.documents[0]!;
    if (change === 'type') design.functions[0]!.attributes.FunctionTypeID = 'unknown';
    if (change === 'header')
      design.nativeDefinitions!.entries = design.nativeDefinitions!.entries.filter(
        (entry) => entry.kind !== 'IOTable' || entry.attributes.Position !== 'HEADER',
      );
    if (change === 'table') design.tables[0]!.attributes.Alias = 'OTHER';
    if (change === 'font') input.documents[1]!.editorSystem!.printFonts = [];
    const before = structuredClone(input);
    const plan = planDesignConversion(input, request);
    expect(
      plan.issues.some(
        (issue) => issue.target.startsWith('functions[') && issue.severity === 'error',
      ),
      change,
    ).toBe(true);
    expect(() => applyDesignConversion(input, plan)).toThrow();
    expect(input).toEqual(before);
  }
});

test('distribution-confirmed XF300 short-detail generator failure and XF000 unsafe multiline comments are visibly atomic refusals', () => {
  const { input, request } = fixture('XF300');
  input.documents[0]!.nativeDefinitions!.entries =
    input.documents[0]!.nativeDefinitions!.entries.filter(
      (entry) =>
        entry.kind !== 'IOTable' ||
        !entry.attributes.TableID?.startsWith('c') ||
        entry.attributes.TableID === 'c',
    );
  const plan = planDesignConversion(input, request);
  expect(plan.issues).toContainEqual(
    expect.objectContaining({
      target: 'functions[internal-function]/Detail',
      message: expect.stringContaining('20件未満'),
    }),
  );
  expect(() => applyDesignConversion(input, plan)).toThrow();
  const script = fixture('XF000');
  script.input.documents[0]!.functions[0]!.description = 'line one\nline two';
  expect(planDesignConversion(script.input, script.request).issues).toContainEqual(
    expect.objectContaining({ target: 'functions[internal-function]/Descriptions' }),
  );
});

test('DIM:2454–2660 existing XF390 preserves authored details and appends new tabs with update-import defaults', () => {
  const { input, request } = fixture('XF390');
  const first = applyDesignConversion(input, planDesignConversion(input, request));
  const design = first.documents[0]!;
  const table = structuredClone(design.tables[1]!);
  table.id = 'second';
  table.code = 'SECOND';
  delete table.sourceNodeId;
  table.fields.forEach((field) => {
    delete field.sourceNodeId;
  });
  design.tables.push(table);
  design.nativeDefinitions!.entries = design.nativeDefinitions!.entries.filter(
    (entry) => entry.kind !== 'IOTable' || entry.attributes.TableID !== 'c',
  );
  design.nativeDefinitions!.entries.push(
    newNativeDefinition('IOTable', 'source-function:' + design.functions[0]!.sourceNodeId, {
      ID: '3',
      TableID: 'second',
      Position: 'DETAIL',
    }),
  );
  const plan = planDesignConversion(first, { ...request, tables: [...request.tables, 'second'] });
  expect(plan.issues).toEqual([]);
  const next = applyDesignConversion(first, plan);
  expect(next.documents[1]!.functions[0]!.details[0]).toEqual(
    first.documents[1]!.functions[0]!.details[0],
  );
  expect(new Set(next.documents[1]!.functions[0]!.details.map((detail) => detail.id)).size).toBe(2);
  expect(
    plan.differences.some(
      (difference) =>
        difference.action === 'removed-retained' && difference.path.includes('/details['),
    ),
  ).toBe(true);
  expect(next.documents[1]!.functions[0]!.details[1]).toMatchObject({
    table: 'SECOND',
    headerFields: ['TENANT', 'NUMBER'],
    keyFields: ['TENANT', 'NUMBER', 'LINE'],
    columns: [{ source: 'SECOND.LINE' }],
  });
});

test('DIM:1819–1828 preserves the actual child-call projection and reports unresolved runtime dependencies', () => {
  const { input, request } = fixture('XF100');
  const design = input.documents[0]!;
  const child = structuredClone(design.functions[0]!);
  child.id = 'child';
  child.attributes.SortKey = 'CHILD_FUNCTION';
  delete child.sourceNodeId;
  design.functions.push(child);
  design.nativeDefinitions!.entries.push(
    newNativeDefinition(
      'FunctionUsedByThis',
      'source-function:' + design.functions[0]!.sourceNodeId,
      { FunctionID: 'child' },
    ),
  );
  const plan = planDesignConversion(input, request);
  expect(plan.issues).toContainEqual(
    expect.objectContaining({ target: 'functions[RUN]/DetailFunction', severity: 'warning' }),
  );
  expect(
    applyDesignConversion(input, plan).documents[1]!.functions[0]!.attributes.DetailFunction,
  ).toBe('CHILD_FUNCTION');
});

test.each(['Position', 'NameExtension', 'Descriptions'])(
  'DIM:917–939 recognizes %s roles without inferring table names',
  (attribute) => {
    const { input, request } = fixture('XF100');
    const entries = input.documents[0]!.nativeDefinitions!.entries;
    const io = entries.find((entry) => entry.kind === 'IOTable')!;
    io.attributes.Position = '';
    if (attribute === 'Position') io.attributes.Position = 'PRIMARY';
    if (attribute === 'NameExtension') io.attributes.NameExtension = 'Primary Table';
    if (attribute === 'Descriptions') io.attributes.Descriptions = '一次テーブルの説明';
    // More than one IOTable removes the native single-table fallback.
    entries.push(
      newNativeDefinition('IOTable', io.parentId, { ID: 'other', TableID: 'c', Position: 'JOIN' }),
    );
    const plan = planDesignConversion(input, request);
    expect(plan.issues).toEqual([]);
    expect(applyDesignConversion(input, plan).documents[1]!.functions[0]!.table).toBe('PARENT');
  },
);

test('DIM:1832–1860,1963–1973,2037–2051 respects native initial field/filter/phrase limits', () => {
  for (const type of ['XF100', 'XF200', 'XF290']) {
    const { input, request } = fixture(type);
    const table = input.documents[0]!.tables[0]!;
    for (let index = 0; index < 6; index++) {
      const field = structuredClone(table.fields[0]!);
      field.id = 'EXTRA_' + index;
      field.name = field.id;
      field.attributes.Alias = field.id;
      delete field.sourceNodeId;
      table.fields.push(field);
    }
    const plan = planDesignConversion(input, request);
    expect(plan.issues).toEqual([]);
    const fn = applyDesignConversion(input, plan).documents[1]!.functions[0]!;
    if (type === 'XF100') {
      expect(fn.columns).toHaveLength(5);
      expect(fn.filters).toHaveLength(3);
    }
    if (type === 'XF200') expect(fn.fields).toHaveLength(8);
    if (type === 'XF290') expect(fn.phrases).toHaveLength(6);
  }
});

test('repeat function conversion preserves authored screens/rules and refuses destructive identity changes', () => {
  const { input, request } = fixture('XF300');
  const first = applyDesignConversion(input, planDesignConversion(input, request));
  const fn = first.documents[1]!.functions[0]!;
  fn.attributes.InitialMsg = 'keep';
  fn.fields[0]!.options = 'CAPTION(Edited)';
  first.documents[0]!.functions[0]!.name = 'Changed';
  const plan = planDesignConversion(first, request);
  expect(plan.issues).toEqual([]);
  const second = applyDesignConversion(first, plan);
  const changed = second.documents[1]!.functions[0]!;
  expect(changed.name).toBe('Changed');
  expect(changed.fields[0]!.options).toBe('CAPTION(Edited)');
  expect(changed.attributes.InitialMsg).toBe('keep');
  const renamed = planDesignConversion(second, {
    ...request,
    functionIds: { 'internal-function': 'OTHER' },
  });
  expect(renamed.issues.some((issue) => issue.message.includes('実行ID変更'))).toBe(true);
  expect(() => applyDesignConversion(second, renamed)).toThrow();
});
