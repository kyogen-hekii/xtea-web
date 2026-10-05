import { modelDocumentSchema, type ModelDocument } from './application';
import { assertProcedureIOUnreferenced } from './modeler-procedure-links';
import {
  isNativeXmlText,
  nativeDefinitionsOf,
  newNativeDefinition,
  type NativeDefinition,
} from './native-definitions';

type Page = Extract<NativeDefinition, { kind: 'IOWebPage' }>;
type Field = Extract<NativeDefinition, { kind: 'IOWebPageField' }>;
export type WebPageValues = {
  ID: string;
  Name: string;
  SortKey: string;
  Descriptions: string;
  FileName: string;
};
export type WebFieldValues = {
  Name: string;
  Label: string;
  IOType: string;
  Descriptions: string;
  SortKey: string;
};
export const webFieldTypes = ['INPUT', 'REQUIRED', 'OUTPUT', 'CONTROL'] as const;
const entries = (doc: ModelDocument) => nativeDefinitionsOf(doc).entries;
function owner(doc: ModelDocument, index: number) {
  if (doc.kind !== 'design') throw new Error('設計モデルでのみ編集できます');
  const fn = doc.functions[index];
  if (!fn) throw new Error('機能が見つかりません');
  const anchor = fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`;
  if (
    doc.functions.filter(
      (item) =>
        (item.sourceNodeId ? `source-function:${item.sourceNodeId}` : `function:${item.id}`) ===
        anchor,
    ).length !== 1
  )
    throw new Error('機能の元定義が曖昧です');
  return anchor;
}
const ordered = <T extends Page | Field>(list: T[]) =>
  list.sort((a, b) => (a.attributes.SortKey ?? '').localeCompare(b.attributes.SortKey ?? ''));
export function webPages(doc: ModelDocument, index: number): Page[] {
  const anchor = owner(doc, index);
  return ordered(
    entries(doc).filter((e): e is Page => e.kind === 'IOWebPage' && e.parentId === anchor),
  );
}
export function webFields(doc: ModelDocument, pageId: string): Field[] {
  return ordered(
    entries(doc).filter((e): e is Field => e.kind === 'IOWebPageField' && e.parentId === pageId),
  );
}
function page(doc: ModelDocument, index: number, id: string): Page {
  const result = webPages(doc, index).find((e) => e.id === id);
  if (!result) throw new Error('Webページが見つかりません');
  return result;
}
function text(values: Record<string, string>) {
  if (Object.values(values).some((s) => s.length > 20000 || !isNativeXmlText(s)))
    throw new Error('文字数またはXMLで使用できない文字です');
}
function persist(doc: ModelDocument, next: NativeDefinition[]): ModelDocument {
  return modelDocumentSchema.parse({ ...doc, nativeDefinitions: { format: 1, entries: next } });
}
export function saveWebPage(
  doc: ModelDocument,
  index: number,
  values: WebPageValues,
  entryId?: string,
): ModelDocument {
  const anchor = owner(doc, index);
  text(values);
  const current = entryId ? page(doc, index, entryId) : undefined;
  if (
    (!/^[A-Za-z0-9_-]{1,128}$/.test(values.ID) && values.ID !== current?.attributes.ID) ||
    (!values.Name.trim() && values.Name !== current?.attributes.Name)
  )
    throw new Error('IDまたはページ名を確認してください');
  const siblings = entries(doc).filter(
    (e) => e.parentId === anchor && ['IOWebPage', 'IOPanel', 'IOSpool', 'IOTable'].includes(e.kind),
  );
  if (
    values.ID !== current?.attributes.ID &&
    siblings.some((e) => e.id !== entryId && (e.attributes as { ID?: string }).ID === values.ID)
  )
    throw new Error('同じ入出力IDが既にあります');
  if (
    current &&
    current.attributes.ID !== values.ID &&
    entries(doc).some(
      (e) =>
        e.kind === 'TaskFunctionIO' &&
        e.attributes.FunctionID === doc.functions[index]!.id &&
        e.attributes.IOID === current.attributes.ID,
    )
  )
    throw new Error('業務に参照されている入出力IDは変更できません');
  if (current && current.attributes.ID !== values.ID)
    assertProcedureIOUnreferenced(doc, index, current.id);
  if (!current && !values.SortKey) {
    const max = siblings.reduce(
      (n, e) =>
        Math.max(
          n,
          /^\d{1,4}$/.test((e.attributes as { SortKey?: string }).SortKey ?? '')
            ? Number((e.attributes as { SortKey?: string }).SortKey)
            : 0,
        ),
      0,
    );
    values = { ...values, SortKey: String(max + 10).padStart(4, '0') };
  }
  const next = current
    ? entries(doc).map((e) =>
        e.id === current.id ? { ...current, attributes: { ...current.attributes, ...values } } : e,
      )
    : [...entries(doc), newNativeDefinition('IOWebPage', anchor, values)];
  return persist(doc, next as NativeDefinition[]);
}
export function copyWebPage(
  doc: ModelDocument,
  index: number,
  pageId: string,
  id: string,
): ModelDocument {
  const source = page(doc, index, pageId);
  const saved = saveWebPage(doc, index, {
    ID: id,
    Name: (source.attributes.Name ?? '') + ' コピー',
    SortKey: '',
    Descriptions: source.attributes.Descriptions ?? '',
    FileName: source.attributes.FileName ?? '',
  });
  const added = entries(saved).at(-1)! as Page;
  const copy = { ...added, templateSourceId: source.sourceId ?? source.templateSourceId } as Page;
  const fields = webFields(doc, source.id).map(
    (field) =>
      ({
        ...field,
        id: crypto.randomUUID(),
        parentId: copy.id,
        sourceId: undefined,
        templateSourceId: field.sourceId ?? field.templateSourceId,
        attributes: { ...field.attributes },
      }) as Field,
  );
  return persist(saved, [...entries(saved).slice(0, -1), copy, ...fields]);
}
export function deleteWebPage(doc: ModelDocument, index: number, pageId: string): ModelDocument {
  const target = page(doc, index, pageId);
  if (
    entries(doc).some(
      (e) =>
        e.kind === 'TaskFunctionIO' &&
        e.attributes.FunctionID === doc.functions[index]!.id &&
        e.attributes.IOID === target.attributes.ID,
    )
  )
    throw new Error('業務に参照されている入出力は削除できません');
  assertProcedureIOUnreferenced(doc, index, target.id);
  return persist(
    doc,
    entries(doc).filter((e) => e.id !== pageId && e.parentId !== pageId),
  );
}
function normalize(fields: Field[]): Field[] {
  let n = 0;
  return fields.map((field) => {
    const key = field.attributes.SortKey ?? '';
    // Imported invalid values remain visible; the Modeler preserves the 9990–9999 tail.
    if (/^999[0-9]$/.test(key) || (key && !/^\d{4}$/.test(key))) return field;
    n += 10;
    return { ...field, attributes: { ...field.attributes, SortKey: String(n).padStart(4, '0') } };
  });
}
export function saveWebField(
  doc: ModelDocument,
  index: number,
  pageId: string,
  values: WebFieldValues,
  fieldId?: string,
): ModelDocument {
  page(doc, index, pageId);
  text(values);
  const previous = fieldId ? webFields(doc, pageId).find((f) => f.id === fieldId) : undefined;
  if (fieldId && !previous) throw new Error('項目が見つかりません');
  if (
    (!values.Name.trim() && values.Name !== previous?.attributes.Name) ||
    (values.IOType &&
      !(webFieldTypes as readonly string[]).includes(values.IOType) &&
      values.IOType !== previous?.attributes.IOType)
  )
    throw new Error('項目名または項目タイプを確認してください');
  if (!previous && !values.SortKey) {
    const max = webFields(doc, pageId).reduce((n, item) => {
      const key = item.attributes.SortKey ?? '';
      return /^\d{4}$/.test(key) && Number(key) < 9990 ? Math.max(n, Number(key)) : n;
    }, 0);
    if (max >= 9980) throw new Error('通常項目の一覧順に空きがありません');
    values = { ...values, SortKey: String(max + 10).padStart(4, '0') };
  }
  const field = previous
    ? { ...previous, attributes: { ...previous.attributes, ...values } }
    : newNativeDefinition('IOWebPageField', pageId, values);
  const all = entries(doc);
  const list = ordered([
    ...all.filter(
      (e): e is Field => e.kind === 'IOWebPageField' && e.parentId === pageId && e.id !== fieldId,
    ),
    field,
  ]);
  const updated = normalize(list);
  return persist(doc, [
    ...all.filter((e) => !(e.kind === 'IOWebPageField' && e.parentId === pageId)),
    ...updated,
  ]);
}
export function deleteWebField(
  doc: ModelDocument,
  index: number,
  pageId: string,
  fieldId: string,
): ModelDocument {
  page(doc, index, pageId);
  if (!webFields(doc, pageId).some((e) => e.id === fieldId))
    throw new Error('項目が見つかりません');
  const remaining = normalize(webFields(doc, pageId).filter((e) => e.id !== fieldId));
  return persist(doc, [
    ...entries(doc).filter((e) => !(e.kind === 'IOWebPageField' && e.parentId === pageId)),
    ...remaining,
  ]);
}
export function moveWebField(
  doc: ModelDocument,
  index: number,
  pageId: string,
  fieldId: string,
  delta: -1 | 1,
): ModelDocument {
  page(doc, index, pageId);
  const fields = webFields(doc, pageId);
  const at = fields.findIndex((e) => e.id === fieldId);
  if (at < 0 || at + delta < 0 || at + delta >= fields.length)
    throw new Error('項目を移動できません');
  [fields[at], fields[at + delta]] = [fields[at + delta]!, fields[at]!];
  const updated = normalize(fields);
  return persist(doc, [
    ...entries(doc).filter((e) => !(e.kind === 'IOWebPageField' && e.parentId === pageId)),
    ...updated,
  ]);
}
