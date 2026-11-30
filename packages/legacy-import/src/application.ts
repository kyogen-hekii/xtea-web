import {
  applicationSchema,
  nativeReferenceOrder,
  runtimeKeyProjection,
  projectNativeDefinitions,
  projectNativeDomain,
  editorSystemFromTree,
  decodeLegacyEol,
  nativeDiagramPosition,
  projectERSamples,
  nativeTerminalIndex,
  sortSystemTerms,
  sortMaintenanceLogs,
  type MaintenanceLog,
  type ApplicationDefinition,
  type LegacyBundle,
  type ModelScript,
  type ScreenField,
  type SystemTerm,
  type XmlNode,
} from '@xtea/model';
import { LegacyImportError } from './xml';

const child = (node: XmlNode | undefined, name: string) =>
  node?.children.filter((item) => item.name === name) ?? [];
const list = (value = '') =>
  value
    .split(/[;,]/)
    .map((part) => part.trim())
    .filter(Boolean);
/**
 * 旧Modeler/Driverは項目一覧をTableField@SortKey（設計）・Field@Order（実行）の
 * 属性文字列昇順（XeadNode.compareToと同じコード単位比較）で表示する。要素の物理順は
 * 保存時に並び替えられないため一致するとは限らない（MfgOrder.xeadでは物理末尾の項目が
 * SortKey=0030で3番目に表示される）。取込では原典の表示順を配列順へ投影する。欠落・同一値は
 * 元の物理順を安定に保つ。戻り値は並び替え後の添字。
 */
const nativeFieldOrderIndices = (nodes: XmlNode[], attribute: string) =>
  nodes
    .map((node, index) => ({
      index,
      order: node.attributes[attribute] ?? '',
    }))
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.index - b.index))
    .map((entry) => entry.index);
const recordOrdered = (nodes: XmlNode[]) =>
  nativeFieldOrderIndices(nodes, 'Order').map((index) => nodes[index]!);
const number = (value: string | undefined, fallback: number) =>
  value !== undefined && Number.isFinite(Number(value)) ? Number(value) : fallback;
function scripts(node: XmlNode | undefined): ModelScript[] {
  // XFUtility:6886-6888 compares Order as strings (not numbers). Ties retain XML order.
  return recordOrdered(child(node, 'Script')).map((script) => ({
    id: script.id,
    name: script.attributes.Name ?? '',
    event: script.attributes.EventP ?? '',
    phase: script.attributes.EventR ?? '',
    text: (script.attributes.Text || script.text).replaceAll('#EOL#', '\n'),
    attributes: script.attributes,
  }));
}
function fields(node: XmlNode | undefined, kind: string): ScreenField[] {
  return recordOrdered(child(node, kind)).map((item) => ({
    sourceNodeId: item.id,
    source: item.attributes.DataSource ?? '',
    caption: /CAPTION\(([^)]*)\)/.exec(item.attributes.FieldOptions ?? '')?.[1] ?? '',
    options: item.attributes.FieldOptions ?? '',
    visible: !list(item.attributes.FieldOptions).includes('HIDDEN'),
    attributes: { ...item.attributes },
  }));
}
function buttons(node: XmlNode | undefined, kind = 'Button') {
  // XF100.setupFunctionKeysAndButtons (944–979): buttons are consumed in DOM
  // order, unlike fields/scripts. Order is not a Button ordering contract.
  return child(node, kind).map((button) => ({
    sourceNodeId: button.id,
    caption: button.attributes.Caption ?? '',
    action: button.attributes.Action ?? '',
    ...(button.attributes.Number === undefined ? {} : { number: button.attributes.Number }),
    ...(button.attributes.Position === undefined
      ? {}
      : { position: button.attributes.Position.trim() ? Number(button.attributes.Position) : NaN }),
    attributes: { ...button.attributes },
  }));
}
/** 出自（nodeId）で元ノードを引けるようにする。業務IDは重複し得るため対応付けの鍵にしない。 */
const indexNodes = (tree: XmlNode) => {
  const nodes = new Map<string, XmlNode>();
  const walk = (node: XmlNode) => {
    nodes.set(node.id, node);
    for (const child of node.children) walk(child);
  };
  walk(tree);
  return nodes;
};
/**
 * 投影対象の元ノードを出自で解決する。見つからない場合は空の投影を黙って返すのではなく、
 * 曖昧さのない不正な入力条件として報告する（業務IDの照合だと重複IDの最初のノードへ
 * 誤対応し、項目の脱落や属性の誤対応が起きていた）。
 */
