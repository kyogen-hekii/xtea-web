import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { importLegacyFiles, applicationFromLegacy } from '@xtea/legacy-import';
import { applicationSchema, moveMenuEntry } from '@xtea/model';
import { ProjectStore } from './index';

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
    { functionId: '', index: '0', attributes: { Index: '1', Future: 'orphan' } },
    { functionId: 'A', index: '1', attributes: { FunctionID: 'A', Index: '0' } },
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
