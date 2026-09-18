import { createHash } from 'node:crypto';
import type {
  LegacyDocument,
  LegacyDataReport,
  RuntimeDefinition,
  RuntimeField,
  XmlNode,
} from '@xtea/model';
import { StorageError } from './errors';

const child = (node: XmlNode, type: string) => node.children.filter((item) => item.name === type);
const ordered = (nodes: XmlNode[]) =>
  [...nodes].sort((a, b) => Number(a.attributes.Order ?? 0) - Number(b.attributes.Order ?? 0));
const originalDeleteRule = '90aadf64e3f5900012ac35a4727416c050ff6bd1f83b25d414024ebbfe5a11dd';
function reject(reason: string): never {
  throw new StorageError(reason, 422);
}
export function compileDepartment(
  document: LegacyDocument,
  tree: XmlNode,
  data: LegacyDataReport | null,
): RuntimeDefinition {
  if (!data) reject('業務データを取り込むと、部門管理を使えるようになります。');
  if (data.source.definitionSha256 !== document.sha256)
    reject('実行仕様と移行データの版が一致していません。');
  const table = child(tree, 'Table').find((node) => node.attributes.ID === 'AT010');
  const employee = child(tree, 'Table').find((node) => node.attributes.ID === 'AT020');
  const list = child(tree, 'Function').find((node) => node.attributes.ID === 'AF010');
  const form = child(tree, 'Function').find((node) => node.attributes.ID === 'AF012');
  if (
    !table ||
    !employee ||
    !list ||
    !form ||
    list.attributes.Type !== 'XF100' ||
    form.attributes.Type !== 'XF200' ||
    list.attributes.PrimaryTable !== 'AT010' ||
    form.attributes.PrimaryTable !== 'AT010'
  )
    reject('部門用の一覧・編集定義（AF010 / AF012）が揃っていません。');
  if (
    table.attributes.ActiveWhere ||
    table.attributes.RangeKey ||
    table.attributes.UpdateCounter ||
    list.attributes.FixedWhere ||
    form.attributes.FixedWhere ||
    list.attributes.KeyFields ||
    form.attributes.KeyFields
  )
    reject('この部門定義の絞り込み・キー設定は、まだ実行できません。');
  const activeScripts = document.scripts.filter((script) =>
    ['AT010', 'AF010', 'AF012'].includes(script.ownerId),
  );
  if (
    activeScripts.some(
      (script) =>
        script.ownerId !== 'AT010' ||
        script.event !== 'BD / BR()' ||
        createHash('sha256').update(script.text).digest('hex') !== originalDeleteRule,
    )
  )
    reject('部門に未移植の業務ルールがあります。内容を確認してから実行に対応します。');
  const reference = child(table, 'Refer');
  if (
    reference.length !== 1 ||
    reference[0]!.attributes.ToTable !== 'AT020' ||
    reference[0]!.attributes.WithKeyFields !== 'AT010.NRKANRISYA' ||
    (reference[0]!.attributes.ToKeyFields &&
      reference[0]!.attributes.ToKeyFields !== 'NRJYUGYOIN') ||
    reference[0]!.attributes.TableAlias
  )
    reject('管理者の参照定義が対応範囲と異なります。');
  const names = ['CDBUMON', 'TXBUMON', 'NRKANRISYA', 'TXTEKIYO'];
  const relatedColumns = {
    AT011: ['CDBUMON', 'DTHAKKOUNENGETSU', 'CDJYOUIBUMON', 'DTSIKKOUNENGETSU'],
    AT020: ['NRJYUGYOIN', 'TXKANJI'],
    AT021: ['NRJYUGYOIN', 'DTSYOZOKUNENGETSU', 'CDBUMON'],
  };
  for (const [tableId, columns] of Object.entries(relatedColumns)) {
    const related = data.tables.find((item) => item.name === tableId);
    if (
      !related ||
      columns.some(
        (name) => !related.columns.some((column) => column.name === name && column.type === 'CHAR'),
      )
    )
      reject('部門の関連テーブルに必要な項目がありません。');
  }
  const physical = data.tables.find((item) => item.name === 'AT010');
  if (
    !physical ||
    physical.columns.length !== 5 ||
    physical.primaryKey.join() !== 'CDBUMON' ||
    physical.columns.find((column) => column.name === 'UPDCOUNTER')?.type !== 'INTEGER' ||
    child(table, 'Field').length !== 4
  )
    reject('部門テーブルの構造が対応範囲と異なります。');
  const fields: RuntimeField[] = [];
  for (const node of ordered(child(form, 'Field'))) {
    const source = node.attributes.DataSource ?? '';
    if (source === 'AT020.TXKANJI') continue;
    const [tableId, id] = source.split('.');
    const field = child(table, 'Field').find((item) => item.attributes.ID === id);
    const column = physical.columns.find((item) => item.name === id);
    if (
      tableId !== 'AT010' ||
      !id ||
      !names.includes(id) ||
      !field ||
      !column ||
      !['CHAR', 'VARCHAR'].includes(column.type) ||
      column.size < 1 ||
      column.size > 300 ||
      field.attributes.Type !== column.type ||
      Number(field.attributes.Size) !== column.size ||
      (field.attributes.Nullable === 'F') === column.nullable
    )
      reject('編集項目の型・長さ・NULL設定が対応範囲と異なります。');
    if (
      (field.attributes.TypeOptions ?? '')
        .split(',')
        .some((option) => !['', 'KANJI'].includes(option)) ||
      field.attributes.NoUpdate === 'T' ||
      (node.attributes.FieldOptions && !/^CAPTION\([^()]*\)$/.test(node.attributes.FieldOptions))
    )
      reject('編集項目に未対応のオプションがあります。');
    fields.push({
      id,
      source,
      label:
        /CAPTION\(([^)]*)\)/.exec(node.attributes.FieldOptions ?? '')?.[1] ||
        field.attributes.Name ||
        id,
      type: column.type as 'CHAR' | 'VARCHAR',
      maxLength: column.size,
      required: !column.nullable,
      primaryKey: id === 'CDBUMON',
      control: id === 'NRKANRISYA' ? 'reference' : column.type === 'VARCHAR' ? 'textarea' : 'text',
    });
  }
  if (fields.length !== 4 || new Set(fields.map((field) => field.id)).size !== 4)
    reject('部門の編集項目が不足・重複しています。');
  if (
    fields
      .filter((field) => ['CDBUMON', 'NRKANRISYA'].includes(field.id))
      .some((field) => field.type !== 'CHAR' || field.maxLength !== 5 || !field.required)
  )
    reject('部門コード・管理者コードの定義が対応範囲と異なります。');
  const target = data.tables.find((item) => item.name === 'AT020');
  if (
    target?.primaryKey.join() !== 'NRJYUGYOIN' ||
    !target.columns.some((column) => column.name === 'TXKANJI')
  )
    reject('従業員の参照先がありません。');
  const filters = child(list, 'Filter');
  if (
    filters.length !== 1 ||
    filters[0]!.attributes.DataSource !== 'AT010.TXBUMON' ||
    !/^SCAN(?:,CAPTION\([^()]*\))?$/.test(filters[0]!.attributes.FieldOptions ?? '')
  )
    reject('部門名の検索定義が対応範囲と異なります。');
  const available = new Map(fields.map((field) => [field.source, field.label]));
  available.set('AT020.TXKANJI', '管理者名');
  const columns = ordered(child(list, 'Column')).map((node) => {
    const source = node.attributes.DataSource ?? '';
    if (
      !available.has(source) ||
      (node.attributes.FieldOptions && !/^CAPTION\([^()]*\)$/.test(node.attributes.FieldOptions))
    )
      reject('一覧に未対応の項目・オプションがあります。');
    return {
      source,
      caption:
        /CAPTION\(([^)]*)\)/.exec(node.attributes.FieldOptions ?? '')?.[1] ||
        available.get(source)!,
      visible: true,
    };
  });
  if (!columns.length || new Set(columns.map((column) => column.source)).size !== columns.length)
    reject('一覧の項目が不足・重複しています。');
  for (const [source, caption] of available)
    if (!columns.some((column) => column.source === source))
      columns.push({ source, caption, visible: false });
  const sort = list.attributes.OrderBy || 'AT010.CDBUMON';
  if (!available.has(sort)) reject('一覧の並び順が対応範囲と異なります。');
  return {
    layoutRevision: 0,
    sourceHash: document.sha256,
    title: (table.attributes.Name || '部門') + '管理',
    listId: 'AF010',
    editId: 'AF012',
    tableId: 'AT010',
    fields,
    columns,
    sort: { source: sort, direction: 'asc' },
    search: { source: 'AT010.TXBUMON', label: available.get('AT010.TXBUMON')! },
    reference: { field: 'NRKANRISYA', table: 'AT020', key: 'NRJYUGYOIN', label: 'TXKANJI' },
  };
}
