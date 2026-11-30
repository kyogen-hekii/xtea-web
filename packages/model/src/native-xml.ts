import type { XmlNode } from './legacy';
import { isNativeXmlText } from './native-definitions';

// XML 1.0 NameStartChar / NameChar, including unknown Unicode extension names.
const xmlName =
  // eslint-disable-next-line no-misleading-character-class -- XML NameChar permits combining code points independently.
  /^[:A-Z_a-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}][:A-Z_a-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}\-.0-9\u00B7\u0300-\u036F\u203F-\u2040]*$/u;
export function isNativeXmlName(name: string): boolean {
  return xmlName.test(name);
}
/** Shared by native serialization and draft transactions: reject before either writes data. */
export function assertNativeXmlTree(root: XmlNode): void {
  const text = (value: unknown): value is string =>
    typeof value === 'string' && isNativeXmlText(value);
  const assertMisc = (part: unknown) => {
    if (!part || typeof part !== 'object' || Array.isArray(part) || Object.keys(part).length !== 1)
      throw new Error('Invalid native XML misc node');
    if ('comment' in part) {
      if (!text(part.comment) || part.comment.includes('--') || part.comment.endsWith('-'))
        throw new Error('Invalid XML comment');
    } else {
      const instruction = 'instruction' in part ? part.instruction : undefined;
      if (
        !instruction ||
        typeof instruction !== 'object' ||
        !('target' in instruction) ||
        !text(instruction.target) ||
        !isNativeXmlName(instruction.target) ||
        instruction.target.toLowerCase() === 'xml' ||
        !('body' in instruction) ||
        !text(instruction.body) ||
        instruction.body.includes('?>')
      )
        throw new Error('Invalid XML instruction');
    }
  };
  const seen = new Set<string>();
  const visit = (node: XmlNode) => {
    if (
      !node ||
      typeof node !== 'object' ||
      typeof node.id !== 'string' ||
      !node.id ||
      typeof node.name !== 'string' ||
      !node.attributes ||
      typeof node.attributes !== 'object' ||
      Array.isArray(node.attributes) ||
      !Array.isArray(node.children)
    )
      throw new Error('Invalid native XML node');
    if (seen.has(node.id)) throw new Error('Duplicate native XML node identity');
    seen.add(node.id);
    if (
      !isNativeXmlName(node.name) ||
      Object.keys(node.attributes).some((key) => !isNativeXmlName(key))
    )
      throw new Error('Invalid native XML name');
    if (!text(node.text) || Object.values(node.attributes).some((value) => !text(value)))
      throw new Error('Invalid native XML text');
    if (node.content !== undefined) {
      if (!Array.isArray(node.content)) throw new Error('Invalid native mixed content');
      const unlinked = new Set(node.children.map((child) => child?.id));
      if (unlinked.size !== node.children.length)
        throw new Error('Invalid native mixed-content reference');
      for (const part of node.content) {
        if (typeof part === 'string') {
          if (!text(part)) throw new Error('Invalid native XML text');
        } else if (
          !part ||
          typeof part !== 'object' ||
          Array.isArray(part) ||
          Object.keys(part).length !== 1
        )
          throw new Error('Invalid native mixed content');
        else if ('nodeId' in part) {
          if (typeof part.nodeId !== 'string' || !unlinked.delete(part.nodeId))
            throw new Error('Invalid native mixed-content reference');
        } else if ('cdata' in part) {
          if (!text(part.cdata) || part.cdata.includes(']]>') || part.cdata.includes('\r'))
            throw new Error('Invalid XML CDATA');
        } else assertMisc(part);
      }
      // With content present the serializer visits links, not children: every child
      // must occur exactly once or unknown extensions could be lost/duplicated.
      if (unlinked.size) throw new Error('Invalid native mixed-content reference');
    }
    for (const outside of [node.beforeRoot, node.afterRoot])
      if (outside !== undefined) {
        if (node !== root || !Array.isArray(outside))
          throw new Error('Invalid document XML misc nodes');
        outside.forEach(assertMisc);
      }
    for (const child of node.children) visit(child);
  };
  visit(root);
}
