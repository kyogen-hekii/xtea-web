import { useEffect, useState } from 'react';
import {
  decodeLegacyEol,
  editERInstanceDecoration,
  editERSample,
  erSampleBoxes,
  erSlideLayout,
  sampleRows,
  type ModelDocument,
} from '@xtea/model';
import { activityTimeout } from './activity';
import { Modal } from './components';
import { modelerSlideKey } from './modeler-slide-keys';
import { erPrintScene } from './ModelerPrintScenes';
import { ModelerPrintPreview } from './ModelerPrintPreview';

export function ERSlideControls({
  last,
  frame,
  onFrame,
  playable,
  onPresent,
  navigation = 0,
}: {
  last: number;
  frame: number | undefined;
  onFrame: (number: number | undefined) => void;
  playable: boolean;
  onPresent?: () => void;
  navigation?: number;
}) {
  const [playAt, setPlayAt] = useState<number>();
  const playing = playAt === navigation;
  const advancing = playable && playing && frame !== undefined && frame < last;
  useEffect(() => {
    if (!playable || !playing || frame === undefined || frame >= last) return;
    return activityTimeout(() => {
      onFrame(frame + 1);
      if (frame + 1 >= last) setPlayAt(undefined);
    }, 1200);
  }, [playable, playing, frame, last, onFrame]);
  return (
    <div className="modeler-tools" role="group" aria-label="ER例データの再生">
      <button
        className="button secondary small"
        disabled={!playable}
        aria-disabled={advancing || undefined}
        onClick={() => {
          if (advancing) return;
          const start = frame !== undefined && frame < last ? frame : 0;
          onFrame(start);
          setPlayAt(start < last ? navigation : undefined);
        }}
      >
        スライドを再生
      </button>
      <button
        className="button secondary small"
        disabled={!playable}
        aria-disabled={frame === undefined || frame <= 0}
        onClick={() => {
          if (frame === undefined || frame <= 0) return;
          setPlayAt(undefined);
          onFrame(frame - 1);
        }}
      >
        前のスライド
      </button>
      <button
        className="button secondary small"
        disabled={!playable}
        aria-disabled={frame !== undefined && frame >= last}
        onClick={() => {
          if (frame !== undefined && frame >= last) return;
          setPlayAt(undefined);
          onFrame((frame ?? -1) + 1);
        }}
      >
        次のスライド
      </button>
      <button
        className="button secondary small"
        disabled={!playable}
        onClick={() => {
          setPlayAt(undefined);
          onFrame(last);
        }}
      >
        最新の例データ
      </button>
      <button
        className="button secondary small"
        disabled={!playable}
        aria-disabled={frame === undefined}
        onClick={() => {
          if (frame === undefined) return;
          setPlayAt(undefined);
          onFrame(undefined);
        }}
      >
        スライドを停止
      </button>
      {onPresent && (
        <button className="button secondary small" disabled={!playable} onClick={onPresent}>
          全画面スライド
        </button>
      )}
      <output aria-label="現在のERスライド">
        {frame === undefined ? '停止中' : `${frame} / ${last}`}
      </output>
    </div>
  );
}

export function ERSlidePresentation({
  document,
  diagram,
  last,
  onClose,
}: {
  document: ModelDocument;
  diagram: ModelDocument['diagrams'][number];
  last: number;
  onClose: () => void;
}) {
  const [frame, setFrame] = useState<number | undefined>(0);
  const [printing, setPrinting] = useState(false);
  const [navigation, setNavigation] = useState(0);
  let scene: ReturnType<typeof erPrintScene> | undefined;
  let error = '';
  try {
    scene = erPrintScene(document, diagram.id, frame ?? 0);
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
  }
  return (
    <Modal
      title="ER全画面スライド"
      fullScreen
      onClose={onClose}
      onScreenKeyDown={(event) => {
        if (printing) return;
        const next = modelerSlideKey(event, frame ?? 0, last);
        if (next === undefined) return;
        setFrame(next);
        setNavigation((value) => value + 1);
      }}
    >
      <header className="modeler-tools">
        <strong>{diagram.name}</strong>
        <button className="button secondary small" data-modal-initial-focus onClick={onClose}>
          全画面を閉じる
        </button>
        {scene && (
          <button
            className="button secondary small"
            onClick={() => {
              setNavigation((value) => value + 1);
              setPrinting(true);
            }}
          >
            現在のスライドを印刷
          </button>
        )}
      </header>
      {error && <p role="alert">{error}</p>}
      {scene && (
        <>
          <p className="muted">左右の矢印で移動、Shift と左右の矢印で最初・最後へ移動します。</p>
          <ERSlideControls
            navigation={navigation}
            last={last}
            frame={frame}
            onFrame={(value) => (value === undefined ? onClose() : setFrame(value))}
            playable={!printing}
          />
          <svg
            role="img"
            aria-label={`ERスライド ${frame ?? 0}`}
            width="100%"
            height="82%"
            viewBox={`${scene.bounds.x} ${scene.bounds.y} ${scene.bounds.width} ${scene.bounds.height}`}
          >
            {scene.drawing}
          </svg>
          <ERSlideText document={document} diagram={diagram} frame={frame ?? 0} />
          {printing && <ModelerPrintPreview scene={scene} onClose={() => setPrinting(false)} />}
        </>
      )}
    </Modal>
  );
}

