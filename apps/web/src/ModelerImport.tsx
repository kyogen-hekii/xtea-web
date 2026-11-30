import { useEffect, useRef, useState } from 'react';
import {
  defaultAuditFields,
  LEGACY_FILE_LIMIT,
  nativeDefinitionsOf,
  type ModelDocument,
  type ModelerBulkList,
  type ModelerImportPreview,
  type modelerMergeOptions,
} from '@xtea/model';
import { api, errorMessage, readResponse } from './api';
import { LiveStatus, Modal, ScrollRegion } from './components';
import { encodeFile } from './ImportProject';

export const modelerImportTitles = {
  bulk: '一覧追加・TXT更新',
  sql: 'SQLから設計定義を作成',
  merge: '別モデルの要素を取り込む',
};
type Mode = keyof typeof modelerImportTitles;
type Options = ReturnType<typeof modelerMergeOptions>;
const bulkKinds: Record<ModelerBulkList['kind'], string> = {
  subsystem: 'サブシステム',
  table: 'テーブル',
  field: '項目',
  function: '設計機能',
  Role: '職種',
  Task: '担当業務',
  SubjectArea: '業務フロー',
};
const mergeKinds = {
  ...bulkKinds,
  domain: 'データタイプ',
  relationship: '関連',
  department: '部門',
  'task-type': '業務タイプ',
  role: '職種',
  task: '担当業務',
  flow: '業務フロー',
};
const optionId = (option: Options[number]) => `${option.kind}:${option.index}`;

