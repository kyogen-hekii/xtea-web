import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  businessFlow,
  businessFlows,
  businessFlowDefaults,
  businessFlowNodeText,
  deleteBusinessFlowEntry,
  encodeLegacyEol,
  decodeLegacyEol,
  flowBoundarySettings,
  flowNodeKinds,
  flowObjectKinds,
  flowPair,
  flowReferenceChoices,
  flowSlide,
  flowSlideCount,
  isFlowNodeKind,
  saveBusinessFlowEntry,
  type FlowEdit,
  type FlowEntry,
  type FlowNode,
  type FlowPoint,
  type ModelDocument,
} from '@xtea/model';
import { Modal } from './components';
import { modelerSlideKey } from './modeler-slide-keys';
import { FlowCanvas, flowCanvasBounds } from './ModelerFlowCanvas';
import { FlowPrint } from './ModelerFlowPresentation';
import './modeler-business-flow.css';

function Select({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: [string, string][];
  onChange: (value: string) => void;
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {!options.some(([id]) => id === value) && (
          <option value={value}>
            {value ? `未対応または参照不明: ${value}` : '選択してください'}
          </option>
        )}
        {options.map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

const title = (entry: FlowEntry) => entry.attributes.Name || entry.attributes.ID || '（名称なし）';

function FlowSlideText({
  flow,
  owners,
}: {
  flow: ReturnType<typeof flowSlide>;
  owners: ReturnType<typeof businessFlow>['owners'];
}) {
  const name = (node: FlowNode) =>
    businessFlowNodeText(node, owners.get(node.id)).name || title(node);
  const byId = new Map(flow.nodes.map((node) => [node.attributes.ID, name(node)]));
  return (
    <details>
      <summary>このスライドのノードと矢印</summary>
      {!flow.nodes.length && <p>表示するノードはありません。</p>}
      <ul>
        {flow.nodes.map((node) => {
          const text = businessFlowNodeText(node, owners.get(node.id));
          return (
            <li key={node.id}>
              {name(node)} [{node.attributes.ID}]{text.event && ` — ${text.event}`}
            </li>
          );
        })}
        {flow.lines.map((line) => (
          <li key={line.id}>
            {title(line)}: {byId.get(line.attributes.NodeID1) ?? line.attributes.NodeID1}{' '}
            {line.attributes.ShowArrow1 === 'true' ? '←' : '—'}
            {line.attributes.ShowArrow2 === 'true' ? '→' : '—'}{' '}
            {byId.get(line.attributes.NodeID2) ?? line.attributes.NodeID2}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function ModelerBusinessFlow({
  document,
  busy,
  onChange,
  onClose,
  onNavigateOwner,
}: {
  document: ModelDocument;
  busy: boolean;
  onChange: (next: ModelDocument) => void;
  onClose: () => void;
  onNavigateOwner: (kind: 'Role' | 'Task', id: string) => void;
}) {
  const areas = useMemo(() => businessFlows(document), [document]);
  const [areaId, setAreaId] = useState(areas[0]?.id ?? '');
  const [draft, setDraft] = useState<FlowEdit>();
  const [error, setError] = useState('');
  const [step, setStep] = useState<number>();
  const [showPrint, setShowPrint] = useState(false);
  const slidePanel = useRef<HTMLElement>(null);
  const playButton = useRef<HTMLButtonElement>(null);
  const printButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const addAreaButton = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLFieldSetElement>(null);
  const editOpener = useRef<HTMLElement>(null);
  const focusEditor = useRef(false);
  const playing = step !== undefined;
  const view = playing ? 'slide' : showPrint ? 'print' : 'edit';
  const previousView = useRef(view);
  useLayoutEffect(() => {
    const previous = previousView.current;
    previousView.current = view;
    if (view === previous) return;
    if (view === 'slide') slidePanel.current?.focus();
    else if (view === 'print') backButton.current?.focus();
    else (previous === 'slide' ? playButton : printButton).current?.focus();
  }, [view]);
  useLayoutEffect(() => {
    if (!focusEditor.current) return;
    focusEditor.current = false;
    if (draft) editor.current?.focus();
    else if (editOpener.current?.isConnected && editOpener.current.closest('dialog'))
      editOpener.current.focus();
    else addAreaButton.current?.focus();
  }, [draft]);
  const [shiftFollowing, setShiftFollowing] = useState(false);
  const flow = useMemo(
    () => (areas.some((area) => area.id === areaId) ? businessFlow(document, areaId) : undefined),
    [areas, document, areaId],
  );
  const bounds = useMemo(() => flow && flowCanvasBounds(flow), [flow]);

  function openEditor() {
    const active = window.document.activeElement;
    editOpener.current =
      active instanceof HTMLElement && !editor.current?.contains(active) ? active : null;
    focusEditor.current = true;
  }
  function select(entry: FlowEntry) {
    openEditor();
    setShiftFollowing(false);
    setDraft({ ...entry, attributes: { ...entry.attributes } });
    setError('');
  }
  function create(kind: FlowEntry['kind']) {
    openEditor();
    setShiftFollowing(false);
    if (kind === 'SubjectArea')
      setDraft({ kind, parentId: '$system', attributes: businessFlowDefaults(document, kind) });
    else if (flow && kind === 'DataflowNode')
      setDraft({
        kind,
        parentId: areaId,
        attributes: businessFlowDefaults(document, kind, areaId),
      });
    else if (flow && kind === 'DataflowLine')
      setDraft({
        kind,
        parentId: areaId,
        attributes: businessFlowDefaults(document, kind, areaId),
      });
    setError('');
  }
  function save(edit: FlowEdit, shift = false) {
    if (busy) return;
    try {
      const next = saveBusinessFlowEntry(document, edit, shift);
      setShiftFollowing(false);
      onChange(next.document);
      if (edit.kind === 'SubjectArea') setAreaId(next.id);
      setDraft({ ...edit, id: next.id });
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function remove() {
    if (busy || !draft?.id) return;
    try {
      onChange(deleteBusinessFlowEntry(document, draft.id));
      if (draft.kind === 'SubjectArea')
        setAreaId(areas.find((area) => area.id !== draft.id)?.id ?? '');
      focusEditor.current = true;
      setDraft(undefined);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function move(node: FlowNode, delta: FlowPoint) {
    const point = flowPair(node.attributes.Position);
    if (!point) return;
    save({
      ...node,
      attributes: { ...node.attributes, Position: `${point[0] + delta[0]},${point[1] + delta[1]}` },
    });
  }
  function moveBoundary(delta: FlowPoint, resize: boolean) {
    if (!flow) return;
    const key = resize ? 'BoundarySize' : 'BoundaryPosition';
    const point = flowPair(flow.area.attributes[key]);
    if (!point) return;
    save({
      ...flow.area,
      attributes: {
        ...flow.area.attributes,
        [key]: `${point[0] + delta[0]},${point[1] + delta[1]}`,
      },
    });
  }
  function start() {
    if (!flow) return;
    try {
      if (!flowSlideCount(flow)) throw new Error('スライドに表示する要素がありません');
      setStep(0);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const max = flow && step !== undefined ? flowSlideCount(flow) : 0;
  const owner = draft?.kind === 'DataflowNode' && draft.id ? flow?.owners.get(draft.id) : undefined;
  const tasksOrRoles =
    draft?.kind === 'DataflowNode' && ['Process', 'Subject'].includes(draft.attributes.Type ?? '')
      ? flowReferenceChoices(document, draft.attributes.Type === 'Process' ? 'Task' : 'Role')
      : [];
  const endpointOptions: [string, string][] = flowReferenceChoices(
    document,
    'DataflowNode',
    areaId,
  ).flatMap(({ entry, id }) =>
    entry.kind === 'DataflowNode'
      ? [
          [
            id,
            `${businessFlowNodeText(entry, flow?.owners.get(entry.id)).name || entry.attributes.Type} [${id}]`,
          ],
        ]
      : [],
  );
  function set(key: string, value: string) {
    setDraft((old) => old && { ...old, attributes: { ...old.attributes, [key]: value } });
  }
  function text(label: string, key: string, multiline = false) {
    const attrs: Record<string, string | undefined> = draft?.attributes ?? {};
    return (
      <label>
        {label}
        {multiline ? (
          <textarea
            value={decodeLegacyEol(attrs[key] ?? '')}
            onChange={(e) => set(key, encodeLegacyEol(e.target.value))}
          />
        ) : (
          <input value={attrs[key] ?? ''} onChange={(e) => set(key, e.target.value)} />
        )}
      </label>
    );
  }
  function close() {
    if (showPrint) setShowPrint(false);
    else if (step !== undefined) setStep(undefined);
    else onClose();
  }

  return (
    <Modal title="業務フロー" width={1180} busy={busy} onClose={close} onEscape={close}>
      {error && <p role="alert">{error}</p>}
      {showPrint && flow && bounds ? (
        <>
          <button ref={backButton} type="button" onClick={() => setShowPrint(false)}>
            編集に戻る
          </button>
          <FlowPrint document={document} flow={flow} bounds={bounds} />
        </>
      ) : step !== undefined && flow && bounds ? (
        <section
          ref={slidePanel}
          tabIndex={-1}
          aria-label="業務フロースライド"
          onKeyDown={(e) => {
            const next = modelerSlideKey(e, step, max);
            if (next !== undefined) setStep(next);
          }}
        >
          <div className="actions">
            <button
              type="button"
              aria-disabled={step === 0}
              onClick={() => {
                if (step > 0) setStep(step - 1);
              }}
            >
              前のスライド
            </button>
            <span role="status">
              スライド {step} / {max}
            </span>
            <button
              type="button"
              aria-disabled={step >= max}
              onClick={() => {
                if (step < max) setStep(step + 1);
              }}
            >
              次のスライド
            </button>
            <button type="button" onClick={() => setStep(undefined)}>
              再生を終了
            </button>
          </div>
          <p className="muted">左右の矢印で移動、Shift と左右の矢印で最初・最後へ移動します。</p>
          <div className="flow-board">
            <FlowCanvas
              document={document}
              flow={flow}
              view={flowSlide(flow, step)}
              bounds={bounds}
            />
          </div>
          <FlowSlideText flow={flowSlide(flow, step)} owners={flow.owners} />
        </section>
      ) : (
        <>
          <div className="actions flow-tools">
            <Select
              label="図を選択"
              value={flow?.area.id ?? ''}
              options={areas.map((area) => [
                area.id,
                `${title(area)} [${area.attributes.ID ?? '?'}]`,
              ])}
              onChange={(id) => {
                setAreaId(id);
                setDraft(undefined);
                setError('');
              }}
            />
            <button
              ref={addAreaButton}
              type="button"
              disabled={busy}
              onClick={() => create('SubjectArea')}
            >
              図を追加
            </button>
            {flow && (
              <>
                <button type="button" disabled={busy} onClick={() => select(flow.area)}>
                  境界・説明
                </button>
                <button type="button" disabled={busy} onClick={() => create('DataflowNode')}>
                  ノードを追加
                </button>
                <button
                  type="button"
                  disabled={busy || endpointOptions.length < 2}
                  onClick={() => create('DataflowLine')}
                >
                  矢印を追加
                </button>
                <button
                  ref={playButton}
                  type="button"
                  disabled={busy || flow.diagnostics.size > 0}
                  onClick={start}
                >
                  スライド再生
                </button>
                <button
                  ref={printButton}
                  type="button"
                  disabled={busy || flow.diagnostics.size > 0}
                  onClick={() => setShowPrint(true)}
                >
                  印刷プレビュー
                </button>
              </>
            )}
          </div>
          <div className="flow-editor">
            <section>
              {flow && bounds && (
                <>
                  <p className="muted">
                    {decodeLegacyEol(flow.area.attributes.Descriptions ?? '')}
                  </p>
                  <div className="flow-board">
                    <FlowCanvas
                      document={document}
                      flow={flow}
                      view={flow}
                      bounds={bounds}
                      selected={draft?.id}
                      onSelect={
                        !busy
                          ? (id) => {
                              const entry = [...flow.nodes, ...flow.lines].find(
                                (entry) => entry.id === id,
                              );
                              if (entry) select(entry);
                            }
                          : undefined
                      }
                      onMove={!busy ? move : undefined}
                      onBoundary={!busy ? moveBoundary : undefined}
                    />
                  </div>
                  <details open>
                    <summary>図の要素</summary>
                    <ul className="flow-elements">
                      {[...flow.nodes, ...flow.lines].map((entry) => (
                        <li key={entry.id}>
                          <button
                            type="button"
                            disabled={busy}
                            aria-pressed={draft?.id === entry.id}
                            onClick={() => select(entry)}
                          >
                            {entry.kind === 'DataflowNode'
                              ? `${isFlowNodeKind(entry.attributes.Type) ? flowNodeKinds[entry.attributes.Type] : 'ノード'}: ${businessFlowNodeText(entry, flow.owners.get(entry.id)).name || title(entry)}`
                              : `矢印: ${title(entry)}`}{' '}
                            [{entry.attributes.ID ?? '?'}]
                          </button>
                        </li>
                      ))}
                    </ul>
                  </details>
                  {!!flow.diagnostics.size && (
                    <ul aria-label="業務フローの確認事項" role="alert">
                      {[flow.area, ...flow.nodes, ...flow.lines].flatMap((entry) => {
                        const issue = flow.diagnostics.get(entry.id);
                        return issue
                          ? [
                              <li key={entry.id}>
                                {title(entry)}: {issue}
                              </li>,
                            ]
                          : [];
                      })}
                    </ul>
                  )}
                </>
              )}
            </section>
            {draft && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  save(draft, shiftFollowing);
                }}
              >
                <fieldset ref={editor} tabIndex={-1} className="flow-properties" disabled={busy}>
                  <legend>
                    {draft.kind === 'SubjectArea'
                      ? '図の設定'
                      : draft.kind === 'DataflowNode'
                        ? 'ノード設定'
                        : '矢印設定'}
                  </legend>
                  {draft.id && draft.attributes.ID ? (
                    <label>
                      ID
                      <input value={draft.attributes.ID} readOnly />
                    </label>
                  ) : (
                    text('ID', 'ID')
                  )}
                  {draft.kind === 'SubjectArea' && (
                    <>
                      {text('図の名称', 'Name')}
                      {text('図の説明', 'Descriptions', true)}
                      <Select
                        label="境界の表題位置"
                        value={draft.attributes.BoundarySetting || '3'}
                        options={Object.entries(flowBoundarySettings)}
                        onChange={(v) => {
                          setDraft({
                            ...draft,
                            attributes: {
                              ...draft.attributes,
                              BoundarySetting: v,
                              BoundaryPosition: draft.attributes.BoundaryPosition ?? '70,70',
                              BoundarySize: draft.attributes.BoundarySize ?? '700,500',
                            },
                          });
                        }}
                      />
                      {text('境界位置 (X,Y)', 'BoundaryPosition')}
                      {text('境界サイズ (幅,高さ)', 'BoundarySize')}
                    </>
                  )}
                  {draft.kind === 'DataflowNode' && (
                    <>
                      <Select
                        label="ノード種別"
                        value={draft.attributes.Type ?? ''}
                        options={Object.entries(flowNodeKinds)}
                        onChange={(v) => {
                          setDraft({
                            ...draft,
                            attributes: {
                              ...draft.attributes,
                              Type: v,
                              TaskID: v === 'Process' ? draft.attributes.TaskID : undefined,
                              RoleID: v === 'Subject' ? draft.attributes.RoleID : undefined,
                              EventPos:
                                v === 'Process' ? draft.attributes.EventPos || 'L' : undefined,
                            },
                          });
                        }}
                      />
                      {draft.attributes.Type === 'Process' && (
                        <>
                          <Select
                            label="担当業務"
                            value={draft.attributes.TaskID ?? ''}
                            options={tasksOrRoles.map(({ entry, id }) => [
                              id,
                              `${entry.attributes.Name || id} [${id}]`,
                            ])}
                            onChange={(v) => set('TaskID', v)}
                          />
                          <Select
                            label="イベント位置"
                            value={draft.attributes.EventPos || 'L'}
                            options={[
                              ['L', '左'],
                              ['R', '右'],
                            ]}
                            onChange={(v) => set('EventPos', v)}
                          />
                        </>
                      )}
                      {draft.attributes.Type === 'Subject' && (
                        <Select
                          label="職種"
                          value={draft.attributes.RoleID ?? ''}
                          options={[
                            ['', '指定なし'],
                            ...tasksOrRoles.map(({ entry, id }): [string, string] => [
                              id,
                              `${entry.attributes.Name || id} [${id}]`,
                            ]),
                          ]}
                          onChange={(v) => set('RoleID', v)}
                        />
                      )}
                      {draft.attributes.Type !== 'Process' &&
                        !(draft.attributes.Type === 'Subject' && draft.attributes.RoleID) && (
                          <>
                            {text('ノード名', 'Name')}
                            {text('名称補足', 'NameExt')}
                            {text('ノード説明', 'Descriptions', true)}
                          </>
                        )}
                      {owner && (
                        <button type="button" onClick={() => onNavigateOwner(owner.kind, owner.id)}>
                          {owner.kind === 'Task' ? '担当業務を開く' : '職種を開く'}
                        </button>
                      )}
                      {text('ノード位置 (X,Y)', 'Position')}
                      {text('スライド順序', 'SlideNumber')}
                    </>
                  )}
                  {draft.kind === 'DataflowLine' && (
                    <>
                      {text('矢印名', 'Name')}
                      {text('名称補足', 'NameExt')}
                      <Select
                        label="端点 1"
                        value={draft.attributes.NodeID1 ?? ''}
                        options={endpointOptions}
                        onChange={(v) => set('NodeID1', v)}
                      />
                      <Select
                        label="端点 2"
                        value={draft.attributes.NodeID2 ?? ''}
                        options={endpointOptions}
                        onChange={(v) => set('NodeID2', v)}
                      />
                      {text('端子番号 1 (0–9)', 'TerminalPosIndex1')}
                      {text('端子番号 2 (0–9)', 'TerminalPosIndex2')}
                      <label>
                        <input
                          type="checkbox"
                          checked={draft.attributes.ShowArrow1 === 'true'}
                          onChange={(e) => set('ShowArrow1', String(e.target.checked))}
                        />
                        端点 1 への矢印
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          checked={draft.attributes.ShowArrow2 === 'true'}
                          onChange={(e) => set('ShowArrow2', String(e.target.checked))}
                        />
                        端点 2 への矢印
                      </label>
                      <Select
                        label="物の種類"
                        value={draft.attributes.ImageType ?? ''}
                        options={[
                          ['', '記号なし'],
                          ...flowObjectKinds.map((label, i): [string, string] => [
                            String(i + 1),
                            label,
                          ]),
                        ]}
                        onChange={(v) => set('ImageType', v)}
                      />
                      {text('スライド順序', 'SlideNumber')}
                    </>
                  )}
                  {draft.id && draft.kind !== 'SubjectArea' && (
                    <label>
                      <input
                        type="checkbox"
                        checked={shiftFollowing}
                        onChange={(event) => setShiftFollowing(event.target.checked)}
                      />
                      後続要素のスライドもずらす
                    </label>
                  )}
                  <div className="actions">
                    <button type="submit">図の編集を反映</button>
                    <button
                      type="button"
                      onClick={() => {
                        focusEditor.current = true;
                        setDraft(undefined);
                        setError('');
                      }}
                    >
                      入力を閉じる
                    </button>
                    {draft.id && (
                      <button type="button" onClick={remove}>
                        要素を削除
                      </button>
                    )}
                  </div>
                </fieldset>
              </form>
            )}
          </div>
          <p className="muted">
            ノードはドラッグまたは位置指定で移動できます。図の編集を反映した後、Modeler
            の「保存」でプロジェクトに記録します。
          </p>
        </>
      )}
    </Modal>
  );
}
