import { useId, type PointerEvent, type ReactNode } from 'react';
import {
  businessFlowNodeText,
  flowImage,
  flowObjectKinds,
  flowPair,
  flowTitlePosition,
  isFlowNodeKind,
  type BusinessFlow,
  type FlowBox,
  type FlowNode,
  type FlowNodeKind,
  type FlowPoint,
  type ModelDocument,
} from '@xtea/model';

// Ten original small-symbol attachment positions (Modeler.java:13283–13765).
const terminals: Record<FlowNodeKind, FlowPoint[]> = {
  Process: [
    [32, 9],
    [52, 12],
    [65, 20],
    [70, 35],
    [65, 50],
    [51, 59],
    [15, 59],
    [1, 50],
    [-4, 35],
    [0, 21],
  ],
  Subject: [
    [20, -8],
    [40, -8],
    [60, -8],
    [83, -4],
    [84, 15],
    [60, 20],
    [40, 20],
    [20, 20],
    [-5, 15],
    [-5, -4],
  ],
  Folder: [
    [43, 9],
    [43, 16],
    [35, 32],
    [25, 37],
    [15, 42],
    [-8, 29],
    [-8, 18],
    [-3, 2],
    [8, -2],
    [20, -5],
  ],
  Ledger: [
    [35, -3],
    [44, 2],
    [45, 21],
    [37, 27],
    [29, 33],
    [7, 32],
    [0, 26],
    [-2, 6],
    [6, 1],
    [13, -4],
  ],
  Drum: [
    [20, -8],
    [35, -7],
    [45, 7],
    [45, 19],
    [35, 37],
    [20, 38],
    [6, 36],
    [-3, 19],
    [-3, 7],
    [6, -7],
  ],
  Store1: [
    [44, -2],
    [51, 22],
    [51, 37],
    [40, 57],
    [22, 66],
    [0, 66],
    [-8, 40],
    [-8, 25],
    [2, 4],
    [16, -1],
  ],
  Store2: [
    [45, -3],
    [56, 2],
    [63, 17],
    [59, 41],
    [43, 49],
    [13, 49],
    [1, 41],
    [0, 17],
    [7, 1],
    [22, -4],
  ],
  Tray: [
    [33, 5],
    [41, 9],
    [38, 30],
    [30, 34],
    [22, 37],
    [3, 36],
    [-5, 30],
    [0, 10],
    [7, 7],
    [15, 5],
  ],
  Casher: [
    [28, -3],
    [37, 0],
    [44, 7],
    [44, 19],
    [40, 32],
    [30, 38],
    [9, 39],
    [1, 34],
    [1, 10],
    [10, 0],
  ],
  Safe: [
    [17, 1],
    [27, 4],
    [35, 20],
    [32, 30],
    [25, 37],
    [10, 37],
    [0, 32],
    [-8, 15],
    [-4, 5],
    [2, 1],
  ],
  Sofa: [
    [17, -3],
    [26, -1],
    [35, 2],
    [41, 20],
    [35, 35],
    [16, 39],
    [6, 34],
    [-4, 28],
    [-5, 10],
    [2, 5],
  ],
  Basket: [
    [29, -5],
    [39, -1],
    [44, 13],
    [42, 25],
    [34, 38],
    [6, 38],
    [-3, 27],
    [-6, 17],
    [0, 0],
    [10, -5],
  ],
};

const symbols: Record<FlowNodeKind, ReactNode> = {
  Process: <ellipse cx="22" cy="17" rx="21" ry="16" fill="#c7dafa" />,
  Subject: <rect x="1" y="1" width="42" height="32" rx="8" />,
  Ledger: (
    <>
      <path d="M3 4h15l4 4 4-4h15v26H26l-4 3-4-3H3Z M22 8v25 M8 11h9m-9 6h9m10-6h9m-9 6h9" />
    </>
  ),
  Drum: (
    <>
      <path d="M3 7v20c0 8 38 8 38 0V7" />
      <ellipse cx="22" cy="7" rx="19" ry="6" />
      <path d="M3 17c0 8 38 8 38 0" fill="none" />
    </>
  ),
  Store1: <path d="M3 1h38v32H3Z M3 11h38M3 23h38 M20 1v10m7 0v12m-10 0v10" />,
  Store2: <path d="M1 29h42v4H1Z M5 29V13h16v16m2 0V8h16v21 M13 13v6m18-11v7" />,
  Basket: (
    <path d="M4 11h36l-5 22H9Z M2 8h40v5H2Z M11 9a11 10 0 0 1 22 0 M15 15l2 15m5-15v15m7-15-2 15" />
  ),
  Tray: <path d="M2 17h40l-6 14H8Z M11 17V9h24v8 M2 17h40 M15 13h16" />,
  Folder: <path d="M2 31V5h16l4 5h20v21Z M2 31l5-16h35" />,
  Safe: (
    <>
      <rect x="3" y="2" width="36" height="30" rx="3" />
      <rect x="8" y="6" width="26" height="22" rx="2" />
      <circle cx="21" cy="17" r="4" />
      <path d="M21 13v8m-4-4h8" />
    </>
  ),
  Casher: <path d="M6 31V19l6-14h22l6 14v12Z M6 23h34 M15 9h16v5H15Z M13 19h18 M19 27h8" />,
  Sofa: <path d="M8 25V9q0-6 6-6h16q6 0 6 6v16 M3 15h7v6h24v-6h7v14H3Z M8 29v4m28-4v4" />,
};

