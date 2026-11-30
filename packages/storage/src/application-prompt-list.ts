import type { DatabaseSync } from 'node:sqlite';
import {
  promptListDefinition,
  unpadChar,
  driverPromptTrim,
  sourceField,
  type ModelDocument,
  type ModelTable,
  type ModelFunction,
  type PromptListMap,
} from '@xtea/model';
import { quoteIdentifier as quote } from './application-store';
import {
  assertRuntimeReadFields,
  externalReferenceRows,
  referenceTable,
} from './application-reference-table';
import { orderedExpression, registerQueryFunctions } from './application-sql';
import { normalizeFieldValue } from './application-record-values';
import { userVariantChoices } from './application-field-options';
import { StorageError } from './errors';

function fail(message: string): never {
  throw new StorageError(message, 422);
}

/** Never accepts a caller-provided table/alias/options; ownership comes from the active function. */
export function filterPromptLists(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
): PromptListMap {
  const result: PromptListMap = {};
  // Identical PostgreSQL projections in one request share one candidate read.
  // LIST0 still has its own DISTINCT semantics, separate from LIST1/2.
  const remoteChoices = new Map<string, { value: unknown }[]>();
  fn.filters.forEach((filter, index) => {
    const resolved = sourceField(document, table, filter.source);
    if (!resolved) fail('候補の検索項目がありません: ' + filter.source);
    let definition;
    try {
      definition = promptListDefinition(resolved.field, filter.options);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    if (!definition) return;
    const qualifier = filter.source.includes('.') ? filter.source.split('.')[0]! : table.id;
    if (
      qualifier !== table.id &&
      table.references.filter((ref) => (ref.alias || ref.target) === qualifier).length !== 1
    )
      fail('候補一覧の参照別名が一意ではありません: ' + filter.source);
    let items;
    if (definition.source === 'kubun') {
      // Unlike record-form choices, the original filter preserves duplicate codes and empty lists.
      items = userVariantChoices(db, document, definition.id, true);
    } else if (definition.source === 'values' || definition.source === 'boolean') {
      items = definition.values.map((value, index) => ({
        value,
        label: definition.source === 'boolean' ? (index ? 'いいえ' : 'はい') : value,
      }));
    } else {
      if (resolved.field.virtual)
        fail(
          '候補一覧の仮想項目（仮想SQL、D8）は未対応です。LIST1/2の固定候補にはKUBUNまたはVALUESを使用できます: ' +
            filter.source,
        );
      if (definition.mode !== 'assist' && (qualifier === table.id || !resolved.reference))
        fail('PROMPT_LIST1/2には参照項目、KUBUNまたはVALUESを指定してください: ' + filter.source);
      assertRuntimeReadFields(db, document, resolved.table, [resolved.field.id]);
      const distinct = definition.mode === 'assist';
      const remoteKey = JSON.stringify([resolved.table.id, resolved.field.id, distinct]);
      let external = remoteChoices.get(remoteKey);
      if (!external) {
        external = externalReferenceRows(db, document, resolved.table, {
          fields: [resolved.field.id],
          order: [{ field: resolved.field.id }],
          distinct,
          limit: 1001,
        })?.map((row) => {
          const value = row[resolved.field.id];
          if (value === undefined || value instanceof Uint8Array)
            fail('候補一覧の外部DB項目を文字列に変換できません: ' + filter.source);
          return { value };
        });
        if (external) remoteChoices.set(remoteKey, external);
      }
      const rows =
        external ??
        (() => {
          registerQueryFunctions(db);
          const column = quote(resolved.field.id);
          const statement = db.prepare(
            'SELECT ' +
              (definition.mode === 'assist' ? 'DISTINCT ' : '') +
              column +
              ' AS value FROM ' +
              referenceTable(db, document, resolved.table) +
              ' ORDER BY ' +
              orderedExpression(resolved.field, column) +
              ' LIMIT 1001',
          );
          statement.setReadBigInts(true);
          return statement.all();
        })();
      if (rows.length > 1000)
        fail('候補は1000件までです。候補を省略せず処理を中止しました: ' + filter.source);
      // XFTableOperator.getValueOf maps SQL NULL to ""; labels use Java String.trim().
      items = rows.map((row) => {
        const value = row.value == null ? '' : driverPromptTrim(String(row.value));
        return { value, label: value };
      });
    }
    if (items.length > 1000) fail('候補は1000件までです: ' + filter.source);
    result[String(index)] = {
      mode: definition.mode,
      source: definition.source,
      items: items
        .filter((item) => definition.mode !== 'required' || item.value !== '')
        .map((item) => {
          const value =
            item.value === ''
              ? ''
              : normalizeFieldValue({ ...resolved.field, nullable: true }, item.value)!;
          return { ...item, value: resolved.field.type === 'CHAR' ? unpadChar(value) : value };
        }),
    };
  });
  return result;
}

/** Shared by all query paths, including retained dialogs and XF300 tab searches. */
export function promptListValue(list: PromptList | undefined, value: string, explicit: boolean) {
  if (!list || list.mode === 'assist') return value;
  if (!explicit && value === '') {
    return list.mode === 'required' ? (list.items[0]?.value ?? '') : '';
  }
  if ((list.mode === 'optional' || list.mode === 'boolean') && value === '') return '';
  if (
    (list.mode === 'required' && value === '') ||
    !list.items.some((item) => item.value === value)
  )
    fail('定義された候補から選択してください。');
  return value;
}

type PromptList = PromptListMap[string];
