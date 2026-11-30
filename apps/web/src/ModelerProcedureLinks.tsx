import { useEffect, useState } from 'react';
import {
  attachProcedureTool,
  detachProcedureTool,
  decodeLegacyEol,
  ioDescription,
  editProcedureOperations,
  moveProcedureTool,
  procedureAssociations,
  procedureDescription,
  procedureIOs,
  procedureIOName,
  procedureIOFields,
  procedureOperations,
  resolveFunctionTarget,
  type ModelDocument,
  type ProcedureIO,
} from '@xtea/model';
import { ModelerIOPresentation } from './ModelerIOPresentation';

const kindLabels: Record<ProcedureIO['kind'], string> = {
  IOPanel: 'パネル',
  IOWebPage: 'Webページ',
  IOSpool: '印刷物',
  IOTable: 'テーブル入出力',
};
export function ModelerProcedureLinks({
  document,
  projectId,
  taskId,
  actionId,
  busy,
  locked,
  onChange,
  onNavigateFunction,
}: {
  document: ModelDocument;
  projectId: string;
  taskId: string;
  actionId: string;
  busy: boolean;
  locked: boolean;
  onChange: (next: ModelDocument) => void;
  onNavigateFunction: (index: number, ioId?: string) => void;
}) {
  const [selected, setSelected] = useState<string>();
  const [functionIndex, setFunctionIndex] = useState<number>();
  const [ioEntryId, setIOEntryId] = useState('');
  const [operations, setOperations] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    setSelected(undefined);
    setFunctionIndex(undefined);
    setIOEntryId('');
    setOperations('');
    setError('');
  }, [taskId, actionId]);
  const tools = procedureAssociations(document, taskId, actionId);
  const active = tools.find(({ entry }) => entry.id === selected);
  const ioChoices = functionIndex === undefined ? [] : procedureIOs(document, functionIndex);
  const chosenIO = ioChoices.find((entry) => entry.id === ioEntryId);
  const canAttach =
    functionIndex !== undefined &&
    resolveFunctionTarget(document, document.functions[functionIndex]?.id ?? '').status ===
      'found' &&
    (!ioEntryId ||
      (!!chosenIO &&
        chosenIO.attributes.ID !== '0' &&
        ioChoices.filter((entry) => entry.attributes.ID === chosenIO.attributes.ID).length === 1));
  function run(operation: () => ModelDocument, after?: () => void) {
    if (busy || locked) return;
    try {
      onChange(operation());
      after?.();
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }
  function select(id: string) {
    const tool = tools.find(({ entry }) => entry.id === id);
    if (!tool) return;
    setSelected(id);
    setOperations(procedureOperations(tool.entry));
    setFunctionIndex(
      tool.target.function.status === 'found' ? tool.target.function.index : undefined,
    );
    setIOEntryId(tool.target.io.status === 'found' ? tool.target.io.entry.id : '');
    setError('');
  }
  return (
    <section aria-label="アクションの機能・入出力" className="modeler-procedure-links">
      <h4>このアクションで利用する機能・入出力</h4>
      <p className="muted">
        左から右へ利用する順番です。機能本体は IOID=0、同じ道具を複数回使う場合は IOIDSeq
        で区別します。
      </p>
      <ol aria-label="関連ツール一覧">
        {tools.map(({ entry, target }, index) => {
          const fn =
            target.function.status === 'found'
              ? document.functions[target.function.index]
              : undefined;
          const io = target.io.status === 'found' ? target.io.entry : undefined;
          const status =
            target.function.status !== 'found'
              ? `機能の参照先が${target.function.status === 'ambiguous' ? '曖昧' : '不明'}`
              : target.io.status === 'function'
                ? ''
                : target.io.status !== 'found'
                  ? `入出力の参照先が${target.io.status === 'ambiguous' ? '曖昧' : '不明'}`
                  : '';
          return (
            <li key={entry.id}>
              <button
                className="button secondary small"
                aria-pressed={selected === entry.id}
                onClick={() => select(entry.id)}
              >
                {index + 1}. {fn?.name || entry.attributes.FunctionID || 'IDなし'} /{' '}
                {io
                  ? `${kindLabels[io.kind]} ${procedureIOName(io)}`
                  : entry.attributes.IOID === '0'
                    ? '機能定義'
                    : `入出力 ${entry.attributes.IOID || 'IDなし'}`}
                {entry.attributes.IOIDSeq && ` #${entry.attributes.IOIDSeq}`}
              </button>{' '}
              {status && (
                <span>
                  {status} ({entry.attributes.FunctionID || 'IDなし'} /{' '}
                  {entry.attributes.IOID || 'IDなし'})
                </span>
              )}
              {selected === entry.id && (
                <span>
                  <button
                    aria-label="関連ツールを上へ"
                    disabled={busy || locked || index === 0}
                    onClick={() =>
                      run(() => moveProcedureTool(document, taskId, actionId, entry.id, -1))
                    }
                  >
                    ↑
                  </button>{' '}
                  <button
                    aria-label="関連ツールを下へ"
                    disabled={busy || locked || index === tools.length - 1}
                    onClick={() =>
                      run(() => moveProcedureTool(document, taskId, actionId, entry.id, 1))
                    }
                  >
                    ↓
                  </button>{' '}
                  <button
                    aria-label="関連ツールを解除"
                    disabled={busy || locked}
                    onClick={() =>
                      run(
                        () => detachProcedureTool(document, taskId, actionId, entry.id),
                        () => setSelected(undefined),
                      )
                    }
                  >
                    解除
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {active && (
        <section aria-label="選択した道具の詳細">
          {active.target.function.status === 'found' && (
            <button
              className="button secondary small"
              onClick={() =>
                onNavigateFunction(
                  active.target.function.status === 'found' ? active.target.function.index : -1,
                  active.target.io.status === 'found' ? active.target.io.entry.id : undefined,
                )
              }
            >
              機能定義へ移動{active.target.io.status === 'found' ? '（入出力を表示）' : ''}
            </button>
          )}
          {active.target.io.status === 'found' && (
            <div aria-label="入出力の配置情報">
              <p>種類: {kindLabels[active.target.io.entry.kind]}</p>
              <dl className="procedure-metadata">
                {Object.entries(active.target.io.entry.attributes)
                  .filter(([key, value]) => key !== 'Descriptions' && value)
                  .map(([key, value]) => (
                    <div key={key}>
                      <dt>{key}</dt>
                      <dd>{decodeLegacyEol(value!)}</dd>
                    </div>
                  ))}
              </dl>
              {procedureIOFields(document, active.target.io.entry).length > 0 && (
                <ol aria-label="入出力の項目一覧">
                  {procedureIOFields(document, active.target.io.entry).map((field) => (
                    <li key={field.id}>
                      {field.kind}:{' '}
                      {Object.entries(field.attributes)
                        .filter(([, value]) => value)
                        .map(
                          ([key, value]) =>
                            `${key}: ${key === 'Descriptions' ? ioDescription(value!).description : decodeLegacyEol(value!)}`,
                        )
                        .join(' · ')}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
          <p>説明</p>
          {active.target.function.status === 'found' && active.target.io.status === 'found' ? (
            <ModelerIOPresentation
              key={active.target.io.entry.id}
              fn={document.functions[active.target.function.index]!}
              io={active.target.io.entry}
              document={document}
              projectId={projectId}
            />
          ) : (
            <p className="procedure-description">
              {procedureDescription(document, active.target) || '説明なし'}
            </p>
          )}
          <label>
            このアクションでの操作方法
            <textarea
              aria-label="関連ツールの操作方法"
              value={operations}
              disabled={busy || locked}
              onChange={(event) => setOperations(event.target.value)}
            />
          </label>
          <button
            disabled={busy || locked}
            onClick={() =>
              run(() =>
                editProcedureOperations(document, taskId, actionId, active.entry.id, operations),
              )
            }
          >
            操作方法を確定
          </button>
        </section>
      )}
      <div className="procedure-tool-controls">
        <label>
          機能
          <select
            aria-label="関連付ける機能"
            disabled={busy || locked}
            value={functionIndex ?? ''}
            onChange={(event) => {
              setFunctionIndex(event.target.value ? Number(event.target.value) : undefined);
              setIOEntryId('');
            }}
          >
            <option value="">機能を選択</option>
            {document.functions.map((fn, index) =>
              resolveFunctionTarget(document, fn.id).status === 'found' ? (
                <option key={fn.sourceNodeId ?? `web:${index}`} value={index}>
                  {fn.name} ({fn.id})
                </option>
              ) : null,
            )}
          </select>
        </label>
        <label>
          入出力
          <select
            aria-label="関連付ける入出力"
            disabled={busy || locked || functionIndex === undefined}
            value={ioEntryId}
            onChange={(event) => setIOEntryId(event.target.value)}
          >
            <option value="">機能定義 (IOID=0)</option>
            {ioChoices
              .filter(
                (entry) =>
                  entry.attributes.ID &&
                  entry.attributes.ID !== '0' &&
                  ioChoices.filter((other) => other.attributes.ID === entry.attributes.ID)
                    .length === 1,
              )
              .map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {kindLabels[entry.kind]} {procedureIOName(entry)} ({entry.attributes.ID})
                </option>
              ))}
          </select>
        </label>
        <button
          disabled={busy || locked || !canAttach}
          onClick={() =>
            run(
              () =>
                attachProcedureTool(
                  document,
                  taskId,
                  actionId,
                  functionIndex!,
                  ioEntryId || undefined,
                ),
              () => {
                setIOEntryId('');
              },
            )
          }
        >
          関連ツールを追加
        </button>{' '}
        <button
          disabled={busy || locked || !canAttach || !active}
          onClick={() =>
            run(() =>
              attachProcedureTool(
                document,
                taskId,
                actionId,
                functionIndex!,
                ioEntryId || undefined,
                active!.entry.id,
              ),
            )
          }
        >
          選択した関連を置換
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
