import { expect, test } from 'vitest';
import {
  changeClassification,
  copyDesignFunction,
  deleteDesignFunction,
  designDocumentUrl,
  designDocumentEntries,
  designFunctionValues,
  modelDocumentSchema,
  nativeDefinitionsOf,
  newDocument,
  saveDesignFunction,
} from '@xtea/model';
import { importLegacyFiles, applicationFromLegacy, exportNativeDefinitionsXml } from './index';

function imported(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'functions',
    files: [
      {
        name: 'functions.xead',
        base64: Buffer.from(xml).toString('base64'),
      },
    ],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
const fixture = `<System Name="model"><FunctionType ID="A" Name="Application"/>
  <Function ID="F" Name="First" FunctionTypeID="A" DocFile="&lt;CURRENT&gt;/docs/first.pdf" Descriptions="old" Custom="keep">
  <IOPanel ID="P" Name="Panel"><IOPanelField Name="Field" Label="hi"/></IOPanel>
  <FunctionUsedByThis FunctionID="G" LaunchEvent="click"/></Function>
  <Function ID="G" Name="Second" FunctionTypeID="orphan"/>
  <Task ID="T"><TaskAction Label="do"><TaskFunctionIO FunctionID="F" IOID="P"/></TaskAction></Task></System>`;

test('native function edits, classification rename, copy with descendants, refs and export/reimport', () => {
  const original = imported(fixture);
  expect(original.functions).toHaveLength(2);
  expect(() => deleteDesignFunction(original, 0)).toThrow(/参照/);
  expect(() =>
    saveDesignFunction(original, { ...designFunctionValues(original.functions[0]!), ID: 'Q' }, 0),
  ).toThrow(/参照/);
  let doc = saveDesignFunction(
    original,
    {
      ...designFunctionValues(original.functions[0]!),
      Name: 'Updated',
      Descriptions: 'updated text',
      DocFile: 'https://example.org/file.pdf',
    },
    0,
  );
  doc = changeClassification(
    doc,
    'FunctionType',
    { ID: 'B', Name: 'New', SortKey: '', Descriptions: '' },
    nativeDefinitionsOf(doc).entries.find((e) => e.kind === 'FunctionType')!.id,
  );
  expect(designFunctionValues(doc.functions[0]!).FunctionTypeID).toBe('B');
  doc = copyDesignFunction(doc, 0, 'COPY');
  expect(doc.functions[2]?.sourceNodeId).not.toBe(doc.functions[0]?.sourceNodeId);
  expect(nativeDefinitionsOf(doc).entries.filter((e) => e.kind === 'IOPanel')).toHaveLength(2);
  expect(nativeDefinitionsOf(doc).entries.filter((e) => e.kind === 'IOPanelField')).toHaveLength(2);
  expect(() => deleteDesignFunction(doc, 2)).not.toThrow();
  const reload = imported(exportNativeDefinitionsXml(modelDocumentSchema.parse(doc)));
  expect(reload.functions.map((fn) => fn.id)).toEqual(['F', 'G', 'COPY']);
  expect(reload.functions[0]).toMatchObject({
    name: 'Updated',
    description: 'updated text',
    attributes: { Custom: 'keep', DocFile: 'https://example.org/file.pdf', FunctionTypeID: 'B' },
  });
  expect(reload.functions[2]?.attributes.DocFile).toBe('https://example.org/file.pdf');
  expect(reload.functions[2]?.attributes.Custom).toBe('keep');
  expect(reload.sourceTree).toContain('LaunchEvent');
  const withoutCopy = deleteDesignFunction(doc, 2);
  expect(imported(exportNativeDefinitionsXml(withoutCopy)).functions.map((fn) => fn.id)).toEqual([
    'F',
    'G',
  ]);
});

test('browser-created design remains usable without tables/execution; safe links, invalid/cancel, references', () => {
  let doc = newDocument('design', 'new', 'new');
  const values = {
    ID: 'DESIGN',
    Name: 'Design',
    FunctionTypeID: 'missing',
    Descriptions: 'Design-only',
    DocFile: '<CURRENT>/docs/file.pdf',
  };
  expect(() => saveDesignFunction(doc, { ...values, ID: 'bad id' })).toThrow(/ID/);
  expect(doc.functions).toHaveLength(0);
  doc = saveDesignFunction(doc, values);
  expect(doc.functions[0]).toMatchObject({
    type: '',
    table: '',
    group: '',
    attributes: { FunctionTypeID: 'missing' },
  });
  expect(() => saveDesignFunction(doc, { ...values, ID: 'DESIGN' })).toThrow(/同じID/);
  expect(() => saveDesignFunction(doc, { ...values, Name: '\u0000' }, 0)).toThrow(/文字/);
  doc = copyDesignFunction(doc, 0, 'DESIGN2');
  expect(imported(exportNativeDefinitionsXml(doc)).functions.map((fn) => fn.id)).toEqual([
    'DESIGN',
    'DESIGN2',
  ]);
  expect(designDocumentUrl('https://example.org/file.pdf')).toBe('https://example.org/file.pdf');
  for (const url of [
    'javascript:alert(1)',
    'file:///etc/passwd',
    '<CURRENT>/a',
    '../a',
    'https://user:pass@example.org/file',
    'data:text/html,hello',
  ])
    expect(designDocumentUrl(url)).toBeUndefined();
  doc = deleteDesignFunction(doc, 0);
  expect(doc.functions.map((fn) => fn.id)).toEqual(['DESIGN2']);
});

test('unreferenced imported rename and removal export; browser-defined nested IO copy stays complete', () => {
  let doc = imported(
    '<System Name="x"><Function ID="ONE" Name="One" DocFile="doc.pdf"/><Function ID="TWO" Name="Two"/></System>',
  );
  doc = saveDesignFunction(doc, { ...designFunctionValues(doc.functions[0]!), ID: 'RENAMED' }, 0);
  expect(imported(exportNativeDefinitionsXml(doc)).functions.map((fn) => fn.id)).toEqual([
    'RENAMED',
    'TWO',
  ]);
  doc = deleteDesignFunction(doc, 1);
  expect(imported(exportNativeDefinitionsXml(doc)).functions.map((fn) => fn.id)).toEqual([
    'RENAMED',
  ]);
  let web = saveDesignFunction(newDocument('design', 'web', 'web'), {
    ID: 'F',
    Name: 'Function',
    FunctionTypeID: '',
    Descriptions: '',
    DocFile: '',
  });
  web = {
    ...web,
    nativeDefinitions: {
      format: 1,
      entries: [
        { id: 'panel', kind: 'IOPanel', parentId: 'function:F', attributes: { ID: 'P' } },
        { id: 'field', kind: 'IOPanelField', parentId: 'panel', attributes: { Name: 'X' } },
      ],
    },
  };
  web = copyDesignFunction(web, 0, 'F_COPY');
  expect(nativeDefinitionsOf(web).entries).toHaveLength(4);
  const roundtrip = imported(exportNativeDefinitionsXml(web));
  expect(roundtrip.functions.map((fn) => fn.id)).toEqual(['F', 'F_COPY']);
  expect(
    nativeDefinitionsOf(roundtrip).entries.filter((entry) => entry.kind === 'IOPanelField'),
  ).toHaveLength(2);
});

test('pre-provenance persisted Function resolves by unique owner without dropping unknown children', () => {
  const original = imported(
    '<System Name="x"><Function ID="OLD" Name="Old" Unknown="keep"><IOPanel ID="P" Name="Panel"/><Future Value="child"/></Function></System>',
  );
  const { designFunctionIdentityVersion: _oldVersion, ...preMigration } = original;
  const oldSave = {
    ...preMigration,
    functions: original.functions.map(({ sourceNodeId: _ignored, ...fn }) => fn),
  };
  const xml = exportNativeDefinitionsXml(oldSave);
  expect(xml).toContain('Unknown="keep"');
  expect(xml).toContain('Future Value="child"');
  expect(
    nativeDefinitionsOf(imported(xml)).entries.filter((entry) => entry.kind === 'IOPanel'),
  ).toHaveLength(1);
  const edited = saveDesignFunction(
    oldSave,
    { ...designFunctionValues(oldSave.functions[0]!), Name: 'Edited' },
    0,
  );
  expect(edited.functions[0]?.sourceNodeId).toBe(original.functions[0]?.sourceNodeId);
  expect(exportNativeDefinitionsXml(copyDesignFunction(edited, 0, 'COPY'))).toContain(
    'Future Value="child"',
  );
  const ambiguous = imported(
    '<System Name="x"><Function ID="DUP" Name="One"/><Function ID="DUP" Name="Two"/></System>',
  );
  const { designFunctionIdentityVersion: _ambiguousVersion, ...preMigrationAmbiguous } = ambiguous;
  const missing = {
    ...preMigrationAmbiguous,
    functions: ambiguous.functions.map(({ sourceNodeId: _ignored, ...fn }) => fn),
  };
  expect(() => exportNativeDefinitionsXml(missing)).toThrow(/曖昧/);
  expect(() => deleteDesignFunction(missing, 0)).toThrow(/曖昧/);
});

test('renamed native owner and new Web owner can reuse its former ID across save/reload/export', () => {
  let doc = imported(
    '<System Name="x"><Function ID="F" Name="Old" Custom="native"><Future Value="old"/></Function></System>',
  );
  doc = saveDesignFunction(doc, { ...designFunctionValues(doc.functions[0]!), ID: 'G' }, 0);
  doc = saveDesignFunction(doc, {
    ID: 'F',
    Name: 'New',
    FunctionTypeID: '',
    Descriptions: 'web',
    DocFile: '',
  });
  // Persist through the same JSON schema as a saved application before further actions.
  doc = modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc)));
  expect(doc.functions[1]?.sourceNodeId).toBeUndefined();
  doc = {
    ...doc,
    nativeDefinitions: {
      format: 1,
      entries: [
        ...nativeDefinitionsOf(doc).entries,
        { id: 'web-panel', kind: 'IOPanel', parentId: 'function:F', attributes: { ID: 'WEB' } },
      ],
    },
  };
  doc = saveDesignFunction(doc, { ...designFunctionValues(doc.functions[1]!), Name: 'Edited' }, 1);
  doc = copyDesignFunction(doc, 1, 'COPY');
  doc = deleteDesignFunction(doc, 2);
  const xml = exportNativeDefinitionsXml(
    modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc))),
  );
  const reload = imported(xml);
  expect(reload.functions.map((fn) => fn.id)).toEqual(['G', 'F']);
  expect(reload.functions[0]?.attributes.Custom).toBe('native');
  expect(reload.functions[1]?.attributes.Custom).toBeUndefined();
  expect(reload.functions[1]?.name).toBe('Edited');
  expect(
    nativeDefinitionsOf(reload).entries.filter((entry) => entry.kind === 'IOPanel'),
  ).toHaveLength(1);
  expect(xml.match(/Future Value="old"/g) ?? []).toHaveLength(1);
  expect(
    imported(exportNativeDefinitionsXml(deleteDesignFunction(doc, 1))).functions.map((fn) => fn.id),
  ).toEqual(['G']);
});

