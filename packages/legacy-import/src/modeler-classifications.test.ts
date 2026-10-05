import { expect, test } from 'vitest';
import {
  assignClassification,
  changeClassification,
  classificationEntries,
  classificationKinds,
  classificationTarget,
  classificationUses,
  deleteClassification,
  moveClassification,
  newDocument,
  newNativeDefinition,
  newTable,
  newFunction,
  modelDocumentSchema,
} from '@xtea/model';
import { importLegacyFiles, applicationFromLegacy, exportNativeDefinitionsXml } from './index';

const owner = {
  Department: ['Role', 'DepartmentID'],
  TaskType: ['Task', 'TaskTypeID'],
  TableType: ['Table', 'TableTypeID'],
  FunctionType: ['Function', 'FunctionTypeID'],
} as const;
const importXml = (xml: string) => {
  const { bundle, sources } = importLegacyFiles({
    name: 'classification',
    files: [{ name: 'classification.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
};

test.each(classificationKinds)(
  '%s: native import, reference, rename, label, reorder, export, deletion safety',
  (kind) => {
    const [tag, attribute] = owner[kind];
    const xml = `<System Name="s"><${kind} ID="1" Name="old" SortKey="01" Descriptions="info" Future="keep"/><${kind} ID="2" Name="second" SortKey="02"/><${tag} ID="A" Name="owner" ${attribute}="1" Other="retained"/></System>`;
    const imported = importXml(xml);
    expect(classificationEntries(imported, kind).map((e) => e.attributes.ID)).toEqual(['1', '2']);
    const first = classificationEntries(imported, kind)[0]!;
    expect(classificationUses(imported, kind, '1')).toHaveLength(1);
    expect(() => deleteClassification(imported, kind, first.id)).toThrow(/使用中/);
    const label = changeClassification(
      imported,
      kind,
      { ID: '1', Name: 'new label', SortKey: '01', Descriptions: 'info' },
      first.id,
    );
    expect(classificationUses(label, kind, '1')).toHaveLength(1);
    const renamed = changeClassification(
      label,
      kind,
      { ID: 'new_ID', Name: 'new label', SortKey: '02', Descriptions: 'info' },
      first.id,
    );
    expect(classificationUses(renamed, kind, '1')).toHaveLength(0);
    expect(classificationUses(renamed, kind, 'new_ID')).toHaveLength(1);
    const reordered = moveClassification(renamed, kind, first.id, 1);
    expect(classificationEntries(reordered, kind).map((e) => e.attributes.ID)).toEqual([
      '2',
      'new_ID',
    ]);
    expect(classificationEntries(reordered, kind).map((e) => e.attributes.SortKey)).toEqual([
      '00000010',
      '00000020',
    ]);
    const xmlOut = exportNativeDefinitionsXml(reordered);
    expect(xmlOut).toContain('Future="keep"');
    expect(xmlOut).toContain('Other="retained"');
    expect(xmlOut).toContain(`${attribute}="new_ID"`);
    const roundtrip = importXml(xmlOut);
    expect(classificationEntries(roundtrip, kind).map((e) => e.attributes.ID)).toEqual([
      '2',
      'new_ID',
    ]);
    const removed = deleteClassification(
      renamed,
      kind,
      classificationEntries(renamed, kind)[1]!.id,
    );
    expect(classificationEntries(removed, kind)).toHaveLength(1);
    expect(imported.sourceTree).toBe(label.sourceTree);
  },
);

test.each(classificationKinds)(
  '%s native multiline descriptions survive import, editing, reload and XML export',
  (kind) => {
    const imported = importXml(
      `<System><${kind} ID="1" Name="label" Descriptions="前半#EOL#後半" Future="keep"/></System>`,
    );
    const entry = classificationEntries(imported, kind)[0]!;
    expect(entry.attributes.Descriptions).toBe('前半#EOL#後半');
    const edited = changeClassification(
      imported,
      kind,
      {
        ID: '1',
        Name: 'label',
        SortKey: '',
        Descriptions: '更新\n中間\n末尾',
      },
      entry.id,
    );
    expect(classificationEntries(edited, kind)[0]!.attributes.Descriptions).toBe(
      '更新#EOL#中間#EOL#末尾',
    );
    const saved = modelDocumentSchema.parse(JSON.parse(JSON.stringify(edited)));
    expect(saved).toEqual(edited);
    const output = exportNativeDefinitionsXml(saved);
    expect(output).toContain('Descriptions="更新#EOL#中間#EOL#末尾"');
    expect(output).toContain('Future="keep"');
    expect(output).not.toContain('&#10;');
    expect(classificationEntries(importXml(output), kind)[0]!.attributes.Descriptions).toBe(
      '更新#EOL#中間#EOL#末尾',
    );
    expect(imported.sourceTree).toBe(edited.sourceTree);

    // Documents saved before this adapter stored literal LF in the canonical attribute.
    // Export still produces a valid native value without discarding their text.
    const older = structuredClone(imported);
    const oldEntry = older.nativeDefinitions!.entries.find((item) => item.id === entry.id)!;
    (oldEntry.attributes as Record<string, string | undefined>).Descriptions = '旧形式\nそのまま';
    expect(exportNativeDefinitionsXml(older)).toContain('Descriptions="旧形式#EOL#そのまま"');
    const created = changeClassification(newDocument('design', 'new', 'new'), kind, {
      ID: '1',
      Name: 'new',
      SortKey: '',
      Descriptions: '新規\n複数行',
    });
    expect(exportNativeDefinitionsXml(created)).toContain('Descriptions="新規#EOL#複数行"');
  },
);

test('new design uses same canonical definitions, preserves XF type and rejects collisions/invalid edits atomically', () => {
  let doc = newDocument('design', 'new', 'new');
  doc.tables.push(newTable('T', 'table'));
  doc.functions.push(newFunction('F', doc.tables[0]!, 'XF100'));
  for (const kind of classificationKinds) {
    doc = changeClassification(doc, kind, { ID: '1', Name: kind, SortKey: '', Descriptions: '' });
    doc = changeClassification(doc, kind, {
      ID: '2',
      Name: 'other',
      SortKey: '',
      Descriptions: '',
    });
    const first = classificationEntries(doc, kind)[0]!;
    expect(() =>
      changeClassification(
        doc,
        kind,
        { ID: '2', Name: 'collision', SortKey: '', Descriptions: '' },
        first.id,
      ),
    ).toThrow(/同じID/);
    expect(() =>
      changeClassification(
        doc,
        kind,
        { ID: '\u0001', Name: 'invalid', SortKey: '', Descriptions: '' },
        first.id,
      ),
    ).toThrow(/ID/);
    expect(() =>
      changeClassification(
        doc,
        kind,
        { ID: '1', Name: '\ud800', SortKey: '', Descriptions: '' },
        first.id,
      ),
    ).toThrow(/XML/);
    expect(classificationEntries(doc, kind)[0]!.attributes.Name).toBe(kind);
    const use =
      kind === 'Department' || kind === 'TaskType'
        ? (() => {
            const entry = newNativeDefinition(kind === 'Department' ? 'Role' : 'Task', '$system', {
              ID: 'R',
            });
            doc.nativeDefinitions!.entries.push(entry);
            return { owner: 'native' as const, id: entry.id, name: 'R' };
          })()
        : {
            owner: kind === 'TableType' ? ('table' as const) : ('function' as const),
            id: kind === 'TableType' ? 'T' : 'F',
            name: 'owner',
          };
    doc = assignClassification(doc, kind, use, '1');
    expect(classificationUses(doc, kind, '1')).toHaveLength(1);
    doc = changeClassification(
      doc,
      kind,
      { ID: '3', Name: kind, SortKey: '', Descriptions: '' },
      first.id,
    );
    expect(classificationUses(doc, kind, '3')).toHaveLength(1);
  }
  expect(doc.functions[0]!.type).toBe('XF100');
  const saved = modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc)));
  expect(saved).toEqual(doc);
  const xml = exportNativeDefinitionsXml(saved);
  for (const kind of classificationKinds)
    expect(classificationUses(importXml(xml), kind, '3')).toHaveLength(1);
});

test.each(['TableType', 'FunctionType'] as const)(
  '%s duplicate business IDs update only the matching source owner',
  (kind) => {
    const tag = kind === 'TableType' ? 'Table' : 'Function';
    const attr = kind + 'ID';
    const doc = importXml(
      `<System><${kind} ID="1" Name="one"/><${kind} ID="2" Name="two"/><${tag} ID="DUP" Name="left" ${attr}="1" Future="left"/><${tag} ID="DUP" Name="right" ${attr}="2" Future="right"/></System>`,
    );
    const first = classificationUses(doc, kind, '1')[0]!;
    const second = classificationUses(doc, kind, '2')[0]!;
    expect(first.sourceId).toBeTruthy();
    expect(second.sourceId).toBeTruthy();
    expect(first.sourceId).not.toBe(second.sourceId);
    const changed = changeClassification(
      doc,
      kind,
      { ID: '3', Name: 'one', SortKey: '', Descriptions: '' },
      classificationEntries(doc, kind)[0]!.id,
    );
    expect(classificationUses(changed, kind, '3').map((use) => use.sourceId)).toEqual([
      first.sourceId,
    ]);
    expect(classificationUses(changed, kind, '2').map((use) => use.sourceId)).toEqual([
      second.sourceId,
    ]);
    const assigned = assignClassification(changed, kind, second, '3');
    expect(classificationUses(assigned, kind, '3').map((use) => use.sourceId)).toEqual([
      first.sourceId,
      second.sourceId,
    ]);
    const reversed = assignClassification(assigned, kind, first, '2');
    const xml = exportNativeDefinitionsXml(reversed);
    expect(xml).toMatch(
      new RegExp(
        `<${tag}[^>]*${attr}="2"[^>]*Future="left"|<${tag}[^>]*Future="left"[^>]*${attr}="2"`,
      ),
    );
    expect(classificationUses(importXml(xml), kind, '2')).toHaveLength(1);
    expect(classificationUses(importXml(xml), kind, '3')).toHaveLength(1);
    const legacy = structuredClone(doc);
    const owners = kind === 'TableType' ? legacy.tables : legacy.functions;
    delete owners[0]!.sourceNodeId;
    delete owners[1]!.sourceNodeId;
    expect(() =>
      assignClassification(legacy, kind, { ...first, sourceId: undefined }, '2'),
    ).toThrow(/曖昧/);
    expect(() =>
      changeClassification(
        legacy,
        kind,
        { ID: '3', Name: 'one', SortKey: '', Descriptions: '' },
        classificationEntries(legacy, kind)[0]!.id,
      ),
    ).toThrow(/未投影/);
  },
);

test('source-only Table with identical business ID and type remains visible and prevents rename', () => {
  const doc = importXml(
    '<System><TableType ID="1"/><Table ID="DUP" TableTypeID="1"/><Container><Table ID="DUP" TableTypeID="1" Extra="source-only"/><Table ID="DUP" TableTypeID="1" Extra="also-source-only"/></Container></System>',
  );
  const uses = classificationUses(doc, 'TableType', '1');
  expect(uses.map((use) => use.owner)).toEqual(['table', 'source', 'source']);
  expect(new Set(uses.map((use) => use.sourceId)).size).toBe(3);
  expect(() =>
    changeClassification(
      doc,
      'TableType',
      { ID: '3', Name: '', SortKey: '', Descriptions: '' },
      classificationEntries(doc, 'TableType')[0]!.id,
    ),
  ).toThrow(/未投影/);
  expect(() =>
    deleteClassification(doc, 'TableType', classificationEntries(doc, 'TableType')[0]!.id),
  ).toThrow(/使用中/);
  const nested = importXml(
    '<System><TableType ID="1"/><Container><Table ID="WEB" TableTypeID="1" Extra="hidden"/></Container></System>',
  );
  const web = newTable('WEB', 'web');
  web.attributes.TableTypeID = '1';
  nested.tables.push(web);
  expect(classificationUses(nested, 'TableType', '1').map((use) => use.owner)).toEqual([
    'table',
    'source',
  ]);
  expect(() =>
    changeClassification(
      nested,
      'TableType',
      { ID: '3', Name: '', SortKey: '', Descriptions: '' },
      classificationEntries(nested, 'TableType')[0]!.id,
    ),
  ).toThrow(/未投影/);
});

test('where-used navigation identifies duplicate Role, Task and Function owners by provenance', () => {
  const doc = importXml(
    '<System><Department ID="1"/><TaskType ID="1"/><FunctionType ID="1"/>' +
      '<Role ID="R" Name="Left" DepartmentID="1"/><Role ID="R" Name="Right" DepartmentID="1"/>' +
      '<Task ID="T" Name="Left" TaskTypeID="1" RoleID="R"/><Task ID="T" Name="Right" TaskTypeID="1" RoleID="R"/>' +
      '<Function ID="F" Name="Left" FunctionTypeID="1"/><Function ID="F" Name="Right" FunctionTypeID="1"/></System>',
  );
  for (const [kind, expected] of [
    ['Department', 'role'],
    ['TaskType', 'task'],
    ['FunctionType', 'function'],
  ] as const) {
    const uses = classificationUses(doc, kind, '1');
    expect(uses.map((use) => use.name)).toEqual(['Left', 'Right']);
    expect(uses[0]!.sourceId).not.toBe(uses[1]!.sourceId);
    const targets = uses.map((use) => classificationTarget(doc, kind, use));
    expect(targets.map((target) => target.kind)).toEqual([expected, expected]);
    if (kind === 'FunctionType')
      expect(targets).toEqual([
        { kind: 'function', index: 0 },
        { kind: 'function', index: 1 },
      ]);
    else expect(targets[0]).not.toEqual(targets[1]);
  }
  expect(() =>
    classificationTarget(doc, 'FunctionType', {
      ...classificationUses(doc, 'FunctionType', '1')[0]!,
      sourceId: 'missing',
    }),
  ).toThrow(/曖昧/);
  const nested = importXml(
    '<System><Department ID="1"/><Container><Role ID="R" DepartmentID="1"/></Container></System>',
  );
  expect(() =>
    classificationTarget(nested, 'Department', classificationUses(nested, 'Department', '1')[0]!),
  ).toThrow(/元定義/);
});

test('unprojected owner is visible, blocks deletion and ID changes; duplicate imported IDs remain addressable by source identity', () => {
  const doc = importXml(
    '<System><Department ID="1"/><Department ID="1"/><Container><Role DepartmentID="1" Name="hidden"/></Container></System>',
  );
  const first = classificationEntries(doc, 'Department')[0]!;
  expect(classificationUses(doc, 'Department', '1').some((use) => use.owner === 'source')).toBe(
    true,
  );
  expect(() => deleteClassification(doc, 'Department', first.id)).toThrow(/使用中/);
  expect(() =>
    changeClassification(
      doc,
      'Department',
      { ID: '3', Name: '', SortKey: '', Descriptions: '' },
      first.id,
    ),
  ).toThrow(/重複ID/);
  expect(
    classificationEntries(
      changeClassification(
        doc,
        'Department',
        { ID: '1', Name: 'label only', SortKey: '', Descriptions: '' },
        first.id,
      ),
      'Department',
    )[0]!.attributes.Name,
  ).toBe('label only');
  const unique = importXml(
    '<System><Department ID="1"/><Container><Role DepartmentID="1"/></Container></System>',
  );
  expect(() =>
    changeClassification(
      unique,
      'Department',
      { ID: '3', Name: '', SortKey: '', Descriptions: '' },
      classificationEntries(unique, 'Department')[0]!.id,
    ),
  ).toThrow(/未投影/);
});
