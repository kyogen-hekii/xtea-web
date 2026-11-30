import { SaxesParser } from 'saxes';
import type { XmlNode } from '@xtea/model';

export class LegacyImportError extends Error {}
/** Typed quota provenance; import callers still receive the same base error/message. */
export class LegacyXmlLimitError extends LegacyImportError {
  constructor(public readonly limit: 'nodes' | 'depth') {
    super('XMLの要素数または階層が上限を超えています。');
  }
}

export function decodeXml(bytes: Uint8Array): { text: string; encoding: string } {
  let encoding = 'utf-8';
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0))
    encoding = 'utf-16le';
  else if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 0x3c))
    encoding = 'utf-16be';
  else {
    const header = Buffer.from(bytes.subarray(0, 200)).toString('latin1');
    const declared = /^\s*(?:ï»¿)?<\?xml\s[^?]*encoding\s*=\s*["']([^"']+)["']/i
      .exec(header)?.[1]
      ?.toLowerCase();
    if (declared) {
      const labels: Record<string, string> = {
        'utf-8': 'utf-8',
        utf8: 'utf-8',
        shift_jis: 'shift_jis',
        'shift-jis': 'shift_jis',
        'windows-31j': 'shift_jis',
        cp932: 'shift_jis',
      };
      if (!Object.hasOwn(labels, declared))
        throw new LegacyImportError(
          '対応していない文字コードです。UTF-8で保存して取り込んでください。',
        );
      encoding = labels[declared]!;
    }
  }
  try {
    return { text: new TextDecoder(encoding, { fatal: true }).decode(bytes), encoding };
  } catch {
    throw new LegacyImportError('文字コードを読み取れません。UTF-8で保存して取り込んでください。');
  }
}

export function createXmlParser() {
  return new SaxesParser({ xmlns: false });
}

export function parseXml(text: string, expectedRoot: string | null = 'System'): XmlNode {
  const parser = createXmlParser();
  const stack: XmlNode[] = [];
  const siblingCounts = new Map<string, Map<string, number>>();
  let root: XmlNode | undefined;
  let nodes = 0;
  parser.on('doctype', () => {
    throw new LegacyImportError('DOCTYPEを含むXMLには対応していません。');
  });
  parser.on('opentag', (tag) => {
    if (++nodes > 100_000) throw new LegacyXmlLimitError('nodes');
    if (stack.length >= 64) throw new LegacyXmlLimitError('depth');
    const parent = stack.at(-1);
    const counts = siblingCounts.get(parent?.id ?? '') ?? new Map<string, number>();
    siblingCounts.set(parent?.id ?? '', counts);
    const index = (counts.get(tag.name) ?? 0) + 1;
    counts.set(tag.name, index);
    const node: XmlNode = {
      id: 'n' + nodes,
      name: tag.name,
      path: (parent?.path ?? '') + '/' + tag.name + '[' + index + ']',
      attributes: { ...tag.attributes },
      text: '',
      children: [],
      content: [],
    };
    if (parent) {
      parent.children.push(node);
      parent.content!.push({ nodeId: node.id });
    } else root = node;
    stack.push(node);
  });
  const textHandler = (value: string) => {
    const node = stack.at(-1);
    if (node) {
      node.text += value;
      const last = node.content!.at(-1);
      if (typeof last === 'string') node.content![node.content!.length - 1] = last + value;
      else node.content!.push(value);
    }
  };
  parser.on('text', textHandler);
  parser.on('cdata', textHandler);
  parser.on('comment', (comment) => stack.at(-1)?.content?.push({ comment }));
  parser.on('processinginstruction', (instruction) => stack.at(-1)?.content?.push({ instruction }));
  parser.on('closetag', () => {
    stack.pop();
  });
  try {
    parser.write(text).close();
  } catch (error) {
    if (error instanceof LegacyImportError) throw error;
    // Parser messages can contain source text; keep the error location without echoing data.
    throw new LegacyImportError(
      'XMLの形式が正しくありません（' + parser.line + '行 ' + parser.column + '列付近）。',
    );
  }
  if (!root || (expectedRoot !== null && root.name !== expectedRoot))
    throw new LegacyImportError(
      expectedRoot === 'System'
        ? 'X-TEAのSystem要素が見つかりません。'
        : 'XMLのルート要素が見つかりません。',
    );
  return root;
}
