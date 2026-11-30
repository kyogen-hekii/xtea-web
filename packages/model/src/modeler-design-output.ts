import { primaryKey, type ModelDocument, type ModelFunction, type ModelTable } from './application';
import { tableFieldProperties } from './modeler-fields';
import { nativeListValues } from './modeler-native-lists';
import { nativeDefinitionsOf, type NativeDefinition } from './native-definitions';
import { ioDescription, ioImageKeys, type IOImageKeys } from './modeler-io-presentation';
import type { IOCanvas } from './modeler-io-canvas';
import { procedureIOName, type ProcedureIO } from './modeler-procedure-links';
import { decodeLegacyEol as text } from './system-content';

export const designOutputLabels = {
  tasks: '業務一覧',
  tables: 'テーブル一覧',
  fields: 'フィールド一覧',
  keys: 'キー一覧',
  functions: '機能一覧',
  notes: '注釈付項目一覧',
  'function-io': '機能入出力一覧',
  domains: 'データタイプ一覧',
  departments: '部門一覧',
  'task-types': '業務タイプ一覧',
  'table-types': 'テーブルタイプ一覧',
  'function-types': '設計機能タイプ一覧',
  'table-uses': 'テーブル利用機能一覧',
  'table-design': 'テーブル設計書',
  'function-design': '機能設計書',
} as const;
export type DesignOutputKind = keyof typeof designOutputLabels;
export type DesignOutputRow = {
  values: string[];
  heading?: boolean;
  image?: IOImageKeys;
  webpageImage?: string;
  styledCanvas?: IOCanvas;
  section?: boolean;
  spans?: readonly (readonly [number, number])[];
  strong?: number[];
  sequence?: boolean;
};
export type DesignOutputSheet = { name: string; rows: DesignOutputRow[]; printLabel?: string };
const sortKey = (key: string, other: string) => (key < other ? -1 : key > other ? 1 : 0);
const ordered = <T extends { attributes: Record<string, string | undefined> }>(
  rows: readonly T[],
) => rows.toSorted((a, b) => sortKey(a.attributes.SortKey ?? '', b.attributes.SortKey ?? ''));

