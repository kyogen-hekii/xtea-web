import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  primaryKey,
  functionKeyFields,
  driverPromptTrim,
  sourceField,
  recordFieldVisible,
  optionTokens,
  type ModelDocument,
  type ModelTable,
  type ModelFunction,
  type RecordValues,
  type RecordDialog,
} from '@xtea/model';
import { quoteIdentifier as quote } from './application-store';
import {
  externalReferenceRows,
  referenceTable,
  runtimeReadProjection,
} from './application-reference-table';
import { hasWorkspaceAccounting } from './sqlite-workspace-view';
import { boundValue, fail, wire } from './application-record-values';

export const RECORD_LIST_CANDIDATE_LIMIT_MESSAGE =
  'PROMPT_LISTの候補は空行を含め1000件までです。キー条件で絞り込んでください。';

/** XF200_ReferTable.getSelectSQL(true): locked visible keys, function keys, upper
 * compound-key components and keys of other aliases constrain a PROMPT_LIST. */
export function recordListCandidates(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  source: string,
  scope: RecordValues,
  controls: RecordDialog['controls'],
) {
  const resolved = sourceField(document, table, source);
  const ref = table.references.find((ref) => (ref.alias || ref.target) === source.split('.')[0]);
  if (!resolved || !ref || !resolved.reference)
    fail('PROMPT_LISTには参照項目を指定してください: ' + source);
  const target = resolved.table;
  if (resolved.field.virtual) fail('PROMPT_LISTの仮想表示項目は未対応です: ' + source);
  const keys = ref.targetFields.length ? ref.targetFields : primaryKey(target);
  if (keys.length !== ref.fields.length || !keys.length)
    fail('PROMPT_LISTの参照キー対応を確認してください: ' + source);
  const local = ref.fields.map((name) => (name.includes('.') ? name : table.id + '.' + name));
  const where: string[] = [],
    params: SQLInputValue[] = [];
  const externalKeys: [string, SQLInputValue][] = [];
  const blank: RecordValues = {};
  for (const [index, name] of local.entries()) {
    const field = sourceField(document, table, name);
    if (!field) fail('PROMPT_LISTのキー項目がありません: ' + name);
    const item = fn.fields.find((item) => item.source === name);
    const visible = !!item && recordFieldVisible(item) && controls[name]?.visible !== false;
    const controlledElsewhere = fn.fields.some(
      (item) =>
        item.source !== source &&
        optionTokens(item.options).includes('PROMPT_LIST') &&
        table.references.some(
          (other) =>
            (other.alias || other.target) === item.source.split('.')[0] &&
            other.fields.some((key) => (key.includes('.') ? key : table.id + '.' + key) === name),
        ),
    );
    const constrained =
      (fn.type === 'XF200' && controls[name]?.enabled === false) ||
      ((visible || fn.type === 'XF110') &&
        (!controls[name]?.editable || !controls[name]?.enabled)) ||
      (!field.reference &&
        (functionKeyFields(fn, table).includes(field.field.id) ||
          (local.length > 1 && index < local.length - 1))) ||
      (field.reference && name.split('.')[0] !== source.split('.')[0]);
    // A blank XF200 choice cannot clear the keys that also constrain its list.
    blank[name] =
      field.field.nullable &&
      !visible &&
      (fn.type === 'XF110' || (!constrained && !controlledElsewhere))
        ? null
        : (scope[name] ?? null);
    if (constrained) {
      const value = scope[name] ?? null;
      where.push(quote(keys[index]!) + (value === null ? ' IS NULL' : ' = ?'));
      const bound = value === null ? null : boundValue(target, keys[index]!, value);
      externalKeys.push([keys[index]!, bound]);
      if (bound !== null) params.push(bound);
    }
  }
  const external = externalReferenceRows(db, document, target, {
    fields: [...new Set([resolved.field.id, ...keys])],
    keys: externalKeys,
    order: keys.map((field) => ({ field })),
    limit: 1000,
  });
  const rows =
    external ??
    (() => {
      const statement = db.prepare(
        'SELECT ' +
          runtimeReadProjection(db, document, target, [resolved.field.id, ...keys]) +
          ' FROM ' +
          referenceTable(db, document, target) +
          (where.length ? ' WHERE ' + where.join(' AND ') : '') +
          (hasWorkspaceAccounting(db) ? ' ORDER BY ' + keys.map(quote).join(', ') : '') +
          ' LIMIT 1000',
      );
      statement.setReadBigInts(true);
      return statement.all(...params);
    })();
  if (rows.length === 1000) fail(RECORD_LIST_CANDIDATE_LIMIT_MESSAGE);
  return [
    { label: '', key: blank },
    ...rows.map((row) => ({
      label:
        fn.type === 'XF200'
          ? driverPromptTrim(wire(row[resolved.field.id]) ?? '')
          : (wire(row[resolved.field.id], true) ?? ''),
      key: Object.fromEntries(
        local.map((name, index) => [
          name,
          wire(
            row[keys[index]!],
            target.fields.find((field) => field.id === keys[index])?.type === 'CHAR',
          ),
        ]),
      ),
    })),
  ];
}
