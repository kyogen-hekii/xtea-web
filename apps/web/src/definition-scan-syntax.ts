import type { ScanPreview } from '@xtea/model';
import type { ScriptSyntaxVerdict } from './script-syntax';

/** Only script bodies are ECMAScript text. Names, SQL, events and option strings are not JS. */
export function changedScriptBodies(preview: Pick<ScanPreview, 'changes'>) {
  return preview.changes.filter(
    ({ path }) =>
      (path.at(-1) === 'text' && path.includes('scripts')) ||
      (path.at(-2) === 'attributes' &&
        ['Script', 'LoginScript', 'ScriptFunctions'].includes(String(path.at(-1)))),
  );
}
export async function checkScanScriptSyntax(
  preview: Pick<ScanPreview, 'changes'>,
  check: (text: string) => Promise<ScriptSyntaxVerdict>,
): Promise<{ status: 'valid' | 'invalid' | 'unavailable'; message?: string; notice?: string }> {
  const notices: string[] = [];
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
    if (result.kind === 'invalid' || result.kind === 'unsupported')
      return {
        status: 'invalid',
        message: `${change.owner}: ${result.kind === 'invalid' ? 'ECMAScript構文エラー' : 'Web実行未対応'} (${result.message}) [行${result.line} 列${result.column}]。下書きは変更していません。`,
      };
    if (result.kind === 'web-only') {
      notices.push(`${change.owner}: ${result.message} [行${result.line} 列${result.column}]`);
      continue;
    }
    if (result.kind !== 'valid')
      return {
        status: 'unavailable',
        message: '構文検査の判定を確認できません。下書きは変更していません。',
      };
  }
  return notices.length ? { status: 'valid', notice: notices.join('\n') } : { status: 'valid' };
}
