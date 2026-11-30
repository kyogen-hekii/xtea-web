import { primaryKey, type ModelDocument } from './application';
import { crudByScope } from './modeler-crud-trace';
import { tableFieldProperties } from './modeler-fields';
import { visibleFieldId, visibleFunctionId, visibleGroupId } from './modeler-import-common';
import { tableIOUseIndex } from './modeler-table-io';
import { procedureIOName, type ProcedureIO } from './modeler-procedure-links';
import { ioDescription } from './modeler-io-presentation';

const dictionaryKinds = {
  departments: 'Department',
  'task-types': 'TaskType',
  'table-types': 'TableType',
  'function-types': 'FunctionType',
} as const;
const dictionaryHeading = '№,ID,名前,順序,説明';
import { nativeDefinitionsOf, type NativeDefinition } from './native-definitions';
import { decodeLegacyEol } from './system-content';

// Modeler.java:9258–10067 and Res_ja.java S1225/S1250/S1251/S1318/S1319.
export const nativeListHeadings = {
  tasks: '№,職務ＩＤ,職務名,所属部門,業務ＩＤ,業務名,イベント,業務タイプＩＤ,業務タイプ名',
  tables:
    '№,サブシステムＩＤ,サブシステム名,同期元ファイル,テーブルＩＤ,テーブル名,C,R,U,D,テーブルタイプ,一次識別子,FLD,外C,外R,外U,外D',
  fields:
    '№,サブシステムＩＤ,サブシステム名,テーブルＩＤ,テーブル名,Key,フィールドＩＤ,フィールド名,属性,データタイプ,Null,UPD,省略値,モデル,説明',
  functions:
    '№,サブシステムＩＤ,サブシステム名,機能ＩＤ,機能名,タイプ,概要,この機能を直接利用する業務',
  keys: '№,サブシステムＩＤ,テーブルＩＤ,キーＩＤ,種別,順序,構成項目,昇順・降順',
  notes: '№,定義タイプ,名称',
  'function-io': '№,機能ID,入出力種類,入出力ID,名前,順序,対象,位置,CRUD,説明,技術説明',
  domains: '№,ID,名前,順序,物理型,長さ,小数,SQL表現,説明',
  departments: dictionaryHeading,
  'task-types': dictionaryHeading,
  'table-types': dictionaryHeading,
  'function-types': dictionaryHeading,
  'table-uses': '№,テーブルID,機能ID,機能名,入出力ID,利用範囲,CRUD,位置,説明',
} as const;
export type NativeListKind = keyof typeof nativeListHeadings;

