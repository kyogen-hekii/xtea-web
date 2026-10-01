import { expect, test } from 'vitest';
import { applicationSchema, newDocument, type ModelDocument } from './application';
import {
  decodeLegacyEol,
  semicolonTokens,
  sortSystemTerms,
  systemContentOf,
  systemSourceLink,
  systemSourceLinks,
  type SystemContent,
  type SystemTerm,
} from './system-content';

const term = (overrides: Partial<SystemTerm>): SystemTerm => ({
  id: overrides.id ?? 'T1',
  header: '',
  description: '',
  htmlFileName: '',
  sortKey: '',
  attributes: {},
  ...overrides,
});

test('decodes legacy #EOL# tokens once at the import boundary without re-normalizing newlines', () => {
  // 原典concatLinesWithTokenOfEOLと同じ1点復号。URL・日本語・空行はそのまま残る。
  expect(decodeLegacyEol('1行目#EOL#2行目#EOL##EOL#https://example.com/a?b=1&c=2')).toBe(
    '1行目\n2行目\n\nhttps://example.com/a?b=1&c=2',
  );
  expect(decodeLegacyEol('改行なし')).toBe('改行なし');
  expect(decodeLegacyEol('')).toBe('');
  // 実改行はこれ以上の正規化を受けない（損失のある二重正規化をしない）。
  expect(decodeLegacyEol('a\nb')).toBe('a\nb');
});

test('orders terms by SortKey code-unit comparison with stable ties and missing keys first', () => {
  // 原典XeadElement.compareTo（String.compareTo）と同じコード単位昇順。「10」は「2」より前。
  const terms = [
    term({ id: 'A', sortKey: '0020' }),
    term({ id: 'B', sortKey: '0010' }),
    term({ id: 'C', sortKey: '0010' }),
    term({ id: 'D', sortKey: '' }),
    term({ id: 'E', sortKey: '10' }),
    term({ id: 'F', sortKey: '2' }),
  ];
  expect(sortSystemTerms(terms).map((item) => item.id)).toEqual(['D', 'B', 'C', 'A', 'E', 'F']);
  // 同値の並びは入力順（安定）。配列でもとのオブジェクトを壊さない。
  expect(sortSystemTerms(terms)[1]).toBe(terms[1]);
  expect(sortSystemTerms(terms)[2]).toBe(terms[2]);
  expect(terms.map((item) => item.id)).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
});

test('splits semicolon lists like the original: skips empty tokens, keeps inner whitespace', () => {
  expect(semicolonTokens('a;b')).toEqual(['a', 'b']);
  expect(semicolonTokens('a;;b;')).toEqual(['a', 'b']);
  // 原典（Modeler.java L30919-30925）は前後空白を取り除かない。
  expect(semicolonTokens(' a ; b ')).toEqual([' a ', ' b ']);
  expect(semicolonTokens('')).toEqual([]);
  expect(semicolonTokens(';')).toEqual([]);
});

test('classifies term source links: only http/https are linkable, file paths and file: are not', () => {
  expect(systemSourceLink('https://example.com/rules.html')).toEqual({
    text: 'https://example.com/rules.html',
    kind: 'url',
    linkable: true,
  });
  expect(systemSourceLink('HTTP://EXAMPLE.COM/')).toMatchObject({ kind: 'url', linkable: true });
  // 原典は<CURRENT>をコンテンツファイルのフォルダへ置換してOSで開くが、Webでは解決しない。
  expect(systemSourceLink('<CURRENT>\\&ID&NAME.html')).toEqual({
    text: '<CURRENT>\\&ID&NAME.html',
    kind: 'file-path',
    linkable: false,
  });
  expect(systemSourceLink('terms/notes.html')).toMatchObject({
    kind: 'file-path',
    linkable: false,
  });
  // file:は原典ではブラウザ開示だが、Webでは任意ローカル読みを許さないため開けない。
  expect(systemSourceLink('file:///C:/private/rules.html')).toEqual({
    text: 'file:///C:/private/rules.html',
    kind: 'file-uri',
    linkable: false,
  });
  expect(systemSourceLinks('https://a.example/x.html;<CURRENT>\\y.html')).toHaveLength(2);
});

