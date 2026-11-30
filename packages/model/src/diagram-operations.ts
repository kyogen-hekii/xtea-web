import type { ModelDocument } from './application';
import {
  DEFAULT_DIAGRAM_WIDTH,
  MAX_DIAGRAM_WIDTH,
  MIN_DIAGRAM_WIDTH,
  renderedDiagramWidth,
  nativeDiagramWidth,
} from './diagram-width';

export type Diagram = ModelDocument['diagrams'][number];
export type DiagramRelation = Diagram['relations'][number];
export function diagramMetadataDiagnostics(diagram: Diagram): string[] {
  return [
    ...diagram.nodes.flatMap((node) => [
      ...(node.attributes.BoxPosition !== undefined &&
      !nativeDiagramPosition(node.attributes.BoxPosition)
        ? [`${node.table}: BoxPosition=${node.attributes.BoxPosition}`]
        : []),
      ...(node.attributes.ExtDivLoc !== undefined &&
      nativeDiagramWidth(node.attributes.ExtDivLoc) === undefined
        ? [`${node.table}: ExtDivLoc=${node.attributes.ExtDivLoc}`]
        : []),
    ]),
    ...(diagram.relations ?? []).flatMap((relation) =>
      (['TerminalIndex1', 'TerminalIndex2'] as const).flatMap((key) =>
        relation.attributes[key] !== undefined &&
        nativeTerminalIndex(relation.attributes[key]) === undefined
          ? [`${relation.relationship}: ${key}=${relation.attributes[key]}`]
          : [],
      ),
    ),
  ];
}

export const MIN_DIAGRAM_COORDINATE = -100000;
export const MAX_DIAGRAM_COORDINATE = 100000;

export function validDiagramCoordinate(value: number): boolean {
  return (
    Number.isFinite(value) && value >= MIN_DIAGRAM_COORDINATE && value <= MAX_DIAGRAM_COORDINATE
  );
}

/** Native BoxPosition coordinates are scaled x1.5/y2 by the importer. */
export function nativeDiagramPosition(
  raw: string | undefined,
): { x: number; y: number } | undefined {
  if (!raw || !/^-?\d+,-?\d+$/.test(raw)) return undefined;
  const [x, y] = raw.split(',').map(Number);
  if (!validDiagramCoordinate(x! * 1.5) || !validDiagramCoordinate(y! * 2)) return undefined;
  return { x: x! * 1.5, y: y! * 2 };
}

export function nativeTerminalIndex(raw: string | undefined): number | undefined {
  if (!raw || !/^(?:-1|[0-9]|[1-3][0-9]|40)$/.test(raw)) return undefined;
  return Number(raw);
}

export function editDiagram(
  document: ModelDocument,
  diagramId: string,
  transform: (diagram: Diagram) => Diagram,
): ModelDocument {
  if (!document.diagrams.some((diagram) => diagram.id === diagramId)) return document;
  return {
    ...document,
    diagrams: document.diagrams.map((diagram) =>
      diagram.id === diagramId ? transform(diagram) : diagram,
    ),
  };
}

/** One transaction for all positions; reject the entire move when any coordinate is invalid. */
export function moveDiagramTables(
  document: ModelDocument,
  diagramId: string,
  positions: ReadonlyMap<string, { x: number; y: number }>,
): ModelDocument {
  const diagram = document.diagrams.find((item) => item.id === diagramId);
  if (
    !diagram ||
    !positions.size ||
    [...positions].some(
      ([id, pos]) =>
        !diagram.nodes.some((node) => node.table === id) ||
        !validDiagramCoordinate(pos.x) ||
        !validDiagramCoordinate(pos.y),
    )
  )
    return document;
  return editDiagram(document, diagramId, (item) => ({
    ...item,
    nodes: item.nodes.map((node) =>
      positions.has(node.table)
        ? {
            ...node,
            ...positions.get(node.table)!,
            attributes: {
              ...node.attributes,
              BoxPosition: `${Math.round(positions.get(node.table)!.x / 1.5)},${Math.round(positions.get(node.table)!.y / 2)}`,
            },
          }
        : node,
    ),
  }));
}

export function shiftDiagramTables(
  document: ModelDocument,
  diagramId: string,
  ids: ReadonlySet<string>,
  dx: number,
  dy: number,
): ModelDocument {
  const diagram = document.diagrams.find((item) => item.id === diagramId);
  if (!diagram || !Number.isFinite(dx) || !Number.isFinite(dy)) return document;
  return moveDiagramTables(
    document,
    diagramId,
    new Map(
      diagram.nodes
        .filter((node) => ids.has(node.table))
        .map((node) => [node.table, { x: node.x + dx, y: node.y + dy }]),
    ),
  );
}

