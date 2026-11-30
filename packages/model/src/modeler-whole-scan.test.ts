import { describe, expect, it } from 'vitest';
import { newDetail, newDocument, newField, newFunction, newTable } from './application';
import { newNativeDefinition } from './native-definitions';
import {
  nativeScanAttributes,
  modelerScanScopes,
  scanEntries,
  scanHits,
  resolveScanHit,
  previewScanReplacement,
  applyScanReplacement,
  editScanText,
  scanBookmarkOwners,
} from './modeler-whole-scan';

function design() {
  const document = newDocument('design', 'design', 'Design');
  document.kind = 'design';
  document.name = '東京 東京';
  document.system = {
    format: 1,
    description: 'İstanbul i\u0307stanbul',
    version: '',
    refFiles: '',
    docFileFormat: '',
    terms: [
      {
        id: '1',
        header: '東京',
        description: '東京',
        htmlFileName: '',
        sortKey: '',
        attributes: { Custom: 'preserve' },
      },
    ],
  };
  const table = newTable('T', '東京', 0);
  table.fields = [
    {
      ...newField('F', '東京'),
      description: '東京',
      attributes: { Default: '東京', Unknown: '東京' },
    },
  ];
  table.attributes = { SortKey: '東京', Alias: '東京', SynchFile: '東京', Unknown: '東京' };
  document.tables = [table];
  document.sourceTree = 'original 東京';
  return document;
}
const selected = (hits: ReturnType<typeof scanHits>) =>
  hits.map(({ address, start, end, matched }) => ({ address, start, end, matched }));

