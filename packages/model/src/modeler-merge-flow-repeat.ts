import { flowPair } from './modeler-business-flow';
import type { NativeDefinition } from './native-definitions';

/** Only a complete, still-equivalent most recent merge block counts. A local
 * edit, reorder, or different topology must never be mistaken for the donor. */
export function repeatsFlowBlock(local: NativeDefinition[], incoming: NativeDefinition[]): boolean {
  if (!incoming.length || incoming.length > local.length) return false;
  const suffix = local.slice(-incoming.length);
  const batch = suffix[0]?.flowMergeBatch;
  if (
    !batch ||
    batch.id !== suffix[0]?.id ||
    batch.size !== suffix.length ||
    suffix.some(
      (entry) =>
        entry.flowMergeBatch?.id !== batch.id ||
        entry.flowMergeBatch.size !== batch.size ||
        entry.sourceId ||
        entry.templateSourceId,
    )
  )
    return false;
  function signature(entries: NativeDefinition[]) {
    const ids = new Map(
      entries.flatMap((entry, index) =>
        entry.kind === 'DataflowNode' ? [[entry.attributes.ID, index] as const] : [],
      ),
    );
    const first = entries.find((entry) => entry.kind === 'DataflowNode');
    const origin = first && flowPair(first.attributes.Position);
    if (!origin) return;
    const parts = entries.map((entry) => {
      const { ID: _id, ...attributes } = entry.attributes as Record<string, unknown>;
      if (entry.kind === 'DataflowNode') {
        const position = flowPair(entry.attributes.Position);
        if (!position) return null;
        attributes.Position = [position[0] - origin[0], position[1]];
      } else if (entry.kind === 'DataflowLine') {
        const from = ids.get(entry.attributes.NodeID1);
        const to = ids.get(entry.attributes.NodeID2);
        if (from === undefined || to === undefined) return null;
        attributes.NodeID1 = from;
        attributes.NodeID2 = to;
      } else return null;
      return [
        entry.kind,
        Object.entries(attributes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ];
    });
    if (parts.includes(null)) return;
    return JSON.stringify(parts);
  }
  const existing = signature(suffix);
  return !!existing && existing === signature(incoming);
}
