import { describe, expect, it } from 'vitest';
import { newDetail, newDocument, newField, newFunction, newTable } from './application';
import {
  applyDefinitionScan,
  definitionScanEntries,
  editDefinitionScanEntry,
  previewDefinitionScan,
} from './definition-scan';

function nested() {
  const doc = newDocument('runtime', 'doc', 'editor');
  const table = newTable('T', 'Table');
  table.fields = [
    newField('F', 'Field'),
    { ...newField('SECOND', 'Second'), attributes: { TypeOptions: 'VIRTUAL' }, virtual: true },
  ];
  table.keys = [{ type: 'PK', fields: ['F'] }];
  doc.tables = [table];
  const fn = newFunction('PARENT', table, 'XF300');
  const detail = newDetail('DETAIL', table, table);
  detail.columns = [
    { source: 'T.F', caption: '東京', options: 'CAPTION(東京),HIDDEN', visible: false },
  ];
  detail.filters = [
    { source: 'T.F', caption: '東京', options: 'CAPTION(東京),HIDDEN', visible: false },
  ];
  detail.buttons = [
    {
      caption: '東京',
      action: 'CALL(CHILD)',
      attributes: { Caption: '東京', Action: 'CALL(CHILD)', Future: 'kept' },
    },
  ];
  fn.details = [detail];
  fn.name = 'CHILD parent';
  doc.functions = [fn, newFunction('CHILD', table, 'XF000')];
  return doc;
}
const find = (doc: ReturnType<typeof nested>, end: (string | number)[], attribute?: string) =>
  definitionScanEntries(doc).find(
    (entry) =>
      JSON.stringify(entry.path.slice(-end.length)) === JSON.stringify(end) &&
      (!attribute || entry.attribute === attribute),
  )!;
function selected(
  doc: ReturnType<typeof nested>,
  query: string,
  replacement: string,
  path: (string | number)[],
) {
  const preview = previewDefinitionScan(doc, query, replacement);
  preview.selectedPaths = [JSON.stringify(path)];
  preview.changes = preview.changes.filter(
    (change) => JSON.stringify(change.path) === JSON.stringify(path),
  );
  expect(preview.changes).toHaveLength(1);
  return applyDefinitionScan(doc, preview)!;
}

