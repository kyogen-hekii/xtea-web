import { useEffect, useState } from 'react';
import { ModelerProcedureLinks } from './ModelerProcedureLinks';
import {
  addProtocolAction,
  deleteProtocolAction,
  editProtocolAction,
  moveProtocolAction,
  pasteProtocolAction,
  protocolDescription,
  protocolOf,
  type ModelDocument,
  type ProtocolMove,
} from '@xtea/model';

export type ProtocolClipboard = { taskId: string; id: string; subtree: boolean };
export function ModelerProtocol({
  document,
  projectId,
  taskId,
  busy,
  onChange,
  clipboard,
  onClipboard,
  initialActionId,
  onNavigateFunction,
}: {
  document: ModelDocument;
  projectId: string;
  taskId: string;
  busy: boolean;
  onChange: (next: ModelDocument) => void;
  clipboard?: ProtocolClipboard;
  onClipboard: (clipboard: ProtocolClipboard) => void;
  initialActionId?: string;
  onNavigateFunction: (index: number, ioId?: string) => void;
}) {
  const [selected, setSelected] = useState<string>();
  const [draft, setDraft] = useState<{ Label: string; ExecuteIf: string; Descriptions: string }>();
  const [error, setError] = useState('');
  const protocol = protocolOf(document, taskId);
  useEffect(() => {
    const initial = protocol.rows.find((item) => item.action.id === initialActionId)?.action;
    setSelected(initial?.id);
    setDraft(
      initial
        ? {
            Label: initial.attributes.Label ?? '',
            ExecuteIf: initial.attributes.ExecuteIf ?? '',
            Descriptions: protocolDescription(initial),
          }
        : undefined,
    );
    setError('');
    // A newly mounted inspector initializes navigation once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId, initialActionId]);
  const row = protocol.rows.find((item) => item.action.id === selected);
  function choose(id: string) {
    const entry = protocol.rows.find((item) => item.action.id === id)!.action;
    setSelected(id);
    setDraft({
      Label: entry.attributes.Label ?? '',
      ExecuteIf: entry.attributes.ExecuteIf ?? '',
      Descriptions: protocolDescription(entry),
    });
    setError('');
  }
  function run(operation: () => ModelDocument, after?: () => void) {
    if (busy) return;
    try {
      const next = operation();
      onChange(next);
      after?.();
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }
  const locked = busy || !!protocol.diagnostics.length;
  return (
    <section aria-label="プロトコル" className="modeler-protocol">
      <h3>プロトコル</h3>
      <p className="muted">
        SortKey
        順の階層。右へは直前の兄弟の子、左へは親の次の兄弟へ移します。コピーは9件で切り詰めず全件を複製します。
      </p>
      {protocol.diagnostics.map((message, index) => (
        <p role="status" key={index}>
          {message}（元定義を保持。修正まで操作できません）
        </p>
      ))}
      <button
        className="button secondary"
        disabled={locked}
        onClick={() =>
          run(() => {
            const result = addProtocolAction(document, taskId);
            chooseAfter(result.id, result.document);
            return result.document;
          })
        }
      >
        最上位アクションを追加
      </button>
      <ol aria-label="プロトコル一覧" style={{ paddingLeft: '1.5rem' }}>
        {protocol.rows.map((item) => (
          <li
            key={item.action.id}
            style={{ marginLeft: `${Math.min(Math.max(item.level, 0), 20) * 1.25}rem` }}
          >
            <button
              className="button secondary small"
              aria-pressed={selected === item.action.id}
              onClick={() => choose(item.action.id)}
            >
              {item.action.attributes.ExecuteIf
                ? `${item.action.attributes.ExecuteIf} ならば、`
                : ''}
              {item.action.attributes.Label || '名称なし'}
              {item.associationCount ? ` ＊ (${item.associationCount})` : ''}
            </button>{' '}
            {selected === item.action.id && !locked && (
              <span>
                {(['up', 'down', 'indent', 'outdent'] as ProtocolMove[]).map((direction) => (
                  <button
                    key={direction}
                    aria-label={`アクションを${{ up: '上', down: '下', indent: '右', outdent: '左' }[direction]}へ`}
                    disabled={busy}
                    onClick={() =>
                      run(() => moveProtocolAction(document, taskId, item.action.id, direction))
                    }
                  >
                    {{ up: '↑', down: '↓', indent: '→', outdent: '←' }[direction]}
                  </button>
                ))}{' '}
                <button
                  onClick={() =>
                    run(() => {
                      const result = addProtocolAction(document, taskId, item.action.id);
                      chooseAfter(result.id, result.document);
                      return result.document;
                    })
                  }
                >
                  子を追加
                </button>{' '}
                <button onClick={() => onClipboard({ taskId, id: item.action.id, subtree: false })}>
                  単体をコピー
                </button>{' '}
                <button onClick={() => onClipboard({ taskId, id: item.action.id, subtree: true })}>
                  下位もコピー
                </button>{' '}
                <button
                  onClick={() =>
                    run(
                      () => deleteProtocolAction(document, taskId, item.action.id),
                      () => {
                        setSelected(undefined);
                        setDraft(undefined);
                      },
                    )
                  }
                >
                  下位を含め削除
                </button>
              </span>
            )}
          </li>
        ))}
      </ol>
      {clipboard && (
        <button
          disabled={locked}
          onClick={() =>
            run(() => {
              const result = pasteProtocolAction(
                document,
                clipboard.taskId,
                clipboard.id,
                taskId,
                selected,
                clipboard.subtree,
              );
              chooseAfter(result.id, result.document);
              return result.document;
            })
          }
        >
          選択アクションの子に貼り付け（未選択なら最上位）
        </button>
      )}
      {row && draft && (
        <div aria-label="アクションの編集">
          <p>
            SortKey: {row.action.attributes.SortKey} / IndentLevel:{' '}
            {row.action.attributes.IndentLevel}
          </p>
          {(['Label', 'ExecuteIf', 'Descriptions'] as const).map((name) => (
            <label key={name}>
              {name}
              {name === 'Descriptions' ? (
                <textarea
                  aria-label={`アクション${name}`}
                  disabled={locked}
                  value={draft[name]}
                  onChange={(event) => setDraft({ ...draft, [name]: event.target.value })}
                />
              ) : (
                <input
                  aria-label={`アクション${name}`}
                  disabled={locked}
                  value={draft[name]}
                  onChange={(event) => setDraft({ ...draft, [name]: event.target.value })}
                />
              )}
            </label>
          ))}
          <button
            disabled={locked}
            onClick={() => run(() => editProtocolAction(document, taskId, row.action.id, draft))}
          >
            アクションを確定
          </button>{' '}
          <button
            onClick={() => {
              setSelected(undefined);
              setDraft(undefined);
              setError('');
            }}
          >
            アクションを取消
          </button>
          {row.associationCount > 0 && (
            <p role="status">機能・入出力関連 {row.associationCount} 件</p>
          )}
          <ModelerProcedureLinks
            document={document}
            projectId={projectId}
            taskId={taskId}
            actionId={row.action.id}
            busy={busy}
            locked={locked}
            onChange={onChange}
            onNavigateFunction={onNavigateFunction}
          />
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
  function chooseAfter(id: string, next: ModelDocument) {
    const entry = protocolOf(next, taskId).rows.find((item) => item.action.id === id)!.action;
    setSelected(id);
    setDraft({
      Label: entry.attributes.Label ?? '',
      ExecuteIf: entry.attributes.ExecuteIf ?? '',
      Descriptions: protocolDescription(entry),
    });
  }
}
