import {
  optionTokens,
  sourceField,
  type ModelDocument,
  type ModelFunction,
  type ScreenField,
} from './application';
import type { XmlNode } from './legacy';
import {
  optionArgument,
  recordFieldRows,
  recordFieldVisible,
  recordInput,
} from './record-controls';
import { buttonDefinitions } from './button-definitions';
import { batchFields } from './batch-grouping';

export type ScreenItemOwner = 'fields' | 'columns' | 'filters';

/** Static interpretation only: never resolve session variants, execute scripts, or read data. */
export function screenSize(fn: ModelFunction) {
  const value = fn.attributes.Size ?? '';
  if (!value || value === 'AUTO') return { value, width: undefined, height: undefined };
  const match = /^(\d+);(\d+)$/.exec(value);
  const valid = match && match.slice(1).every((v) => Number(v) > 0 && Number(v) <= 10000);
  return {
    value,
    width: valid ? Number(match[1]) : undefined,
    height: valid ? Number(match[2]) : undefined,
  };
}

/** Shared responsive Web defaults. AUTO never measures live business data in the preview. */
export function screenDialogSize(fn: ModelFunction) {
  const size = screenSize(fn);
  return {
    ...size,
    width: size.width ?? (fn.type === 'XF100' ? 960 : fn.type === 'XF300' ? 1040 : 580),
  };
}