const objects: [body: string, papers: number][] = [
  ['info', 0],
  ['', 1],
  ['', 2],
  ['box', 0],
  ['box', 1],
  ['box', 2],
  ['flat', 0],
  ['flat', 1],
  ['flat', 2],
  ['timber', 0],
  ['timber', 1],
  ['timber', 2],
  ['cylinder', 0],
  ['cylinder', 1],
  ['cylinder', 2],
  ['person', 0],
  ['person', 1],
  ['person', 2],
  ['person-flat', 0],
  ['person-box', 1],
];
function ObjectSymbol({ index }: { index: number }) {
  const [body, papers] = objects[index]!;
  return (
    <g fill="white" stroke="#182c47" strokeWidth="1.1" strokeLinejoin="round">
      {body === 'info' && <path d="M1-8-6 2h5l-1 7L6-2H1Z" />}
      {body.startsWith('person') && (
        <path d="M-9-5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0 M-6.5-2v6m-4-2 4-3 4 3m-4 2-3 4m3-4 3 4" />
      )}
      {body.endsWith('box') && <path d="M-2-3 3-6l6 3V4l-6 3-5-3Zm0 0 5 3 6-3M3 0v7" />}
      {body.endsWith('flat') && <path d="M-2 0 3-3l7 3v4L5 7l-7-3Zm0 0 7 3 5-3M5 3v4" />}
      {body === 'timber' && <path d="m-8 4 11-10 5 3L-3 7Z m5 3v-3L8-3v3L-3 7Z" />}
      {body === 'cylinder' && (
        <>
          <path d="M-5-4v8a5 2 0 0 0 10 0v-8" />
          <ellipse cy="-4" rx="5" ry="2" />
        </>
      )}
      {papers > 0 && (
        <g transform={`translate(${body ? 10 : 0} 0)`}>
          {papers === 2 && <path d="M-5-6h7v10h-7Z" />}
          <path d="M-3-4h7l2 2v7h-9Z m2 3h4m-4 2h4" />
        </g>
      )}
    </g>
  );
}

const nodeBox = (points: FlowPoint[]) => {
  const xs = points.map(([x]) => x),
    ys = points.map(([, y]) => y);
  return {
    x: Math.min(...xs),
    y: Math.min(...ys),
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  };
};
function geometry(node: FlowNode) {
  const point = flowPair(node.attributes.Position);
  const kind = node.attributes.Type;
  if (!point || !isFlowNodeKind(kind)) return;
  const offsets =
    kind === 'Process' && node.attributes.EventPos === 'R'
      ? ([[12, 12], [32, 9], ...terminals.Process.slice(2)] as FlowPoint[])
      : terminals[kind];
  return { point, offsets, box: nodeBox(offsets), kind };
}
function boundary(flow: BusinessFlow) {
  const setting = flowTitlePosition(flow.area);
  const pos = flowPair(flow.area.attributes.BoundaryPosition);
  const size = flowPair(flow.area.attributes.BoundarySize);
  if (!pos || !size || setting === 'H' || flow.diagnostics.has(flow.area.id)) return;
  return { x: pos[0], y: pos[1], width: size[0], height: size[1], setting };
}
export function flowCanvasBounds(flow: BusinessFlow): FlowBox {
  const boxes: FlowBox[] = [];
  const border = boundary(flow);
  if (border) boxes.push(border);
  for (const node of flow.nodes) {
    const shape = geometry(node);
    if (shape) {
      const text = businessFlowNodeText(node, flow.owners.get(node.id));
      const labelWidth =
        Math.max(text.name.length, text.event.replaceAll('\n', ' ').length) * 13 + 12;
      boxes.push({
        x: shape.point[0] + shape.box.x - labelWidth / 2,
        y: shape.point[1] + shape.box.y - 20,
        width: shape.box.width + labelWidth,
        height: shape.box.height + 44,
      });
    }
  }
  for (const line of flow.lines) {
    const start = flow.nodes.find((node) => node.attributes.ID === line.attributes.NodeID1);
    const end = flow.nodes.find((node) => node.attributes.ID === line.attributes.NodeID2);
    const p = start && geometry(start),
      q = end && geometry(end);
    if (p && q) {
      const size = (line.attributes.Name?.length ?? 0) + (line.attributes.NameExt?.length ?? 0);
      boxes.push({
        x: (p.point[0] + q.point[0]) / 2 - size * 7 - 20,
        y: (p.point[1] + q.point[1]) / 2 - 40,
        width: size * 14 + 110,
        height: 110,
      });
    }
  }
  if (!boxes.length) return { x: 0, y: 0, width: 400, height: 250 };
  const x = Math.min(...boxes.map((b) => b.x)) - 18,
    y = Math.min(...boxes.map((b) => b.y)) - 18;
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) - x + 18,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y + 18,
  };
}

