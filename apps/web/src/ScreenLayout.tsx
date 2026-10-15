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

/** A definition-only structure region. Runtime traversal belongs to R19; never fake records. */
export function ScreenStructure({
  document,
  fn,
  enabled = true,
  preview = false,
  onNavigate,
  children,
}: {
  document: ModelDocument;
  fn: ModelFunction;
  enabled?: boolean;
  preview?: boolean;
  onNavigate?: (path: string) => void;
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
        <p>
          {preview
            ? '配置見本（実データではありません）'
            : '構成データの展開・逆展開・選択は未実装です（R19）。'}
        </p>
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
        <small>
          {layout.table} / {layout.upper.join(';')} → {layout.child.join(';')}
        </small>
        {layout.orderBy && <p>一覧順: {layout.orderBy}（未評価）</p>}
        {(layout.defaultIcon || layout.iconField || layout.icons) && (
          <p>
            画像条件（未取得）: {layout.defaultIcon} / {layout.iconField} / {layout.iconValues} /{' '}
            {layout.icons}
          </p>
        )}
      </aside>
      <div className="screen-structure-content">{children}</div>
    </div>
  );
}
