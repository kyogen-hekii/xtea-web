import { z } from 'zod';
import { modelDocumentSchema, type ModelDocument, type ModelTable } from './application';
import type { XmlNode } from './legacy';
import { hydrateDomainDictionary } from './modeler-domain-provenance';
import { fieldWriteProblems, hydrateFieldIdentities } from './modeler-fields';
import { relationshipWriteProblems } from './modeler-relationship-diagnostics';
import { resolveDesignFunctionProvenance } from './modeler-design-functions';
import { saveSubsystem } from './modeler-subsystems';
import {
  nativeDefinitionDescriptors,
  nativeDefinitionsOf,
  type NativeDefinition,
} from './native-definitions';
import { businessMergeOptions, mergeBusinessDefinitions } from './modeler-merge-business';
import { erSampleBoxes } from './modeler-er-samples';
import { resolveProcedureTarget } from './modeler-procedure-links';
import {
  appendImportTables,
  importIds,
  importMessage,
  visibleFieldId,
  visibleFunctionId,
  visibleGroupId,
  visibleTableId,
  type ModelerImportPreview,
} from './modeler-import-common';

const kinds = [
  'subsystem',
  'domain',
  'table',
  'function',
  'relationship',
  'department',
  'task-type',
  'role',
  'task',
  'flow',
] as const;
const pickSchema = z.object({ kind: z.enum(kinds), index: z.number().int().min(0) }).strict();
export const modelerMergeSelectionSchema = z.array(pickSchema).min(1).max(5000);
type Pick = z.infer<typeof pickSchema>;
type Relation = ModelDocument['relationships'][number];
const domainCode = (domain: NonNullable<ModelDocument['domains']>['entries'][number]) =>
  domain.attributes.SortKey ?? (domain.sourceId ? '' : domain.id);
const codeDescription = (document: ModelDocument, relation: Relation) =>
  [relation.from, relation.to]
    .map(
      (id) =>
        document.tables
          .filter((table) => table.id === id)
          .map(visibleTableId)
          .join('/') || '?',
    )
    .join(' → ');

export function modelerMergeOptions(document: ModelDocument) {
  const options = (kind: Pick['kind'], items: { code: string; name: string; group?: string }[]) =>
    items.map((item, index) => ({ ...item, kind, index }));
  const group = (id: string) => document.groups.find((entry) => entry.id === id)?.name || id;
  return [
    ...options(
      'subsystem',
      document.groups.map((item) => ({ code: visibleGroupId(item), name: item.name })),
    ),
    ...options(
      'domain',
      (document.domains?.entries ?? []).map((item) => ({
        code: domainCode(item),
        name: item.name,
      })),
    ),
    ...options(
      'table',
      document.tables.map((item) => ({
        code: visibleTableId(item),
        name: item.name,
        group: group(item.group),
      })),
    ),
    ...options(
      'function',
      document.functions.map((item) => ({
        code: visibleFunctionId(item),
        name: item.name,
        group: group(item.group),
      })),
    ),
    ...businessMergeOptions(nativeDefinitionsOf(document).entries),
    ...options(
      'relationship',
      document.relationships.map((item) => ({
        code: codeDescription(document, item),
        name: item.type,
      })),
    ),
  ];
}

function unique<T>(items: T[], test: (item: T) => boolean, label: string): T | undefined {
  const matches = items.filter(test);
  if (matches.length > 1) throw new Error(`${label}: 照合先が重複しています。`);
  return matches[0];
}
function required<T>(value: T | undefined, label: string): T {
  if (value === undefined)
    throw new Error(`${label}: 参照先がありません。必要な定義を選択してください。`);
  return value;
}
function integrate<T>(items: T[], old: T | undefined, value: T) {
  return old ? items.map((item) => (item === old ? value : item)) : [...items, value];
}
function withoutSource<T extends { sourceNodeId?: string }>(item: T): T {
  const next = { ...item };
  delete next.sourceNodeId;
  return next;
}

/** Build one candidate. Look up source IDs only on the source side, then bind by visible
 * identifiers in the destination. Nothing writes a revision or carries source ownership across. */