/** Canonical array order is authoritative; imported Order is projected by the importer. */
export function screenItemLayout(
  document: ModelDocument,
  tableId: string,
  item: ScreenField,
  owner: ScreenItemOwner | boolean = 'fields',
) {
  const kind = typeof owner === 'boolean' ? (owner ? 'columns' : 'fields') : owner;
  const column = kind === 'columns';
  const tokens = optionTokens(item.options);
  const vertical = tokens.some((token) => /^VERTICAL(?:\(|$)/.test(token));
  const horizontal =
    kind === 'fields' ? tokens.some((token) => /^HORIZONTAL(?:\(|$)/.test(token)) : !vertical;
  const table = document.tables.find((table) => table.id === tableId);
  const field = table && sourceField(document, table, item.source)?.field;
  const input = field && recordInput(field, item);
  const positive = (name: string) => {
    const value = optionArgument(item.options, name);
    return value && /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 10000
      ? Number(value)
      : undefined;
  };
  return {
    visible: recordFieldVisible(item),
    caption:
      item.caption ||
      optionArgument(item.options, 'CAPTION') ||
      (column ? field?.attributes.ColumnName : '') ||
      field?.name ||
      item.source,
    width: positive('WIDTH'),
    rows: positive('ROWS') ?? (column ? 1 : (input?.rows ?? 2)),
    captionWidth: input?.captionWidth || undefined,
    noCaption: optionTokens(item.options).includes('NO_CAPTION'),
    horizontal,
    margin: Math.max(
      0,
      Math.min(
        Number(optionArgument(item.options, horizontal ? 'HORIZONTAL' : 'VERTICAL') ?? 0) || 0,
        100,
      ),
    ),
    alignment: input?.alignment,
    comment: input?.comment ?? '',
    kind: input?.kind ?? 'text',
    resolved: !!field,
  };
}

/** Filters default to horizontal, record fields to vertical (XF100:2984 / XF200:2292). */
export function screenItemRows(items: ScreenField[], kind: ScreenItemOwner) {
  if (kind === 'fields') return recordFieldRows(items);
  const rows: ScreenField[][] = [];
  for (const item of items.filter(recordFieldVisible)) {
    const vertical = optionTokens(item.options).some((token) => /^VERTICAL(?:\(|$)/.test(token));
    if (!rows.length || (kind === 'filters' && vertical)) rows.push([item]);
    else rows.at(-1)!.push(item);
  }
  return rows;
}

export type LayoutProblem = { path: string; message: string };
export type LayoutGroup = {
  path: string;
  label: string;
  table: string;
  kind: 'fields' | 'columns' | 'filters';
  items: ScreenField[];
};
export function screenLayoutGroups(
  document: ModelDocument,
  fn: ModelFunction,
  stage?: 'main' | 'edit',
): LayoutGroup[] {
  const record = ['XF200', 'XF300', 'XF310'].includes(fn.type);
  const list = ['XF100', 'XF110'].includes(fn.type);
  return [
    {
      path: 'fields',
      label: '基本項目',
      table: fn.table,
      kind: 'fields' as const,
      items: record ? fn.fields : [],
    },
    {
      path: 'filters',
      label: '検索項目',
      table: fn.table,
      kind: 'filters' as const,
      items: list && (fn.type !== 'XF110' || stage !== 'edit') ? fn.filters : [],
    },
    {
      path: 'columns',
      label: '一覧の表示項目',
      table: fn.table,
      kind: 'columns' as const,
      items: list ? fn.columns : [],
    },
    ...(fn.type === 'XF110' && stage !== 'main'
      ? [
          {
            path: 'batchFields',
            label: 'バッチ項目',
            table: fn.attributes.BatchTable ?? '',
            kind: 'fields' as const,
            items: batchFields(document, fn),
          },
        ]
      : []),
    ...(fn.type === 'XF300'
      ? fn.details
      : fn.type === 'XF310'
        ? fn.details.slice(0, 1)
        : []
    ).flatMap((detail) => [
      {
        path: `details[${detail.id}].filters`,
        label: detail.name + ' 検索項目',
        table: detail.table,
        kind: 'filters' as const,
        items: fn.type === 'XF300' ? detail.filters : [],
      },
      {
        path: `details[${detail.id}].columns`,
        label: detail.name + ' 表示項目',
        table: detail.table,
        kind: 'columns' as const,
        items: detail.columns,
      },
    ]),
    ...(fn.addRowList
      ? [
          {
            path: 'addRowList.filters',
            label: '追加候補の検索項目',
            table: fn.addRowList.table,
            kind: 'filters' as const,
            items: fn.addRowList.filters,
          },
          {
            path: 'addRowList.columns',
            label: '追加候補の表示項目',
            table: fn.addRowList.table,
            kind: 'columns' as const,
            items: fn.addRowList.columns,
          },
        ]
      : []),
  ];
}

/** XF100.java:2590–2633 (also XF110/300/310): place each logical column
 * below/right of its predecessor, scanning backwards for the free origin.
 * X is pixels (responsive Web AUTO=192); Y is logical ROWS, not Swing font pixels.
 */
export function screenColumnLayout(document: ModelDocument, table: string, items: ScreenField[]) {
  const cells: { item: ScreenField; x: number; y: number; width: number; rows: number }[] = [];
  for (const item of items.filter(recordFieldVisible)) {
    const layout = screenItemLayout(document, table, item, 'columns');
    const previous = cells.at(-1);
    let x = previous ? previous.x + previous.width : 0;
    let y = previous ? previous.y + previous.rows : 0;
    let width = layout.width ?? 192;
    for (let j = cells.length - 1; j >= 0; j--) {
      const prior = cells[j]!;
      if (!layout.horizontal) {
        if (prior.y + prior.rows <= y) x = prior.x;
        else break;
      } else {
        if (prior.x + prior.width <= x) y = prior.y;
        else break;
      }
    }
    for (let j = cells.length - 1; j >= 0; j--) {
      const edge = cells[j]!.x + cells[j]!.width;
      if (x + width < edge && x + width + 2 > edge) width = edge - x;
    }
    cells.push({ item, x, y, width, rows: layout.rows });
  }
  return {
    cells,
    width: Math.max(0, ...cells.map((cell) => cell.x + cell.width)),
    rows: Math.max(1, ...cells.map((cell) => cell.y + cell.rows)),
  };
}

/** Shared CSS grid projection of the native logical rectangles; keeps real table cells,
 * keyboard controls, sort buttons and edit inputs rather than drawing an inert bitmap. */
export function screenColumnGrid(
  document: ModelDocument,
  table: string,
  items: ScreenField[],
  leading = 0,
  trailing = 0,
) {
  const layout = screenColumnLayout(document, table, items);
  const edges = [
    ...new Set([0, ...layout.cells.flatMap((cell) => [cell.x, cell.x + cell.width])]),
  ].sort((a, b) => a - b);
  const tracks = edges.slice(1).map((edge, index) => `${edge - edges[index]!}px`);
  const cells = [
    ...Array.from({ length: leading }, (_, index) => ({
      gridColumn: `${index + 1}`,
      gridRow: `1 / span ${layout.rows}`,
    })),
    ...layout.cells.map((cell) => ({
      gridColumn: `${leading + edges.indexOf(cell.x) + 1} / ${leading + edges.indexOf(cell.x + cell.width) + 1}`,
      gridRow: `${cell.y + 1} / span ${cell.rows}`,
    })),
    ...Array.from({ length: trailing }, (_, index) => ({
      gridColumn: `${leading + tracks.length + index + 1}`,
      gridRow: `1 / span ${layout.rows}`,
    })),
  ];
  return {
    ...layout,
    tracks: [
      ...Array<string>(leading).fill('4rem'),
      ...tracks,
      ...Array<string>(trailing).fill('8rem'),
    ].join(' '),
    cells,
  };
}

/** Function300.HTML:146–155; XF300.java:672–680,7807–7825.
 * Text templates are shown literally, never resolved against data/session values. */
export function screenStructureLayout(document: ModelDocument, fn: ModelFunction) {
  if (fn.type !== 'XF300' || !fn.attributes.StructureTable) return undefined;
  const a = fn.attributes;
  const table = document.tables.find((table) => table.id === a.StructureTable);
  const header = document.tables.find((table) => table.id === fn.table);
  const rawWidth = a.StructureViewWidth ?? '';
  const validWidth = /^\d+$/.test(rawWidth) && Number(rawWidth) >= 50 && Number(rawWidth) <= 500;
  const problems: LayoutProblem[] = [];
  if (!validWidth)
    problems.push({
      path: 'StructureViewWidth',
      message: '構成ツリー幅は50〜500pxです: ' + rawWidth,
    });
  if (!table)
    problems.push({
      path: 'StructureTable',
      message: '構成テーブルがありません: ' + a.StructureTable,
    });
  const list = (value = '') =>
    value
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean);
  const upper = list(a.StructureUpperKeys);
  const child = list(a.StructureChildKeys);
  const keys = fn.headerKeys.length
    ? fn.headerKeys
    : (header?.keys.find((key) => key.type === 'PK')?.fields ?? []);
  for (const [path, values] of [
    ['StructureUpperKeys', upper],
    ['StructureChildKeys', child],
  ] as const) {
    if (
      !values.length ||
      values.length !== keys.length ||
      values.some((id) => !table?.fields.some((field) => field.id === id))
    )
      problems.push({
        path,
        message: '構成キーは見出しキーと同数の構成テーブル項目を指定してください。',
      });
  }
  return {
    table: a.StructureTable!,
    width: validWidth ? Number(rawWidth) : 200,
    caption: a.StructureViewTitle || table?.name || a.StructureTable!,
    rootText: a.StructureRootText || '〈ルート値〉',
    nodeText: a.StructureNodeText || '〈ノード値〉',
    upper,
    child,
    orderBy: a.StructureOrderBy ?? '',
    defaultIcon: a.StructureNodeDefaultIcon ?? '',
    iconField: a.StructureNodeIconsFieldID ?? '',
    iconValues: a.StructureNodeIconsFieldValues ?? '',
    icons: a.StructureNodeIcons ?? '',
    problems,
  };
}

// Documented geometric options, with the same supported scalar interpretation as runtime.
const geometry = new Set([
  'HIDDEN',
  'HORIZONTAL',
  'VERTICAL',
  'WIDTH',
  'ROWS',
  'CAPTION',
  'CAPTION_WIDTH',
  'CAPTION_LENGTH_VARIABLE',
  'NO_CAPTION',
  'COMMENT',
  'ALIGNMENT',
]);
const nonLayoutOptions = new Set([
  'NO_EDIT',
  'NON_EDITABLE',
  'PROMPT_LIST',
  'PROMPT_CALL',
  'PROMPT_CALL_TO_PUT',
  'PROMPT_CALL_TO_PUT_TO',
  'PROMPT_CALL_TO_GET',
  'PROMPT_CALL_TO_GET_TO',
  'LINKED_CALL',
  'LINKED_CALL_TO_PUT',
  'LINKED_CALL_TO_PUT_TO',
  'SCAN',
  'GENERIC',
  'VALUE',
  'REFLECT',
  'PROMPT_LIST0',
  'PROMPT_LIST1',
  'PROMPT_LIST2',
]);

/** Selected native owner only, never stale XML as an alternate executable definition. */
export function screenLayoutSource(
  document: ModelDocument,
  fn: ModelFunction,
): XmlNode | undefined {
  if (!document.sourceTree) return undefined;
  try {
    const matches: XmlNode[] = [];
    const visit = (node: XmlNode) => {
      if (
        node.name === 'Function' &&
        (fn.sourceNodeId ? node.id === fn.sourceNodeId : node.attributes.ID === fn.id)
      )
        matches.push(node);
      for (const child of node.children ?? []) visit(child);
    };
    visit(JSON.parse(document.sourceTree) as XmlNode);
    return matches.length === 1 ? matches[0] : undefined;
  } catch {
    return undefined;
  }
}

/** Keep unsupported and invalid layout visible, including retained attributes and collisions. */
export function screenLayoutProblems(document: ModelDocument, fn: ModelFunction): LayoutProblem[] {
  const problems: LayoutProblem[] = [];
  const add = (path: string, message: string) => problems.push({ path, message });
  const size = screenSize(fn);
  const native = screenLayoutSource(document, fn);
  if (document.sourceTree && !native)
    add('sourceTree', '元の機能要素を一意に検査できません。現在の正規定義のみでプレビューします。');
  for (const child of native?.children ?? [])
    if (
      ![
        'Field',
        'Tab',
        'Column',
        'Filter',
        'Button',
        'Script',
        'Detail',
        'BatchField',
        'AddRowListColumn',
        'AddRowListFilter',
        'AddRowListButton',
      ].includes(child.name)
    )
      add('sourceTree.' + child.name, '未投影の元要素（保持情報で検査できます）: ' + child.name);
  if (size.value && size.value !== 'AUTO' && size.width === undefined)
    add('Size', 'SizeはAUTOまたは幅;高さ（1〜10000）です: ' + size.value);
  if (!['XF100', 'XF110', 'XF200', 'XF300', 'XF310'].includes(fn.type))
    add(
      'type',
      fn.type + 'は対話画面の配置プレビュー未対応です。定義は下の保持情報で確認できます。',
    );
  for (const key of Object.keys(fn.attributes).filter(
    (key) =>
      /layout|width|height|direction|font|size/i.test(key) &&
      !['Size', 'StructureViewWidth'].includes(key),
  ))
    add(key, '未解釈の配置属性（保持）: ' + key + '=' + fn.attributes[key]);
  const structure = screenStructureLayout(document, fn);
  if (structure) {
    for (const problem of structure.problems) problems.push(problem);
    if (structure.defaultIcon || structure.iconField || structure.icons)
      add(
        'StructureNodeIcons',
        '構成ノードの画像は取得・評価しません。ファイル名と条件のみ配置見本で検査できます。',
      );
    add(
      'StructureTable',
      '構成ツリーの実データ展開・逆展開・ノード選択はR19の実行API待ちです。配置は静的な見本です。',
    );
  } else if (fn.attributes.StructureViewWidth || fn.attributes.StructureTable) {
    add('StructureViewWidth', '構成ツリーはXF300でのみ配置できます。');
  }
  if (fn.type === 'XF310' && fn.details.length > 1)
    add(
      'details',
      'XF310で配置・実行できる明細は1つです。追加の定義は保持情報で検査してください。',
    );
  if ((fn.tabs?.length ?? 0) && fn.type !== 'XF200')
    add('tabs', 'Tab/TabFieldはXF200以外では未対応です。');
  const seenTabs = new Set<string>();
  for (const [index, tab] of (fn.tabs ?? []).entries()) {
    if (seenTabs.has(tab.id)) add(`tabs[${index + 1}]`, 'タブIDが重複しています: ' + tab.id);
    seenTabs.add(tab.id);
  }
  for (const group of screenLayoutGroups(document, fn)) {
    for (const [index, item] of group.items.entries()) {
      const path = `${group.path}[${index + 1}]`;
      const layout = screenItemLayout(document, group.table, item, group.kind);
      if (!layout.resolved) add(path, '参照先の項目がありません: ' + item.source);
      if (item.tab && (group.kind !== 'fields' || !fn.tabs?.some((tab) => tab.id === item.tab)))
        add(path, '配置先タブがありません、またはこの項目では未対応です: ' + item.tab);
      const tokens = optionTokens(item.options);
      if (group.kind === 'columns' && tokens.includes('VERTICAL') && tokens.includes('HIDDEN'))
        add(
          path,
          'VERTICALとHIDDENの併用はWebではHIDDENを優先します（元DriverのVERTICAL優先とは異なります）。',
        );
      if (
        tokens.some((t) => /^HORIZONTAL(?:\(|$)/.test(t)) &&
        tokens.some((t) => /^VERTICAL(?:\(|$)/.test(t))
      )
        add(
          path,
          'HORIZONTALとVERTICALが競合しています。項目はHORIZONTAL、検索条件はVERTICALを優先して表示します。',
        );
      const seen = new Set<string>();
      for (const token of tokens) {
        const name = token.split('(')[0]!;
        if (seen.has(name)) add(path, 'オプションが重複しています: ' + name);
        seen.add(name);
        if (!geometry.has(name)) {
          if (!nonLayoutOptions.has(name)) add(path, '未対応のオプション: ' + token);
          continue;
        }
        const argument = optionArgument(token, name);
        if (
          ['WIDTH', 'ROWS', 'CAPTION_WIDTH'].includes(name) &&
          (!argument || !/^\d+$/.test(argument) || Number(argument) < 1 || Number(argument) > 10000)
        )
          add(path, '無効なサイズ: ' + token);
        if (
          ['HORIZONTAL', 'VERTICAL'].includes(name) &&
          token !== name &&
          (argument === undefined || !/^[+-]?\d+$/.test(argument))
        )
          add(path, '無効な方向・間隔: ' + token);
        if (
          ['HORIZONTAL', 'VERTICAL'].includes(name) &&
          argument !== undefined &&
          (Number(argument) < 0 || Number(argument) > 100)
        )
          add(path, '間隔はモダンUIで0〜100pxに制限します: ' + token);
        if (name === 'ALIGNMENT' && !['LEFT', 'CENTER', 'RIGHT'].includes(argument ?? ''))
          add(path, '無効な配置: ' + token);
        if (['CAPTION', 'COMMENT'].includes(name) && argument === undefined)
          add(path, '引数がありません: ' + token);
        if (['HIDDEN', 'NO_CAPTION', 'CAPTION_LENGTH_VARIABLE'].includes(name) && token !== name)
          add(path, '引数を取らない配置オプションです: ' + token);
      }
    }
  }
  const checkButtons = (path: string, buttons: ReturnType<typeof buttonDefinitions>) => {
    const slots = new Set<number>();
    const numbers = new Set<string>();
    buttons.forEach((button, index) => {
      const target = `${path}[${index + 1}]`;
      const position = button.position ?? index;
      const retained = button.attributes?.Position;
      if (retained !== undefined && (!/^\d+$/.test(retained) || Number(retained) > 6))
        add(target, '元のPositionが無効です: ' + retained);
      if (position > 6) add(target, 'ボタン位置は0〜6です: ' + position);
      if (slots.has(position))
        add(target, 'ボタン位置が重複しています（後の定義が優先）: ' + position);
      slots.add(position);
      if (button.number && !/^(?:[2-9]|1[0-2])$/.test(button.number))
        add(target, '機能キーは2〜12です: ' + button.number);
      if (button.number && numbers.has(button.number))
        add(target, '機能キーが重複しています（後の位置が優先）: F' + button.number);
      if (button.number) numbers.add(button.number);
    });
  };
  checkButtons('buttons', buttonDefinitions(document, fn));
  fn.details.forEach((detail, i) =>
    checkButtons(`details[${detail.id}].buttons`, buttonDefinitions(document, fn, i)),
  );
  if (fn.addRowList) checkButtons('addRowList.buttons', fn.addRowList.buttons);
  return problems;
}