const sourceNode = (
  nodes: Map<string, XmlNode>,
  origin: { nodeId: string; path: string },
  kind: string,
): XmlNode => {
  const node = nodes.get(origin.nodeId);
  if (!node)
    throw new LegacyImportError(
      '取り込んだ元定義との対応が壊れています（' +
        kind +
        ' ' +
        origin.path +
        '）。元ファイルを含めて再度取り込んでください。',
    );
  return node;
};
export function applicationFromLegacy(
  bundle: LegacyBundle,
  trees: Record<string, XmlNode>,
): ApplicationDefinition {
  return applicationSchema.parse({
    formatVersion: 2,
    mappings: bundle.mappingCandidates
      .filter((item) => item.kind === 'table')
      .map((item) => ({
        designDocument: item.designSourceId,
        designId: item.designId,
        runtimeDocument: item.runtimeSourceId,
        runtimeId: item.runtimeId,
        confirmed: false,
      })),
    documents: bundle.documents.map((document) => {
      const tree = trees[document.id];
      if (!tree)
        throw new LegacyImportError(
          '取り込んだ定義（' +
            document.id +
            '）の元ツリーがありません。元ファイルを含めて再度取り込んでください。',
        );
      const nodeById = indexNodes(tree);
      return {
        id: document.id,
        kind: document.kind,
        name: document.systemName,
        sourceHash: document.sha256,
        ...(document.kind === 'runtime' ? { functionDefinitionIdentityVersion: 1 as const } : {}),
        sourceTree: tree ? JSON.stringify(tree) : '',
        fieldIdentityVersion: 1 as const,
        ...(document.kind === 'design'
          ? {
              designFunctionIdentityVersion: 1 as const,
              modelerBookmarkProvenanceVersion: 1 as const,
            }
          : {}),
        editorSystem: editorSystemFromTree(tree),
        ...(document.kind === 'design'
          ? { nativeDefinitions: projectNativeDefinitions(tree) }
          : {}),
        // M02: System節。元属性（Descriptions/Version/RefFiles/DocFileFormat）と
        // System/Terms（用語とルール）を文書ごとに投影する。#EOL#の改行はここだけで復号し、
        // 未知の属性はsourceTreeとattributesに残す。
        system: {
          format: 1 as const,
          description: decodeLegacyEol(tree.attributes.Descriptions ?? ''),
          version: tree.attributes.Version ?? '',
          refFiles: tree.attributes.RefFiles ?? '',
          docFileFormat: tree.attributes.DocFileFormat ?? '',
          terms: sortSystemTerms(
            child(tree, 'Terms').map((termNode): SystemTerm => ({
              // 内部識別は元ツリーのノードID（パース時に一意採番）。
              // Terms@IDの原文は重複・欠落があり得るため編集対象の特定には使わず、
              // 原文はattributes.IDにそのまま残す（RV-02）。
              id: termNode.id,
              header: termNode.attributes.Header ?? '',
              description: decodeLegacyEol(termNode.attributes.Descriptions ?? ''),
              htmlFileName: termNode.attributes.HtmlFileName ?? '',
              sortKey: termNode.attributes.SortKey ?? '',
              attributes: termNode.attributes,
            })),
          ),
        },
        maintenanceLogs: sortMaintenanceLogs(
          child(tree, 'MaintenanceLog').map((node): MaintenanceLog => ({
            id: node.id, // source node identity; native ID may be missing or duplicated
            sortKey: node.attributes.SortKey ?? '',
            headder: node.attributes.Headder ?? '',
            description: decodeLegacyEol(node.attributes.Descriptions ?? ''),
            attributes: node.attributes,
          })),
        ),
        diagrams: child(tree, 'Subsystem').map((subsystem) => ({
          id: subsystem.attributes.ID ?? subsystem.id,
          name: subsystem.attributes.Name ?? '',
          attributes: subsystem.attributes,
          nativeRelationsExplicit: true,
          relations: child(subsystem, 'SubsystemRelationship').map((item) => {
            const index = (raw: string | undefined) => nativeTerminalIndex(raw) ?? -1;
            return {
              relationship: item.attributes.RelationshipID ?? '',
              visible: item.attributes.ShowOnModel !== 'false',
              sourceIndex: index(item.attributes.TerminalIndex1),
              targetIndex: index(item.attributes.TerminalIndex2),
              attributes: item.attributes,
            };
          }),
          nodes: child(subsystem, 'SubsystemTable').map((item) => {
            const position = nativeDiagramPosition(item.attributes.BoxPosition);
            return {
              table: item.attributes.TableID ?? '',
              x: position?.x ?? 0,
              y: position?.y ?? 0,
              visible: item.attributes.ShowOnModel !== 'false',
              // Keep native ExtDivLoc in this instance's attributes, including malformed
              // values; the width adapter supplies a safe display fallback without rewriting XML.
              instance: item.attributes.Instance ?? '',
              sourceNodeId: item.id,
              samples: projectERSamples(item),
              attributes: item.attributes,
            };
          }),
        })),
        // DataType nodes are document-local identities. Keep the native attributes verbatim,
        // including SQLExpression and unknown attributes; never coalesce same-typed entries.
        ...(document.kind === 'design' && child(tree, 'DataType').length
          ? {
              domains: {
                format: 1 as const,
                entries: child(tree, 'DataType').map(projectNativeDomain),
              },
            }
          : {}),
        attributes: tree?.attributes ?? {},
        scripts: ['LoginScript', 'ScriptFunctions'].flatMap((key) =>
          tree?.attributes[key]
            ? [
                {
                  id: key,
                  name: key,
                  event: key,
                  phase: '',
                  text: tree.attributes[key]!.replaceAll('#EOL#', '\n'),
                  attributes: {},
                },
              ]
            : [],
        ),
        tables: document.tables.map((table, index) => {
          // 業務IDは重複し得るため、出自（nodeId）で元ノードを対応付ける。ID照合だと重複時に
          // 最初のノードへ誤対応し、項目の脱落や属性の誤対応が起きていた。
          const node = sourceNode(nodeById, table, 'テーブル');
          // LegacyDocumentのtable.fieldsと同名子要素の列は同じ元ノードの同じ物理順で揃う。
          // 原典の表示順（ネイティブ順序属性）へ両方を一緒に並べ替える。
          const rawFieldNodes = child(node, document.kind === 'design' ? 'TableField' : 'Field');
          const fieldOrder = nativeFieldOrderIndices(
            rawFieldNodes,
            document.kind === 'design' ? 'SortKey' : 'Order',
          );
          const keyIdCounts = new Map<string, number>();
          for (const key of table.keys)
            if (key.id) keyIdCounts.set(key.id, (keyIdCounts.get(key.id) ?? 0) + 1);
          return {
            id: table.id || `native:${node.id}`,
            sourceNodeId: node.id,
            name: table.name,
            code: table.code,
            group: table.subsystemId,
            description: table.description,
            fields: fieldOrder.flatMap((fieldIndex) => {
              const field = table.fields[fieldIndex];
              const fieldNode = rawFieldNodes[fieldIndex];
              if (!field || !fieldNode)
                throw new LegacyImportError(
                  '取り込んだ元定義（' +
                    table.path +
                    '）の項目対応が壊れています。元ファイルを含めて再度取り込んでください。',
                );
              return [
                {
                  id: field.id,
                  sourceNodeId: fieldNode.id,
                  name: field.name,
                  type: field.dataType === 'DATETIME' ? 'TIMESTAMP' : field.dataType || 'VARCHAR',
                  ...(document.kind === 'design' && fieldNode.attributes.DataTypeID
                    ? { domainId: fieldNode.attributes.DataTypeID }
                    : {}),
                  size:
                    field.dataType === 'LONG VARCHAR' && !Number(field.length)
                      ? 32700
                      : number(field.length, 100),
                  scale: number(field.decimals, 0),
                  nullable: field.nullable ?? true,
                  virtual: field.virtual,
                  description:
                    document.kind === 'design'
                      ? decodeLegacyEol(field.description)
                      : field.description,
                  attributes: fieldNode.attributes ?? {},
                },
              ];
            }),
            keys: table.keys.map((key) => {
              // キーも出自（nodeId）で元ノードを対応付ける。投影した属性以外の未知属性は
              // 値ごと保持する（無言で落とさない）。実行形式（.xeaf）のKeyはType/Fields
              // だけで表現されるため、id/sortKey/componentsは設計の取込にしか現れない。
              // 出自（nodeId）で元ノードを対応付ける。取込元ツリーの全ノードは
              // nodeByIdに存在するはずであり、見つからないのは対応の破綻。未知属性を
              // 黙って空にするのではなく、項目と同じく明示的なエラーとして報告する。
              const keyNode = nodeById.get(key.nodeId);
              if (!keyNode)
                throw new LegacyImportError(
                  '取り込んだ元定義との対応が壊れています（キー ' +
                    key.path +
                    '）。元ファイルを含めて再度取り込んでください。',
                );
              const projectedAttributes =
                document.kind === 'design' ? ['ID', 'Type', 'SortKey'] : ['Type', 'Fields'];
              const unknownKeyAttributes = Object.fromEntries(
                Object.entries(keyNode.attributes).filter(
                  ([name]) => !projectedAttributes.includes(name),
                ),
              );
              const components = key.components?.map((component) => {
                const componentNode = nodeById.get(component.nodeId);
                if (!componentNode)
                  throw new LegacyImportError(
                    '取り込んだ元定義との対応が壊れています（キーの構成 ' +
                      component.path +
                      '）。元ファイルを含めて再度取り込んでください。',
                  );
                const unknownComponentAttributes = Object.fromEntries(
                  Object.entries(componentNode.attributes).filter(
                    ([name]) => !['FieldID', 'SortKey', 'AscDesc'].includes(name),
                  ),
                );
                return {
                  field: component.field,
                  ...(component.sortKey !== undefined ? { sortKey: component.sortKey } : {}),
                  ...(component.ascDesc !== undefined ? { ascDesc: component.ascDesc } : {}),
                  ...(Object.keys(unknownComponentAttributes).length
                    ? { attributes: unknownComponentAttributes }
                    : {}),
                };
              });
              const hasComponentMetadata = components?.some(
                (component) =>
                  component.sortKey !== undefined ||
                  component.ascDesc !== undefined ||
                  component.attributes !== undefined,
              );
              return {
                type: key.type,
                ...(document.kind === 'runtime'
                  ? runtimeKeyProjection(key.type, key.fields)
                  : { fields: key.fields }),
                ...(document.kind === 'runtime'
                  ? { id: keyNode.id }
                  : key.id !== undefined
                    ? { id: key.id }
                    : {}),
                ...(document.kind === 'design' && (!key.id || keyIdCounts.get(key.id)! > 1)
                  ? { sourceNodeId: keyNode.id }
                  : {}),
                ...(key.sortKey !== undefined ? { sortKey: key.sortKey } : {}),
                ...(components && hasComponentMetadata ? { components } : {}),
                ...(Object.keys(unknownKeyAttributes).length
                  ? { attributes: unknownKeyAttributes }
                  : {}),
              };
            }),
            references: nativeReferenceOrder(child(node, 'Refer')).map((ref) => ({
              id: ref.id,
              target: ref.attributes.ToTable ?? '',
              alias: ref.attributes.TableAlias ?? '',
              fields: list(ref.attributes.WithKeyFields),
              targetFields: list(ref.attributes.ToKeyFields),
              displayFields: list(ref.attributes.Fields),
              enforce: false,
              attributes: ref.attributes,
            })),
            scripts: scripts(node),
            attributes: node?.attributes ?? {},
            position: {
              x: number(node?.attributes.X, (index % 3) * 660),
              y: number(node?.attributes.Y, Math.floor(index / 3) * 150),
            },
          };
        }),
        functions: document.functions.map((fn) => {
          const node = sourceNode(nodeById, fn, '機能');
          return {
            id: fn.id,
            sourceNodeId: node.id,
            name: fn.name,
            type: fn.type,
            group: fn.subsystemId,
            table:
              node?.attributes.PrimaryTable || node?.attributes.HeaderTable || fn.tableIds[0] || '',
            headerKeys: list(node?.attributes.HeaderKeyFields),
            ...(fn.type === 'XF310' && node.attributes.AddRowListTable
              ? {
                  addRowList: {
                    table: node.attributes.AddRowListTable,
                    columns: fields(node, 'AddRowListColumn'),
                    filters: fields(node, 'AddRowListFilter'),
                    buttons: buttons(node, 'AddRowListButton'),
                    // Explicit Web exchange extension; native mappings need newer source evidence.
                    mapping: list(node.attributes.WebAddRowListFromFields).map((from, index) => ({
                      from,
                      to: list(node.attributes.WebAddRowListToFields)[index] ?? '',
                    })),
                    headerMapping: list(node.attributes.WebAddRowListHeaderFields).map(
                      (from, index) => ({
                        from,
                        to: list(node.attributes.WebAddRowListWithFields)[index] ?? '',
                      }),
                    ),
                    fixedWhere: node.attributes.WebAddRowListFixedWhere ?? '',
                    orderBy: node.attributes.WebAddRowListOrderBy ?? '',
                    attributes: Object.fromEntries(
                      Object.entries(node.attributes).filter(
                        ([key]) => key.startsWith('AddRowList') || key.startsWith('WebAddRowList'),
                      ),
                    ),
                  },
                }
              : {}),
            details: ['XF300', 'XF390'].includes(fn.type)
              ? recordOrdered(child(node, 'Detail')).map((detail) => ({
                  id: detail.id,
                  sourceNodeId: detail.id,
                  name: detail.attributes.Caption ?? '',
                  table: detail.attributes.Table ?? '',
                  headerFields: list(detail.attributes.HeaderKeyFields),
                  keyFields: list(detail.attributes.KeyFields),
                  columns: fields(detail, 'Column'),
                  filters: fields(detail, 'Filter'),
                  buttons: buttons(detail),
                  scripts: scripts(detail),
                  attributes: detail.attributes,
                }))
              : fn.type === 'XF310' && node?.attributes.DetailTable
                ? [
                    {
                      id: 'detail',
                      name:
                        document.tables.find((table) => table.id === node.attributes.DetailTable)
                          ?.name ?? '',
                      table: node.attributes.DetailTable,
                      headerFields: list(node.attributes.HeaderKeyFields),
                      keyFields: list(node.attributes.DetailKeyFields),
                      columns: fields(node, 'Column'),
                      filters: [],
                      buttons: [],
                      scripts: [],
                      attributes: {
                        OrderBy: node.attributes.DetailOrderBy ?? '',
                        FixedWhere: node.attributes.DetailFixedWhere ?? '',
                      },
                    },
                  ]
                : [],
            description:
              document.kind === 'design' ? decodeLegacyEol(fn.description) : fn.description,
            columns: fields(node, 'Column'),
            ...(fn.type === 'XF110' ? { batchFields: fields(node, 'BatchField') } : {}),
            ...(['XF290', 'XF390'].includes(fn.type)
              ? {
                  phrases: recordOrdered(
                    child(node, fn.type === 'XF290' ? 'Phrase' : 'HeaderPhrase'),
                  ).map((phrase) => ({
                    id: phrase.id,
                    sourceNodeId: phrase.id,
                    attributes: { ...phrase.attributes },
                  })),
                }
              : {}),
            fields: [
              ...fields(node, 'Field'),
              ...(fn.type === 'XF200'
                ? recordOrdered(child(node, 'Tab')).flatMap((tab) =>
                    fields(tab, 'TabField').map((field) => ({ ...field, tab: tab.id })),
                  )
                : []),
            ],
            ...(fn.type === 'XF200'
              ? {
                  tabs: recordOrdered(child(node, 'Tab')).map((tab) => ({
                    id: tab.id,
                    sourceNodeId: tab.id,
                    caption: tab.attributes.Caption ?? '',
                    attributes: { ...tab.attributes },
                  })),
                }
              : {}),
            filters: fields(node, 'Filter'),
            attributes: node?.attributes ?? {},
            buttons: buttons(node),
            scripts: [
              ...scripts(node),
              ...(node?.attributes.Script
                ? [
                    {
                      id: node.id + '-script',
                      name: fn.name,
                      event: 'execute',
                      phase: '',
                      text: node.attributes.Script.replaceAll('#EOL#', '\n'),
                      attributes: {},
                    },
                  ]
                : []),
            ],
          };
        }),
        relationships: document.relationships.map((relation) => {
          const node = sourceNode(nodeById, relation, '関連');
          return {
            id: relation.id || `native:${node.id}`,
            sourceNodeId: node.id,
            type: relation.type,
            from: relation.fromTable,
            to: relation.toTable,
            attributes: node.attributes,
          };
        }),
        menus: document.menus.map((menu) => {
          const node = sourceNode(nodeById, menu, 'Menu');
          const options = child(node, 'Option')
            .map((option, position) => ({ option, position }))
            .sort((a, b) => {
              const ai = Number(a.option.attributes.Index);
              const bi = Number(b.option.attributes.Index);
              return (
                (Number.isFinite(ai) ? ai : Infinity) - (Number.isFinite(bi) ? bi : Infinity) ||
                a.position - b.position
              );
            })
            .map(({ option }) => ({
              functionId: option.attributes.FunctionID ?? '',
              sourceNodeId: option.id,
              ...(option.attributes.Index === undefined ? {} : { index: option.attributes.Index }),
              ...(option.attributes.OptionName === undefined
                ? {}
                : { optionName: option.attributes.OptionName }),
              attributes: { ...option.attributes },
            }));
          return {
            id: menu.id,
            sourceNodeId: node.id,
            name: menu.name,
            functions: options.map((entry) => entry.functionId).filter(Boolean),
            options,
            attributes: { ...node.attributes },
            ...(node.attributes.HelpURL === undefined ? {} : { helpUrl: node.attributes.HelpURL }),
          };
        }),
        groups: document.subsystems.map((group) => {
          const node = sourceNode(nodeById, group, 'サブシステム');
          return {
            id: group.id,
            name: group.name,
            description: decodeLegacyEol(node.attributes.Descriptions ?? ''),
            sortKey: node.attributes.SortKey ?? '',
            sourceNodeId: node.id,
            attributes: node.attributes,
          };
        }),
      };
    }),
  });
}