test('deleted native owner cannot resurrect unknown attributes or children on a new owner with its ID', () => {
  let doc = imported(
    '<System Name="x"><Function ID="F" Name="Old" Custom="old"><Future Value="old"/></Function></System>',
  );
  doc = deleteDesignFunction(doc, 0);
  doc = saveDesignFunction(doc, {
    ID: 'F',
    Name: 'New',
    FunctionTypeID: '',
    Descriptions: '',
    DocFile: '',
  });
  doc = modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc)));
  const xml = exportNativeDefinitionsXml(doc);
  expect(xml).not.toContain('Custom="old"');
  expect(xml).not.toContain('Future Value="old"');
  const reload = imported(xml);
  expect(reload.functions.map((fn) => fn.name)).toEqual(['New']);
  expect(reload.functions[0]?.attributes.Custom).toBeUndefined();
});

test('browser Function rename reanchors native IO graph; copy and delete remain exportable', () => {
  let doc = saveDesignFunction(newDocument('design', 'web', 'web'), {
    ID: 'F',
    Name: 'Fn',
    FunctionTypeID: '',
    Descriptions: '',
    DocFile: '',
  });
  doc = {
    ...doc,
    nativeDefinitions: {
      format: 1,
      entries: [
        { id: 'panel', kind: 'IOPanel', parentId: 'function:F', attributes: { ID: 'P' } },
        { id: 'field', kind: 'IOPanelField', parentId: 'panel', attributes: { Name: 'X' } },
      ],
    },
  };
  doc = saveDesignFunction(doc, { ...designFunctionValues(doc.functions[0]!), ID: 'G' }, 0);
  expect(nativeDefinitionsOf(doc).entries[0]?.parentId).toBe('function:G');
  let reload = imported(exportNativeDefinitionsXml(doc));
  expect(reload.functions.map((fn) => fn.id)).toEqual(['G']);
  expect(nativeDefinitionsOf(reload).entries.map((entry) => entry.kind)).toEqual([
    'IOPanel',
    'IOPanelField',
  ]);
  doc = copyDesignFunction(doc, 0, 'COPY');
  reload = imported(exportNativeDefinitionsXml(doc));
  expect(
    nativeDefinitionsOf(reload).entries.filter((entry) => entry.kind === 'IOPanelField'),
  ).toHaveLength(2);
  doc = deleteDesignFunction(doc, 0);
  expect(imported(exportNativeDefinitionsXml(doc)).functions.map((fn) => fn.id)).toEqual(['COPY']);
});

