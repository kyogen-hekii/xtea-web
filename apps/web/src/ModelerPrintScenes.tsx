import { useEffect, useState } from 'react';
import { getSmoothStepPath, Position } from '@xyflow/react';
import { RelationTerminalGlyph } from './ModelerRelationEdge';
import {
  decodeLegacyEol,
  effectiveDiagramTerminals,
  modelRelationIdentity,
  modelRelationTerminals,
  type RelationTerminal,
  primaryKey,
  relationLabel,
  relationshipExistenceLabel,
  renderedDiagramWidth,
  diagramRelation,
  erSlideLayout,
  tableFieldProperties,
  procedureIOName,
  type ModelDocument,
  type ProcedureIO,
} from '@xtea/model';
import { ModelerPrintPreview, type ModelerPrintScene } from './ModelerPrintPreview';
import { printBounds, type PrintBounds } from './modeler-print-layout';
import { rasterURL, type ModelerRaster } from './ModelerIOPresentation';
import { errorMessage } from './api';
import { ioMockup } from './modeler-io-mockup';

const pointSize = (value: string, size = 14) => Array.from(value).length * size;
const font = 'sans-serif';
const middle = (box: PrintBounds) => [box.x + box.width / 2, box.y + box.height / 2] as const;
const endpoint = (box: PrintBounds, toward: readonly [number, number], index = -1) => {
  if (index >= 23) return [box.x + ((index - 23) / 17) * box.width, box.y] as const;
  if (index >= 18) return [box.x, box.y + ((22 - index) / 5) * box.height] as const;
  if (index >= 0) return [box.x + ((17 - index) / 17) * box.width, box.y + box.height] as const;
  const [x, y] = middle(box),
    dx = toward[0] - x,
    dy = toward[1] - y;
  const step = Math.max(Math.abs(dx) / (box.width / 2), Math.abs(dy) / (box.height / 2));
  return step ? ([x + dx / step, y + dy / step] as const) : ([x, box.y] as const);
};

type Connection = {
  key: string;
  a: readonly [number, number];
  b: readonly [number, number];
  labels: string[];
  terminals?: [RelationTerminal, RelationTerminal];
  sides?: [Position, Position];
  loop?: boolean;
};
const side = (index: number) =>
  index >= 23 ? Position.Top : index >= 18 ? Position.Left : Position.Bottom;
function boxSide(box: PrintBounds, point: readonly [number, number]) {
  if (Math.abs(point[0] - box.x) < 0.01) return Position.Left;
  if (Math.abs(point[0] - box.x - box.width) < 0.01) return Position.Right;
  return Math.abs(point[1] - box.y) < 0.01 ? Position.Top : Position.Bottom;
}
function connectionRoute(c: Connection) {
  const [x, y] = c.a,
    [u, v] = c.b;
  if (c.sides)
    return getSmoothStepPath({
      sourceX: x,
      sourceY: y,
      targetX: u,
      targetY: v,
      sourcePosition: c.sides[0],
      targetPosition: c.sides[1],
      offset: 24,
      borderRadius: 5,
    });
  const above = Math.min(y, v) - 42;
  return c.loop
    ? ([`M${x},${y} V${above} H${u + 20} V${v} H${u}`, (x + u) / 2, above] as const)
    : ([`M${x},${y} L${u},${v}`, (x + u) / 2, (y + v) / 2] as const);
}
function Connections({ entries }: { entries: Connection[] }) {
  return entries.map((entry) => {
    const { key, a, b, labels, terminals, sides } = entry;
    const [path, labelX, labelY] = connectionRoute(entry);
    return (
      <g key={key} style={{ color: '#285e5a' }}>
        <path fill="none" stroke="currentColor" strokeWidth="1.5" d={path} />
        {terminals &&
          sides &&
          [a, b].map(([x, y], index) => (
            <RelationTerminalGlyph
              key={index}
              x={x}
              y={y}
              terminal={terminals[index]!}
              position={sides[index]!}
              side={index ? 'target' : 'source'}
              label={labels[0] ?? ''}
            />
          ))}
        {labels.map((text, i) => (
          <text
            key={i}
            x={labelX}
            y={labelY - 5 - (labels.length - 1 - i) * 16}
            textAnchor="middle"
            fontFamily={font}
            fontSize="13"
            stroke="white"
            strokeWidth="4"
            paintOrder="stroke"
            fill="#143c39"
          >
            {text}
          </text>
        ))}
      </g>
    );
  });
}
function connectionBounds(c: Connection): PrintBounds {
  const width = c.labels.reduce((n, s) => Math.max(n, pointSize(s, 14)), 0);
  const [, x, y] = connectionRoute(c);
  const padding = c.sides ? 35 : 0;
  const left = Math.min(x - width / 2, c.a[0], c.b[0]) - padding;
  const top = Math.min(y - c.labels.length * 16 - 5, c.a[1], c.b[1]) - padding;
  return {
    x: left,
    y: top,
    width: Math.max(x + width / 2, c.a[0], c.b[0] + (c.loop ? 20 : 0)) + padding - left,
    height: Math.max(y, c.a[1], c.b[1]) + padding - top,
  };
}

