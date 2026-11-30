import type { ModelDocument } from './application';

/** Native ExtDivLoc denotes the box width at Modeler M size, per SubsystemTable. */
export const DEFAULT_DIAGRAM_WIDTH = 420;
export const MIN_DIAGRAM_WIDTH = 220;
export const MAX_DIAGRAM_WIDTH = 1100;

export function validDiagramWidth(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_DIAGRAM_WIDTH &&
    value <= MAX_DIAGRAM_WIDTH
  );
}

/** Do not coerce empty, fractional, negative or out-of-range native metadata. */
export function nativeDiagramWidth(raw: string | undefined): number | undefined {
  if (!raw || !/^[0-9]+$/.test(raw)) return undefined;
  const value = Number(raw);
  return validDiagramWidth(value) ? value : undefined;
}

/** Native internal split metadata; this is not the Web diagram box width. */
export function validDiagramSplit(raw: string): boolean {
  return /^\d{1,10}$/.test(raw) && Number(raw) <= 2147483647;
}

export function setDiagramTableSplit(
  document: ModelDocument,
  diagramId: string,
  tableId: string,
  raw: string,
): ModelDocument {
  if (document.kind !== 'design' || !validDiagramSplit(raw)) return document;
  const matches = document.diagrams.filter((item) => item.id === diagramId);
  if (
    matches.length !== 1 ||
    matches[0]!.nodes.filter((node) => node.table === tableId).length !== 1
  )
    return document;
  return {
    ...document,
    diagrams: document.diagrams.map((item) =>
      item !== matches[0]
        ? item
        : {
            ...item,
            nodes: item.nodes.map((node) =>
              node.table !== tableId
                ? node
                : {
                    ...node,
                    attributes: { ...node.attributes, IntDivLoc: String(Number(raw)) },
                  },
            ),
          },
    ),
  };
}

export function renderedDiagramWidth(attributes: Record<string, string>): number {
  return nativeDiagramWidth(attributes.ExtDivLoc) ?? DEFAULT_DIAGRAM_WIDTH;
}

/** Only the chosen diagram instance changes; sourceTree, other native attributes remain intact. */
export function setDiagramTableWidth(
  document: ModelDocument,
  diagramId: string,
  tableId: string,
  width: number,
): ModelDocument {
  if (!validDiagramWidth(width)) return document;
  const diagram = document.diagrams.find((item) => item.id === diagramId);
  if (!diagram?.nodes.some((node) => node.table === tableId)) return document;
  return {
    ...document,
    diagrams: document.diagrams.map((item) =>
      item.id !== diagramId
        ? item
        : {
            ...item,
            nodes: item.nodes.map((node) =>
              node.table === tableId
                ? { ...node, attributes: { ...node.attributes, ExtDivLoc: String(width) } }
                : node,
            ),
          },
    ),
  };
}
