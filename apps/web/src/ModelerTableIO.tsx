import { useEffect, useRef, useState } from 'react';
import {
  copyTableIO,
  deleteTableIO,
  externalTableIOWriteWarning,
  functionTableIO,
  newTableIOValues,
  resolveIOTable,
  saveTableIO,
  setTableIOField,
  editTableIOFieldStructure,
  procedureIOFields,
  tableIOFields,
  tableIOPositions,
  tableIOUses,
  tableIOValues,
  crudByScope,
  fieldIOUses,
  type ModelDocument,
  type TableIOUse,
  type TableIOValues,
} from '@xtea/model';

type Props = {
  document: ModelDocument;
  index: number;
  busy: boolean;
  initialIO?: string;
  initialField?: string;
  onChange: (next: ModelDocument) => void;
  navigateTable: (id: string, field?: string) => void;
};
const ops = ['C', 'R', 'U', 'D'] as const;
export function ModelerTableIO({
  document,
  index,
  busy,
  initialIO,
  initialField,
  onChange,
  navigateTable,
}: Props) {
  const ios = functionTableIO(document, index);
  const [id, select] = useState('');
  const [tableId, setTableId] = useState('');
  const [draft, setDraft] = useState<TableIOValues>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (initialIO) choose(initialIO);
  }, [initialIO]);
  const io = ios.find((item) => item.id === id);
  const fieldInput = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (io && io.id === initialIO && initialField) fieldInput.current?.focus();
  }, [io?.id, initialIO, initialField]);
  const linked = io ? tableIOFields(document, io) : undefined;
  const table = io ? resolveIOTable(document, io.attributes.TableID ?? '') : undefined;
  const selectable = document.tables.filter(
    (item) => resolveIOTable(document, item.id).status === 'found',
  );
  function run(action: () => ModelDocument) {
    if (busy) return;
    try {
      onChange(action());
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }
  function choose(nextId: string) {
    select(nextId);
    setError('');
    const selected = ios.find((item) => item.id === nextId);
    setDraft(selected ? tableIOValues(selected) : undefined);
  }
  return (
    <section className="system-editor" aria-label="テーブル入出力">
      <h3>テーブル入出力</h3>
      <label>
        入出力一覧{' '}
        <select
          aria-label="テーブル入出力を選択"
          value={id}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">選択してください</option>
          {ios.map((item) => (
            <option key={item.id} value={item.id}>
              {item.attributes.ID} — {item.attributes.TableID} {item.attributes.NameExtension}
            </option>
          ))}
        </select>
      </label>
      <label>
        追加するテーブル{' '}
        <select
          aria-label="入出力のテーブル"
          value={tableId}
          onChange={(e) => setTableId(e.target.value)}
          disabled={busy}
        >
          <option value="">選択してください</option>
          {selectable.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} ({item.id})
            </option>
          ))}
        </select>
      </label>
      <button
        className="button secondary"
        disabled={busy || !tableId}
        onClick={() =>
          run(() => {
            const values = newTableIOValues(document, index, tableId);
            const next = saveTableIO(document, index, values);
            const added = functionTableIO(next, index).find(
              (item) => !ios.some((old) => old.id === item.id),
            );
            if (added) {
              select(added.id);
              setDraft(values);
            }
            return next;
          })
        }
      >
        テーブル入出力を追加
      </button>
      {io && draft && (
        <div className="system-editor">
          {table?.status === 'found' ? (
            <p>
              テーブル:{' '}
              <button
                className="button secondary small"
                onClick={() => navigateTable(table.table.id)}
              >
                {table.table.name} ({table.table.id}) — 定義を開く
              </button>{' '}
              · PK:{' '}
              {table.table.keys.find((key) => key.type === 'PK')?.fields.join(', ') || '未定義'}
            </p>
          ) : (
            <p role="alert">
              テーブル参照が{table?.status === 'ambiguous' ? '曖昧' : '不明'}:{' '}
              {io.attributes.TableID || 'IDなし'}
            </p>
          )}
          {(['ID', 'NameExtension', 'SortKey'] as const).map((key) => (
            <label key={key}>
              {key}{' '}
              <input
                aria-label={`入出力 ${key}`}
                value={draft[key]}
                disabled={busy}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              />
            </label>
          ))}
          <label>
            Position{' '}
            <select
              aria-label="入出力 Position"
              value={draft.Position}
              disabled={busy}
              onChange={(e) => setDraft({ ...draft, Position: e.target.value })}
            >
              {!tableIOPositions.includes(draft.Position as (typeof tableIOPositions)[number]) && (
                <option value={draft.Position}>未対応: {draft.Position}</option>
              )}
              {tableIOPositions.map((value) => (
                <option key={value} value={value}>
                  {value || 'OTHER (空欄)'}
                </option>
              ))}
            </select>
          </label>
          <label>
            Descriptions{' '}
            <textarea
              aria-label="入出力 Descriptions"
              value={draft.Descriptions}
              disabled={busy}
              onChange={(e) => setDraft({ ...draft, Descriptions: e.target.value })}
            />
          </label>
          <div className="studio-toolbar">
            {ops.map((op) => (
              <label key={op}>
                <input
                  type="checkbox"
                  aria-label={`入出力 Op${op}`}
                  checked={draft[`Op${op}`] === '+'}
                  disabled={busy}
                  onChange={(e) => setDraft({ ...draft, [`Op${op}`]: e.target.checked ? '+' : '' })}
                />
                {op}
              </label>
            ))}
          </div>
          {externalTableIOWriteWarning(document, index, draft, io) && (
            <p role="alert">
              外部サブシステムのテーブルに作成・更新・削除を指定しています。サブシステム間のデータ操作を確認してください。
            </p>
          )}
          <div className="studio-toolbar">
            <button
              className="button primary"
              disabled={busy}
              onClick={() => run(() => saveTableIO(document, index, draft, io.id))}
            >
              入出力を保存
            </button>
            <button
              className="button secondary"
              disabled={busy}
              onClick={() =>
                run(() => {
                  const next = copyTableIO(document, index, io.id);
                  choose('');
                  return next;
                })
              }
            >
              入出力をコピー
            </button>
            <button
              className="button secondary"
              disabled={busy}
              onClick={() =>
                run(() => {
                  const next = deleteTableIO(document, index, io.id);
                  choose('');
                  return next;
                })
              }
            >
              入出力を削除
            </button>
          </div>
          <h4>フィールド操作指示</h4>
          <details>
            <summary>フィールド操作の配置と順序</summary>
            <ol aria-label="フィールド操作の順序">
              {procedureIOFields(document, io).map(
                (entry) =>
                  entry.kind === 'IOTableField' && (
                    <li key={entry.id}>
                      {entry.attributes.FieldID || 'IDなし'}{' '}
                      {(
                        [
                          [-1, '前へ'],
                          [1, '後へ'],
                          ['delete', '削除'],
                        ] as const
                      ).map(([operation, label]) => (
                        <button
                          key={label}
                          type="button"
                          className="button secondary small"
                          disabled={busy}
                          onClick={() =>
                            run(() =>
                              editTableIOFieldStructure(
                                document,
                                index,
                                io.id,
                                entry.attributes.FieldID ?? '',
                                operation,
                              ),
                            )
                          }
                        >
                          {entry.attributes.FieldID} の操作を{label}
                        </button>
                      ))}
                    </li>
                  ),
              )}
            </ol>
            <label>
              操作を追加する項目{' '}
              <select
                aria-label="操作を追加する項目"
                value=""
                disabled={busy}
                onChange={(e) => {
                  const field = e.target.value;
                  if (field)
                    run(() => editTableIOFieldStructure(document, index, io.id, field, 'add'));
                }}
              >
                <option value="">選択してください</option>
                {linked?.rows
                  .filter((row) => !row.ambiguous && !row.matches.length)
                  .map(({ field }) => (
                    <option key={field.id} value={field.id}>
                      {field.name} ({field.id})
                    </option>
                  ))}
              </select>
            </label>
          </details>
          {linked?.rows.map(({ field, matches, ambiguous }, rowIndex) => (
            <div key={`${field.id}:${rowIndex}`}>
              <label>
                {field.name} ({field.id}){' '}
                {ambiguous || matches.length > 1 ? (
                  <span role="alert">項目参照が重複 — 編集不可</span>
                ) : (
                  <textarea
                    ref={io.id === initialIO && field.id === initialField ? fieldInput : undefined}
                    aria-label={`項目操作 ${field.id}`}
                    value={matches[0]?.attributes.Descriptions ?? ''}
                    disabled={busy || table?.status !== 'found'}
                    onChange={(e) =>
                      run(() => setTableIOField(document, index, io.id, field.id, e.target.value))
                    }
                  />
                )}
              </label>
              {!ambiguous && table?.status === 'found' && (
                <button
                  className="button secondary small"
                  disabled={busy}
                  onClick={() => navigateTable(table.table.id, field.id)}
                >
                  項目 {field.id} へ移動
                </button>
              )}
            </div>
          ))}
          {linked?.orphaned.map((entry) => (
            <p role="alert" key={entry.id}>
              不明な項目参照: {entry.attributes.FieldID || 'IDなし'} —{' '}
              {entry.attributes.Descriptions || '空欄'} (保持中)
            </p>
          ))}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function ModelerTableUses({
  document,
  tableId,
  navigateFunction,
}: {
  document: ModelDocument;
  tableId: string;
  navigateFunction: (index: number, ioId: string) => void;
}) {
  const uses = tableIOUses(document, tableId);
  return (
    <section aria-label="テーブル利用機能">
      <h3>利用機能と CRUD</h3>
      <IOUseList document={document} uses={uses} navigateFunction={navigateFunction} />
    </section>
  );
}

export function ModelerFieldUses({
  document,
  tableId,
  fieldId,
  navigateFunction,
}: {
  document: ModelDocument;
  tableId: string;
  fieldId: string;
  navigateFunction: (index: number, ioId: string, field?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const uses = open ? fieldIOUses(document, tableId, fieldId) : undefined;
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>項目 {fieldId} の利用機能と CRUD</summary>
      {uses &&
        (uses.valid ? (
          <IOUseList
            document={document}
            uses={uses.rows}
            fieldId={fieldId}
            navigateFunction={navigateFunction}
          />
        ) : (
          <p role="alert">テーブルまたは項目の参照が不明・重複しています。</p>
        ))}
    </details>
  );
}

function IOUseList({
  document,
  uses,
  fieldId,
  navigateFunction,
}: {
  document: ModelDocument;
  uses: (TableIOUse & { instruction?: string; ambiguousInstruction?: boolean })[];
  fieldId?: string;
  navigateFunction: (index: number, ioId: string, field?: string) => void;
}) {
  const summary = crudByScope(uses);
  return (
    <>
      <p>
        CRUD集計（内部 / 外部）: {summary.internal || '—'} / {summary.external || '—'}
      </p>
      {!uses.length && <p>利用機能はありません。</p>}
      <ul>
        {uses.map(
          ({
            io,
            owners,
            internal,
            operations,
            targetStatus,
            instruction,
            ambiguousInstruction,
          }) => (
            <li key={io.id}>
              {owners.length === 1 && targetStatus === 'found' ? (
                <button
                  className="button secondary small"
                  onClick={() => navigateFunction(owners[0]!, io.id, fieldId)}
                >
                  {document.functions[owners[0]!]!.name} ({document.functions[owners[0]!]!.id}) / IO{' '}
                  {io.attributes.ID}
                </button>
              ) : (
                <span role="alert">
                  機能またはテーブルの参照が
                  {owners.length > 1 || targetStatus === 'ambiguous' ? '曖昧' : '不明'} / IO{' '}
                  {io.attributes.ID}
                </span>
              )}{' '}
              · {internal === undefined ? '所属不明' : internal ? '内部利用' : '外部利用'} ·{' '}
              {operations || 'CRUD未指定'}
              {io.attributes.Position && ` · ${io.attributes.Position}`}
              {internal === false &&
                owners.length === 1 &&
                (() => {
                  const fn = document.functions[owners[0]!]!;
                  const group = fn.group || fn.attributes.SubsystemID;
                  return ` · ${document.groups.find((item) => item.id === group)?.name || group || '未割当'}`;
                })()}
              {fieldId &&
                (ambiguousInstruction ? (
                  <span role="alert"> · 操作指示が重複しています</span>
                ) : (
                  ` · ${instruction || '項目操作未指定'}`
                ))}
              {(['OpC', 'OpR', 'OpU', 'OpD'] as const).some(
                (key) => io.attributes[key] && io.attributes[key] !== '+',
              ) && <span role="alert"> · 未対応のCRUDフラグがあります</span>}
            </li>
          ),
        )}
      </ul>
    </>
  );
}