export function erPrintScene(
  document: ModelDocument,
  group: string,
  slide?: number,
): ModelerPrintScene {
  const diagram = document.diagrams.find((e) => e.id === group);
  const layout =
    slide !== undefined && diagram ? erSlideLayout(document, diagram, slide) : undefined;
  const placements = new Map(diagram?.nodes.map((node) => [node.table, node]));
  const boxes = document.tables
    .filter((t) => !group || (diagram ? placements.get(t.id)?.visible : t.group === group))
    .map((table) => {
      const placement = placements.get(table.id),
        name = table.name || table.id,
        code = table.code || table.id;
      const keys = new Set(primaryKey(table));
      const fields = table.fields
        .filter((f) => tableFieldProperties(table, f).showOnModel)
        .map((f) => (keys.has(f.id) ? '◆ ' : '   ') + (f.name || f.id));
      const labels = [name, code, ...fields];
      const note =
        !layout && placement?.attributes.ShowInstance === 'true' && placement.instance
          ? decodeLegacyEol(placement.instance).replace(/\n$/, '').split(/\r?\n/)
          : [];
      const width = Math.max(
        180,
        placement ? (renderedDiagramWidth(placement.attributes) ?? 180) : 180,
        ...labels.map((s) => pointSize(s) + 24),
        ...note.map((line) => pointSize(line) + 24),
      );
      const { x, y } = placement ?? table.position;
      return {
        table,
        labels,
        note,
        x,
        y: layout?.get(table.id)?.y ?? y,
        width,
        height: 20 + labels.length * 20,
      };
    });
  const byId = new Map(boxes.map((e) => [e.table.id, e]));
  if (byId.size !== boxes.length) throw new Error('テーブルIDの重複により関連を印刷できません。');
  const connections: Connection[] = [];
  if (document.kind === 'design')
    for (const e of document.relationships) {
      const source = byId.get(e.from),
        target = byId.get(e.to);
      if (
        !source ||
        !target ||
        (diagram && !(diagramRelation(diagram, e.id)?.visible ?? !diagram.nativeRelationsExplicit))
      )
        continue;
      const indices = diagram && effectiveDiagramTerminals(diagram, e.id, e.from, e.to);
      const a = endpoint(source, middle(target), indices?.sourceIndex ?? -1);
      const b = endpoint(target, middle(source), indices?.targetIndex ?? -1);
      const { source: left, target: right } = modelRelationTerminals(document, e);
      connections.push({
        key: modelRelationIdentity(e),
        a,
        b,
        sides: indices
          ? [side(indices.sourceIndex), side(indices.targetIndex)]
          : [boxSide(source, a), boxSide(target, b)],
        terminals: [left, right],
        labels: [`${relationLabel(e.type)} — ${relationshipExistenceLabel(document, e)}`],
        loop: source === target,
      });
    }
  else
    for (const box of boxes)
      for (const reference of box.table.references) {
        const target = byId.get(reference.target);
        if (target)
          connections.push({
            key: `${box.table.id}:${reference.id}`,
            a: endpoint(target, middle(box)),
            b: endpoint(box, middle(target)),
            labels: [reference.enforce ? '参照・削除制約' : '参照'],
            loop: box === target,
          });
      }
  return {
    title: `${document.name} — ${diagram?.name || document.groups.find((e) => e.id === group)?.name || '関連図'}`,
    bounds: printBounds([
      ...boxes.map((box) => ({
        ...box,
        height:
          box.height +
          (box.note.length
            ? box.note.length * 20 + 8
            : (layout?.get(box.table.id)?.sampleHeight ?? 0)),
      })),
      ...connections.map(connectionBounds),
    ]),
    drawing: (
      <>
        <g fontFamily={font} fontSize="14">
          {boxes.map((box) => (
            <g key={box.table.id}>
              <rect
                x={box.x}
                y={box.y}
                width={box.width}
                height={box.height}
                fill="white"
                stroke="#285e5a"
                rx="4"
              />
              <rect
                x={box.x + 1}
                y={box.y + 1}
                width={box.width - 2}
                height={46}
                fill="#e0f0ee"
                rx="4"
              />
              {box.labels.map((s, i) => (
                <text
                  key={i}
                  x={box.x + 10}
                  y={box.y + 21 + i * 20}
                  fontWeight={i === 0 ? 700 : 400}
                  xmlSpace="preserve"
                >
                  {s}
                </text>
              ))}
              {!!box.note.length && (
                <g aria-label="ERインスタンス注記">
                  <rect
                    x={box.x}
                    y={box.y + box.height}
                    width={box.width}
                    height={box.note.length * 20 + 8}
                    fill="#f3f8f7"
                    stroke="#285e5a"
                  />
                  {box.note.map((line, index) => (
                    <text
                      key={index}
                      x={box.x + 8}
                      y={box.y + box.height + 18 + index * 20}
                      xmlSpace="preserve"
                    >
                      {line}
                    </text>
                  ))}
                </g>
              )}
              {!!layout?.get(box.table.id)?.sampleHeight && (
                <foreignObject
                  x={box.x}
                  y={box.y + box.height}
                  width={box.width}
                  height={layout.get(box.table.id)!.sampleHeight}
                >
                  <pre
                    aria-label={`${box.table.name || box.table.id} のスライド例データ`}
                    style={{
                      boxSizing: 'border-box',
                      overflow: 'auto',
                      margin: 0,
                      height: '100%',
                      background: '#f3f8f7',
                      color: '#143c39',
                      padding: '4px 8px',
                      lineHeight: '20px',
                    }}
                  >
                    {layout.get(box.table.id)?.text}
                  </pre>
                </foreignObject>
              )}
            </g>
          ))}
        </g>
        <Connections entries={connections} />
      </>
    ),
  };
}