function drag(
  event: PointerEvent<SVGElement>,
  apply: (delta: FlowPoint) => void,
  select?: () => void,
) {
  if (event.button !== 0 || !event.isPrimary) return;
  const target = event.currentTarget;
  const matrix = target.ownerSVGElement?.getScreenCTM()?.inverse();
  if (!matrix) return;
  const { clientX, clientY, pointerId } = event;
  const start = new DOMPoint(clientX, clientY).matrixTransform(matrix);
  target.setPointerCapture(pointerId);
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const end = (e: globalThis.PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    controller.abort();
    if (e.type !== 'pointerup') return;
    const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix);
    const dx = Math.round(point.x - start.x),
      dy = Math.round(point.y - start.y);
    if (Math.hypot(e.clientX - clientX, e.clientY - clientY) >= 4 && (dx || dy)) apply([dx, dy]);
    else select?.();
  };
  target.addEventListener('pointerup', end, options);
  target.addEventListener('pointercancel', end, options);
  target.addEventListener('lostpointercapture', end, options);
}

export function FlowCanvas({
  document,
  flow,
  view,
  bounds,
  selected,
  onSelect,
  onMove,
  onBoundary,
}: {
  document: ModelDocument;
  flow: BusinessFlow;
  view: Pick<BusinessFlow, 'nodes' | 'lines'>;
  bounds: FlowBox;
  selected?: string;
  onSelect?: (id: string) => void;
  onMove?: (node: FlowNode, delta: FlowPoint) => void;
  onBoundary?: (delta: FlowPoint, resize: boolean) => void;
}) {
  const marker = useId();
  const border = boundary(flow);
  const byNativeId = new Map(
    flow.nodes
      .filter((node) => !flow.diagnostics.has(node.id))
      .map((node) => [node.attributes.ID, node]),
  );
  return (
    <svg
      className="flow-canvas"
      aria-label="業務フロー図"
      role="img"
      viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`}
      xmlns="http://www.w3.org/2000/svg"
      style={{ aspectRatio: `${bounds.width} / ${bounds.height}` }}
    >
      <defs>
        <marker
          id={marker}
          markerWidth="8"
          markerHeight="8"
          refX="7"
          refY="4"
          orient="auto-start-reverse"
          markerUnits="userSpaceOnUse"
        >
          <path d="M0 0 8 4 0 8Z" fill="#182c47" />
        </marker>
      </defs>
      {border && (
        <g>
          <rect
            x={border.x}
            y={border.y}
            width={border.width}
            height={border.height}
            fill="#f6faff"
            stroke={selected === flow.area.id ? '#0753ad' : '#506f91'}
            strokeDasharray="8 4"
          />
          {border.setting !== '0' && (
            <text
              x={['2', '4'].includes(border.setting) ? border.x + border.width - 12 : border.x + 12}
              y={border.y + (['3', '4'].includes(border.setting) ? border.height - 12 : 22)}
              textAnchor={['2', '4'].includes(border.setting) ? 'end' : 'start'}
              fill="#314b68"
              fontSize="14"
            >
              {document.name}
            </text>
          )}
        </g>
      )}
      {border && onBoundary && selected === flow.area.id && (
        <g>
          <rect
            data-flow-boundary="move"
            x={border.x}
            y={border.y}
            width={border.width}
            height={border.height}
            fill="none"
            stroke="transparent"
            strokeWidth="12"
            pointerEvents="stroke"
            style={{ cursor: 'move', touchAction: 'none' }}
            onPointerDown={(event) => drag(event, (delta) => onBoundary(delta, false))}
          />
          <rect
            data-flow-boundary="resize"
            x={border.x + border.width - 6}
            y={border.y + border.height - 6}
            width="12"
            height="12"
            fill="#0753ad"
            style={{ cursor: 'nwse-resize', touchAction: 'none' }}
            onPointerDown={(event) => drag(event, (delta) => onBoundary(delta, true))}
          />
        </g>
      )}
      {view.lines.map((line) => {
        if (flow.diagnostics.has(line.id)) return null;
        const a = line.attributes;
        const start = byNativeId.get(a.NodeID1),
          end = byNativeId.get(a.NodeID2);
        const p = start && geometry(start),
          q = end && geometry(end);
        const po = p?.offsets[Number(a.TerminalPosIndex1)],
          qo = q?.offsets[Number(a.TerminalPosIndex2)];
        if (!p || !q || !po || !qo) return null;
        const x1 = p.point[0] + po[0],
          x2 = q.point[0] + qo[0],
          y1 = p.point[1] + po[1],
          y2 = q.point[1] + qo[1];
        const midX = (x1 + x2) / 2,
          midY = (y1 + y2) / 2;
        const index = Number(flowImage(line)) - 1;
        return (
          <g
            key={line.id}
            data-flow-line={line.id}
            onClick={onSelect ? () => onSelect(line.id) : undefined}
          >
            <title>{[a.Name, a.NameExt, flowObjectKinds[index]].filter(Boolean).join(' — ')}</title>
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth="14" />
            <line
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke={selected === line.id ? '#0753ad' : '#182c47'}
              strokeWidth={selected === line.id ? 3 : 1.4}
              markerStart={a.ShowArrow1 === 'true' ? `url(#${marker})` : undefined}
              markerEnd={a.ShowArrow2 === 'true' ? `url(#${marker})` : undefined}
            />
            {index >= 0 && (
              <g transform={`translate(${midX}, ${midY})`}>
                <ObjectSymbol index={index} />
              </g>
            )}
            <text
              x={midX}
              y={midY - 11}
              textAnchor="middle"
              fill="#182c47"
              fontSize="13"
              paintOrder="stroke"
              stroke="white"
              strokeWidth="3"
            >
              {[a.Name, a.NameExt].filter(Boolean).join(' ')}
            </text>
          </g>
        );
      })}
      {view.nodes.map((node) => {
        const shape = geometry(node);
        if (!shape || flow.diagnostics.has(node.id)) return null;
        const { point, box, kind } = shape;
        const text = businessFlowNodeText(node, flow.owners.get(node.id));
        return (
          <g
            key={node.id}
            data-flow-node={node.id}
            transform={`translate(${point.join(' ')})`}
            style={{ touchAction: onMove ? 'none' : undefined }}
            onPointerDown={
              onMove
                ? (event) =>
                    drag(
                      event,
                      (delta) => onMove(node, delta),
                      () => onSelect?.(node.id),
                    )
                : undefined
            }
          >
            <title>{[text.name, text.event, text.description].filter(Boolean).join('\n')}</title>
            <g
              transform={`translate(${box.x} ${box.y}) scale(${box.width / 44} ${box.height / 34})`}
              stroke={selected === node.id ? '#0753ad' : '#314b68'}
              strokeWidth={selected === node.id ? 2 : 1.4}
              fill="#eff5fb"
              strokeLinejoin="round"
            >
              {symbols[kind]}
            </g>
            <text
              x={box.x + box.width / 2}
              y={box.y + box.height + 14}
              textAnchor="middle"
              fill="#182c47"
              fontSize="13"
              paintOrder="stroke"
              stroke="white"
              strokeWidth="3"
            >
              {text.name}
            </text>
            {text.event && (
              <text
                x={node.attributes.EventPos === 'R' ? box.x + box.width : box.x}
                y={box.y - 6}
                textAnchor={node.attributes.EventPos === 'R' ? 'end' : 'start'}
                fill="#182c47"
                fontSize="11"
                paintOrder="stroke"
                stroke="white"
                strokeWidth="3"
              >
                {text.event.replaceAll('\n', ' ')}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
