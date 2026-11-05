import { constants, type DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import { primaryKey, sqlTokens, type ModelTable, type ModelField } from '@xtea/model';
import { withSqlPolicy } from './connection-sql-policy';

const q = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const fold = (name: string) => name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
type Token = { text: string; start: number; end: number };
type Segment = { raw: string; start: number; end: number; tokens: Token[] };
type Clause = {
  kind: string;
  label: string;
  raw: string;
  refs: string[];
  keep: boolean;
  owner?: string;
  protectedPrimary?: boolean;
  auto?: boolean;
};
type Column = { name: string; raw: string; clauses: Clause[]; generated: boolean };
export type RetainedTableSQL = {
  columns: Map<string, Column>;
  constraints: { raw: string; primary: boolean; managed: boolean }[];
  suffix: string;
  hasPrimary: boolean;
  reusePrimary: boolean;
  primaryPrefix: string;
  decisions: string[];
  sequence?: bigint;
};

/** Offsets belong to the shared lexer's tokens. This only skips the same trivia
 * between those tokens; it does not introduce another SQL/expression lexer. */
function spans(sql: string): Token[] {
  let at = 0;
  const trivia = () => {
    while (at < sql.length) {
      if (/\s/.test(sql[at]!)) at++;
      else if (sql.startsWith('--', at)) {
        const end = sql.indexOf('\n', at + 2);
        at = end < 0 ? sql.length : end + 1;
      } else if (sql.startsWith('/*', at)) {
        const end = sql.indexOf('*/', at + 2);
        if (end < 0) throw new Error('閉じていないコメントです。');
        at = end + 2;
      } else break;
    }
  };
  const result = sqlTokens(sql).map((text) => {
    trivia();
    if (sql.slice(at, at + text.length) !== text)
      throw new Error('共有lexerの位置を復元できません。');
    const start = at;
    at += text.length;
    return { text, start, end: at };
  });
  trivia();
  if (sql[at] === ';') {
    at++;
    trivia();
  }
  if (at !== sql.length) throw new Error('解析できないDDL末尾です。');
  return result;
}
const keyword = (token: Token | undefined, word: string) => token?.text.toUpperCase() === word;
function identifier(token: Token | undefined): string {
  const text = token?.text;
  if (!text) throw new Error('識別子が必要です。');
  if (
    /^(?:[\p{L}_][\p{L}\p{N}_$]*|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|'(?:[^']|'')*')$/u.test(
      text,
    )
  ) {
    return ['"', '`', "'", '['].includes(text[0]!)
      ? text.slice(1, -1).replaceAll(text[0]! + text[0]!, text[0]!)
      : text;
  }
  throw new Error('識別子を解決できません: ' + text);
}
class Reader {
  at = 0;
  constructor(readonly tokens: Token[]) {}
  is(word: string) {
    return keyword(this.tokens[this.at], word);
  }
  take(word: string) {
    if (!this.is(word)) return false;
    this.at++;
    return true;
  }
  need(word: string) {
    if (!this.take(word)) throw new Error(word + ' が必要です。');
  }
  id() {
    return identifier(this.tokens[this.at++]);
  }
  group(): { first: number; last: number } {
    this.need('(');
    const first = this.at;
    let depth = 1;
    while (this.at < this.tokens.length) {
      const token = this.tokens[this.at++]!;
      if (token.text === '(') depth++;
      // Only punctuation tokens count, never parentheses inside quoted atoms.
      if (token.text === ')' && --depth === 0) return { first, last: this.at - 1 };
    }
    throw new Error('閉じていない括弧です。');
  }
  end() {
    if (this.at !== this.tokens.length)
      throw new Error('未対応のDDL構文です: ' + this.tokens[this.at]!.text);
  }
}

