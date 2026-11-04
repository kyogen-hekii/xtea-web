import {
  modelTableSchema,
  newField,
  newTable,
  type ModelDocument,
  type ModelTable,
} from './application';

/** Shared parse-only SQL entry points; predicate/value profile is separate from DDL quoting. */
export * from './sql-predicate';

/** Parse-only SQL lexical adapter. No connection, evaluation, or schema mutation. */
export function sqlTokens(sql: string): string[] {
  if (!sql.trim() || sql.length > 100_000)
    throw new Error('SQL: 1〜100000文字で指定してください。');
  const result: string[] = [];
  for (let at = 0; at < sql.length;) {
    const rest = sql.slice(at);
    const space = /^(?:\s+|--[^\r\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/)/.exec(rest);
    if (space) {
      at += space[0].length;
      continue;
    }
    const match =
      /^(?:'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[\p{L}_][\p{L}\p{N}_$]*|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[^\s'"`[])/u.exec(
        rest,
      );
    if (!match || rest.startsWith('/*')) throw new Error('SQL: 閉じていない引用符・コメントです。');
    result.push(match[0]);
    at += match[0].length;
  }
  if (result.at(-1) === ';') result.pop();
  if (!result.length || result.includes(';'))
    throw new Error('SQL: 一度に1文だけ指定してください。');
  return result;
}
const upper = (value: string | undefined) => value?.toUpperCase();
const identifier = (value: string | undefined) =>
  !!value && /^(?:[\p{L}_][\p{L}\p{N}_$]*|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\])$/u.test(value);