function ERSlideText({
  document,
  diagram,
  frame,
}: {
  document: ModelDocument;
  diagram: ModelDocument['diagrams'][number];
  frame: number;
}) {
  const layout = erSlideLayout(document, diagram, frame);
  return (
    <details>
      <summary>このスライドのテーブルと例データ</summary>
      <ul>
        {document.tables
          .filter((table) => diagram.nodes.some((node) => node.visible && node.table === table.id))
          .map((table) => (
            <li key={table.id}>
              <strong>{table.name || table.id}</strong> [{table.id}]
              {layout.get(table.id)?.text && (
                <p style={{ whiteSpace: 'pre-wrap' }}>{layout.get(table.id)?.text}</p>
              )}
            </li>
          ))}
      </ul>
    </details>
  );
}

export function ERSampleEditor({
  document,
  diagram,
  table,
  busy,
  onChange,
}: {
  document: ModelDocument;
  diagram: ModelDocument['diagrams'][number];
  table: string;
  busy: boolean;
  onChange: (next: ModelDocument) => void;
}) {
  const box = erSampleBoxes(document, diagram).find((node) => node.table === table);
  const [index, setIndex] = useState<number>();
  const [sortKey, setSortKey] = useState('0');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  if (!box) return null;
  const rows = sampleRows(box);
  function choose(value: number | undefined) {
    setIndex(value);
    setSortKey(value === undefined ? '0' : (rows[value]?.sortKey ?? ''));
    setText(value === undefined ? '' : decodeLegacyEol(rows[value]?.text ?? ''));
    setError('');
  }
  function apply(remove: boolean) {
    if (busy) return;
    try {
      onChange(
        editERSample(document, diagram.id, table, index, remove ? undefined : { sortKey, text }),
      );
      choose(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }
  return (
    <details className="system-editor">
      <summary>ER例データを編集</summary>
      <p className="muted">
        図のテーブルごとの例データです。同じスライド番号で複数テーブルを表示できます。
      </p>
      <details>
        <summary>ERインスタンス注記</summary>
        <label>
          <input
            type="checkbox"
            disabled={busy}
            checked={box.attributes.ShowInstance === 'true'}
            onChange={(event) => {
              try {
                onChange(
                  editERInstanceDecoration(
                    document,
                    diagram.id,
                    table,
                    event.target.checked,
                    decodeLegacyEol(box.instance),
                  ),
                );
                setError('');
              } catch (cause) {
                setError(cause instanceof Error ? cause.message : String(cause));
              }
            }}
          />{' '}
          注記を表示
        </label>
        <label>
          インスタンス注記
          <textarea
            disabled={busy}
            value={decodeLegacyEol(box.instance)}
            onChange={(event) => {
              try {
                onChange(
                  editERInstanceDecoration(
                    document,
                    diagram.id,
                    table,
                    box.attributes.ShowInstance === 'true',
                    event.target.value,
                  ),
                );
                setError('');
              } catch (cause) {
                setError(cause instanceof Error ? cause.message : String(cause));
              }
            }}
          />
        </label>
      </details>
      <label>
        ER例データのスライド
        <select
          value={index ?? ''}
          disabled={busy}
          onChange={(event) =>
            choose(event.target.value === '' ? undefined : Number(event.target.value))
          }
        >
          <option value="">新しいスライド</option>
          {rows.map((row, i) => (
            <option key={row.sourceId ?? i} value={i}>
              {row.sortKey || '番号なし'} —{' '}
              {decodeLegacyEol(row.text ?? '')
                .split('\n')[0]
                ?.slice(0, 50)}
            </option>
          ))}
        </select>
      </label>
      <label>
        ERスライド番号
        <input
          value={sortKey}
          inputMode="numeric"
          disabled={busy}
          onChange={(event) => setSortKey(event.target.value)}
        />
      </label>
      <label>
        ER例データ
        <textarea value={text} disabled={busy} onChange={(event) => setText(event.target.value)} />
      </label>
      <button className="button secondary small" disabled={busy} onClick={() => apply(false)}>
        ER例データを適用
      </button>
      <button
        className="button secondary small"
        disabled={busy || index === undefined}
        onClick={() => apply(true)}
      >
        ER例データを削除
      </button>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
