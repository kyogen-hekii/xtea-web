import type { DatabaseSync } from 'node:sqlite';
import {
  fieldOptionDefinition,
  unpadChar,
  driverPromptTrim,
  type FieldChoices,
  type FieldChoiceMap,
  type ModelDocument,
  type ModelField,
  type ModelTable,
  type RecordValues,
} from '@xtea/model';
import { controlKeyEquals } from './application-store';
import {
  externalReferenceRows,
  referenceTable,
  resolveReferenceSource,
} from './application-reference-table';
import { FieldValidationError, StorageError, terminalHostError, webLimitRefusal } from './errors';
import { normalizeFieldValue } from './application-record-values';

function userVariantTable(document: ModelDocument) {
  const id = document.attributes.UserVariantsTable;
  const table = document.tables.find((table) => table.id === id);
  if (
    !table ||
    ['IDUSERKUBUN', 'KBUSERKUBUN', 'TXUSERKUBUN', 'SQLIST'].some(
      (id) => !table.fields.some((field) => field.id === id && !field.virtual),
    )
  )
    throw new StorageError('UserVariantsTableの定義を確認してください。', 422);
  return table;
}

export function userVariantChoices(
  db: DatabaseSync,
  document: ModelDocument,
  id: string,
  preserveDuplicates = false,
) {
  const table = userVariantTable(document);
  const rows =
    externalReferenceRows(db, document, table, {
      fields: ['KBUSERKUBUN', 'TXUSERKUBUN'],
      keys: [['IDUSERKUBUN', id]],
      order: [{ field: 'SQLIST' }],
      limit: 1001,
    }) ??
    (() => {
      const statement = db.prepare(
        'SELECT KBUSERKUBUN,TXUSERKUBUN FROM ' +
          referenceTable(db, document, table) +
          ' WHERE ' +
          controlKeyEquals(table, 'IDUSERKUBUN') +
          ' ORDER BY SQLIST LIMIT 1001',
      );
      statement.setReadBigInts(true);
      return statement.all(id);
    })();
  if (rows.length > 1000) throw webLimitRefusal('区分の候補が1000件を超えています: ' + id, 422);
  const items = rows.map((row) => {
    if (!preserveDuplicates && (row.KBUSERKUBUN == null || row.TXUSERKUBUN == null))
      throw new StorageError('区分コード・名称のNULLを確認してください: ' + id, 422);
    // Both branches mirror the original's value-list construction: every owner
    // reads KBUSERKUBUN/TXUSERKUBUN through XFTableOperator.getValueOf followed by
    // String.trim() (XF100:3263/4637, XF110:2929/4275, XF200:3329/3330, XF290:1068),
    // i.e. Java trim (≤ U+0020); NBSPs survive and stay distinct from "A".
    return {
      value: driverPromptTrim(String(row.KBUSERKUBUN ?? '')),
      label: driverPromptTrim(String(row.TXUSERKUBUN ?? '')),
    };
  });
  if (!preserveDuplicates && new Set(items.map((item) => item.value)).size !== items.length)
    throw new StorageError('区分コードが重複しています: ' + id, 422);
  return items;
}

export function userVariantDescription(
  db: DatabaseSync,
  document: ModelDocument,
  id: unknown,
  value: unknown,
) {
  // The scalar description lookup catches wrong-column SELECT failures, unlike
  // the choice-list constructor. Missing configuration remains a visible refusal.
  const definition = document.tables.find(
    (table) => table.id === document.attributes.UserVariantsTable,
  );
  if (
    definition &&
    ['IDUSERKUBUN', 'KBUSERKUBUN', 'TXUSERKUBUN'].some(
      (id) => !definition.fields.some((field) => field.id === id && !field.virtual),
    )
  )
    return '';
  const table = userVariantTable(document);
  if (id == null || value == null || id === '' || value === '') {
    resolveReferenceSource(db, document, table);
    return '';
  }
  const rows =
    externalReferenceRows(db, document, table, {
      fields: ['TXUSERKUBUN'],
      keys: [
        ['IDUSERKUBUN', String(id)],
        ['KBUSERKUBUN', String(value)],
      ],
      limit: 2,
    }) ??
    (() => {
      const statement = db.prepare(
        'SELECT TXUSERKUBUN FROM ' +
          referenceTable(db, document, table) +
          ' WHERE ' +
          controlKeyEquals(table, 'IDUSERKUBUN') +
          ' AND ' +
          controlKeyEquals(table, 'KBUSERKUBUN') +
          ' LIMIT 2',
      );
      statement.setReadBigInts(true);
      return statement.all(String(id), String(value));
    })();
  if (rows.length > 1)
    throw terminalHostError(
      new StorageError('Webでは順序未指定の重複区分選択は未対応です: ' + String(id), 422),
    );
  if (rows.length && rows[0]!.TXUSERKUBUN == null)
    throw new StorageError('区分名称のNULLを確認してください: ' + String(id), 422);
  return rows.length ? driverPromptTrim(String(rows[0]!.TXUSERKUBUN)) : '';
}

