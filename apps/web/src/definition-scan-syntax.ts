import type { ScanPreview } from '@xtea/model';
import type { ScriptSyntaxVerdict } from './script-syntax';

/** Only script bodies are ECMAScript text. Names, SQL, events and option strings are not JS. */
export function changedScriptBodies(preview: ScanPreview) {
  return preview.changes.filter(
    ({ path }) =>
      (path.at(-1) === 'text' && path.includes('scripts')) ||
      (path.at(-2) === 'attributes' &&
        ['Script', 'LoginScript', 'ScriptFunctions'].includes(String(path.at(-1)))),
  );
}
export async function checkScanScriptSyntax(
  preview: ScanPreview,
  check: (text: string) => Promise<ScriptSyntaxVerdict>,
): Promise<{ status: 'valid' | 'invalid' | 'unavailable'; message?: string }> {
  for (const change of changedScriptBodies(preview)) {
    let result: ScriptSyntaxVerdict;
    try {
      result = await check(change.after);
    } catch {
      return {
        status: 'unavailable',
        message: '構文検査に接続できません。下書きは変更していません。',
      };
    }
    if (result.kind === 'unavailable') return { status: 'unavailable', message: result.message };
    if (result.kind === 'invalid')
      return {
        status: 'invalid',
        message: `${change.owner}: ECMAScript構文エラー (${result.message})。旧形式など別の方言の構文はこの検査器では未対応です。`,
      };
  }
  return { status: 'valid' };
}
