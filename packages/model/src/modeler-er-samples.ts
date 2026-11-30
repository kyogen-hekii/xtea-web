import { z } from 'zod';
import type { ModelDocument } from './application';
import type { XmlNode } from './legacy';
import { isNativeXmlText } from './native-definitions';
import { decodeLegacyEol, encodeLegacyEol } from './system-content';

// Raw native values are retained even if they cannot be played. Editing is the validation boundary.
export const erSampleSchema = z
  .object({
    sourceId: z.string().optional(),
    sortKey: z.string().max(2_000_000).optional(),
    text: z.string().max(2_000_000).optional(),
  })
  .strict();
type Sample = z.infer<typeof erSampleSchema>;
type Diagram = ModelDocument['diagrams'][number];
type Box = Diagram['nodes'][number];

export function projectERSamples(box: XmlNode): Sample[] {
  return box.children
    .filter((node) => node.name === 'Instance')
    .map((node) => ({
      sourceId: node.id,
      sortKey: node.attributes.SortKey,
      text: node.attributes.Text,
    }));
}

/** Read old persisted projections without altering the source tree or falling back by position. */
export function erSampleBoxes(document: ModelDocument, diagram: Diagram): Box[] {
  if (!document.sourceTree || diagram.nodes.every((node) => node.samples !== undefined))
    return diagram.nodes;
  const root = JSON.parse(document.sourceTree) as XmlNode;
  const group = document.groups.find((item) => item.id === diagram.id);
  const owners = root.children.filter(
    (node) =>
      node.name === 'Subsystem' &&
      (group?.sourceNodeId ? node.id === group.sourceNodeId : node.attributes.ID === diagram.id),
  );
  if (owners.length !== 1) return diagram.nodes;
  return diagram.nodes.map((box) => {
    if (box.samples !== undefined || (!box.sourceNodeId && box.attributes.TableID === undefined))
      return box;
    const matches = owners[0]!.children.filter(
      (node) =>
        node.name === 'SubsystemTable' &&
        (box.sourceNodeId
          ? node.id === box.sourceNodeId
          : node.attributes.TableID === (box.attributes.TableID ?? box.table)),
    );
    return matches.length === 1
      ? { ...box, samples: projectERSamples(matches[0]!), sourceNodeId: matches[0]!.id }
      : box;
  });
}

export function sampleRows(box: Box): Sample[] {
  return box.samples?.length
    ? box.samples
    : box.attributes.ShowInstance === 'true' && box.instance
      ? [{ sortKey: '0', text: box.instance }]
      : [];
}

export function sampleFrame(raw: string | undefined): number | undefined {
  if (!raw || !/^\+?\d+$/.test(raw)) return undefined;
  const value = Number(raw);
  return value <= 2_147_483_647 ? value : undefined;
}

export function sampleTimeline(document: ModelDocument, diagram: Diagram) {
  const boxes = erSampleBoxes(document, diagram).filter((box) => box.visible);
  const tracks = new Map<string, Map<number, string>>();
  const problems: string[] = [];
  let last = 0;
  for (const box of boxes) {
    const rows = sampleRows(box);
    if (!rows.length) continue;
    if (
      boxes.filter((item) => item.table === box.table).length !== 1 ||
      document.tables.filter((item) => item.id === box.table).length !== 1
    ) {
      problems.push(`${box.table}: テーブルまたは図のボックスが不明・重複しています。`);
      continue;
    }
    const track = new Map<number, string>();
    for (const row of rows) {
      const frame = sampleFrame(row.sortKey);
      if (frame === undefined || track.has(frame)) {
        problems.push(
          `${box.table}: スライド番号が不正・重複しています (${row.sortKey ?? '空欄'})。`,
        );
        continue;
      }
      last = Math.max(last, frame);
      track.set(frame, decodeLegacyEol(row.text ?? ''));
    }
    tracks.set(box.table, track);
  }
  return { tracks, problems, last };
}

/** Each table carries forward its last sample. An explicit blank sample clears that box. */
export function sampleAt(track: ReadonlyMap<number, string> | undefined, frame: number) {
  let prior = -1;
  let text: string | undefined;
  for (const [step, value] of track ?? []) {
    if (step <= frame && step > prior) {
      prior = step;
      text = value;
    }
  }
  return text;
}

/** A native slide reserves the tallest sample for each box. Every strictly lower
 * original row is pushed down, including boxes in other columns (Modeler.java:36619–36633).
 * Same-row boxes stay aligned. Accumulate by original row, not mutable positions. */