function split(sql: string) {
  const tokens = spans(sql),
    reader = new Reader(tokens);
  reader.need('CREATE');
  reader.need('TABLE');
  const name = reader.id();
  reader.need('(');
  const segments: Segment[] = [];
  let start = tokens[reader.at - 1]!.end,
    first = reader.at,
    depth = 1,
    close: Token | undefined;
  for (; reader.at < tokens.length; reader.at++) {
    const token = tokens[reader.at]!;
    if (token.text === '(') depth++;
    else if (token.text === ')') depth--;
    if ((token.text === ',' && depth === 1) || depth === 0) {
      if (first === reader.at) throw new Error('空の列・制約です。');
      segments.push({
        raw: sql.slice(start, token.start),
        start,
        end: token.start,
        tokens: tokens.slice(first, reader.at),
      });
      start = token.end;
      first = reader.at + 1;
    }
    if (depth === 0) {
      close = token;
      reader.at++;
      break;
    }
  }
  if (!close) throw new Error('CREATE TABLEの括弧が閉じていません。');
  const tail = new Reader(tokens.slice(reader.at));
  const seen = new Set<string>();
  while (tail.at < tail.tokens.length) {
    const kind = tail.take('STRICT')
      ? 'STRICT'
      : tail.take('WITHOUT')
        ? (tail.need('ROWID'), 'WITHOUT ROWID')
        : '';
    if (!kind || seen.has(kind)) throw new Error('未知・重複のテーブル形式です。');
    seen.add(kind);
    if (!tail.take(',')) break;
  }
  tail.end();
  return { name, segments, suffix: sql.slice(close.end).replace(/;\s*$/, '') };
}

/** SQLite, not a word scanner, resolves expression columns. No expression is
 * evaluated. Unknown functions/collations, other relations or unresolved quoted
 * identifiers cannot be assumed harmless. */
function expressionColumns(
  db: DatabaseSync,
  physical: string,
  expression: string,
  columns: string[],
) {
  const refs = new Set<string>();
  const tokens = sqlTokens(expression);
  for (const [at, token] of tokens.entries()) {
    if (!['"', '`', '['].includes(token[0]!)) continue;
    const id = identifier({ text: token, start: 0, end: token.length });
    const column = columns.some((name) => fold(name) === fold(id));
    const table = tokens[at + 1] === '.' && fold(id) === fold(physical);
    const fn = tokens[at + 1] === '('; // SQLite must resolve the actual function below.
    const collation =
      tokens[at - 1]?.toUpperCase() === 'COLLATE' &&
      db
        .prepare('PRAGMA collation_list')
        .all()
        .some((item) => fold(String(item.name)) === fold(id));
    if (!column && !table && !fn && !collation)
      throw new Error('引用識別子を解決できません（文字列への暗黙変換は拒否）: ' + id);
  }
  withSqlPolicy(
    db,
    (code, table, column, schema) => {
      if (code !== constants.SQLITE_READ) return constants.SQLITE_OK;
      if (schema !== 'main' || fold(table ?? '') !== fold(physical)) return constants.SQLITE_DENY;
      if (column) {
        const resolved = columns.find((name) => fold(name) === fold(column));
        if (!resolved) return constants.SQLITE_DENY;
        refs.add(resolved);
      }
      return constants.SQLITE_OK;
    },
    () => {
      db.prepare('SELECT (' + expression + ') FROM ' + q(physical));
    },
  );
  return [...refs];
}

