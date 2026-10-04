import { describe, expect, it } from 'vitest';
import {
  addSubsystem,
  assignSubsystem,
  editorSystemOf,
  newDocument,
  newFunction,
  newTable,
  removeSubsystem,
  removeSystemChild,
  systemEditError,
} from './index';
import {
  applyDefinitionNameReplacement,
  previewDefinitionNameReplacement,
} from './definition-name-replace';
import { definitionSearch } from './definition-search';
import { appendMaintenanceChanges, maintenanceOverview } from './maintenance-summary';
import { newMaintenanceLog } from './model-maintenance';

describe('Editor system definition', () => {
  it('retains unknown data, child ordering and nested definitions across edits', () => {
    const original = newDocument('runtime', 'runtime', '東京');
    original.attributes.Future = 'unmodified';
    original.sourceTree = JSON.stringify({
      id: 'root',
      name: 'System',
      attributes: { Name: '東京', Future: 'unmodified' },
      text: '',
      children: [
        {
          id: 'db1',
          name: 'SubDB',
          attributes: { ID: 'B', Name: 'second', Future: 'preserved' },
          text: '',
          children: [{ id: 'unknown', name: 'Future', attributes: {}, text: '', children: [] }],
        },
        {
          id: 'db2',
          name: 'SubDB',
          attributes: { ID: 'A', Name: 'first' },
          text: '',
          children: [],
        },
        {
          id: 'font',
          name: 'PrintFont',
          attributes: { ID: '1', FontName: 'sans', Future: 'kept' },
          text: '',
          children: [],
        },
      ],
    });
    delete original.editorSystem;
    const projected = editorSystemOf(original);
    expect(projected.subDBs.map((child) => child.id)).toEqual(['B', 'A']);
    expect(projected.printFonts[0]?.attributes.Future).toBe('kept');
    const withGroup = addSubsystem(original, 'OPS', '東京 ops')!;
    expect(addSubsystem(withGroup, 'OPS', 'duplicate')).toBeNull();
    expect(addSubsystem(withGroup, '../', 'bad')).toBeNull();
    withGroup.tables = [newTable('T', 'Table')];
    withGroup.functions = [newFunction('F', withGroup.tables[0]!, 'XF100')];
    const moved = assignSubsystem(
      assignSubsystem(withGroup, 'table', 'T', 'OPS')!,
      'function',
      'F',
      'OPS',
    )!;
    expect(removeSubsystem(moved, 'OPS')).toBeNull();
    expect(moved.functions[0]?.columns).toEqual(withGroup.functions[0]?.columns);
    expect(moved.tables[0]?.attributes.SubsystemID).toBe('OPS');
    expect(
      removeSubsystem(
        assignSubsystem(assignSubsystem(moved, 'table', 'T', '')!, 'function', 'F', '')!,
        'OPS',
      )?.groups,
    ).toEqual([]);
    expect(moved.sourceTree).toBe(original.sourceTree);
    expect(JSON.parse(JSON.stringify({ ...moved, editorSystem: projected })).editorSystem).toEqual(
      projected,
    );
  });
  it('protects canonical and retained FontID/TableFontID references, but permits an unused font', () => {
    const base = newDocument('runtime', 'd', 'System');
    base.editorSystem!.printFonts = [
      { id: 'P', attributes: { ID: 'P', FontName: 'font' } },
      { id: 'Q', attributes: { ID: 'Q', FontName: 'unused', Future: 'kept' } },
    ];
    const table = newTable('T', 'Table');
    base.functions = [newFunction('F', table, 'XF390')];
    base.functions[0]!.attributes.FontID = 'P';
    expect(removeSystemChild(base, 'printFonts', 'P')).toBeNull();
    const functionWithTableFont = structuredClone(base);
    delete functionWithTableFont.functions[0]!.attributes.FontID;
    functionWithTableFont.functions[0]!.attributes.TableFontID = 'P';
    expect(removeSystemChild(functionWithTableFont, 'printFonts', 'P')).toBeNull();
    const nested = structuredClone(base);
    delete nested.functions[0]!.attributes.FontID;
    nested.functions[0]!.buttons = [{ caption: 'print', action: '', attributes: { FontID: 'P' } }];
    expect(removeSystemChild(nested, 'printFonts', 'P')).toBeNull();
    const retained = structuredClone(base);
    retained.functions = [];
    retained.sourceTree = JSON.stringify({
      id: 'root',
      name: 'System',
      attributes: {},
      text: '',
      children: [
        { id: 'p', name: 'PrintFont', attributes: { ID: 'P' }, text: '', children: [] },
        {
          id: 'native',
          name: 'Function',
          attributes: { ID: 'F', TableFontID: 'P' },
          text: '',
          children: [],
        },
      ],
    });
    expect(removeSystemChild(retained, 'printFonts', 'P')).toBeNull();
    const removed = removeSystemChild(retained, 'printFonts', 'Q')!;
    expect(removed.editorSystem?.printFonts.map((font) => font.id)).toEqual(['P']);
    expect(retained.editorSystem?.printFonts.map((font) => font.id)).toEqual(['P', 'Q']);
    expect(removed.sourceTree).toBe(retained.sourceTree);
  });
  it('records Editor settings, child lists and hierarchy operations, then resets after save', () => {
    const saved = newDocument('runtime', 'runtime', 'Original');
    const changed = addSubsystem(saved, 'G', 'Department')!;
    changed.attributes = {
      ...changed.attributes,
      Version: '2',
      ProxyPort: '8080',
      DatabasePassword: 'sensitive',
    };
    changed.system = { ...changed.system!, version: '2' };
    changed.editorSystem = {
      format: 1,
      subDBs: [{ id: 'R', attributes: { ID: 'R', Name: 'read' } }],
      printFonts: [],
    };
    const overview = maintenanceOverview(appendMaintenanceChanges([], saved, changed));
    expect(overview).toContain('システム「Original」：変更');
    expect(overview).toContain('アプリケーション「Department」：追加');
    expect(overview).toContain('サブDB「R」：追加');
    expect(overview).not.toContain('sensitive');
    expect(newMaintenanceLog([], changed.attributes.Version!, 'history', overview).headder).toBe(
      '2',
    );
    expect(maintenanceOverview(appendMaintenanceChanges([], changed, changed))).toBe('');
  });
  it('rejects invalid settings and searches/replaces system and subsystem names atomically', () => {
    const doc = addSubsystem(newDocument('runtime', 'runtime', '東京'), 'G', '東京組織')!;
    expect(systemEditError({ ...doc, attributes: { ProxyPort: '70000' } })).toMatch(/ProxyPort/);
    expect(systemEditError({ ...doc, attributes: { HashFormat: 'MD5;0;false' } })).toMatch(
      /HashFormat/,
    );
    expect(systemEditError({ ...doc, attributes: { Future: '\u0000' } })).toMatch(/XML/);
    expect(definitionSearch(doc, '東京').map((hit) => hit.owner.kind)).toEqual([
      'system',
      'subsystem',
    ]);
    expect(
      definitionSearch(
        { ...doc, attributes: { DatabasePassword: 'secret-value' } },
        'secret-value',
      ),
    ).toEqual([]);
    const preview = previewDefinitionNameReplacement(doc, '東京', '西京')!;
    expect(preview.changes.map((change) => change.owner.kind)).toEqual(['system', 'subsystem']);
    expect(
      applyDefinitionNameReplacement(
        { ...doc, attributes: { Future: 'changed' } },
        preview,
        '東京',
        '西京',
      ),
    ).toBeNull();
    const next = applyDefinitionNameReplacement(doc, preview, '東京', '西京')!;
    expect(next.name).toBe('西京');
    expect(next.attributes.Name).toBe('西京');
    expect(next.groups[0]?.name).toBe('西京組織');
    expect(next.diagrams[0]?.attributes.Name).toBe('西京組織');
    expect(doc.name).toBe('東京');
  });
});
