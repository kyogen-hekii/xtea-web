import { expect, test } from 'vitest';
import { applicationFromLegacy, importLegacyFiles } from './index';

const xml = `<System Name="test"><DataType ID="01" Name="a" BasicType="String" Length="010" Decimal="0" SQLExpression="VARCHAR(10)" Unseen="keep"/><DataType ID="02" Name="b" BasicType="String" Length="010" Decimal="0" SQLExpression="CHAR(10)"/><Table ID="T"><TableField ID="F" Name="field" DataTypeID="02"/><TableField ID="G" Name="bad" DataTypeID="missing"/></Table></System>`;
test('projects independent DataType identities and unresolved references while retaining native tree and unknown SQL', () => {
  const { bundle, sources } = importLegacyFiles({
    name: 'domains',
    files: [{ name: 'domains.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  const doc = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
  expect(doc.domains!.entries).toMatchObject([
    { id: '01', sqlExpression: 'VARCHAR(10)', attributes: { Unseen: 'keep' } },
    { id: '02', sqlExpression: 'CHAR(10)' },
  ]);
  expect(doc.tables[0]!.fields).toMatchObject([
    { domainId: '02', type: 'String', size: 10 },
    { domainId: 'missing' },
  ]);
  expect(doc.sourceTree).toContain('Unseen');
  const sourceOnly = importLegacyFiles({
    name: 'empty',
    files: [
      { name: 'empty.xead', base64: Buffer.from('<System Name="empty"/>').toString('base64') },
    ],
  });
  expect(
    applicationFromLegacy(sourceOnly.bundle, {
      [sourceOnly.sources[0]!.document.id]: sourceOnly.sources[0]!.tree,
    }).documents[0]!.domains,
  ).toBeUndefined();
});
