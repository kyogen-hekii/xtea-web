import { useState, type CSSProperties } from 'react';
import {
  addCanvas,
  boxRanges,
  canvasDefaults,
  canvasFields,
  canvasSize,
  canvasStyles,
  canvasText,
  copyCanvas,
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
  panelTypes,
  parseIOStyle,
  positionCanvas,
  removeCanvasStyle,
  saveCanvas,
  saveCanvasField,
  type CanvasValues,
  type FieldValues,
  type IOCanvas,
  type ModelDocument,
  type SelectionBox,
  type Style,
} from '@xtea/model';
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
  let canvases: IOCanvas[];
  try {
    canvases = ioCanvases(document, index);
  } catch (e) {
    return <p role="status">{String(e)}</p>;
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
                  if (run(() => deleteCanvas(document, index, current.id))) select('');
                }}
              >
                キャンバスを削除
              </button>
            </>
          )}
        </div>
        {current && <CanvasEditor key={current.id} {...{ document, index, current, run }} />}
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
}: {
  document: ModelDocument;
  index: number;
  current: IOCanvas;
  run: Run;
}) {
  const [draft, setDraft] = useState<CanvasValues>({});
  const [image, setImage] = useState<string>();
  const [box, setBox] = useState<SelectionBox>({ row: 1, column: 1, width: 1, height: 1 });
  const [color, setColor] = useState('BLUE');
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
            {styles.map((style) => (
              <li key={style.id}>
                <code>{style.attributes.Value || '（空）'}</code>
                {!parseIOStyle(style.attributes.Value ?? '', stored.length) && ' — 未対応'}{' '}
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
}: {
  text: string;
  size?: [number, number];
  background: string;
  fontSize?: string;
  box: SelectionBox;
  styles: Style[];
}) {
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
      ...[...formats, ...selection].flatMap(({ start, end }) => [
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
    >
      <pre
        style={{
          backgroundColor: bg,
          color: ['BLACK', 'BLUE', 'GRAY'].includes(background) ? 'white' : 'black',
          minWidth: size ? `${size[0]}ch` : undefined,
          minHeight: size ? `${size[1] * 1.35}em` : undefined,
          fontSize:
            fontSize && /^\d+$/.test(fontSize) && +fontSize >= 8 && +fontSize <= 48
              ? `${fontSize}px`
              : undefined,
        }}
      >
        {edges.slice(0, -1).map((start, i) => {
          const css: CSSProperties = {};
          for (const style of formats) {
            if (style.start > start || style.end <= start) continue;
            if (style.type === 'UL') css.textDecoration = 'underline';
            else if (style.type === 'BG') css.backgroundColor = ioColors[style.color];
            else css.color = ioColors[style.color];
          }
          const selected = selection.some((range) => range.start <= start && range.end > start);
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
