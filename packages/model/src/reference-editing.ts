import {
  primaryKey,
  sourceField,
  type ModelDocument,
  type ModelTable,
  type ModelReference,
  type ModelKey,
} from './application';
import type { XmlNode } from './legacy';

/** Pre-E08 runtime keys had no node identity, but retained the full native projection.
 * Recover only reciprocal unique matches of Type, ordered Fields and ALL unknown attributes.
 * No positional/partial fallback: unmatched or ambiguous keys stay usable canonically, but a
 * native exporter must refuse unresolved provenance rather than lose/reassign child trees.
 * Run independently of the Order migration marker (order-only saves may already carry it).
 */
export function hydrateRuntimeKeyIdentities(document: ModelDocument): ModelDocument {
  if (
    document.kind !== 'runtime' ||
    !document.sourceTree ||
    !document.tables.some((table) => table.keys.some((key) => key.id === undefined))
  )
    return document;
  let root: XmlNode;
  try {
    root = JSON.parse(document.sourceTree) as XmlNode;
  } catch {
    return document;
  }
  if (!Array.isArray(root?.children)) return document;
  const signature = (key: Pick<ModelKey, 'type' | 'fields' | 'attributes'>) =>
    JSON.stringify([
      key.type,
      key.fields,
      Object.entries(key.attributes ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ]);
  return {
    ...document,
    tables: document.tables.map((table) => {
      const owners = root.children.filter(
        (node) => node.name === 'Table' && node.id === table.sourceNodeId,
      );
      if (owners.length !== 1 || !Array.isArray(owners[0]!.children)) return table;
      const original = owners[0]!.children.filter((node) => node.name === 'Key');
      const sources = original.map((node) => ({
        node,
        signature: signature({
          type: node.attributes.Type ?? '',
          // Match the legacy importer's token projection, not a raw Fields string.
          fields: (node.attributes.Fields ?? '')
            .split(/[;,]/)
            .map((field) => field.trim())
            .filter(Boolean),
          attributes: Object.fromEntries(
            Object.entries(node.attributes).filter(([name]) => !['Type', 'Fields'].includes(name)),
          ),
        }),
      }));
      const claimed = new Set(table.keys.flatMap((key) => (key.id === undefined ? [] : [key.id])));
      const missing = table.keys.filter((key) => key.id === undefined);
      return {
        ...table,
        keys: table.keys.map((key) => {
          if (key.id !== undefined) return key;
          const projected = signature(key);
          const matches = sources.filter((source) => source.signature === projected);
          if (
            matches.length !== 1 ||
            missing.filter((item) => signature(item) === projected).length !== 1 ||
            claimed.has(matches[0]!.node.id) ||
            original.filter((node) => node.id === matches[0]!.node.id).length !== 1
          )
            return key;
          return { ...key, id: matches[0]!.node.id };
        }),
      };
    }),
  };
}

/** DIM:838–843: native runtime XK uses direction suffixes; canonical component metadata
 * keeps the direction separate from field identity (including E02-created keys). */
export function runtimeKeyFieldTokens(key: ModelKey): string[] {
  return key.fields.map((field, index) =>
    key.type === 'XK' && key.components
      ? field + (key.components[index]?.ascDesc === 'D' ? '(D)' : '(A)')
      : field,
  );
}

/** DIM:838–843/1691–1698: XK suffixes describe direction, not field IDs;
 * a bare member is ascending. Unknown suffixes remain unresolved, never normalized. */
export function runtimeKeyProjection(
  type: string,
  fields: string[],
): Pick<ModelKey, 'fields' | 'components'> {
  if (type !== 'XK' || !fields.some((field) => /\([AD]\)$/.test(field))) return { fields };
  const members = fields.map((field) => field.replace(/\([AD]\)$/, ''));
  return {
    fields: members,
    components: members.map((field, index) => ({
      field,
      ascDesc: fields[index]!.endsWith('(D)') ? 'D' : 'A',
    })),
  };
}

/** Native Order is a string sort (XFUtility.getSortedListModel), stable on ties. */
export function nativeReferenceOrder<T extends { attributes: Record<string, string> }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    const left = a.attributes.Order ?? '';
    const right = b.attributes.Order ?? '';
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

/** Canonical array order owns execution. Explicit moves rewrite only native Order. */
export function moveReference(table: ModelTable, index: number, direction: -1 | 1): ModelTable {
  const next = index + direction;
  if (next < 0 || next >= table.references.length) return table;
  const references = [...table.references];
  [references[index], references[next]] = [references[next]!, references[index]!];
  return {
    ...table,
    references: references.map((ref, i) => ({
      ...ref,
      attributes: { ...ref.attributes, Order: String((i + 1) * 10).padStart(4, '0') },
    })),
  };
}

export function newReference(id: string, table: ModelTable, target: ModelTable): ModelReference {
  return {
    id,
    target: target.id,
    alias: '',
    fields: primaryKey(table).map((field) => table.id + '.' + field),
    targetFields: [],
    displayFields: [],
    enforce: false,
    attributes: {
      Order: String((table.references.length + 1) * 10).padStart(4, '0'),
      Optional: 'F',
    },
  };
}

export type ReferenceProblem = { path: string; message: string; severity: 'error' | 'warning' };
export function referenceDependencyFields(table: ModelTable, ref: ModelReference): string[] {
  const alias = ref.alias || ref.target;
  return table.references.flatMap((item) =>
    item.fields
      .filter((source) => source.startsWith(alias + '.'))
      .map((source) => source.slice(alias.length + 1)),
  );
}

/** Required prior-alias key columns join the explicit fetched set, without fetching unrelated fields. */
export function referenceFetchedFields(
  document: ModelDocument,
  table: ModelTable,
  ref: ModelReference,
): string[] {
  const target = document.tables.find((item) => item.id === ref.target);
  return [
    ...new Set([
      ...ref.displayFields,
      ...(ref.targetFields.length ? ref.targetFields : target ? primaryKey(target) : []),
      ...referenceDependencyFields(table, ref),
    ]),
  ];
}

/** Pure key-shape checks shared by ordinary editing and D11(c) publication.
 * Sizes remain ordinary warnings; a contextual enforced branch must promote
 * them to publication errors because it cannot validate values using one user. */
export function referenceKeyShapeProblems(
  document: ModelDocument,
  table: ModelTable,
  ref: ModelReference,
): ReferenceProblem[] {
  const problems: ReferenceProblem[] = [];
  const add = (path: string, message: string, severity: ReferenceProblem['severity'] = 'error') =>
    problems.push({ path, message, severity });
  const family = (type: string) =>
    /^(CHAR|VARCHAR|TEXT|CLOB)$/.test(type)
      ? 'STRING'
      : /^(INTEGER|BIGINT|SMALLINT|NUMERIC|DECIMAL|FLOAT|DOUBLE|REAL)$/.test(type)
        ? 'NUMBER'
        : type;
  const target = document.tables.find((item) => item.id === ref.target);
  if (!target) add('target', '参照先テーブルがありません: ' + ref.target);
  const keys = ref.targetFields.length ? ref.targetFields : target ? primaryKey(target) : [];
  if (!keys.length || keys.length !== ref.fields.length)
    add('fields', '複合参照キーの対応数が一致しません。');
  if (new Set(keys).size !== keys.length) add('targetFields', '参照先キーが重複しています。');
  ref.fields.forEach((source, i) => {
    const resolved = sourceField(document, table, source);
    if (!resolved) add('fields', '参照元項目がありません: ' + source);
    const field = target?.fields.find((item) => item.id === keys[i]);
    if (!field) add('targetFields', '参照先キー項目がありません: ' + (keys[i] ?? ''));
    if (field?.virtual) add('targetFields', '参照先キーに仮想項目は使えません。');
    if (resolved && field) {
      if (family(resolved.field.type) !== family(field.type))
        add('fields', '参照キーの型が一致しません: ' + source + ' → ' + field.id);
      if (resolved.field.size !== field.size || resolved.field.scale !== field.scale)
        add(
          'fields',
          '参照キーの桁数・小数桁が一致しません: ' + source + ' → ' + field.id,
          'warning',
        );
    }
  });
  return problems;
}
/** Save accepts incomplete drafts; apply and runtime require resolved mappings. */
export function referenceProblems(document: ModelDocument, table: ModelTable): ReferenceProblem[] {
  const problems: ReferenceProblem[] = [];
  const add = (
    ref: ModelReference,
    path: string,
    message: string,
    severity: 'error' | 'warning' = 'error',
  ) => problems.push({ path: `references[${ref.id}].${path}`, message, severity });
  const aliases = table.references.map((ref) => ref.alias || ref.target);
  const edges = new Map<number, number[]>();
  table.references.forEach((ref, index) => {
    const alias = ref.alias || ref.target;
    if (table.references.filter((item) => item.id === ref.id).length !== 1)
      add(ref, 'id', '参照IDが重複しています。');
    if (ref.attributes.Acyclic && !['true', 'false'].includes(ref.attributes.Acyclic))
      add(ref, 'Acyclic', '循環禁止 Acyclic は true/false で指定してください。');
    if (
      ref.attributes.Acyclic === 'true' &&
      (ref.target !== table.id ||
        ref.fields.some((source) => source.includes('.') && !source.startsWith(table.id + '.')))
    )
      add(ref, 'Acyclic', '循環禁止は主テーブルへの自己参照に指定してください。');
    if (!alias || alias === table.id || aliases.filter((value) => value === alias).length !== 1)
      add(ref, 'alias', '参照別名が空・重複、または主テーブルと衝突しています: ' + alias);
    if (/[.\s]/.test(alias)) add(ref, 'alias', '参照別名に空白・ピリオドは使用できません。');
    const target = document.tables.find((item) => item.id === ref.target);
    for (const problem of referenceKeyShapeProblems(document, table, ref))
      add(ref, problem.path, problem.message, problem.severity);
    ref.fields.forEach((source) => {
      const qualifier = source.includes('.') ? source.split('.')[0] : table.id;
      if (qualifier !== table.id) {
        const dependency = aliases.indexOf(qualifier!);
        if (dependency >= 0) {
          edges.set(index, [...(edges.get(index) ?? []), dependency]);
          if (dependency >= index)
            add(ref, 'fields', '参照元の別名は先行する参照にしてください: ' + qualifier);
          const prior = table.references[dependency]!;
          const priorTarget = document.tables.find((item) => item.id === prior.target);
          const available = [
            ...prior.displayFields,
            ...(prior.targetFields.length
              ? prior.targetFields
              : priorTarget
                ? primaryKey(priorTarget)
                : []),
          ];
          if (!available.includes(source.slice(source.indexOf('.') + 1)))
            add(
              ref,
              'fields',
              '先行参照の取得項目にありません（依存キーとして自動取得）: ' + source,
              'warning',
            );
        }
      }
    });
    for (const field of ref.displayFields)
      if (!target?.fields.some((item) => item.id === field))
        add(ref, 'displayFields', '取得項目がありません: ' + field);
    if (new Set(ref.displayFields).size !== ref.displayFields.length)
      add(ref, 'displayFields', '取得項目が重複しています。');
    if (ref.attributes.Optional && !['T', 'F'].includes(ref.attributes.Optional))
      add(ref, 'Optional', '存在任意 Optional は T/F で指定してください。');
    if (
      ref.enforce &&
      ref.fields.some((source) => sourceField(document, table, source)?.field.virtual)
    )
      add(ref, 'enforce', '削除保護には物理項目の対応キーが必要です。');
    const order = ref.attributes.Order;
    if (order && !/^\d+$/.test(order))
      add(
        ref,
        'Order',
        '参照順 Order は非負の整数で指定してください（元の文字列順を保持）。',
        'warning',
      );
    if (index && (table.references[index - 1]!.attributes.Order ?? '') > (order ?? ''))
      add(ref, 'Order', '参照順 Order と定義順が一致しません。');
  });
  for (let start = 0; start < table.references.length; start++) {
    const visit = (index: number, seen: Set<number>): boolean =>
      index === start ||
      (!seen.has(index) &&
        (seen.add(index), (edges.get(index) ?? []).some((next) => visit(next, seen))));
    if ((edges.get(start) ?? []).some((next) => visit(next, new Set())))
      add(table.references[start]!, 'fields', '参照キーの依存が循環しています。');
  }
  return problems;
}

/** Overlay projections without erasing unknown attributes or immutable source children. */
export function referenceNativeAttributes(
  ref: ModelReference,
  index: number,
): Record<string, string> {
  return {
    ...ref.attributes,
    ToTable: ref.target,
    TableAlias: ref.alias,
    WithKeyFields: ref.fields.join(';'),
    ToKeyFields: ref.targetFields.join(';'),
    Fields: ref.displayFields.join(';'),
    Order: ref.attributes.Order ?? String((index + 1) * 10).padStart(4, '0'),
  };
}