export function fieldChoices(
  db: DatabaseSync,
  document: ModelDocument,
  field: ModelField,
  filterList = false,
  nativeRecord = false,
  nativeCodes?: string[],
): FieldChoices | undefined {
  const option = fieldOptionDefinition(field);
  if (!option) return undefined;
  const items =
    option.kind === 'kubun'
      ? userVariantChoices(db, document, option.id, filterList)
      : option.values.map((value, index) => ({
          value,
          label: option.kind === 'boolean' ? (index ? 'いいえ' : 'はい') : value,
        }));
  if (items.length > 1000)
    throw webLimitRefusal(field.name + ': 候補は1000件までです。', 422, field.id);
  if (!items.length && !filterList)
    throw new StorageError(field.name + ': 候補が登録されていません。', 422, field.id);
  const normalized = items.map((item) => {
    nativeCodes?.push(item.value);
    // XF200's virtual XFCheckBox has no SQL column. Its selected code is
    // component text even when the field's basic type is Long or Double.
    if (
      nativeRecord &&
      field.virtual &&
      option.kind === 'boolean' &&
      /^(?:SMALLINT|INTEGER|BIGINT|DECIMAL|NUMERIC|REAL|FLOAT|DOUBLE(?: PRECISION)?)$/.test(
        field.type,
      )
    )
      return item;
    const value = normalizeFieldValue(
      filterList ? { ...field, nullable: true } : field,
      item.value,
    )!;
    return {
      ...item,
      value: field.type === 'CHAR' ? unpadChar(value) : value,
    };
  });
  // A record selects a scalar, not an arbitrary row with that scalar. Two
  // distinct KUBUN codes (e.g. 1.0 and 1.00) can collapse after field conversion.
  if (
    !filterList &&
    option.kind === 'kubun' &&
    new Set(normalized.map((item) => item.value)).size !== normalized.length
  )
    throw new FieldValidationError(
      field.name + ': 項目型で変換した区分コードが重複しています。',
      field.id,
    );
  return { kind: option.kind, items: normalized };
}

export function tableFieldChoices(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  sources?: string[],
  filterListSources: string[] = [],
  nativeRecord = false,
): FieldChoiceMap {
  const result: FieldChoiceMap = {};
  const collect = (target: ModelTable, alias: string) => {
    for (const field of target.fields) {
      if (sources && !sources.includes(alias + '.' + field.id)) continue;
      const choices = fieldChoices(
        db,
        document,
        field,
        filterListSources.includes(alias + '.' + field.id),
        nativeRecord,
      );
      if (choices) result[alias + '.' + field.id] = choices;
    }
  };
  collect(table, table.id);
  for (const ref of table.references) {
    const target = document.tables.find((table) => table.id === ref.target);
    if (target) collect(target, ref.alias || target.id);
  }
  return result;
}

export function validateFieldChoices(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  values: RecordValues,
  skip: string[] = [],
  nativeRecord = false,
) {
  for (const field of table.fields.filter((field) => !field.virtual && !skip.includes(field.id))) {
    const choices = fieldChoices(db, document, field, false, nativeRecord);
    if (!choices) continue;
    // A real XFCheckBox setter stores its literal text even when neither
    // configured switch position has that code. SQL type checks still apply.
    if (
      nativeRecord &&
      choices.kind === 'boolean' &&
      /(?:^|,)\s*BOOLEAN\(/.test(field.attributes.TypeOptions ?? '')
    )
      continue;
    const raw = values[field.id] ?? null;
    const value = field.type === 'CHAR' && raw != null ? unpadChar(raw) : raw;
    if (field.nullable && (value === null || value === '')) continue;
    if (!choices.items.some((item) => item.value === value))
      throw new FieldValidationError(
        field.name + ': 定義された候補から選択してください。',
        field.id,
      );
  }
}