const unquote = (value: string) =>
  /^["`[]/.test(value) ? value.slice(1, -1).replaceAll(value[0]! + value[0]!, value[0]!) : value;

export type ParsedCreateTable = { table: ModelTable; notices: string[] };
/** Deliberately finite CREATE TABLE grammar; unknown clauses never disappear. */
export function parseCreateTable(sql: string): ParsedCreateTable {
  const tokens = sqlTokens(sql);
  let at = 0;
  const notices: string[] = [];
  const fail = (message: string): never => {
    throw new Error('CREATE TABLE: ' + message + '（位置 ' + (at + 1) + '）');
  };
  const take = (word: string) => upper(tokens[at]) === word && ++at > 0;
  const need = (word: string) => {
    if (!take(word)) fail(word + ' が必要です。');
  };
  const id = () => {
    if (!identifier(tokens[at])) return fail('識別子が必要です。');
    return unquote(tokens[at++]!);
  };
  const ids = () => {
    need('(');
    const values = [id()];
    while (take(',')) values.push(id());
    need(')');
    return values;
  };
  const number = () => {
    const text = tokens[at++];
    if (!text || !/^\d+$/.test(text)) return fail('整数の桁数が必要です。');
    return Number(text);
  };
  const foreign = () => {
    id();
    if (tokens[at] === '(') ids();
    if (take('MATCH')) {
      if (!take('SIMPLE') && !take('FULL') && !take('PARTIAL')) fail('未対応のMATCHです。');
    }
    while (take('ON')) {
      if (!take('DELETE') && !take('UPDATE')) fail('未対応の参照動作です。');
      if (take('SET')) {
        if (!take('NULL') && !take('DEFAULT')) fail('未対応のSETです。');
      } else if (take('NO')) need('ACTION');
      else if (!take('CASCADE') && !take('RESTRICT')) fail('未対応の参照動作です。');
    }
    if (upper(tokens[at]) === 'NOT' && upper(tokens[at + 1]) === 'DEFERRABLE') {
      at += 2;
    } else take('DEFERRABLE');
    if (take('INITIALLY')) {
      if (!take('DEFERRED') && !take('IMMEDIATE')) fail('未対応の遅延指定です。');
    }
    notices.push('外部キー制約は無視しました（定義に参照は作成しません）。');
  };
  need('CREATE');
  need('TABLE');
  if (upper(tokens[at]) === 'IF')
    fail('IF NOT EXISTS は未対応です。既存の定義への追加は重複エラーになります。');
  const table = newTable(id(), '');
  table.name = table.id;
  if (tokens[at] === '.') fail('スキーマ修飾名は未対応です。単一のテーブルIDを指定してください。');
  need('(');
  do {
    if (take('CONSTRAINT')) {
      id();
      if (!['PRIMARY', 'UNIQUE', 'FOREIGN'].includes(upper(tokens[at]) ?? ''))
        fail('未対応のテーブル制約です。');
    }
    if (take('PRIMARY')) {
      need('KEY');
      table.keys.push({ type: 'PK', fields: ids() });
    } else if (take('UNIQUE')) table.keys.push({ type: 'SK', fields: ids() });
    else if (take('FOREIGN')) {
      need('KEY');
      ids();
      need('REFERENCES');
      foreign();
    } else {
      const field = newField(id(), '');
      field.name = field.id;
      field.size = 0;
      let type = upper(tokens[at++]) ?? '';
      if (
        ['TIME', 'TIMESTAMP'].includes(type) &&
        (upper(tokens[at]) === 'WITH' || upper(tokens[at]) === 'WITHOUT')
      ) {
        const zoned = take('WITH');
        if (!zoned) need('WITHOUT');
        need('TIME');
        need('ZONE');
        if (zoned) type = type === 'TIME' ? 'TIMETZ' : 'TIMESTAMPTZ';
      }
      if (
        ![
          'CHAR',
          'VARCHAR',
          'TEXT',
          'INTEGER',
          'SMALLINT',
          'BIGINT',
          'DOUBLE',
          'DECIMAL',
          'NUMERIC',
          'REAL',
          'DATE',
          'TIME',
          'TIMETZ',
          'TIMESTAMP',
          'TIMESTAMPTZ',
        ].includes(type)
      )
        fail('未対応の型です: ' + type);
      field.type = type === 'TEXT' ? 'LONG VARCHAR' : type;
      if (type === 'TEXT') field.size = 1_000_000;
      if (type === 'CHAR') field.size = 1;
      if (type === 'VARCHAR') field.size = 100;
      if (type === 'DECIMAL' || type === 'NUMERIC') field.size = 38;
      if (type === 'INTEGER') field.size = 10;
      if (type === 'SMALLINT') field.size = 5;
      if (type === 'BIGINT') field.size = 19;
      if (type === 'DOUBLE') take('PRECISION');
      if (take('(')) {
        if (!['CHAR', 'VARCHAR', 'DECIMAL', 'NUMERIC'].includes(type))
          fail('この型の桁数指定は未対応です。');
        field.size = number();
        if (take(',')) {
          if (!['DECIMAL', 'NUMERIC'].includes(type)) fail('小数桁は数値型のみです。');
          field.scale = number();
        }
        need(')');
      }
      if (
        field.size > 1_000_000 ||
        field.scale > 100 ||
        (['CHAR', 'VARCHAR', 'DECIMAL', 'NUMERIC'].includes(type) &&
          (!field.size || field.scale > field.size))
      )
        fail('桁数・小数桁が範囲外です。');
      const seen = new Set<string>();
      while (tokens[at] !== ',' && tokens[at] !== ')' && at < tokens.length) {
        if (take('CONSTRAINT')) id();
        const clause = upper(tokens[at]) ?? '';
        if (seen.has(clause)) fail('列制約が重複しています: ' + clause);
        seen.add(clause);
        if (take('NOT')) {
          if (seen.has('NULL')) fail('NULL指定が競合しています。');
          need('NULL');
          field.nullable = false;
        } else if (take('NULL')) {
          if (seen.has('NOT')) fail('NULL指定が競合しています。');
        } else if (take('PRIMARY')) {
          need('KEY');
          table.keys.push({ type: 'PK', fields: [field.id] });
        } else if (take('UNIQUE')) table.keys.push({ type: 'SK', fields: [field.id] });
        else if (take('REFERENCES')) foreign();
        else if (take('DEFAULT')) {
          let wrapped = 0;
          while (take('(')) wrapped++;
          let value = tokens[at++] ?? '';
          if (value === '+' || value === '-') value += tokens[at++] ?? '';
          if (['N', 'DATE', 'TIME', 'TIMESTAMP'].includes(upper(value) ?? ''))
            value = value.toUpperCase() + (upper(value) === 'N' ? '' : ' ') + (tokens[at++] ?? '');
          if (
            !/^(?:(?:N|DATE\s+|TIME\s+|TIMESTAMP\s+)?'(?:[^']|'')*'|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|NULL|TRUE|FALSE|CURRENT_DATE|CURRENT_TIME|CURRENT_TIMESTAMP)$/i.test(
              value,
            )
          )
            fail('未対応の既定値です。定数のみ指定できます。');
          while (wrapped-- > 0) need(')');
          field.attributes.Default = value;
        } else fail('未対応の列制約です: ' + tokens[at]);
      }
      table.fields.push(field);
    }
  } while (take(','));
  need(')');
  if (at !== tokens.length) fail('未対応の末尾構文です: ' + tokens[at]);
  if (!table.fields.length) fail('列が必要です。');
  const names = new Map(table.fields.map((f) => [f.id.toLowerCase(), f.id]));
  if (names.size !== table.fields.length) fail('列IDが重複しています。');
  if (table.keys.filter((k) => k.type === 'PK').length > 1) fail('主キーが重複しています。');
  for (const key of table.keys) {
    key.fields = key.fields.map(
      (name) => names.get(name.toLowerCase()) ?? fail('キーの列がありません: ' + name),
    );
    if (new Set(key.fields).size !== key.fields.length) fail('キー列が重複しています。');
    if (key.type === 'PK')
      for (const name of key.fields) table.fields.find((f) => f.id === name)!.nullable = false;
  }
  const validated = modelTableSchema.safeParse(table);
  if (!validated.success)
    fail(
      '定義のID・名称・列数が共有モデルの制限を超えています: ' + validated.error.issues[0]?.message,
    );
  return { table: validated.data!, notices };
}

export function addTableFromSQL(document: ModelDocument, subsystem: string, sql: string) {
  if (!document.groups.some((group) => group.id === subsystem))
    throw new Error('作成先サブシステムを選択してください。');
  const parsed = parseCreateTable(sql);
  if (document.tables.some((table) => table.id.toLowerCase() === parsed.table.id.toLowerCase()))
    throw new Error('テーブルIDが重複しています: ' + parsed.table.id);
  parsed.table.group = subsystem;
  return {
    document: { ...document, tables: [...document.tables, parsed.table] },
    notices: parsed.notices,
  };
}
