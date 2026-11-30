import { createHash, randomUUID } from 'node:crypto';
import {
  LEGACY_FILE_LIMIT,
  legacyImportInputSchema,
  legacyBundleSchema,
  type LegacyDocument,
  type LegacyBundle,
  type LegacyImportInput,
  type XmlNode,
} from '@xtea/model';
import { decodeXml, parseXml, LegacyImportError } from './xml';
import { nativePathAttributes, nativePathScope } from './native-paths';
export { LegacyImportError, LegacyXmlLimitError, createXmlParser, parseXml } from './xml';
export { applicationFromLegacy } from './application';
export { exportRuntimeFunctionsXml } from './function-export';
export { encodeWindows932, exportLegacyDocumentXml, exportLegacyDocument } from './project-export';
export {
  exportNativeDefinitionTree,
  exportRuntimeReferenceXml,
  exportNativeDefinitionsXml,
  exportRuntimeRowAdditionXml,
} from './native-export';

export type ImportedSource = { document: LegacyDocument; bytes: Buffer; tree: XmlNode };
const children = (node: XmlNode, name: string) =>
  node.children.filter((child) => child.name === name);
const tokens = (text: string) =>
  text
    .split(/[;,]/)
    .map((part) => part.trim())
    .filter(Boolean);
const origin = (node: XmlNode) => ({ nodeId: node.id, path: node.path });

