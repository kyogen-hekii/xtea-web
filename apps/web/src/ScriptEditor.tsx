import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  definitionSearchKey,
  moveScript,
  appendScript,
  scriptContext,
  functionScriptContexts,
  scriptContexts,
  scriptTargets,
  scriptEventPlan,
  scriptTargetProblems,
  type ScriptTarget,
  type DefinitionSearchOwner,
  type ModelDocument,
  type ModelFunction,
  type ModelScript,
  type ModelTable,
} from '@xtea/model';
import { Icon } from './components';
import { ScriptSyntaxCheck } from './ScriptSyntaxCheck';
import { clampSelection } from './script-syntax';
import { apiSuggestions, completionPrefix } from './script-completion';
import {
  displayScriptNames,
  editScriptLines,
  findInScript,
  replaceAllInScript,
  scriptSources,
} from './script-editing';
import './script-editor.css';

type Context = { disabled?: boolean; contextKey: string };
export function ScriptEditor({
  scripts,
  onChange,
  shared = false,
  launcher = false,
  labelPrefix = '',
  syntax,
  searchOwner,
  document,
  ownerFunction,
  scope,
}: {
  scripts: ModelScript[];
  onChange: (scripts: ModelScript[]) => void;
  shared?: boolean;
  launcher?: boolean;
  /** Separate System scripts from function/detail rules in accessible-name queries. */
  labelPrefix?: string;
  searchOwner?: { parent: 'function' | 'detail' | 'table'; parentId: string; functionId?: string };
  syntax?: Context;
  document?: ModelDocument;
  /** Exact editor owner; editable business IDs may collide in an invalid draft. */
  ownerFunction?: ModelFunction;
  scope?: ModelTable;
}) {
  const candidates = document?.functions.filter(
    (item) => item.id === (searchOwner?.functionId ?? searchOwner?.parentId),
  );
  const fn = ownerFunction ?? (candidates?.length === 1 ? candidates[0] : undefined);
  const fixedContext =
    fn && searchOwner?.parent !== 'table'
      ? scriptContext(fn.type, searchOwner?.parent === 'detail')
      : undefined;
  const [contextChoice, setContextChoice] = useState('XFTableEvaluator:main');
  const availableContexts =
    fixedContext && fn
      ? functionScriptContexts(fn, searchOwner?.parent === 'detail')
      : scriptContexts.filter((item) => item.type !== 'XF000');
  const context =
    availableContexts.find((item) => item.type + ':' + item.role === contextChoice) ??
    availableContexts[0]!;
  // A function's scripts may target both XF110 roles. Selecting a preview role
  // must not misdiagnose a valid rule for the other available role as unsupported.
  const diagnosticContexts = fixedContext ? availableContexts : [context];
  const targets = shared || labelPrefix ? [] : scriptTargets(context, scope);
  const plannedScripts =
    fixedContext && scope && context.type !== 'XF000' ? [...scope.scripts, ...scripts] : scripts;
  const plan = scriptEventPlan(context, scope, plannedScripts);
  const searchKey = (scriptId: string, attribute: string) =>
    searchOwner
      ? definitionSearchKey(
          { kind: 'script', ...searchOwner, id: scriptId } as DefinitionSearchOwner,
          attribute,
        )
      : undefined;
  function change(index: number, patch: Partial<ModelScript>) {
    onChange(scripts.map((script, i) => (i === index ? { ...script, ...patch } : script)));
  }
  return (
    <div className="script-editor">
      <p className="muted">
        ルールは定義として保存します。未対応のAPIを呼ぶと、実行を取り消して理由を表示します。
      </p>
      {!shared && !labelPrefix && (
        <details className="script-event-plan">
          <summary>イベント実行予定（定義順）</summary>
          {availableContexts.length === 1 ? (
            <p>
              {context.type} / {context.role}
            </p>
          ) : (
            <label>
              イベントの実行コンテキスト
              <select
                aria-label="イベントの実行コンテキスト"
                value={context.type + ':' + context.role}
                onChange={(event) => setContextChoice(event.target.value)}
              >
                {availableContexts.map((item) => (
                  <option key={item.type + ':' + item.role} value={item.type + ':' + item.role}>
                    {item.type} / {item.role}
                    {item.type === 'XF390' ? '（実行owner未対応）' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p className="muted">
            静的な予定です。テーブル→機能/明細の定義順、参照は定義順。行選択・参照有無・CHECKで実行は変わります。BRと成功後AC/AU/ADの空段階はワイルドカード、旧Web
            ARと書込前の空段階は画面ランタイムの完全一致拡張です。Evaluatorではこれらの空段階はrunScriptによる明示呼出のみです。並替時のみ原典Orderを文字列順の連番に更新します。
          </p>
          <ol>
            {plan.map((stage, index) => (
              <li key={index}>
                <code>
                  {stage.events} / {stage.phase || '空段階'}
                </code>{' '}
                — {stage.stage}
                {stage.wildcard ? '（ワイルドカード）' : ''}
                {!stage.supported ? '（実行owner未対応）' : ''}
                <small> {stage.condition}</small>
                <ol>
                  {stage.rules.map(({ script, index: order, status }) => (
                    <li key={order}>
                      {order + 1}. {script.name || script.id} [{script.id}] —{' '}
                      {status === 'held'
                        ? '保留'
                        : status === 'unsupported'
                          ? '未対応'
                          : '実行予定'}
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ol>
          {plannedScripts.map((script, index) => (
            <div key={index}>
              {scriptTargetProblems(script, diagnosticContexts, scope).map((problem) => (
                <p key={problem} role="status">
                  {script.name || script.id}: {problem}
                </p>
              ))}
              {script.attributes.Hold === 'T' && (
                <p>{script.name || script.id}: 保留（元のイベント・段階を保持）</p>
              )}
            </div>
          ))}
        </details>
      )}
      {scripts.map((script, index) => (
        <ScriptPanel
          key={script.id}
          script={script}
          targets={targets}
          problems={
            shared || labelPrefix ? [] : scriptTargetProblems(script, diagnosticContexts, scope)
          }
          order={index + 1}
          first={index === 0}
          last={index === scripts.length - 1}
          onMove={(direction) => onChange(moveScript(scripts, script.id, direction))}
          identity={(syntax?.contextKey ?? '') + ':' + script.id}
          disabled={syntax?.disabled}
          document={document}
          scope={scope}
          searchKey={searchKey(script.id, 'text')}
          metadataKey={(attribute) => searchKey(script.id, attribute)}
          syntax={!!syntax}
          onChange={(patch) => change(index, patch)}
          onDelete={() => onChange(scripts.filter((_, i) => i !== index))}
          shared={shared}
          legacyTableScript={document?.kind === 'runtime' && searchOwner?.parent === 'table'}
          labelPrefix={labelPrefix}
        />
      ))}
      <button
        type="button"
        className="button secondary small"
        disabled={syntax?.disabled}
        onClick={() =>
          onChange(
            appendScript(scripts, {
              id: crypto.randomUUID(),
              name: '新しいルール',
              event: shared
                ? 'ScriptFunctions'
                : launcher
                  ? 'execute'
                  : (targets[0]?.events ?? 'BR'),
              phase: shared || launcher ? '' : (targets[0]?.phase ?? ''),
              text: '',
              attributes: { ReadScope: 'ROW' },
            }),
          )
        }
      >
        <Icon name="plus" />
        ルールを追加
      </button>
    </div>
  );
}

function ScriptPanel({
  script,
  targets,
  problems,
  order,
  first,
  last,
  onMove,
  identity,
  disabled,
  document,
  scope,
  searchKey,
  metadataKey,
  syntax,
  onChange,
  onDelete,
  shared,
  legacyTableScript,
  labelPrefix,
}: {
  script: ModelScript;
  targets: ScriptTarget[];
  problems: string[];
  order: number;
  first: boolean;
  last: boolean;
  onMove: (direction: -1 | 1) => void;
  identity: string;
  disabled?: boolean;
  document?: ModelDocument;
  scope?: ModelTable;
  searchKey?: string;
  metadataKey: (attribute: string) => string | undefined;
  syntax: boolean;
  onChange: (patch: Partial<ModelScript>) => void;
  onDelete: () => void;
  shared: boolean;
  legacyTableScript: boolean;
  labelPrefix: string;
}) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const checkButton = useRef<HTMLButtonElement | null>(null);
  const [nameMode, setNameMode] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [notice, setNotice] = useState('');
  const [completion, setCompletion] = useState<{
    from: number;
    end: number;
    choices: string[];
    identity: string;
    text: string;
    revision: number;
  }>();
  const snapshot = useRef({ identity, text: script.text, revision: 0 });
  if (snapshot.current.identity !== identity || snapshot.current.text !== script.text) {
    snapshot.current = { identity, text: script.text, revision: snapshot.current.revision + 1 };
  }
  const latest = useRef(identity);
  if (latest.current !== identity) {
    latest.current = identity;
    if (nameMode) setNameMode(false);
    if (expanded) setExpanded(false);
  }
  const selection = useRef<[number, number]>([0, 0]);
  const [selectionEdit, setSelectionEdit] = useState<{
    identity: string;
    text: string;
    start: number;
    end: number;
  }>();
  // Restore the toolbar edit's caret in its React commit, before another input
  // can select/paste or move focus. A later animation frame could steal that
  // newer selection even when the textarea text itself has not changed yet.
  useLayoutEffect(() => {
    if (!selectionEdit) return;
    setSelectionEdit(undefined);
    const node = textarea.current;
    if (
      !node ||
      nameMode ||
      disabled ||
      selectionEdit.identity !== identity ||
      node.value !== selectionEdit.text.replaceAll('\r\n', '\n')
    )
      return;
    const [start, end] = clampSelection(node.value, selectionEdit.start, selectionEdit.end);
    node.focus();
    node.setSelectionRange(start, end);
    selection.current = [start, end];
  }, [selectionEdit, identity, script.text, nameMode, disabled]);
  useEffect(() => setCompletion(undefined), [identity, script.text]);
  const activeCompletion =
    completion &&
    completion.identity === identity &&
    completion.text === script.text &&
    completion.revision === snapshot.current.revision
      ? completion
      : undefined;
  useEffect(() => {
    if (!nameMode && textarea.current) {
      const [start, end] = selection.current;
      textarea.current.setSelectionRange(
        Math.min(start, textarea.current.value.length),
        Math.min(end, textarea.current.value.length),
      );
    }
  }, [nameMode]);
  function navigate(start: number, end: number) {
    if (nameMode) return;
    const node = textarea.current;
    if (!node) return;
    const [a, b] = clampSelection(node.value, start, end);
    node.focus();
    node.setSelectionRange(a, b);
    selection.current = [a, b];
  }
  function toggleNames() {
    if (!nameMode && textarea.current)
      selection.current = [textarea.current.selectionStart, textarea.current.selectionEnd];
    setNameMode(!nameMode);
    setNotice('');
  }
  function applyEdit(next: { text: string; start: number; end: number }) {
    if (nameMode || disabled) return;
    selection.current = [next.start, next.end];
    setCompletion(undefined);
    setSelectionEdit({ ...next, identity });
    onChange({ text: next.text });
  }
  function lines(operation: 'indent' | 'format' | 'comment') {
    const node = textarea.current;
    if (!node || nameMode) return;
    applyEdit(editScriptLines(node.value, node.selectionStart, node.selectionEnd, operation));
  }
  const api = apiSuggestions(
    document?.scripts.find((s) => s.id === 'ScriptFunctions' || s.event === 'ScriptFunctions')
      ?.text ?? '',
    script.event !== 'LoginScript',
  );
  function complete() {
    if (nameMode || disabled || !textarea.current) return;
    const end = textarea.current.selectionStart;
    const token = completionPrefix(textarea.current.value, end);
    if (!token) return;
    const values = [
      ...api,
      ...sources.flatMap(({ source, table }) =>
        table.fields.map((f) => source + '_' + f.id + '.value'),
      ),
    ];
    const choices = values.filter((value) =>
      value.toLowerCase().startsWith(token.prefix.toLowerCase()),
    );
    setCompletion({
      from: token.from,
      end,
      choices,
      identity,
      text: script.text,
      revision: snapshot.current.revision,
    });
    if (!choices.length) setNotice('補完候補がありません');
  }
  function chooseCompletion(choice: string) {
    if (
      !activeCompletion ||
      nameMode ||
      disabled ||
      !activeCompletion.choices.includes(choice) ||
      textarea.current?.value !== activeCompletion.text.replace(/\r\n?/g, '\n')
    )
      return;
    const text = textarea.current.value;
    applyEdit({
      text: text.slice(0, activeCompletion.from) + choice + text.slice(activeCompletion.end),
      start: activeCompletion.from + choice.length,
      end: activeCompletion.from + choice.length,
    });
    setCompletion(undefined);
  }
  function insert(value: string) {
    const node = textarea.current;
    if (!node || nameMode || !value) return;
    const start = node.selectionStart,
      end = node.selectionEnd;
    applyEdit({
      text: node.value.slice(0, start) + value + node.value.slice(end),
      start: start + value.length,
      end: start + value.length,
    });
  }
  function findNext() {
    if (nameMode) return;
    const match = findInScript(
      textarea.current?.value ?? script.text,
      query,
      textarea.current?.selectionEnd ?? 0,
      caseSensitive,
    );
    if (match) {
      setNotice('');
      navigate(...match);
    } else setNotice('一致する文字列がありません');
  }
  function replaceNext() {
    if (nameMode || disabled) return;
    const node = textarea.current;
    const text = node?.value ?? script.text;
    const match = findInScript(text, query, node?.selectionStart ?? 0, caseSensitive);
    if (!match) {
      setNotice('一致する文字列がありません');
      return;
    }
    applyEdit({
      text: text.slice(0, match[0]) + replacement + text.slice(match[1]),
      start: match[0],
      end: match[0] + replacement.length,
    });
  }
  const sources = document ? scriptSources(document, scope) : [];
  const display =
    nameMode && document ? displayScriptNames(script.text, document, scope) : script.text;
  return (
    <details
      data-script-id={script.id}
      className={
        (labelPrefix ? 'system-script-definition' : 'script-definition') +
        (expanded ? ' script-fullscreen' : '')
      }
    >
      <summary>
        {script.name || '名称未設定'}{' '}
        <code>
          {script.event} {script.phase}
        </code>
      </summary>
      <div className="script-edit-tools">
        <span>
          定義順 {order} / {script.id} / Order: {script.attributes.Order ?? '未指定'}
        </span>
        <button type="button" disabled={disabled || first} onClick={() => onMove(-1)}>
          ルールを上へ
        </button>
        <button type="button" disabled={disabled || last} onClick={() => onMove(1)}>
          ルールを下へ
        </button>
      </div>
      {targets.length > 0 && (
        <label>
          イベント・段階を選択
          <select
            aria-label={`${labelPrefix}イベント・段階を選択`}
            value=""
            disabled={disabled}
            onChange={(event) => {
              const target = targets[Number(event.target.value)];
              if (event.target.value && target)
                onChange({ event: target.events, phase: target.phase });
            }}
          >
            <option value="">定義済みの組合せ…（任意入力も保持）</option>
            {targets.map((target, index) => (
              <option key={index} value={index}>
                {target.events} / {target.phase || '空段階'} — {target.stage}
                {!target.supported ? '（実行owner未対応）' : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      {problems.map((problem) => (
        <p role="status" key={problem}>
          {problem}
        </p>
      ))}
      <label>
        ルール名
        <input
          data-definition-search-key={metadataKey('name')}
          aria-label={labelPrefix ? `${labelPrefix}ルール名` : undefined}
          value={script.name}
          disabled={disabled}
          onChange={(event) => onChange({ name: event.target.value })}
        />
      </label>
      <div className="two-inputs">
        <label>
          イベント
          <input
            aria-label={`${labelPrefix}ルールのイベント`}
            data-definition-search-key={metadataKey('event')}
            placeholder={shared ? 'ScriptFunctions' : 'BC;BU'}
            value={script.event}
            disabled={disabled}
            onChange={(event) => onChange({ event: event.target.value })}
          />
        </label>
        <label>
          実行段階
          <input
            aria-label={`${labelPrefix}ルールの実行段階`}
            data-definition-search-key={metadataKey('phase')}
            placeholder="BR() / AR()"
            value={script.phase}
            disabled={disabled}
            onChange={(event) => onChange({ phase: event.target.value })}
          />
        </label>
      </div>
      {script.event.split(/[,;]/).some((event) => event.trim() === 'BR') && (
        <label>
          読込前ルールの対象
          <select
            aria-label={`${labelPrefix}読込前ルールの対象`}
            value={script.attributes.ReadScope === 'QUERY' ? 'QUERY' : 'ROW'}
            disabled={disabled}
            onChange={(event) =>
              onChange({ attributes: { ...script.attributes, ReadScope: event.target.value } })
            }
          >
            <option value="ROW">各レコード（原典）</option>
            <option value="QUERY">検索前に一度（旧Web定義）</option>
          </select>
        </label>
      )}
      {legacyTableScript && (
        <label>
          {labelPrefix}ルールの Function（旧形式出力専用）
          <input
            value={script.attributes.Function ?? ''}
            maxLength={20000}
            disabled={disabled}
            onChange={(event) =>
              onChange({ attributes: { ...script.attributes, Function: event.target.value } })
            }
          />
          <small>値がある場合は、Webで実行に適用できません。</small>
        </label>
      )}
      <label className="script-hold">
        <input
          type="checkbox"
          aria-label={`${labelPrefix}ルールを保留`}
          checked={script.attributes.Hold === 'T'}
          disabled={disabled}
          onChange={(event) =>
            onChange({
              attributes: { ...script.attributes, Hold: event.target.checked ? 'T' : 'F' },
            })
          }
        />
        保留中はイベントと実行段階の検査・実行を行いません
      </label>
      <div className="script-edit-tools">
        <button
          type="button"
          className="button secondary small"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? '全画面を閉じる' : '全画面で編集'}
        </button>
        <button type="button" className="button secondary small" onClick={toggleNames}>
          {nameMode ? 'IDモードに戻す' : '名称モード'}
        </button>
        <button
          type="button"
          className="button secondary small"
          disabled={nameMode || disabled}
          onClick={() => lines('format')}
        >
          整形
        </button>
        <button
          type="button"
          className="button secondary small"
          disabled={nameMode || disabled}
          onClick={() => lines('indent')}
        >
          インデント
        </button>
        <button
          type="button"
          className="button secondary small"
          disabled={nameMode || disabled}
          onClick={() => lines('comment')}
        >
          コメント切替
        </button>
        <button
          type="button"
          className="button secondary small"
          onClick={() => setFinding(!finding)}
        >
          検索
        </button>
      </div>
      {finding && (
        <div className="script-edit-tools">
          <input
            aria-label="スクリプト内を検索"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                findNext();
              }
            }}
          />
          <button type="button" onClick={findNext} disabled={nameMode}>
            次を検索
          </button>
          <input
            aria-label="置換する文字列"
            value={replacement}
            onChange={(event) => setReplacement(event.target.value)}
          />
          <button type="button" disabled={nameMode || disabled || !query} onClick={replaceNext}>
            次を置換
          </button>
          <button
            type="button"
            disabled={nameMode || disabled || !query}
            onClick={() =>
              applyEdit(
                replaceAllInScript(
                  textarea.current?.value ?? script.text,
                  query,
                  replacement,
                  textarea.current?.selectionStart ?? 0,
                  caseSensitive,
                ),
              )
            }
          >
            以降をすべて置換
          </button>
          <label className="check-label">
            <input
              type="checkbox"
              checked={caseSensitive}
              onChange={(event) => setCaseSensitive(event.target.checked)}
            />
            大文字小文字を区別
          </label>
        </div>
      )}
      {!nameMode && (
        <div className="script-edit-tools">
          <select
            aria-label="項目を挿入"
            value=""
            disabled={disabled}
            onChange={(event) => {
              insert(event.target.value);
              event.target.value = '';
            }}
          >
            <option value="">項目を挿入…</option>
            {sources.flatMap(({ source, name, table }) =>
              table.fields.map((field) => (
                <option key={source + '_' + field.id} value={source + '_' + field.id + '.value'}>
                  {name}.{field.name} ({source}_{field.id}.value)
                </option>
              )),
            )}
          </select>
          <button
            type="button"
            className="button secondary small"
            disabled={disabled}
            onClick={complete}
          >
            補完 (Ctrl+Space)
          </button>
          <select
            aria-label="APIを挿入"
            value=""
            disabled={disabled}
            onChange={(event) => {
              insert(event.target.value);
              event.target.value = '';
            }}
          >
            <option value="">APIを挿入…</option>
            {['session.', ...(script.event !== 'LoginScript' ? ['instance.'] : []), ...api].map(
              (value, index) => (
                <option key={index} value={value}>
                  {value}
                </option>
              ),
            )}
          </select>
        </div>
      )}
      {activeCompletion && (
        <div className="script-completions" role="listbox" aria-label="補完候補">
          {activeCompletion.choices.map((choice, index) => (
            <button
              type="button"
              role="option"
              aria-selected={false}
              key={index}
              onClick={() => chooseCompletion(choice)}
            >
              {choice}
            </button>
          ))}
        </div>
      )}
      <label>
        スクリプト
        <textarea
          data-definition-search-key={searchKey}
          aria-label={`${labelPrefix}スクリプト`}
          className="code-editor"
          spellCheck={false}
          ref={textarea}
          readOnly={nameMode}
          disabled={disabled && !nameMode}
          value={display}
          onSelect={(event) => {
            if (!nameMode)
              selection.current = [
                event.currentTarget.selectionStart,
                event.currentTarget.selectionEnd,
              ];
          }}
          onChange={(event) => {
            if (!nameMode) {
              setCompletion(undefined);
              onChange({ text: event.target.value });
            }
          }}
          onKeyDown={(event) => {
            if (event.ctrlKey && event.key.toLowerCase() === 'n') {
              event.preventDefault();
              toggleNames();
            } else if (!nameMode && event.ctrlKey && event.key === '/') {
              event.preventDefault();
              lines('comment');
            } else if (!nameMode && event.ctrlKey && event.key.toLowerCase() === 'i') {
              event.preventDefault();
              lines('indent');
            } else if (event.ctrlKey && event.key === ' ') {
              event.preventDefault();
              complete();
            } else if (event.key === 'F3') {
              event.preventDefault();
              setFinding(true);
              findNext();
            } else if (event.key === 'F7') {
              event.preventDefault();
              checkButton.current?.click();
            }
          }}
        />
      </label>
      {nameMode && (
        <small className="muted">
          読み取り専用の名称表示です。保存・構文検査は元のIDコードに対してのみ行います。
        </small>
      )}
      {notice && <p role="status">{notice}</p>}
      {syntax && (
        <div
          ref={(element) => {
            checkButton.current = element?.querySelector('button') ?? null;
          }}
        >
          <ScriptSyntaxCheck
            text={script.text}
            name={script.name}
            scriptId={script.id}
            identity={identity}
            disabled={disabled || nameMode}
            onNavigate={navigate}
          />
        </div>
      )}
      <button type="button" className="text-button danger" disabled={disabled} onClick={onDelete}>
        ルールを削除
      </button>
    </details>
  );
}
