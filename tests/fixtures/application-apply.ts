import {
  newDocument,
  newTable,
  newField,
  newFunction,
  type ApplicationDefinition,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';

export function authoredApplyDefinition(): ApplicationDefinition {
  const document = newDocument('runtime', 'Journal', '日誌');
  const parent = newTable('DAYS', '日付');
  parent.fields = [
    { ...newField('DAY', '日付'), type: 'DATE', size: 10, nullable: false },
    { ...newField('TITLE', '題名'), size: 80 },
  ];
  parent.keys = [{ type: 'PK', fields: ['DAY'] }];
  const rows = newTable('ENTRIES', '記録');
  rows.fields = [
    { ...newField('DAY', '日付'), type: 'DATE', size: 10, nullable: false },
    { ...newField('SEQ', '順番'), type: 'INTEGER', nullable: false },
    { ...newField('NOTE', '本文'), size: 200 },
  ];
  rows.keys = [
    { type: 'PK', fields: ['DAY', 'SEQ'] },
    { type: 'XK', fields: ['NOTE'] },
  ];
  rows.references = [
    {
      id: 'day',
      target: parent.id,
      alias: 'day',
      fields: ['DAY'],
      targetFields: ['DAY'],
      displayFields: ['TITLE'],
      enforce: true,
      attributes: {},
    },
  ];
  document.tables = [rows, parent]; // Deliberately child-before-parent.
  document.functions = [
    newFunction('DAYS_LIST', parent, 'XF100'),
    newFunction('DAYS_EDIT', parent, 'XF200'),
    newFunction('ENTRY_EDIT', rows, 'XF200'),
  ];
  document.attributes.Custom = '保持するメタデータ';
  const design = newDocument('design', 'Sketch', '設計専用');
  design.tables = [newTable('IDEAS', '未実装案')];
  return { formatVersion: 2, documents: [document, design], mappings: [] };
}
export const importedApplyXml = `<?xml version="1.0" encoding="UTF-8"?>
<System ID="Inventory" Name="在庫" Custom="原典を保持">
  <Table ID="STOCK" Name="在庫品" UpdateCounter="UPDCOUNTER" Unrecognized="keep">
    <Field ID="SKU" Name="品番" Type="VARCHAR" Size="16" Nullable="F" Order="10"/>
    <Field ID="QTY" Name="在庫数" Type="DECIMAL" Size="20" Decimal="2" Nullable="F" Order="20"/>
    <Field ID="PHOTO" Name="画像" Type="VARCHAR FOR BIT DATA" Size="100" Nullable="T" Order="30"/>
    <Field ID="MEMO" Name="備考" Type="VARCHAR" Size="100" Nullable="T" Order="40" Custom="field-metadata"/>
    <Key Type="PK" Fields="SKU"/><Key Type="XK" Fields="QTY"/>
  </Table>
  <Function ID="Browse" Name="在庫一覧" Type="XF100" PrimaryTable="STOCK"><Column DataSource="STOCK.SKU"/><Column DataSource="STOCK.QTY"/><Column DataSource="STOCK.MEMO"/></Function>
  <Function ID="Maintain" Name="在庫保守" Type="XF200" PrimaryTable="STOCK"><Field DataSource="STOCK.SKU"/><Field DataSource="STOCK.QTY"/><Field DataSource="STOCK.PHOTO"/><Field DataSource="STOCK.MEMO"/></Function>
  <Unknown Payload="do-not-drop"/>
</System>`;
export function importedApplyDefinition() {
  const { bundle, sources } = importLegacyFiles({
    name: '在庫',
    files: [{ name: 'Inventory.xeaf', base64: Buffer.from(importedApplyXml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
}
