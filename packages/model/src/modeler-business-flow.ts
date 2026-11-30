import type { ModelDocument } from './application';
import {
  nativeDefinitionHasUnmanagedMetadata,
  nativeDefinitionsOf,
  nativeDefinitionsSchema,
  newNativeDefinition,
  type NativeDefinition,
} from './native-definitions';
import { decodeLegacyEol } from './system-content';

export type FlowArea = Extract<NativeDefinition, { kind: 'SubjectArea' }>;
export type FlowNode = Extract<NativeDefinition, { kind: 'DataflowNode' }>;
export type FlowLine = Extract<NativeDefinition, { kind: 'DataflowLine' }>;
export type FlowEntry = FlowArea | FlowNode | FlowLine;
export type FlowKind = FlowEntry['kind'];
export type FlowAttributes<K extends FlowKind> = Extract<FlowEntry, { kind: K }>['attributes'];
export type FlowOwner = Extract<NativeDefinition, { kind: 'Task' | 'Role' }>;
export type FlowPoint = [number, number];

// Native Modeler DialogDataflowNode, DialogDataflowLine and Res (68f1535b).
export const flowNodeKinds = {
  Process: 'プロセス',
  Subject: '主体・システム',
  Ledger: '台帳',
  Drum: 'ドラム（データベース）',
  Store1: '置き場（棚）',
  Store2: '置き場（床）',
  Basket: 'バスケット',
  Tray: 'トレー',
  Folder: '書類入れ',
  Safe: '金庫',
  Casher: 'キャッシャー',
  Sofa: '待合室',
} as const;
export type FlowNodeKind = keyof typeof flowNodeKinds;
export const flowObjectKinds = [
  '情報',
  '用紙',
  '複数用紙',
  '箱',
  '箱と用紙',
  '箱と複数用紙',
  '平箱',
  '平箱と用紙',
  '平箱と複数用紙',
  '角材',
  '角材と用紙',
  '角材と複数用紙',
  '円柱',
  '円柱と用紙',
  '円柱と複数用紙',
  '人',
  '人と用紙',
  '人と複数用紙',
  '人と平箱',
  '人と箱と用紙',
] as const;
export const flowBoundarySettings = {
  '0': '表題なし',
  '1': '左上',
  '2': '右上',
  '3': '左下',
  '4': '右下',
  H: '境界を隠す',
} as const;
export const isFlowNodeKind = (value: string | undefined): value is FlowNodeKind =>
  value !== undefined && Object.hasOwn(flowNodeKinds, value);

function int(value: string | undefined) {
  if (!value || !/^[+-]?\d+$/.test(value)) return undefined;
  const n = Number(value);
  return n >= -2147483648 && n <= 2147483647 ? n : undefined;
}
/** Modeler reads native points with StringTokenizer, preserving source spelling on unrelated edits. */
export function flowPair(value: string | undefined): FlowPoint | undefined {
  const [x, y] = (value ?? '').split(',').filter(Boolean).map(int);
  return x === undefined || y === undefined ? undefined : [x, y];
}
export const flowSequence = (entry: FlowNode | FlowLine) => int(entry.attributes.SlideNumber) ?? 1;
export const flowImage = (line: FlowLine) => line.attributes.ImageType ?? '';
export const flowTitlePosition = (area: FlowArea) => area.attributes.BoundarySetting || '3';
const isFlow = (entry: NativeDefinition): entry is FlowEntry =>
  entry.kind === 'SubjectArea' || entry.kind === 'DataflowNode' || entry.kind === 'DataflowLine';

