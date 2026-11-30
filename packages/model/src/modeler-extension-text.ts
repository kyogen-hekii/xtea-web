import { z } from 'zod';
import type { ModelDocument } from './application';
import type { XmlNode } from './legacy';
import {
  isNativeXmlText,
  nativeDefinitionDescriptors,
  nativeDefinitionsOf,
} from './native-definitions';

const proseAttribute = (name: string) =>
  /^(?:(?:[A-Za-z]+)?(?:Description|Descriptions|Remarks|Label|Summary)|Text)$/.test(name);
const projected = new Set<string>([
  'System',
  ...Object.values(nativeDefinitionDescriptors).map((spec) => spec.path),
  'System/DataType',
  'System/Terms',
  'System/MaintenanceLog',
  'System/Subsystem',
  'System/Subsystem/SubsystemTable',
  'System/Subsystem/SubsystemTable/Instance',
  'System/Subsystem/SubsystemRelationship',
  'System/Table',
  'System/Table/TableField',
  'System/Table/TableKey',
  'System/Table/TableKey/TableKeyField',
  'System/Table/Refer',
  'System/Relationship',
  'System/Function',
  'System/Menu',
  'System/Menu/Option',
  'System/Function/Script',
  'System/Table/Script',
  'System/Script',
]);
const descriptors = new Map(
  Object.values(nativeDefinitionDescriptors).map((spec) => [
    spec.path,
    new Set<string>(spec.attributes),
  ]),
);
// System descriptions are canonical; other explicitly prose-like root attributes are not.
const rootProse = new Set(['Descriptions']);

export const modelerExtensionTextSchema = z
  .array(
    z
      .object({
        sourceId: z.string().min(1).max(256),
        slot: z.union([
          z
            .string()
            .regex(/^@[A-Za-z]+$/)
            .refine((name) => proseAttribute(name.slice(1))),
          z.string().regex(/^text(?::\d+)?$/),
        ]),
        text: z.string().max(2_000_000).refine(isNativeXmlText),
      })
      .strict(),
  )
  .max(20_000)
  .superRefine((entries, ctx) => {
    const keys = new Set<string>();
    for (const [index, entry] of entries.entries()) {
      const key = identity(entry.sourceId, entry.slot);
      if (keys.has(key))
        ctx.addIssue({ code: 'custom', path: [index], message: 'Duplicate native extension text' });
      keys.add(key);
    }
  });

const identity = (sourceId: string, slot: string) => JSON.stringify([sourceId, slot]);
function sourceSlots(root: XmlNode, skip?: (node: XmlNode, path: string) => boolean) {
  const seen = new Set<string>();
  const slots = new Map<
    string,
    { node: XmlNode; slot: string; text: string; set: (text: string) => void }
  >();
  function walk(node: XmlNode, path: string, depth: number) {
    if (depth > 64 || seen.has(node.id)) throw new Error('Invalid or ambiguous native source tree');
    seen.add(node.id);
    if (skip?.(node, path)) return;
    const descriptor = path === 'System' ? rootProse : descriptors.get(path);
    if (!projected.has(path) || descriptor) {
      const add = (slot: string, text: string, set: (text: string) => void) =>
        slots.set(identity(node.id, slot), { node, slot, text, set });
      for (const attribute of Object.keys(node.attributes))
        if (proseAttribute(attribute) && !descriptor?.has(attribute))
          add(`@${attribute}`, node.attributes[attribute]!, (text) => {
            node.attributes[attribute] = text;
          });
      if (node.content) {
        node.content.forEach((part, i) => {
          if (typeof part === 'string' && part.trim())
            add(`text:${i}`, part, (text) => {
              node.content![i] = text;
              node.text = node
                .content!.filter((item): item is string => typeof item === 'string')
                .join('');
            });
        });
      } else if (!node.children.length && node.text.trim())
        add('text', node.text, (text) => {
          node.text = text;
        });
    }
    for (const child of node.children) walk(child, `${path}/${child.name}`, depth + 1);
  }
  walk(root, root.name, 0);
  return slots;
}

/** Extensions get stable source addresses and a sparse canonical overlay, never raw XML writes. */
export function modelerExtensionText(document: ModelDocument) {
  if (document.kind !== 'design' || !document.sourceTree) return [];
  const indexed = new Map(
    (document.modelerExtensionText ?? []).map((entry) => [
      identity(entry.sourceId, entry.slot),
      entry.text,
    ]),
  );
  const active = new Set(nativeDefinitionsOf(document).entries.map((entry) => entry.sourceId));
  const owners: Record<string, readonly { id: string; sourceNodeId?: string }[]> = {
    'System/Table': document.tables,
    'System/Function': document.functions,
    'System/Subsystem': document.groups,
    'System/Relationship': document.relationships,
  };
  return [
    ...sourceSlots(JSON.parse(document.sourceTree) as XmlNode, (node, path) => {
      if (descriptors.has(path)) return !active.has(node.id);
      const known = owners[path];
      return (
        !!known &&
        !known.some((entry) =>
          entry.sourceNodeId ? entry.sourceNodeId === node.id : entry.id === node.attributes.ID,
        )
      );
    }),
  ].map(([key, { node, slot, text }]) => ({
    sourceId: node.id,
    label: node.path || node.name,
    slot,
    text: indexed.get(key) ?? text,
  }));
}

/** Export operates on an output clone; immutable provenance remains the authority for slots. */
export function overlayModelerExtensionText(document: ModelDocument, root: XmlNode) {
  if (!document.modelerExtensionText?.length) return;
  const slots = sourceSlots(root);
  for (const entry of document.modelerExtensionText) {
    const target = slots.get(identity(entry.sourceId, entry.slot));
    if (!target) throw new Error('Missing or unsupported native extension text address');
    target.set(entry.text);
  }
}
