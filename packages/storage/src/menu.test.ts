import { mkdtempSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  importLegacyFiles,
  applicationFromLegacy,
  exportNativeDefinitionTree,
} from '@xtea/legacy-import';
import { applicationSchema, moveMenuEntry } from '@xtea/model';
import { ProjectStore } from './index';

test('saved pre-E05 import lazily recovers menu/option owners without losing native unknown children or mixed content', () => {
  const xml = `<System Name="Legacy"><DataType ID="D" Name="D" BasicType="String"/>
    <Menu ID="M" Name="Original" Future="menu">before<Unknown X="keep"/>after
      <Option FunctionID="A" Index="10" Future="first"><OptionUnknown Keep="child"/></Option>
      <Option FunctionID="A" Index="20" Future="second"/></Menu>
    <Function ID="A" Name="A" Type="XF000"/></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'Legacy',
    files: [{ name: 'legacy.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const originalMenu = definition.documents[0]!.menus[0]!;
  // BASE-style saved projection: no sourceNodeId at either level, but native attribute
  // snapshots and sourceTree are present. Keep it in a real revision before reading.
  definition.documents[0]!.menus[0] = {
    ...originalMenu,
    sourceNodeId: undefined,
    options: originalMenu.options!.map(({ sourceNodeId: _old, ...option }) => option),
  };
  const root = mkdtempSync(join(tmpdir(), 'xtea-menu-migrate-'));
  const store = new ProjectStore(root);
  const project = store.create({ name: 'Legacy' });
  const first = store.saveApplication(project.id, 0, definition);
  // Restore a BASE-format revision verbatim: current save proactively enriches it.
  const db = new DatabaseSync(join(root, project.id, 'data.sqlite3'));
  try {
    db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=?').run(
      JSON.stringify(definition),
      first.revision,
    );
  } finally {
    db.close();
  }
  const loaded = store.application(project.id);
  const hydrated = loaded.definition.documents[0]!.menus[0]!;
  expect(hydrated.sourceNodeId).toBe(originalMenu.sourceNodeId);
  expect(hydrated.options!.map((option) => option.sourceNodeId)).toEqual(
    originalMenu.options!.map((option) => option.sourceNodeId),
  );
  loaded.definition.documents[0]!.menus[0] = {
    ...hydrated,
    id: 'RENAMED',
    name: 'Edited',
    options: hydrated.options!.map((option, i) =>
      i === 0 ? { ...option, functionId: '', index: '7', optionName: 'Alias' } : option,
    ),
  };
  const saved = store.saveApplication(project.id, loaded.revision, loaded.definition);
  const reread = store.application(project.id);
  expect(reread.definition.documents[0]!.menus[0]!.options![0]!.sourceNodeId).toBe(
    originalMenu.options![0]!.sourceNodeId,
  );
  expect(saved.revision).toBe(reread.revision);
  const result = exportNativeDefinitionTree(reread.definition.documents[0]!);
  const menu = result.children.find((node) => node.name === 'Menu')!;
  expect(menu.attributes).toMatchObject({ ID: 'RENAMED', Name: 'Edited', Future: 'menu' });
  expect(menu.children.find((node) => node.name === 'Unknown')?.attributes.X).toBe('keep');
  expect(menu.content?.some((part) => part === 'before')).toBe(true);
  expect(menu.content?.some((part) => part === 'after\n      ')).toBe(true);
  expect(
    menu.children.find((node) => node.name === 'Option' && node.attributes.Future === 'first')
      ?.children[0]?.attributes.Keep,
  ).toBe('child');
  expect(
    menu.children.find((node) => node.name === 'Option' && node.attributes.Future === 'first')
      ?.attributes,
  ).toMatchObject({ FunctionID: '', Index: '7', OptionName: 'Alias' });
});

test('import -> move orphan option -> schema/save preserves empty native reference without invalid Web functions', () => {
  const xml =
    '<System Name="Menu"><Function ID="A" Name="A" Type="XF000"/><Menu ID="M" Name="Menu" Keep="native"><Option FunctionID="A" Index="0"/><Option Index="1" Future="orphan"/></Menu></System>';
  const { bundle, sources } = importLegacyFiles({
    name: 'Menu',
    files: [{ name: 'menu.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const originalTree = definition.documents[0]!.sourceTree;
  const original = definition.documents[0]!.menus[0]!;
  expect(original.functions).toEqual(['A']);
  const moved = moveMenuEntry(original, 1, -1);
  expect(moved.functions).toEqual(['A']);
  expect(moved.options).toEqual([
    {
      functionId: '',
      sourceNodeId: original.options![1]!.sourceNodeId,
      index: '0',
      attributes: { Index: '1', Future: 'orphan' },
    },
    {
      functionId: 'A',
      sourceNodeId: original.options![0]!.sourceNodeId,
      index: '1',
      attributes: { FunctionID: 'A', Index: '0' },
    },
  ]);
  definition.documents[0]!.menus[0] = moved;
  expect(applicationSchema.parse(definition).documents[0]!.menus[0]).toEqual(moved);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-orphan-menu-')));
  const id = store.create({ name: 'Menu' }).id;
  const saved = store.saveApplication(id, 0, definition);
  expect(saved.definition.documents[0]!.menus[0]).toEqual(moved);
  expect(store.application(id).definition.documents[0]!.sourceTree).toBe(originalTree);
  expect(store.application(id).definition.documents[0]!.menus[0]).toEqual(moved);
});
