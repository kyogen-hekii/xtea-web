import { BaseEdge, getSmoothStepPath, Position, type Edge, type EdgeProps } from '@xyflow/react';
import type { RelationTerminal } from '@xtea/model';

export type ModelerRelationEdgeData = {
  kind: string;
  source: RelationTerminal;
  target: RelationTerminal;
  diagnostics: string[];
  sourceLabel: string;
  targetLabel: string;
  sourcePosition?: Position;
  targetPosition?: Position;
};
export function RelationTerminalGlyph({
  x,
  y,
  position,
  terminal,
  side,
  label,
}: {
  x: number;
  y: number;
  position: Position;
  terminal: RelationTerminal;
  side: string;
  label: string;
}) {
  const angle = {
    [Position.Right]: 0,
    [Position.Bottom]: 90,
    [Position.Left]: 180,
    [Position.Top]: -90,
  }[position];
  const horizontal = position === Position.Left || position === Position.Right;
  const dx = position === Position.Left ? -28 : position === Position.Right ? 28 : 10;
  const dy = horizontal ? -10 : position === Position.Top ? -24 : 28;
  return (
    <g
      className={`model-relation-terminal ${side}`}
      data-shape={terminal.shape}
      data-cardinality={terminal.cardinality}
    >
      <title>
        {label} · {terminal.cardinality}
      </title>
      <g
        transform={`translate(${x},${y}) rotate(${angle})`}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.7}
      >
        <path d="M 0 0 L 20 0" stroke="var(--surface, white)" strokeWidth={5} />
        {terminal.shape === 'broken' ? (
          <path d="M 1 0 L 20 0" strokeDasharray="3 3" />
        ) : (
          <path d="M 0 0 L 20 0" />
        )}
        {terminal.shape === 'one' && <path d="M 9 -7 L 9 7" />}
        {terminal.shape === 'one' && terminal.cardinality === '0..1' && (
          <circle cx={16} cy={0} r={3} fill="var(--surface, white)" />
        )}
        {terminal.shape === 'many' && <path d="M 0 -7 L 14 0 L 0 7" />}
      </g>
      <text
        x={x + dx}
        y={y + dy}
        textAnchor={horizontal ? 'middle' : 'start'}
        fontSize={11}
        fill="currentColor"
      >
        {terminal.cardinality}
      </text>
    </g>
  );
}

/** Modern rendering of the native one / identifying-many / broken-reference terminals.
 * Endpoint semantics are computed from persisted key IDs, never visual field order. */
export function ModelerRelationEdge(props: EdgeProps<Edge<ModelerRelationEdgeData>>) {
  const data = props.data;
  // Native left-edge handles are top-classed to keep them out of the interactive drag
  // target list. Route and rotate by the native side rather than that CSS workaround.
  const sourcePosition = data?.sourcePosition ?? props.sourcePosition;
  const targetPosition = data?.targetPosition ?? props.targetPosition;
  const [path, labelX, labelY] = getSmoothStepPath({ ...props, sourcePosition, targetPosition });
  return (
    <g style={{ color: data?.diagnostics.length ? '#b35b27' : '#398d86' }}>
      <title>{[String(props.label ?? ''), ...(data?.diagnostics ?? [])].join(' / ')}</title>
      <BaseEdge
        id={props.id}
        path={path}
        label={props.label}
        labelX={labelX}
        labelY={labelY}
        style={{ ...props.style, stroke: 'currentColor' }}
      />
      {data && (
        <>
          <RelationTerminalGlyph
            x={props.sourceX}
            y={props.sourceY}
            position={sourcePosition}
            terminal={data.source}
            side="source"
            label={data.sourceLabel}
          />
          <RelationTerminalGlyph
            x={props.targetX}
            y={props.targetY}
            position={targetPosition}
            terminal={data.target}
            side="target"
            label={data.targetLabel}
          />
        </>
      )}
    </g>
  );
}
