import { primaryKey, type ModelDocument, type ModelFunction, type ModelTable } from './application';
import { tableFieldProperties } from './modeler-fields';
import { nativeDefinitionsOf, type NativeDefinition } from './native-definitions';
import { ioDescription, ioImageKeys, type IOImageKeys } from './modeler-io-presentation';
import { procedureIOName, type ProcedureIO } from './modeler-procedure-links';
import { decodeLegacyEol as text } from './system-content';

export const designOutputLabels = {
  tasks: '業務一覧',
  tables: 'テーブル一覧',
  fields: 'フィールド一覧',
  functions: '機能一覧',
  notes: '注釈付項目一覧',
  'table-design': 'テーブル設計書',
  'function-design': '機能設計書',
} as const;
export type DesignOutputKind = keyof typeof designOutputLabels;
export type DesignOutputRow = { values: string[]; heading?: boolean; image?: IOImageKeys };
export type DesignOutputSheet = { name: string; rows: DesignOutputRow[] };
const sortKey = (key: string, other: string) => (key < other ? -1 : key > other ? 1 : 0);
const ordered = <T extends { attributes: Record<string, string | undefined> }>(
  rows: readonly T[],
) => rows.toSorted((a, b) => sortKey(a.attributes.SortKey ?? '', b.attributes.SortKey ?? ''));

export function designOutputSheets(
  document: ModelDocument,
  kind: DesignOutputKind,
  group?: string,
  index?: number,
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
  const uses = new Map<string, { fn: ModelFunction; flags: string; id: string }[]>();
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
      return select(tables, document.tables).map((table) => ({
        name: `(${table.attributes.SortKey || table.id})${table.name}`,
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
          head(...baseHeading),
          row(...base(fn)),
          head('機能タイプ', '概要', '引数', '戻り値', '説明'),
          row(
            functionTypes.get(fn.attributes.FunctionTypeID) ?? fn.attributes.FunctionTypeID ?? '',
            text(fn.attributes.Summary ?? ''),
            text(fn.attributes.Parameters ?? ''),
            text(fn.attributes.Return ?? ''),
            text(fn.description),
          ),
          head('呼び出し先', '呼出事象'),
          ...calls(fn).map((e) =>
            row(e.attributes.FunctionID ?? '', text(e.attributes.LaunchEvent ?? '')),
          ),
          head('呼び出し元'),
          ...document.functions
            .filter((owner) => calls(owner).some((e) => e.attributes.FunctionID === fn.id))
            .map((owner) => row(owner.id, owner.name)),
          head('利用業務'),
          ...Array.from(taskUses.get(fn.id) ?? []).map((name) => row(name)),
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
          details.push(head(io.kind, a.ID ?? '', procedureIOName(io)));
          const image = ioImageKeys(fn, io);
          if (image) details.push({ values: [text(a.ImageText ?? '')], image });
          if (a.FileName) details.push(row('ファイル', a.FileName));
          details.push(head('項目', 'ラベル', '種類', '説明'));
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
              ),
            );
          }
        }
        return {
          name: `(${fn.attributes.SortKey || fn.id})${fn.name}`,
          rows: [...rows, ...details],
        };
      });
  }
}

const attrs = (entry: NativeDefinition) => entry.attributes as Record<string, string>;