export function previewModelerMerge(
  destination: ModelDocument,
  source: ModelDocument,
  selection: Pick[],
): ModelerImportPreview {
  const log: ModelerImportPreview['log'] = [];
  const change = (kind: string, code: string, id: string, old?: unknown) =>
    log.push({ level: 'change', message: `${old ? '更新' : '追加'} ${kind}: ${code} → ${id}` });
  try {
    if (destination.kind !== 'design' || source.kind !== 'design')
      throw new Error('設計モデル間でのみ利用できます。');
    selection = modelerMergeSelectionSchema.parse(selection);
    const options = modelerMergeOptions(source);
    const selected = new Set<string>();
    for (const pick of selection) {
      const id = `${pick.kind}:${pick.index}`;
      if (
        selected.has(id) ||
        !options.some((item) => item.kind === pick.kind && item.index === pick.index)
      )
        throw new Error('選択対象が重複しているか見つかりません: ' + id);
      selected.add(id);
    }
    const picked = <T>(kind: Pick['kind'], items: T[]) =>
      items.filter((_item, index) => selected.has(`${kind}:${index}`));
    let draft = resolveDesignFunctionProvenance(
      hydrateFieldIdentities(hydrateDomainDictionary(destination, true)),
    );
    source = hydrateDomainDictionary(source, true);
    const root = source.sourceTree ? (JSON.parse(source.sourceTree) as XmlNode) : undefined;
    const originalNodes = new Map<string, XmlNode>();
    const indexOriginal = (node: XmlNode) => {
      originalNodes.set(node.id, node);
      node.children.forEach(indexOriginal);
    };
    if (root) indexOriginal(root);
    function checkChildren(node: XmlNode | undefined, allowed: readonly string[]) {
      const unknown = node?.children.find((item) => !allowed.includes(item.name));
      if (unknown) throw new Error('未対応の元定義を省略できません: ' + unknown.path);
    }
    function checkNative(entry: NativeDefinition, allowed: readonly string[]) {
      const node = originalNodes.get(entry.sourceId ?? '');
      checkChildren(node, allowed);
      const known: readonly string[] = nativeDefinitionDescriptors[entry.kind].attributes;
      const extra = node && Object.keys(node.attributes).filter((attr) => !known.includes(attr));
      if (extra?.length) throw new Error(`未対応の元定義属性: ${entry.kind} / ${extra.join(', ')}`);
      if (entry.templateSourceId)
        throw new Error(`テンプレート付き定義は未対応です: ${entry.kind}`);
    }
    const sourceDomains = source.domains?.entries ?? [];
    let domains = draft.domains?.entries ?? [];
    const native = nativeDefinitionsOf(source).entries;
    let entries = nativeDefinitionsOf(draft).entries;
    const allocateEntry = importIds(
      entries.filter((entry) => entry.id.startsWith('merge:')).map((entry) => entry.id.slice(6)),
    );
    const byVisible = <T>(
      from: T[],
      into: T[],
      item: T,
      code: (value: T) => string,
      label: string,
    ) => {
      const key = code(item);
      if (!key) throw new Error(`${label}: 可視 ID がありません。`);
      unique(from, (value) => code(value) === key, `${label} ${key} (元)`);
      return unique(into, (value) => code(value) === key, `${label} ${key} (宛先)`);
    };
    const allocateGroup = importIds([...draft.groups, ...draft.diagrams].map((item) => item.id));
    const allocateDomain = importIds(domains.map((item) => item.id));
    for (const group of picked('subsystem', source.groups)) {
      const old = byVisible(source.groups, draft.groups, group, visibleGroupId, 'サブシステム');
      const id = old?.id ?? allocateGroup();
      if (old) unique(draft.groups, (item) => item.id === id, 'サブシステム内部 ID');
      const node = originalNodes.get(group.sourceNodeId ?? '');
      checkChildren(node, ['SubsystemTable', 'SubsystemRelationship']);
      for (const child of node?.children ?? []) {
        checkChildren(child, child.name === 'SubsystemTable' ? ['Instance'] : []);
        child.children.forEach((instance) => checkChildren(instance, []));
      }
      draft = saveSubsystem(
        draft,
        {
          id,
          name: group.name,
          description: group.description ?? '',
          sortKey: visibleGroupId(group),
          attributes: group.attributes,
        },
        old?.id,
      );
      change('サブシステム', visibleGroupId(group), id, old);
    }
    for (const domain of picked('domain', sourceDomains)) {
      checkChildren(originalNodes.get(domain.sourceId ?? ''), []);
      const old = byVisible(sourceDomains, domains, domain, domainCode, 'データタイプ');
      const id = old?.id ?? allocateDomain();
      if (old) unique(domains, (item) => item.id === id, 'データタイプ内部 ID');
      if (
        old &&
        draft.tables.some((table) => table.fields.some((field) => field.domainId === id)) &&
        (old.type !== domain.type ||
          old.size !== domain.size ||
          old.scale !== domain.scale ||
          old.sqlExpression !== domain.sqlExpression)
      )
        throw new Error('使用中のデータタイプの物理定義を変更できません: ' + domainCode(domain));
      const { sourceId: _foreign, ...data } = domain;
      domains = integrate(domains, old, {
        ...data,
        id,
        ...(old?.sourceId ? { sourceId: old.sourceId } : {}),
        attributes: { ...old?.attributes, ...data.attributes, ID: id },
      });
      change('データタイプ', domainCode(domain), id, old);
    }
    if (domains !== draft.domains?.entries && domains.length)
      draft = { ...draft, domains: { format: 1, entries: domains } };
    const groupId = (id: string) =>
      id
        ? required(
            byVisible(
              source.groups,
              draft.groups,
              required(
                unique(source.groups, (item) => item.id === id, '元サブシステム ID'),
                '元サブシステム',
              ),
              visibleGroupId,
              'サブシステム',
            ),
            '宛先サブシステム',
          ).id
        : '';
    function classificationId(kind: 'TableType' | 'FunctionType', id = '') {
      if (!id) return '';
      const from = required(
        unique(native, (item) => item.kind === kind && item.attributes.ID === id, kind),
        kind,
      );
      if (from.kind !== kind || !from.attributes.SortKey)
        throw new Error(`${kind}: 可視 ID がありません。`);
      const code = from.attributes.SortKey;
      unique(
        native,
        (item) => item.kind === kind && item.attributes.SortKey === code,
        `${kind} ${code} (元)`,
      );
      const target = required(
        unique(
          entries,
          (item) => item.kind === kind && item.attributes.SortKey === code,
          kind + ' ' + code,
        ),
        kind + ' ' + code,
      );
      if (target.kind !== kind || !target.attributes.ID)
        throw new Error(`${kind}: 宛先 ID がありません。`);
      unique(
        entries,
        (item) => item.kind === kind && item.attributes.ID === target.attributes.ID,
        kind + ' 宛先 ID',
      );
      return target.attributes.ID;
    }
    const locateTable = (table: ModelTable) =>
      byVisible(source.tables, draft.tables, table, visibleTableId, 'テーブル');
    const allocateTable = importIds(draft.tables.map((item) => item.id));
    const fromTable = (id: string) =>
      required(
        unique(source.tables, (item) => item.id === id, '元テーブル内部 ID'),
        '元テーブル ' + id,
      );
    const toTable = (table: ModelTable) => {
      const result = required(locateTable(table), '宛先テーブル ' + visibleTableId(table));
      unique(draft.tables, (item) => item.id === result.id, '宛先テーブル内部 ID');
      return result;
    };
    const keySignature = (key: ModelTable['keys'][number]) =>
      JSON.stringify([key.type, key.fields]);
    function fieldId(from: ModelTable, to: ModelTable, id: string) {
      const field = required(
        unique(from.fields, (item) => item.id === id, '元項目内部 ID'),
        '元項目 ' + id,
      );
      const target = required(
        byVisible(from.fields, to.fields, field, visibleFieldId, '項目'),
        '宛先項目 ' + visibleFieldId(field),
      );
      unique(to.fields, (item) => item.id === target.id, '宛先項目内部 ID');
      return target.id;
    }
    const pickedTables = picked('table', source.tables);
    for (const table of pickedTables) {
      const node = originalNodes.get(table.sourceNodeId ?? '');
      checkChildren(node, ['TableField', 'TableKey', 'Refer', 'Script']);
      for (const child of node?.children ?? []) {
        checkChildren(child, child.name === 'TableKey' ? ['TableKeyField'] : []);
        if (child.name === 'Refer' && child.text.trim())
          throw new Error('未対応の参照本文を省略できません: ' + child.path);
        for (const component of child.children) checkChildren(component, []);
      }
      if (table.templateSourceNodeId)
        throw new Error('テンプレート付きテーブルの取り込みは未対応: ' + table.code);
      fromTable(table.id);
      const old = locateTable(table);
      if (old) unique(draft.tables, (item) => item.id === old.id, '宛先テーブル内部 ID');
      const id = old?.id ?? allocateTable();
      const group = old?.group ?? groupId(table.group);
      if (table.group && old && groupId(table.group) !== group)
        throw new Error('同じ可視 ID が別の宛先サブシステムにあります: ' + table.code);
      let fields = old?.fields ?? [];
      const allocateField = importIds(fields.map((item) => item.id));
      for (const field of table.fields) {
        const oldField = byVisible(
          table.fields,
          fields,
          field,
          visibleFieldId,
          '項目 ' + table.code,
        );
        if (oldField) unique(fields, (item) => item.id === oldField.id, '宛先項目内部 ID');
        const fieldId = oldField?.id ?? allocateField();
        const domainId = field.domainId || field.attributes.DataTypeID;
        const domain = domainId
          ? required(
              byVisible(
                sourceDomains,
                domains,
                required(
                  unique(sourceDomains, (item) => item.id === domainId, '元データタイプ'),
                  '元データタイプ ' + domainId,
                ),
                domainCode,
                'データタイプ',
              ),
              '宛先データタイプ',
            )
          : undefined;
        if (domain) {
          unique(domains, (item) => item.id === domain.id, '宛先データタイプ内部 ID');
          const origin = sourceDomains.find((item) => item.id === domainId)!;
          if (
            domain.type !== field.type ||
            domain.size !== field.size ||
            domain.scale !== field.scale ||
            domain.sqlExpression !== origin.sqlExpression
          )
            throw new Error('元と宛先でデータタイプの定義が一致しません: ' + domainCode(domain));
        }
        const data = withoutSource(field);
        delete data.domainId;
        fields = integrate(fields, oldField, {
          ...data,
          id: fieldId,
          ...(oldField?.sourceNodeId ? { sourceNodeId: oldField.sourceNodeId } : {}),
          ...(domain ? { domainId: domain.id } : {}),
          attributes: {
            ...oldField?.attributes,
            ...field.attributes,
            ID: fieldId,
            DataTypeID: domain?.id ?? '',
            Alias: visibleFieldId(field),
          },
        });
        change('項目', `${table.code}.${visibleFieldId(field)}`, fieldId, oldField);
      }
      let keys = old?.keys ?? [];
      const allocateKey = importIds(keys.flatMap((key) => (key.id ? [key.id] : [])));
      const value: ModelTable = {
        ...withoutSource(table),
        id,
        group,
        fields,
        keys,
        references: old?.references ?? [],
        scripts: old?.scripts ?? [],
        ...(old?.sourceNodeId ? { sourceNodeId: old.sourceNodeId } : {}),
        position: old?.position ?? table.position,
        attributes: {
          ...old?.attributes,
          ...table.attributes,
          ID: id,
          SubsystemID: group,
          TableTypeID: classificationId('TableType', table.attributes.TableTypeID),
        },
      };
      delete value.externalSync;
      if (old?.externalSync && old.attributes.SynchFile === value.attributes.SynchFile)
        value.externalSync = old.externalSync;
      for (const field of table.fields) {
        const companion = field.attributes.ByteaTypeField;
        if (!companion) continue;
        const local = fieldId(table, value, field.id);
        const bound = fieldId(table, value, companion);
        if (local === bound)
          throw new Error('バイナリ付帯項目は自分自身を参照できません: ' + table.code);
        value.fields = value.fields.map((item) =>
          item.id === local
            ? { ...item, attributes: { ...item.attributes, ByteaTypeField: bound } }
            : item,
        );
      }
      for (const key of table.keys) {
        if (
          !['PK', 'SK', 'FK', 'XK'].includes(key.type) ||
          !key.fields.length ||
          new Set(key.fields).size !== key.fields.length ||
          (key.components &&
            (key.components.length !== key.fields.length ||
              key.components.some((item, index) => item.field !== key.fields[index])))
        )
          throw new Error('未対応のキー種別または不正なキー構成: ' + table.code);
        unique(table.keys, (item) => keySignature(item) === keySignature(key), '元キー構成');
        const fields = key.fields.map((field) => fieldId(table, value, field));
        const oldKey = unique(
          keys,
          (item) => keySignature(item) === keySignature({ ...key, fields }),
          '宛先キー構成',
        );
        if (!oldKey && key.type === 'PK' && keys.some((item) => item.type === 'PK'))
          throw new Error('一次キーの構成が宛先と異なります: ' + table.code);
        const components = key.components?.map((component, index) => ({
          ...component,
          field: fields[index]!,
        }));
        keys = integrate(keys, oldKey, {
          ...oldKey,
          ...withoutSource(key),
          fields,
          id: oldKey?.id ?? allocateKey(),
          ...(components ? { components } : {}),
          attributes: { ...oldKey?.attributes, ...key.attributes },
        });
      }
      value.keys = keys;
      const allocateScript = importIds(
        value.scripts.map((script) => script.id.replace(/^merge-script:/, '')),
      );
      for (const script of table.scripts) {
        if (
          !script.name.trim() ||
          Object.keys(script.attributes).some(
            (name) => !['Name', 'Order', 'EventP', 'EventR', 'Hold', 'Text'].includes(name),
          )
        )
          throw new Error('名前のないスクリプト・未知のスクリプト属性は未対応: ' + table.code);
        unique(table.scripts, (item) => item.name === script.name, '元スクリプト名');
        const previous = unique(
          value.scripts,
          (item) => item.name === script.name,
          '宛先スクリプト名',
        );
        const id = previous?.id ?? `merge-script:${allocateScript()}`;
        value.scripts = integrate(value.scripts, previous, { ...script, id });
        change('テーブルスクリプト', `${table.code}.${script.name}`, id, previous);
      }
      if (table.scripts.length)
        log.push({
          level: 'warning',
          message: `${table.code}: スクリプト本文はそのままです。コード内の参照や実行結果を確認してください。`,
        });
      const pk = keys.find((key) => key.type === 'PK');
      if (pk?.fields.some((id) => fields.find((item) => item.id === id)?.nullable))
        throw new Error('一次キーの NULL 制約が宛先と競合します: ' + table.code);
      draft = old
        ? { ...draft, tables: integrate(draft.tables, old, value) }
        : appendImportTables(draft, [value]);
      change('テーブル', table.code, id, old);
    }
    // Bind references after all selected tables and their fields have been integrated.
    for (const table of pickedTables) {
      if (!table.references.length) continue;
      const local = toTable(table);
      let references = local.references;
      const allocate = importIds(references.map((item) => item.id.replace(/^merge-refer:/, '')));
      const mapped = new Map<
        string,
        { source: ModelTable; destination: ModelTable; reference: ModelTable['references'][number] }
      >();
      for (const ref of table.references) {
        const alias = required(ref.alias, '元参照テーブル別名');
        unique(table.references, (item) => item.alias === alias, '元参照テーブル別名');
        const old = unique(references, (item) => item.alias === alias, '宛先参照テーブル別名');
        const target = fromTable(ref.target);
        const bound = toTable(target);
        if (old && old.target !== bound.id)
          throw new Error('参照テーブル別名が別の宛先と競合しています: ' + alias);
        if (!ref.fields.length || ref.fields.length !== ref.targetFields.length)
          throw new Error('参照キーの数が不正です: ' + alias);
        if (
          Object.keys(ref.attributes).some(
            (name) =>
              ![
                'Order',
                'ToTable',
                'TableAlias',
                'ToKeyFields',
                'WithKeyFields',
                'Fields',
                'ID',
                'SortKey',
                'Optional',
              ].includes(name),
          )
        )
          throw new Error('未対応の参照属性があります: ' + alias);
        const fields = ref.fields.map((id) => {
          if (table.fields.some((field) => field.id === id)) return fieldId(table, local, id);
          const parts = id.split('.');
          if (parts.length !== 2 || !parts[0] || !parts[1])
            throw new Error('参照キーの形式を解決できません: ' + id);
          const [prefix, field] = parts as [string, string];
          if (prefix === table.id) return `${local.id}.${fieldId(table, local, field)}`;
          const prior = required(mapped.get(prefix), '先行する参照別名 ' + prefix);
          if (old && references.indexOf(prior.reference) >= references.indexOf(old))
            throw new Error('宛先の参照順序では先行する別名を利用できません: ' + id);
          if (prefix === local.id)
            throw new Error('参照別名が宛先テーブルIDと重複しています: ' + prefix);
          return `${prefix}.${fieldId(prior.source, prior.destination, field)}`;
        });
        const targetFields = ref.targetFields.map((id) => fieldId(target, bound, id));
        const displayFields = ref.displayFields.map((id) => fieldId(target, bound, id));
        const id = old?.id ?? `merge-refer:${allocate()}`;
        const attributes = {
          ...old?.attributes,
          ...ref.attributes,
          ToTable: bound.id,
          TableAlias: alias,
          WithKeyFields: fields.join(';'),
          ToKeyFields: targetFields.join(';'),
          Fields: displayFields.join(';'),
        };
        delete (attributes as Record<string, string>).ID;
        if (old?.attributes.ID !== undefined)
          (attributes as Record<string, string>).ID = old.attributes.ID;
        const reference = {
          ...ref,
          id,
          target: bound.id,
          fields,
          targetFields,
          displayFields,
          attributes,
        };
        references = integrate(references, old, reference);
        mapped.set(alias, { source: target, destination: bound, reference });
        change('参照', `${table.code}.${alias}`, id, old);
      }
      if (
        references.some(
          (item, index) =>
            !item.attributes.Order ||
            (index && references[index - 1]!.attributes.Order! > item.attributes.Order),
        )
      )
        references = references.map((item, index) => ({
          ...item,
          attributes: { ...item.attributes, Order: String((index + 1) * 10).padStart(8, '0') },
        }));
      draft = { ...draft, tables: integrate(draft.tables, local, { ...local, references }) };
    }
    const allocateFunction = importIds(draft.functions.map((item) => item.id));
    const functions = draft.functions;
    type Fn = ModelDocument['functions'][number];
    const planned = new Map<Fn, { id: string; old?: Fn }>();
    const lookupFn = (item: Fn) =>
      byVisible(source.functions, functions, item, visibleFunctionId, '機能');
    const fromFn = (id: string) =>
      required(
        unique(source.functions, (item) => item.id === id, '元機能内部 ID'),
        '元機能 ' + id,
      );
    for (const fn of picked('function', source.functions)) {
      fromFn(fn.id);
      const old = lookupFn(fn);
      if (old) unique(functions, (item) => item.id === old.id, '宛先機能内部 ID');
      planned.set(fn, { id: old?.id ?? allocateFunction(), old });
    }
    for (const [fn, { id, old }] of planned) {
      const group = old?.group ?? groupId(fn.group);
      if (fn.group && old && groupId(fn.group) !== group)
        throw new Error('同じ機能 ID が別サブシステムにあります: ' + visibleFunctionId(fn));
      const sourceParent = fn.sourceNodeId
        ? 'source-function:' + fn.sourceNodeId
        : 'function:' + fn.id;
      const parent = old?.sourceNodeId ? 'source-function:' + old.sourceNodeId : 'function:' + id;
      const children = native.filter((entry) => entry.parentId === sourceParent);
      const projections = [
        fn.columns,
        fn.fields,
        fn.details,
        fn.filters,
        fn.buttons,
        fn.scripts,
        fn.headerKeys,
        fn.batchFields,
        fn.phrases,
        fn.tabs,
      ];
      const primary = fn.attributes.PrimaryTable || fn.attributes.HeaderTable;
      if (
        primary ||
        (fn.table &&
          !children.some(
            (entry) => entry.kind === 'IOTable' && entry.attributes.TableID === fn.table,
          )) ||
        fn.addRowList ||
        projections.some((items) => items?.length)
      )
        throw new Error('実行定義を含む機能の取り込みは未対応: ' + visibleFunctionId(fn));
      const node = originalNodes.get(fn.sourceNodeId ?? '');
      checkChildren(node, ['FunctionUsedByThis', 'IOTable', 'IOPanel', 'IOSpool', 'IOWebPage']);
      if (node?.children.some((child) => !children.some((entry) => entry.sourceId === child.id)))
        throw new Error('元の機能の子定義を照合できません: ' + visibleFunctionId(fn));
      function mergeChild(
        entry: NativeDefinition,
        parentId: string,
        attrs: Record<string, string>,
        match: (item: NativeDefinition) => boolean,
      ) {
        checkNative(entry, nativeDefinitionDescriptors[entry.kind].children);
        const old = unique(
          entries,
          (item) => item.parentId === parentId && item.kind === entry.kind && match(item),
          entry.kind,
        );
        const { sourceId: _foreign, ...data } = entry;
        const value = {
          ...data,
          id: old?.id ?? `merge:${allocateEntry()}`,
          parentId,
          ...(old?.sourceId ? { sourceId: old.sourceId } : {}),
          attributes: { ...old?.attributes, ...entry.attributes, ...attrs },
        } as NativeDefinition;
        entries = integrate(entries, old, value);
        return value;
      }
      const seen = new Set<string>();
      const ioCode = (entry: NativeDefinition & { attributes: { ID?: string } }) => {
        const code = entry.attributes.ID;
        if (!code || code === '0') throw new Error('機能の入出力 ID が空または予約値です。');
        once(`io:${code}`);
        if (
          entries.some(
            (item) =>
              item.parentId === parent &&
              item.kind !== entry.kind &&
              (item.attributes as { ID?: string }).ID === code,
          )
        )
          throw new Error('同じ入出力 ID が別の種類の入出力を参照しています: ' + code);
        return code;
      };
      const once = (key: string) => {
        if (seen.has(key))
          throw new Error('機能内の入出力・呼出の可視 ID が重複しています: ' + key);
        seen.add(key);
      };
      for (const entry of children) {
        if (entry.kind === 'FunctionUsedByThis') {
          const target = fromFn(entry.attributes.FunctionID ?? '');
          const mapped = required(
            planned.get(target) ?? lookupFn(target),
            '宛先機能 ' + visibleFunctionId(target),
          );
          once(`function:${mapped.id}`);
          mergeChild(
            entry,
            parent,
            { FunctionID: mapped.id },
            (item) => item.kind === entry.kind && item.attributes.FunctionID === mapped.id,
          );
        } else if (entry.kind === 'IOTable') {
          const from = fromTable(entry.attributes.TableID ?? '');
          const to = toTable(from);
          const code = ioCode(entry);
          if (
            entries.some(
              (item) =>
                item.kind === 'IOTable' &&
                item.parentId === parent &&
                item.attributes.ID === code &&
                item.attributes.TableID !== to.id,
            )
          )
            throw new Error('同じ入出力 ID が別のテーブルを参照しています: ' + code);
          const io = mergeChild(
            entry,
            parent,
            { TableID: to.id },
            (item) => item.kind === 'IOTable' && item.attributes.ID === code,
          );
          for (const field of native.filter((item) => item.parentId === entry.id)) {
            if (field.kind !== 'IOTableField')
              throw new Error('未対応のテーブル入出力: ' + field.kind);
            const id = fieldId(from, to, field.attributes.FieldID ?? '');
            once(`io:${code}:${id}`);
            mergeChild(
              field,
              io.id,
              { FieldID: id },
              (item) => item.kind === 'IOTableField' && item.attributes.FieldID === id,
            );
          }
        } else if (
          entry.kind === 'IOPanel' ||
          entry.kind === 'IOSpool' ||
          entry.kind === 'IOWebPage'
        ) {
          const code = ioCode(entry);
          if (entry.kind === 'IOWebPage' && entry.attributes.FileName)
            throw new Error(
              'HTML 添付付き定義はコピーできません。添付なしの定義を選択してください: ' + code,
            );
          const io = mergeChild(
            entry,
            parent,
            {},
            (item) => (item.attributes as { ID?: string }).ID === code,
          );
          const childEntries = native.filter((item) => item.parentId === entry.id);
          // Styles index the selected canvas's text and must be replaced as one unit.
          const styleKind = `${entry.kind}Style`;
          entries = entries.filter((item) => item.parentId !== io.id || item.kind !== styleKind);
          if (entry.kind !== 'IOWebPage')
            log.push({
              level: 'warning',
              message: `入出力 ${code}: 文字レイアウトと書式のみ取り込みます。画像添付はコピーしません。`,
            });
          for (const part of childEntries) {
            if (part.kind === 'IOPanelStyle' || part.kind === 'IOSpoolStyle') {
              if (part.kind !== styleKind) throw new Error('不正なキャンバス書式: ' + part.kind);
              mergeChild(part, io.id, {}, () => false);
            } else if (
              part.kind === 'IOPanelField' ||
              part.kind === 'IOSpoolField' ||
              part.kind === 'IOWebPageField'
            ) {
              const name = part.attributes.Name || '';
              const sort = part.attributes.SortKey || '';
              // Meaningful field names are stable within an IO; unnamed annotations use order.
              const key = name ? `name:${name}` : `order:${sort}`;
              once(`io:${code}:${key}`);
              mergeChild(part, io.id, {}, (item) => {
                const a = item.attributes as { Name?: string; SortKey?: string };
                return name ? a.Name === name : !a.Name && (a.SortKey || '') === sort;
              });
            } else throw new Error('未対応の入出力の子定義: ' + part.kind);
          }
        } else throw new Error('未対応の機能定義: ' + entry.kind);
      }
      const value = {
        ...withoutSource(fn),
        ...old,
        id,
        group,
        name: fn.name,
        type: fn.type,
        description: fn.description,
        table: old?.table || (fn.table ? toTable(fromTable(fn.table)).id : ''),
        attributes: {
          ...old?.attributes,
          ...fn.attributes,
          ID: id,
          SubsystemID: group,
          FunctionTypeID: classificationId('FunctionType', fn.attributes.FunctionTypeID),
        },
      };
      delete value.editorIdentity;
      if (old?.editorIdentity) value.editorIdentity = old.editorIdentity;
      draft = { ...draft, functions: integrate(draft.functions, old, value) };
      change('機能', visibleFunctionId(fn), id, old);
    }
    if (
      planned.size ||
      [...selected].some((key) => /^(?:department|task-type|role|task|flow):/.test(key))
    ) {
      const withFunctions = { ...draft, nativeDefinitions: { format: 1 as const, entries } };
      draft = mergeBusinessDefinitions({
        source: native,
        draft: withFunctions,
        selected,
        nextId: () => `merge:${allocateEntry()}`,
        checkSource: checkNative,
        change,
        warn: (message) => log.push({ level: 'warning', message }),
        functionIO: (fnId, ioId) => {
          const fn = fromFn(fnId);
          const dest = required(
            planned.get(fn) ?? lookupFn(fn),
            '宛先機能 ' + visibleFunctionId(fn),
          );
          const original = resolveProcedureTarget(source, fnId, ioId);
          const target = resolveProcedureTarget(withFunctions, dest.id, ioId);
          if (
            !ioId ||
            (ioId !== '0' &&
              (original.io.status !== 'found' ||
                target.io.status !== 'found' ||
                original.io.entry.kind !== target.io.entry.kind))
          )
            throw new Error(
              `業務手順の機能入出力を照合できません: ${visibleFunctionId(fn)} / ${ioId}`,
            );
          return dest.id;
        },
      });
    }
    const mappedRelations = new Map<string, string>();
    const allocateRelation = importIds(draft.relationships.map((item) => item.id));
    const relationPicks = new Set<string>();
    for (const relation of picked('relationship', source.relationships)) {
      if (!['FAMILY', 'REFFER', 'SUBTYPE'].includes(relation.type))
        throw new Error('未対応の関連種別: ' + relation.type);
      checkChildren(originalNodes.get(relation.sourceNodeId ?? ''), []);
      const from = [fromTable(relation.from), fromTable(relation.to)] as const;
      const to = [toTable(from[0]), toTable(from[1])] as const;
      const key = (from: ModelTable, to: ModelTable, id: string | undefined) => {
        if (!id) throw new Error('元の関連キー ID がありません。');
        const sourceKey = required(
          unique(from.keys, (item) => item.id === id, '元キー'),
          '元キー ' + id,
        );
        const fields = sourceKey.fields.map((id) => fieldId(from, to, id));
        const target = required(
          unique(
            to.keys,
            (item) => keySignature(item) === keySignature({ ...sourceKey, fields }),
            '宛先キー',
          ),
          '宛先キー ' + to.code,
        );
        if (!target.id) throw new Error('宛先の関連キー ID がありません。');
        unique(to.keys, (item) => item.id === target.id, '宛先キー内部 ID');
        return target.id;
      };
      const key1 = key(from[0], to[0], relation.attributes.TableKey1ID);
      const key2 = key(from[1], to[1], relation.attributes.TableKey2ID);
      const signature = JSON.stringify([to[0].id, key1, to[1].id, key2, relation.type]);
      if (relationPicks.has(signature)) throw new Error('同じキーの関連が元定義で重複しています。');
      relationPicks.add(signature);
      const old = unique(
        draft.relationships,
        (item) =>
          item.from === to[0].id &&
          item.to === to[1].id &&
          item.type === relation.type &&
          item.attributes.TableKey1ID === key1 &&
          item.attributes.TableKey2ID === key2,
        '関連',
      );
      if (old) unique(draft.relationships, (item) => item.id === old.id, '宛先の関連 ID');
      const id = old?.id ?? allocateRelation();
      const mapping = relation.mapping
        ? {
            format: 1 as const,
            pairs: relation.mapping.pairs.map((pair) => {
              const a = fieldId(from[0], to[0], pair.from),
                b = fieldId(from[1], to[1], pair.to);
              const domainId = to[0].fields.find((field) => field.id === a)?.domainId;
              if (
                !domainId ||
                from[0].fields.find((field) => field.id === pair.from)?.domainId !==
                  pair.domainId ||
                from[1].fields.find((field) => field.id === pair.to)?.domainId !== pair.domainId ||
                to[1].fields.find((field) => field.id === b)?.domainId !== domainId
              )
                throw new Error('関連のデータタイプ対応が一致しません。');
              return { from: a, to: b, domainId };
            }),
          }
        : old?.mapping;
      const value = {
        ...withoutSource(relation),
        ...(mapping ? { mapping } : {}),
        id,
        from: to[0].id,
        to: to[1].id,
        ...(old?.sourceNodeId ? { sourceNodeId: old.sourceNodeId } : {}),
        attributes: {
          ...old?.attributes,
          ...relation.attributes,
          ID: id,
          Table1ID: to[0].id,
          Table2ID: to[1].id,
          TableKey1ID: key1,
          TableKey2ID: key2,
        },
      };
      draft = { ...draft, relationships: integrate(draft.relationships, old, value) };
      mappedRelations.set(relation.id, id);
      change('関連', codeDescription(source, relation), id, old);
    }
    for (const group of picked('subsystem', source.groups)) {
      const original = unique(source.diagrams, (item) => item.id === group.id, '元の関連図');
      if (!original) continue;
      const targetId = groupId(group.id);
      const target = required(
        unique(draft.diagrams, (item) => item.id === targetId, '宛先の関連図'),
        '宛先の関連図',
      );
      let nodes = target.nodes,
        relations = target.relations;
      const copied = new Set<string>();
      const warn = (text: string) =>
        log.push({ level: 'warning', message: `関連図 ${original.name}: ${text}` });
      for (const node of erSampleBoxes(source, original)) {
        const sourceTable = fromTable(node.table);
        const table = locateTable(sourceTable);
        if (!table) {
          warn(`未選択テーブル ${sourceTable.code} の配置を除外しました。`);
          continue;
        }
        if (copied.has(table.id))
          throw new Error('元の関連図でテーブルが重複しています: ' + sourceTable.code);
        copied.add(table.id);
        const old = unique(nodes, (item) => item.table === table.id, '宛先の関連図ボックス');
        const { samples, ...box } = withoutSource(node);
        nodes = integrate(nodes, old, {
          ...box,
          table: table.id,
          ...(old?.sourceNodeId ? { sourceNodeId: old.sourceNodeId } : {}),
          ...(samples
            ? { samples: samples.map(({ sourceId: _foreign, ...sample }) => sample) }
            : {}),
          attributes: { ...old?.attributes, ...box.attributes, TableID: table.id },
        });
      }
      for (const relation of original.relations) {
        const id = mappedRelations.get(relation.relationship);
        if (!id) {
          warn(
            `元の関連 ${relation.relationship} の表示設定を除外しました。関連も選択してください。`,
          );
          continue;
        }
        const old = unique(relations, (item) => item.relationship === id, '宛先の関連図の関連');
        relations = integrate(relations, old, {
          ...relation,
          relationship: id,
          attributes: { ...old?.attributes, ...relation.attributes, RelationshipID: id },
        });
      }
      const value = { ...target, nodes, relations };
      // New diagrams can mirror explicit source visibility without hiding destination edges.
      if (!destination.diagrams.some((item) => item.id === targetId))
        value.nativeRelationsExplicit = original.nativeRelationsExplicit;
      draft = { ...draft, diagrams: integrate(draft.diagrams, target, value) };
      change(
        '関連図配置',
        visibleGroupId(group),
        targetId,
        destination.diagrams.find((item) => item.id === targetId),
      );
    }
    const candidate = modelDocumentSchema.parse(draft);
    const problems = new Set([
      ...fieldWriteProblems(destination, candidate),
      ...relationshipWriteProblems(destination, candidate),
    ]);
    if (problems.size)
      return {
        log: [...log, ...[...problems].map((message) => ({ level: 'error' as const, message }))],
      };
    return {
      log,
      document: modelDocumentSchema.parse({
        ...candidate,
        modelerMergeLog: {
          format: 1,
          source: source.name,
          entries: log
            .filter((entry) => entry.level !== 'error')
            .map(({ level, message }) => ({ level, message })),
        },
      }),
    };
  } catch (error) {
    return { log: [...log, { level: 'error', message: importMessage(error) }] };
  }
}
