import type { RuntimeColumn, RuntimeRecord } from '@xtea/model';
import { Icon } from './components';

export function RuntimeTable({
  columns,
  records,
  sort,
  onSort,
  onOpen,
}: {
  columns: RuntimeColumn[];
  records: RuntimeRecord[];
  sort?: { source: string; direction: 'asc' | 'desc' };
  onSort?: (source: string) => void;
  onOpen?: (key: string) => void;
}) {
  const visible = columns.filter((column) => column.visible);
  return (
    <div className="business-table-scroll" role="region" aria-label="部門一覧" tabIndex={0}>
      <table className="business-table">
        <thead>
          <tr>
            {visible.map((column) => (
              <th
                key={column.source}
                scope="col"
                aria-sort={
                  sort?.source === column.source
                    ? sort.direction === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : undefined
                }
              >
                {onSort ? (
                  <button onClick={() => onSort(column.source)}>
                    {column.caption}
                    <span aria-hidden="true">
                      {sort?.source === column.source
                        ? sort.direction === 'asc'
                          ? '↑'
                          : '↓'
                        : '↕'}
                    </span>
                  </button>
                ) : (
                  column.caption
                )}
              </th>
            ))}
            {onOpen && (
              <th scope="col">
                <span className="sr-only">操作</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {records.map((record) => (
            <tr key={record.key}>
              {visible.map((column, index) => (
                <td key={column.source}>
                  {index === 0 && onOpen ? (
                    <button className="record-title" onClick={() => onOpen(record.key)}>
                      <strong>{record.values[column.source] || '—'}</strong>
                      <small>{record.key}</small>
                    </button>
                  ) : (
                    <span
                      className={
                        column.source === 'AT010.NRKANRISYA' || column.source === 'AT010.CDBUMON'
                          ? 'record-code'
                          : 'record-text'
                      }
                      title={record.values[column.source] ?? ''}
                    >
                      {record.values[column.source] || '—'}
                    </span>
                  )}
                </td>
              ))}
              {onOpen && (
                <td className="record-action">
                  <button
                    className="icon-button"
                    aria-label={record.key + ' の詳細'}
                    onClick={() => onOpen(record.key)}
                  >
                    <Icon name="arrow" size={17} />
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