function projectDocument(
  tree: XmlNode,
  info: Pick<
    LegacyDocument,
    'id' | 'kind' | 'filename' | 'sha256' | 'bytes' | 'encoding' | 'importedAt'
  >,
): LegacyDocument {
  const used = new Map<string, Set<string>>();
  const read = (node: XmlNode, key: string) => {
    const keys = used.get(node.id) ?? new Set<string>();
    used.set(node.id, keys);
    keys.add(key);
    return node.attributes[key] ?? '';
  };
  /** 属性が無いことは意味を持つ（原典のgetAttributeと同じ""扱い）ため、任意値はそのまま返す。 */
  const readOptional = (node: XmlNode, key: string) => {
    const keys = used.get(node.id) ?? new Set<string>();
    used.set(node.id, keys);
    keys.add(key);
    return node.attributes[key];
  };
  const mark = (node: XmlNode) => {
    if (!used.has(node.id)) used.set(node.id, new Set());
  };
  const design = info.kind === 'design';
  const designEvidence =
    tree.children.some((node) => ['DataType', 'TableType', 'SubjectArea'].includes(node.name)) ||
    children(tree, 'Table').some((table) => children(table, 'TableField').length > 0);
  const runtimeTableEvidence = children(tree, 'Table').some(
    (table) => children(table, 'Field').length > 0,
  );
  const runtimeEvidence = children(tree, 'Menu').length > 0 || runtimeTableEvidence;
  if (
    // Menus are modeled/preserved in both kinds; a menu-only .xead is not a
    // contradictory runtime dialect. Table Field vs TableField remains evidence.
    (design && runtimeTableEvidence && !designEvidence) ||
    (!design && designEvidence && !runtimeEvidence)
  ) {
    throw new LegacyImportError(
      'ファイルの拡張子と定義の内容が一致していません。基本設計は.xead、実行仕様は.xeafを選んでください。',
    );
  }
  const warnings: string[] = [];
  const datatypeNodes = children(tree, 'DataType');
  const functionTypeNodes = children(tree, 'FunctionType');
  const datatypes = new Map(datatypeNodes.map((node) => [read(node, 'ID'), node]));
  const functionTypes = new Map(
    functionTypeNodes.map((node) => [read(node, 'ID'), read(node, 'Name')]),
  );
  const tables = children(tree, 'Table').map((table) => {
    const keys = children(table, design ? 'TableKey' : 'Key').map((key) => {
      // 構成要素の表示順はTableKeyField@SortKey属性文字列の昇順・安定
      // （XeadElement.compareTo + Collections.sortと同じ）。物理順ではない。
      const components = design
        ? children(key, 'TableKeyField')
            .map((field, index) => ({
              index,
              node: field,
              order: field.attributes.SortKey ?? '',
            }))
            .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.index - b.index))
            .map(({ node }) => {
              const sortKey = readOptional(node, 'SortKey');
              const ascDesc = readOptional(node, 'AscDesc');
              return {
                ...origin(node),
                field: read(node, 'FieldID'),
                ...(sortKey !== undefined ? { sortKey } : {}),
                ...(ascDesc !== undefined ? { ascDesc } : {}),
              };
            })
        : undefined;
      const keyId = design ? readOptional(key, 'ID') : undefined;
      const keySortKey = design ? readOptional(key, 'SortKey') : undefined;
      return {
        ...origin(key),
        type: read(key, 'Type'),
        ...(keyId !== undefined ? { id: keyId } : {}),
        ...(keySortKey !== undefined ? { sortKey: keySortKey } : {}),
        fields: components
          ? components.map((component) => component.field)
          : tokens(read(key, 'Fields')),
        ...(components ? { components } : {}),
      };
    });
    const primaryFields = new Set(
      keys.filter((key) => key.type === 'PK').flatMap((key) => key.fields),
    );
    const fields = children(table, design ? 'TableField' : 'Field').map((field) => {
      const id = read(field, 'ID');
      const nullable = read(field, design ? 'NotNull' : 'Nullable');
      const datatypeId = design ? read(field, 'DataTypeID') : '';
      const datatype = datatypes.get(datatypeId);
      if (design && datatypeId && !datatype)
        warnings.push('データ型 ' + datatypeId + ' が見つかりません（' + field.path + '）。');
      return {
        ...origin(field),
        id,
        name: read(field, 'Name'),
        alias: read(field, design ? 'Alias' : 'ColumnName'),
        dataType: datatype
          ? read(datatype, 'BasicType')
          : design
            ? datatypeId
            : read(field, 'Type'),
        length: datatype ? read(datatype, 'Length') : design ? '' : read(field, 'Size'),
        decimals: datatype ? read(datatype, 'Decimal') : design ? '' : read(field, 'Decimal'),
        nullable: design
          ? nullable === 'true'
            ? false
            : nullable === 'false'
              ? true
              : null
          : nullable === 'T'
            ? true
            : nullable === 'F'
              ? false
              : null,
        primaryKey: primaryFields.has(id),
        // Only this flag is interpreted; other TypeOptions remain in the retained report.
        virtual: !design && tokens(field.attributes.TypeOptions ?? '').includes('VIRTUAL'),
        description: read(field, design ? 'Descriptions' : 'Remarks'),
      };
    });
    return {
      ...origin(table),
      id: read(table, 'ID'),
      name: read(table, 'Name'),
      code: design ? read(table, 'SortKey') : read(table, 'ID'),
      subsystemId: read(table, 'SubsystemID'),
      description: read(table, design ? 'Descriptions' : 'Remarks'),
      fields,
      keys,
      references: children(table, 'Refer').map((refer) => ({
        ...origin(refer),
        targetTable: read(refer, 'ToTable'),
        fields: read(refer, 'WithKeyFields'),
        targetFields: read(refer, 'ToKeyFields'),
      })),
    };
  });
  const functions = children(tree, 'Function').map((fn) => {
    const tableIds = new Set<string>();
    const calledFunctionIds = new Set<string>();
    if (design) {
      for (const io of children(fn, 'IOTable')) tableIds.add(read(io, 'TableID'));
      for (const call of children(fn, 'FunctionUsedByThis'))
        calledFunctionIds.add(read(call, 'FunctionID'));
    } else {
      for (const key of [
        'PrimaryTable',
        'HeaderTable',
        'DetailTable',
        'BatchTable',
        'AddRowListTable',
        'StructureTable',
      ]) {
        const id = read(fn, key);
        if (id) tableIds.add(id);
      }
      for (const key of [
        'DetailFunction',
        'HeaderFunction',
        'FunctionAfterInsert',
        'BatchRecordFunction',
      ]) {
        const id = read(fn, key);
        if (id && !(key === 'DetailFunction' && id === 'NONE')) calledFunctionIds.add(id);
      }
      for (const detail of children(fn, 'Detail')) {
        const id = read(detail, 'Table');
        if (id) tableIds.add(id);
        const target = read(detail, 'DetailFunction');
        // XF300 treats DetailFunction="NONE" as disabling row selection, not a function ID.
        if (target && target !== 'NONE') calledFunctionIds.add(target);
      }
    }
    const fields: LegacyDocument['functions'][number]['fields'] = [];
    const walk = (node: XmlNode, parent: string) => {
      const types =
        parent === 'Function'
          ? ['Column', 'Filter', 'Field', 'BatchField', 'AddRowListColumn', 'AddRowListFilter']
          : parent === 'Tab'
            ? ['TabField']
            : ['Column', 'Filter'];
      if (types.includes(node.name)) {
        fields.push({
          ...origin(node),
          kind: node.name,
          dataSource: read(node, 'DataSource'),
          options: read(node, 'FieldOptions'),
        });
      }
      if (
        (parent !== 'Tab' && node.name === 'Button') ||
        (parent === 'Function' && node.name === 'AddRowListButton')
      ) {
        const action = read(node, 'Action');
        for (const match of action.matchAll(/(?:CALL|CALL_TO_ADD)\(([^),;]+)/g)) {
          calledFunctionIds.add(match[1]!.trim());
        }
      }
      if (
        parent === 'Function' &&
        ((node.name === 'Tab' && fn.attributes.Type === 'XF200') ||
          (node.name === 'Detail' && ['XF300', 'XF390'].includes(fn.attributes.Type ?? '')))
      ) {
        read(node, 'Caption');
        read(node, 'Order');
        for (const child of node.children) walk(child, node.name);
      }
    };
    if (!design) for (const child of fn.children) walk(child, 'Function');
    return {
      ...origin(fn),
      id: read(fn, 'ID'),
      name: read(fn, 'Name'),
      code: design ? read(fn, 'SortKey') : read(fn, 'ID'),
      type: design
        ? (functionTypes.get(read(fn, 'FunctionTypeID')) ?? fn.attributes.FunctionTypeID ?? '')
        : read(fn, 'Type'),
      subsystemId: read(fn, 'SubsystemID'),
      description: read(fn, design ? 'Descriptions' : 'Remarks'),
      tableIds: [...tableIds].filter(Boolean),
      calledFunctionIds: [...calledFunctionIds].filter(Boolean),
      fields,
      execution: 'unsupported' as const,
    };
  });
  const subsystems = children(tree, 'Subsystem').map((node) => ({
    ...origin(node),
    id: read(node, 'ID'),
    name: read(node, 'Name'),
  }));
  const relationships = children(tree, 'Relationship').map((node) => ({
    ...origin(node),
    id: read(node, 'ID'),
    type: read(node, 'Type'),
    fromTable: read(node, 'Table1ID'),
    toTable: read(node, 'Table2ID'),
  }));
  const menus = children(tree, 'Menu').map((node) => ({
    ...origin(node),
    id: read(node, 'ID'),
    name: read(node, 'Name'),
    functionIds: children(node, 'Option').map((option) => read(option, 'FunctionID')),
  }));
  const scripts: LegacyDocument['scripts'] = [];
  const collectScripts = (node: XmlNode, ownerId: string) => {
    const owner = ['Table', 'Function'].includes(node.name) ? (node.attributes.ID ?? '') : ownerId;
    if (node.name === 'Script') {
      mark(node);
      const text = readOptional(node, 'Text') ?? node.text;
      if (text.trim())
        scripts.push({
          ...origin(node),
          kind: 'element',
          name: read(node, 'Name'),
          ownerId: owner,
          event: [read(node, 'EventP'), read(node, 'EventR')].filter(Boolean).join(' / '),
          text,
        });
    }
    const attributes =
      node === tree
        ? ([
            ['LoginScript', 'login'],
            ['ScriptFunctions', 'shared'],
          ] as const)
        : node.name === 'Function'
          ? ([['Script', 'function']] as const)
          : [];
    for (const [key, kind] of attributes) {
      const text = read(node, key);
      if (text.trim())
        scripts.push({ ...origin(node), kind, name: key, ownerId: owner, event: '', text });
    }
    const scopes =
      node === tree
        ? ['Function', 'Table']
        : ['Table', 'Detail'].includes(node.name)
          ? ['Script']
          : node.name === 'Function'
            ? ['Script', 'Detail']
            : [];
    for (const child of node.children)
      if (scopes.includes(child.name)) collectScripts(child, owner);
  };
  collectScripts(tree, 'System');
  for (const log of children(tree, 'MaintenanceLog')) {
    for (const key of ['ID', 'SortKey', 'Descriptions', design ? 'Headder' : 'Header'])
      read(log, key);
    // Some runtime producers retain the Modeler spelling.
    if (!design && !Object.hasOwn(log.attributes, 'Header')) read(log, 'Headder');
  }
  const systemName = read(tree, 'Name');
  const systemVersion = read(tree, 'Version');
  const sourceFormatVersion = read(tree, 'FormatVersion');
  const groups = new Map<string, LegacyDocument['retained'][number]>();
  const retain = (
    node: XmlNode,
    kind: 'element' | 'attribute',
    name: string,
    scope: string,
    documented: boolean,
  ) => {
    const path = node.path.replace(/\[\d+\]/g, '');
    const key = kind + ':' + scope + ':' + name;
    const entry = groups.get(key) ?? {
      kind,
      path,
      scope,
      name,
      documented,
      count: 0,
      examples: [],
    };
    entry.count++;
    if (entry.examples.length < 3) entry.examples.push(node.id);
    groups.set(key, entry);
  };
  const scan = (node: XmlNode, parent: string) => {
    const scope = nativePathScope(info.kind, node, parent);
    const known = nativePathAttributes(info.kind, scope);
    const mapped = used.get(node.id);
    if (!mapped || !known) retain(node, 'element', node.name, scope, !!known);
    for (const key of Object.keys(node.attributes))
      if (!mapped?.has(key) || !known?.has(key))
        retain(node, 'attribute', key, scope, known?.has(key) ?? false);
    for (const child of node.children) scan(child, scope);
  };
  scan(tree, '');
  const duplicates = (items: { id: string }[], label: string) => {
    const ids = new Set<string>();
    for (const item of items) {
      if (!item.id) warnings.push(label + 'にIDのない要素があります。');
      else if (ids.has(item.id)) warnings.push(label + 'のID ' + item.id + ' が重複しています。');
      ids.add(item.id);
    }
  };
  duplicates(tables, 'テーブル');
  duplicates(functions, '機能');
  for (const table of tables) duplicates(table.fields, table.name + 'の項目');
  const tableIds = new Set(tables.map((table) => table.id));
  const functionIds = new Set(functions.map((fn) => fn.id));
  for (const fn of functions) {
    for (const id of fn.tableIds)
      if (!tableIds.has(id)) warnings.push(fn.id + 'の参照テーブル ' + id + ' が見つかりません。');
    for (const id of fn.calledFunctionIds)
      if (!functionIds.has(id)) warnings.push(fn.id + 'の呼び出し先 ' + id + ' が見つかりません。');
  }
  const counts: Record<string, number> = Object.create(null);
  for (const node of tree.children) counts[node.name] = (counts[node.name] ?? 0) + 1;
  return {
    ...info,
    systemName,
    systemVersion,
    sourceFormatVersion,
    counts,
    tables,
    functions,
    subsystems,
    relationships,
    menus,
    scripts,
    retained: [...groups.values()],
    warnings,
  };
}

