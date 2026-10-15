import { useState, type CSSProperties } from 'react';
import {
  buttonDefinitions,
  definitionButtonKeys,
  listButtons,
  batchButtons,
  batchButtonKeys,
  aggregateButtons,
  additionListControls,
  recordButtons,
  recordButtonKeys,
  headerButtons,
  screenItemRows,
  screenColumnGrid,
  screenItemLayout,
  screenLayoutGroups,
  screenLayoutProblems,
  screenLayoutSource,
  screenSize,
  screenDialogSize,
  type ModelDocument,
  type ModelFunction,
  type ScreenField,
  type LayoutGroup,
} from '@xtea/model';
import { Modal } from './components';
import { ScreenStructure } from './ScreenLayout';
import { runtimeTabKeyDown } from './runtime-controls';
import './record-controls.css';
import './definition-preview.css';

/** Deliberately accepts definitions only. No project ID, API client, launcher or runtime provider. */
export function DefinitionPreview({
  document,
  fn,
  onClose,
  onNavigate,
}: {
  document: ModelDocument;
  fn: ModelFunction;
  onClose: () => void;
  onNavigate: (path: string) => void;
}) {
  const [tab, setTab] = useState(fn.tabs?.[0]?.id ?? '');
  const [detailId, setDetailId] = useState(fn.details[0]?.id ?? '');
  const [mode, setMode] = useState<'DISPLAY' | 'ADD' | 'EDIT' | 'COPY'>('DISPLAY');
  const [stage, setStage] = useState<'main' | 'edit'>('main');
  const [candidate, setCandidate] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [message, setMessage] = useState('ボタンや機能キーは動作の説明だけを表示します。');
  const problems = screenLayoutProblems(document, fn);
  const size = screenSize(fn);
  const detailIndex = fn.details.findIndex((detail) => detail.id === detailId);
  const detail = fn.details[detailIndex];
  const definitions =
    candidate && fn.addRowList
      ? fn.addRowList.buttons
      : buttonDefinitions(document, fn, fn.type === 'XF300' && detail ? detailIndex : undefined);
  let buttons: {
    id: string;
    caption: string;
    action?: string;
    reason?: string;
    number?: string;
    position?: number;
    enabled: boolean;
  }[] = [];
  let keys: Record<string, string> = {};
  try {
    if (candidate) {
      const controls = additionListControls(definitions);
      buttons = controls.buttons;
      keys = controls.keys;
    } else if (fn.type === 'XF200') {
      const recordActions = recordButtons({ ...fn, buttons: definitions }, mode, {});
      buttons = recordActions;
      keys = recordButtonKeys(document, fn, { mode, buttons: recordActions });
    } else if (fn.type === 'XF100') {
      buttons = listButtons(document, fn);
      keys = definitionButtonKeys(definitions);
    } else if (fn.type === 'XF110') {
      buttons = batchButtons(document, fn, stage);
      keys = batchButtonKeys(document, fn, stage);
    } else if (fn.type === 'XF310') {
      buttons = aggregateButtons(document, fn);
      keys = definitionButtonKeys(definitions);
    } else if (fn.type === 'XF300' && detail) {
      buttons = headerButtons(document, fn, detail.id, new Set());
      keys = definitionButtonKeys(definitions);
    } else {
      buttons = definitions.map((button, index) => ({
        ...button,
        id: String(index),
        enabled: true,
      }));
      keys = definitionButtonKeys(definitions);
    }
  } catch (error) {
    // Invalid drafts must remain inspectable; never mount a runtime to recover presentation.
    buttons = definitions.map((button, index) => ({
      ...button,
      id: String(index),
      enabled: false,
      reason: String(error),
    }));
    keys = definitionButtonKeys(definitions);
  }
  const simulate = (button: (typeof buttons)[number]) => {
    const index = Number(button.id.replace('definition-', ''));
    const definition = definitions[index];
    setMessage(
      `シミュレーションのみ: ${button.caption} / ${definition?.action ?? button.action ?? '未対応'}${button.reason ? ' / ' + button.reason : ''}。実行・保存・呼び出しは行いません。`,
    );
  };
  function item(group: LayoutGroup, field: ScreenField, index: number, placement?: CSSProperties) {
    const layout = screenItemLayout(document, group.table, field, group.kind);
    if (!layout.visible && !showHidden) return null;
    return (
      <div
        key={index}
        className={`record-field ${layout.horizontal ? 'horizontal' : ''} ${!layout.visible ? 'preview-hidden' : ''}`}
        data-preview-source={field.source}
        data-preview-path={`${group.path}[${index + 1}]`}
        style={{
          ...placement,
          width: group.kind === 'columns' ? '100%' : layout.width,
          maxWidth:
            group.kind === 'columns'
              ? undefined
              : layout.width
                ? `min(100%, ${layout.width}px)`
                : undefined,
          marginTop: !layout.horizontal ? layout.margin : undefined,
          marginInlineStart: layout.horizontal ? layout.margin : undefined,
        }}
      >
        <button
          type="button"
          className="text-button"
          onClick={() => onNavigate(`${group.path}[${index + 1}]`)}
        >
          <span
            className={layout.noCaption ? 'sr-only' : undefined}
            style={{ maxWidth: layout.captionWidth }}
          >
            {layout.caption}
          </span>
          <small> {field.source} を編集</small>
        </button>
        {!layout.visible && <strong>非表示（検査用）</strong>}
        <small>
          幅 {layout.width ?? '自動'} / 行 {layout.rows}
          {layout.rows > 10 ? '（配置見本は10行まで）' : ''}
        </small>
        <div
          className="preview-value"
          style={{
            minHeight: `${Math.min(layout.rows, 10) * 1.5}em`,
            textAlign:
              layout.alignment === 'RIGHT'
                ? 'right'
                : layout.alignment === 'CENTER'
                  ? 'center'
                  : undefined,
          }}
        >
          {layout.kind} — プレビュー用の値
        </div>
        {layout.comment && <small>{layout.comment}</small>}
      </div>
    );
  }
  function groupView(group: LayoutGroup, members = group.items) {
    if (!members.length) return null;
    const visible = showHidden
      ? members.map((field) => ({
          ...field,
          visible: true,
          options: field.options.replace(/(?:^|,)\s*HIDDEN\s*(?=,|$)/g, ''),
        }))
      : members;
    const columnItems = visible.filter(
      (field) => showHidden || screenItemLayout(document, group.table, field, group.kind).visible,
    );
    const grid = screenColumnGrid(document, group.table, columnItems);
    // The row interpreter is the same as ExecutionRecord; field identity is kept by index,
    // including duplicate sources in invalid imported drafts.
    return (
      <section key={group.path} aria-label={'配置 ' + group.label}>
        <h4>{group.label}</h4>
        {group.kind === 'columns' ? (
          <div className="preview-column-scroll">
            <div
              className="preview-columns"
              style={{
                gridTemplateColumns: grid.tracks,
                gridTemplateRows: `repeat(${grid.rows}, minmax(2.5rem, auto))`,
              }}
            >
              {columnItems.map((field, index) => {
                const original = showHidden ? members[visible.indexOf(field)]! : field;
                return item(group, original, group.items.indexOf(original), grid.cells[index]);
              })}
            </div>
          </div>
        ) : (
          screenItemRows(visible, group.kind).map((row, index) => (
            <div className="record-row" key={index}>
              {row.map((field) => {
                const original = showHidden ? members[visible.indexOf(field)]! : field;
                return item(group, original, group.items.indexOf(original));
              })}
            </div>
          ))
        )}
      </section>
    );
  }
  const groups = screenLayoutGroups(document, fn, stage);
  const fields = groups.find((group) => group.path === 'fields')!;
  return (
    <Modal
      title={'起動前プレビュー: ' + fn.name}
      onClose={onClose}
      width={screenDialogSize(fn).width}
      height={size.height}
      buttonKeys={keys}
    >
      <section className="definition-preview" aria-label="定義の起動前プレビュー">
        <p className="notice">
          現在の下書き /
          未適用・未実行。ログイン、読取、ルール、DB、採番は実行しません。動的な表示変更・候補値・セッション変数は評価しません。
        </p>
        <p>
          画面サイズ: {size.value || '既定'}（小画面では折り返し・スクロール） / {fn.type}
        </p>
        <div className="definition-tools">
          <label className="check-label">
            <input
              type="checkbox"
              checked={showHidden}
              onChange={(e) => setShowHidden(e.target.checked)}
            />
            非表示項目を検査
          </label>
          {!!fn.addRowList && (
            <label className="check-label">
              <input
                type="checkbox"
                checked={candidate}
                onChange={(e) => setCandidate(e.target.checked)}
              />
              行追加候補の画面を確認
            </label>
          )}
          {fn.type === 'XF200' && (
            <label>
              想定モード
              <select
                aria-label="プレビューモード"
                value={mode}
                onChange={(e) => setMode(e.target.value as typeof mode)}
              >
                {['DISPLAY', 'ADD', 'EDIT', 'COPY'].map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
          )}
          {fn.type === 'XF110' && (
            <label>
              段階
              <select
                aria-label="プレビュー段階"
                value={stage}
                onChange={(e) => setStage(e.target.value as typeof stage)}
              >
                <option value="main">選択</option>
                <option value="edit">編集</option>
              </select>
            </label>
          )}
          <button type="button" className="button secondary" onClick={() => onNavigate('name')}>
            機能定義へ
          </button>
        </div>
        <div
          className="preview-canvas"
          style={{ maxHeight: size.height ? `min(65vh, ${size.height}px)` : undefined }}
        >
          <ScreenStructure
            document={document}
            fn={fn}
            enabled={!candidate}
            preview
            onNavigate={onNavigate}
          >
            {!candidate &&
              groupView(
                fields,
                fields.items.filter((field) => !field.tab),
              )}
            {!candidate && fn.type === 'XF200' && !!fn.tabs?.length && (
              <>
                <div
                  role="tablist"
                  aria-label="プレビュー入力タブ"
                  className="record-tabs"
                  onKeyDown={runtimeTabKeyDown}
                >
                  {fn.tabs.map((entry, index) => (
                    <button
                      type="button"
                      role="tab"
                      key={index}
                      aria-selected={tab === entry.id}
                      tabIndex={tab === entry.id ? 0 : -1}
                      onClick={() => setTab(entry.id)}
                    >
                      {entry.caption || 'タブ ' + (index + 1)}
                    </button>
                  ))}
                </div>
                <div role="tabpanel" aria-label="プレビュータブ項目">
                  <button
                    type="button"
                    className="text-button"
                    onClick={() =>
                      onNavigate(
                        `tabs[${(fn.tabs ?? []).findIndex((entry) => entry.id === tab) + 1}]`,
                      )
                    }
                  >
                    このタブを編集
                  </button>
                  {groupView(
                    fields,
                    fields.items.filter((field) => field.tab === tab),
                  )}
                </div>
              </>
            )}
            {!candidate &&
              showHidden &&
              groupView(
                { ...fields, label: '不明な配置先タブの項目' },
                fields.items.filter(
                  (field) => field.tab && !fn.tabs?.some((entry) => entry.id === field.tab),
                ),
              )}
            {!candidate && fn.type === 'XF300' && !!fn.details.length && (
              <div
                role="tablist"
                aria-label="プレビュー明細タブ"
                className="record-tabs"
                onKeyDown={runtimeTabKeyDown}
              >
                {fn.details.map((entry) => (
                  <button
                    type="button"
                    key={entry.id}
                    role="tab"
                    aria-selected={detailId === entry.id}
                    tabIndex={detailId === entry.id ? 0 : -1}
                    onClick={() => setDetailId(entry.id)}
                  >
                    {entry.name || entry.table}
                  </button>
                ))}
              </div>
            )}
            {groups
              .filter(
                (group) =>
                  group.path !== 'fields' &&
                  (candidate
                    ? group.path.startsWith('addRowList.')
                    : !group.path.startsWith('addRowList.')) &&
                  (!group.path.startsWith('details[') ||
                    group.path.startsWith(`details[${detailId}]`)),
              )
              .map((group) => groupView(group))}
          </ScreenStructure>
        </div>
        <h4>操作・機能キー（説明のみ）</h4>
        <div className="preview-actions">
          {buttons.map((button) => {
            const definition = definitions[Number(button.id.replace('definition-', ''))];
            return (
              <div key={button.id}>
                <button
                  type="button"
                  className="button secondary"
                  data-function-button={button.id}
                  data-button-position={candidate ? button.position : undefined}
                  aria-keyshortcuts={
                    Object.entries(keys)
                      .filter(([, id]) => id === button.id)
                      .map(([key]) => key)
                      .join(' ') || undefined
                  }
                  aria-label={'動作の説明: ' + button.caption}
                  onClick={() => simulate(button)}
                >
                  {Object.entries(keys)
                    .filter(([, id]) => id === button.id)
                    .map(([key]) => key)
                    .join(' / ')}{' '}
                  {button.caption}
                </button>
                <small>
                  位置{' '}
                  {definition?.position ?? (definition ? definitions.indexOf(definition) : '標準')}{' '}
                  {button.enabled ? '' : '（実行時は利用不可）'}
                </small>
                {definition && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() =>
                      onNavigate(
                        `${candidate ? 'addRowList.' : fn.type === 'XF300' && detail ? `details[${detail.id}].` : ''}buttons[${definitions.indexOf(definition) + 1}]`,
                      )
                    }
                  >
                    ボタン定義へ
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <p role="status" className="preview-simulation">
          {message}
        </p>
        <section aria-label="配置診断">
          <h4>配置診断</h4>
          {!problems.length ? (
            <p>静的配置の問題はありません。</p>
          ) : (
            <ul>
              {problems.map((problem, index) => (
                <li key={index}>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => onNavigate(problem.path)}
                  >
                    {problem.path}: {problem.message}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p>
            元Swingのフォント計測・AUTO幅は再現しません。構成ツリーは配置見本のみで、実データの展開・逆展開・ノード選択はR19待ちです。画像・候補・外部資料は取得しません。保持情報の未知属性は解釈せず保持します。
          </p>
        </section>
        <details>
          <summary>保持情報・未解釈のメタデータ（読取のみ）</summary>
          <pre>{JSON.stringify(fn, null, 2)}</pre>
          <h4>元の機能要素（変更前・実行しない）</h4>
          <pre>
            {JSON.stringify(
              screenLayoutSource(document, fn) ?? '元要素なし、または一意に解決できません',
              null,
              2,
            )}
          </pre>
        </details>
      </section>
    </Modal>
  );
}