export function erSlideLayout(document: ModelDocument, diagram: Diagram, frame: number) {
  const timeline = sampleTimeline(document, diagram);
  if (timeline.problems.length) throw new Error(timeline.problems.join(' / '));
  const results = new Map<string, { y: number; sampleHeight: number; text: string | undefined }>();
  const boxes = diagram.nodes.filter((box) => box.visible).sort((a, b) => a.y - b.y);
  let offset = 0;
  let pending = 0;
  let row: number | undefined;
  for (const box of boxes) {
    if (
      results.has(box.table) ||
      document.tables.filter((table) => table.id === box.table).length !== 1
    )
      throw new Error(`${box.table}: テーブルまたは図のボックスが不明・重複しています。`);
    if (row !== box.y) {
      offset += pending;
      pending = 0;
      row = box.y;
    }
    const track = timeline.tracks.get(box.table);
    let sampleHeight = 0;
    for (const value of track?.values() ?? [])
      if (value)
        sampleHeight = Math.max(sampleHeight, value.replace(/\n$/, '').split('\n').length * 20 + 8);
    results.set(box.table, {
      y: box.y + offset,
      sampleHeight,
      text: sampleAt(track, frame)?.replace(/\n$/, ''),
    });
    pending += sampleHeight;
  }
  return results;
}

export function editERInstanceDecoration(
  document: ModelDocument,
  diagramId: string,
  tableId: string,
  visible: boolean,
  input: string,
): ModelDocument {
  const diagrams = document.diagrams.filter((item) => item.id === diagramId);
  const diagram = diagrams[0];
  if (
    document.kind !== 'design' ||
    diagrams.length !== 1 ||
    !diagram ||
    diagram.nodes.filter((item) => item.table === tableId).length !== 1 ||
    document.tables.filter((item) => item.id === tableId).length !== 1
  )
    throw new Error('図またはテーブルの参照が不明・重複しています。');
  const text = input.replace(/\r\n?/g, '\n');
  if (text.length > 20000 || !isNativeXmlText(text) || text.includes('#EOL#'))
    throw new Error('インスタンスの文字数・文字種を確認してください（#EOL# は予約語）。');
  const instance = encodeLegacyEol(text);
  return {
    ...document,
    diagrams: document.diagrams.map((item) =>
      item !== diagram
        ? item
        : {
            ...diagram,
            nodes: diagram.nodes.map((node) =>
              node.table !== tableId
                ? node
                : {
                    ...node,
                    instance,
                    attributes: {
                      ...node.attributes,
                      Instance: instance,
                      ShowInstance: String(visible),
                    },
                  },
            ),
          },
    ),
  };
}

export function editERSample(
  document: ModelDocument,
  diagramId: string,
  tableId: string,
  index: number | undefined,
  change: { sortKey: string; text: string } | undefined,
): ModelDocument {
  const diagrams = document.diagrams.filter((item) => item.id === diagramId);
  const diagram = diagrams[0];
  if (
    document.kind !== 'design' ||
    !diagram ||
    diagrams.length !== 1 ||
    document.tables.filter((table) => table.id === tableId).length !== 1 ||
    diagram.nodes.filter((item) => item.table === tableId).length !== 1
  )
    throw new Error('図またはテーブルの参照が不明・重複しています。');
  const boxes = erSampleBoxes(document, diagram);
  const box = boxes.find((item) => item.table === tableId)!;
  const rows = index === undefined ? (box.samples ?? []) : sampleRows(box);
  if (index !== undefined && !rows[index]) throw new Error('スライドが見つかりません。');
  if (index === undefined && !change) throw new Error('スライドを選択してください。');
  const next = [...rows];
  if (change) {
    const frame = sampleFrame(change.sortKey);
    const text = change.text.replace(/\r\n?/g, '\n');
    if (
      frame === undefined ||
      rows.some((row, i) => i !== index && sampleFrame(row.sortKey) === frame)
    )
      throw new Error('重複しない 0 以上のスライド番号を指定してください。');
    if (text.length > 20000 || !isNativeXmlText(text) || text.includes('#EOL#'))
      throw new Error('例データが長すぎるか、XMLで表せない文字・予約語 #EOL# を含んでいます。');
    const row = { ...rows[index ?? -1], sortKey: change.sortKey, text: encodeLegacyEol(text) };
    if (index === undefined) next.push(row);
    else next[index] = row;
  } else if (index !== undefined) next.splice(index, 1);
  // Migrate the active legacy singleton when edited; it must not reappear after deleting the last slide.
  const legacy =
    index !== undefined &&
    !box.samples?.length &&
    box.attributes.ShowInstance === 'true' &&
    box.instance;
  const updated = {
    ...box,
    samples: next,
    ...(legacy ? { instance: '', attributes: { ...box.attributes, ShowInstance: 'false' } } : {}),
  };
  return {
    ...document,
    diagrams: document.diagrams.map((item) =>
      item === diagram
        ? { ...item, nodes: boxes.map((node) => (node === box ? updated : node)) }
        : item,
    ),
  };
}
