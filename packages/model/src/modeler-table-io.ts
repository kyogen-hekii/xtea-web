import { modelDocumentSchema, type ModelDocument, type ModelTable } from './application';
import {
  isNativeXmlText,
  nativeDefinitionHasUnmanagedMetadata,
  nativeDefinitionsOf,
  newNativeDefinition,
  type NativeDefinition,
} from './native-definitions';
import { resolveDesignFunctionProvenance } from './modeler-design-functions';
import { assertProcedureIOUnreferenced } from './modeler-procedure-links';
import { decodeLegacyEol, encodeLegacyEol } from './system-content';

type IO = Extract<NativeDefinition, { kind: 'IOTable' }>;
type IOField = Extract<NativeDefinition, { kind: 'IOTableField' }>;
export type TableIOValues = {
  ID: string;
  TableID: string;
  Position: string;
  NameExtension: string;
  SortKey: string;
  Descriptions: string;
  OpC: string;
  OpR: string;
  OpU: string;
  OpD: string;
};
export const tableIOPositions = ['', 'PRIMARY', 'HEADER', 'DETAIL', 'JOIN'] as const;
/** Modeler.java:25135 decodes IOTable@Descriptions for the textarea; :29340 encodes it on save.
 * IOTableField@Descriptions is a separate, raw field-operation instruction. */
export function tableIOValues(io: IO): TableIOValues {
  return {
    ID: io.attributes.ID ?? '',
    TableID: io.attributes.TableID ?? '',
    Position: io.attributes.Position ?? '',
    NameExtension: io.attributes.NameExtension ?? '',
    SortKey: io.attributes.SortKey ?? '',
    Descriptions: decodeLegacyEol(io.attributes.Descriptions ?? ''),
    OpC: io.attributes.OpC ?? '',
    OpR: io.attributes.OpR ?? '',
    OpU: io.attributes.OpU ?? '',
    OpD: io.attributes.OpD ?? '',
  };
}
/** Modeler.java:37918–37962 warns, but does not forbid, C/U/D on a table in another subsystem.
 * The Read checkbox does not affect the warning. Warn on newly enabled writes, not just the
 * first enabled write, so a second write cannot silently bypass the Web warning. */
