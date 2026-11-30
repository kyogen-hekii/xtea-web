import { parseSqlTemporal, type SqlTemporalFamily } from '@xtea/model';
import { operatorInputLimit, withGuestOperatorSql } from './application-operator-input';
import type { OperatorRequest } from './application-table-operator';
import { externalFailure, type ExternalTarget } from './external-database';

export const externalInsertLimit = 1000;

/** Bounded, single-table SQL profile using the shared guest lexer and resource
 * limits. Keep numeric spelling instead of reading rounded JS parser values.
 * No authored SQL (including identifiers) reaches PostgreSQL. */
export function lowerExternalWrite(input: OperatorRequest, target: ExternalTarget) {
  if (!input.sqlText) return { request: input };
  const text = input.sqlText;
  const operation = input.operation.toLowerCase();
  const unsupported = (): never =>
    externalFailure(
      'TableOperator SQL: PostgreSQL更新は単一の論理表、リテラル値とAND等値・IS NULL条件のみ対応しています。',
    );
  return withGuestOperatorSql(
    { kind: 'write', text },
    (tokens) => tokens.filter(({ text }) => !text.startsWith('--') && !text.startsWith('/*')),
    () => {},
    (tokens): { request: OperatorRequest; inserts?: Record<string, string | null>[] } => {
      let index = 0;
      const peek = () => tokens[index]?.text ?? '';
      const accept = (word: string) => {
        if (peek().toUpperCase() !== word) return false;
        index++;
        return true;
      };
      const require = (word: string) => {
        if (!accept(word)) unsupported();
      };
      const identifier = () => {
        const spelling = peek();
        index++;
        if (/^"(?:[^"]|"")+"$/.test(spelling))
          return { name: spelling.slice(1, -1).replaceAll('""', '"'), quoted: true };
        if (/^[\p{L}_][\p{L}\p{N}_$]*$/u.test(spelling)) return { name: spelling, quoted: false };
        return unsupported();
      };
      const matches = (id: string, token: ReturnType<typeof identifier>) =>
        token.quoted ? id === token.name : id.toUpperCase() === token.name.toUpperCase();
      const field = () => {
        const token = identifier();
        const found = target.table.fields.filter((f) => !f.virtual && matches(f.id, token));
        return found.length === 1 ? found[0]!.id : unsupported();
      };
      const literal = (id: string) => {
        if (accept('NULL')) return null;
        const type = target.table.fields.find((field) => field.id === id)!.type;
        const temporal = /^(DATE|TIME|TIMESTAMP)$/.test(type);
        const keyword = peek().toUpperCase();
        const typed = /^(DATE|TIME|TIMESTAMP)$/.test(keyword);
        if (typed) {
          if (keyword !== type) return unsupported();
          index++;
        }
        const spelling = peek();
        if (/^'(?:[^']|'')*'$/.test(spelling)) {
          index++;
          const text = spelling.slice(1, -1).replaceAll("''", "'");
          if (!temporal) return text;
          // PostgreSQL rounds fractional seconds after six places and accepts
          // timezone/date-style coercions. Never do either for Derby literals.
          const date = '(?!0000)\\d{4}-\\d{2}-\\d{2}';
          const time = '(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d';
          const shape =
            type === 'DATE'
              ? date
              : type === 'TIME'
                ? time
                : date + ' ' + time + '(?:\\.\\d{1,6})?';
          if (!new RegExp('^' + shape + '$').test(text)) return unsupported();
          parseSqlTemporal(type as SqlTemporalFamily, text);
          return text;
        }
        if (typed) return unsupported();
        const sign = accept('-') ? '-' : accept('+') ? '+' : '';
        const digits = peek();
        // Exponent notation has approximate SQL literal typing. It is not
        // silently substituted for a target-column exact DECIMAL literal.
        if (
          !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(digits) ||
          !['SMALLINT', 'INTEGER', 'BIGINT', 'DECIMAL', 'REAL', 'DOUBLE'].includes(type)
        )
          return unsupported();
        index++;
        const magnitude = digits
          .replace(/^\./, '0.')
          .replace(/\.$/, '')
          .replace(/^0+(?=\d)/, '');
        return (sign === '-' && /[1-9]/.test(magnitude) ? sign : '') + magnitude;
      };
      if (!['insert', 'update', 'delete'].includes(operation)) return unsupported();
      require(operation.toUpperCase());
      if (operation === 'insert') require('INTO');
      if (operation === 'delete') require('FROM');
      if (!matches(target.table.id, identifier())) return unsupported();
      const keys: OperatorRequest['keys'] = [];
      const assignments = new Map<string, string | null>();
      let inserts: Record<string, string | null>[] | undefined;
      if (operation === 'insert') {
        require('(');
        const fields: string[] = [];
        do {
          fields.push(field());
          operatorInputLimit('values', fields.length);
        } while (accept(','));
        require(')');
        require('VALUES');
        if (new Set(fields).size !== fields.length) return unsupported();
        inserts = [];
        do {
          if (inserts.length >= externalInsertLimit || (inserts.length + 1) * fields.length > 10000)
            return externalFailure(
              'TableOperator SQL: PostgreSQL登録件数または値の数が上限を超えました。',
            );
          require('(');
          inserts.push(
            Object.fromEntries(
              fields.map((id, i) => {
                if (i) require(',');
                return [id, literal(id)];
              }),
            ),
          );
          require(')');
        } while (accept(','));
      } else {
        if (operation === 'update') {
          require('SET');
          do {
            const id = field();
            if (assignments.has(id)) return unsupported();
            require('=');
            assignments.set(id, literal(id));
            operatorInputLimit('values', assignments.size);
          } while (accept(','));
        }
        require('WHERE');
        const condition = () => {
          do {
            if (accept('(')) {
              condition();
              require(')');
            } else {
              const id = field();
              let value: string | null;
              if (accept('IS')) {
                require('NULL');
                value = null;
              } else {
                require('=');
                value = literal(id);
                // A raw `= NULL` is UNKNOWN, not IS NULL.
                if (value === null) return unsupported();
              }
              keys.push({ field: id, value, prefix: keys.length ? 'AND' : '', postfix: '' });
              operatorInputLimit('keys', keys.length);
            }
          } while (accept('AND'));
        };
        condition();
      }
      accept(';');
      if (index !== tokens.length) return unsupported();
      return {
        request: {
          operation,
          table: target.table.id,
          keys,
          values: inserts?.[0] ?? Object.fromEntries(assignments),
          order: '',
          fields: '',
          distinct: false,
        },
        inserts,
      };
    },
  );
}