/** An absent imported instance is not shown; Web-created diagrams retain implicit edges for M10 creation. */
export function diagramRelation(
  diagram: Diagram,
  relationship: string,
): DiagramRelation | undefined {
  return diagram.relations?.find((item) => item.relationship === relationship);
}

export function effectiveDiagramTerminals(
  diagram: Diagram,
  relationship: string,
  from: string,
  to: string,
): { sourceIndex: number; targetIndex: number } {
  const entry = diagramRelation(diagram, relationship);
  if (entry && entry.sourceIndex !== -1 && entry.targetIndex !== -1)
    return { sourceIndex: entry.sourceIndex, targetIndex: entry.targetIndex };
  const a = diagram.nodes.find((node) => node.table === from);
  const b = diagram.nodes.find((node) => node.table === to);
  if (!a || !b) return { sourceIndex: 17, targetIndex: 20 };
  // DatamodelRelationshipLine constructor: when either index is -1 native chooses both.
  if (a.x <= b.x && a.y <= b.y) return { sourceIndex: 17, targetIndex: 20 };
  if (a.x > b.x && a.y <= b.y) return { sourceIndex: 20, targetIndex: 23 };
  if (a.x <= b.x && a.y > b.y) return { sourceIndex: 23, targetIndex: 20 };
  return { sourceIndex: 20, targetIndex: 17 };
}

export function setDiagramRelation(
  document: ModelDocument,
  diagramId: string,
  relationship: string,
  patch: Partial<Pick<DiagramRelation, 'visible' | 'sourceIndex' | 'targetIndex'>>,
): ModelDocument {
  if (
    patch.sourceIndex !== undefined &&
    (!Number.isInteger(patch.sourceIndex) || patch.sourceIndex < -1 || patch.sourceIndex > 40)
  )
    return document;
  if (
    patch.targetIndex !== undefined &&
    (!Number.isInteger(patch.targetIndex) || patch.targetIndex < -1 || patch.targetIndex > 40)
  )
    return document;
  const diagram = document.diagrams.find((item) => item.id === diagramId);
  const relation = document.relationships.find((item) => item.id === relationship);
  if (
    !diagram ||
    !relation ||
    !diagram.nodes.some((node) => node.table === relation.from && node.visible) ||
    !diagram.nodes.some((node) => node.table === relation.to && node.visible)
  )
    return document;
  return editDiagram(document, diagramId, (item) => {
    const current = diagramRelation(item, relationship);
    const next: DiagramRelation = {
      relationship,
      visible: true,
      sourceIndex: -1,
      targetIndex: -1,
      attributes: { RelationshipID: relationship, TerminalIndex1: '-1', TerminalIndex2: '-1' },
      ...current,
      ...patch,
    };
    if (patch.sourceIndex === -1 || patch.targetIndex === -1) {
      // Native -1 requests automatic placement of *both* terminals on the next load.
      next.sourceIndex = -1;
      next.targetIndex = -1;
    } else if (patch.sourceIndex !== undefined || patch.targetIndex !== undefined) {
      // Native resolves both automatic indices on first render, then a single-terminal drag
      // changes only the chosen end. Persist the other resolved position at the same time.
      const resolved = effectiveDiagramTerminals(item, relationship, relation.from, relation.to);
      if (next.sourceIndex === -1) next.sourceIndex = resolved.sourceIndex;
      if (next.targetIndex === -1) next.targetIndex = resolved.targetIndex;
    }
    next.attributes = {
      ...next.attributes,
      TerminalIndex1: String(next.sourceIndex),
      TerminalIndex2: String(next.targetIndex),
      ShowOnModel: String(next.visible),
    };
    return {
      ...item,
      relations: current
        ? item.relations.map((entry) => (entry.relationship === relationship ? next : entry))
        : [...(item.relations ?? []), next],
    };
  });
}

