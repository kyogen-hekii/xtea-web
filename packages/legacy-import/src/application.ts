import {
  applicationSchema,
  type ApplicationDefinition,
  type LegacyBundle,
  type ModelScript,
  type ScreenField,
  type XmlNode,
} from '@xtea/model';

const child = (node: XmlNode | undefined, name: string) =>
  node?.children.filter((item) => item.name === name) ?? [];
const list = (value = '') =>
  value
    .split(/[;,]/)
    .map((part) => part.trim())
    .filter(Boolean);
const ordered = (nodes: XmlNode[]) =>
  [...nodes].sort((a, b) => Number(a.attributes.Order ?? 0) - Number(b.attributes.Order ?? 0));
const number = (value: string | undefined, fallback: number) =>
  value !== undefined && Number.isFinite(Number(value)) ? Number(value) : fallback;
function scripts(node: XmlNode | undefined): ModelScript[] {
  return ordered(child(node, 'Script')).map((script) => ({
    id: script.id,
    name: script.attributes.Name ?? '',
    event: script.attributes.EventP ?? '',
    phase: script.attributes.EventR ?? '',
    text: (script.attributes.Text || script.text).replaceAll('#EOL#', '\n'),
    attributes: script.attributes,
  }));
}
function fields(node: XmlNode | undefined, kind: string): ScreenField[] {
  return ordered(child(node, kind)).map((item) => ({
    source: item.attributes.DataSource ?? '',
    caption: /CAPTION\(([^)]*)\)/.exec(item.attributes.FieldOptions ?? '')?.[1] ?? '',
    options: item.attributes.FieldOptions ?? '',
    visible: !list(item.attributes.FieldOptions).includes('HIDDEN'),
  }));
}
function buttons(node: XmlNode | undefined) {
  return ordered(child(node, 'Button')).map((button) => ({
    caption: button.attributes.Caption ?? '',
    action: button.attributes.Action ?? '',
    ...(button.attributes.Number === undefined ? {} : { number: button.attributes.Number }),
    ...(button.attributes.Position === undefined
      ? {}
      : { position: button.attributes.Position.trim() ? Number(button.attributes.Position) : NaN }),
    attributes: { ...button.attributes },
  }));
}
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
      const tableNodes = child(tree, 'Table');
      return {
        id: document.id,
        kind: document.kind,
        name: document.systemName,
        sourceHash: document.sha256,
        sourceTree: tree ? JSON.stringify(tree) : '',
        diagrams: child(tree, 'Subsystem')
          .filter((subsystem) => child(subsystem, 'SubsystemTable').length > 0)
          .map((subsystem) => ({
            id: subsystem.attributes.ID ?? subsystem.id,
            name: subsystem.attributes.Name ?? '',
            attributes: subsystem.attributes,
            nodes: child(subsystem, 'SubsystemTable').map((item) => {
              const xy = (item.attributes.BoxPosition ?? '').split(',');
              return {
                table: item.attributes.TableID ?? '',
                x: number(xy[0], 0) * 1.5,
                y: number(xy[1], 0) * 2,
                visible: item.attributes.ShowOnModel !== 'false',
                instance: item.attributes.Instance ?? '',
                attributes: item.attributes,
              };
            }),
          })),
        attributes: tree?.attributes ?? {},
        scripts: ['LoginScript', 'ScriptFunctions'].flatMap((key) =>
          tree?.attributes[key]?.trim()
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
          const node = tableNodes.find((item) => item.attributes.ID === table.id);
          const fieldNodes = child(node, document.kind === 'design' ? 'TableField' : 'Field');
          return {
            id: table.id,
            name: table.name,
            code: table.code,
            group: table.subsystemId,
            description: table.description,
            fields: table.fields.map((field) => ({
              id: field.id,
              name: field.name,
              type: field.dataType === 'DATETIME' ? 'TIMESTAMP' : field.dataType || 'VARCHAR',
              size:
                field.dataType === 'LONG VARCHAR' && !Number(field.length)
                  ? 32700
                  : number(field.length, 100),
              scale: number(field.decimals, 0),
              nullable: field.nullable ?? true,
              virtual: field.virtual,
              description: field.description,
              attributes:
                fieldNodes.find((item) => item.attributes.ID === field.id)?.attributes ?? {},
            })),
            keys: table.keys.map((key) => ({ type: key.type, fields: key.fields })),
            references: child(node, 'Refer').map((ref) => ({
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
          const node = child(tree, 'Function').find((item) => item.attributes.ID === fn.id);
          return {
            id: fn.id,
            name: fn.name,
            type: fn.type,
            group: fn.subsystemId,
            table:
              node?.attributes.PrimaryTable || node?.attributes.HeaderTable || fn.tableIds[0] || '',
            headerKeys: list(node?.attributes.HeaderKeyFields),
            details:
              fn.type === 'XF300'
                ? ordered(child(node, 'Detail')).map((detail) => ({
                    id: detail.id,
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
            description: fn.description,
            columns: fields(node, 'Column'),
            fields: fields(node, 'Field'),
            filters: fields(node, 'Filter'),
            attributes: node?.attributes ?? {},
            buttons: buttons(node),
            scripts: [
              ...scripts(node),
              ...(node?.attributes.Script?.trim()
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
        relationships: document.relationships.map((relation) => ({
          id: relation.id,
          type: relation.type,
          from: relation.fromTable,
          to: relation.toTable,
          attributes:
            child(tree, 'Relationship').find((node) => node.attributes.ID === relation.id)
              ?.attributes ?? {},
        })),
        menus: document.menus.map((menu) => ({
          id: menu.id,
          name: menu.name,
          functions: menu.functionIds.filter(Boolean),
        })),
        groups: document.subsystems.map((group) => ({ id: group.id, name: group.name })),
      };
    }),
  });
}
