import { useId, type ReactNode } from 'react';
import {
  screenColumnGrid,
  screenStructureLayout,
  type ModelDocument,
  type ModelFunction,
  type ScreenField,
} from '@xtea/model';
import './screen-layout.css';

/** Runtime tables and the inert preview use the same grid projection. */
export function ScreenTable({
  document,
  table,
  columns,
  leading = 0,
  trailing = 0,
  className = '',
  children,
}: {
  document: ModelDocument;
  table: string;
  columns: ScreenField[];
  leading?: number;
  trailing?: number;
  className?: string;
  children: ReactNode;
}) {
  const id = 'screen-grid-' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const grid = screenColumnGrid(document, table, columns, leading, trailing);
  return (
    <div id={id} className={'screen-table ' + className}>
      <style>
        {`#${id} tr { grid-template-columns: ${grid.tracks}; grid-template-rows: repeat(${grid.rows}, minmax(2.5rem, auto)); }\n` +
          grid.cells
            .map(
              (cell, index) =>
                `#${id} tr > :nth-child(${index + 1}) { grid-column: ${cell.gridColumn}; grid-row: ${cell.gridRow}; }`,
            )
            .join('\n')}
      </style>
      {children}
    </div>
  );
}

/** Shared structure placement; the editor shows a static sample, the runtime supplies real nodes. */
export function ScreenStructure({
  document,
  fn,
  enabled = true,
  preview = false,
  onNavigate,
  navigation,
  children,
}: {
  document: ModelDocument;
  fn: ModelFunction;
  enabled?: boolean;
  preview?: boolean;
  onNavigate?: (path: string) => void;
  navigation?: ReactNode;
  children: ReactNode;
}) {
  const layout = screenStructureLayout(document, fn);
  if (!enabled || !layout) return children;
  return (
    <div className="screen-structure">
      <aside aria-label="構成ツリー配置" style={{ width: layout.width, flexBasis: layout.width }}>
        <h4>{layout.caption}</h4>
        {onNavigate && (
          <button
            type="button"
            className="text-button"
            onClick={() => onNavigate('StructureViewWidth')}
          >
            構成定義へ
          </button>
        )}
        {navigation ?? (preview ? <p>配置見本（実データではありません）</p> : null)}
        {preview && (
          <ul aria-label="構成ノード見本">
            <li>
              <span>ルート: {layout.rootText}</span>
              <ul>
                <li>子: {layout.nodeText}</li>
                <li>子: {layout.nodeText}</li>
              </ul>
            </li>
          </ul>
        )}
        {preview && (
          <>
            <small>
              {layout.table} / {layout.upper.join(';')} → {layout.child.join(';')}
            </small>
            {layout.orderBy && <p>一覧順: {layout.orderBy}（未評価）</p>}
            {(layout.defaultIcon || layout.iconField || layout.icons) && (
              <p>
                画像条件（未取得）: {layout.defaultIcon} / {layout.iconField} / {layout.iconValues}{' '}
                / {layout.icons}
              </p>
            )}
          </>
        )}
      </aside>
      <div className="screen-structure-content">{children}</div>
    </div>
  );
}