function entries(document: ModelDocument) {
  if (document.kind !== 'design') throw new Error('業務フローは設計モデルでのみ編集できます');
  return nativeDefinitionsOf(document).entries;
}
function resolve<K extends NativeDefinition['kind']>(
  all: NativeDefinition[],
  kind: K,
  id?: string,
  parentId?: string,
) {
  if (!id) return undefined;
  const matches = all.filter(
    (entry): entry is Extract<NativeDefinition, { kind: K }> =>
      entry.kind === kind &&
      'ID' in entry.attributes &&
      entry.attributes.ID === id &&
      (!parentId || entry.parentId === parentId),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
export function businessFlows(document: ModelDocument) {
  return entries(document)
    .filter((entry): entry is FlowArea => entry.kind === 'SubjectArea')
    .toSorted((a, b) => (a.attributes.SortKey ?? '').localeCompare(b.attributes.SortKey ?? ''));
}
function nodeOwner(all: NativeDefinition[], node: FlowNode) {
  const a = node.attributes;
  return a.Type === 'Process'
    ? resolve(all, 'Task', a.TaskID)
    : a.Type === 'Subject'
      ? resolve(all, 'Role', a.RoleID)
      : undefined;
}
export function businessFlowOwner(document: ModelDocument, node: FlowNode) {
  return nodeOwner(entries(document), node);
}
export function businessFlowNodeText(node: FlowNode, owner?: FlowOwner) {
  const a = owner?.attributes ?? node.attributes;
  return {
    name: [a.Name, !owner && node.attributes.NameExt].filter(Boolean).join(' '),
    description: decodeLegacyEol(a.Descriptions ?? ''),
    event: owner?.kind === 'Task' ? decodeLegacyEol(owner.attributes.Event ?? '') : '',
  };
}

function problem(all: NativeDefinition[], entry: FlowEntry): string | undefined {
  const a = entry.attributes;
  if (!a.ID || !resolve(all, entry.kind, a.ID, entry.parentId)) return 'ID が空か重複しています';
  if (entry.kind === 'SubjectArea') {
    const setting = flowTitlePosition(entry);
    if (!Object.hasOwn(flowBoundarySettings, setting)) return `未対応の境界設定: ${setting}`;
    if (setting === 'H') return;
    const size = flowPair(entry.attributes.BoundarySize);
    if (!flowPair(entry.attributes.BoundaryPosition) || !size || size.some((n) => n <= 0))
      return '境界位置と正の大きさが必要です';
  } else if (entry.kind === 'DataflowNode') {
    const a = entry.attributes;
    if (!isFlowNodeKind(a.Type)) return `未対応のノード種別: ${a.Type || '（空欄）'}`;
    if (!flowPair(a.Position)) return 'ノード位置は整数の組で指定してください';
    if (a.Type === 'Process' && !a.TaskID) return 'プロセスには担当業務が必要です';
    if (a.TaskID && (a.Type !== 'Process' || !resolve(all, 'Task', a.TaskID)))
      return `担当業務の参照が不正または曖昧です: ${a.TaskID}`;
    if (a.RoleID && (a.Type !== 'Subject' || !resolve(all, 'Role', a.RoleID)))
      return `職種の参照が不正または曖昧です: ${a.RoleID}`;
    if (a.EventPos && (a.Type !== 'Process' || !['L', 'R'].includes(a.EventPos)))
      return `未対応のイベント位置: ${a.EventPos}`;
  } else {
    const a = entry.attributes;
    const first = resolve(all, 'DataflowNode', a.NodeID1, entry.parentId);
    const second = resolve(all, 'DataflowNode', a.NodeID2, entry.parentId);
    if (!first || !second || first === second) return '矢印には同じ図の異なる有効な端点が必要です';
    if ([first, second].some((node) => problem(all, node)))
      return '矢印の参照先に確認事項があります';
    if (
      [a.TerminalPosIndex1, a.TerminalPosIndex2].some((v) => {
        const n = int(v);
        return n === undefined || n < 0 || n > 9;
      })
    )
      return '端子番号は 0～9 で指定してください';
    const image = flowImage(entry);
    if (image && !/^(?:[1-9]|1\d|20)$/.test(image)) return `未対応の物の種類: ${image}`;
    if ([a.ShowArrow1, a.ShowArrow2].some((flag) => flag && !['true', 'false'].includes(flag)))
      return '未対応の矢印方向です';
  }
}

export function businessFlow(document: ModelDocument, id: string) {
  const all = entries(document);
  const area = all.find(
    (entry): entry is FlowArea => entry.kind === 'SubjectArea' && entry.id === id,
  );
  if (!area) throw new Error('業務フローが見つかりません');
  const children = all.filter((entry) => entry.parentId === id);
  const nodes = children.filter((entry): entry is FlowNode => entry.kind === 'DataflowNode');
  const lines = children.filter((entry): entry is FlowLine => entry.kind === 'DataflowLine');
  const diagnostics = new Map<string, string>();
  for (const entry of [area, ...nodes, ...lines]) {
    const issue = problem(all, entry);
    if (issue) diagnostics.set(entry.id, issue);
  }
  const owners = new Map(nodes.map((node) => [node.id, nodeOwner(all, node)]));
  return { area, nodes, lines, diagnostics, owners };
}
export type BusinessFlow = ReturnType<typeof businessFlow>;

export function flowReferenceChoices(
  document: ModelDocument,
  kind: 'Role' | 'Task' | 'DataflowNode',
  areaId?: string,
) {
  const all = entries(document);
  return all.flatMap((entry) => {
    if (entry.kind !== kind || (kind === 'DataflowNode' && entry.parentId !== areaId)) return [];
    const id = entry.attributes.ID;
    return id && resolve(all, kind, id, areaId) ? [{ entry, id }] : [];
  });
}

export function businessFlowDefaults(
  document: ModelDocument,
  kind: 'SubjectArea',
): FlowArea['attributes'];
export function businessFlowDefaults(
  document: ModelDocument,
  kind: 'DataflowNode',
  parentId: string,
): FlowNode['attributes'];
export function businessFlowDefaults(
  document: ModelDocument,
  kind: 'DataflowLine',
  parentId: string,
): FlowLine['attributes'];
export function businessFlowDefaults(
  document: ModelDocument,
  kind: FlowKind,
  parentId = '$system',
) {
  const all = entries(document);
  const siblings = all.filter((entry) => entry.parentId === parentId && isFlow(entry));
  const taken = new Set(siblings.map((entry) => (entry.attributes as { ID?: string }).ID));
  let n = 1;
  while (taken.has(String(n))) n++;
  const ID = String(n);
  if (kind === 'SubjectArea') {
    const order = siblings.reduce(
      (max, entry) =>
        entry.kind === 'SubjectArea' ? Math.max(max, int(entry.attributes.SortKey) ?? 0) : max,
      0,
    );
    return {
      ID,
      Name: '',
      Descriptions: '',
      SortKey: String(order + 10).padStart(4, '0'),
      BoundarySetting: '3',
      BoundaryPosition: '70,70',
      BoundarySize: '700,500',
    };
  }
  if (kind === 'DataflowNode')
    return {
      ID,
      Type: 'Subject',
      Position: `${110 + ((n - 1) % 4) * 120},${115 + Math.floor((n - 1) / 4) * 95}`,
      SlideNumber: '1',
    };
  return {
    ID,
    ImageType: '1',
    ShowArrow1: 'false',
    ShowArrow2: 'true',
    TerminalPosIndex1: '3',
    TerminalPosIndex2: '8',
    SlideNumber: '1',
  };
}

function persist(document: ModelDocument, all: NativeDefinition[]): ModelDocument {
  return {
    ...document,
    nativeDefinitions: nativeDefinitionsSchema.parse({ format: 1, entries: all }),
  };
}

export type FlowEdit = {
  [K in FlowKind]: { kind: K; id?: string; parentId: string; attributes: FlowAttributes<K> };
}[FlowKind];

/** Replace one canonical owner. Failed changes never mutate the source or draft document. */
export function saveBusinessFlowEntry(
  document: ModelDocument,
  edit: FlowEdit,
  shiftFollowing = false,
) {
  const { kind, id, parentId, attributes } = edit;
  const all = entries(document);
  const previous = all.find((entry) => entry.id === id);
  if (id && (!previous || previous.kind !== kind || previous.parentId !== parentId))
    throw new Error('編集対象が変更されたか見つかりません');
  if (
    kind === 'SubjectArea'
      ? parentId !== '$system'
      : !all.some((entry) => entry.kind === 'SubjectArea' && entry.id === parentId)
  )
    throw new Error('業務フローが見つかりません');
  if (
    previous &&
    'ID' in previous.attributes &&
    attributes.ID !== previous.attributes.ID &&
    previous.attributes.ID
  )
    throw new Error('参照を安定させるため既存の ID は変更できません');
  const entry = previous
    ? ({ ...previous, attributes } as FlowEntry)
    : newNativeDefinition(kind, parentId, attributes);
  const next = previous ? all.map((item) => (item.id === id ? entry : item)) : [...all, entry];
  const issue =
    arrowEditProblem(entry, previous) ?? slideEditProblem(entry, previous) ?? problem(next, entry);
  if (issue) throw new Error(issue);
  let ordered = next;
  if (
    shiftFollowing &&
    previous &&
    isFlow(previous) &&
    previous.kind !== 'SubjectArea' &&
    entry.kind !== 'SubjectArea'
  ) {
    const oldSequence = flowSequence(previous);
    const delta = flowSequence(entry) - oldSequence;
    if (delta)
      ordered = next.map((item) => {
        if (
          item.id === entry.id ||
          item.parentId !== parentId ||
          (item.kind !== 'DataflowNode' && item.kind !== 'DataflowLine')
        )
          return item;
        const sequence = flowSequence(item);
        if (sequence <= oldSequence) return item;
        const moved = sequence + delta;
        if (moved < 1 || moved > 30)
          throw new Error('後続要素のスライド順序が 1～30 の範囲を超えるため変更できません');
        return { ...item, attributes: { ...item.attributes, SlideNumber: String(moved) } };
      });
  }
  return { document: persist(document, ordered), id: entry.id };
}

function arrowEditProblem(entry: FlowEntry, previous?: NativeDefinition) {
  if (entry.kind !== 'DataflowLine') return;
  const { ShowArrow1, ShowArrow2 } = entry.attributes;
  if (
    previous?.kind === 'DataflowLine' &&
    previous.attributes.ShowArrow1 === ShowArrow1 &&
    previous.attributes.ShowArrow2 === ShowArrow2
  )
    return;
  if (![ShowArrow1, ShowArrow2].includes('true')) return '少なくとも一方の矢印方向が必要です';
}

function slideEditProblem(entry: FlowEntry, previous?: NativeDefinition) {
  if (entry.kind === 'SubjectArea') return;
  const value = entry.attributes.SlideNumber;
  if (previous && 'SlideNumber' in previous.attributes && previous.attributes.SlideNumber === value)
    return;
  if (previous && value === undefined) return; // preserve implicit native slide 1
  const seq = int(value);
  if (seq === undefined || seq < 1 || seq > 30) return 'スライド順序は 1～30 で指定してください';
}

/** The revisioned document PUT is also a model write boundary. Do not turn
 * untouched legacy problems into blockers for saving unrelated edits. */
export function businessFlowWriteProblems(
  previous: ModelDocument | undefined,
  document: ModelDocument,
) {
  if (document.kind !== 'design') return [];
  const after = entries(document);
  const before =
    previous?.kind === 'design' && previous.sourceTree === document.sourceTree
      ? entries(previous)
      : nativeDefinitionsOf({ kind: document.kind, sourceTree: document.sourceTree }).entries;
  const oldById = new Map(before.map((entry) => [entry.id, entry]));
  const nextById = new Map(after.map((entry) => [entry.id, entry]));
  const label = (entry: FlowEntry, reason: string) =>
    `${entry.kind} ${entry.attributes.ID ?? entry.id}: ${reason}`;
  const problems: string[] = [];
  for (const entry of after) {
    if (!isFlow(entry)) continue;
    const old = oldById.get(entry.id);
    const attrs: Record<string, string | undefined> = entry.attributes;
    const prior: Record<string, string | undefined> = old?.attributes ?? {};
    const edited =
      !old ||
      entry.parentId !== old.parentId ||
      entry.kind !== old.kind ||
      Object.keys({ ...prior, ...attrs }).some((key) => prior[key] !== attrs[key]);
    if (
      old &&
      isFlow(old) &&
      (entry.kind !== old.kind ||
        entry.parentId !== old.parentId ||
        (old.attributes.ID && entry.attributes.ID !== old.attributes.ID))
    ) {
      problems.push(label(entry, '既存の ID、種別または所属図は変更できません'));
      continue;
    }
    const issue = problem(after, entry);
    const oldIssue = old && isFlow(old) ? problem(before, old) : undefined;
    if (issue && (edited || oldIssue !== issue)) problems.push(label(entry, issue));
    const slideIssue = edited && slideEditProblem(entry, old);
    if (slideIssue) problems.push(label(entry, slideIssue));
    const direction = arrowEditProblem(entry, old);
    if (direction) problems.push(label(entry, direction));
    // Native links store business IDs. Do not let a replacement owner inherit
    // surviving links just because it reused the same spelling in a direct PUT.
    if (old && isFlow(old)) {
      const references =
        entry.kind === 'DataflowLine'
          ? ([
              ['NodeID1', 'DataflowNode'],
              ['NodeID2', 'DataflowNode'],
            ] as const)
          : entry.kind === 'DataflowNode'
            ? ([
                ['TaskID', 'Task'],
                ['RoleID', 'Role'],
              ] as const)
            : [];
      for (const [key, kind] of references) {
        if (!attrs[key] || attrs[key] !== prior[key]) continue;
        const parent = kind === 'DataflowNode' ? entry.parentId : undefined;
        const from = resolve(before, kind, attrs[key], parent);
        const to = resolve(after, kind, attrs[key], parent);
        if (from && from.id !== to?.id)
          problems.push(label(entry, `${key} の参照先は既存の要素である必要があります`));
      }
    }
  }
  if (previous?.kind === 'design' && previous.sourceTree === document.sourceTree) {
    for (const entry of before) {
      if (
        isFlow(entry) &&
        !nextById.has(entry.id) &&
        nativeDefinitionHasUnmanagedMetadata(previous, entry)
      )
        problems.push(label(entry, '未対応の原本属性または子要素があるため削除できません'));
    }
  }
  return problems;
}

export function deleteBusinessFlowEntry(document: ModelDocument, id: string) {
  const all = entries(document);
  const entry = all.find((item) => item.id === id);
  if (!entry || !isFlow(entry)) throw new Error('業務フローの要素が見つかりません');
  if (nativeDefinitionHasUnmanagedMetadata(document, entry))
    throw new Error('未対応の原本属性または子要素があるため削除できません');
  if (all.some((item) => item.parentId === id))
    throw new Error('先に図のノードと矢印を削除してください');
  if (
    entry.kind === 'DataflowNode' &&
    entry.attributes.ID &&
    all.some(
      (item) =>
        item.kind === 'DataflowLine' &&
        item.parentId === entry.parentId &&
        [item.attributes.NodeID1, item.attributes.NodeID2].includes(entry.attributes.ID),
    )
  )
    throw new Error('矢印から参照されているノードは削除できません');
  return persist(
    document,
    all.filter((item) => item.id !== id),
  );
}

/** Native Modeler advances cumulative node and line layers independently. */
export function flowSlide(flow: BusinessFlow, step: number) {
  return {
    nodes: flow.nodes.filter((node) => flowSequence(node) <= step),
    lines: flow.lines.filter((line) => flowSequence(line) <= step),
  };
}
export function flowSlideCount(flow: BusinessFlow) {
  let maximum = 0;
  for (const entry of [...flow.nodes, ...flow.lines]) {
    const sequence = flowSequence(entry);
    if (sequence < 1 || sequence > 30)
      throw new Error('1～30 の範囲外の原本スライドは再生またはスライド印刷できません');
    maximum = Math.max(maximum, sequence);
  }
  return maximum;
}

export type FlowBox = { x: number; y: number; width: number; height: number };
/** Explicit paper-sized tiles at 96 CSS px per inch, reserving space for the header. */
export function flowPrintPages(
  bounds: FlowBox,
  paper: 'A4' | 'Letter',
  landscape: boolean,
  tiled: boolean,
) {
  const [short, long] = paper === 'A4' ? [210, 297] : [215.9, 279.4];
  const px = (mm: number) => Math.floor((mm * 96) / 25.4);
  const width = px((landscape ? long : short) - 24);
  const height = px((landscape ? short : long) - 36);
  if (!tiled) return [{ ...bounds }];
  const columns = Math.max(1, Math.ceil(bounds.width / width));
  const rows = Math.max(1, Math.ceil(bounds.height / height));
  if (columns * rows > 100)
    throw new Error(
      '分割印刷は 100 ページ以下にしてください。全体を 1 ページに収めることもできます',
    );
  return Array.from({ length: columns * rows }, (_, i) => ({
    x: bounds.x + (i % columns) * width,
    y: bounds.y + Math.floor(i / columns) * height,
    width,
    height,
  }));
}
