import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { importLegacyFiles } from './index';
import { nativePathAttributes } from './native-paths';

test('native catalog recognizes every scoped attribute in the pinned distribution PDF index', () => {
  const inventory = JSON.parse(
    readFileSync(new URL('../../../docs/inventory/details.json', import.meta.url), 'utf8'),
  ) as {
    xmlAttributes: { source: string; scope: string; attribute: string }[];
  };
  expect(inventory.xmlAttributes).toHaveLength(533);
  for (const { source, scope, attribute } of inventory.xmlAttributes)
    expect(
      nativePathAttributes(source.startsWith('modeler/') ? 'design' : 'runtime', scope)?.has(
        attribute,
      ),
      `${source} ${scope}@${attribute}`,
    ).toBe(true);
});

test('reports documented but unprojected summary fields separately from scoped extensions', () => {
  const xml = `<System Name="Audit"><PrintFont ID="1" FontName="Serif"/><Function Type="XF200" ID="E"><Tab Caption="Tab"><TabField DataSource="T.ID" Width="26"/></Tab></Function>
    <Function Type="XF100" ID="L" TimerOption="not-this-type"><Tab Caption="not an XF100 slot"/></Function><Future><Table ID="echo" Secret="do-not-report-value"/></Future></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'Audit',
    files: [{ name: 'audit.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const [document] = bundle.documents;
  expect(document!.retained).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        scope: 'System/Function[XF200]/Tab/TabField',
        name: 'Width',
        documented: false,
      }),
      expect.objectContaining({
        scope: 'System/Function[XF100]/Tab',
        name: 'Caption',
        documented: false,
      }),
      expect.objectContaining({
        scope: 'System/Function[XF100]',
        name: 'TimerOption',
        documented: false,
      }),
      expect.objectContaining({ scope: 'System/Future/Table', name: 'Secret', documented: false }),
      expect.objectContaining({
        scope: 'System/PrintFont',
        name: 'FontName',
        kind: 'attribute',
        documented: true,
      }),
    ]),
  );
  expect(document!.tables).toHaveLength(0);
  expect(JSON.stringify(document)).not.toContain('do-not-report-value');
  expect(sources[0]!.tree.children.at(-1)!.children[0]!.attributes.Secret).toBe(
    'do-not-report-value',
  );
});