describe('E14 native projected aliases and atomic actions', () => {
  it('updates nested captions and options in both directions, including literal JS replacement tokens', () => {
    for (const replacement of ['$&', '$$', '$`', "$'", '大阪']) {
      const doc = nested();
      const caption = find(doc, ['details', 0, 'columns', 0, 'caption']);
      const next = selected(doc, '東京', replacement, caption.path);
      expect(next.functions[0]!.details[0]!.columns[0]).toMatchObject({
        caption: replacement,
        options: `CAPTION(${replacement}),HIDDEN`,
        visible: false,
      });
      expect(next.functions[0]!.details[0]!.filters[0]!.caption).toBe('東京');
      expect(doc.functions[0]!.details[0]!.columns[0]!.caption).toBe('東京');
    }
    const doc = nested();
    const options = find(doc, ['details', 0, 'columns', 0, 'options']);
    const edited = editDefinitionScanEntry(doc, options, 'CAPTION(京都)')!;
    expect(edited.functions[0]!.details[0]!.columns[0]).toMatchObject({
      caption: '京都',
      options: 'CAPTION(京都)',
      visible: true,
    });
    expect(
      editDefinitionScanEntry(
        edited,
        find(edited, ['details', 0, 'columns', 0, 'options']),
        'HIDDEN',
      )!.functions[0]!.details[0]!.columns[0],
    ).toMatchObject({ caption: '', visible: false });
  });
  it('keeps nested button aliases and XF310 root/detail predicates consistent without dropping unknown attributes', () => {
    const doc = nested();
    const button = find(doc, ['details', 0, 'buttons', 0, 'caption']);
    const renamed = selected(doc, '東京', '大阪', button.path);
    expect(renamed.functions[0]!.details[0]!.buttons[0]).toMatchObject({
      caption: '大阪',
      attributes: { Caption: '大阪', Action: 'CALL(CHILD)', Future: 'kept' },
    });
    const action = find(doc, ['details', 0, 'buttons', 0, 'action']);
    const changed = selected(doc, 'CHILD', 'PARENT', action.path);
    expect(changed.functions[0]!.details[0]!.buttons[0]).toMatchObject({
      action: 'CALL(PARENT)',
      attributes: { Action: 'CALL(PARENT)', Future: 'kept' },
    });
    const xf310 = {
      ...newFunction('SHEET', doc.tables[0]!, 'XF310'),
      details: [newDetail('D', doc.tables[0]!, doc.tables[0]!)],
    };
    xf310.attributes.DetailFixedWhere = "F = '東京'";
    xf310.details[0]!.attributes.FixedWhere = "F = '東京'";
    xf310.attributes.DetailOrderBy = '東京';
    xf310.details[0]!.attributes.OrderBy = '東京';
    xf310.attributes.HeaderFixedWhere = "F = '東京'";
    xf310.attributes.FixedWhere = "F = '東京'";
    doc.functions = [xf310];
    const root = find(doc, ['attributes', 'DetailFixedWhere']);
    const rootEdited = selected(doc, '東京', '大阪', root.path);
    expect(rootEdited.functions[0]!.details[0]!.attributes.FixedWhere).toBe("F = '大阪'");
    const detail = find(doc, ['details', 0, 'attributes', 'OrderBy']);
    const detailEdited = selected(doc, '東京', '京都', detail.path);
    expect(detailEdited.functions[0]!.attributes.DetailOrderBy).toBe('京都');
    expect(detailEdited.functions[0]!.details[0]!.attributes.OrderBy).toBe('京都');
    const predicate = find(doc, ['details', 0, 'attributes', 'FixedWhere']);
    const predicateEdited = selected(doc, '東京', '京都', predicate.path);
    expect(predicateEdited.functions[0]!.attributes.DetailFixedWhere).toBe("F = '京都'");
    const header = find(doc, ['attributes', 'HeaderFixedWhere']);
    const headerEdited = selected(doc, '東京', '京都', header.path);
    expect(headerEdited.functions[0]!.attributes).toMatchObject({
      HeaderFixedWhere: "F = '京都'",
      FixedWhere: "F = '京都'",
    });
  });
  it('synchronizes table VIRTUAL option and preserves all other field attributes', () => {
    const doc = nested();
    const options = find(doc, ['tables', 0, 'fields', 1, 'attributes', 'TypeOptions']);
    const next = editDefinitionScanEntry(doc, options, 'VALUES(A;B)')!;
    expect(next.tables[0]!.fields[1]).toMatchObject({
      virtual: false,
      attributes: { TypeOptions: 'VALUES(A;B)' },
    });
    // A value-list is another native option; absent VIRTUAL must not retain the old flag.
    expect(doc.tables[0]!.fields[1]!.virtual).toBe(true);
    const values = editDefinitionScanEntry(doc, options, 'VALUES(A;VIRTUAL;B)')!;
    expect(values.tables[0]!.fields[1]!.virtual).toBe(false);
    const flagged = editDefinitionScanEntry(doc, options, 'VALUES(A;VIRTUAL;B),VIRTUAL')!;
    expect(flagged.tables[0]!.fields[1]!.virtual).toBe(true);
    const caption = find(doc, ['details', 0, 'columns', 0, 'options']);
    const literal = editDefinitionScanEntry(doc, caption, 'CAPTION(HIDDEN),VALUES(A;HIDDEN;B)')!;
    expect(literal.functions[0]!.details[0]!.columns[0]!.visible).toBe(true);
    expect(literal.functions[0]!.details[0]!.columns[0]!.caption).toBe('HIDDEN');
    const hidden = editDefinitionScanEntry(doc, caption, 'CAPTION(HIDDEN),HIDDEN')!;
    expect(hidden.functions[0]!.details[0]!.columns[0]!.visible).toBe(false);
  });
  it('rejects newly broken CALL references and malformed syntax atomically, but keeps pre-existing unknown actions', () => {
    const doc = nested();
    const action = find(doc, ['details', 0, 'buttons', 0, 'action']);
    for (const replacement of ['MISSING', 'CHILD(']) {
      const preview = previewDefinitionScan(doc, 'CHILD', replacement);
      expect(preview.changes.length).toBeGreaterThan(1); // function name and action are both selected
      expect(applyDefinitionScan(doc, preview)).toBeNull();
      expect(doc.functions[0]!.details[0]!.buttons[0]!.action).toBe('CALL(CHILD)');
      expect(doc.functions[0]!.name).toBe('CHILD parent');
    }
    expect(editDefinitionScanEntry(doc, action, 'CALL(MISSING)')).toBeNull();
    const exiting = editDefinitionScanEntry(doc, action, 'EXIT')!;
    expect(exiting.functions[0]!.details[0]!.buttons[0]).toMatchObject({
      action: 'EXIT',
      attributes: { Action: 'EXIT', Future: 'kept' },
    });
    expect(
      selected(doc, 'CALL(CHILD)', 'EXIT', action.path).functions[0]!.details[0]!.buttons[0]!
        .action,
    ).toBe('EXIT');
    const existing = nested();
    existing.functions[0]!.details[0]!.buttons[0]!.action = 'NATIVE_CALL(CHILD)';
    expect(
      selected(
        existing,
        '東京',
        '大阪',
        find(existing, ['details', 0, 'buttons', 0, 'caption']).path,
      ).functions[0]!.details[0]!.buttons[0]!.action,
    ).toBe('NATIVE_CALL(CHILD)');
    const native = find(existing, ['details', 0, 'buttons', 0, 'action']);
    expect(
      editDefinitionScanEntry(existing, native, 'NATIVE_CALL(OTHER)')!.functions[0]!.details[0]!
        .buttons[0]!.action,
    ).toBe('NATIVE_CALL(OTHER)');
  });
});
