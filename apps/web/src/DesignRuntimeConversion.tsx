import { useState } from 'react';
import {
  applyDesignConversion,
  planDesignConversion,
  designFunctionRuntimeId,
  modelerRuntimeTableId,
  type ApplicationDefinition,
  type DesignConversionPlan,
} from '@xtea/model';
import { Modal, Notice } from './components';

/** Same draft operation from Modeler and Editor. No save/apply or runtime session effects. */
export function DesignRuntimeConversion({
  definition,
  selectedDocument,
  busy,
  onConfirm,
}: {
  definition: ApplicationDefinition;
  selectedDocument: string;
  busy: boolean;
  onConfirm: (next: ApplicationDefinition, runtimeDocument: string) => void;
}) {
  const [selection, setSelection] = useState<{
    design: string;
    target: string;
    newId: string;
    tables: string[];
    tableIds: Record<string, string>;
    functions: string[];
    functionIds: Record<string, string>;
  }>();
  const [plan, setPlan] = useState<DesignConversionPlan>();
  const [error, setError] = useState('');
  const designs = definition.documents.filter((doc) => doc.kind === 'design');
  const design = designs.find((doc) => doc.id === selection?.design);
  const close = () => {
    setSelection(undefined);
    setPlan(undefined);
    setError('');
  };
  return (
    <>
      <button
        className="text-button"
        disabled={busy || !designs.length}
        onClick={() => {
          const doc = designs.find((doc) => doc.id === selectedDocument) ?? designs[0]!;
          const prior = definition.designConversions?.find(
            (record) => record.designDocument === doc.id,
          );
          setSelection({
            design: doc.id,
            target: prior?.runtimeDocument ?? '',
            newId: crypto.randomUUID(),
            tables: doc.tables.map((table) => table.id),
            tableIds: Object.fromEntries(
              doc.tables.map((table) => [
                table.id,
                prior?.entries.find(
                  (entry) => entry.kind === 'table' && entry.designTable === table.id,
                )?.runtimeId ?? modelerRuntimeTableId(doc, table),
              ]),
            ),
            functions: [],
            functionIds: Object.fromEntries(
              doc.functions.map((fn) => [
                fn.id,
                prior?.entries.find(
                  (entry) => entry.kind === 'function' && entry.designId === fn.id,
                )?.runtimeId ?? designFunctionRuntimeId(doc, fn),
              ]),
            ),
          });
          setPlan(undefined);
          setError('');
        }}
      >
        設計から実行定義へ
      </button>
      {selection && (
        <Modal title="設計から実行定義へ" busy={busy} onClose={close} width={1000}>
          <p>
            設計はそのまま残します。確認後も下書きだけを変更します。データへの反映は保存後の「実行に適用」で行います。
          </p>
          {error && <Notice>{error}</Notice>}
          <fieldset disabled={busy || !!plan}>
            <label>
              変換元の設計モデル
              <select
                aria-label="変換元の設計モデル"
                value={selection.design}
                onChange={(event) => {
                  const doc = designs.find((doc) => doc.id === event.target.value)!;
                  const prior = definition.designConversions?.find(
                    (record) => record.designDocument === doc.id,
                  );
                  setSelection({
                    ...selection,
                    design: doc.id,
                    target: prior?.runtimeDocument ?? '',
                    tables: doc.tables.map((table) => table.id),
                    tableIds: Object.fromEntries(
                      doc.tables.map((table) => [
                        table.id,
                        prior?.entries.find(
                          (entry) => entry.kind === 'table' && entry.designTable === table.id,
                        )?.runtimeId ?? modelerRuntimeTableId(doc, table),
                      ]),
                    ),
                    functions: [],
                    functionIds: Object.fromEntries(
                      doc.functions.map((fn) => [
                        fn.id,
                        prior?.entries.find(
                          (entry) => entry.kind === 'function' && entry.designId === fn.id,
                        )?.runtimeId ?? designFunctionRuntimeId(doc, fn),
                      ]),
                    ),
                  });
                }}
              >
                {designs.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              変換先の実行定義
              <select
                aria-label="変換先の実行定義"
                value={selection.target}
                onChange={(event) => setSelection({ ...selection, target: event.target.value })}
              >
                <option value="">新しい実行定義を作成</option>
                {definition.documents
                  .filter((doc) => doc.kind === 'runtime')
                  .map((doc) => (
                    <option key={doc.id} value={doc.id}>
                      {doc.name}
                    </option>
                  ))}
              </select>
            </label>
            <fieldset>
              <legend>変換する設計テーブル（関連の両端を選択）</legend>
              {design?.tables.map((table, index) => (
                <div key={index}>
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={selection.tables.includes(table.id)}
                      onChange={(event) =>
                        setSelection({
                          ...selection,
                          tables: event.target.checked
                            ? [...selection.tables, table.id]
                            : selection.tables.filter((id) => id !== table.id),
                        })
                      }
                    />
                    {table.id} / {table.name}
                  </label>
                  <label>
                    実行テーブルID
                    <input
                      aria-label={table.id + ' の実行テーブルID'}
                      value={selection.tableIds[table.id] ?? ''}
                      onChange={(event) =>
                        setSelection({
                          ...selection,
                          tableIds: { ...selection.tableIds, [table.id]: event.target.value },
                        })
                      }
                    />
                  </label>
                </div>
              ))}
            </fieldset>
            {!!design?.functions.length && (
              <fieldset>
                <legend>変換する設計機能（任意・型とPrimary/Header/Detailを検査）</legend>
                {design.functions.map((fn, index) => (
                  <div key={index}>
                    <label>
                      <input
                        type="checkbox"
                        checked={selection.functions.includes(fn.id)}
                        onChange={(event) =>
                          setSelection({
                            ...selection,
                            functions: event.target.checked
                              ? [...selection.functions, fn.id]
                              : selection.functions.filter((id) => id !== fn.id),
                          })
                        }
                      />
                      {fn.id} / {fn.name}
                    </label>
                    <label>
                      実行機能ID
                      <input
                        aria-label={fn.id + ' の実行機能ID'}
                        value={selection.functionIds[fn.id] ?? ''}
                        onChange={(event) =>
                          setSelection({
                            ...selection,
                            functionIds: { ...selection.functionIds, [fn.id]: event.target.value },
                          })
                        }
                      />
                    </label>
                  </div>
                ))}
              </fieldset>
            )}
            <button
              className="button secondary"
              disabled={!selection.tables.length && !selection.functions.length}
              onClick={() => {
                setPlan(
                  planDesignConversion(definition, {
                    designDocument: selection.design,
                    runtimeDocument: selection.target || selection.newId,
                    tables: selection.tables,
                    tableIds: selection.tableIds,
                    functions: selection.functions,
                    functionIds: selection.functionIds,
                  }),
                );
                setError('');
              }}
            >
              変換内容を確認
            </button>
          </fieldset>
          {plan && (
            <section aria-label="設計変換プレビュー">
              <h3>変換計画</h3>
              <p>
                出自: {design?.name} / {plan.request.designDocument} / SHA-256:{' '}
                {design?.sourceHash || 'Web作成（原本なし）'}
              </p>
              <p>
                実行文書: {plan.request.runtimeDocument} / {plan.differences.length} 件の差分
              </p>
              <details open>
                <summary>設計と実行の対応 {plan.entries.length}件</summary>
                <ul>
                  {plan.entries.map((entry, index) => (
                    <li key={index}>
                      <code>
                        {entry.kind}: {entry.designTable}/{entry.designId} → {entry.runtimeTable}/
                        {entry.runtimeId}
                      </code>
                      {entry.sourceNodeId
                        ? '（元ノード: ' + entry.sourceNodeId + '）'
                        : '（Web設計）'}
                      {entry.retained && '（設計から除去・以前の対応を保持）'}
                    </li>
                  ))}
                </ul>
              </details>
              <ul>
                {plan.differences.map((change, index) => (
                  <li key={index}>
                    <strong>
                      {change.action === 'added'
                        ? '追加'
                        : change.action === 'changed'
                          ? '変更'
                          : '設計から除去・実行は保持'}
                    </strong>{' '}
                    <code>{change.path}</code>
                    <details>
                      <summary>変更前 → 変更後</summary>
                      <pre>
                        {change.before || 'なし'}
                        {'\n→\n'}
                        {change.after || 'なし（実行には残します）'}
                      </pre>
                    </details>
                  </li>
                ))}
              </ul>
              {!plan.differences.length && (
                <p>実行定義の差分はありません。対応と出自だけを確認します。</p>
              )}
              {plan.issues.length > 0 && (
                <div role="alert">
                  <h3>変換の確認事項</h3>
                  <ul>
                    {plan.issues.map((issue, index) => (
                      <li key={index}>
                        <code>{issue.target}</code> {issue.severity}: {issue.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {plan.notes.length > 0 && (
                <details>
                  <summary>変換しない設計情報・仕様差 {plan.notes.length}件</summary>
                  <ul>
                    {plan.notes.map((note, index) => (
                      <li key={index}>
                        <code>{note.path}</code> {note.message}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => {
                  setPlan(undefined);
                  setError('');
                }}
              >
                選択・設計の確認に戻る
              </button>
              <button
                className="button primary"
                disabled={busy || plan.issues.some((issue) => issue.severity === 'error')}
                onClick={() => {
                  try {
                    const next = applyDesignConversion(definition, plan);
                    onConfirm(next, plan.request.runtimeDocument);
                    close();
                  } catch (error) {
                    setError(String(error));
                  }
                }}
              >
                変換を下書きに反映
              </button>
            </section>
          )}
          <button className="button secondary" disabled={busy} onClick={close}>
            変換をキャンセル
          </button>
        </Modal>
      )}
    </>
  );
}