test('copy imported Function after browser additions copies both source-backed and new nested children', () => {
  let doc = imported(fixture);
  const parent = `source-function:${doc.functions[0]!.sourceNodeId}`;
  const panel = nativeDefinitionsOf(doc).entries.find((entry) => entry.kind === 'IOPanel')!;
  doc = {
    ...doc,
    nativeDefinitions: {
      format: 1,
      entries: [
        ...nativeDefinitionsOf(doc).entries,
        { id: 'extraPanel', kind: 'IOPanel', parentId: parent, attributes: { ID: 'WEB' } },
        {
          id: 'extraField',
          kind: 'IOPanelField',
          parentId: panel.id,
          attributes: { Name: 'Added' },
        },
        {
          id: 'extraCall',
          kind: 'FunctionUsedByThis',
          parentId: parent,
          attributes: { FunctionID: 'G' },
        },
      ],
    },
  };
  const copied = copyDesignFunction(doc, 0, 'COPY');
  const entries = nativeDefinitionsOf(copied).entries;
  expect(entries.filter((entry) => entry.kind === 'IOPanel')).toHaveLength(4);
  expect(entries.filter((entry) => entry.kind === 'IOPanelField')).toHaveLength(4);
  expect(entries.filter((entry) => entry.kind === 'FunctionUsedByThis')).toHaveLength(4);
  const reload = imported(exportNativeDefinitionsXml(copied));
  const copiedParent = `source-function:${reload.functions.find((fn) => fn.id === 'COPY')!.sourceNodeId}`;
  expect(
    nativeDefinitionsOf(reload)
      .entries.filter((entry) => entry.parentId === copiedParent)
      .map((entry) => entry.kind),
  ).toEqual(expect.arrayContaining(['IOPanel', 'FunctionUsedByThis']));
  expect(
    nativeDefinitionsOf(reload).entries.filter((entry) => entry.kind === 'IOPanelField'),
  ).toHaveLength(4);
});