function saveLog(entries: ModelerImportPreview['log'], source?: string) {
  const body = [
    source && `source: ${source}`,
    ...entries.map(
      ({ level, line, message }) => `${level}${line ? ` (line ${line})` : ''}: ${message}`,
    ),
  ]
    .filter(Boolean)
    .join('\n');
  const url = URL.createObjectURL(new Blob([body], { type: 'text/plain;charset=utf-8' }));
  const link = window.document.createElement('a');
  link.href = url;
  link.download = 'modeler-import.log';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function ModelerLastMergeLog({
  log,
}: {
  log: NonNullable<ModelDocument['modelerMergeLog']>;
}) {
  return (
    <details>
      <summary>最後に反映した取り込みログ</summary>
      <p>取り込み元: {log.source}</p>
      <ul style={{ maxHeight: '12rem', overflow: 'auto' }}>
        {log.entries.map((item, index) => (
          <li key={index}>
            {item.level === 'warning' ? '注意: ' : ''}
            {item.message}
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="button secondary"
        onClick={() => saveLog(log.entries, log.source)}
      >
        反映済みログを保存
      </button>
    </details>
  );
}

export function ModelerImport({
  mode,
  projectId,
  document,
  busy,
  onChange,
  onClose,
}: {
  mode: Mode;
  projectId: string;
  document: ModelDocument;
  busy: boolean;
  onChange: (document: ModelDocument) => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<ModelerBulkList['kind']>('table');
  const [parent, setParent] = useState('');
  const [bulkMode, setBulkMode] = useState<ModelerBulkList['mode']>('update');
  const [domains, setDomains] = useState(true);
  const [hideFields, setHideFields] = useState(defaultAuditFields);
  const [text, setText] = useState('');
  const [encoding, setEncoding] = useState('utf-8');
  const [source, setSource] = useState<{
    file: { name: string; base64: string };
    options: Options;
    warnings: string[];
  }>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [view, setView] = useState<{ base: ModelDocument; result: ModelerImportPreview }>();
  const [error, setError] = useState('');
  const [waiting, setWaiting] = useState(false);
  const request = useRef(0);
  const locked = busy || waiting;
  const roles = nativeDefinitionsOf(document).entries.filter((item) => item.kind === 'Role');
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );

  function invalidate() {
    setView(undefined);
    setError('');
  }
  async function run<T>(fn: () => Promise<T>, accept: (result: T) => void) {
    if (locked) return;
    const current = ++request.current;
    invalidate();
    setWaiting(true);
    try {
      const result = await fn();
      if (current === request.current) accept(result);
    } catch (cause) {
      if (current === request.current) setError(errorMessage(cause));
    } finally {
      if (current === request.current) setWaiting(false);
    }
  }
  const route = api.api.projects[':id'].modeler['import-preview'];
  async function choose(file: File) {
    if (mode !== 'merge') {
      await run(async () => {
        if (file.size > 800_000) throw new Error('テキストファイルが大きすぎます。');
        return new TextDecoder(encoding, { fatal: true }).decode(await file.arrayBuffer());
      }, setText);
      return;
    }
    setSource(undefined);
    setChosen([]);
    await run(async () => {
      if (file.size > LEGACY_FILE_LIMIT) throw new Error('ファイルは5MB以内で選んでください。');
      const encoded = { name: file.name, base64: await encodeFile(file) };
      const reply = await readResponse(
        await route.$post({
          param: { id: projectId },
          json: { operation: 'inspect', file: encoded },
        }),
      );
      if (reply.operation !== 'inspect') throw new Error('取り込み元の定義を読めません。');
      return { file: encoded, options: reply.options, warnings: reply.warnings };
    }, setSource);
  }
  function preview() {
    const base = document;
    const json =
      mode === 'bulk'
        ? { operation: 'bulk' as const, document, input: { kind, parent, mode: bulkMode, text } }
        : mode === 'sql'
          ? {
              operation: 'sql' as const,
              document,
              input: { group: parent, domains, hideFields, text },
            }
          : source && {
              operation: 'merge' as const,
              document,
              file: source.file,
              selection: source.options
                .filter((item) => chosen.includes(optionId(item)))
                .map(({ kind, index }) => ({ kind, index })),
            };
    if (!json) return;
    void run(
      async () => {
        const result = await readResponse(await route.$post({ param: { id: projectId }, json }));
        if (result.operation === 'inspect') throw new Error('取り込みプレビューを取得できません。');
        return result;
      },
      (result) => setView({ base, result }),
    );
  }
  const needsParent = mode === 'sql' || ['field', 'Task'].includes(kind);
  const previewUnavailable =
    locked || (mode === 'merge' ? !chosen.length : !text.trim() || (needsParent && !parent));
  return (
    <Modal title={modelerImportTitles[mode]} onClose={onClose} width={720}>
      <p>プレビューを確認して編集中の設計に反映します。プロジェクトへの保存は別操作です。</p>
      <fieldset disabled={locked} className="system-editor">
        {mode === 'bulk' && (
          <>
            <label>
              一覧の種類{' '}
              <select
                value={kind}
                onChange={(event) => {
                  setKind(event.target.value as ModelerBulkList['kind']);
                  setParent('');
                  invalidate();
                }}
              >
                {Object.entries(bulkKinds).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              一覧の処理{' '}
              <select
                value={bulkMode}
                onChange={(event) => {
                  setBulkMode(event.target.value as ModelerBulkList['mode']);
                  invalidate();
                }}
              >
                <option value="update">TXT 追加・更新</option>
                <option value="add">一覧追加のみ</option>
              </select>
            </label>
            <p>
              1行ごとに ID、名称、説明（任意）をタブで区切ります。既存定義は可視 ID
              を優先し、見つからなければ名称で照合します。
            </p>
          </>
        )}
        {(mode === 'sql' ||
          (mode === 'bulk' && ['table', 'field', 'function', 'Task'].includes(kind))) && (
          <label>
            取り込み先{' '}
            <select
              value={parent}
              onChange={(event) => {
                setParent(event.target.value);
                invalidate();
              }}
            >
              <option value="">{needsParent ? '選択してください' : '未割当'}</option>
              {mode === 'sql' || !['field', 'Task'].includes(kind)
                ? document.groups.map((group, index) => (
                    <option key={index} value={group.id}>
                      {group.name} ({group.id})
                    </option>
                  ))
                : kind === 'field'
                  ? document.tables.map((table, index) => (
                      <option key={index} value={table.id}>
                        {table.name} ({table.code || table.id})
                      </option>
                    ))
                  : roles.map((role) => (
                      <option key={role.id} value={role.id}>
                        {role.attributes.Name} ({role.attributes.SortKey || role.attributes.ID})
                      </option>
                    ))}
            </select>
          </label>
        )}
        {mode === 'sql' && (
          <>
            <p>
              CREATE TABLE 文をセミコロンで区切って入力してください。同じ入力で作成するテーブルには
              ALTER TABLE … ADD FOREIGN KEY も使えます。SQL は実行しません。
            </p>
            <label>
              <input
                type="checkbox"
                checked={domains}
                onChange={(event) => {
                  setDomains(event.target.checked);
                  invalidate();
                }}
              />
              型ごとに共有データタイプを作成・再利用
            </label>
            <label>
              図から隠す項目名（カンマ区切り）{' '}
              <input
                value={hideFields}
                onChange={(event) => {
                  setHideFields(event.target.value);
                  invalidate();
                }}
              />
            </label>
          </>
        )}
        <label>
          {mode === 'merge' ? '取り込み元 .xead' : '取り込みテキストファイル'}{' '}
          <input
            type="file"
            accept={mode === 'merge' ? '.xead' : mode === 'sql' ? '.sql,.txt' : '.tsv,.txt'}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void choose(file);
            }}
          />
        </label>
        {mode !== 'merge' && (
          <>
            <label>
              文字コード{' '}
              <select value={encoding} onChange={(event) => setEncoding(event.target.value)}>
                <option value="utf-8">UTF-8</option>
                <option value="shift_jis">Shift_JIS (Windows)</option>
              </select>
            </label>
            <label>
              {mode === 'sql' ? 'CREATE TABLE SQL' : '一覧 TSV'}{' '}
              <textarea
                rows={9}
                maxLength={mode === 'sql' ? 100_000 : 200_000}
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  invalidate();
                }}
              />
            </label>
          </>
        )}
        {mode === 'merge' && source && (
          <>
            <p>
              {source.file.name} — {source.options.length} 件
            </p>
            {!source.options.length && <p role="status">選択可能な設計要素がありません。</p>}
            <p>
              サブシステム・データタイプ・テーブル・設計機能・関連・職種・業務・業務フローなどを選べます。未選択の参照先は自動取り込みしません。既存の業務フローには図形を追記します。
            </p>
            {source.warnings.length > 0 && (
              <details>
                <summary>取り込み元の診断 ({source.warnings.length})</summary>
                <ul>
                  {source.warnings.map((warning, index) => (
                    <li key={index}>{warning}</li>
                  ))}
                </ul>
              </details>
            )}
            <ScrollRegion label="選択可能な設計要素" className="modeler-import-scroll">
              {source.options.map((option) => (
                <label key={optionId(option)}>
                  <input
                    type="checkbox"
                    checked={chosen.includes(optionId(option))}
                    onChange={(event) => {
                      setChosen(
                        event.target.checked
                          ? [...chosen, optionId(option)]
                          : chosen.filter((key) => key !== optionId(option)),
                      );
                      invalidate();
                    }}
                  />{' '}
                  {mergeKinds[option.kind]}: {option.code || '(ID なし)'} — {option.name}
                  {'group' in option && option.group && ` [${option.group}]`}
                </label>
              ))}
            </ScrollRegion>
          </>
        )}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <LiveStatus
        message={
          waiting
            ? '取り込み内容を確認中…'
            : view
              ? `取り込み結果: ${view.result.log.length} 件。`
              : source
                ? `選択可能な設計要素: ${source.options.length} 件。`
                : ''
        }
      />
      <button
        className="button secondary"
        onClick={() => {
          if (!previewUnavailable) preview();
        }}
        aria-disabled={previewUnavailable}
      >
        取り込みプレビュー
      </button>
      {view && (
        <ScrollRegion label="取り込み結果" className="modeler-import-scroll">
          <ul>
            {view.result.log.map((item, index) => (
              <li key={index}>
                {item.line ? `${item.line} 行: ` : ''}
                {item.level === 'error' ? 'エラー: ' : item.level === 'warning' ? '注意: ' : ''}
                {item.message}
              </li>
            ))}
          </ul>
          <button className="button secondary" onClick={() => saveLog(view.result.log)}>
            取り込みログを保存
          </button>
          {!view.result.document && (
            <p role="alert">エラーがあるため反映できません。設計は変更されていません。</p>
          )}
          {view.base !== document && (
            <p role="alert">設計が変更されました。再度プレビューしてください。</p>
          )}
        </ScrollRegion>
      )}
      <div className="studio-toolbar">
        <button className="button secondary" onClick={onClose}>
          取り込みを取消
        </button>
        <button
          className="button primary"
          disabled={locked || !view?.result.document || view.base !== document}
          onClick={() => {
            if (locked || !view?.result.document || view.base !== document) return;
            onChange(view.result.document);
            onClose();
          }}
        >
          設計に反映
        </button>
      </div>
    </Modal>
  );
}