function pair(value: string | undefined, label: string): [number, number] {
  if (!value || !/^\s*-?\d+\s*,\s*-?\d+\s*$/.test(value))
    throw new Error(`${label} の座標または寸法が不正です。`);
  return value.split(',').map(Number) as [number, number];
}
export function ModelerIOPrint({
  document,
  io,
  image,
}: {
  document: ModelDocument;
  io: ProcedureIO;
  image: ModelerRaster | null;
}) {
  const [shown, show] = useState(false);
  const [raster, setRaster] = useState<{ url: string; width: number; height: number }>();
  const [failure, setFailure] = useState('');
  const url = image ? rasterURL(image) : '';
  useEffect(() => {
    if (!url || !shown) return;
    let active = true;
    const resource = new Image();
    resource.src = url;
    void resource.decode().then(
      () => {
        if (active)
          setRaster({ url, width: resource.naturalWidth, height: resource.naturalHeight });
      },
      () => {
        if (active) setFailure('印刷画像を読み込めません。');
      },
    );
    return () => {
      active = false;
    };
  }, [url, shown]);
  const title = procedureIOName(io);
  let scene: ModelerPrintScene | undefined;
  let error = failure;
  try {
    if (shown && !url) scene = mockupScene(document, io, title);
    else if (shown && raster && raster.url === url) {
      const bounds = { x: 0, y: 0, width: raster.width, height: raster.height };
      scene = { title, bounds, drawing: <image href={url} {...bounds} /> };
    }
  } catch (cause) {
    error = errorMessage(cause);
  }
  return (
    <>
      <button
        className="button secondary"
        onClick={() => {
          setFailure('');
          show(true);
        }}
      >
        {io.kind === 'IOSpool' ? '帳票の印刷' : 'パネルの印刷'}
      </button>
      {shown &&
        (scene ? (
          <ModelerPrintPreview scene={scene} onClose={() => show(false)} />
        ) : (
          <div>
            {error ? <p role="alert">{error}</p> : <p role="status">印刷画像を準備中…</p>}
            <button className="button secondary" onClick={() => show(false)}>
              印刷をキャンセル
            </button>
          </div>
        ))}
    </>
  );
}