export function externalTableIOWriteWarning(
  document: ModelDocument,
  index: number,
  values: TableIOValues,
  previous?: IO,
): boolean {
  const fn = document.functions[index];
  const table = resolveIOTable(document, values.TableID);
  if (!fn || table.status !== 'found') return false;
  const external =
    (fn.group || fn.attributes.SubsystemID || '') !==
    (table.table.group || table.table.attributes.SubsystemID || '');
  return (
    external &&
    (['OpC', 'OpU', 'OpD'] as const).some(
      (op) => values[op] === '+' && previous?.attributes[op] !== '+',
    )
  );
}
const flags = ['OpC', 'OpR', 'OpU', 'OpD'] as const;
const entries = (document: ModelDocument) => nativeDefinitionsOf(document).entries;
function owner(document: ModelDocument, index: number): string {
  if (document.kind !== 'design') throw new Error('設計モデルでのみ編集できます');
  const doc = resolveDesignFunctionProvenance(document);
  const fn = doc.functions[index];
  if (!fn) throw new Error('機能が見つかりません');
  const anchor = fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`;
  if (
    doc.functions.filter(
      (other) =>
        (other.sourceNodeId ? `source-function:${other.sourceNodeId}` : `function:${other.id}`) ===
        anchor,
    ).length !== 1
  )
    throw new Error('機能の識別子が曖昧です');
  return anchor;
}
export function resolveIOTable(
  document: ModelDocument,
  id: string,
): { status: 'found'; table: ModelTable; index: number } | { status: 'missing' | 'ambiguous' } {
  const found = document.tables.flatMap((table, index) =>
    table.id === id ? [{ table, index }] : [],
  );
  return found.length === 1
    ? { status: 'found', ...found[0]! }
    : { status: found.length ? 'ambiguous' : 'missing' };
}
export function functionTableIO(document: ModelDocument, index: number): IO[] {
  const anchor = owner(document, index);
  return entries(document)
    .filter((entry): entry is IO => entry.kind === 'IOTable' && entry.parentId === anchor)
    .sort((a, b) => (a.attributes.SortKey ?? '').localeCompare(b.attributes.SortKey ?? ''));
}
export function tableIOFields(document: ModelDocument, io: IO) {
  const linked = entries(document).filter(
    (entry): entry is IOField => entry.kind === 'IOTableField' && entry.parentId === io.id,
  );
  const target = resolveIOTable(document, io.attributes.TableID ?? '');
  if (target.status !== 'found') return { target, rows: [], orphaned: linked };
  const rows = target.table.fields.map((field) => {
    const matches = linked.filter((entry) => entry.attributes.FieldID === field.id);
    return {
      field,
      matches,
      ambiguous: target.table.fields.filter((candidate) => candidate.id === field.id).length !== 1,
    };
  });
  const orphaned = linked.filter(
    (entry) => !target.table.fields.some((field) => field.id === entry.attributes.FieldID),
  );
  return { target, rows, orphaned };
}
function validate(values: TableIOValues) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(values.ID)) throw new Error('入出力IDが不正です');
  if (!tableIOPositions.includes(values.Position as (typeof tableIOPositions)[number]))
    throw new Error('ポジションが不正です');
  if (!/^\d{1,4}$/.test(values.SortKey)) throw new Error('一覧順は1～4桁の数字です');
  if (
    [values.NameExtension, values.Descriptions].some(
      (text) => text.length > 20000 || !isNativeXmlText(text),
    )
  )
    throw new Error('説明または接尾名に無効な文字があります');
  if (flags.some((key) => !['', '+'].includes(values[key])))
    throw new Error('操作区分は + または空欄です');
}
function put(document: ModelDocument, next: NativeDefinition[]): ModelDocument {
  return modelDocumentSchema.parse({
    ...document,
    nativeDefinitions: { format: 1, entries: next },
  });
}
export function saveTableIO(
  document: ModelDocument,
  functionIndex: number,
  values: TableIOValues,
  entryId?: string,
): ModelDocument {
  document = resolveDesignFunctionProvenance(document);
  const anchor = owner(document, functionIndex);
  validate(values);
  if (resolveIOTable(document, values.TableID).status !== 'found')
    throw new Error('テーブルIDが不明または曖昧です');
  const all = entries(document);
  const old = entryId
    ? all.find(
        (entry): entry is IO =>
          entry.id === entryId && entry.kind === 'IOTable' && entry.parentId === anchor,
      )
    : undefined;
  if (entryId && !old) throw new Error('入出力が見つかりません');
  if (old && values.TableID !== old.attributes.TableID)
    throw new Error('テーブル変更はできません。別の入出力を追加してください');
  if (
    all.some(
      (entry) =>
        entry.parentId === anchor &&
        ['IOTable', 'IOPanel', 'IOWebPage', 'IOSpool'].includes(entry.kind) &&
        entry.id !== entryId &&
        (entry.attributes as { ID?: string }).ID === values.ID,
    )
  )
    throw new Error('機能内の入出力IDが重複しています');
  if (
    old &&
    old.attributes.ID !== values.ID &&
    all.some(
      (entry) =>
        entry.kind === 'TaskFunctionIO' &&
        entry.attributes.FunctionID === document.functions[functionIndex]!.id &&
        entry.attributes.IOID === old.attributes.ID,
    )
  )
    throw new Error('業務から参照中の入出力IDは変更できません');
  if (old && old.attributes.ID !== values.ID)
    assertProcedureIOUnreferenced(document, functionIndex, old.id);
  const attrs = {
    ...old?.attributes,
    ...values,
    Descriptions: encodeLegacyEol(values.Descriptions),
  };
  if (old)
    return put(
      document,
      all.map((entry) => (entry.id === old.id ? { ...old, attributes: attrs } : entry)),
    );
  // Original Modeler.java:25565–25585 defaults to Read and includes every table field.
  const io = newNativeDefinition('IOTable', anchor, attrs);
  const table = resolveIOTable(document, values.TableID);
  if (table.status !== 'found') throw new Error('テーブルが見つかりません');
  return put(document, [
    ...all,
    io,
    ...table.table.fields.map((field) =>
      newNativeDefinition('IOTableField', io.id, { FieldID: field.id, Descriptions: '' }),
    ),
  ]);
}
export function newTableIOValues(
  document: ModelDocument,
  functionIndex: number,
  tableId: string,
): TableIOValues {
  const anchor = owner(document, functionIndex);
  if (resolveIOTable(document, tableId).status !== 'found')
    throw new Error('テーブルIDが不明または曖昧です');
  const siblings = entries(document).filter(
    (entry) =>
      entry.parentId === anchor &&
      ['IOTable', 'IOPanel', 'IOWebPage', 'IOSpool'].includes(entry.kind),
  );
  const used = new Set(siblings.map((entry) => (entry.attributes as { ID?: string }).ID));
  let number = 1;
  while (used.has(String(number))) number++;
  const keys = siblings
    .map((entry) => Number((entry.attributes as { SortKey?: string }).SortKey))
    .filter((key) => Number.isSafeInteger(key) && key >= 0);
  const next = Math.max(0, ...keys) + 10;
  if (next > 9999) throw new Error('一覧順が上限です');
  return {
    ID: String(number),
    TableID: tableId,
    Position: '',
    NameExtension: '',
    SortKey: String(next).padStart(4, '0'),
    Descriptions: '',
    OpC: '',
    OpR: '+',
    OpU: '',
    OpD: '',
  };
}
function exact(document: ModelDocument, index: number, entryId: string) {
  const io = functionTableIO(document, index).find((item) => item.id === entryId);
  if (!io) throw new Error('入出力が見つかりません');
  return io;
}
export function copyTableIO(
  document: ModelDocument,
  index: number,
  entryId: string,
): ModelDocument {
  const io = exact(document, index, entryId);
  const values = newTableIOValues(document, index, io.attributes.TableID ?? '');
  const all = entries(document);
  const copy = newNativeDefinition('IOTable', io.parentId, {
    ...io.attributes,
    ID: values.ID,
    SortKey: values.SortKey,
  });
  const source = io.sourceId ?? io.templateSourceId;
  const template = source ? { templateSourceId: source } : {};
  const children = all
    .filter((item) => item.parentId === io.id)
    .map(
      (item) =>
        ({
          ...item,
          id: crypto.randomUUID(),
          parentId: copy.id,
          sourceId: undefined,
          templateSourceId: item.sourceId ?? item.templateSourceId,
          attributes: { ...item.attributes },
        }) as NativeDefinition,
    );
  return put(document, [...all, { ...copy, ...template }, ...children]);
}
export function deleteTableIO(
  document: ModelDocument,
  index: number,
  entryId: string,
): ModelDocument {
  const io = exact(document, index, entryId);
  const fn = document.functions[index]!;
  if (
    document.functions.filter((item) => item.id === fn.id).length !== 1 ||
    entries(document).some(
      (entry) =>
        entry.kind === 'TaskFunctionIO' &&
        entry.attributes.FunctionID === fn.id &&
        entry.attributes.IOID === io.attributes.ID,
    )
  )
    throw new Error('業務から参照中、または機能IDが曖昧な入出力は削除できません');
  assertProcedureIOUnreferenced(document, index, io.id);
  const removed = new Set([io.id]);
  for (const entry of entries(document)) if (removed.has(entry.parentId)) removed.add(entry.id);
  return put(
    document,
    entries(document).filter((entry) => !removed.has(entry.id)),
  );
}
export function setTableIOField(
  document: ModelDocument,
  index: number,
  entryId: string,
  fieldId: string,
  description: string,
): ModelDocument {
  const io = exact(document, index, entryId);
  if (!isNativeXmlText(description) || description.length > 20000)
    throw new Error('操作指示に無効な文字があります');
  const rows = tableIOFields(document, io);
  if (rows.target.status !== 'found') throw new Error('テーブルが不明または曖昧です');
  const row = rows.rows.find((item) => item.field.id === fieldId);
  if (!row || row.ambiguous || row.matches.length > 1)
    throw new Error('項目IDが不明または曖昧です');
  const all = entries(document);
  if (row.matches.length)
    return put(
      document,
      all.map((entry) =>
        entry.id === row.matches[0]!.id
          ? {
              ...row.matches[0]!,
              attributes: { ...row.matches[0]!.attributes, Descriptions: description },
            }
          : entry,
      ),
    );
  return description
    ? put(document, [
        ...all,
        newNativeDefinition('IOTableField', io.id, { FieldID: fieldId, Descriptions: description }),
      ])
    : document;
}
/** IOTableField has no native SortKey or incoming business reference; order is XML child order. */
export function editTableIOFieldStructure(
  document: ModelDocument,
  index: number,
  ioId: string,
  fieldId: string,
  operation: 'add' | 'delete' | -1 | 1,
) {
  const io = exact(document, index, ioId);
  const linked = tableIOFields(document, io);
  const all = entries(document);
  const siblings = all.filter(
    (entry): entry is IOField => entry.kind === 'IOTableField' && entry.parentId === io.id,
  );
  const matches = siblings.filter((entry) => entry.attributes.FieldID === fieldId);
  if (operation === 'add') {
    if (
      linked.target.status !== 'found' ||
      !linked.rows.some((row) => row.field.id === fieldId && !row.ambiguous) ||
      matches.length
    )
      throw new Error('項目の参照が不明・重複、または既に存在しています。');
    return put(document, [
      ...all,
      newNativeDefinition('IOTableField', io.id, { FieldID: fieldId, Descriptions: '' }),
    ]);
  }
  if (matches.length !== 1) throw new Error('項目操作指示が不明・重複しています。');
  const item = matches[0]!;
  if (operation === 'delete') {
    if (nativeDefinitionHasUnmanagedMetadata(document, item))
      throw new Error('追加のXML情報を持つ項目操作を削除できません。');
    return put(
      document,
      all.filter((entry) => entry.id !== item.id),
    );
  }
  const other = siblings[siblings.indexOf(item) + operation];
  if (!other) throw new Error('これ以上移動できません。');
  return put(
    document,
    all.map((entry) => (entry.id === item.id ? other : entry.id === other.id ? item : entry)),
  );
}

export type TableIOUse = {
  io: IO;
  owners: number[];
  tableIndex?: number;
  targetStatus: 'found' | 'missing' | 'ambiguous';
  internal?: boolean;
  operations: string;
};

/** Index by canonical identities. Raw business TableID resolves only when unique. */
export function tableIOUseIndex(document: ModelDocument): Map<string, TableIOUse[]> {
  const doc = resolveDesignFunctionProvenance(document);
  const ownerIndex = new Map<string, number[]>();
  const tableIndex = new Map<string, number[]>();
  function add(map: Map<string, number[]>, key: string, index: number) {
    const list = map.get(key);
    if (list) list.push(index);
    else map.set(key, [index]);
  }
  doc.functions.forEach((fn, index) =>
    add(
      ownerIndex,
      fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`,
      index,
    ),
  );
  doc.tables.forEach((table, index) => add(tableIndex, table.id, index));
  const byTable = new Map<string, TableIOUse[]>();
  for (const io of entries(doc)) {
    if (io.kind !== 'IOTable') continue;
    const id = io.attributes.TableID ?? '';
    const targets = id ? (tableIndex.get(id) ?? []) : [];
    const index = targets.length === 1 ? targets[0] : undefined;
    const table = index === undefined ? undefined : doc.tables[index];
    const owners = ownerIndex.get(io.parentId) ?? [];
    const fn = owners.length === 1 ? doc.functions[owners[0]!] : undefined;
    const internal =
      fn && table
        ? (fn.group || fn.attributes.SubsystemID || '') ===
          (table.group || table.attributes.SubsystemID || '')
        : undefined;
    const use: TableIOUse = {
      io,
      owners,
      tableIndex: index,
      targetStatus: table ? 'found' : targets.length ? 'ambiguous' : 'missing',
      internal,
      operations: flags
        .filter((key) => io.attributes[key] === '+')
        .map((key) => key.slice(2))
        .join(''),
    };
    const list = byTable.get(id);
    if (list) list.push(use);
    else byTable.set(id, [use]);
  }
  return byTable;
}

export function tableIOUses(document: ModelDocument, tableId: string) {
  return tableIOUseIndex(document).get(tableId) ?? [];
}