type Attributes = Record<string, string | undefined>;
const sort = <T>(items: readonly T[], key: (item: T) => string) =>
  items.toSorted((a, b) => {
    const x = key(a),
      y = key(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
function firstSentence(value: string) {
  const full = decodeLegacyEol(value).replaceAll('\n', '  ');
  const match = /。|\. |  /.exec(full);
  if (!match) return full;
  if (match[0] === '。')
    return full.slice(0, match.index) + (match.index + 1 < full.length ? '...' : '');
  return full.slice(0, match.index + 1) + '...';
}

/** Japanese desktop Tools list columns, independent of encoding and the design-document layout. */
export function nativeListValues(
  document: ModelDocument,
  kind: NativeListKind,
  group?: string,
  fieldTableIndex?: number,
  taskRoleId?: string,
): string[][] {
  if (document.kind !== 'design') throw new Error('設計モデルを選択してください。');
  const entries = nativeDefinitionsOf(document).entries;
  const kinds = new Map<string, NativeDefinition[]>(),
    children = new Map<string, NativeDefinition[]>();
  for (const entry of entries) {
    if (!kinds.has(entry.kind)) kinds.set(entry.kind, []);
    kinds.get(entry.kind)!.push(entry);
    if (!children.has(entry.parentId)) children.set(entry.parentId, []);
    children.get(entry.parentId)!.push(entry);
  }
  const attrs = (entry: NativeDefinition): Attributes => entry.attributes;
  const byId = (kind: string) => {
    const result = new Map<string, Attributes>();
    const ambiguous = new Set<string>();
    for (const e of kinds.get(kind) ?? []) {
      const a = attrs(e);
      if (!a.ID) continue;
      if (result.has(a.ID)) ambiguous.add(a.ID);
      result.set(a.ID, a);
    }
    return (id: string | undefined): Attributes => {
      if (!id) return {};
      if (ambiguous.has(id)) throw new Error(`${kind}: 参照IDが重複しています (${id})`);
      return result.get(id) ?? { Name: id };
    };
  };
  const groupOrder = sort(
    document.groups.filter((e) => group === undefined || e.id === group),
    visibleGroupId,
  );
  const scopes = groupOrder.map((entry) => ({
    id: entry.id,
    columns: [visibleGroupId(entry), entry.name],
  }));
  // Keep Web-authored/unassigned drafts exportable. Display missing owner IDs rather than inventing a subsystem.
  if (group === undefined) {
    const known = new Set(scopes.map((scope) => scope.id));
    for (const id of new Set([...document.tables, ...document.functions].map((e) => e.group)))
      if (!known.has(id)) scopes.push({ id, columns: [id, ''] });
  }
  const byGroup = <T extends { group: string }>(items: readonly T[], key: (item: T) => string) => {
    const groups = new Map<string, T[]>();
    for (const item of items) {
      if (!groups.has(item.group)) groups.set(item.group, []);
      groups.get(item.group)!.push(item);
    }
    return scopes.flatMap((scope) =>
      sort(groups.get(scope.id) ?? [], key).map((item) => ({ item, scope: scope.columns })),
    );
  };
  const ownerIndex = fieldTableIndex;
  const fieldTable =
    ownerIndex === undefined || kind === 'function-io' ? undefined : document.tables[ownerIndex];
  if (
    ownerIndex !== undefined &&
    kind !== 'function-io' &&
    (!['fields', 'keys', 'table-uses'].includes(kind) ||
      !fieldTable ||
      (group !== undefined && fieldTable.group !== group))
  )
    throw new Error('項目・キー一覧の対象テーブルが見つかりません。');
  const tableOrder = () =>
    byGroup(
      fieldTable ? [fieldTable] : document.tables,
      (x) => x.attributes.SortKey ?? (x.sourceNodeId ? '' : x.id),
    );
  const functionOrder = () => byGroup(document.functions, visibleFunctionId);
  const role = byId('Role');
  if (
    taskRoleId !== undefined &&
    (kind !== 'tasks' ||
      (kinds.get('Role') ?? []).filter((item) => attrs(item).ID === taskRoleId).length !== 1)
  )
    throw new Error('担当業務一覧の職種が不明または重複しています。');
  const taskRows = () => {
    const roleRank = new Map(
      sort(kinds.get('Role') ?? [], (e) => attrs(e).SortKey ?? '').map((e, i) => [attrs(e).ID, i]),
    );
    return sort(kinds.get('Task') ?? [], (e) => attrs(e).SortKey ?? '').sort(
      (a, b) =>
        (roleRank.get(attrs(a).RoleID) ?? Infinity) - (roleRank.get(attrs(b).RoleID) ?? Infinity),
    );
  };
  let rows: string[][];
  switch (kind) {
    case 'function-io': {
      const selected = ownerIndex === undefined ? undefined : document.functions[ownerIndex];
      if (
        ownerIndex !== undefined &&
        (!selected || (group !== undefined && selected.group !== group))
      )
        throw new Error('入出力一覧の対象機能が見つかりません。');
      rows = (selected ? [{ item: selected }] : functionOrder()).flatMap(({ item: fn }) => {
        const anchor = fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`;
        const ios = (children.get(anchor) ?? []).filter(
          (entry): entry is ProcedureIO =>
            entry.kind === 'IOPanel' ||
            entry.kind === 'IOSpool' ||
            entry.kind === 'IOTable' ||
            entry.kind === 'IOWebPage',
        );
        return sort(ios, (io) => io.attributes.SortKey ?? '').map((io) => {
          const a = attrs(io);
          const description = ioDescription(a.Descriptions ?? '');
          return [
            visibleFunctionId(fn),
            io.kind,
            a.ID ?? '',
            procedureIOName(io),
            a.SortKey ?? '',
            a.TableID ?? a.FileName ?? a.FormID ?? '',
            a.Position ?? '',
            [...'CRUD'].filter((flag) => a[`Op${flag}`] === '+').join(''),
            description.description,
            description.technical ?? '',
          ];
        });
      });
      break;
    }
    case 'domains':
      rows = sort(document.domains?.entries ?? [], (entry) => entry.attributes.SortKey ?? '').map(
        (entry) => [
          entry.id,
          entry.name,
          entry.attributes.SortKey ?? '',
          entry.type,
          String(entry.size),
          String(entry.scale),
          entry.sqlExpression,
          decodeLegacyEol(entry.attributes.Descriptions ?? ''),
        ],
      );
      break;
    case 'departments':
    case 'task-types':
    case 'table-types':
    case 'function-types':
      rows = sort(
        kinds.get(dictionaryKinds[kind]) ?? [],
        (entry) => attrs(entry).SortKey ?? '',
      ).map((entry) => {
        const a = attrs(entry);
        return [a.ID ?? '', a.Name ?? '', a.SortKey ?? '', decodeLegacyEol(a.Descriptions ?? '')];
      });
      break;
    case 'tasks': {
      const department = byId('Department'),
        type = byId('TaskType');
      rows = taskRows()
        .filter((task) => taskRoleId === undefined || attrs(task).RoleID === taskRoleId)
        .map((task) => {
          const a = attrs(task),
            r = role(a.RoleID),
            t = type(a.TaskTypeID);
          return [
            r.SortKey ?? '',
            r.Name ?? '',
            department(r.DepartmentID).Name ?? '',
            a.SortKey ?? '',
            a.Name ?? '',
            decodeLegacyEol(a.Event ?? ''),
            t.SortKey ?? '',
            t.Name ?? '',
          ];
        });
      break;
    }
    case 'tables': {
      const uses = tableIOUseIndex(document),
        type = byId('TableType');
      const split = (flags: string) => [...'CRUD'].map((flag) => (flags.includes(flag) ? '+' : ''));
      rows = tableOrder().map(({ item: table, scope }) => {
        const key = primaryKey(table)
          .map((id) => {
            const field = table.fields.find((f) => f.id === id);
            return field?.name || (field ? visibleFieldId(field) : id);
          })
          .filter(Boolean)
          .join(' + ');
        const io = uses.get(table.id) ?? [];
        if (io.some((use) => use.targetStatus !== 'found' || use.owners.length !== 1))
          throw new Error(`テーブル利用が解決できません: ${table.id}`);
        const crud = crudByScope(io);
        return [
          ...scope,
          table.attributes.SynchFile ?? '',
          table.attributes.SortKey ?? (table.sourceNodeId ? '' : table.id),
          table.code ? `${table.name}(${table.code})` : table.name,
          ...split(crud.internal),
          type(table.attributes.TableTypeID).Name ?? '',
          key || '*none',
          String(table.fields.length),
          ...split(crud.external),
        ];
      });
      break;
    }
    case 'table-uses': {
      const uses = tableIOUseIndex(document);
      rows = tableOrder().flatMap(({ item: table }) =>
        (uses.get(table.id) ?? []).map((use) => {
          const fn = use.owners.length === 1 ? document.functions[use.owners[0]!] : undefined;
          if (!fn || use.targetStatus !== 'found')
            throw new Error(`テーブル利用が解決できません: ${table.id}`);
          return [
            table.id,
            visibleFunctionId(fn),
            fn.name,
            use.io.attributes.ID ?? '',
            use.internal === undefined ? '所属不明' : use.internal ? '内部' : '外部',
            use.operations,
            use.io.attributes.Position ?? '',
            decodeLegacyEol(use.io.attributes.Descriptions ?? ''),
          ];
        }),
      );
      break;
    }
    case 'keys': {
      rows = tableOrder().flatMap(({ item: table, scope }) =>
        sort(table.keys, (key) => key.sortKey ?? '').map((key) => [
          scope[0] ?? '',
          table.attributes.SortKey ?? table.code,
          key.id ?? '',
          key.type,
          key.sortKey ?? '',
          key.fields
            .map((id) => {
              const options = table.fields.filter((field) => field.id === id);
              return options.length === 1 ? visibleFieldId(options[0]!) : id;
            })
            .join(' / '),
          key.fields.map((_, i) => key.components?.[i]?.ascDesc ?? '').join(' / '),
        ]),
      );
      break;
    }
    case 'fields': {
      const domain = new Map(document.domains?.entries.map((e) => [e.id, e]));
      const fieldType = new Map([
        ['NATIVE', '固有'],
        ['INHERITED', '継承'],
        ['DERIVABLE', '導出'],
      ]);
      rows = tableOrder().flatMap(({ item: table, scope }) =>
        table.fields.map((field) => {
          const p = tableFieldProperties(table, field),
            d = domain.get(field.domainId ?? '');
          const attribute = fieldType.get(p.attributeType) ?? p.attributeType;
          const basic = d?.attributes.BasicType ?? d?.type;
          const size = d ? (d.attributes.Length ?? String(d.size)) : String(field.size);
          const decimal =
            (basic === 'SignedNumber' || basic === 'UnsignedNumber') && d
              ? '.' + (d.attributes.Decimal ?? d.scale)
              : '';
          const dataType = d
            ? `${d.name}(${size}${decimal})`
            : (field.domainId ?? `${field.type}(${size})`);
          return [
            ...scope,
            table.attributes.SortKey ?? (table.sourceNodeId ? '' : table.id),
            table.name,
            p.pk ? '*' : '',
            visibleFieldId(field),
            field.name,
            attribute,
            dataType,
            field.nullable ? '○' : '×',
            p.noUpdate ? '×' : '○',
            p.defaultValue,
            p.configuredShowOnModel ? '表示' : '-',
            firstSentence(field.description),
          ];
        }),
      );
      break;
    }
    case 'functions': {
      const type = byId('FunctionType');
      const uses = new Map<string, Attributes[]>();
      for (const task of kinds.get('Task') ?? []) {
        const distinct = new Set<string>();
        for (const action of children.get(task.id) ?? [])
          if (action.kind === 'TaskAction') {
            for (const link of children.get(action.id) ?? [])
              if (link.kind === 'TaskFunctionIO' && link.attributes.FunctionID)
                distinct.add(link.attributes.FunctionID);
          }
        for (const id of distinct) {
          if (!uses.has(id)) uses.set(id, []);
          uses.get(id)!.push(attrs(task));
        }
      }
      rows = functionOrder().map(({ item: fn, scope }) => {
        const matches = uses.get(fn.id) ?? [],
          first = matches[0];
        const use = first
          ? `「${first.Name ?? ''} (${role(first.RoleID).Name ?? ''}) 」${matches.length > 1 ? '等' : ''}`
          : 'なし';
        return [
          ...scope,
          visibleFunctionId(fn),
          fn.name,
          type(fn.attributes.FunctionTypeID).Name ?? '',
          decodeLegacyEol(fn.attributes.Summary ?? ''),
          use,
        ];
      });
      break;
    }
    case 'notes': {
      rows = [];
      const note = (type: string, label: string, description?: string) => {
        if (description?.includes('@NOTE@')) rows.push([type, label]);
      };
      note(
        'システム記述',
        document.name,
        document.system?.description ?? document.attributes.Descriptions,
      );
      const entryNote = (kind: string, label: string) => {
        for (const e of kinds.get(kind) ?? []) {
          const a = attrs(e),
            prefix = kind === 'Task' ? `${role(a.RoleID).SortKey ?? ''}-` : '';
          note(label, `${prefix}${a.SortKey ?? ''} ${a.Name ?? ''}`, a.Descriptions);
        }
      };
      entryNote('SubjectArea', '業務フロー');
      entryNote('Role', '職務定義');
      entryNote('Task', '業務定義');
      for (const g of document.groups.filter((e) => group === undefined || e.id === group))
        note('サブシステム記述', `${visibleGroupId(g)} ${g.name}`, g.description);
      const tableById = new Map(document.tables.map((table) => [table.id, table]));
      for (const table of document.tables.filter((e) => group === undefined || e.group === group)) {
        const key = table.attributes.SortKey ?? (table.sourceNodeId ? '' : table.id);
        note('テーブル定義', `${key} ${table.name}`, table.description);
        for (const field of table.fields)
          note(
            'テーブル定義／フィールド',
            `${key}-${visibleFieldId(field)} ${field.name}`,
            field.description,
          );
      }
      for (const fn of document.functions.filter((e) => group === undefined || e.group === group)) {
        const key = visibleFunctionId(fn);
        note('機能定義', `${key} ${fn.name}`, fn.description);
        const io =
          children.get(
            fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`,
          ) ?? [];
        for (const [kind, title] of [
          ['IOPanel', 'フォーム'],
          ['IOSpool', '帳票'],
          ['IOWebPage', 'WEBページ'],
          ['IOTable', 'テーブル'],
        ] as const)
          for (const item of io.filter((e) => e.kind === kind)) {
            const a = attrs(item);
            const table = a.TableID ? tableById.get(a.TableID) : undefined;
            const caption =
              kind === 'IOTable'
                ? `${table?.attributes.SortKey ?? a.TableID ?? ''} ${table?.name ?? ''}`
                : `${a.SortKey ?? ''} ${a.Name ?? ''}`;
            note(`機能定義／${title}`, `${key}-${caption}`, a.Descriptions);
          }
      }
      break;
    }
  }
  return [
    nativeListHeadings[kind].split(','),
    ...rows.map((values, i) => [String(i + 1), ...values]),
  ];
}
