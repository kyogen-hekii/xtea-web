import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';

export type ConsoleResult = {
  columns: string[];
  rows: (string | number | null | { base64: string })[][];
  truncated: boolean;
  rowLimit: number;
  byteLimit: number;
  updateCount: string | null;
};

/** Pure child-program function: all runtime dependencies are local so its source
 * can be embedded in packaged and source-mode Node processes without TS loaders. */
export function consoleStatement(
  source: DatabaseSync,
  sql: string,
  confirmed: boolean,
  remote: boolean,
  beforeCommit: () => void,
  load: NodeRequire,
): ConsoleResult {
  const { constants: C } = load('node:sqlite') as typeof import('node:sqlite');
  const safeFunctions = new Set(
    'abs changes char coalesce concat concat_ws count format glob hex if ifnull iif instr last_insert_rowid length like likelihood likely lower ltrim max min nullif octet_length printf quote raise random randomblob replace round rtrim sign soundex sqlite_source_id sqlite_version strftime substr substring sum avg total total_changes trim typeof unicode unhex unlikely upper zeroblob date time datetime julianday unixepoch timediff group_concat string_agg row_number rank dense_rank percent_rank cume_dist ntile lag lead first_value last_value nth_value json json_array json_array_length json_error_position json_extract json_insert json_object json_patch json_quote json_remove json_replace json_set json_type json_valid json_group_array json_group_object'.split(
      ' ',
    ),
  );
  const wire = (value: SQLOutputValue) =>
    value instanceof Uint8Array
      ? { base64: Buffer.from(value).toString('base64') }
      : typeof value === 'bigint'
        ? value.toString()
        : value;
  source.exec(remote ? 'BEGIN' : 'BEGIN IMMEDIATE');
  let denied = '';
  let writes = false;
  try {
    const archived = new Set(
      !remote &&
        source
          .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='xtea_schema_archives'")
          .get()
        ? source
            .prepare('SELECT physical FROM xtea_schema_archives')
            .all()
            .map((row) => String(row.physical).toLowerCase())
        : [],
    );
    const writable = new Set(
      source
        .prepare('PRAGMA table_list')
        .all()
        .filter(
          (row) =>
            row.schema === 'main' &&
            row.type === 'table' &&
            !archived.has(String(row.name).toLowerCase()) &&
            !/^(?:xtea_|sqlite_|workspace_)|^legacy_data_import$/i.test(String(row.name)),
        )
        .map((row) => String(row.name).toLowerCase()),
    );
    const deny = (message: string) => {
      denied = message;
      return C.SQLITE_DENY;
    };
    source.setAuthorizer((action, arg1, arg2, schema) => {
      if ([C.SQLITE_SELECT, C.SQLITE_READ, C.SQLITE_RECURSIVE].includes(action)) return C.SQLITE_OK;
      if (action === C.SQLITE_FUNCTION)
        return safeFunctions.has((arg2 ?? '').toLowerCase())
          ? C.SQLITE_OK
          : deny('このSQL関数はコンソールでは使用できません: ' + arg2);
      if ([C.SQLITE_INSERT, C.SQLITE_UPDATE, C.SQLITE_DELETE].includes(action)) {
        if (remote) return deny('副DBは読取専用です。');
        if (schema !== 'main' || !writable.has((arg1 ?? '').toLowerCase()))
          return deny(
            '保護された管理表・仮想表・アーカイブへの更新はできません: ' +
              arg1 +
              '。構造変更は定義を編集し、保存・差分確認・実行に適用してください。',
          );
        writes = true;
        return confirmed
          ? C.SQLITE_OK
          : deny('更新SQLは「更新を確認して実行」を選択してください。');
      }
      return deny(
        'スキーマ変更・PRAGMA・接続操作は実行できません。定義を編集し、保存・差分確認・実行に適用してください。',
      );
    });
    const statement = source.prepare(sql);
    statement.setReadBigInts(true);
    statement.setReturnArrays(true);
    const columns = statement.columns().map((column) => column.name);
    const rows: ConsoleResult['rows'] = [];
    let truncated = false;
    let bytes = 0;
    if (columns.length) {
      for (const row of statement.iterate() as unknown as Iterable<SQLOutputValue[]>) {
        bytes += row.reduce<number>(
          (sum, value) =>
            sum +
            (value instanceof Uint8Array
              ? Math.ceil(value.byteLength / 3) * 4
              : typeof value === 'string'
                ? Buffer.byteLength(value) * 6
                : 32),
          2,
        );
        if (rows.length < 200 && bytes <= 1_000_000) rows.push(row.map(wire));
        else {
          truncated = true;
          if (!writes) break;
        }
      }
    } else statement.run();
    source.setAuthorizer(null);
    const updateCount = writes ? String(source.prepare('SELECT changes() AS n').get()!.n) : null;
    // The independent watchdog and parent authority must both admit commit.
    // No user SQL runs after this handshake; native COMMIT uses a bounded busy wait.
    beforeCommit();
    source.exec('COMMIT');
    return { columns, rows, truncated, rowLimit: 200, byteLimit: 1_000_000, updateCount };
  } catch (error) {
    throw new Error(denied || (error instanceof Error ? error.message : String(error)));
  } finally {
    source.setAuthorizer(null);
    if (source.isTransaction) source.exec('ROLLBACK');
  }
}
