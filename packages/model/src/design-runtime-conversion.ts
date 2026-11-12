import {
  applicationSchema,
  newDocument,
  newField,
  newTable,
  validateApplication,
  type ApplicationDefinition,
  type DefinitionIssue,
  type ModelDocument,
  type ModelDomain,
  type ModelField,
  type ModelKey,
  type ModelTable,
} from './application';
import { classifyModelRelation, modelRelationDiagnostics } from './model-relations';
import { relationshipExistence } from './modeler-relationship-conditions';
import { runtimeKeyFieldTokens } from './reference-editing';
import { convertDesignFunctions } from './design-function-conversion';
import type { XmlNode } from './legacy';

/** Source: XeadEditor ee19a276, DialogImportModel.java (DIM). Full audit: docs/tasks/E02.md.
 * Conversion creates canonical Web definitions, never native source-node ownership. */
export type DesignConversionRequest = {
  designDocument: string;
  runtimeDocument: string;
  tables: string[];
  tableIds?: Record<string, string>;
  functions?: string[];
  /** Original OverrideID: explicit user choice, never a fallback to internal identities. */
  functionIds?: Record<string, string>;
};
type Provenance = NonNullable<
  ApplicationDefinition['designConversions']
>[number]['entries'][number];
export type ConversionDifference = {
  path: string;
  action: 'added' | 'changed' | 'removed-retained';
  before: string;
  after: string;
};
export type DesignConversionPlan = {
  baseline: string;
  request: DesignConversionRequest;
  definition: ApplicationDefinition;
  entries: Provenance[];
  differences: ConversionDifference[];
  issues: DefinitionIssue[];
  notes: { path: string; message: string }[];
};
const json = (value: unknown) => (value === undefined ? '' : JSON.stringify(value));
const order = (index: number) => String(index * 10).padStart(4, '0');
/** DIM:324–360: not a generic camelCase library; uppercase runs and full-width blanks matter. */
export function modelerImportCamel(text: string, convert = true): string {
  if (!convert || text === text.toUpperCase()) return text;
  return text
    .split('')
    .map((letter, index) => {
      const next = text[index + 1] ?? '';
      return letter === '\u3000'
        ? ''
        : (index > 0 && letter === letter.toUpperCase() && next !== next.toUpperCase() ? '_' : '') +
            letter.toUpperCase();
    })
    .join('');
}
/** DIM:1364–1391 final uppercasing applies to table IDs, NOT field IDs (1499–1503). */
export function modelerRuntimeTableId(
  document: ModelDocument,
  table: ModelTable,
  override?: string,
): string {
  if (override !== undefined) return override.toUpperCase();
  const name =
    document.attributes.UseTableNameToCreateTable === 'true'
      ? table.name
      : table.attributes.Alias || table.code;
  return modelerImportCamel(name, document.attributes.DDLConvertCamel !== 'false').toUpperCase();
}
const runtimeFieldId = (field: ModelField) => field.attributes.Alias || field.name;
// DIM:1691–1705 treats omitted XK direction as A. Normalize only comparison;
// never rewrite an existing key's canonical form, native ownership or children.
const comparisonKeyFields = (key: ModelKey) =>
  runtimeKeyFieldTokens(key).map((field) =>
    key.type === 'XK' && !/\([AD]\)$/.test(field) ? field + '(A)' : field,
  );
const sameKey = (a: ModelKey, b: ModelKey) =>
  a.type === b.type && json(comparisonKeyFields(a)) === json(comparisonKeyFields(b));
const supportedTypes = new Set([
  // Editor.java:4893–4914. DATETIME uses the existing shared TIMESTAMP projection.
  'CHAR',
  'VARCHAR',
  'LONG VARCHAR',
  'INTEGER',
  'SMALLINT',
  'BIGINT',
  'DOUBLE',
  'DOUBLE PRECISION',
  'DECIMAL',
  'NUMERIC',
  'REAL',
  'DATE',
  'DATETIME',
  'TIME',
  'TIMESTAMP',
  'BINARY',
  'VARBINARY',
  'CLOB',
  'BLOB',
  'BYTEA',
]);
/** DIM:1289–1336 uses SQLExpression, NOT BasicType/Decimal. Comma precision is NOT a
 * native decimal separator: refuse instead of accepting NaN or silently rewriting the rule. */