export function importLegacyFiles(input: LegacyImportInput): {
  bundle: LegacyBundle;
  sources: ImportedSource[];
} {
  const parsed = legacyImportInputSchema.parse(input);
  const kinds = new Set<string>();
  const sources = parsed.files.map((file) => {
    const kind = /\.xead$/i.test(file.name) ? 'design' : 'runtime';
    if (kinds.has(kind))
      throw new LegacyImportError('基本設計と実行仕様は、それぞれ1ファイルずつ選んでください。');
    kinds.add(kind);
    if (!file.base64 || file.base64.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(file.base64)) {
      throw new LegacyImportError(
        'ファイルの送信形式が正しくありません。ファイルを選び直してください。',
      );
    }
    const bytes = Buffer.from(file.base64, 'base64');
    if (bytes.toString('base64') !== file.base64)
      throw new LegacyImportError('ファイルの送信形式が正しくありません。');
    if (bytes.length > LEGACY_FILE_LIMIT)
      throw new LegacyImportError('1ファイルは5MB以内で選んでください。');
    const { text, encoding } = decodeXml(bytes);
    const tree = parseXml(text);
    const document = projectDocument(tree, {
      id: randomUUID(),
      kind,
      filename: file.name,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
      encoding,
      importedAt: new Date().toISOString(),
    });
    return { document, bytes, tree };
  });
  const documents = sources.map((source) => source.document);
  const design = documents.find((document) => document.kind === 'design');
  const runtime = documents.find((document) => document.kind === 'runtime');
  const mappingCandidates: LegacyBundle['mappingCandidates'] = [];
  if (design && runtime) {
    for (const kind of ['table', 'function'] as const) {
      const designs = kind === 'table' ? design.tables : design.functions;
      const runtimes = kind === 'table' ? runtime.tables : runtime.functions;
      for (const entry of designs) {
        if (
          entry.code &&
          designs.filter((item) => item.code === entry.code).length === 1 &&
          designs.filter((item) => item.id === entry.id).length === 1 &&
          runtimes.filter((item) => item.id === entry.code).length === 1
        ) {
          mappingCandidates.push({
            kind,
            designSourceId: design.id,
            designId: entry.id,
            runtimeSourceId: runtime.id,
            runtimeId: entry.code,
            basis: 'sort-key',
            status: 'unconfirmed',
          });
        }
      }
    }
  }
  return {
    bundle: legacyBundleSchema.parse({ formatVersion: 1, documents, mappingCandidates }),
    sources,
  };
}
