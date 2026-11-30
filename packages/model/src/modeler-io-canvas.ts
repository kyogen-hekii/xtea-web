import { modelDocumentSchema, type ModelDocument } from './application';
import {
  boxEdits,
  boxRanges,
  canvasSize,
  difference,
  encodeIOStyle,
  isIOColor,
  maxCanvasStyles,
  maxCanvasText,
  paddingEdits,
  parseIOStyle,
  rebaseRange,
  type IOStyle,
  type SelectionBox,
  type TextEdit,
} from './io-canvas-text';
import type { XmlNode } from './legacy';
import { assertProcedureIOUnreferenced, procedureIOs } from './modeler-procedure-links';
import {
  isNativeXmlText,
  nativeDefinitionHasUnmanagedMetadata,
  nativeDefinitionsOf,
  newNativeDefinition,
  type NativeDefinition,
} from './native-definitions';
import { decodeLegacyEol, encodeLegacyEol } from './system-content';

export type CanvasKind = 'IOPanel' | 'IOSpool';
export type IOCanvas = Extract<NativeDefinition, { kind: CanvasKind }>;
type Field = Extract<NativeDefinition, { kind: 'IOPanelField' | 'IOSpoolField' }>;
export type Style = Extract<NativeDefinition, { kind: 'IOPanelStyle' | 'IOSpoolStyle' }>;
export type CanvasValues = NonNullable<IOCanvas['attributes']>;
export type FieldValues = Field['attributes'] & { IOType?: string };
export const panelTypes = {
  INPUT: '入力',
  REQUIRED: '必須入力',
  OUTPUT: '表示',
  CONTROL: 'GUI項目',
} as const;
const entries = (doc: ModelDocument) => nativeDefinitionsOf(doc).entries;
const persist = (doc: ModelDocument, next: NativeDefinition[]) =>
  modelDocumentSchema.parse({ ...doc, nativeDefinitions: { format: 1, entries: next } });
