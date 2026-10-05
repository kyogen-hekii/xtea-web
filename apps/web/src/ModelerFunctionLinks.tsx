import { useState } from 'react';
import {
  changeFunctionCall,
  externalFunctionUses,
  functionCallers,
  functionCalls,
  functionCallHierarchy,
  functionTaskUses,
  moveFunctionCall,
  removeFunctionCall,
  type CallBranch,
  type ModelDocument,
} from '@xtea/model';

function Tree({ node, navigate }: { node: CallBranch; navigate: (index: number) => void }) {
  return (
    <li>
      {node.index === undefined ? (
        `${node.id || 'IDなし'} — ${node.status === 'ambiguous' ? '参照先が曖昧' : '参照先が不明'}`
      ) : (
        <button className="button secondary small" onClick={() => navigate(node.index!)}>
          {node.name || node.id} ({node.id})
        </button>
      )}
      {node.event && ` · 起動イベント: ${node.event}`}
      {node.recursive && ' · 再帰'}
      {node.truncated && ' · 展開上限'}
      {node.children.length > 0 && (
        <ul>
          {node.children.map((child, i) => (
            <Tree key={i} node={child} navigate={navigate} />
          ))}
        </ul>
      )}
    </li>
  );
}
export function ModelerFunctionLinks({
  document,
  index,
  onChange,
  navigate,
  navigateTask,
  busy,
}: {
  document: ModelDocument;
  index: number;
  onChange: (next: ModelDocument) => void;
  navigate: (index: number) => void;
  navigateTask: (taskId: string, actionId?: string) => void;
  busy: boolean;
}) {
  const [target, setTarget] = useState('');
  const [event, setEvent] = useState('');
  const [error, setError] = useState('');
  const fn = document.functions[index]!;
  const calls = functionCalls(document, index);
  function run(action: () => ModelDocument) {
    if (busy) return;
    try {
      onChange(action());
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }
  return (
    <section className="system-editor" aria-label="設計機能の呼出関係">
      <h3>この機能が利用する機能</h3>
      <ul aria-label="呼出先一覧">
        {calls.map(({ entry, target: resolved }, i) => (
          <li key={entry.id}>
            {resolved.status === 'found' ? (
              <button className="button secondary small" onClick={() => navigate(resolved.index)}>
                {document.functions[resolved.index]!.name} ({entry.attributes.FunctionID})
              </button>
            ) : (
              <span>
                {entry.attributes.FunctionID || 'IDなし'} —{' '}
                {resolved.status === 'missing' ? '参照先が不明' : '参照先が曖昧'}
              </span>
            )}{' '}
            <input
              aria-label={`起動イベント ${i + 1}`}
              value={entry.attributes.LaunchEvent ?? ''}
              disabled={busy}
              onChange={(e) =>
                run(() =>
                  changeFunctionCall(
                    document,
                    index,
                    entry.id,
                    entry.attributes.FunctionID ?? '',
                    e.target.value,
                  ),
                )
              }
            />
            <button
              aria-label={`呼出先 ${i + 1} を上へ`}
              disabled={busy || i === 0}
              onClick={() => run(() => moveFunctionCall(document, index, entry.id, -1))}
            >
              ↑
            </button>
            <button
              aria-label={`呼出先 ${i + 1} を下へ`}
              disabled={busy || i === calls.length - 1}
              onClick={() => run(() => moveFunctionCall(document, index, entry.id, 1))}
            >
              ↓
            </button>
            <button
              aria-label={`呼出先 ${i + 1} を解除`}
              disabled={busy}
              onClick={() => run(() => removeFunctionCall(document, index, entry.id))}
            >
              解除
            </button>
          </li>
        ))}
      </ul>
      <label>
        呼出先{' '}
        <select
          aria-label="呼出先を選択"
          value={target}
          disabled={busy}
          onChange={(e) => setTarget(e.target.value)}
        >
          <option value="">機能を選択</option>
          {document.functions
            .map((item, i) => ({ item, i }))
            .filter(({ item }) => document.functions.filter((fn) => fn.id === item.id).length === 1)
            .map(({ item, i }) => (
              <option key={i} value={item.id}>
                {item.name} ({item.id})
              </option>
            ))}
        </select>
      </label>
      <label>
        起動イベント{' '}
        <input
          aria-label="新しい起動イベント"
          value={event}
          disabled={busy}
          onChange={(e) => setEvent(e.target.value)}
        />
      </label>
      <button
        className="button secondary"
        disabled={busy || !target}
        onClick={() =>
          run(() => {
            const next = changeFunctionCall(document, index, undefined, target, event);
            setTarget('');
            setEvent('');
            return next;
          })
        }
      >
        呼出先を追加
      </button>
      <h3>この機能を利用する機能（表示専用）</h3>
      <ul aria-label="呼出元一覧">
        {functionCallers(document, index).map(({ entry, owners, targetStatus }) => (
          <li key={entry.id}>
            {owners.length === 1 ? (
              <button className="button secondary small" onClick={() => navigate(owners[0]!)}>
                {document.functions[owners[0]!]!.name} ({document.functions[owners[0]!]!.id})
              </button>
            ) : (
              `呼出元が${owners.length ? '曖昧' : '不明'} (${entry.parentId})`
            )}
            {targetStatus === 'ambiguous' && ' · 呼出先IDが曖昧'}
            {entry.attributes.LaunchEvent && ` · ${entry.attributes.LaunchEvent}`}
          </li>
        ))}
      </ul>
      <h3>この機能を利用する業務（表示専用）</h3>
      <ul aria-label="利用業務一覧">
        {functionTaskUses(document, index).map(
          ({ entry, action, task, role, association, targetStatus, ioStatus }) => (
            <li key={entry.id}>
              {task &&
              role &&
              targetStatus === 'found' &&
              (ioStatus === 'found' || ioStatus === 'function') ? (
                <button
                  className="button secondary small"
                  onClick={() => navigateTask(task.id, action?.id)}
                >
                  {task.attributes.Name || task.attributes.ID} ({task.attributes.ID})
                </button>
              ) : (
                <span>
                  {targetStatus === 'ambiguous'
                    ? '機能IDが曖昧'
                    : ioStatus === 'ambiguous'
                      ? '入出力IDが曖昧'
                      : ioStatus === 'missing'
                        ? '入出力IDが不明'
                        : '業務または職種が不明・曖昧'}
                </span>
              )}
              {' · '}
              {association}
              {action?.kind === 'TaskAction' && ` · ${action.attributes.Label ?? ''}`}
            </li>
          ),
        )}
      </ul>
      <h3>機能階層ビュー</h3>
      <div aria-label="設計機能の階層" style={{ maxHeight: 300, overflow: 'auto' }}>
        <ul>
          {functionCallHierarchy(document).map((branch, i) => (
            <Tree key={i} node={branch} navigate={navigate} />
          ))}
        </ul>
      </div>
      <h3>外部機能一覧 ({fn.group || '未割当'})</h3>
      <ul aria-label="外部機能一覧">
        {externalFunctionUses(document, fn.group).map(({ entry, caller, target: resolved }) => (
          <li key={entry.id}>
            {document.functions[caller]!.id} →{' '}
            {resolved.status === 'found' ? (
              <button className="button secondary small" onClick={() => navigate(resolved.index)}>
                {document.functions[resolved.index]!.name} ({entry.attributes.FunctionID})
              </button>
            ) : (
              `${entry.attributes.FunctionID || 'IDなし'} — 参照先が${resolved.status === 'ambiguous' ? '曖昧' : '不明'}`
            )}
          </li>
        ))}
      </ul>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