export function mockupScene(
  document: ModelDocument,
  io: ProcedureIO,
  title: string,
): ModelerPrintScene {
  if (io.kind !== 'IOPanel' && io.kind !== 'IOSpool') throw new Error('印刷対象の形式が不正です。');
  const a = io.attributes;
  const { lines, background, foreground, inkPanel } = ioMockup(document, io, true);
  if (!lines.some((row) => row.length)) throw new Error('印刷する画像・レイアウトがありません。');
  const [cols, rows] = a.Size ? pair(a.Size, '入出力') : [0, 0];
  if (cols < 0 || rows < 0) throw new Error('入出力の寸法が不正です。');
  const size = a.FontSize ? Number(a.FontSize) : 16;
  if (!Number.isFinite(size) || size < 6 || size > 72)
    throw new Error('未対応の入出力フォントサイズです。');
  const cellW = size * 0.6,
    cellH = size * 1.4;
  let maximum = 0;
  const displayed = lines.map((runs) => {
    let column = 0;
    return runs.map((run) => {
      const start = column;
      const value = Array.from(run.value, (char) => {
        if (char === '\t') {
          const spaces = 8 - (column % 8);
          column += spaces;
          return ' '.repeat(spaces);
        }
        column += /\p{Mark}/u.test(char) ? 0 : char.charCodeAt(0) > 127 ? 2 : 1;
        return char;
      }).join('');
      maximum = Math.max(maximum, column);
      return { ...run, value, x: 12 + start * cellW, width: (column - start) * cellW };
    });
  });
  const width = Math.max(cols, maximum) * cellW + 24;
  const height = Math.max(rows, lines.length) * cellH + 24;
  return {
    title,
    bounds: { x: 0, y: 0, width, height },
    drawing: (
      <>
        <rect x="1" y="1" width={width - 2} height={height - 2} fill={background} stroke="black" />
        <g fontFamily="monospace" fontSize={size}>
          {displayed.map((runs, i) => (
            <g key={i}>
              {runs.map(({ value, style, x, width }, j) => (
                <g key={j}>
                  {style.background && (
                    <rect
                      x={x}
                      y={12 + i * cellH}
                      width={width}
                      height={cellH}
                      fill={style.background}
                    />
                  )}
                  <text
                    x={x}
                    y={12 + size + i * cellH}
                    xmlSpace="preserve"
                    textLength={width || undefined}
                    lengthAdjust="spacingAndGlyphs"
                    textDecoration={style.underline ? 'underline' : undefined}
                    fill={inkPanel ? foreground : (style.foreground ?? foreground)}
                  >
                    {value}
                  </text>
                </g>
              ))}
            </g>
          ))}
        </g>
      </>
    ),
  };
}
