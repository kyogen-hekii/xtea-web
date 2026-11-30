import { decodeLegacyEol, encodeLegacyEol, type ModelScript, type XmlNode } from '@xtea/model';

/** Text, when present, is authoritative even if empty. Some exchange files
 * carry the body in text/CDATA instead. The old Driver reads the attribute. */
export function nativeScriptText(node: XmlNode) {
  return decodeLegacyEol(node.attributes.Text ?? node.text);
}

export function writeNativeScriptText(node: XmlNode, script: ModelScript) {
  if (
    !Object.hasOwn(node.attributes, 'Text') ||
    decodeLegacyEol(node.attributes.Text!) !== script.text
  ) {
    // Do not erase mixed content (including unknown child elements) to replace a
    // script. An explicit Text attribute overrides a legacy inline body.
    node.attributes.Text = encodeLegacyEol(script.text);
  }
}

/** Remarks were stored encoded in earlier Web revisions; only treat an exact
 * snapshot match as the old representation. New literal token edits cannot round-trip. */
export function writeNativeRemarks(node: XmlNode, original: string | undefined, value: string) {
  if (original !== undefined && (original === value || decodeLegacyEol(original) === value)) {
    node.attributes.Remarks = original;
  } else if (value.includes('#EOL#')) {
    throw new Error(`${node.name}@Remarks: literal #EOL# cannot be represented in native XML`);
  } else if (value || original !== undefined) {
    node.attributes.Remarks = encodeLegacyEol(value);
  } else {
    delete node.attributes.Remarks;
  }
}

/** Ordered collections use lexical Order and physical order as the tie-breaker.
 * Keep stable physical slots and native spellings for attribute-only edits. On
 * additions/removals/reorder, normalize the collection to the new semantic order. */
export function nativeRuntimeOrder(original: XmlNode[], desired: XmlNode[]) {
  const order = (node: XmlNode) => node.attributes.Order ?? '';
  const sorted = [...original].sort((a, b) =>
    order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0,
  );
  const sameOrder =
    sorted.length === desired.length && sorted.every((node, i) => node.id === desired[i]!.id);
  if (sameOrder) {
    const byId = new Map(desired.map((node) => [node.id, node]));
    // Missing or malformed Order must still be repaired for the legacy reader,
    // as before. Don't partially rewrite the list (which could change sort order).
    if (
      original.every(
        (node) =>
          /^[+-]?\d+$/.test(order(node)) &&
          Number(order(node)) >= -2147483648 &&
          Number(order(node)) <= 2147483647,
      )
    )
      return original.map((node) => {
        const updated = byId.get(node.id)!;
        updated.attributes.Order = node.attributes.Order!;
        return updated;
      });
  }
  desired.forEach((node, i) => {
    node.attributes.Order = String(i).padStart(4, '0');
  });
  return desired;
}