test('semicolon-separated documents validate independently; native multiline descriptions decode and re-encode', () => {
  const paths =
    'https://example.org/a; javascript:alert(1); <CURRENT>/guide.pdf;https://example.org/b';
  const entries = designDocumentEntries(paths);
  expect(entries.map((entry) => entry.url)).toEqual([
    'https://example.org/a',
    undefined,
    undefined,
    'https://example.org/b',
  ]);
  expect(designDocumentUrl(paths)).toBeUndefined();
  const original = imported(
    '<System Name="x"><Function ID="F" Name="Fn" Descriptions="一行目#EOL#二行目"/></System>',
  );
  expect(original.functions[0]?.description).toBe('一行目\n二行目');
  expect(designFunctionValues(original.functions[0]!).Descriptions).toBe('一行目\n二行目');
  expect(exportNativeDefinitionsXml(original)).toContain('Descriptions="一行目#EOL#二行目"');
  const changed = saveDesignFunction(
    original,
    { ...designFunctionValues(original.functions[0]!), Descriptions: '変更\n\n最終行' },
    0,
  );
  const exported = exportNativeDefinitionsXml(changed);
  expect(exported).toContain('Descriptions="変更#EOL##EOL#最終行"');
  expect(imported(exported).functions[0]?.description).toBe('変更\n\n最終行');
});