export function retainTableSQL(
  db: DatabaseSync,
  physical: string,
  table: ModelTable,
  old: ModelTable | undefined,
  columns: Record<string, SQLOutputValue>[],
  source: Record<string, string>,
  sqlType: (type: string) => string,
  defaultMatches?: (field: ModelField, expression: string) => boolean,
): RetainedTableSQL {
  const sql = String(
    db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(physical)?.sql ??
      '',
  );
  const layout = split(sql);
  if (fold(layout.name) !== fold(physical))
    throw new Error('テーブル名がSQLite schemaと一致しません。');
  const actual = columns.map((column) => String(column.name));
  const resolve = (name: string) => {
    const matches = actual.filter((column) => fold(column) === fold(name));
    if (matches.length !== 1) throw new Error('列を一意に解決できません: ' + name);
    return matches[0]!;
  };
  const parsedColumns = new Map<string, Column>();
  const clauses: Clause[] = [];
  const constraints: RetainedTableSQL['constraints'] = [];
  const originalPK = columns
    .filter((column) => Number(column.pk) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk))
    .map((column) => String(column.name));
  const keysEqual =
    JSON.stringify(originalPK.map(fold)) === JSON.stringify(primaryKey(table).map(fold));
  let count = 0;
  let primaryPrefix = '';
  for (const segment of layout.segments) {
    const r = new Reader(segment.tokens);
    const tableClause =
      r.is('CONSTRAINT') || r.is('PRIMARY') || r.is('UNIQUE') || r.is('CHECK') || r.is('FOREIGN');
    let owner: string | undefined,
      generated = false;
    if (!tableClause) {
      owner = resolve(r.id());
      // SQLite type names are structural, not expressions. A finite word/size
      // header prevents unknown clauses from being swallowed as part of a type.
      while (
        r.at < r.tokens.length &&
        ![
          'CONSTRAINT',
          'PRIMARY',
          'NOT',
          'NULL',
          'UNIQUE',
          'CHECK',
          'DEFAULT',
          'COLLATE',
          'REFERENCES',
          'GENERATED',
          'AS',
        ].some((word) => r.is(word))
      ) {
        if (r.take('(')) {
          if (!/^\d+$/.test(r.tokens[r.at++]?.text ?? ''))
            throw new Error(owner + ': 不明な型桁数です。');
          if (r.take(',') && !/^\d+$/.test(r.tokens[r.at++]?.text ?? ''))
            throw new Error(owner + ': 不明な型小数桁です。');
          r.need(')');
        } else {
          const word = r.tokens[r.at++]?.text.toUpperCase();
          if (
            !word ||
            ![
              'TEXT',
              'INTEGER',
              'INT',
              'SMALLINT',
              'BIGINT',
              'TINYINT',
              'INT2',
              'INT8',
              'UNSIGNED',
              'BIG',
              'CHAR',
              'CHARACTER',
              'VARCHAR',
              'VARYING',
              'NCHAR',
              'NVARCHAR',
              'NATIVE',
              'CLOB',
              'BLOB',
              'REAL',
              'DOUBLE',
              'PRECISION',
              'FLOAT',
              'NUMERIC',
              'DECIMAL',
              'BOOLEAN',
              'DATE',
              'TIME',
              'TIMESTAMP',
              'DATETIME',
              'ANY',
              'FOR',
              'BIT',
              'DATA',
              'LONG',
            ].includes(word)
          )
            throw new Error(owner + ': 未対応の物理型・DDL句です: ' + word);
        }
      }
    }
    const columnClauses: Clause[] = [];
    let previousEnd = r.tokens[r.at - 1]?.end ?? segment.start;
    const ids = () => {
      r.need('(');
      const values: string[] = [];
      do {
        values.push(resolve(r.id()));
        if (r.take('COLLATE')) {
          const collation = r.id();
          if (
            !db
              .prepare('PRAGMA collation_list')
              .all()
              .some((item) => fold(String(item.name)) === fold(collation))
          )
            throw new Error('未知の照合順序です: ' + collation);
        }
        if (!r.take('ASC')) r.take('DESC');
      } while (r.take(','));
      r.need(')');
      return values;
    };
    const conflict = () => {
      if (!r.take('ON')) return false;
      r.need('CONFLICT');
      if (!['ROLLBACK', 'ABORT', 'FAIL', 'IGNORE', 'REPLACE'].some((word) => r.take(word)))
        throw new Error('未知のON CONFLICTです。');
      return true;
    };
    const foreign = (local: string[]) => {
      r.need('REFERENCES');
      const target = r.id();
      const targetInfo = db.prepare('PRAGMA table_xinfo(' + q(target) + ')').all();
      if (!targetInfo.length) throw new Error('外部キー参照先を解決できません: ' + target);
      let targetFields: string[];
      if (r.take('(')) {
        targetFields = [];
        do {
          const id = r.id();
          const found = targetInfo.find((column) => fold(String(column.name)) === fold(id));
          if (!found) throw new Error('外部キー参照列を解決できません: ' + target + '.' + id);
          targetFields.push(String(found.name));
        } while (r.take(','));
        r.need(')');
      } else
        targetFields = targetInfo
          .filter((column) => Number(column.pk) > 0)
          .sort((a, b) => Number(a.pk) - Number(b.pk))
          .map((column) => String(column.name));
      if (targetFields.length !== local.length)
        throw new Error('外部キーの対応列数を確定できません。');
      while (r.is('ON') || r.is('MATCH')) {
        if (r.take('MATCH')) {
          if (!['SIMPLE', 'FULL', 'PARTIAL'].some((word) => r.take(word)))
            throw new Error('未知のMATCHです。');
        } else {
          r.need('ON');
          if (!r.take('UPDATE') && !r.take('DELETE'))
            throw new Error('未知の外部キーイベントです。');
          if (r.take('SET')) {
            if (!r.take('NULL') && !r.take('DEFAULT')) throw new Error('未知のSETです。');
          } else if (r.take('NO')) r.need('ACTION');
          else if (!r.take('CASCADE') && !r.take('RESTRICT'))
            throw new Error('未知の外部キー動作です。');
        }
      }
      if (r.is('NOT') && keyword(r.tokens[r.at + 1], 'DEFERRABLE')) {
        r.at += 2;
      } else r.take('DEFERRABLE');
      if (r.take('INITIALLY') && !r.take('DEFERRED') && !r.take('IMMEDIATE'))
        throw new Error('未知の遅延指定です。');
      return fold(target) === fold(physical) ? [...local, ...targetFields.map(resolve)] : local;
    };
    while (r.at < r.tokens.length) {
      const rawStart = tableClause ? segment.start : previousEnd;
      const named = r.take('CONSTRAINT') ? r.id() : '';
      const namedPrefix = named ? sql.slice(rawStart, r.tokens[r.at]?.start ?? segment.end) : '';
      let kind = '',
        refs: string[] = [],
        keep = true,
        protectedPrimary = false,
        auto = false;
      const expressionRefs = (expression: string) => {
        try {
          return expressionColumns(db, physical, expression, actual);
        } catch (error) {
          throw new Error(
            kind +
              ' ' +
              physical +
              '/' +
              (named || owner || '#' + (count + 1)) +
              ': 式の列依存を確定できません: ' +
              String(error),
          );
        }
      };
      if (r.take('CHECK')) {
        kind = 'CHECK';
        const group = r.group();
        const expression = sql.slice(r.tokens[group.first - 1]!.end, r.tokens[group.last]!.start);
        refs = expressionRefs(expression);
      } else if (r.take('GENERATED') || r.is('AS')) {
        kind = 'GENERATED';
        generated = true;
        if (!r.is('AS')) r.take('ALWAYS');
        r.need('AS');
        const group = r.group();
        refs = expressionRefs(
          sql.slice(r.tokens[group.first - 1]!.end, r.tokens[group.last]!.start),
        );
        if (!r.take('STORED')) r.take('VIRTUAL');
      } else if (r.take('COLLATE')) {
        kind = 'COLLATE';
        const collation = r.id();
        if (
          !db
            .prepare('PRAGMA collation_list')
            .all()
            .some((item) => fold(String(item.name)) === fold(collation))
        )
          throw new Error('未知の照合順序です: ' + collation);
      } else if (r.take('FOREIGN')) {
        kind = 'FOREIGN KEY';
        r.need('KEY');
        refs = foreign(ids());
      } else if (r.is('REFERENCES')) {
        kind = 'REFERENCES';
        refs = foreign(owner ? [owner] : []);
      } else if (r.take('UNIQUE')) {
        kind = 'UNIQUE';
        refs = owner ? [owner] : ids();
        conflict();
      } else if (r.take('PRIMARY')) {
        kind = 'PRIMARY KEY';
        r.need('KEY');
        refs = owner ? [owner] : ids();
        const ordered = r.take('ASC') || r.take('DESC');
        const policy = conflict();
        auto = r.take('AUTOINCREMENT');
        protectedPrimary = Boolean(ordered || policy || auto);
        // Table key-list decorations must not be lost either.
        if (
          !owner &&
          segment.tokens.some((token) =>
            ['COLLATE', 'ASC', 'DESC'].some((word) => keyword(token, word)),
          )
        )
          protectedPrimary = true;
        keep = protectedPrimary;
        if (named && !protectedPrimary) primaryPrefix = namedPrefix;
      } else if (r.take('NOT')) {
        kind = 'NOT NULL';
        r.need('NULL');
        const policy = conflict();
        keep = Boolean(named || policy);
      } else if (r.take('NULL')) {
        kind = 'NULL';
        keep = Boolean(named);
      } else if (r.take('DEFAULT')) {
        kind = 'DEFAULT';
        keep = false;
        const expressionStart = r.tokens[r.at - 1]!.end;
        if (r.is('(')) r.group();
        else {
          if (!r.take('+')) r.take('-');
          const token = r.tokens[r.at++];
          if (!token) throw new Error('DEFAULT値がありません。');
          if (token.text.toUpperCase() === 'X' && r.tokens[r.at]?.text.startsWith("'")) r.at++;
        }
        const expression = sql.slice(expressionStart, r.tokens[r.at - 1]!.end);
        // This is stored SQLite DDL, not newly authored native Default SQL.
        // In particular, unmanaged clauses are retained without executing or
        // passing them through the narrower native grammar. SQLite validates
        // the reconstructed DDL; owning-column impacts are checked below.
        const desired = table.fields.find((field) => !field.virtual && source[field.id] === owner);
        const prior = old?.fields.find((field) => !field.virtual && field.id === owner);
        const ownedBefore =
          prior &&
          (prior.attributes.Default !== undefined || prior.attributes.WebDefault !== undefined);
        const unmanagedDefault =
          !ownedBefore &&
          (!desired ||
            (desired.attributes.Default === undefined &&
              desired.attributes.WebDefault === undefined));
        keep =
          unmanagedDefault ||
          Boolean(
            desired &&
            prior &&
            desired.id === owner &&
            desired.type === prior.type &&
            desired.size === prior.size &&
            desired.scale === prior.scale &&
            desired.attributes.Default === prior.attributes.Default &&
            desired.attributes.WebDefault === prior.attributes.WebDefault &&
            (!defaultMatches || defaultMatches(desired, expression)),
          );
        if (named && !keep)
          throw new Error('名前付きDEFAULTを保持できません: ' + physical + '/' + named);
      } else throw new Error('未対応の列・テーブル制約です: ' + r.tokens[r.at]?.text);
      if (owner && keep) refs.push(owner);
      refs = [...new Set(refs)];
      const end = r.at === r.tokens.length ? segment.end : r.tokens[r.at - 1]!.end;
      const clause: Clause = {
        kind,
        label:
          (kind === 'CHECK' ? '管理外の物理CHECK' : kind) +
          ' ' +
          physical +
          '/' +
          (named || owner || '#' + ++count),
        raw: sql.slice(rawStart, end),
        refs,
        keep,
        owner,
        protectedPrimary,
        auto,
      };
      clauses.push(clause);
      columnClauses.push(clause);
      previousEnd = end;
      if (tableClause) {
        r.end();
        constraints.push({ raw: segment.raw, primary: kind === 'PRIMARY KEY', managed: !keep });
      }
    }
    if (owner) {
      if (parsedColumns.has(owner)) throw new Error('列定義が重複しています: ' + owner);
      parsedColumns.set(owner, {
        name: owner,
        raw: segment.raw,
        clauses: columnClauses,
        generated,
      });
    }
  }
  if (parsedColumns.size !== actual.length)
    throw new Error('列定義とSQLite table_xinfoが一致しません。');
  const fields = table.fields.filter((field) => !field.virtual);
  const impacts = new Map<string, string>();
  for (const column of columns) {
    const name = String(column.name);
    const desired = fields.find((field) => source[field.id] === name);
    const prior = old?.fields.find((field) => field.id === name && !field.virtual);
    if (!desired && prior) impacts.set(name, '項目除去: ' + name);
    if (desired && desired.id !== name) impacts.set(name, '項目改名: ' + name + ' → ' + desired.id);
    else if (
      desired &&
      ((prior && prior.type !== desired.type) ||
        String(column.type).toUpperCase() !== sqlType(desired.type))
    )
      impacts.set(name, '型変更: ' + name + ' → ' + desired.type);
  }
  for (const clause of clauses.filter((clause) => clause.keep)) {
    const impact = clause.refs.map((name) => impacts.get(name)).find(Boolean);
    if (impact) throw new Error(clause.label + ': 参照列・所有列を保持できません。変更: ' + impact);
    if (clause.protectedPrimary && !keysEqual)
      throw new Error(clause.label + ': 主キー付随句を保持できません。変更: 主キー変更');
    if (clause.owner && ['NOT NULL', 'NULL'].includes(clause.kind)) {
      const field = fields.find((field) => source[field.id] === clause.owner);
      const required = field && (!field.nullable || primaryKey(table).includes(field.id));
      if (field && required !== (clause.kind === 'NOT NULL'))
        throw new Error(clause.label + ': 名前付きNULL制約を保持できません。変更: 必須属性');
    }
  }
  for (const column of parsedColumns.values()) {
    const hidden = Number(columns.find((item) => item.name === column.name)?.hidden ?? 0);
    if (column.generated !== [2, 3].includes(hidden))
      throw new Error(column.name + ': 生成列のDDLとSQLite schemaが一致しません。');
    const desired = fields.find((field) => source[field.id] === column.name);
    const actualColumn = columns.find((item) => item.name === column.name)!;
    if (
      column.generated &&
      desired &&
      (Boolean(actualColumn.notnull) !==
        (!desired.nullable || primaryKey(table).includes(desired.id)) ||
        desired.attributes.Default !== undefined ||
        desired.attributes.WebDefault !== undefined)
    )
      throw new Error(
        'GENERATED ' +
          physical +
          '/' +
          column.name +
          ': 生成列定義をそのまま保持できません。変更: 必須・既定値属性',
      );
  }
  let sequence: bigint | undefined;
  if (clauses.some((clause) => clause.auto)) {
    const statement = db.prepare('SELECT seq FROM sqlite_sequence WHERE name=?');
    statement.setReadBigInts(true);
    const row = statement.get(physical);
    if (row) {
      if (typeof row.seq !== 'bigint' || row.seq < 0n)
        throw new Error('AUTOINCREMENT ' + physical + ': 採番高水位を確定できません。');
      sequence = row.seq;
    }
  }
  return {
    columns: parsedColumns,
    constraints,
    suffix: layout.suffix,
    sequence,
    hasPrimary: clauses.some((clause) => clause.keep && clause.kind === 'PRIMARY KEY'),
    reusePrimary: keysEqual,
    primaryPrefix,
    decisions: clauses
      .filter((clause) => clause.keep)
      .map((clause) => clause.label + ' / 参照列: ' + clause.refs.join(', ')),
  };
}
