import { DatabaseSync } from 'node:sqlite';
import type { AppRecord } from '@xtea/model';
import { bindQueryValue, registerQueryFunctions } from './application-sql';
import { quoteIdentifier as quote } from './application-store';
import type { EvaluatedQuery } from './application-query';
import { virtualFloatingField } from './application-virtual-floating';

/** Isolated transient values, using the same typed SQLite comparisons as physical queries. */
export function selectEvaluated(
  records: AppRecord[],
  query: Pick<EvaluatedQuery, 'columns' | 'where' | 'params' | 'ordering'>,
  offset: number,
  limit: number,
) {
  const db = new DatabaseSync(':memory:');
  try {
    registerQueryFunctions(db);
    db.exec(
      'CREATE TABLE results (row_index INTEGER PRIMARY KEY, ' +
        query.columns
          .map(
            ({ name, field }) =>
              quote(name) +
              (['SMALLINT', 'INTEGER', 'BIGINT', 'BOOLEAN'].includes(field.type)
                ? ' INTEGER'
                : virtualFloatingField(field)
                  ? ' REAL'
                  : ' TEXT'),
          )
          .join(', ') +
        ')',
    );
    const insert = db.prepare(
      'INSERT INTO results VALUES (' +
        Array(query.columns.length + 1)
          .fill('?')
          .join(', ') +
        ')',
    );
    records.forEach((record, index) =>
      insert.run(
        index,
        ...query.columns.map(({ source, field }) => {
          const value = record.values[source] ?? null;
          if (
            value === null ||
            (value === '' && ['DATE', 'TIME', 'TIMESTAMP'].includes(field.type))
          )
            return null;
          return bindQueryValue(field, value);
        }),
      ),
    );
    const total = Number(
      db.prepare('SELECT COUNT(*) AS n FROM results' + query.where).get(...query.params)!.n,
    );
    const selected = db
      .prepare(
        'SELECT row_index FROM results' +
          query.where +
          ' ORDER BY ' +
          query.ordering +
          ' LIMIT ? OFFSET ?',
      )
      .all(...query.params, limit, offset);
    return { records: selected.map((row) => records[Number(row.row_index)]!), total };
  } finally {
    db.close();
  }
}
