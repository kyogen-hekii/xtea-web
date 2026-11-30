import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import {
  addCanvas,
  boxRanges,
  canvasDefaults,
  canvasFields,
  canvasSize,
  canvasStyles,
  canvasText,
  copyCanvas,
  clearReportBox,
  copyReportBox,
  cutReportBox,
  pasteReportBox,
  rectangleBetween,
  moveReportBox,
  decodeLegacyEol,
  deleteCanvas,
  deleteCanvasField,
  encodeLegacyEol,
  formatCanvas,
  ioCanvases,
  ioColors,
  isIOColor,
  maxCanvasStyles,
  maxCanvasText,
  moveCanvasField,
  moveCanvasStyle,
  panelTypes,
  parseIOStyle,
  positionCanvas,
  removeCanvasStyle,
  saveCanvas,
  saveCanvasField,
  type CanvasCell,
  type ReportBlock,
  type CanvasValues,
  type FieldValues,
  type IOCanvas,
  type ModelDocument,
  type SelectionBox,
  type Style,
} from '@xtea/model';
import { acceptsRuntimeKey } from './runtime-controls';
import './modeler-io-canvas.css';

type Run = (action: () => ModelDocument) => boolean;
const kinds = { IOPanel: 'フォーム', IOSpool: '帳票' } as const;
export function ModelerIOCanvas({
  document,
  index,
  busy,
  onChange,
  initialIO,
}: {
  document: ModelDocument;
  index: number;
  busy: boolean;
  onChange: (next: ModelDocument) => void;
  initialIO?: string;
}) {
  const [selected, select] = useState(initialIO ?? '');
  const [error, setError] = useState('');
  const [block, setBlock] = useState<ReportBlock>();
  const picker = useRef<HTMLSelectElement>(null);
  let canvases: IOCanvas[];
  try {
    canvases = ioCanvases(document, index);
  } catch (e) {
    return <p role="alert">{String(e)}</p>;
  }
  const current = canvases.find((item) => item.id === selected);
  const run: Run = (action) => {
    if (busy) return false;
    try {
      const next = action();
      if (next !== document) onChange(next);
      setError('');
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  };
  function add(action: () => ModelDocument) {
    run(() => {
      const next = action();
      const added = ioCanvases(next, index).find(
        (item) => !canvases.some((old) => old.id === item.id),
      )!;
      select(added.id);
      return next;
    });
  }
  return (
    <section className="io-canvas-editor" aria-label="フォーム・帳票設計">
      <h3>フォーム・帳票設計</h3>
      <fieldset disabled={busy}>
        <label>
          キャンバスを選択{' '}
          <select
            ref={picker}
            value={current?.id ?? ''}
            onChange={(e) => {
              select(e.target.value);
              setError('');
            }}
          >
            <option value="">選択なし</option>
            {canvases.map((io) => (
              <option value={io.id} key={io.id}>
                {kinds[io.kind]} {io.attributes.Name} ({io.attributes.ID})
              </option>
            ))}
          </select>
        </label>
        <div className="studio-toolbar">
          <button
            className="button secondary"
            onClick={() => add(() => addCanvas(document, index, 'IOPanel'))}
          >
            フォームを追加
          </button>
          <button
            className="button secondary"
            onClick={() => add(() => addCanvas(document, index, 'IOSpool'))}
          >
            帳票を追加
          </button>
          {current && (
            <>
              <button
                className="button secondary"
                onClick={() => add(() => copyCanvas(document, index, current.id))}
              >
                キャンバスをコピー
              </button>
              <button
                className="button secondary"
                onClick={() => {
                  if (run(() => deleteCanvas(document, index, current.id))) {
                    select('');
                    picker.current?.focus();
                  }
                }}
              >
                キャンバスを削除
              </button>
            </>
          )}
        </div>
        {current && (
          <CanvasEditor
            key={current.id}
            {...{ document, index, current, run, busy, block, setBlock }}
          />
        )}
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

const canvasLabels = {
  ID: 'キャンバス 入出力ID',
  FormID: 'キャンバス 様式ID',
  Name: 'キャンバス 名称',
  SortKey: 'キャンバス 順序',
  Size: 'キャンバス サイズ（列,行）',
  FontSize: 'キャンバス 文字サイズ',
} as const;
const boxLabels = { row: '開始行', column: '開始列', width: '選択幅', height: '選択高' } as const;
function CanvasEditor({
  document,
  index,
  current,
  run,
  busy,
  block,
  setBlock,
}: {
  document: ModelDocument;
  index: number;
  current: IOCanvas;
  run: Run;
  busy: boolean;
  block?: ReportBlock;
  setBlock: (block: ReportBlock) => void;
}) {
  const [draft, setDraft] = useState<CanvasValues>({});
  const [image, setImage] = useState<string>();
  const [box, setBox] = useState<SelectionBox>({ row: 1, column: 1, width: 1, height: 1 });
  const [color, setColor] = useState('BLUE');
  const [destination, setDestination] = useState({ row: 1, column: 1 });
  const [text, setText] = useState('');
  const { id, kind, attributes } = current;
  const stored = canvasText(current);
  const dirty = image !== undefined && image !== stored;
  const styles = canvasStyles(document, id);
  const defaults = canvasDefaults(kind);
  const size = canvasSize(attributes.Size ?? defaults.Size);
  const background = attributes.Background ?? defaults.Background;
  const unsupportedStyle = styles.some(
    (entry) => !parseIOStyle(entry.attributes.Value ?? '', stored.length),
  );
  const reportTools = kind === 'IOSpool' && !!size && !busy && !dirty;
  function clipboard(action: 'copy' | 'cut' | 'paste') {
    if (!reportTools) return;
    if (action === 'copy')
      run(() => {
        setBlock(copyReportBox(document, index, id, box));
        return document;
      });
    else if (action === 'cut')
      run(() => {
        const result = cutReportBox(document, index, id, box);
        setBlock(result.block);
        return result.document;
      });
    else if (block) run(() => pasteReportBox(document, index, id, box, block));
  }
  function save() {
    if (run(() => saveCanvas(document, index, id, draft, image))) {
      setDraft({});
      setImage(undefined);
    }
  }
  return (
    <>
      <div className="io-canvas-properties">
        {(Object.keys(canvasLabels) as (keyof typeof canvasLabels)[]).map((name) => (
          <label key={name}>
            {canvasLabels[name]}
            <input
              value={draft[name] ?? attributes[name] ?? (name === 'Size' ? defaults.Size : '')}
              onChange={(e) => setDraft({ ...draft, [name]: e.target.value })}
            />
          </label>
        ))}
        <label>
          キャンバス 背景色{' '}
          <ColorSelect
            value={draft.Background ?? background}
            onChange={(Background) => setDraft({ ...draft, Background })}
          />
        </label>
        <label>
          キャンバス 説明{' '}
          <textarea
            value={decodeLegacyEol(draft.Descriptions ?? attributes.Descriptions ?? '')}
            onChange={(e) => setDraft({ ...draft, Descriptions: encodeLegacyEol(e.target.value) })}
          />
        </label>
      </div>
      <label>
        キャンバス テキスト
        <textarea
          className="io-canvas-source"
          rows={5}
          wrap="off"
          spellCheck={false}
          value={image ?? stored}
          onChange={(e) => setImage(e.target.value)}
        />
      </label>
      <div className="studio-toolbar">
        <button className="button primary" onClick={save}>
          キャンバスを反映
        </button>
        <button
          className="button secondary"
          onClick={() => {
            setDraft({});
            setImage(undefined);
          }}
        >
          キャンバスの下書きを取り消す
        </button>
      </div>
      {(!size || !isIOColor(background) || unsupportedStyle) && (
        <p role="status">
          未対応のサイズ・色・書式があります。元値を保持しています。下の書式一覧で確認できます。
        </p>
      )}
      {stored.length <= maxCanvasText && styles.length <= maxCanvasStyles ? (
        <Preview
          {...{ background, size, box, styles }}
          text={stored}
          fontSize={attributes.FontSize}
          onSelect={reportTools ? setBox : undefined}
          onClipboard={reportTools ? clipboard : undefined}
          rectangular={kind === 'IOSpool'}
        />
      ) : (
        <p role="status">プレビュー可能な文字数または書式数を超えています。</p>
      )}
      <fieldset disabled={dirty}>
        <legend>矩形選択・文字配置（反映済みのテキスト）</legend>
        {dirty && (
          <p role="status">
            先にキャンバスのテキストを反映してください。
            {styles.length > 0 &&
              ' 最初と最後の変更箇所の間は、書式なしのテキストに置き換わります。'}
          </p>
        )}
        <div className="io-canvas-properties">
          {(Object.keys(boxLabels) as (keyof SelectionBox)[]).map((name) => (
            <label key={name}>
              {boxLabels[name]}
              <input
                type="number"
                min="1"
                value={box[name] || ''}
                onChange={(e) => setBox({ ...box, [name]: Number(e.target.value) })}
              />
            </label>
          ))}
          <label>
            選択色 <ColorSelect value={color} onChange={setColor} />
          </label>
          <label>
            配置する文字 <input value={text} onChange={(e) => setText(e.target.value)} />
          </label>
        </div>
        <div className="studio-toolbar">
          <button
            className="button secondary"
            onClick={() => run(() => formatCanvas(document, index, id, box, { type: 'FG', color }))}
          >
            文字色を適用
          </button>
          <button
            className="button secondary"
            onClick={() => run(() => formatCanvas(document, index, id, box, { type: 'BG', color }))}
          >
            選択範囲の背景色を適用
          </button>
          <button
            className="button secondary"
            onClick={() => run(() => formatCanvas(document, index, id, box, { type: 'UL' }))}
          >
            下線を付ける
          </button>
          {kind === 'IOSpool' && (
            <>
              <button
                className="button secondary"
                onClick={() => clipboard('copy')}
                disabled={!size}
              >
                矩形をコピー
              </button>
              <button
                className="button secondary"
                onClick={() => clipboard('cut')}
                disabled={!size}
              >
                矩形を切り取り
              </button>
              <button
                className="button secondary"
                onClick={() => clipboard('paste')}
                disabled={!size || !block}
              >
                矩形を貼り付け
              </button>
              {(['row', 'column'] as const).map((axis) => (
                <label key={axis}>
                  {axis === 'row' ? '移動先の行' : '移動先の列'}{' '}
                  <input
                    type="number"
                    min={1}
                    value={destination[axis] || ''}
                    onChange={(e) =>
                      setDestination({ ...destination, [axis]: Number(e.target.value) })
                    }
                  />
                </label>
              ))}
              <button
                type="button"
                className="button secondary"
                disabled={!reportTools}
                onClick={() => {
                  if (run(() => moveReportBox(document, index, id, box, destination)))
                    setBox({ ...box, ...destination });
                }}
              >
                矩形を移動（上書き）
              </button>
              <button
                className="button secondary"
                onClick={() => run(() => clearReportBox(document, index, id, box))}
              >
                選択範囲の書式をクリア
              </button>
            </>
          )}
          <button
            className="button secondary"
            onClick={() => run(() => positionCanvas(document, index, id, box))}
          >
            選択範囲に罫線を引く
          </button>
          <button
            className="button secondary"
            disabled={!text}
            onClick={() =>
              run(() =>
                positionCanvas(
                  document,
                  index,
                  id,
                  { ...box, height: 1, width: [...text].length },
                  text,
                ),
              )
            }
          >
            開始位置に文字を配置
          </button>
        </div>
      </fieldset>
      {!!styles.length && (
        <details>
          <summary>適用済み書式 ({styles.length})</summary>
          <ul>
            {styles.map((style, position) => (
              <li key={style.id}>
                <code>{style.attributes.Value || '（空）'}</code>
                {!parseIOStyle(style.attributes.Value ?? '', stored.length) && ' — 未対応'}{' '}
                {(
                  [
                    [-1, '前へ'],
                    [1, '後へ'],
                  ] as const
                ).map(([delta, label]) => (
                  <button
                    key={label}
                    type="button"
                    className="button secondary small"
                    disabled={position + delta < 0 || position + delta >= styles.length}
                    onClick={() => run(() => moveCanvasStyle(document, index, id, style.id, delta))}
                  >
                    書式を{label}
                  </button>
                ))}
                <button
                  className="button secondary"
                  onClick={() => run(() => removeCanvasStyle(document, index, id, style.id))}
                >
                  この書式を削除
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      <Fields {...{ document, index, id, kind, run }} />
    </>
  );
}
function ColorSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {!isIOColor(value) && <option value={value}>未対応: {value || '（空）'}</option>}
      {Object.keys(ioColors).map((color) => (
        <option key={color}>{color}</option>
      ))}
    </select>
  );
}
function Preview({
  text,
  size,
  background,
  fontSize,
  box,
  styles,
  onSelect,
  onClipboard,
  rectangular,
}: {
  text: string;
  size?: [number, number];
  background: string;
  fontSize?: string;
  box: SelectionBox;
  styles: Style[];
  onSelect?: (box: SelectionBox) => void;
  onClipboard?: (action: 'copy' | 'cut' | 'paste') => void;
  rectangular: boolean;
}) {
  const metric = useRef<HTMLSpanElement>(null);
  const anchor = useRef<{ pointer: number; cell: CanvasCell } | null>(null);
  function cell(e: PointerEvent<HTMLPreElement>): CanvasCell | undefined {
    if (!size || !metric.current) return;
    const rect = metric.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    return {
      row: Math.min(size[1], Math.max(1, 1 + Math.floor((e.clientY - rect.top) / rect.height))),
      column: Math.min(size[0], Math.max(1, 1 + Math.floor((e.clientX - rect.left) / rect.width))),
    };
  }
  const formats = styles.flatMap(
    (entry) => parseIOStyle(entry.attributes.Value ?? '', text.length) ?? [],
  );
  let selection: ReturnType<typeof boxRanges> = [];
  if (size) {
    try {
      selection = boxRanges(text, size, box);
    } catch {
      /* Outside the current canvas. */
    }
  }
  const edges = [
    ...new Set([
      0,
      text.length,
      ...[...formats, ...(rectangular ? [] : selection)].flatMap(({ start, end }) => [
        start,
        Math.min(end, text.length),
      ]),
    ]),
  ].sort((a, b) => a - b);
  const bg = isIOColor(background) ? ioColors[background] : undefined;
  return (
    <div
      className="io-canvas-preview"
      role="region"
      aria-label="キャンバス プレビュー"
      tabIndex={0}
      onKeyDown={(e) => {
        if (
          !onClipboard ||
          e.defaultPrevented ||
          !acceptsRuntimeKey(e) ||
          !(e.ctrlKey || e.metaKey) ||
          e.altKey ||
          e.shiftKey
        )
          return;
        const action = { c: 'copy', x: 'cut', v: 'paste' }[e.key.toLowerCase()] as
          | 'copy'
          | 'cut'
          | 'paste'
          | undefined;
        if (action) {
          e.preventDefault();
          onClipboard(action);
        }
      }}
    >
      <pre
        className={onSelect ? 'io-canvas-drag' : undefined}
        onPointerDown={(e) => {
          if (!onSelect || e.button !== 0 || e.pointerType !== 'mouse') return;
          const start = cell(e);
          if (!start) return;
          e.preventDefault();
          e.currentTarget.parentElement?.focus();
          e.currentTarget.setPointerCapture(e.pointerId);
          anchor.current = { pointer: e.pointerId, cell: start };
          onSelect(rectangleBetween(start, start));
        }}
        onPointerMove={(e) => {
          if (anchor.current?.pointer !== e.pointerId) return;
          const end = cell(e);
          if (end) onSelect?.(rectangleBetween(anchor.current.cell, end));
        }}
        onLostPointerCapture={() => {
          anchor.current = null;
        }}
        style={{
          backgroundColor: bg,
          color: ['BLACK', 'BLUE', 'GRAY'].includes(background) ? 'white' : 'black',
          minWidth: size ? `calc(${size[0]}ch + 0.5rem)` : undefined,
          minHeight: size ? `calc(${size[1] * 1.35}em + 0.5rem)` : undefined,
          fontSize:
            fontSize && /^\d+$/.test(fontSize) && +fontSize >= 8 && +fontSize <= 48
              ? `${fontSize}px`
              : undefined,
        }}
      >
        {rectangular && <span ref={metric} aria-hidden="true" className="io-canvas-metric" />}
        {rectangular &&
          size &&
          Object.values(box).every((n) => Number.isInteger(n) && n > 0) &&
          box.column + box.width - 1 <= size[0] &&
          box.row + box.height - 1 <= size[1] && (
            <span
              aria-hidden="true"
              className="io-canvas-box io-canvas-selected"
              style={{
                top: `calc(0.25rem + ${(box.row - 1) * 1.35}em)`,
                left: `calc(0.25rem + ${box.column - 1}ch)`,
                width: `${box.width}ch`,
                height: `${box.height * 1.35}em`,
              }}
            />
          )}
        {edges.slice(0, -1).map((start, i) => {
          const css: CSSProperties = {};
          for (const style of formats) {
            if (style.start > start || style.end <= start) continue;
            if (style.type === 'UL') css.textDecoration = 'underline';
            else if (style.type === 'BG') css.backgroundColor = ioColors[style.color];
            else css.color = ioColors[style.color];
          }
          const selected =
            !rectangular && selection.some((range) => range.start <= start && range.end > start);
          return (
            <span key={start} style={css} className={selected ? 'io-canvas-selected' : undefined}>
              {text.slice(start, edges[i + 1])}
            </span>
          );
        })}
      </pre>
    </div>
  );
}
const fieldLabels = {
  Name: '項目名',
  Label: 'ラベル',
  SortKey: '項目順序',
  Descriptions: '項目説明',
} as const;
function Fields({
  document,
  index,
  id,
  kind,
  run,
}: {
  document: ModelDocument;
  index: number;
  id: string;
  kind: IOCanvas['kind'];
  run: Run;
}) {
  const [field, selectField] = useState('');
  const [draft, setDraft] = useState<FieldValues>({});
  const fields = canvasFields(document, id);
  const current = fields.find((item) => item.id === field);
  const values = { ...current?.attributes, ...draft } as FieldValues;
  const type = values.IOType ?? (current ? '' : 'INPUT');
  return (
    <section aria-label="キャンバス項目一覧">
      <h4>項目一覧</h4>
      <label>
        キャンバス項目を選択{' '}
        <select
          value={current?.id ?? ''}
          onChange={(e) => {
            selectField(e.target.value);
            setDraft({});
          }}
        >
          <option value="">新しい項目</option>
          {fields.map((item) => (
            <option key={item.id} value={item.id}>
              {item.attributes.SortKey}{' '}
              {item.attributes.Label || item.attributes.Name || '名称なし'}
            </option>
          ))}
        </select>
      </label>
      <div className="io-canvas-properties">
        {(Object.keys(fieldLabels) as (keyof typeof fieldLabels)[]).map((name) => (
          <label key={name}>
            {fieldLabels[name]}
            {name === 'Descriptions' ? (
              <textarea
                value={values[name] ?? ''}
                onChange={(e) => setDraft({ ...draft, [name]: e.target.value })}
              />
            ) : (
              <input
                value={values[name] ?? ''}
                onChange={(e) => setDraft({ ...draft, [name]: e.target.value })}
              />
            )}
          </label>
        ))}
        {kind === 'IOPanel' && (
          <label>
            フォーム項目タイプ{' '}
            <select value={type} onChange={(e) => setDraft({ ...draft, IOType: e.target.value })}>
              {!Object.hasOwn(panelTypes, type) && (
                <option value={type}>未対応: {type || '（空）'}</option>
              )}
              {Object.entries(panelTypes).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="studio-toolbar">
        <button
          className="button primary"
          onClick={() => {
            if (run(() => saveCanvasField(document, index, id, draft, current?.id))) setDraft({});
          }}
        >
          {current ? 'キャンバス項目を反映' : 'キャンバス項目を追加'}
        </button>
        {current && (
          <>
            <button
              className="button secondary"
              disabled={fields[0]?.id === field}
              onClick={() => run(() => moveCanvasField(document, index, id, field, -1))}
            >
              キャンバス項目を上へ
            </button>
            <button
              className="button secondary"
              disabled={fields.at(-1)?.id === field}
              onClick={() => run(() => moveCanvasField(document, index, id, field, 1))}
            >
              キャンバス項目を下へ
            </button>
            <button
              className="button secondary"
              onClick={() => {
                if (run(() => deleteCanvasField(document, index, id, field))) {
                  selectField('');
                  setDraft({});
                }
              }}
            >
              キャンバス項目を削除
            </button>
          </>
        )}
      </div>
    </section>
  );
}