const order = (key: number) => String(key).padStart(4, '0');
const normalKey = (key: string) => /^\d{3,4}$/.test(key) && !key.startsWith('999');
const nativeKey = (key: string) => /^\d{4}$/.test(key);
const nextKey = (keys: string[]) => {
  const max = keys.reduce((n, key) => (normalKey(key) ? Math.max(n, Number(key)) : n), 0);
  if (max >= 9980) throw new Error('一覧順に空きがありません');
  return order(max + 10);
};
function owner(doc: ModelDocument, index: number) {
  if (doc.kind !== 'design') throw new Error('設計モデルでのみ編集できます');
  const fn = doc.functions[index];
  if (!fn) throw new Error('機能が見つかりません');
  const anchor = fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`;
  if (
    doc.functions.filter((candidate) =>
      fn.sourceNodeId
        ? candidate.sourceNodeId === fn.sourceNodeId
        : !candidate.sourceNodeId && candidate.id === fn.id,
    ).length !== 1
  )
    throw new Error('機能の元定義が曖昧です');
  return anchor;
}
export function ioCanvases(doc: ModelDocument, index: number): IOCanvas[] {
  owner(doc, index);
  return procedureIOs(doc, index).filter(
    (item): item is IOCanvas => item.kind === 'IOPanel' || item.kind === 'IOSpool',
  );
}
function getCanvas(doc: ModelDocument, index: number, id: string): IOCanvas {
  const item = ioCanvases(doc, index).find((entry) => entry.id === id);
  if (!item) throw new Error('キャンバスが見つかりません');
  return item;
}
export const canvasText = (item: IOCanvas) => decodeLegacyEol(item.attributes.ImageText ?? '');
export function canvasFields(doc: ModelDocument, id: string): Field[] {
  return entries(doc)
    .filter(
      (entry): entry is Field =>
        (entry.kind === 'IOPanelField' || entry.kind === 'IOSpoolField') && entry.parentId === id,
    )
    .sort((a, b) => {
      const left = a.attributes.SortKey ?? '',
        right = b.attributes.SortKey ?? '';
      return left < right ? -1 : left > right ? 1 : 0;
    });
}
export function canvasStyles(doc: ModelDocument, id: string): Style[] {
  return entries(doc).filter(
    (entry): entry is Style =>
      (entry.kind === 'IOPanelStyle' || entry.kind === 'IOSpoolStyle') && entry.parentId === id,
  );
}
export const canvasDefaults = (kind: CanvasKind) => ({
  Size: kind === 'IOPanel' ? '100,30' : '200,30',
  Background: kind === 'IOPanel' ? 'WINDOW' : 'WHITE',
});
function valid(values: Record<string, string | undefined>) {
  if (
    Object.entries(values).some(
      ([name, value]) =>
        value !== undefined &&
        (!isNativeXmlText(value) || value.length > (name === 'ImageText' ? maxCanvasText : 20_000)),
    )
  )
    throw new Error('文字数またはXMLで使用できない文字です');
}
function canvasEntry(kind: CanvasKind, parent: string, values: CanvasValues): IOCanvas {
  return { ...newNativeDefinition(kind, parent, values), ioCanvasVersion: 1 };
}
function reservedIOIds(doc: ModelDocument, index: number) {
  const functionId = doc.functions[index]!.id;
  const references = entries(doc).filter((entry) => entry.kind === 'TaskFunctionIO');
  const ids = new Set<string>();
  function remember(attributes: { FunctionID?: string; IOID?: string }) {
    if (attributes.FunctionID === functionId && attributes.IOID) ids.add(attributes.IOID);
  }
  references.forEach(({ attributes }) => remember(attributes));
  if (doc.sourceTree) {
    const visit = (node: XmlNode, path: string) => {
      if (path !== 'System/Task/TaskAction/TaskFunctionIO') remember(node.attributes);
      node.children.forEach((child) => visit(child, `${path}/${child.name}`));
    };
    const root = JSON.parse(doc.sourceTree) as XmlNode;
    visit(root, root.name);
  }
  return ids;
}
export function addCanvas(doc: ModelDocument, index: number, kind: CanvasKind): ModelDocument {
  const anchor = owner(doc, index);
  const siblings = procedureIOs(doc, index);
  const used = reservedIOIds(doc, index);
  siblings.forEach(({ attributes }) => {
    if (attributes.ID) used.add(attributes.ID);
  });
  let id = 1;
  while (used.has(String(id))) id++;
  return persist(doc, [
    ...entries(doc),
    canvasEntry(kind, anchor, {
      ...canvasDefaults(kind),
      ID: String(id),
      Name: kind === 'IOPanel' ? 'フォーム' : '帳票',
      SortKey: nextKey(siblings.map((item) => item.attributes.SortKey ?? '')),
    }),
  ]);
}
export function saveCanvas(
  doc: ModelDocument,
  index: number,
  id: string,
  changes: CanvasValues,
  image?: string,
): ModelDocument {
  const item = getCanvas(doc, index, id);
  if (Object.hasOwn(changes, 'ImageText'))
    throw new Error('画像テキストは専用の編集操作を使用してください');
  const patch = Object.fromEntries(
    Object.entries(changes).filter(
      ([key, value]) => value !== undefined && value !== item.attributes[key as keyof CanvasValues],
    ),
  ) as CanvasValues;
  valid(patch);
  if (patch.ID !== undefined) {
    if (
      !/^[A-Za-z0-9_-]{1,128}$/.test(patch.ID) ||
      patch.ID === '0' ||
      procedureIOs(doc, index).some((other) => other.id !== id && other.attributes.ID === patch.ID)
    )
      throw new Error('入出力IDが無効か重複しています');
    assertProcedureIOUnreferenced(doc, index, id);
    if (reservedIOIds(doc, index).has(patch.ID))
      throw new Error('参照済みの入出力IDは割り当てできません');
  }
  if (patch.Name !== undefined && !patch.Name.trim()) throw new Error('名称を入力してください');
  if (patch.Size !== undefined && !canvasSize(patch.Size))
    throw new Error('サイズは列1〜400,行1〜300です');
  if (patch.SortKey !== undefined && !nativeKey(patch.SortKey))
    throw new Error('順序は4桁の数字です');
  if (patch.Background !== undefined && !isIOColor(patch.Background))
    throw new Error('背景色が未対応です');
  if (
    patch.FontSize &&
    (!/^\d{1,2}$/.test(patch.FontSize) || Number(patch.FontSize) < 8 || Number(patch.FontSize) > 48)
  )
    throw new Error('文字サイズは8〜48です');
  return changeText(
    doc,
    item,
    image === undefined ? [] : difference(canvasText(item), image),
    patch,
  );
}
export function copyCanvas(doc: ModelDocument, index: number, id: string): ModelDocument {
  const source = getCanvas(doc, index, id);
  const added = addCanvas(doc, index, source.kind);
  const next = entries(added);
  const item = next.at(-1)! as IOCanvas;
  const copy = {
    ...item,
    templateSourceId: source.sourceId ?? source.templateSourceId,
    attributes: {
      ...source.attributes,
      ID: item.attributes.ID,
      SortKey: item.attributes.SortKey,
      Name: `${source.attributes.Name ?? ''} コピー`,
    },
  };
  const children = entries(doc)
    .filter((entry) => entry.parentId === id)
    .map((entry) => ({
      ...entry,
      id: crypto.randomUUID(),
      parentId: copy.id,
      sourceId: undefined,
      templateSourceId: entry.sourceId ?? entry.templateSourceId,
    }));
  return persist(doc, [...next.slice(0, -1), copy, ...children]);
}
export function deleteCanvas(doc: ModelDocument, index: number, id: string): ModelDocument {
  getCanvas(doc, index, id);
  assertProcedureIOUnreferenced(doc, index, id);
  return persist(
    doc,
    entries(doc).filter((entry) => entry.id !== id && entry.parentId !== id),
  );
}

function changeText(
  doc: ModelDocument,
  item: IOCanvas,
  edits: TextEdit[],
  patch: CanvasValues = {},
) {
  let text = canvasText(item);
  const previous = canvasStyles(doc, item.id);
  let styles = previous.map((entry) => ({ entry, slot: entry.id }));
  if (edits.length && (styles.length > maxCanvasStyles || text.length > maxCanvasText))
    throw new Error('キャンバスの文字数または書式数が上限を超えています');
  for (const edit of [...edits].reverse()) {
    styles = styles.flatMap(({ entry, slot }) => {
      const parsed = parseIOStyle(entry.attributes.Value ?? '', text.length);
      if (!parsed)
        throw new Error(
          `未対応の書式を確認してから文字を編集してください: ${entry.attributes.Value ?? '(空)'}`,
        );
      const ranges = rebaseRange(parsed, edit);
      if (ranges.length === 1 && ranges[0]!.start === parsed.start && ranges[0]!.end === parsed.end)
        return [{ entry, slot }];
      if (ranges.length !== 1 && nativeDefinitionHasUnmanagedMetadata(doc, entry))
        throw new Error('追加のXML情報を持つ書式は自動で分割・削除できません');
      return ranges.map((range, i) => {
        const attributes = { Value: encodeIOStyle({ ...parsed, ...range }) };
        return {
          slot,
          entry:
            i === 0
              ? { ...entry, attributes }
              : newNativeDefinition(entry.kind, item.id, attributes),
        };
      });
    });
    if (styles.length > maxCanvasStyles) throw new Error('書式数が上限を超えています');
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  }
  if (edits.length) {
    if (text.includes('#EOL#') || text.includes('\r'))
      throw new Error('キャンバスに #EOL# または CR を直接保存できません');
    valid({ ImageText: text });
    patch = { ...patch, ImageText: encodeLegacyEol(text) };
  }
  if (!Object.keys(patch).length) return doc;
  // Keep each original style in its XML slot; place split pieces directly after
  // their original so later overlapping styles still take precedence.
  const slots = new Map(previous.map(({ id }) => [id, [] as Style[]]));
  for (const { slot, entry } of styles) slots.get(slot)!.push(entry);
  return persist(
    doc,
    entries(doc).flatMap((entry) =>
      entry.id === item.id
        ? [{ ...item, attributes: { ...item.attributes, ...patch } }]
        : (slots.get(entry.id) ?? [entry]),
    ),
  );
}
function sizeOf(item: IOCanvas) {
  const size = canvasSize(item.attributes.Size ?? canvasDefaults(item.kind).Size);
  if (!size) throw new Error('未対応のサイズを修正してから配置してください');
  return size;
}
export type StyleChoice = { type: 'UL' } | { type: 'FG' | 'BG'; color: string };
export function formatCanvas(
  doc: ModelDocument,
  index: number,
  id: string,
  box: SelectionBox,
  choice: StyleChoice,
): ModelDocument {
  const item = getCanvas(doc, index, id);
  const text = canvasText(item);
  if (text.length > maxCanvasText) throw new Error('キャンバスの文字数が上限を超えています');
  if (choice.type !== 'UL' && !isIOColor(choice.color)) throw new Error('未対応の色です');
  const size = sizeOf(item);
  const padded = changeText(doc, item, paddingEdits(text, size, box));
  const ranges = boxRanges(canvasText(getCanvas(padded, index, id)), size, box);
  if (canvasStyles(padded, id).length + ranges.length > maxCanvasStyles)
    throw new Error('書式数が上限を超えています');
  const kind = item.kind === 'IOPanel' ? 'IOPanelStyle' : 'IOSpoolStyle';
  return persist(padded, [
    ...entries(padded),
    ...ranges.map((range) =>
      newNativeDefinition(kind, item.id, {
        Value: encodeIOStyle({ ...range, ...choice } as IOStyle),
      }),
    ),
  ]);
}
export function removeCanvasStyle(
  doc: ModelDocument,
  index: number,
  id: string,
  styleId: string,
): ModelDocument {
  getCanvas(doc, index, id);
  if (!canvasStyles(doc, id).some((entry) => entry.id === styleId))
    throw new Error('書式が見つかりません');
  return persist(
    doc,
    entries(doc).filter((entry) => entry.id !== styleId),
  );
}
export function positionCanvas(
  doc: ModelDocument,
  index: number,
  id: string,
  box: SelectionBox,
  value?: string,
): ModelDocument {
  const item = getCanvas(doc, index, id);
  const text = canvasText(item);
  if (text.length > maxCanvasText || (value !== undefined && value.length > 800))
    throw new Error('文字数が上限を超えています');
  return changeText(doc, item, boxEdits(text, sizeOf(item), box, value));
}
export function saveCanvasField(
  doc: ModelDocument,
  index: number,
  id: string,
  values: FieldValues,
  fieldId?: string,
): ModelDocument {
  const item = getCanvas(doc, index, id);
  const fields = canvasFields(doc, id);
  const previous = fields.find((entry) => entry.id === fieldId);
  if (fieldId && !previous) throw new Error('項目が見つかりません');
  const attrs = (previous?.attributes ?? {}) as FieldValues;
  const patch = Object.fromEntries(
    Object.entries(values).filter(
      ([key, value]) => value !== undefined && value !== attrs[key as keyof FieldValues],
    ),
  ) as FieldValues;
  valid(patch);
  if (patch.SortKey !== undefined && !nativeKey(patch.SortKey))
    throw new Error('順序は4桁の数字です');
  if (
    patch.IOType !== undefined &&
    (item.kind !== 'IOPanel' || !Object.hasOwn(panelTypes, patch.IOType))
  )
    throw new Error('未対応の項目タイプです');
  if (!previous) {
    let all = entries(doc);
    if (
      !patch.SortKey &&
      fields.some(
        (field) =>
          /^\d{3}$/.test(field.attributes.SortKey ?? '') && normalKey(field.attributes.SortKey!),
      )
    ) {
      // Older native field lists start with three-digit keys. Convert the regular
      // list in its current display order before appending a four-digit key.
      const normalized = normalizeFields(fields);
      all = all.map((entry) => normalized.get(entry.id) ?? entry);
      patch.SortKey = nextKey(
        [...normalized.values()].map((entry) => entry.attributes.SortKey ?? ''),
      );
    }
    patch.SortKey ??= nextKey(fields.map((field) => field.attributes.SortKey ?? ''));
    if (item.kind === 'IOPanel') patch.IOType ??= 'INPUT';
    return persist(doc, [
      ...all,
      newNativeDefinition(item.kind === 'IOPanel' ? 'IOPanelField' : 'IOSpoolField', id, patch),
    ]);
  }
  return persist(
    doc,
    entries(doc).map((entry) =>
      entry.id === fieldId ? { ...previous, attributes: { ...attrs, ...patch } } : entry,
    ),
  );
}
export function deleteCanvasField(
  doc: ModelDocument,
  index: number,
  id: string,
  fieldId: string,
): ModelDocument {
  getCanvas(doc, index, id);
  if (!canvasFields(doc, id).some((entry) => entry.id === fieldId))
    throw new Error('項目が見つかりません');
  return persist(
    doc,
    entries(doc).filter((entry) => entry.id !== fieldId),
  );
}
export function moveCanvasField(
  doc: ModelDocument,
  index: number,
  id: string,
  fieldId: string,
  delta: -1 | 1,
): ModelDocument {
  getCanvas(doc, index, id);
  const fields = canvasFields(doc, id);
  const i = fields.findIndex((entry) => entry.id === fieldId);
  const a = fields[i],
    b = fields[i + delta];
  if (!a || !b) throw new Error('項目を移動できません');
  const keys = fields.map((entry) => entry.attributes.SortKey ?? '');
  if (!normalKey(keys[i]!) || !normalKey(keys[i + delta]!))
    throw new Error('不正または予約済みの順序は移動できません。順序を編集してください');
  [fields[i], fields[i + delta]] = [b, a];
  const next = normalizeFields(fields);
  return persist(
    doc,
    entries(doc).map((entry) => next.get(entry.id) ?? entry),
  );
}
function normalizeFields(fields: Field[]): Map<string, Field> {
  if (
    fields.some((field) => !/^\d{3,4}$/.test(field.attributes.SortKey ?? '')) ||
    fields.length > 998
  )
    throw new Error('不正な項目順序を修正してください。または項目数の上限を確認してください');
  let n = 0;
  return new Map(
    fields.map((entry) => [
      entry.id,
      normalKey(entry.attributes.SortKey!)
        ? { ...entry, attributes: { ...entry.attributes, SortKey: order((n += 10)) } }
        : entry,
    ]),
  );
}
