import { createXmlParser } from '@xtea/legacy-import';
import { terminalHostError, webLimitRefusal } from './errors';
import {
  canonicalJavaCharset,
  decodeJavaCharset,
  encodeJavaCharset,
  type Charset,
} from './host-java-charset';

// Only values cross the bridge. The document, mutable nodes and lists live in
// the guest and cannot invoke any DOM or I/O facilities on the server.
type XmlNode =
  | {
      kind: 'element';
      name: string;
      namespace: string;
      attributes: Record<string, string>;
      attributeNamespaces: Record<string, string>;
      children: XmlNode[];
    }
  | { kind: 'text' | 'cdata' | 'comment'; value: string }
  | { kind: 'pi'; name: string; value: string };

export function parseSessionXml(data: unknown, encoding: unknown = 'UTF-8') {
  if (typeof data !== 'string' || typeof encoding !== 'string') return null;
  if (data.length > 256 * 1024) throw webLimitRefusal('XML文字列が上限を超えています。');
  const charset = canonicalJavaCharset(encoding);
  if (
    !charset ||
    ![
      'UTF-8',
      'UTF-16',
      'Windows-31J',
      'Shift_JIS',
      'EUC-JP',
      'ISO-2022-JP',
      'US-ASCII',
      'ISO-8859-1',
    ].includes(charset)
  )
    throw terminalHostError(new Error('このXML文字コードには対応していません。'));
  const document: XmlNode[] = [];
  const stack: Extract<XmlNode, { kind: 'element' }>[] = [];
  let count = 0;
  let declarationHasEncoding = false;
  let refusal: Error | undefined;
  function refuse(error: Error): never {
    refusal ??= terminalHostError(error);
    throw refusal;
  }
  const append = (node: XmlNode) => {
    if (++count > 4096) refuse(webLimitRefusal('XMLノード数が上限を超えています。'));
    (stack.at(-1)?.children ?? document).push(node);
  };
  const parser = createXmlParser(true);
  parser.on('doctype', () => refuse(new Error('DOCTYPEを含むSession XMLは使用できません。')));
  parser.on('xmldecl', (decl) => {
    declarationHasEncoding = !!decl.encoding;
    if (
      (decl.version && decl.version !== '1.0') ||
      (decl.encoding && canonicalJavaCharset(decl.encoding) !== charset)
    )
      refuse(new Error('Session XMLの版または宣言と指定文字コードを確認してください。'));
  });
  parser.on('opentag', (tag) => {
    if (stack.length >= 64) refuse(webLimitRefusal('XML階層が上限を超えています。'));
    const node = {
      kind: 'element' as const,
      name: tag.name,
      namespace: tag.uri,
      attributes: Object.fromEntries(
        Object.values(tag.attributes).map((attr) => [attr.name, attr.value]),
      ),
      attributeNamespaces: Object.fromEntries(
        Object.values(tag.attributes).map((attr) => [attr.name, attr.uri]),
      ),
      children: [],
    };
    append(node);
    stack.push(node);
  });
  parser.on('closetag', () => {
    stack.pop();
  });
  parser.on('text', (value) => {
    if (stack.length) append({ kind: 'text', value });
  });
  parser.on('cdata', (value) => append({ kind: 'cdata', value }));
  parser.on('comment', (value) => append({ kind: 'comment', value }));
  parser.on('processinginstruction', ({ target, body }) =>
    append({ kind: 'pi', name: target, value: body }),
  );
  // Java parses the bytes produced by String.getBytes(), not a character stream.
  // Refuse lossy encodings instead of quietly injecting replacement characters.
  let input = data;
  try {
    if (charset === 'UTF-8' || charset === 'UTF-16') {
      // String.getBytes("UTF-16") writes a BOM, so the parser can detect it
      // even without an encoding declaration. Explicit endian forms differ.
      if (/[\uD800-\uDFFF]/u.test(data)) throw new Error();
    } else if (charset === 'US-ASCII' || charset === 'ISO-8859-1') {
      if ((charset === 'US-ASCII' ? /[\u0080-\uffff]/ : /[\u0100-\uffff]/).test(data))
        throw new Error();
    } else {
      input = decodeJavaCharset(encodeJavaCharset(data, charset as Charset), charset as Charset);
    }
  } catch {
    throw terminalHostError(new Error('XML文字列に指定文字コードで表現できない文字があります。'));
  }
  try {
    parser.write(input).close();
    if (
      charset !== 'UTF-8' &&
      charset !== 'UTF-16' &&
      !declarationHasEncoding &&
      /[\u0080-\uffff]/.test(data)
    )
      refuse(new Error('UTF-8以外のSession XMLには文字コードの宣言が必要です。'));
    return document;
  } catch {
    if (refusal) throw refusal;
    return null;
  }
}
