import { useEffect, useRef, useState } from 'react';
import { errorMessage } from './api';
import { toDomOffset, requestScriptSyntax, type ScriptSyntaxVerdict } from './script-syntax';
import './script-syntax.css';

type CheckState = {
  /** Identity (name + id) of the script at the moment the check started. */
  checked: string;
  /** Text that was checked. Results belong to this snapshot only. */
  text: string;
  verdict: ScriptSyntaxVerdict;
};

/**
 * 構文を検査 control for one script textarea. Checks the current unsaved text without
 * saving, applying, running or rewriting anything. A result is attached to the exact text
 * and logical slot that was checked: editing the text, or replacing the slot through
 * import/load/switch, discards it — late responses never attach to a different script.
 */
export function ScriptSyntaxCheck({
  text,
  name,
  scriptId,
  identity,
  disabled = false,
  onNavigate,
}: {
  text: string;
  name: string;
  scriptId: string;
  identity: string;
  disabled?: boolean;
  onNavigate: (start: number, end: number) => void;
}) {
  const [check, setCheck] = useState<CheckState>();
  const [pending, setPending] = useState(false);
  const latest = useRef({ text, identity });
  latest.current = { text, identity };
  const disposed = useRef(false);
  /** Bumped when the checked text/slot goes stale or a newer check starts; results attach only to their own generation. */
  const generation = useRef(0);
  useEffect(() => {
    disposed.current = false; // React 18/19 StrictMode runs setup→cleanup→setup in dev: re-arm.
    return () => {
      disposed.current = true;
    };
  }, []);
  // Editing the text or replacing the slot invalidates in-flight checks and the shown result:
  // an answer that arrives later never attaches, even if the text was edited back to the checked one.
  useEffect(() => {
    generation.current++;
    setPending(false);
    setCheck(undefined);
  }, [text, identity]);

  async function check_() {
    const id = ++generation.current;
    const snapshot = latest.current.text;
    const snapshotIdentity = latest.current.identity;
    setPending(true);
    let verdict: ScriptSyntaxVerdict;
    try {
      verdict = await requestScriptSyntax(snapshot);
    } catch (error) {
      verdict = { kind: 'unavailable', message: errorMessage(error) };
    } finally {
      if (generation.current === id && !disposed.current) setPending(false);
    }
    // Attach only to the untouched text and slot that were checked.
    if (
      generation.current !== id ||
      disposed.current ||
      latest.current.text !== snapshot ||
      latest.current.identity !== snapshotIdentity
    )
      return;
    setCheck({ checked: name + ' (' + scriptId + ')', text: snapshot, verdict });
  }

  return (
    <div className="script-syntax">
      <div className="script-syntax-actions">
        <button
          type="button"
          className="button secondary small"
          disabled={disabled || pending}
          onClick={() => {
            void check_();
          }}
        >
          構文を検査
        </button>
        <small className="muted">
          原版Nashorn（Java
          8・非scripting）の文法とWebランタイム(QuickJS)のコンパイルを検査します。保存・実行・修正はしません。構文の受理はAPIや実行結果の互換性を保証しません。
        </small>
      </div>
      {pending && <p className="muted script-syntax-pending">構文を検査しています…</p>}
      {check && (
        <div
          className={'script-syntax-result ' + check.verdict.kind}
          role="status"
          aria-live="polite"
        >
          <p className="script-syntax-target">
            検査対象: <code>{check.checked}</code>
          </p>
          {resultBody(check.verdict, check.text)}
        </div>
      )}
    </div>
  );

  function resultBody(verdict: ScriptSyntaxVerdict, checkedText: string) {
    if (verdict.kind === 'valid') return <p>構文エラーは見つかりませんでした。</p>;
    if (
      verdict.kind === 'invalid' ||
      verdict.kind === 'unsupported' ||
      verdict.kind === 'web-only'
    ) {
      const navigable = verdict.line !== null && verdict.selectionStart !== null;
      return (
        <>
          <p className="script-syntax-message">
            {verdict.kind === 'web-only'
              ? 'Web構文エラーは見つかりませんでした。互換性の注意'
              : verdict.kind === 'unsupported'
                ? 'Web実行未対応'
                : '構文エラー'}
            : {verdict.message}
          </p>
          {navigable && (
            <button
              type="button"
              className="text-button script-syntax-nav"
              onClick={() =>
                // 位置は検査したテキスト基準。textareaのDOM値はCRLFをLFへ正規化するため、
                // 移動前に同じテキストからのDOM座標へ変換する。
                onNavigate(
                  toDomOffset(checkedText, verdict.selectionStart!),
                  toDomOffset(checkedText, verdict.selectionEnd!),
                )
              }
            >
              行{verdict.line} 列{verdict.column} へ移動
            </button>
          )}
        </>
      );
    }
    return <p>構文検査を実行できませんでした: {verdict.message}</p>;
  }
}
