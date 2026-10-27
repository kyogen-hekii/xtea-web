import { expect, test } from 'vitest';
import { modelTableSchema } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from './index';

const escape = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

for (const active of [undefined, '', `STATE = 'unterminated & "quoted"`])
  for (const range of [undefined, '', ';'])
    test(`opaque table attributes import: ActiveWhere=${JSON.stringify(active)}, RangeKey=${JSON.stringify(range)}`, () => {
      const attrs = [
        active === undefined ? '' : ` ActiveWhere="${escape(active)}"`,
        range === undefined ? '' : ` RangeKey="${escape(range)}"`,
      ].join('');
      const xml = `<System Name="Imported"><Table ID="Primary" Name="Primary"${attrs} Future="kept"><Field ID="ID" Type="VARCHAR" Size="8"/><Key Type="PK" Fields="ID"/><Refer ToTable="Target" WithKeyFields="Primary.ID" ToKeyFields="ID" Fields="ID"/><Extension Flag="kept"/></Table><Table ID="Target" Name="Target"${attrs}><Field ID="ID" Type="VARCHAR" Size="8"/><Key Type="PK" Fields="ID"/></Table></System>`;
      const imported = importLegacyFiles({
        name: 'opaque',
        files: [{ name: 'opaque.xeaf', base64: Buffer.from(xml).toString('base64') }],
      });
      const doc = applicationFromLegacy(
        imported.bundle,
        Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
      ).documents[0]!;
      for (const table of doc.tables) {
        expect(table.attributes.ActiveWhere).toBe(active);
        expect(table.attributes.RangeKey).toBe(range);
        expect(Object.hasOwn(table.attributes, 'ActiveWhere')).toBe(active !== undefined);
        expect(Object.hasOwn(table.attributes, 'RangeKey')).toBe(range !== undefined);
      }
      expect(doc.tables[0]!.attributes.Future).toBe('kept');
      expect(doc.tables[0]!.keys[0]!.fields).toEqual(['ID']);
      expect(doc.tables[0]!.references[0]!.target).toBe('Target');
      const tree = JSON.parse(doc.sourceTree);
      expect(
        tree.children.find((node: { name: string }) => node.name === 'Table').children,
      ).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Extension' })]));
      expect(modelTableSchema.parse(JSON.parse(JSON.stringify(doc.tables[0])))).toEqual(
        doc.tables[0],
      );
    });

test('table attribute string/length limits and native XML character validation remain in force', () => {
  const input = `<System Name="S"><Table ID="T" Name="T"><Field ID="ID" Type="VARCHAR" Size="8"/><Key Type="PK" Fields="ID"/></Table></System>`;
  const imported = importLegacyFiles({
    name: 'limits',
    files: [{ name: 'limits.xeaf', base64: Buffer.from(input).toString('base64') }],
  });
  const table = applicationFromLegacy(
    imported.bundle,
    Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!.tables[0]!;
  expect(modelTableSchema.safeParse({ ...table, attributes: { RangeKey: 1 } }).success).toBe(false);
  expect(
    modelTableSchema.safeParse({ ...table, attributes: { ActiveWhere: 'x'.repeat(2_000_001) } })
      .success,
  ).toBe(false);
  expect(() =>
    importLegacyFiles({
      name: 'invalid XML',
      files: [
        {
          name: 'bad.xeaf',
          base64: Buffer.from(input.replace('Name="T"', 'Name="T\u0000"')).toString('base64'),
        },
      ],
    }),
  ).toThrow();
});
