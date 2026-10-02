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
