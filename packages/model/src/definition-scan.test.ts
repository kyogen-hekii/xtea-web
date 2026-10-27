import { describe, expect, it } from 'vitest';
import { newDocument, newFunction } from './application';
import { moveMenuEntry } from './menu';
import {
  applyDefinitionScan,
  definitionScanEntries,
  editDefinitionScanEntry,
  previewDefinitionScan,
  resolveScanHit,
  scanDefinitions,
  scanFieldDefinitions,
} from './definition-scan';

function fixture() {
  const doc = newDocument('runtime', 'doc', 'runtime');
  doc.name = 'İstanbul';
  doc.tables = [
    {
      id: 'T',
      name: '東京.*',
      code: '',
      group: 'G',
      description: '',
      fields: [
        {
          id: 'F',
          name: '東京 field',
          type: 'VARCHAR',
          size: 40,
          scale: 0,
          nullable: true,
          virtual: false,
          description: '',
          attributes: { Name: '東京 field', ColumnName: 'TOKYO' },
        },
      ],
      keys: [{ type: 'PK', fields: ['F'] }],
      references: [],
      scripts: [],
      position: { x: 0, y: 0 },
      attributes: {},
    },
  ];
  doc.groups = [{ id: 'G', name: '東京' }];
  doc.menus = [
    {
      id: 'M',
      name: '東京',
      functions: [],
      attributes: { CrossCheckersToBeLoaded: 'T' },
      options: [{ functionId: '', optionName: '東京', attributes: { OptionName: '東京' } }],
    },
  ];
  return doc;
}
describe('native Editor draft scan', () => {
  it('S08 scan edits the canonical ActiveWhere without changing opaque RangeKey or provenance', () => {
    const doc = fixture();
    doc.tables[0]!.attributes = { ActiveWhere: "STATE = 'old'", RangeKey: ';', Future: 'keep' };
    doc.sourceTree = '{"original":"unchanged"}';
    const hit = definitionScanEntries(doc).find(
      (entry) => entry.owner === 'table:T' && entry.attribute === 'ActiveWhere',
    )!;
    const edited = editDefinitionScanEntry(doc, hit, "STATE = 'new'")!;
    expect(edited.tables[0]!.attributes).toEqual({
      ActiveWhere: "STATE = 'new'",
      RangeKey: ';',
      Future: 'keep',
    });
    expect(edited.sourceTree).toBe(doc.sourceTree);
    expect(scanDefinitions(edited, 'new', 'table')).toEqual([
      expect.objectContaining({ owner: 'table:T', attribute: 'ActiveWhere' }),
    ]);
    const updatedHit = definitionScanEntries(edited).find(
      (entry) => entry.owner === 'table:T' && entry.attribute === 'ActiveWhere',
    )!;
    expect(editDefinitionScanEntry(edited, updatedHit, '\u0000')).toBeNull();
  });
  it('literal scope/case and Unicode source offsets, no immutable IDs or sourceTree', () => {
    const doc = fixture();
    doc.sourceTree = '東京';
    expect(scanDefinitions(doc, '.*').map((h) => h.owner)).toEqual(['table:T']);
    expect(scanDefinitions(doc, 'i', 'system')[0]).toMatchObject({ start: 0, end: 1 });
    expect(scanDefinitions(doc, 'istanbul', 'system', true)).toEqual([]);
    expect(
      definitionScanEntries(doc).every(
        (e) => !e.path.includes('sourceTree') && e.attribute !== 'ID',
      ),
    ).toBe(true);
  });
  it('previews literal replacements atomically and preserves provenance', () => {
    const doc = fixture();
    doc.sourceTree = '東京';
    const p = previewDefinitionScan(doc, '東京', '京', 'all');
    expect(p.changes.length).toBeGreaterThan(3);
    const next = applyDefinitionScan(doc, p)!;
    expect(next.sourceTree).toBe('東京');
    expect(next.menus[0]!.options![0]!.attributes!.OptionName).toBe('京');
    expect(next.tables[0]!.fields[0]!.attributes.Name).toBe('京 field');
    expect(doc.menus[0]!.name).toBe('東京');
    expect(applyDefinitionScan({ ...doc, name: 'modified' }, p)).toBeNull();
    expect(applyDefinitionScan(doc, previewDefinitionScan(doc, 'not here', 'X'))).toBeNull();
    const checker = definitionScanEntries(next).find(
      (row) => row.owner === 'menu:M' && row.attribute === 'CrossCheckersToBeLoaded',
    )!;
    expect(
      editDefinitionScanEntry(next, checker, 'T;OTHER')?.menus[0]!.attributes
        ?.CrossCheckersToBeLoaded,
    ).toBe('T;OTHER');
    const selected = previewDefinitionScan(doc, '東京', '京');
    selected.selectedPaths = [JSON.stringify(selected.changes[0]!.path)];
    selected.changes = selected.changes.slice(0, 1);
    expect(applyDefinitionScan(doc, selected)).not.toBeNull();
    selected.changes[0]!.after = 'tampered';
    expect(applyDefinitionScan(doc, selected)).toBeNull();
    expect(
      applyDefinitionScan(doc, previewDefinitionScan(doc, '東京', 'x'.repeat(241))),
    ).toBeNull();
  });
  it('keeps authored duplicate and empty option scan owners distinct across slot changes', () => {
    const doc = fixture();
    const options = doc.menus[0]!.options!;
    options[0] = { ...options[0]!, identity: '13304fd4-4d6e-4d6b-b724-7a90b8510cf9' };
    options.push({
      identity: 'bd042850-9522-4c9d-987f-bb92a8056501',
      functionId: '',
      optionName: '東京',
    });
    const owners = definitionScanEntries(doc)
      .filter((entry) => entry.attribute === 'OptionName')
      .map((entry) => entry.owner);
    expect(new Set(owners).size).toBe(2);
    options[0]!.index = '99';
    options.reverse();
    expect(
      definitionScanEntries(doc)
        .filter((entry) => entry.attribute === 'OptionName')
        .map((entry) => entry.owner),
    ).toEqual(owners.reverse());
  });
  it('rejects moved menu matches, synchronizes screen option captions and fails closed for invalid syntax', () => {
    const doc = fixture();
    doc.menus[0]!.options!.push({ functionId: 'other', optionName: 'other' });
    doc.menus[0]!.options![0]!.functionId = 'target';
    const hit = scanDefinitions(doc, '東京メニュー', 'menu')[0];
    // The option hit remains addressed by its FunctionID when native Index slots move.
    doc.menus[0]!.options![0]!.optionName = '東京メニュー';
    const movedHit = scanDefinitions(doc, '東京メニュー', 'menu')[0]!;
    const moved = { ...doc, menus: [moveMenuEntry(doc.menus[0]!, 0, 1)] };
    expect(resolveScanHit(moved, movedHit)).toBe(false);
    expect(
      definitionScanEntries(moved).some(
        (entry) => entry.owner === `menu:M/option:web:${moved.menus[0]!.options![1]!.identity}`,
      ),
    ).toBe(true);
    expect(hit).toBeUndefined();
    const fn = newFunction('FN', doc.tables[0]!, 'XF100');
    fn.columns = [{ source: 'T.F', caption: '東京', options: 'CAPTION(東京)', visible: true }];
    doc.functions = [fn];
    const caption = definitionScanEntries(doc).find(
      (entry) =>
        entry.owner === 'function:FN/columns:T.F' && entry.attribute === 'FieldOptions_CAPTION',
    )!;
    const edited = editDefinitionScanEntry(doc, caption, '大阪')!;
    expect(edited.functions[0]!.columns[0]).toMatchObject({
      caption: '大阪',
      options: 'CAPTION(大阪)',
    });
    const options = definitionScanEntries(edited).find(
      (entry) => entry.owner === caption.owner && entry.attribute === 'FieldOptions',
    )!;
    expect(
      editDefinitionScanEntry(edited, options, 'CAPTION(京都)')!.functions[0]!.columns[0]!.caption,
    ).toBe('京都');
    expect(editDefinitionScanEntry(edited, options, 'CAPTION(unfinished')).toBeNull();
    fn.scripts = [
      {
        id: 's',
        name: 'old',
        event: 'BC',
        phase: 'BR()',
        text: '東京\nrule',
        attributes: { Text: '東京#EOL#rule', Name: 'old' },
      },
    ];
    fn.buttons = [
      { caption: '東京', action: 'CALL()', attributes: { Caption: '東京', Future: 'kept' } },
    ];
    const script = definitionScanEntries(doc).find(
      (entry) => entry.owner === 'function:FN/script:s' && entry.attribute === 'text',
    )!;
    expect(
      editDefinitionScanEntry(doc, script, '大阪\nrule')!.functions[0]!.scripts[0]!.attributes.Text,
    ).toBe('大阪#EOL#rule');
    const button = definitionScanEntries(doc).find(
      (entry) => entry.attribute === 'caption' && entry.owner.startsWith('function:FN/button:'),
    )!;
    expect(
      editDefinitionScanEntry(doc, button, '大阪')!.functions[0]!.buttons[0]!.attributes,
    ).toMatchObject({ Caption: '大阪', Future: 'kept' });
  });
  it('rejects stale/reordered hits and supports direct edit and field patterns', () => {
    const doc = fixture();
    const hit = scanDefinitions(doc, '東京', 'table')[0]!;
    expect(resolveScanHit(doc, hit)).toBe(true);
    expect(resolveScanHit({ ...doc, tables: [] }, hit)).toBe(false);
    const entry = definitionScanEntries(doc).find(
      (e) => e.owner === 'table:T/field:F' && e.attribute === 'Name',
    )!;
    expect(editDefinitionScanEntry(doc, entry, 'renamed')!.tables[0]!.fields[0]!.name).toBe(
      'renamed',
    );
    expect(editDefinitionScanEntry({ ...doc, tables: [] }, entry, 'renamed')).toBeNull();
    expect(scanFieldDefinitions(doc, '*f', '').map((row) => row.fieldId)).toEqual(['F']);
    expect(scanFieldDefinitions(doc, '', '*field').map((row) => row.tableId)).toEqual(['T']);
  });
});