export function modelerRuntimeType(domain: ModelDomain): {
  type: string;
  size: number;
  scale: number;
} {
  const expression = domain.sqlExpression.toUpperCase();
  const match = /^([^()]+?)(?:\((\d+)(?:\.(\d+))?\))?$/.exec(expression);
  if (/[\r\n\u2028\u2029]/.test(expression) || !match || !supportedTypes.has(match[1]!))
    throw new Error(
      'Web変換ではこのSQL表現に未対応です: ' +
        expression +
        '（型・桁[.小数]の原典形式と、Webの実行型アダプターを確認してください。原典で不正とは判定していません）',
    );
  const type = match[1] === 'DATETIME' ? 'TIMESTAMP' : match[1]!;
  const size = match[2] === undefined ? domain.size : Number(match[2]);
  const scale = match[3] === undefined ? 0 : Number(match[3]);
  if (
    size < 0 ||
    (size === 0 && ['CHAR', 'VARCHAR', 'DECIMAL', 'NUMERIC'].includes(type)) ||
    size > 1_000_000 ||
    scale > 100 ||
    scale > size ||
    (scale !== 0 && !['DECIMAL', 'NUMERIC'].includes(type))
  )
    throw new Error('SQL表現の桁・小数を変換できません: ' + expression);
  return { type, size, scale };
}
function metadataNotes(
  plan: DesignConversionPlan,
  path: string,
  attributes: Record<string, string>,
  handled: string[],
) {
  for (const name of Object.keys(attributes))
    if (!handled.includes(name))
      plan.notes.push({
        path: path + '/@' + name,
        message:
          '実行には転記しません。設計に保持します: ' +
          (/password|secret|token/i.test(name) ? '（秘匿値）' : attributes[name]),
      });
}

/** Plan only: no mutation, store, network, DB effects or random identities. The caller chooses
 * a new runtime document identity once, so preview/confirmation refer to the same destination. */