export function designOutputSheets(
  document: ModelDocument,
  kind: DesignOutputKind,
  group?: string,
  index?: number,
  workbook = false,
): DesignOutputSheet[] {
  if (document.kind !== 'design') throw new Error('設計モデルを選択してください。');
  const entries = nativeDefinitionsOf(document).entries;
  const children = new Map<string, NativeDefinition[]>();
  const byKind = new Map<string, NativeDefinition[]>();
  for (const entry of entries) {
    if (!children.has(entry.parentId)) children.set(entry.parentId, []);
    children.get(entry.parentId)!.push(entry);
    if (!byKind.has(entry.kind)) byKind.set(entry.kind, []);
    byKind.get(entry.kind)!.push(entry);
  }
  const names = (kind: string) =>
    new Map(
      (byKind.get(kind) ?? []).map((e) => {
        const a = attrs(e);
        return [a.ID, a.Name || a.ID];
      }),
    );
  const groups = new Map(document.groups.map((e) => [e.id, e]));
  const groupName = (id: string) => groups.get(id)?.name || id;
  const printLabel = (id: string, name: string) => {
    const group = groups.get(id);
    return group
      ? `(${group.sortKey ?? group.attributes?.SortKey ?? group.id})${group.name} - ${name}`
      : name;
  };
  const sheetName = (item: ModelTable | ModelFunction) =>
    `(${item.attributes.SortKey || item.id})${item.name}`;
  const belongs = (x: { group: string }) => group === undefined || x.group === group;
  const tables = ordered(document.tables.filter(belongs));
  const functions = ordered(document.functions.filter(belongs));
  const roles = names('Role'),
    departments = names('Department'),
    taskTypes = names('TaskType');
  const tableTypes = names('TableType'),
    functionTypes = names('FunctionType');
  const ioList = (fn: ModelFunction) =>
    ordered(
      (
        children.get(
          fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`,
        ) ?? []
      ).filter(
        (e): e is ProcedureIO =>
          e.kind === 'IOPanel' ||
          e.kind === 'IOSpool' ||
          e.kind === 'IOWebPage' ||
          e.kind === 'IOTable',
      ),
    );
  const owners = new Map(
    document.functions.map((fn) => [
      fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`,
      fn,
    ]),
  );
  const uses = new Map<
    string,
    { fn: ModelFunction; flags: string; id: string; position: string; description: string }[]
  >();
  for (const e of byKind.get('IOTable') ?? []) {
    const fn = owners.get(e.parentId),
      a = attrs(e);
    if (!fn || !a.TableID) continue;
    if (!uses.has(a.TableID)) uses.set(a.TableID, []);
    uses.get(a.TableID)!.push({
      fn,
      flags: Array.from('CRUD')
        .filter((flag) => a[`Op${flag}`] === '+')
        .join(''),
      id: a.ID ?? '',
      position: a.Position ?? '',
      description: ioDescription(a.Descriptions ?? '').description,
    });
  }
  const byIdentity = new Map(entries.map((e) => [e.id, e]));
  const taskUses = new Map<string, Set<string>>();
  for (const e of byKind.get('TaskFunctionIO') ?? []) {
    const task = byIdentity.get(byIdentity.get(e.parentId)?.parentId ?? '');
    const id = attrs(e).FunctionID;
    if (!task || !id) continue;
    if (!taskUses.has(id)) taskUses.set(id, new Set());
    taskUses.get(id)!.add(attrs(task).Name || attrs(task).ID || task.id);
  }
  const base = (entry: ModelTable | ModelFunction) => [
    entry.id,
    entry.attributes.SortKey ?? '',
    entry.name,
    groupName(entry.group),
  ];
  const fieldRows = (table: ModelTable) =>
    table.fields.map((field) => {
      const p = tableFieldProperties(table, field);
      return [
        field.id,
        field.name,
        field.attributes.Alias ?? '',
        primaryKey(table).includes(field.id) ? '*' : '',
        field.attributes?.AttributeType ?? '',
        field.attributes?.DataTypeID ?? field.type,
        String(field.size ?? ''),
        String(field.scale ?? ''),
        String(!field.nullable),
        field.attributes?.NoUpdate ?? '',
        field.attributes.Default ?? '',
        String(p.showOnModel),
        text(field.description),
      ];
    });
  const fieldHeading = [
    '項目ID',
    '項目名',
    '別名',
    'PK',
    '属性',
    'データ型',
    '長さ',
    '小数',
    '必須',
    '更新不可',
    '初期値',
    '図に表示',
    '説明',
  ];
  const baseHeading = ['ID', '順序', '名前', 'サブシステム'];
  const row = (...values: string[]): DesignOutputRow => ({ values });
  const head = (...values: string[]): DesignOutputRow => ({ values, heading: true });
  const section = (title: string): DesignOutputRow => ({
    values: [title],
    heading: true,
    section: true,
    spans: [[0, 8]],
  });
  const domainById = new Map(document.domains?.entries.map((domain) => [domain.id, domain]));
  const fieldTitle = (table: ModelTable, id: string) => {
    const field = table.fields.find((item) => item.id === id);
    if (!field) return `? (${id})`;
    const label = [field.attributes.Alias, field.name || field.id].filter(Boolean).join(' / ');
    return field.attributes.AttributeType && field.attributes.AttributeType !== 'NATIVE'
      ? `(${label})`
      : label;
  };
  const csvTable = (heading: string[], data: string[][]) => [
    {
      name: designOutputLabels[kind],
      rows: [head(...heading), ...data.map((values) => row(...values))],
    },
  ];
  const select = <T>(list: T[], all: readonly T[]) => {
    if (index === undefined) return list;
    const item = all[index];
    if (!item || !list.includes(item)) throw new Error('設計書の対象が見つかりません。');
    return [item];
  };
  switch (kind) {
    case 'function-io':
    case 'domains':
    case 'departments':
    case 'task-types':
    case 'table-types':
    case 'function-types':
    case 'table-uses': {
      const [headings, ...rows] = nativeListValues(document, kind, group, index);
      return csvTable(headings!, rows);
    }
    case 'tasks':
      return csvTable(
        ['職種', '部門', '業務ID', '順序', '業務名', '開始事象', '業務タイプ', '説明'],
        ordered(byKind.get('Task') ?? []).map((e) => {
          const a = attrs(e),
            role = (byKind.get('Role') ?? []).find((r) => attrs(r).ID === a.RoleID);
          const department = role && attrs(role).DepartmentID;
          return [
            roles.get(a.RoleID) ?? a.RoleID ?? '',
            departments.get(department) ?? department ?? '',
            a.ID ?? '',
            a.SortKey ?? '',
            a.Name ?? '',
            text(a.Event ?? ''),
            taskTypes.get(a.TaskTypeID) ?? a.TaskTypeID ?? '',
            text(a.Descriptions ?? ''),
          ];
        }),
      );
    case 'tables':
      return csvTable(
        [
          ...baseHeading,
          '別名',
          '同期ファイル',
          'テーブルタイプ',
          '主キー',
          '項目数',
          '内部CRUD',
          '外部CRUD',
          '説明',
        ],
        tables.map((table) => {
          const crud = (internal: boolean) =>
            Array.from('CRUD')
              .filter((flag) =>
                (uses.get(table.id) ?? []).some(
                  ({ fn, flags }) =>
                    (fn.group === table.group) === internal && flags.includes(flag),
                ),
              )
              .join('');
          return [
            ...base(table),
            table.code,
            table.attributes.SynchFile ?? '',
            tableTypes.get(table.attributes.TableTypeID) ?? table.attributes.TableTypeID ?? '',
            primaryKey(table).join(' + '),
            String(table.fields.length),
            crud(true),
            crud(false),
            text(table.description),
          ];
        }),
      );
    case 'keys': {
      const [header, ...rows] = nativeListValues(document, 'keys', group, index);
      return csvTable(header!, rows);
    }
    case 'fields':
      return csvTable(
        [...baseHeading, ...fieldHeading],
        tables.flatMap((table) => fieldRows(table).map((values) => [...base(table), ...values])),
      );
    case 'functions':
      return csvTable(
        [...baseHeading, '機能タイプ', '概要', '利用業務', '説明'],
        functions.map((fn) => [
          ...base(fn),
          functionTypes.get(fn.attributes.FunctionTypeID) ?? fn.attributes.FunctionTypeID ?? '',
          text(fn.attributes.Summary ?? ''),
          Array.from(taskUses.get(fn.id) ?? []).join(' / '),
          text(fn.description),
        ]),
      );
    case 'notes': {
      const data: string[][] = [];
      const note = (type: string, id: string, name: string, description: string) => {
        if (description.includes('@NOTE@')) data.push([type, id, name, text(description)]);
      };
      note(
        'System',
        document.id,
        document.name,
        document.system?.description ?? document.attributes.Descriptions ?? '',
      );
      for (const entry of entries)
        if (['SubjectArea', 'Role', 'Task'].includes(entry.kind)) {
          const a = attrs(entry);
          note(entry.kind, a.ID ?? '', a.Name ?? '', a.Descriptions ?? '');
        }
      for (const g of document.groups.filter((g) => group === undefined || group === g.id))
        note('Subsystem', g.id, g.name, g.description ?? '');
      for (const t of tables) {
        note('Table', t.id, t.name, t.description);
        for (const f of t.fields) note('TableField', `${t.id}/${f.id}`, f.name, f.description);
      }
      for (const fn of functions) {
        note('Function', fn.id, fn.name, fn.description);
        for (const io of ioList(fn))
          note(
            io.kind,
            `${fn.id}/${io.attributes.ID}`,
            procedureIOName(io),
            io.attributes.Descriptions ?? '',
          );
      }
      return csvTable(['種類', 'ID', '名前', '注釈を含む説明'], data);
    }
    case 'table-design':
      if (workbook)
        return select(tables, document.tables).map((table) => {
          const name = sheetName(table);
          const fieldSpans = [
            [1, 2],
            [6, 8],
          ] as const;
          const keys = ordered(
            table.keys.map((key) => ({ ...key, attributes: { SortKey: key.sortKey } })),
          );
          const fields = ordered(table.fields);
          const rows: DesignOutputRow[] = [
            section(name),
            { ...head('サブシステム'), spans: [[0, 8]] },
            { ...row(groupName(table.group)), spans: [[0, 8]] },
            {
              ...head('テーブル名', '', '', '', '', 'テーブルタイプ'),
              spans: [
                [0, 4],
                [5, 8],
              ],
            },
            {
              ...row(
                [table.attributes.Alias || table.code, table.name].filter(Boolean).join(' / '),
                '',
                '',
                '',
                '',
                tableTypes.get(table.attributes.TableTypeID) ?? table.attributes.TableTypeID ?? '',
              ),
              spans: [
                [0, 4],
                [5, 8],
              ],
            },
            { ...head('説明'), spans: [[0, 8]] },
            { ...row(text(table.description)), spans: [[0, 8]] },
            section('フィールド一覧'),
            {
              ...head('No.', 'フィールド名', '', 'タイプ', 'Null', '省略値', '説明'),
              spans: fieldSpans,
            },
            ...fields.map((field, i) => {
              const domain = domainById.get(field.domainId ?? field.attributes.DataTypeID ?? '');
              const type = domain
                ? [domain.name, domain.sqlExpression].filter(Boolean).join(' ')
                : [
                    field.type,
                    field.size ? `(${field.size}${field.scale ? `,${field.scale}` : ''})` : '',
                  ]
                    .filter(Boolean)
                    .join('');
              return {
                ...row(
                  String(i + 1),
                  fieldTitle(table, field.id),
                  '',
                  type,
                  field.nullable ? '可' : '',
                  field.attributes.Default ?? '',
                  text(field.description),
                ),
                spans: fieldSpans,
                sequence: true,
                strong: primaryKey(table).includes(field.id) ? [1] : [],
              };
            }),
            section('キー定義一覧'),
            head('No.', 'キータイプ', 'キーID', '順序', 'フィールド構成'),
            ...keys.map((key, i) => ({
              ...row(
                String(i + 1),
                key.type,
                key.id ?? '',
                key.sortKey ?? '',
                key.fields.map((id) => fieldTitle(table, id)).join(' / '),
              ),
              spans: [[4, 8]] as const,
              sequence: true,
            })),
            section('利用機能一覧'),
            head(
              'No.',
              'サブシステム',
              '機能ID',
              '機能名',
              '入出力ID',
              'CRUD',
              '範囲',
              '位置',
              '説明',
            ),
            ...(uses.get(table.id) ?? []).map(({ fn, id, flags, position, description }, i) => ({
              ...row(
                String(i + 1),
                groupName(fn.group),
                fn.id,
                fn.name,
                id,
                flags,
                fn.group === table.group ? '内部' : '外部',
                position,
                description,
              ),
              sequence: true,
            })),
          ];
          for (const [i, key] of keys.entries()) {
            rows.push(
              section(`キー定義 (${i + 1}/${keys.length})`),
              {
                ...head('キータイプ', '', 'フィールド構成'),
                spans: [
                  [0, 1],
                  [2, 8],
                ],
              },
              {
                ...row(
                  key.type,
                  '',
                  key.fields
                    .map((id, i) =>
                      [fieldTitle(table, id), key.components?.[i]?.ascDesc]
                        .filter(Boolean)
                        .join(' '),
                    )
                    .join(' / '),
                ),
                spans: [
                  [0, 1],
                  [2, 8],
                ],
              },
              {
                ...head('No.', '関連タイプ', '関連テーブル名', '', '', '関連キー定義'),
                spans: [
                  [2, 4],
                  [5, 8],
                ],
              },
            );
            const related = key.id
              ? document.relationships.filter(
                  (r) =>
                    (r.from === table.id && r.attributes.TableKey1ID === key.id) ||
                    (r.to === table.id && r.attributes.TableKey2ID === key.id),
                )
              : [];
            for (const [index, r] of related.entries()) {
              const outgoing = r.from === table.id && r.attributes.TableKey1ID === key.id;
              const other = document.tables.find((t) => t.id === (outgoing ? r.to : r.from));
              const otherKey = other?.keys.find(
                (k) => k.id === r.attributes[outgoing ? 'TableKey2ID' : 'TableKey1ID'],
              );
              rows.push({
                ...row(
                  String(index + 1),
                  r.type,
                  other?.name ?? (outgoing ? r.to : r.from),
                  '',
                  '',
                  other && otherKey
                    ? `${otherKey.type}: ${otherKey.fields.map((id) => fieldTitle(other, id)).join(' / ')}`
                    : '?',
                ),
                sequence: true,
                spans: [
                  [2, 4],
                  [5, 8],
                ],
              });
            }
          }
          return { name, rows, printLabel: printLabel(table.group, name) };
        });
      return select(tables, document.tables).map((table) => ({
        name: sheetName(table),
        rows: [
          head(...baseHeading),
          row(...base(table)),
          head('別名', '同期ファイル', 'テーブルタイプ', '説明'),
          row(
            table.code,
            table.attributes.SynchFile ?? '',
            tableTypes.get(table.attributes.TableTypeID) ?? table.attributes.TableTypeID ?? '',
            text(table.description),
          ),
          head(...fieldHeading),
          ...fieldRows(table).map((values) => row(...values)),
          head('キーID', '種類', '構成項目', '順序'),
          ...table.keys.map((key) =>
            row(
              key.id ?? '',
              key.type,
              key.fields.join(' / '),
              key.components?.map((part) => part.ascDesc ?? '').join(' / ') ?? '',
            ),
          ),
          head('利用機能', '機能ID', '入出力ID', 'CRUD', '利用範囲'),
          ...(uses.get(table.id) ?? []).map(({ fn, id, flags }) =>
            row(fn.name, fn.id, id, flags, fn.group === table.group ? '内部' : '外部'),
          ),
          head('関連ID', '種類', '起点', '終点', '存在条件'),
          ...document.relationships
            .filter((e) => e.from === table.id || e.to === table.id)
            .map((e) => row(e.id, e.type, e.from, e.to, e.attributes.ExistenceCondition ?? '')),
        ],
      }));
    case 'function-design':
      return select(functions, document.functions).map((fn) => {
        const calls = (fn: ModelFunction) =>
          (
            children.get(
              fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`,
            ) ?? []
          ).filter((e) => e.kind === 'FunctionUsedByThis');
        const rows = [
          ...(workbook ? [section(sheetName(fn))] : []),
          head(...baseHeading),
          row(...base(fn)),
          head('機能タイプ', '概要', '引数', '戻り値', '説明', '外部設計書'),
          row(
            functionTypes.get(fn.attributes.FunctionTypeID) ?? fn.attributes.FunctionTypeID ?? '',
            text(fn.attributes.Summary ?? ''),
            text(fn.attributes.Parameters ?? ''),
            text(fn.attributes.Return ?? ''),
            text(fn.description),
            fn.attributes.DocFile ?? '',
          ),
          ...(workbook ? [section('この機能が呼び出す機能')] : []),
          head('呼び出し先', '呼出事象'),
          ...calls(fn).map((e) =>
            row(e.attributes.FunctionID ?? '', text(e.attributes.LaunchEvent ?? '')),
          ),
          ...(workbook ? [section('この機能を呼び出す機能')] : []),
          head('呼び出し元'),
          ...document.functions
            .filter((owner) => calls(owner).some((e) => e.attributes.FunctionID === fn.id))
            .map((owner) => row(owner.id, owner.name)),
          ...(workbook ? [section('この機能を利用する業務')] : []),
          head('利用業務'),
          ...Array.from(taskUses.get(fn.id) ?? []).map((name) => row(name)),
          ...(workbook ? [section('入出力一覧')] : []),
          head(
            '入出力タイプ',
            'ID',
            '名前',
            '順序',
            '説明',
            '技術説明',
            'テーブル / ファイル',
            'CRUD / 位置',
          ),
        ];
        const details: DesignOutputRow[] = [];
        for (const io of ioList(fn)) {
          const a = attrs(io),
            description = ioDescription(a.Descriptions ?? '');
          rows.push(
            row(
              io.kind,
              a.ID ?? '',
              procedureIOName(io),
              a.SortKey ?? '',
              description.description,
              description.technical ?? '',
              a.TableID ?? a.FileName ?? '',
              [...Array.from('CRUD').filter((flag) => a[`Op${flag}`] === '+'), a.Position ?? '']
                .join(' ')
                .trim(),
            ),
          );
          details.push(
            workbook
              ? section(`入出力詳細 — ${io.kind} ${a.ID ?? ''} ${procedureIOName(io)}`)
              : head(io.kind, a.ID ?? '', procedureIOName(io)),
          );
          const webpage = io.kind === 'IOWebPage' && a.FileName ? a.FileName : undefined;
          const image =
            ioImageKeys(fn, io) ??
            (webpage && a.SortKey && fn.attributes.SortKey
              ? { ioSortKey: a.SortKey, functionSortKey: fn.attributes.SortKey, formId: '' }
              : undefined);
          const styledCanvas =
            workbook &&
            (io.kind === 'IOPanel' || io.kind === 'IOSpool') &&
            (children.get(io.id) ?? []).some((child) => child.kind === `${io.kind}Style`)
              ? io
              : undefined;
          if (image || styledCanvas || webpage)
            details.push({
              values: [
                webpage
                  ? 'Webページ画像なし（HTMLは画像化しません。PNG/JPEGのキャプチャを添付してください）'
                  : text(a.ImageText ?? ''),
              ],
              image,
              webpageImage: webpage,
              styledCanvas,
            });
          if (a.FileName) details.push(row('ファイル', a.FileName));
          details.push(head('項目', 'ラベル', '種類', '説明', 'X', 'Y', '入出力元', 'CRUD'));
          for (const f of ordered(children.get(io.id) ?? []).filter(
            (e) => e.kind === `${io.kind}Field`,
          )) {
            const b = attrs(f);
            details.push(
              row(
                b.FieldID ?? b.Name ?? '',
                b.Label ?? '',
                b.IOType ?? '',
                text(b.Descriptions ?? ''),
                b.Position?.split(',')[0] ?? '',
                b.Position?.split(',')[1] ?? '',
                b.DataSource ?? '',
                Array.from('CRUD')
                  .filter((flag) => b[`Op${flag}`] === '+')
                  .join(''),
              ),
            );
          }
        }
        return {
          name: sheetName(fn),
          rows: [...rows, ...details],
          ...(workbook ? { printLabel: printLabel(fn.group, sheetName(fn)) } : {}),
        };
      });
  }
}

const attrs = (entry: NativeDefinition) => entry.attributes as Record<string, string>;
