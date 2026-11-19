import { createRequire } from 'node:module';
import { type DatabaseSync, type StatementSync } from 'node:sqlite';

type ExecutionFrame = { keys: Set<string>; metadata: Set<string> };
type ReadLease = { users: number; cursor?: ReturnType<StatementSync['iterate']> };
/** Closed serialization boundary: runtime dependencies are explicit parameters. */
function createSqlExecutionDependencies(load: NodeRequire) {
  const { constants } = load('node:sqlite') as typeof import('node:sqlite');

  /** Closed compiler transport, not an interpreter for authored expressions.
   * Tokens preserve SQLite bind numbering while ignoring quoted text/comments. */
  function sqlExecutionDependencyArguments(sql: string) {
    type Token = {
      value: string;
      kind: 'word' | 'literal' | 'parameter' | 'symbol';
      index?: number;
      carrier?: boolean;
    };
    const tokens: Token[] = [],
      names = new Map<string, number>(),
      slots = new Map<number, string>();
    let at = 0,
      maximum = 0;
    while (at < sql.length) {
      const rest = sql.slice(at),
        whitespace = /^\s+/.exec(rest);
      if (whitespace) {
        at += whitespace[0].length;
        continue;
      }
      if (rest.startsWith('--')) {
        const end = sql.indexOf('\n', at + 2);
        at = end < 0 ? sql.length : end + 1;
        continue;
      }
      if (rest.startsWith('/*')) {
        const end = sql.indexOf('*/', at + 2);
        at = end < 0 ? sql.length : end + 2;
        continue;
      }
      const quote = sql[at]!;
      if (["'", '"', '`', '['].includes(quote)) {
        const close = quote === '[' ? ']' : quote;
        let value = '';
        at++;
        while (at < sql.length) {
          const char = sql[at++]!;
          if (char !== close) value += char;
          else if (sql[at] === close && quote !== '[') {
            value += close;
            at++;
          } else break;
        }
        tokens.push({ kind: quote === "'" ? 'literal' : 'word', value });
        continue;
      }
      const parameter = /^(?:\?\d*|[:@$][\p{L}_][\p{L}\p{N}_]*)/u.exec(rest);
      if (parameter) {
        const value = parameter[0];
        let index: number;
        if (value === '?') index = ++maximum;
        else if (value[0] === '?') {
          index = Number(value.slice(1));
          maximum = Math.max(maximum, index);
          if (!slots.has(index)) slots.set(index, value);
        } else {
          index = names.get(value) ?? ++maximum;
          names.set(value, index);
          if (!slots.has(index)) slots.set(index, value);
        }
        tokens.push({ kind: 'parameter', value, index });
        at += value.length;
        continue;
      }
      const word = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(rest);
      if (word) {
        tokens.push({ kind: 'word', value: word[0] });
        at += word[0].length;
      } else tokens.push({ kind: 'symbol', value: sql[at++]! });
    }
    const arguments_: Token[] = [];
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]!;
      if (
        !['xtea_sql_execution_context', 'xtea_sql_default_context'].includes(
          token.value.toLowerCase(),
        ) ||
        !['word', 'literal'].includes(token.kind) ||
        tokens[index + 1]?.value !== '('
      )
        continue;
      const arg = tokens[index + 2];
      if (!arg || !['literal', 'parameter'].includes(arg.kind) || tokens[index + 3]?.value !== ',')
        arguments_.push({ kind: 'symbol', value: 'unsupported metadata expression' });
      else
        arguments_.push({
          ...arg,
          carrier: token.value.toLowerCase() === 'xtea_sql_execution_context',
        });
    }
    let start = true,
      transactionControl = false;
    for (const token of tokens) {
      if (token.value === ';') {
        start = true;
        continue;
      }
      if (start) {
        if (
          token.kind === 'word' &&
          ['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE'].includes(
            token.value.toUpperCase(),
          )
        )
          transactionControl = true;
        start = false;
      }
    }
    return { arguments: arguments_, slots: [...slots.entries()], maximum, transactionControl };
  }

  /** Resolve only data bindings. Never evaluate SQL/source contained in metadata. */
  function sqlPinnedExecutionDependencies(
    descriptor: ReturnType<typeof sqlExecutionDependencyArguments>,
    args: unknown[],
    bareNames = true,
  ): unknown[] {
    const first = args[0],
      named =
        first !== null &&
        typeof first === 'object' &&
        !ArrayBuffer.isView(first) &&
        !(first instanceof ArrayBuffer)
          ? (first as Record<string, unknown>)
          : undefined;
    const anonymous = named ? args.slice(1) : args,
      slots = new Map(descriptor.slots);
    const namedValue = (name: string): { found: boolean; value?: unknown } => {
      if (!named) return { found: false };
      if (Object.hasOwn(named, name)) return { found: true, value: named[name] };
      const bare = name.slice(1);
      if (bareNames && Object.hasOwn(named, bare)) {
        if (descriptor.slots.filter(([, value]) => value.slice(1) === bare).length > 1)
          throw new Error('D15: dependency parameterのbare nameが曖昧です。');
        return { found: true, value: named[bare] };
      }
      return { found: false };
    };
    const parameter = (index: number): unknown => {
      const name = slots.get(index);
      if (name) {
        const value = namedValue(name);
        if (value.found) return value.value;
        if (name[0] !== '?') return undefined;
      }
      const namedBefore = descriptor.slots.filter(
        ([slot, name]) => slot < index && (name[0] !== '?' || namedValue(name).found),
      ).length;
      return anonymous[index - 1 - namedBefore];
    };
    const found = new Map<string, unknown>();
    for (const argument of descriptor.arguments) {
      if (argument.kind === 'symbol')
        throw new Error(
          'D15: execution dependencyには閉じたliteral/parameter metadataが必要です。',
        );
      const value = argument.kind === 'literal' ? argument.value : parameter(argument.index!);
      if (typeof value !== 'string')
        throw new Error('D15: execution dependency metadataの形式が不正です。');
      let entries: unknown;
      try {
        entries = JSON.parse(value);
      } catch {
        throw new Error('D15: execution dependency metadataのJSONが不正です。');
      }
      if (!Array.isArray(entries))
        throw new Error('D15: execution dependency metadataの形式が不正です。');
      if (
        !entries.some(
          (entry) => entry && typeof entry === 'object' && Object.hasOwn(entry, 'bindingContext'),
        )
      ) {
        if (argument.carrier)
          throw new Error('D15: execution dependency carrierにpinned metadataがありません。');
        continue;
      }
      for (const entry of entries) found.set(JSON.stringify(entry), entry);
    }
    if (found.size && descriptor.transactionControl)
      throw new Error('D15: pinned readとtransaction controlを同じSQL scriptで実行できません。');
    return [...found.values()];
  }

  const executionDependencyBindings = new WeakSet<DatabaseSync>();
  const executionDependencyValidations = new WeakSet<DatabaseSync>();

  const executionDependencyFrames = new WeakMap<DatabaseSync, ExecutionFrame[]>();
  const executionDependencyLeases = new WeakMap<DatabaseSync, ReadLease>();
  /** A carrier cannot silently act as a guard if its metadata was not preflighted.
   * This assertion memoizes only inside one execution, never a connection context. */
  function assertSqlExecutionPreflight(db: DatabaseSync, metadata: unknown): void {
    const frame = executionDependencyFrames.get(db)?.at(-1);
    if (!frame || typeof metadata !== 'string')
      throw new Error('D15: SQL dependency execution preflightがありません。');
    if (frame.metadata.has(metadata)) return;
    let values: unknown;
    try {
      values = JSON.parse(metadata);
    } catch {
      throw new Error('D15: execution dependency metadataのJSONが不正です。');
    }
    if (!Array.isArray(values) || values.some((value) => !frame.keys.has(JSON.stringify(value))))
      throw new Error('D15: preflight後にSQL dependency metadataが変更されています。');
    frame.metadata.add(metadata);
  }
  /** Host-only metadata read allowance; no transaction-control privilege. */
  const sqlExecutionValidationActive = (db: DatabaseSync) => executionDependencyValidations.has(db);
  /** Native authorizer action classification, not a SQL text heuristic. */
  function sqlReadLeaseReadOnly(code: number, name: string | null, value: string | null): boolean {
    if (
      [
        constants.SQLITE_SELECT,
        constants.SQLITE_READ,
        constants.SQLITE_FUNCTION,
        constants.SQLITE_RECURSIVE,
      ].includes(code)
    )
      return true;
    if (code !== constants.SQLITE_PRAGMA) return false;
    const pragma = (name ?? '').toLowerCase();
    if (
      [
        'table_info',
        'table_xinfo',
        'table_list',
        'index_info',
        'index_xinfo',
        'index_list',
        'foreign_key_list',
        'foreign_key_check',
        'integrity_check',
        'quick_check',
      ].includes(pragma)
    )
      return true;
    return (
      value === null &&
      [
        'table_list',
        'database_list',
        'function_list',
        'module_list',
        'pragma_list',
        'collation_list',
        'schema_version',
        'user_version',
        'data_version',
        'encoding',
        'foreign_keys',
        'query_only',
        'journal_mode',
        'page_count',
        'freelist_count',
        'page_size',
      ].includes(pragma)
    );
  }
  /** Connection-local statement boundary. No global prototype patch or registry
   * keyed by a sample/SQL fingerprint. Each actual execution rechecks its data.
   * Isolated readers already own an immutable deserialized request snapshot. */
  function bindSqlExecutionPreflight(
    db: DatabaseSync,
    validate: (dependencies: unknown[]) => void,
    immutableSnapshot = false,
    statementTurn: <T>(db: DatabaseSync, run: () => T) => T = (_db, run) => run(),
  ): void {
    if (executionDependencyBindings.has(db)) return;
    executionDependencyBindings.add(db);
    const prepare = db.prepare.bind(db),
      exec = db.exec.bind(db),
      setAuthorizer = db.setAuthorizer.bind(db);
    const compiling: { readOnly: boolean; running?: boolean; counted?: boolean }[] = [];
    let activeWrites = 0;
    // Catalog binding precedes policy installation on every platform connection.
    // Later scoped/credential/child policies compose rather than replacing this
    // read-owner barrier. Preparing records actions for previously prepared DML.
    db.setAuthorizer = (policy) =>
      setAuthorizer((code, a, b, schema, trigger) => {
        const readOnly = sqlReadLeaseReadOnly(code, a, b);
        const info = compiling.at(-1);
        if (!readOnly && info) {
          info.readOnly = false;
          if (info.running && !info.counted) {
            activeWrites++;
            info.counted = true;
          }
        }
        if (executionDependencyLeases.has(db) && !readOnly) return constants.SQLITE_DENY;
        return policy?.(code, a, b, schema, trigger) ?? constants.SQLITE_OK;
      });
    db.setAuthorizer(null);
    const requireRead = (readOnly: boolean) => {
      if (executionDependencyLeases.has(db) && !readOnly)
        throw new Error(
          'D15: read snapshotはbusiness transactionではありません。更新・DDL・transaction controlを実行できません。',
        );
    };
    const check = (dependencies: unknown[]) => {
      executionDependencyValidations.add(db);
      try {
        validate(dependencies);
      } finally {
        executionDependencyValidations.delete(db);
      }
    };
    const begin = (): ReadLease | undefined => {
      if (immutableSnapshot) return undefined;
      const active = executionDependencyLeases.get(db);
      if (active) {
        active.users++;
        return active;
      }
      if (db.isTransaction) return undefined;
      if (activeWrites)
        throw new Error(
          'D15: business transactionのない実行中の更新cursorからread snapshotを開始できません。',
        );
      const lease: ReadLease = { users: 1 };
      executionDependencyLeases.set(db, lease);
      try {
        executionDependencyValidations.add(db);
        // Keep a real main read statement at SQLITE_ROW, even for an empty schema.
        // This pins the implicit snapshot WITHOUT BEGIN: native isTransaction stays
        // false. The sentinel prevents an empty catalog from closing the anchor.
        lease.cursor = statementTurn(db, () =>
          prepare('SELECT name FROM main.sqlite_schema UNION ALL SELECT NULL').iterate(),
        );
        if (statementTurn(db, () => lease.cursor!.next()).done)
          throw new Error('D15: read snapshot anchorを保持できません。');
        return lease;
      } catch (error) {
        executionDependencyLeases.delete(db);
        statementTurn(db, () => lease.cursor?.return?.());
        throw error;
      } finally {
        executionDependencyValidations.delete(db);
      }
    };
    const finish = (lease: ReadLease | undefined) => {
      if (!lease || --lease.users) return;
      try {
        if (db.isOpen) statementTurn(db, () => lease.cursor?.return?.());
      } catch (error) {
        try {
          if (db.isOpen) db.close();
        } catch (cleanup) {
          throw new AggregateError([error, cleanup], 'SQL read snapshot cleanup failed.');
        }
        throw error;
      } finally {
        executionDependencyLeases.delete(db);
      }
    };
    const frameOf = (dependencies: unknown[]): ExecutionFrame => ({
      keys: new Set(dependencies.map((value) => JSON.stringify(value))),
      metadata: new Set(),
    });
    const within = <T>(frame: ExecutionFrame, run: () => T): T => {
      const stack = executionDependencyFrames.get(db) ?? [];
      stack.push(frame);
      executionDependencyFrames.set(db, stack);
      try {
        return run();
      } finally {
        stack.pop();
        if (!stack.length) executionDependencyFrames.delete(db);
      }
    };
    const execute = <T>(dependencies: unknown[], run: () => T): T => {
      if (!dependencies.length) return run();
      const own = begin();
      try {
        check(dependencies);
        return within(frameOf(dependencies), run);
      } finally {
        finish(own);
      }
    };
    const describe = (sql: string) =>
      /\bxtea_sql_(?:execution|default)_context\b/i.test(sql)
        ? sqlExecutionDependencyArguments(sql)
        : undefined;
    db.prepare = (sql: string) => {
      const info = { readOnly: true };
      compiling.push(info);
      let statement: StatementSync;
      try {
        statement = statementTurn(db, () => prepare(sql));
      } finally {
        compiling.pop();
      }
      const descriptor = describe(sql);
      let bareNames = true;
      const bare = statement.setAllowBareNamedParameters.bind(statement);
      statement.setAllowBareNamedParameters = (enabled: boolean) => {
        bare(enabled);
        bareNames = enabled;
      };
      for (const method of ['all', 'get', 'run'] as const) {
        const run = statement[method].bind(statement);
        Object.defineProperty(statement, method, {
          configurable: true,
          writable: true,
          value: (...args: unknown[]) =>
            execute(
              descriptor ? sqlPinnedExecutionDependencies(descriptor, args, bareNames) : [],
              () => {
                requireRead(info.readOnly);
                if (!info.readOnly) activeWrites++;
                try {
                  return statementTurn(db, () => Reflect.apply(run, statement, args));
                } finally {
                  if (!info.readOnly) activeWrites--;
                }
              },
            ),
        });
      }
      const iterate = statement.iterate.bind(statement);
      Object.defineProperty(statement, 'iterate', {
        configurable: true,
        writable: true,
        value: function* (...args: unknown[]) {
          const dependencies = descriptor
            ? sqlPinnedExecutionDependencies(descriptor, args, bareNames)
            : [];
          requireRead(info.readOnly);
          const own = dependencies.length ? begin() : undefined;
          const frame = dependencies.length ? frameOf(dependencies) : undefined;
          const stepTurn = <T>(run: () => T) =>
            statementTurn(db, () => (frame ? within(frame, run) : run()));
          const write = !frame && !info.readOnly;
          if (write) activeWrites++;
          let done = false,
            failed = false;
          let iterator: ReturnType<typeof statement.iterate> | undefined;
          try {
            if (frame) {
              requireRead(info.readOnly);
              check(dependencies);
            }
            iterator = stepTurn(() => Reflect.apply(iterate, statement, args));
            while (true) {
              const step = stepTurn(() => iterator!.next());
              if (step.done) {
                done = true;
                break;
              }
              yield step.value;
            }
          } catch (error) {
            failed = true;
            throw error;
          } finally {
            try {
              if (!done && iterator) stepTurn(() => iterator!.return?.());
            } catch (error) {
              // SQLite may report the failed step again on cursor reset.
              // Do not replace the original (possibly typed) step failure.
              if (!failed) throw error;
            } finally {
              if (write) activeWrites--;
              finish(own);
            }
          }
        },
      });
      return statement;
    };
    db.exec = (sql: string) => {
      const descriptor = describe(sql);
      return execute(descriptor ? sqlPinnedExecutionDependencies(descriptor, []) : [], () => {
        const info: { readOnly: boolean; running?: boolean; counted?: boolean } = {
          readOnly: true,
          running: true,
        };
        compiling.push(info);
        try {
          return statementTurn(db, () => exec(sql));
        } finally {
          compiling.pop();
          if (info.counted) activeWrites--;
        }
      });
    };
  }

  /** The same boundary and lexer execute in both real isolated programs. */

  return {
    sqlExecutionDependencyArguments,
    sqlPinnedExecutionDependencies,
    assertSqlExecutionPreflight,
    sqlExecutionValidationActive,
    bindSqlExecutionPreflight,
  };
}
export const {
  sqlExecutionDependencyArguments,
  sqlPinnedExecutionDependencies,
  assertSqlExecutionPreflight,
  sqlExecutionValidationActive,
  bindSqlExecutionPreflight,
} = createSqlExecutionDependencies(createRequire(import.meta.url));

export function sqlExecutionDependencySource(): string {
  return (
    'const {sqlExecutionDependencyArguments,sqlPinnedExecutionDependencies,assertSqlExecutionPreflight,sqlExecutionValidationActive,bindSqlExecutionPreflight}=(' +
    createSqlExecutionDependencies.toString() +
    ')(require);'
  );
}
