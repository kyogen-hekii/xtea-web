import { exportRuntimeFunctionsXml, importLegacyFiles } from '@xtea/legacy-import';
import { serializeNativeTree } from '../../packages/legacy-import/src/native-export';
import { primaryKey, type ModelDocument } from '@xtea/model';

/** Source-shaped single-detail input, not a canonical JSON masquerading as import. */
export function legacyHeaderDetailXml(document: ModelDocument) {
  const xml = exportRuntimeFunctionsXml(document);
  const { sources } = importLegacyFiles({
    name: 'Old report',
    files: [{ name: 'old.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const tree = sources[0]!.tree;
  const fn = tree.children.find((n) => n.name === 'Function' && n.attributes.Type === 'XF390')!;
  const detail = fn.children.find((n) => n.name === 'Detail')!;
  const a = detail.attributes;
  const canonical = document.functions.find((item) => item.type === 'XF390')!;
  const headerPk = primaryKey(document.tables.find((table) => table.id === canonical.table)!);
  const detailPk = primaryKey(document.tables.find((table) => table.id === a.Table)!);
  if (
    (canonical.headerKeys.length && canonical.headerKeys.join(';') !== headerPk.join(';')) ||
    (a.KeyFields && a.KeyFields !== detailPk.join(';'))
  )
    throw Error(
      'This legacy fixture requires independent PK defaults; explicit shared KeyFields needs a source-valid paired schema.',
    );
  fn.attributes = {
    ...a,
    ...fn.attributes,
    DetailTable: a.Table!,
    DetailTableKey: 'unused-native-metadata',
    TableFontID: a.FontID!,
    TableFontSize: a.FontSize!,
    HeaderKeyFields: a.HeaderKeyFields!,
    // Native root KeyFields is read by BOTH header and cloned detail readers.
    // Omit it here: each defaults to its own PK (whose field names differ).
    // HeaderKeyFields above remains the independent relation mapping.
    KeyFields: '',
    FixedWhere: a.FixedWhere || '',
    OrderBy: a.OrderBy || '',
    RowNoWidth: a.RowNoWidth || '',
    FutureLegacy: 'retained',
    Caption: 'must not become a block caption',
  };
  // Do not accidentally supply modern fields to the old reader.
  delete fn.attributes.Table;
  delete fn.attributes.FontID;
  delete fn.attributes.FontSize;
  fn.children = [
    ...fn.children.filter((n) => !['Detail', 'Column'].includes(n.name)),
    ...detail.children,
  ];
  delete fn.content;
  return serializeNativeTree(tree);
}