export function planDesignConversion(
  definition: ApplicationDefinition,
  input: DesignConversionRequest,
): DesignConversionPlan {
  const request = structuredClone(input);
  const candidate = structuredClone(definition);
  const plan: DesignConversionPlan = {
    baseline: json(definition),
    request,
    definition: candidate,
    entries: [],
    differences: [],
    issues: [],
    notes: [],
  };
  const fail = (target: string, message: string) =>
    plan.issues.push({
      document: request.designDocument,
      target,
      severity: 'error',
      message,
    });
  const designs = candidate.documents.filter(
    (doc) => doc.id === request.designDocument && doc.kind === 'design',
  );
  const targets = candidate.documents.filter((doc) => doc.id === request.runtimeDocument);
  if (
    designs.length !== 1 ||
    targets.length > 1 ||
    (targets[0] && targets[0].kind !== 'runtime') ||
    !request.runtimeDocument ||
    (!request.tables.length && !request.functions?.length) ||
    new Set(request.functions).size !== (request.functions?.length ?? 0) ||
    new Set(request.tables).size !== request.tables.length
  ) {
    fail('conversion', '設計文書・実行文書・選択テーブルが空、重複、または不正です。');
    return plan;
  }
  const design = designs[0]!;
  const runtime =
    targets[0] ?? newDocument('runtime', request.runtimeDocument, design.name + '（実行）');
  if (!targets.length) candidate.documents.push(runtime);
  const previous = definition.documents.find((doc) => doc.id === runtime.id);
  const oldConversions = definition.designConversions ?? [];
  const oldEntries = oldConversions
    .filter(
      (record) => record.designDocument === design.id && record.runtimeDocument === runtime.id,
    )
    .flatMap((record) => record.entries);
  const selected = new Set(request.tables);
  const selectedEntry = (entry: Provenance) =>
    entry.kind === 'function'
      ? request.functions?.includes(entry.designId)
      : selected.has(entry.designTable);
  const tableIds = new Map<string, string>();
  const fieldsByTable = new Map<string, Map<string, string>>();
  // Native Key has no business ID. Reserve current, original (including deleted)
  // and internal design identities before allocating opaque Web-only identities.
  const keyIds = new Set(
    [...design.tables, ...runtime.tables].flatMap((table) =>
      table.keys.flatMap((key) =>
        [key.id, key.attributes?.ID].filter((id): id is string => id !== undefined),
      ),
    ),
  );
  if (runtime.sourceTree && request.tables.length) {
    try {
      const reserve = (node: XmlNode, depth = 0) => {
        if (depth > 64 || typeof node?.id !== 'string' || !Array.isArray(node.children))
          throw new Error('Invalid native source tree');
        keyIds.add(node.id);
        if (node.attributes?.ID !== undefined) keyIds.add(node.attributes.ID);
        for (const child of node.children) reserve(child, depth + 1);
      };
      reserve(JSON.parse(runtime.sourceTree));
    } catch {
      fail(
        'keys/provenance',
        '元の実行定義の識別情報を確認できないため、新しいキーを変換できません。元定義を確認してください。',
      );
      return plan;
    }
  }
  let keyNumber = 1;
  const webKey = (key: ModelKey): ModelKey => {
    while (keyIds.has('web-conversion-key-' + keyNumber)) keyNumber++;
    const id = 'web-conversion-key-' + keyNumber++;
    keyIds.add(id);
    return { ...key, id };
  };
  const addEntry = (entry: Provenance) => plan.entries.push(entry);
  const difference = (path: string, before: unknown, after: unknown, removed = false) => {
    if (json(before) !== json(after))
      plan.differences.push({
        path,
        action: removed ? 'removed-retained' : before === undefined ? 'added' : 'changed',
        before: json(before),
        after: json(after),
      });
  };
  for (const id of request.tables) {
    const tables = design.tables.filter((table) => table.id === id);
    if (tables.length !== 1) {
      fail('tables[' + id + ']', '設計テーブルが欠落または重複しています。');
      continue;
    }
    const table = tables[0]!;
    const targetId = modelerRuntimeTableId(design, table, request.tableIds?.[id]);
    tableIds.set(id, targetId);
    const suggested = modelerRuntimeTableId(design, table);
    if (request.tableIds?.[id] !== undefined && targetId !== suggested)
      plan.notes.push({
        path: 'tables[' + id + ']/id',
        message:
          '明示IDを使用します（原典のOverrideID）。設計の命名規則では ' +
          suggested +
          '、今回の実行IDは ' +
          targetId +
          ' です。',
      });
    if (!targetId || targetId.length > 128 || /[.\s;]/.test(targetId))
      fail(
        'tables[' + id + ']/id',
        '実行テーブルIDが空、長すぎる、または空白・区切り文字を含みます: ' + targetId,
      );
    if (
      design.tables.filter(
        (item) => modelerRuntimeTableId(design, item, request.tableIds?.[item.id]) === targetId,
      ).length !== 1
    )
      fail('tables[' + id + ']/id', '複数の設計テーブルが同じ実行IDになります: ' + targetId);
    if (
      oldEntries.some(
        (entry) =>
          entry.kind === 'table' && entry.designTable === id && entry.runtimeId !== targetId,
      )
    )
      fail(
        'tables[' + id + ']/id',
        '変換済みテーブルの実行ID変更は拒否します。既存の対応とデータを確認してください。',
      );
    if (
      oldConversions.some(
        (record) =>
          record.runtimeDocument === runtime.id &&
          record.designDocument !== design.id &&
          record.entries.some((entry) => entry.kind === 'table' && entry.runtimeId === targetId),
      )
    )
      fail('tables[' + id + ']/id', '別の設計文書の変換済みテーブルと衝突します: ' + targetId);
    const maps = new Map<string, string>();
    fieldsByTable.set(id, maps);
    for (const field of table.fields) {
      const fieldId = runtimeFieldId(field);
      maps.set(field.id, fieldId);
      if (
        !fieldId ||
        fieldId.length > 128 ||
        /[.\s;]/.test(fieldId) ||
        table.fields.filter((f) => runtimeFieldId(f) === fieldId).length !== 1 ||
        table.fields.filter((f) => f.id === field.id).length !== 1
      )
        fail(
          'tables[' + id + ']/fields[' + field.id + ']/id',
          '実行項目IDが空、不正、または重複しています: ' + fieldId,
        );
    }
  }
  for (const id of request.tables) {
    const table = design.tables.find((item) => item.id === id);
    const targetId = tableIds.get(id);
    if (!table || !targetId) continue;
    const path = 'tables[' + id + ']';
    const matches = runtime.tables.filter((item) => item.id === targetId);
    if (matches.length > 1) {
      fail(path, '実行テーブルIDが重複しています。');
      continue;
    }
    const old = matches[0];
    const into = old ?? newTable(targetId, table.name, runtime.tables.length);
    addEntry({
      kind: 'table',
      designTable: id,
      designId: id,
      runtimeTable: targetId,
      runtimeId: targetId,
      ...(table.sourceNodeId ? { sourceNodeId: table.sourceNodeId } : {}),
    });
    const groups = design.groups.filter((group) => group.id === table.group);
    if (table.group && groups.length !== 1)
      fail(path + '/group', 'サブシステムが欠落または重複しています。');
    const group = groups[0];
    const groupId = group?.sortKey ?? group?.attributes?.SortKey ?? '';
    if (group && !groupId) fail(path + '/group', 'サブシステムの外部ID（SortKey）が空です。');
    if (group && groupId && !runtime.groups.some((item) => item.id === groupId))
      runtime.groups.push({ id: groupId, name: group.name, description: group.description ?? '' });
    difference(targetId + '/table', old && [old.name, old.description, old.group], [
      table.name,
      table.description,
      groupId,
    ]);
    const next: ModelTable = {
      ...into,
      name: table.name,
      description: table.description,
      group: groupId,
      fields: [...into.fields],
      keys: [...into.keys],
      references: [...into.references],
    };
    // DIM:1590–1592; retain native runtime attributes while canonical values own projections.
    for (const [index, field] of table.fields.entries()) {
      const fieldPath = path + '/fields[' + field.id + ']';
      const fieldId = fieldsByTable.get(id)!.get(field.id)!;
      addEntry({
        kind: 'field',
        designTable: id,
        designId: field.id,
        runtimeTable: targetId,
        runtimeId: fieldId,
        ...(field.sourceNodeId ? { sourceNodeId: field.sourceNodeId } : {}),
      });
      const domains =
        design.domains?.entries.filter((domain) => domain.id === field.domainId) ?? [];
      if (domains.length !== 1) {
        fail(
          fieldPath + '/domainId',
          '共有データタイプが未設定、欠落、または重複しています。SQL表現を持つ型を割り当ててください。',
        );
        continue;
      }
      const domain = domains[0]!;
      addEntry({
        kind: 'domain',
        designTable: id,
        designId: domain.id,
        runtimeTable: targetId,
        runtimeId: fieldId,
        ...(domain.sourceId ? { sourceNodeId: domain.sourceId } : {}),
      });
      let physical: ReturnType<typeof modelerRuntimeType>;
      try {
        physical = modelerRuntimeType(domain);
      } catch (error) {
        fail(fieldPath + '/domain[' + domain.id + ']/SQLExpression', String(error));
        continue;
      }
      const prior = into.fields.filter((item) => item.id === fieldId);
      if (prior.length > 1) {
        fail(fieldPath, '実行項目IDが重複しています。');
        continue;
      }
      const base = prior[0];
      if (
        field.attributes.AttributeType &&
        !['NATIVE', 'INHERITED', 'DERIVABLE'].includes(field.attributes.AttributeType)
      )
        fail(
          fieldPath + '/AttributeType',
          '未対応の属性区分です: ' + field.attributes.AttributeType,
        );
      const virtual = field.attributes.AttributeType === 'DERIVABLE';
      const output: ModelField = {
        ...(base ?? newField(fieldId, field.name)),
        ...physical,
        name: field.name,
        description: field.description,
        nullable: field.nullable,
        virtual: base ? base.virtual : virtual,
        attributes: {
          ...base?.attributes,
          Order: order(index),
          NoUpdate: field.attributes.NoUpdate === 'true' ? 'T' : 'F',
          ...(base ? {} : { TypeOptions: virtual ? 'VIRTUAL' : '' }),
        },
      };
      if (base && base.virtual !== virtual) {
        fail(
          fieldPath + '/AttributeType',
          '既存項目の物理/仮想の切替は拒否します（原典の更新取込は変更しません）。',
        );
      }
      difference(targetId + '/fields[' + fieldId + ']', base, output);
      next.fields = next.fields.filter((item) => item.id !== fieldId);
      next.fields.splice(index, 0, output);
      metadataNotes(plan, fieldPath, field.attributes, [
        'ID',
        'Name',
        'Alias',
        'DataTypeID',
        'Descriptions',
        'NotNull',
        'NoUpdate',
        'AttributeType',
        'SortKey',
      ]);
      metadataNotes(plan, fieldPath + '/domain[' + domain.id + ']', domain.attributes, [
        'ID',
        'Name',
        'BasicType',
        'Length',
        'Decimal',
        'SQLExpression',
      ]);
    }
    // DIM:1535–1576 PK uses raw Alias; SK/XK use convertCamelNotation with ordered members.
    const desiredKeys: ModelKey[] = [];
    for (const [index, key] of table.keys.entries()) {
      const keyPath = path + '/keys[' + (key.id ?? index) + ']';
      if (key.type === 'FK') {
        plan.notes.push({
          path: keyPath,
          message: 'FKは実行Keyへ転記せず、関連の参照対応に使用します。',
        });
        continue;
      }
      if (!['PK', 'SK', 'XK'].includes(key.type)) {
        fail(keyPath, '未対応のキー種別です: ' + key.type);
        continue;
      }
      const mapped = key.fields.map((fieldId) => {
        const field = table.fields.find((item) => item.id === fieldId);
        if (!field) {
          fail(keyPath, 'キー項目がありません: ' + fieldId);
          return '';
        }
        const external =
          key.type === 'PK'
            ? (field.attributes.Alias ?? '')
            : modelerImportCamel(
                runtimeFieldId(field),
                design.attributes.DDLConvertCamel !== 'false',
              );
        if (external !== runtimeFieldId(field))
          fail(
            keyPath,
            '原典のキーIDと実行項目IDが一致しません。明示的なエイリアスを揃えてください: ' +
              field.id +
              ' → ' +
              external,
          );
        return external;
      });
      if (
        key.components?.some(
          (component) => component.ascDesc !== undefined && !['A', 'D'].includes(component.ascDesc),
        )
      )
        fail(keyPath, '昇降はA/Dだけ変換できます。未知の指定は設計に保持します。');
      const output: ModelKey = {
        type: key.type,
        fields: mapped,
        ...(key.type === 'XK'
          ? {
              components: mapped.map((field, i) => ({
                field,
                sortKey: order(i),
                ascDesc: key.components?.[i]?.ascDesc === 'D' ? 'D' : 'A',
              })),
            }
          : {}),
      };
      desiredKeys.push(output);
      addEntry({
        kind: 'key',
        designTable: id,
        designId: key.id ?? String(index),
        runtimeTable: targetId,
        runtimeId: key.type + ':' + runtimeKeyFieldTokens(output).join(';'),
      });
      if (key.type === 'PK') {
        const pk = next.keys.find((item) => item.type === 'PK');
        if (pk && json(pk.fields) !== json(output.fields))
          fail(keyPath, '一次識別子の変更は拒否します。既存PKを保持します。');
        else if (!pk) {
          const created = webKey(output);
          next.keys.push(created);
          difference(targetId + '/keys[PK]', undefined, created);
        }
      } else if (!next.keys.some((item) => sameKey(item, output))) {
        const created = webKey(output);
        next.keys.push(created);
        difference(targetId + '/keys[' + index + ']', undefined, created);
      }
      metadataNotes(plan, keyPath, key.attributes ?? {}, []);
    }
    for (const field of into.fields)
      if (!table.fields.some((item) => runtimeFieldId(item) === field.id))
        difference(targetId + '/fields[' + field.id + ']', field, undefined, true);
    for (const key of into.keys)
      if (!desiredKeys.some((item) => sameKey(item, key)))
        difference(
          targetId + '/keys[' + key.type + ':' + key.fields.join(';') + ']',
          key,
          undefined,
          true,
        );
    if (table.scripts.length || table.references.length)
      plan.notes.push({
        path,
        message:
          '設計のスクリプト・既存Referは転記しません。原典のテーブル取込の対象外で、設計に保持します。',
      });
    metadataNotes(plan, path, table.attributes, [
      'ID',
      'Name',
      'Alias',
      'SortKey',
      'Descriptions',
      'SubsystemID',
    ]);
    runtime.tables = old
      ? runtime.tables.map((item) => (item === old ? next : item))
      : [...runtime.tables, next];
  }
  // Requested Web extension: Modeler domain/key correspondence → Driver Refer.
  // DIM does not create Refer. Modeler.java:16503–16529 describes optionality;
  // Driver XF300.java:7650–7688 reads target fields/with fields, not DB constraints.
  for (const relation of design.relationships) {
    if (!selected.has(relation.to) && !selected.has(relation.from)) continue;
    const path = 'relationships[' + relation.id + ']';
    if (!selected.has(relation.to) || !selected.has(relation.from)) {
      fail(path, '関連の両端テーブルを選択してください: ' + relation.from + ' → ' + relation.to);
      continue;
    }
    const problems = modelRelationDiagnostics(design, relation);
    if (problems.length) {
      for (const problem of problems) fail(path, problem);
      continue;
    }
    const result = classifyModelRelation(
      { ...design, relationships: design.relationships.filter((item) => item !== relation) },
      relation.from,
      relation.attributes.TableKey1ID ?? '',
      relation.to,
      relation.attributes.TableKey2ID ?? '',
    );
    const into = runtime.tables.find((item) => item.id === tableIds.get(relation.to));
    const target = runtime.tables.find((item) => item.id === tableIds.get(relation.from));
    if (!into || !target || !result.type) continue;
    const source = design.tables.find((item) => item.id === relation.from)!;
    const key = source.keys.find((item) => item.id === relation.attributes.TableKey1ID)!;
    const pairs = key.fields.map((id) => result.pairs.find((pair) => pair.from === id)!);
    const refId = 'design:' + relation.id;
    const old = into.references.find((item) => item.id === refId);
    const ref = {
      id: refId,
      target: target.id,
      alias: old?.alias ?? '',
      fields: pairs.map((pair) => into.id + '.' + fieldsByTable.get(relation.to)!.get(pair.to)),
      targetFields: pairs.map((pair) => fieldsByTable.get(relation.from)!.get(pair.from)!),
      displayFields: old?.displayFields ?? [],
      enforce: false,
      attributes: {
        ...old?.attributes,
        Order: old?.attributes.Order ?? order(into.references.length + 1),
        Optional: relationshipExistence(design, relation)[0]!.optional ? 'T' : 'F',
      },
    };
    if (relation.attributes.ExistWhen1 || relation.attributes.ExistWhen2)
      plan.notes.push({
        path,
        message:
          '存在条件は設計の説明として保持します。参照の任意性へ反映しますが、条件式やDB制約として実行しません。',
      });
    difference(into.id + '/references[' + refId + ']', old, ref);
    into.references = old
      ? into.references.map((item) => (item === old ? ref : item))
      : [...into.references, ref];
    addEntry({
      kind: 'reference',
      designTable: relation.to,
      designId: relation.id,
      runtimeTable: into.id,
      runtimeId: refId,
      ...(relation.sourceNodeId ? { sourceNodeId: relation.sourceNodeId } : {}),
    });
    metadataNotes(plan, path, relation.attributes, [
      'ID',
      'Type',
      'Table1ID',
      'Table2ID',
      'TableKey1ID',
      'TableKey2ID',
      'ExistWhen1',
      'ExistWhen2',
    ]);
  }
  for (const entry of oldEntries.filter(
    (item) => item.kind === 'reference' && selected.has(item.designTable),
  ))
    if (
      !plan.entries.some(
        (item) =>
          item.kind === entry.kind &&
          item.designTable === entry.designTable &&
          item.designId === entry.designId,
      )
    )
      difference(
        entry.runtimeTable + '/references[' + entry.runtimeId + ']',
        previous?.tables
          .find((table) => table.id === entry.runtimeTable)
          ?.references.find((ref) => ref.id === entry.runtimeId),
        undefined,
        true,
      );
  try {
    convertDesignFunctions(plan, design, runtime);
  } catch (error) {
    fail('functions', '機能の出自・入出力を解決できません: ' + String(error));
  }
  for (const entry of oldEntries.filter(selectedEntry))
    if (
      !plan.entries.some(
        (item) =>
          item.kind === entry.kind &&
          item.designTable === entry.designTable &&
          item.designId === entry.designId &&
          item.runtimeTable === entry.runtimeTable &&
          item.runtimeId === entry.runtimeId,
      )
    )
      plan.entries.push({ ...entry, retained: true });
  for (const fn of design.functions.filter((fn) => !request.functions?.includes(fn.id)))
    plan.notes.push({
      path: 'functions[' + fn.id + ']',
      message:
        '未選択の設計機能は保持します。必要なら機能も明示的に選択して変換するか、変換後の画面・ルール設計で作成してください。',
    });
  candidate.mappings = candidate.mappings.filter(
    (mapping) =>
      !(
        mapping.designDocument === design.id &&
        mapping.runtimeDocument === runtime.id &&
        selected.has(mapping.designId)
      ),
  );
  for (const [designId, runtimeId] of tableIds)
    candidate.mappings.push({
      designDocument: design.id,
      designId,
      runtimeDocument: runtime.id,
      runtimeId,
      confirmed: true,
    });
  candidate.designConversions = [
    ...oldConversions.filter(
      (record) => record.designDocument !== design.id || record.runtimeDocument !== runtime.id,
    ),
    {
      format: 1,
      designDocument: design.id,
      runtimeDocument: runtime.id,
      sourceHash: design.sourceHash,
      entries: [...oldEntries.filter((entry) => !selectedEntry(entry)), ...plan.entries],
    },
  ];
  const parsed = applicationSchema.safeParse(candidate);
  if (!parsed.success)
    for (const issue of parsed.error.issues) fail(issue.path.join('/'), issue.message);
  else
    plan.issues.push(
      ...validateApplication(candidate).filter((issue) => issue.document === runtime.id),
    );
  return plan;
}

/** Cancellation simply discards the plan. Refused definitions and original bytes stay editable. */
export function applyDesignConversion(
  current: ApplicationDefinition,
  plan: DesignConversionPlan,
): ApplicationDefinition {
  if (json(current) !== plan.baseline)
    throw new Error('設計または実行定義が変わりました。変換内容を確認し直してください。');
  if (plan.issues.some((issue) => issue.severity === 'error'))
    throw new Error('変換できない要素があります。設計を修正してください。');
  const next = applicationSchema.parse(structuredClone(plan.definition));
  if (
    validateApplication(next).some(
      (issue) => issue.document === plan.request.runtimeDocument && issue.severity === 'error',
    )
  )
    throw new Error('実行定義の検査に失敗しました。変換内容を確認し直してください。');
  return next;
}