describe('M17 canonical scan', () => {
  it('inventories all 30 DialogScan element kinds, and declares retained-only kinds explicitly', () => {
    expect(Object.keys(nativeScanAttributes)).toEqual([
      'System',
      'Department',
      'TaskType',
      'TableType',
      'DataType',
      'FunctionType',
      'Terms',
      'MaintenanceLog',
      'SubjectArea',
      'DataflowNode',
      'DataflowLine',
      'Role',
      'Task',
      'TaskAction',
      'TaskFunctionIO',
      'Subsystem',
      'SubsystemTable',
      'Table',
      'TableField',
      'Relationship',
      'Function',
      'FunctionUsedByThis',
      'IOPanel',
      'IOPanelField',
      'IOWebPage',
      'IOWebPageField',
      'IOSpool',
      'IOSpoolField',
      'IOTable',
      'IOTableField',
    ]);
    expect(nativeScanAttributes.TaskAction).toEqual(['ExecuteIf', 'Label', 'Descriptions']);
    expect(nativeScanAttributes.Function).toContain('DocFile');
    expect(nativeScanAttributes.IOSpool).toContain('ImageText');
  });
  it('searches stable canonical paths without modifying provenance or unknown attributes', () => {
    const doc = design();
    const names = scanEntries(doc).map(
      (entry) => `${entry.address.native}:${entry.address.attribute}`,
    );
    for (const name of [
      'System:name',
      'Terms:description',
      'Table:@Alias',
      'TableField:@Default',
      'TableField:description',
    ])
      expect(names).toContain(name);
    expect(scanHits(doc, 'original')).toHaveLength(0);
    const hit = scanHits(doc, '東京').find((item) => item.address.attribute === '@Default')!;
    expect(resolveScanHit(doc, '東京', hit)).toBe(true);
    expect(resolveScanHit({ ...doc, tables: [] }, '東京', hit)).toBe(false);
    expect(resolveScanHit({ ...doc, id: 'different' }, '東京', hit)).toBe(false);
    const changed = editScanText(doc, hit.address, '京都')!;
    expect(changed.tables[0]?.fields[0]?.attributes.Unknown).toBe('東京');
    expect(changed.tables[0]?.fields[0]?.attributes.Default).toBe('京都');
    expect(changed.sourceTree).toBe(doc.sourceTree);
    expect(doc.tables[0]?.fields[0]?.attributes.Default).toBe('東京');
  });
  it('selects literal hits, validates atomically, and refuses stale, invalid or empty search', () => {
    const doc = design();
    const hits = scanHits(doc, '東京').filter((hit) => hit.address.collection === 'system');
    expect(hits).toHaveLength(2);
    const preview = previewScanReplacement(doc, '東京', '$&\\1', selected(hits.slice(1)))!;
    expect(preview.changes).toEqual([
      expect.objectContaining({ before: '東京 東京', after: '東京 $&\\1', occurrences: 1 }),
    ]);
    expect(applyScanReplacement(doc, preview, '東京', '$&\\1')?.name).toBe('東京 $&\\1');
    expect(applyScanReplacement({ ...doc, name: 'changed' }, preview, '東京', '$&\\1')).toBeNull();
    expect(applyScanReplacement(doc, preview, '東京', 'other')).toBeNull();
    expect(previewScanReplacement(doc, '', '', selected(hits))).toBeNull();
    expect(previewScanReplacement(doc, 'none', '', selected(hits))).toBeNull();
    expect(previewScanReplacement(doc, '東京', ' ', selected(hits))).toBeNull();
    expect(previewScanReplacement(doc, '東京', 'a'.repeat(241), selected(hits))).toBeNull();
    expect(doc.name).toBe('東京 東京');
  });
  it('bookmarks all projected identities, including nodes without scanned text, and refuses ambiguous or missing owners', () => {
    const doc = design();
    const table = doc.tables[0]!;
    table.keys = [
      { id: 'K1', type: 'PK', fields: ['F'] },
      { type: 'SK', fields: ['F'] },
    ];
    table.references = [
      {
        id: 'REF1',
        target: 'T',
        alias: '',
        fields: ['F'],
        targetFields: ['F'],
        displayFields: [],
        enforce: false,
        attributes: {},
      },
    ];
    const fn = newFunction('FN', table, 'XF100');
    doc.functions = [fn];
    doc.menus = [{ id: 'MENU', name: '東京', functions: ['FN'] }];
    doc.relationships = [{ id: 'R', type: 'many', from: 'T', to: 'T', attributes: {} }];
    doc.groups = [{ id: 'S', name: '東京' }];
    doc.diagrams = [
      {
        id: 'D',
        name: '東京',
        relations: [],
        attributes: {},
        nodes: [{ table: 'T', x: 0, y: 0, visible: true, instance: '', attributes: {} }],
      },
    ];
    const owners = scanBookmarkOwners(doc).map(
      ({ collection, ids }) => `${collection}:${ids.join('/')}`,
    );
    for (const owner of [
      'system:',
      'terms:1',
      'tables:T',
      'fields:T/F',
      'keys:T/K1',
      'references:T/REF1',
      'functions:FN',
      'relationships:R',
      'groups:S',
      'diagrams:D',
      'diagramNodes:D/T',
      'menus:MENU',
    ])
      expect(owners).toContain(owner);
    expect(owners).not.toContain('keys:T/undefined');
    const renamed = editScanText(
      doc,
      scanEntries(doc).find(
        ({ address }) => address.collection === 'tables' && address.attribute === 'name',
      )!.address,
      '京都',
    )!;
    expect(
      scanBookmarkOwners(renamed).map(({ collection, ids }) => `${collection}:${ids.join('/')}`),
    ).toContain('keys:T/K1');
    expect(
      scanBookmarkOwners({ ...renamed, tables: [] }).some(
        ({ collection }) => collection === 'keys',
      ),
    ).toBe(false);
    expect(
      scanBookmarkOwners({ ...doc, tables: [...doc.tables, doc.tables[0]!] }).some(
        ({ collection }) => collection === 'keys',
      ),
    ).toBe(false);
  });
  it('indexes and replaces every currently projected native owner/attribute class while preserving references and source', () => {
    const doc = design();
    const table = doc.tables[0]!;
    doc.maintenanceLogs = [
      {
        id: 'm',
        sortKey: 'TOK',
        headder: 'TOK',
        description: 'TOK',
        attributes: { ID: 'native-7', Keep: 'TOK' },
      },
    ];
    doc.domains!.entries = [
      {
        id: 'D',
        name: 'TOK',
        type: 'VARCHAR',
        size: 10,
        scale: 0,
        sqlExpression: 'TOK',
        attributes: { SortKey: 'TOK', Descriptions: 'TOK', Keep: 'TOK' },
      },
    ];
    doc.diagrams = [
      {
        id: 'DG',
        name: 'TOK',
        relations: [],
        attributes: { Descriptions: 'TOK', DatamodelDescriptions: 'TOK', Keep: 'TOK' },
        nodes: [
          { table: 'T', x: 0, y: 0, visible: true, instance: 'TOK', attributes: { Keep: 'TOK' } },
        ],
      },
    ];
    doc.groups = [{ id: 'G', name: 'TOK' }];
    doc.relationships = [
      {
        id: 'R',
        type: 'REFFER',
        from: 'T',
        to: 'T',
        attributes: { ExistWhen1: 'TOK', ExistWhen2: 'TOK', Keep: 'TOK' },
      },
    ];
    const fn = newFunction('FN', table, 'XF100');
    fn.name = 'TOK';
    fn.description = 'TOK';
    fn.attributes = {
      SortKey: 'TOK',
      Summary: 'TOK',
      Parameters: 'TOK',
      Return: 'TOK',
      DocFile: 'TOK',
      Keep: 'TOK',
    };
    fn.details = [
      {
        ...newDetail('DT', table, table),
        name: 'TOK',
        attributes: { Descriptions: 'TOK', Keep: 'TOK' },
      },
    ];
    fn.scripts = [
      {
        id: 'FS',
        name: 'TOK',
        event: 'TOK',
        phase: 'TOK',
        text: 'TOK',
        attributes: { Keep: 'TOK' },
      },
    ];
    doc.functions = [fn];
    table.scripts = [
      {
        id: 'TS',
        name: 'TOK',
        event: 'TOK',
        phase: 'TOK',
        text: 'TOK',
        attributes: { Keep: 'TOK' },
      },
    ];
    doc.scripts = [
      {
        id: 'S',
        name: 'TOK',
        event: 'TOK',
        phase: 'TOK',
        text: 'TOK',
        attributes: { Keep: 'TOK' },
      },
    ];
    const expected = [
      'MaintenanceLog:headder',
      'DataType:@SortKey',
      'DataType:@Descriptions',
      'DataType:sqlExpression',
      'Subsystem:@Descriptions',
      'Subsystem:@DatamodelDescriptions',
      'SubsystemTable:instance',
      'Table:@SortKey',
      'TableField:@Default',
      'Relationship:@ExistWhen1',
      'Relationship:@ExistWhen2',
      'Function:@Summary',
      'Function:@Parameters',
      'Function:@Return',
      'Function:@DocFile',
      'WebDetail:@Descriptions',
      'WebGroup:name',
      'WebScript:text',
    ];
    const entries = scanEntries(doc);
    const names = entries.map(({ address }) => `${address.native}:${address.attribute}`);
    for (const name of expected) expect(names).toContain(name);
    expect(new Set(modelerScanScopes).size).toBe(modelerScanScopes.length);
    for (const entry of entries) expect(modelerScanScopes).toContain(entry.address.native);
    expect(scanHits(doc, 'TOK', false, [])).toHaveLength(0);
    expect(
      scanHits(doc, 'TOK', false, ['WebGroup']).map(({ address }) => address.collection),
    ).toEqual(['groups']);
    const detailHits = scanHits(doc, 'TOK', false, ['WebDetail']);
    expect(detailHits).toHaveLength(2);
    expect(detailHits.every(({ address }) => address.collection === 'details')).toBe(true);
    const selectedHits = scanHits(doc, 'TOK').filter(({ address }) => address.native !== 'System');
    const preview = previewScanReplacement(doc, 'TOK', 'NEXT', selected(selectedHits))!;
    const result = applyScanReplacement(doc, preview, 'TOK', 'NEXT')!;
    expect(preview.changes.length).toBeGreaterThan(expected.length);
    expect(result.domains!.entries[0]!.attributes.Keep).toBe('TOK');
    expect(result.relationships[0]!.attributes.Keep).toBe('TOK');
    expect(result.maintenanceLogs![0]!.attributes.ID).toBe('native-7');
    expect(result.functions[0]!.id).toBe('FN');
    expect(result.functions[0]!.table).toBe('T');
    expect(result.relationships[0]!.from).toBe('T');
    expect(result.tables[0]!.fields[0]!.id).toBe('F');
    expect(result.sourceTree).toBe(doc.sourceTree);
    expect(result.functions[0]!.attributes.DocFile).toBe('NEXT');
    expect(result.diagrams[0]!.nodes[0]!.instance).toBe('NEXT');
  });
  it('opens absent descriptor text for manual editing without exposing structural or unknown XML', () => {
    const doc = newDocument('design', 'D', 'Design');
    const area = newNativeDefinition('SubjectArea', '$system', { ID: '1', Name: 'Workflow' });
    const process = newNativeDefinition('DataflowNode', area.id, {
      ID: '2',
      Type: 'Process',
      TaskID: '4',
      Name: 'Mapped automatically',
    });
    doc.nativeDefinitions!.entries = [area, process];
    const fields = scanEntries(doc).filter(({ address }) => address.ids[0] === process.id);
    expect(fields.map(({ address, text }) => [address.attribute, text])).toEqual([
      ['@Descriptions', ''],
    ]);
    const address = fields[0]!.address;
    expect(editScanText(doc, { ...address, attribute: '@TaskID' }, '5')).toBeNull();
    expect(editScanText(doc, { ...address, attribute: '@Unknown' }, '5')).toBeNull();
    const updated = editScanText(doc, address, 'Action note')!;
    expect(scanHits(updated, 'Action note')[0]!.address).toEqual(address);
    expect(updated.nativeDefinitions!.entries[1]!.attributes).toMatchObject({
      TaskID: '4',
      Name: 'Mapped automatically',
      Descriptions: 'Action note',
    });
  });
  it('refuses forged identity/reference addresses, tampered preview and duplicate-ID owners', () => {
    const doc = design();
    const hit = scanHits(doc, '東京').find(({ address }) => address.collection === 'fields')!;
    expect(editScanText(doc, { ...hit.address, attribute: 'id' }, 'MOVED')).toBeNull();
    expect(editScanText(doc, { ...hit.address, attribute: '@Unknown' }, 'CHANGED')).toBeNull();
    const preview = previewScanReplacement(doc, '東京', '大阪', selected([hit]))!;
    expect(
      applyScanReplacement(
        doc,
        { ...preview, changes: [{ ...preview.changes[0]!, after: 'TAMPER' }] },
        '東京',
        '大阪',
      ),
    ).toBeNull();
    expect(
      previewScanReplacement(
        { ...doc, tables: [...doc.tables, doc.tables[0]!] },
        '東京',
        '大阪',
        selected([hit]),
      ),
    ).toBeNull();
  });
  it('preserves original UTF-16 positions for expanding casefold; case-sensitive, contextual sigma and no-match work', () => {
    const doc = design();
    const hits = scanHits(doc, 'i\u0307');
    expect(
      hits
        .filter(
          (hit) => hit.address.attribute === 'description' && hit.address.collection === 'system',
        )
        .map(({ start, end }) => [start, end]),
    ).toEqual([
      [0, 1],
      [9, 11],
    ]);
    expect(
      scanHits(doc, 'i\u0307', true)
        .filter((hit) => hit.address.collection === 'system')
        .map((hit) => hit.start),
    ).toEqual([9]);
    const preview = previewScanReplacement(
      doc,
      'i\u0307',
      'X',
      selected(hits.filter((hit) => hit.address.collection === 'system')),
    )!;
    expect(applyScanReplacement(doc, preview, 'i\u0307', 'X')?.system?.description).toBe(
      'Xstanbul Xstanbul',
    );
    expect(scanHits(doc, 'none')).toEqual([]);
    doc.system!.description = 'ΟΣ ος ΟΣ';
    expect(
      scanHits(doc, 'ος').filter(({ address }) => address.collection === 'system'),
    ).toHaveLength(3);
    expect(
      scanHits(doc, 'ος', true).filter(({ address }) => address.collection === 'system'),
    ).toHaveLength(1);
  });
});
