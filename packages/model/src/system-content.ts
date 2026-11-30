import { z } from 'zod';

/**
 * M02 システム説明・版・用語とルール・外部資料（System節）のWeb編集モデル。
 * 原典（Modeler 1.4.50 / modeler/help/System.HTML L23・L27・L33・L51）では1個の
 * コンテンツファイルに1個のSystemノードがあり、システム名・バージョン・参照元ファイル・
 * 外部資料Path様式の入力項目と「システムの説明」「用語とルール」の各タブを持つ。
 * Webでは文書（.xead/.xeafの対応物）ごとにこの節を持ち、元属性と対応づけて保存する。
 */

const id = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => [...value].every((char) => char.charCodeAt(0) >= 32));
/** application.tsのattributesと同じ形。未知の属性を文書・用語ごとに欠落なく残す。 */
const attributes = z.record(z.string().max(128), z.string().max(2_000_000));
/**
 * System節の文字値の上限。旧属性と同じ天井（2,000,000文字）に揃え、旧コンテンツの
 * System属性がWeb側の新しい上限ではじかれないようにする（RV-03）。この上限はWeb側の
 * 整合検査であり原典の仕様ではない。2,000,001文字以上の値は本文サイズに関係なく
 * 保存時の検証で拒否され、別途、15MiBを超えるPUT本文は413で拒否される。
 */
const systemText = z.string().max(2_000_000);

/** System/Terms（用語とルール）1件。元属性はID/Header/Descriptions/HtmlFileName/SortKey。 */
export const systemTermSchema = z
  .object({
    id,
    /** Terms@Header。原典の編集ラベルは「タイトル」（Res_ja S246）。 */
    header: systemText,
    /** Terms@Descriptions。旧XMLの#EOL#は取込時にだけ改行へ復号し、保存形式では実改行のまま持つ。 */
    description: systemText,
    /** Terms@HtmlFileName。HTMLファイル名やURLをセミコロン区切りで保持する元テキスト。 */
    htmlFileName: systemText,
    /** Terms@SortKey。原典ラベルは「ID(一覧順)」（Res_ja S201）。コード単位比較の昇順で一覧する。 */
    sortKey: systemText,
    attributes,
  })
  .strict();
export type SystemTerm = z.infer<typeof systemTermSchema>;

/** System節の編集単位。旧い保存形式では文書にsystem自体が無く、この節の版（format）で定義する。 */
export const systemContentSchema = z
  .object({
    format: z.literal(1),
    /** System@Descriptions（「システムの説明」）。改行は実改行として保存する。 */
    description: systemText,
    /** System@Version（「バージョン」）。 */
    version: systemText,
    /** System@RefFiles（「参照元ファイル」）。このファイルを参照するコンテンツファイル名の元テキスト。 */
    refFiles: systemText,
    /** System@DocFileFormat（「外部資料Path様式」）。セミコロン区切りのテンプレート元テキスト。 */
    docFileFormat: systemText,
    // 用語の件数は既存のテーブル（2000）と同じWeb側の上限。2001件以上の取込は投影
    // （applicationFromLegacy）が常に全体として失敗し、利用できる取込モデルは作られない。
    // 作成済みプロジェクトに投入元ファイルがsources/へ別途残ることはあるが、
    // それは部分的な成功ではない。
    terms: z.array(systemTermSchema).max(2000),
  })
  .strict();
export type SystemContent = z.infer<typeof systemContentSchema>;

export function emptySystemContent(): SystemContent {
  return { format: 1, description: '', version: '', refFiles: '', docFileFormat: '', terms: [] };
}

/** system節を持たない旧い保存形式を、空の節として扱う。 */
export function systemContentOf(document: { system?: SystemContent }): SystemContent {
  return document.system ?? emptySystemContent();
}

/**
 * 旧XMLは説明文の改行を#EOL#トークンで保存する（原典concatLinesWithTokenOfEOLと同じ）。
 * 旧形式からの復号は取込のこの一点だけで行い、編集・保存で改行を再正規化しない。
 * これにより日本語・改行・URL・空欄の往復でテキストが壊れない。
 */
export function decodeLegacyEol(text: string): string {
  return text.replaceAll('#EOL#', '\n');
}

/** Modeler.java 30120–30135: textarea line breaks become the native description token.
 * Event expressions use literal <EOL> and must not pass through this adapter. */
export function encodeLegacyEol(text: string): string {
  return text.replaceAll('\n', '#EOL#');
}

/**
 * 原典のXeadElement.compareToと同じ一覧順: SortKeyのUTF-16コード単位昇順
 * （Modeler.java L19691-19694のString.compareTo）。欠落（空文字）は先頭、
 * 同値は元の並びを保つ（原典Collections.sortと同じ安定ソート）。
 */
export function sortSystemTerms<T extends { sortKey: string }>(terms: readonly T[]): T[] {
  return terms
    .map((term, index) => ({ term, index }))
    .sort((a, b) =>
      a.term.sortKey < b.term.sortKey
        ? -1
        : a.term.sortKey > b.term.sortKey
          ? 1
          : a.index - b.index,
    )
    .map((entry) => entry.term);
}

/** セミコロン区切りの元テキストを分解する。空トークンは飛ばし、空白は原典（StringTokenizer）と同じく保持する。 */
export function semicolonTokens(text: string): string[] {
  return text.split(';').filter((token) => token !== '');
}

/** System.HTML:33–34. One pass: tokens inside a function's actual name are literal. */
export function functionDocumentReferences(format: string, id: string, name: string): string[] {
  return semicolonTokens(format).map((path) =>
    path.replace(/&ID|&NAME/g, (token) => (token === '&ID' ? id : name)),
  );
}

export type SystemSourceLink = {
  text: string;
  /** 分類のみ。ブラウザのリンク検証とプロジェクト内解決は別途行う。 */
  kind: 'url' | 'file-path' | 'file-uri';
  linkable: boolean;
};

/**
 * Terms@HtmlFileNameの1トークンをWebでの提示種別へ分類する。原典はhttp:/https:/file:を
 * ブラウザで開き、それ以外をOSの既定アプリで開く（Modeler.java L30942-30965）。
 * Webでは任意のローカルパスやfile:スキームを解決しないため、http/httpsだけをリンクにする。
 * <CURRENT>などパス様式は原文のまま残し、OSの実パスへ展開しない。
 */
export function systemSourceLink(token: string): SystemSourceLink {
  const lower = token.toLowerCase();
  if (lower.startsWith('http://') || lower.startsWith('https://'))
    return { text: token, kind: 'url', linkable: true };
  if (lower.startsWith('file:')) return { text: token, kind: 'file-uri', linkable: false };
  return { text: token, kind: 'file-path', linkable: false };
}

/** Terms@HtmlFileNameの全トークンを分類する。 */
export function systemSourceLinks(htmlFileName: string): SystemSourceLink[] {
  return semicolonTokens(htmlFileName).map(systemSourceLink);
}