test('documents without the system section parse and read as an empty section', () => {
  // 旧い保存形式（system無し）はそのまま通る。既存文書のバイト内容を黙って書き換えない。
  const legacy = applicationSchema.parse({
    formatVersion: 2,
    documents: [
      {
        id: 'D1',
        kind: 'design',
        name: '旧形式',
        sourceHash: '',
        tables: [],
        functions: [],
        relationships: [],
        menus: [],
        groups: [],
        diagrams: [],
        sourceTree: '',
        scripts: [],
        attributes: {},
      },
    ],
    mappings: [],
  });
  expect('system' in legacy.documents[0]!).toBe(false);
  const read: SystemContent = systemContentOf(legacy.documents[0]! as ModelDocument);
  expect(read).toEqual({
    format: 1,
    description: '',
    version: '',
    refFiles: '',
    docFileFormat: '',
    terms: [],
  });
});

test('new documents carry an empty system section and round-trip Japanese text, newlines, URLs and blanks', () => {
  const document = newDocument('design', 'D1', '説明往復');
  expect(document.system).toEqual({
    format: 1,
    description: '',
    version: '',
    refFiles: '',
    docFileFormat: '',
    terms: [],
  });
  const description = '1行目\n\nURL: https://example.com/x?a=1&b=2　全角空白\n（末尾空欄）';
  const parsed = applicationSchema.parse({
    formatVersion: 2,
    documents: [
      {
        ...document,
        system: {
          format: 1,
          description,
          version: '1.4.50',
          refFiles: '  ; 別ファイル.xead',
          docFileFormat: '<CURRENT>\\&ID&NAME.xlsx;',
          terms: [
            term({
              id: '1',
              header: '用語タイトル',
              description: '説明1行目\n説明2行目',
              htmlFileName: 'https://example.com/r.html;<CURRENT>\\t.html',
              sortKey: '0010',
              attributes: { UnknownTermAttr: '残す' },
            }),
            term({ id: '2', header: '', description: '', htmlFileName: '', sortKey: '0000' }),
          ],
        },
      },
    ],
    mappings: [],
  });
  const system = (JSON.parse(JSON.stringify(parsed.documents[0])) as ModelDocument).system!;
  // 内容と順序が一致する（空欄・空行・URL・全角も含めて）。保存形式は配列順を保持し、
  // 並べ替えは取込・UIの正規化（sortSystemTerms）が担う。
  expect(system.description).toBe(description);
  expect(system.version).toBe('1.4.50');
  expect(system.refFiles).toBe('  ; 別ファイル.xead');
  expect(system.docFileFormat).toBe('<CURRENT>\\&ID&NAME.xlsx;');
  expect(system.terms.map((item) => [item.header, item.description, item.htmlFileName])).toEqual([
    ['用語タイトル', '説明1行目\n説明2行目', 'https://example.com/r.html;<CURRENT>\\t.html'],
    ['', '', ''],
  ]);
  expect(system.terms[0]!.attributes).toEqual({ UnknownTermAttr: '残す' });
});

test('rejects unknown fields inside the system section and out-of-range values', () => {
  const document = newDocument('design', 'D1', '検証');
  const base = {
    formatVersion: 2,
    documents: [{ ...document, system: { ...systemContentOf(document) } }],
    mappings: [],
  };
  const result = applicationSchema.safeParse({
    ...base,
    documents: [
      {
        ...document,
        system: { ...systemContentOf(document), terms: [{ ...term({}), unknown: 'x' }] },
      },
    ],
  });
  expect(result.success).toBe(false);
  expect(
    applicationSchema.safeParse({
      ...base,
      documents: [{ ...document, system: { ...systemContentOf(document), format: 2 } }],
    }).success,
  ).toBe(false);
  expect(
    applicationSchema.safeParse({
      ...base,
      documents: [
        {
          ...document,
          system: { ...systemContentOf(document), description: 'a'.repeat(2_000_001) },
        },
      ],
    }).success,
  ).toBe(false);
  // 旧属性の天井までは受ける。旧コンテンツの20,001文字超の説明や241文字超のタイトルが
  // 取込・保存で拒否されない（RV-03）。
  expect(
    applicationSchema.parse({
      ...base,
      documents: [
        { ...document, system: { ...systemContentOf(document), description: 'a'.repeat(20_001) } },
      ],
    }).documents[0]!.system!.description,
  ).toHaveLength(20_001);
  expect(
    applicationSchema.parse({
      ...base,
      documents: [
        {
          ...document,
          system: { ...systemContentOf(document), terms: [term({ header: '見'.repeat(241) })] },
        },
      ],
    }).documents[0]!.system!.terms[0]!.header,
  ).toHaveLength(241);
});