/** Structural diagram edits affect only placement records, not table/relationship definitions. */
export function editDiagramPlacement(
  document: ModelDocument,
  diagramId: string,
  kind: 'table' | 'relationship',
  id: string,
  operation: 'add' | 'delete' | -1 | 1,
): ModelDocument {
  const diagrams = document.diagrams.filter((item) => item.id === diagramId);
  if (
    document.kind !== 'design' ||
    diagrams.length !== 1 ||
    document.groups.filter((item) => item.id === diagramId).length !== 1
  )
    throw new Error('設計図の参照が不明・重複しています。');
  const diagram = diagrams[0]!;
  const missing = '配置の参照が不明・重複しています。';
  function change<T>(items: T[], identify: (item: T) => string, add: () => T) {
    const matches = items.filter((item) => identify(item) === id);
    if (operation === 'add') {
      if (matches.length) throw new Error('同じ要素は既に配置されています。');
      return [...items, add()];
    }
    if (matches.length !== 1) throw new Error(missing);
    const index = items.indexOf(matches[0]!);
    if (operation === 'delete') return items.filter((_, i) => i !== index);
    if (!items[index + operation]) throw new Error('これ以上移動できません。');
    const next = [...items];
    [next[index], next[index + operation]] = [next[index + operation]!, next[index]!];
    return next;
  }
  if (kind === 'relationship') {
    const relations = change(
      diagram.relations,
      (item) => item.relationship,
      () => {
        const targets = document.relationships.filter((item) => item.id === id);
        if (targets.length !== 1) throw new Error(missing);
        const { from, to } = targets[0]!;
        if (
          [from, to].some(
            (end) =>
              diagram.nodes.filter((item) => item.table === end && item.visible).length !== 1 ||
              document.tables.filter((item) => item.id === end).length !== 1,
          )
        )
          throw new Error('関連先のテーブルを一意に配置してください。');
        return {
          relationship: id,
          visible: true,
          sourceIndex: -1,
          targetIndex: -1,
          webPlacement: true as const,
          attributes: {},
        };
      },
    );
    if (operation === 'delete' && !diagram.nativeRelationsExplicit)
      throw new Error('暗黙の関連がある図では、関連の非表示を使用してください。');
    return editDiagram(document, diagramId, (item) => ({ ...item, relations }));
  }
  if (operation === 'delete') {
    for (const placement of diagram.relations) {
      const matches = document.relationships.filter(
        (relation) => relation.id === placement.relationship,
      );
      if (
        matches.length !== 1 ||
        matches.some((relation) => relation.from === id || relation.to === id)
      )
        throw new Error(
          '参照が不明な関連またはこのテーブルに接続する関連の配置を先に解除してください。',
        );
    }
  }
  const nodes = change(
    diagram.nodes,
    (item) => item.table,
    () => {
      if (document.tables.filter((item) => item.id === id).length !== 1) throw new Error(missing);
      const step = Math.min(48 + diagram.nodes.length * 80, 96000);
      return {
        table: id,
        visible: true,
        x: Math.round(step / 1.5) * 1.5,
        y: step,
        instance: '',
        samples: [],
        webPlacement: true as const,
        attributes: {},
      };
    },
  );
  return editDiagram(document, diagramId, (item) => ({ ...item, nodes }));
}

/** Native align rounds box positions onto a 16-pixel M-size grid relative to the topmost box,
 * then measures the displayed field text to fit each box. Web uses a conservative character
 * estimate with native ExtDivLoc bounds to avoid clipping and prevent unbounded geometry. */
export function autoArrangeDiagram(document: ModelDocument, diagramId: string): ModelDocument {
  const diagram = document.diagrams.find((item) => item.id === diagramId);
  if (!diagram || !diagram.nodes.length) return document;
  const anchor = diagram.nodes.reduce((a, b) => (b.y < a.y ? b : a));
  const snap = (n: number) => Math.round((n - 8) / 16) * 16 + 8;
  const x0 = snap(anchor.x),
    y0 = snap(anchor.y);
  const positions = new Map(
    diagram.nodes.map((node) => [
      node.table,
      {
        x: x0 + Math.round((node.x - anchor.x) / 16) * 16,
        y: y0 + Math.round((node.y - anchor.y) / 16) * 16,
      },
    ]),
  );
  if (
    [...positions.values()].some(
      (pos) => !validDiagramCoordinate(pos.x) || !validDiagramCoordinate(pos.y),
    )
  )
    return document;
  return editDiagram(document, diagramId, (item) => ({
    ...item,
    nodes: item.nodes.map((node) => {
      const table = document.tables.find((entry) => entry.id === node.table);
      const longest = Math.max(
        table?.name.length ?? 0,
        table?.code.length ?? 0,
        ...(table?.fields.map((field) => field.name.length) ?? [0]),
      );
      const width = Math.min(
        MAX_DIAGRAM_WIDTH,
        Math.max(MIN_DIAGRAM_WIDTH, Math.ceil((longest * 14 + 80) / 16) * 16),
      );
      return {
        ...node,
        ...positions.get(node.table)!,
        attributes: {
          ...node.attributes,
          BoxPosition: `${Math.round(positions.get(node.table)!.x / 1.5)},${Math.round(positions.get(node.table)!.y / 2)}`,
          ExtDivLoc: String(
            width || renderedDiagramWidth(node.attributes) || DEFAULT_DIAGRAM_WIDTH,
          ),
        },
      };
    }),
  }));
}
