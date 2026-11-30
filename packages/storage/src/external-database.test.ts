import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { expect, test } from 'vitest';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
} from '@xtea/model';
import {
  bindExternalAdapter,
  bindExternalProjectAdapter,
  externalConfigFile,
  externalTarget,
  type ExternalAdapter,
  type ExternalResult,
  type ExternalRow,
} from './external-database';
import { inspectExternalSchema } from './external-schema';
import { ExternalOperatorEpoch } from './external-operator';
import {
  externalPublicationPending,
  externalPublicationToken,
  publishWithExternal,
  recoverExternalPublication,
} from './external-publication';
import {
  applyApplication,
  applicationPlanToken,
  applicationState,
  planApplication,
  physicalTable,
  quoteIdentifier,
  saveApplication,
} from './application-store';
import { executeTableOperator } from './application-table-operator';
import { recordListCandidates } from './application-record-controls';
import { filterPromptLists } from './application-prompt-list';
import { userVariantChoices, userVariantDescription } from './application-field-options';
import { newRuntimeSession } from './application-session';
import { systemVariant } from './application-system-variants';
import {
  guardDelete,
  preflightDeleteGraph,
  validateReferences,
  validateUniqueKeys,
} from './application-record-values';
import { openDatabase } from './sqlite';
import { SqliteSessionWorkspacePort } from './sqlite-session-workspace';
import { ProjectStore } from './index';

function setup() {
  const path = mkdtempSync(join(tmpdir(), 'xtea-extdb-'));
  const db = openDatabase(join(path, 'data.sqlite3'));
  const doc = newDocument('runtime', 'Warehouse', 'Warehouse');
  const lookup = newTable('AVAILABLE', 'Available regions');
  lookup.attributes = { DB: 'CATALOG', ModuleID: 'Region Codes', UpdateCounter: '*NONE' };
  lookup.fields = [
    {
      ...newField('REGION', 'Region'),
      size: 4,
      nullable: false,
      attributes: { PhysicalID: 'region code' },
    },
    { ...newField('LABEL', 'Label'), size: 40, nullable: true },
  ];
  lookup.keys = [{ type: 'PK', fields: ['REGION'] }];
  const local = newTable('PARCEL', 'Parcel');
  local.fields = [
    { ...newField('ID', 'ID'), nullable: false },
    { ...newField('REGION', 'Region'), size: 4 },
  ];
  local.keys = [{ type: 'PK', fields: ['ID'] }];
  local.references = [
    {
      id: 'area',
      target: lookup.id,
      alias: 'area',
      fields: ['REGION'],
      targetFields: ['REGION'],
      displayFields: ['LABEL'],
      enforce: true,
      attributes: {},
    },
  ];
  const fn = newFunction('EditParcel', local, 'XF200');
  const list = newFunction('BrowseParcels', local, 'XF100');
  list.filters = [{ ...fn.fields[0]!, source: 'area.LABEL', options: 'PROMPT_LIST2' }];
  doc.functions = [fn, list];
  doc.tables = [local, lookup];
  doc.editorSystem!.subDBs = [
    {
      id: 'CATALOG',
      attributes: { ID: 'CATALOG', Name: 'jdbc:postgresql://ignored', Password: 'legacy-inert' },
    },
  ];
  const config = {
    host: '127.0.0.1',
    port: 5432,
    database: 'regional',
    schema: 'Lookup Data',
    user: 'xtea',
    password: 'host-only',
    tls: false,
    writable: true,
  };
  const configure = () =>
    writeFileSync(
      join(path, externalConfigFile),
      JSON.stringify({ [doc.id]: { CATALOG: config } }),
      { mode: 0o600 },
    );
  configure();
  const calls: { sql: string; params: readonly SQLInputValue[]; tx?: string }[] = [];
  const fixtures = {
    exists: false,
    work: false,
    prepared: '',
    committed: false,
    failPrepare: false,
    failCommit: false,
    failDdl: false,
    width: 4,
    uniqueIndexes: [] as ExternalRow[],
    rows: [{ REGION: 'EA', LABEL: 'East' }] as ExternalRow[],
    txRows: undefined as ExternalRow[] | undefined,
    savepoints: new Map<string, ExternalRow[]>(),
  };
  const adapter: ExternalAdapter = {
    query(connection, sql, params = [], tx) {
      expect(connection.password).toBe('host-only');
      calls.push({ sql, params, tx });
      const result = (rows: ExternalRow[] = []): ExternalResult => ({ rows, count: rows.length });
      const exists = tx ? fixtures.exists || fixtures.work : fixtures.exists;
      if (sql.includes('pg_catalog.pg_prepared_xacts'))
        return result(params[0] === fixtures.prepared ? [{ owned: true }] : []);
      if (sql.includes('pg_catalog.format_type'))
        return result([
          { name: 'region code', type: `character varying(${fixtures.width})`, required: true },
          { name: 'LABEL', type: 'character varying(40)', required: false },
          ...(lookup.fields.some(({ id }) => id === 'AMOUNT')
            ? [{ name: 'Price', type: 'numeric(26,5)', required: false }]
            : []),
          ...lookup.fields
            .filter(({ type }) => ['INTEGER', 'DATE', 'TIMESTAMP'].includes(type))
            .map(({ id, type, attributes, nullable }) => ({
              name: attributes.PhysicalID || id,
              type: type === 'TIMESTAMP' ? 'timestamp without time zone' : type.toLowerCase(),
              required: !nullable,
            })),
        ]);
      if (sql.includes('pg_catalog.pg_index')) return result(fixtures.uniqueIndexes);
      if (sql.includes('pg_catalog.pg_constraint'))
        return result(
          lookup.keys[0]!.fields.map((id) => ({
            name: lookup.fields.find((field) => field.id === id)?.attributes.PhysicalID || id,
          })),
        );
      if (sql.includes('relhastriggers') && sql.includes(' AS ok')) return result([{ ok: true }]);
      if (sql.includes('pg_catalog.pg_class'))
        return result(exists ? [{ kind: 'r', safe_alter: true }] : []);
      if (sql === 'BEGIN') {
        fixtures.txRows = structuredClone(fixtures.rows);
        fixtures.savepoints.clear();
      } else if (sql.startsWith('SAVEPOINT ')) {
        fixtures.savepoints.set(sql.split(' ').at(-1)!, structuredClone(fixtures.txRows!));
      } else if (sql.startsWith('ROLLBACK TO SAVEPOINT ')) {
        fixtures.txRows = structuredClone(fixtures.savepoints.get(sql.split(' ').at(-1)!)!);
      } else if (sql.startsWith('RELEASE SAVEPOINT ')) {
        fixtures.savepoints.delete(sql.split(' ').at(-1)!);
      } else if (sql.startsWith('UPDATE ONLY ')) {
        const column = sql.includes('WHERE "LABEL"=') ? 'LABEL' : 'REGION';
        const nullLabel = sql.includes('WHERE "LABEL" IS NULL');
        const rows = fixtures.txRows!.filter((item) =>
          nullLabel ? item.LABEL === null : item[column] === params[0],
        );
        const line = lookup.fields.find(({ id }) => id === 'LINE');
        if (line) {
          return result(
            rows
              .filter((row) => String(row.LINE) === String(params[1]))
              .map((row) => {
                row.LABEL = String(params[2]);
                row.REV = Number(params[3]);
                return row;
              }),
          );
        }
        for (const row of rows) row.LABEL = String(params[nullLabel ? 0 : 1]);
        return result(rows);
      } else if (sql.startsWith('INSERT INTO ')) {
        const fields = lookup.fields.map(({ id }) => id);
        const rows = Array.from({ length: params.length / fields.length }, (_, row) =>
          Object.fromEntries(
            fields.map((id, i) => {
              const value = params[row * fields.length + i] as ExternalRow[string];
              return [id, typeof value === 'bigint' ? Number(value) : value];
            }),
          ),
        );
        fixtures.txRows!.push(...rows);
        return result(rows);
      } else if (sql.startsWith('DELETE FROM ONLY ')) {
        const i = fixtures.txRows!.findIndex((item) => item.REGION === params[0]);
        return result(fixtures.txRows!.splice(i, 1));
      } else if (sql.startsWith('CREATE TABLE')) {
        expect(tx).toBeTruthy();
        if (fixtures.failDdl) throw new Error('ddl failed');
        fixtures.work = true;
      } else if (sql.startsWith('PREPARE TRANSACTION')) {
        fixtures.prepared = tx!;
        if (fixtures.failPrepare) throw new Error('prepare acknowledgement lost');
      } else if (sql.startsWith('COMMIT PREPARED')) {
        if (fixtures.failCommit) throw new Error('database unavailable');
        fixtures.prepared = '';
        fixtures.exists = fixtures.exists || fixtures.work;
        fixtures.committed = true;
        fixtures.work = false;
        fixtures.rows = fixtures.txRows ?? fixtures.rows;
        fixtures.txRows = undefined;
      } else if (sql.startsWith('ROLLBACK PREPARED')) {
        fixtures.prepared = '';
        fixtures.work = false;
        fixtures.txRows = undefined;
      } else if (sql === 'ROLLBACK' && !fixtures.prepared) {
        fixtures.work = false;
        fixtures.txRows = undefined;
      } else if (sql.startsWith('SELECT MAX(')) {
        const list = fixtures.txRows!.filter(({ REGION }) => REGION === params[0]);
        return result([
          { last: list.length ? Math.max(...list.map(({ LINE }) => Number(LINE))) : null },
        ]);
      } else if (sql.startsWith('SELECT ')) {
        const rows = (tx ? (fixtures.txRows ?? fixtures.rows) : fixtures.rows).filter(
          (row) =>
            (sql.includes('WHERE "LABEL" IS NULL')
              ? row.LABEL === null
              : !params.length ||
                params[0] === row[/WHERE "LABEL"\s*=/.test(sql) ? 'LABEL' : 'REGION']) &&
            (!sql.includes('NOT ("region code" = $2)') || params[1] !== row.REGION) &&
            (!sql.includes('NOT ("region code" = $3 AND "line no" = $4)') ||
              params[2] !== row.REGION ||
              String(params[3]) !== String(row.LINE)) &&
            (!/"line no"\s*=\s*\$2/.test(sql) || String(params[1]) === String(row.LINE)),
        );
        if (sql.startsWith('SELECT COUNT')) return result([{ n: String(rows.length) }]);
        return result(rows);
      }
      return result();
    },
  };
  bindExternalAdapter(db, adapter);
  const draft: ApplicationDefinition = { formatVersion: 2, documents: [doc], mappings: [] };
  return {
    db,
    path,
    doc,
    draft,
    lookup,
    local,
    list,
    fn,
    config,
    configure,
    calls,
    fixtures,
    adapter,
    dispose: () => {
      db.close();
      rmSync(path, { recursive: true, force: true });
    },
  };
}

test('server-only binding, physical names, parameterized operators, aliases and external candidates', () => {
  const f = setup();
  try {
    f.fixtures.exists = true;
    const target = externalTarget(f.db, f.doc, f.lookup)!;
    expect(target.from).toBe('"Lookup Data"."Region Codes"');
    const input = {
      operation: 'COUNT',
      table: f.lookup.id,
      keys: [{ field: 'REGION', value: "E'", prefix: '', postfix: '' }],
      order: '',
      fields: '',
      distinct: false,
    };
    expect(executeTableOperator(f.db, f.doc, input)).toBe(0);
    expect(f.calls.at(-1)).toMatchObject({
      sql: 'SELECT COUNT(*) AS n FROM "Lookup Data"."Region Codes" WHERE "region code" = $1',
      params: ["E'"],
    });
    expect(executeTableOperator(f.db, f.doc, { ...input, operation: 'SELECT', keys: [] })).toEqual([
      { REGION: 'EA', LABEL: 'East' },
    ]);
    const attemptCount = f.calls.length;
    expect(() => executeTableOperator(f.db, f.doc, { ...input, operation: 'UPDATE' })).toThrow(
      /共有実行取引/,
    );
    expect(f.calls).toHaveLength(attemptCount);
    validateReferences(f.db, f.doc, f.local, { REGION: 'EA' });
    expect(() => validateReferences(f.db, f.doc, f.local, { REGION: 'NO' })).toThrow(
      /見つかりません/,
    );
    expect(recordListCandidates(f.db, f.doc, f.local, f.fn, 'area.LABEL', {}, {})).toEqual([
      { label: '', key: { 'PARCEL.REGION': null } },
      { label: 'East', key: { 'PARCEL.REGION': 'EA' } },
    ]);
    expect(filterPromptLists(f.db, f.doc, f.local, f.list)['0']).toMatchObject({
      mode: 'required',
      items: [{ label: 'East', value: 'East' }],
    });
    f.local.references[0]!.attributes.FixedWhere = "LABEL = 'East'";
    validateReferences(f.db, f.doc, f.local, { REGION: 'EA' });
    f.local.references[0]!.attributes.FixedWhere = "LABEL = 'West'";
    expect(() => validateReferences(f.db, f.doc, f.local, { REGION: 'EA' })).toThrow(
      /見つかりません/,
    );
    f.local.references[0]!.attributes.FixedWhere =
      "EXISTS (SELECT REGION FROM AVAILABLE WHERE REGION = 'EA')";
    expect(() => validateReferences(f.db, f.doc, f.local, { REGION: 'EA' })).toThrow(
      /副問い合わせ|SQL unsupported/,
    );
    f.doc.editorSystem!.subDBs[0]!.attributes.Name = 'jdbc:oracle:inert';
    expect(() => externalTarget(f.db, f.doc, f.lookup)).toThrow(/DB方言/);
  } finally {
    f.dispose();
  }
});

test('R27 shares optional and required mapped candidates per request without sharing the distinct assist projection', () => {
  const f = setup();
  try {
    f.fixtures.exists = true;
    f.fixtures.rows.push({ REGION: 'NE', LABEL: 'East' }, { REGION: 'NW', LABEL: null });
    const filter = f.list.filters[0]!;
    f.list.filters = [
      filter,
      { ...filter, options: 'PROMPT_LIST1' },
      { ...filter, options: 'PROMPT_LIST0' },
    ];
    const items = filterPromptLists(f.db, f.doc, f.local, f.list);
    const values = (index: string) => items[index]!.items.map(({ value }) => value);
    expect(values('0')).toEqual(['East', 'East']);
    expect(values('1')).toEqual(['East', 'East', '']);
    expect(f.calls.map(({ sql }) => sql)).toEqual([
      'SELECT "LABEL" AS "LABEL" FROM "Lookup Data"."Region Codes" ORDER BY "LABEL" LIMIT 1001',
      'SELECT DISTINCT "LABEL" AS "LABEL" FROM "Lookup Data"."Region Codes" ORDER BY "LABEL" LIMIT 1001',
    ]);
    f.fixtures.rows = [{ REGION: 'SW', LABEL: 'South' }];
    expect(filterPromptLists(f.db, f.doc, f.local, f.list)['0']?.items).toEqual([
      { value: 'South', label: 'South' },
    ]);
    f.fixtures.rows = Array.from({ length: 1001 }, (_, i) => ({ LABEL: 'Area ' + i }));
    expect(() => filterPromptLists(f.db, f.doc, f.local, f.list)).toThrow(/1000/);
    f.fixtures.rows = [{ LABEL: Uint8Array.from([65, 66]) }];
    expect(() => filterPromptLists(f.db, f.doc, f.local, f.list)).toThrow(/文字列に変換できません/);
  } finally {
    f.dispose();
  }
});

test('R27 refuses virtual SQL candidates before querying PostgreSQL', () => {
  const f = setup();
  try {
    f.lookup.fields[1]!.virtual = true;
    expect(() => filterPromptLists(f.db, f.doc, f.local, f.list)).toThrow(/仮想SQL、D8/);
    expect(f.calls).toHaveLength(0);
  } finally {
    f.dispose();
  }
});

test('R14 reads PostgreSQL classifications, system variants and the Session holiday calendar', () => {
  const f = setup();
  try {
    const control = newTable('CODES', 'Codes');
    control.attributes = { DB: 'CATALOG' };
    control.fields = ['IDUSERKUBUN', 'KBUSERKUBUN', 'TXUSERKUBUN', 'SQLIST'].map((id) =>
      newField(id, id),
    );
    const calendar = newTable('HOLIDAYS', 'Holidays');
    calendar.attributes = { DB: 'CATALOG' };
    calendar.fields = [
      newField('KBCALENDAR', 'Calendar'),
      { ...newField('DTOFF', 'Date'), type: 'DATE' },
    ];
    const variants = newTable('SETTINGS', 'Settings');
    variants.attributes = { DB: 'CATALOG' };
    variants.fields = ['IDVARIANT', 'TXTYPE', 'TXVALUE'].map((id) => newField(id, id));
    f.doc.tables.push(control, calendar, variants);
    f.doc.attributes.UserVariantsTable = control.id;
    f.doc.attributes.CalendarTable = calendar.id;
    f.doc.attributes.VariantsTable = variants.id;
    bindExternalAdapter(f.db, {
      query(_connection, sql, params) {
        if (sql.includes('FROM "Lookup Data"."HOLIDAYS"'))
          return { count: 1, rows: [{ KBCALENDAR: '00 ', DTOFF: '2028-01-02' }] };
        if (sql.includes('FROM "Lookup Data"."SETTINGS"')) {
          expect(params).toEqual(['display']);
          return { count: 1, rows: [{ TXTYPE: 'STRING', TXVALUE: 'Week' }] };
        }
        expect(sql).toContain('FROM "Lookup Data"."CODES"');
        expect(params).toEqual(sql.includes('ORDER BY') ? ['LANGUAGE'] : ['LANGUAGE', 'JA']);
        return { count: 1, rows: [{ KBUSERKUBUN: 'JA ', TXUSERKUBUN: ' 日本語 ' }] };
      },
    });
    expect(userVariantChoices(f.db, f.doc, 'LANGUAGE')).toEqual([{ value: 'JA', label: '日本語' }]);
    expect(userVariantDescription(f.db, f.doc, 'LANGUAGE', 'JA')).toBe('日本語');
    expect(newRuntimeSession(f.db, f.doc, 1).offDates).toEqual(['00;2028-01-02']);
    expect(systemVariant(f.db, f.doc, 'display')).toEqual({ TXTYPE: 'STRING', TXVALUE: 'Week' });
  } finally {
    f.dispose();
  }
});

test('E08 rejects an external self-cycle and guards local deletes against rows in PostgreSQL', () => {
  const f = setup();
  try {
    f.fixtures.exists = true;
    f.lookup.fields.push({ ...newField('PARENT', 'Parent'), size: 4 });
    f.lookup.references = [
      {
        id: 'parent',
        target: f.lookup.id,
        alias: 'parent',
        fields: ['PARENT'],
        targetFields: ['REGION'],
        displayFields: [],
        enforce: true,
        attributes: { Acyclic: 'true' },
      },
    ];
    f.fixtures.rows = [{ REGION: 'EA', LABEL: 'East', PARENT: 'NW' }];
    expect(() => validateReferences(f.db, f.doc, f.lookup, { REGION: 'NW', PARENT: 'EA' })).toThrow(
      /循環/,
    );
    f.lookup.fields.pop();
    f.lookup.references = [];
    f.local.references = [];
    f.list.filters = [];
    saveApplication(f.db, f.draft, 0, f.draft);
    applyApplication(f.db, f.draft, 1, f.doc.id, f.path);
    f.lookup.references = [
      {
        id: 'local',
        target: f.local.id,
        alias: 'local',
        fields: ['REGION'],
        targetFields: ['ID'],
        displayFields: [],
        enforce: true,
        attributes: {},
      },
    ];
    const local = quoteIdentifier(physicalTable(f.db, f.doc.id, f.local.id));
    f.db.exec(`INSERT INTO ${local} (ID, REGION) VALUES ('EA', 'NW'), ('SW', 'NW')`);
    f.local.fields.find(({ id }) => id === 'ID')!.size = 4;
    preflightDeleteGraph(f.db, f.doc, f.local);
    expect(() => guardDelete(f.db, f.doc, f.local, { ID: 'EA' })).toThrow(/参照されている/);
    guardDelete(f.db, f.doc, f.local, { ID: 'SW' });
    expect(f.calls.at(-1)).toMatchObject({
      sql: expect.stringContaining('WHERE "region code" = $1'),
      params: ['SW'],
    });
  } finally {
    f.dispose();
  }
});

test('E08 inbound deletion uses same-binding mapped JOIN and correlated EXISTS, refusing other bindings before lookup', () => {
  const f = setup();
  let matching = true;
  f.fixtures.exists = true;
  const ref = f.local.references.pop()!;
  f.list.filters = [];
  saveApplication(f.db, f.draft, 0, f.draft);
  applyApplication(f.db, f.draft, 1, f.doc.id, f.path);
  f.local.references.push(ref);
  const supported = {
    ...newField('TAG', 'Tag'),
    type: 'INTEGER',
    size: 10,
    attributes: { PhysicalID: 'numeric tag' },
  };
  f.lookup.fields.push(supported);
  const permits = newTable('PERMITS', 'Permits');
  permits.attributes = { ...f.lookup.attributes, ModuleID: 'Permit Data' };
  permits.fields = [supported];
  const aliases = newTable('TAGSET', 'Tags');
  aliases.attributes = { ...f.lookup.attributes, ModuleID: 'Tag Data' };
  aliases.fields = [supported];
  f.doc.tables.push(permits, aliases);
  const calls: { sql: string; params: readonly SQLInputValue[] }[] = [];
  bindExternalAdapter(f.db, {
    query(connection, sql, params = [], tx) {
      if (!sql.includes('EXISTS (SELECT 1 FROM'))
        return f.adapter.query(connection, sql, params, tx);
      calls.push({ sql, params });
      return matching
        ? { count: 1, rows: [{ REGION: 'EA', LABEL: 'East', TAG: 3 }] }
        : { count: 0, rows: [] };
    },
  });
  try {
    const local = quoteIdentifier(physicalTable(f.db, f.doc.id, f.local.id));
    f.db.prepare('INSERT INTO ' + local + ' (ID, REGION) VALUES (?, ?)').run('P1', 'EA');
    f.local.references[0]!.attributes.FixedWhere =
      'EXISTS (SELECT 1 FROM PERMITS p INNER JOIN TAGSET t ON t.TAG=p.TAG WHERE p.TAG=AVAILABLE.TAG AND t.TAG >= 2)';
    preflightDeleteGraph(f.db, f.doc, f.lookup);
    expect(() => guardDelete(f.db, f.doc, f.lookup, { REGION: 'EA' })).toThrow(/参照されている/);
    expect(calls[0]).toMatchObject({ params: ['EA', 2n] });
    const sql = calls[0]!.sql;
    expect(sql).toMatch(
      /FROM "Lookup Data"\."Permit Data" AS "xtea_pg_\d+" INNER JOIN "Lookup Data"\."Tag Data" AS "xtea_pg_\d+" ON/,
    );
    expect(sql).toContain('= "xtea_pg_root"."numeric tag"');
    expect(sql).toContain('CAST($2 AS bigint)');
    matching = false;
    expect(() => guardDelete(f.db, f.doc, f.lookup, { REGION: 'EA' })).not.toThrow();
    aliases.attributes.DB = '';
    expect(() => preflightDeleteGraph(f.db, f.doc, f.lookup)).toThrow(/同じ接続/);
    expect(calls).toHaveLength(2);
  } finally {
    f.dispose();
  }
});

test('external schema preview and publish share the SQLite revision and do not commit on PG DDL failure', () => {
  const f = setup();
  try {
    saveApplication(f.db, f.draft, 0, f.draft);
    const makeToken = () =>
      externalPublicationToken(
        f.db,
        f.doc,
        applicationPlanToken(f.db, 1, f.doc.id),
        planApplication(f.db, f.doc, f.draft),
      );
    const token = makeToken();
    const plan = planApplication(f.db, f.doc, f.draft).find(
      (change) => change.table === f.lookup.id,
    )!;
    expect(plan.errors).toEqual([]);
    expect(plan.differences.join(' ')).toContain('CREATE TABLE "Lookup Data"."Region Codes"');
    expect(f.fixtures.exists).toBe(false);
    f.fixtures.failDdl = true;
    expect(() =>
      applyApplication(f.db, f.draft, 1, f.doc.id, f.path, { planToken: token }),
    ).toThrow(/ddl failed/);
    expect(applicationState(f.db, f.draft).activeRevision).toBeNull();
    expect(f.fixtures.committed).toBe(false);
    expect(externalPublicationPending(f.db)).toBe(false);
    f.fixtures.failDdl = false;
    expect(
      applyApplication(f.db, f.draft, 1, f.doc.id, f.path, { planToken: makeToken() })
        .activeRevision,
    ).toBe(1);
    expect(f.fixtures.committed).toBe(true);
    const settledToken = makeToken();
    f.fixtures.width++;
    expect(makeToken()).not.toBe(settledToken);
    expect(inspectExternalSchema(externalTarget(f.db, f.doc, f.lookup)!).errors.join()).toMatch(
      /型、桁数/,
    );
  } finally {
    f.dispose();
  }
});

test('workspace shares named writes, mirrors child cancellation without losing parent writes, and rewinds both databases', () => {
  const f = setup();
  const unbind = bindExternalProjectAdapter(f.path, f.adapter);
  let port: SqliteSessionWorkspacePort | undefined;
  try {
    f.local.references = [];
    f.list.filters = [];
    f.fixtures.exists = true;
    saveApplication(f.db, f.draft, 0, f.draft);
    applyApplication(f.db, f.draft, 1, f.doc.id, f.path);
    const local = quoteIdentifier(physicalTable(f.db, f.doc.id, f.local.id));
    port = new SqliteSessionWorkspacePort(join(f.path, 'data.sqlite3'), 'project');
    const session = {
      projectId: 'project',
      sessionId: 'writer',
      definitionId: f.doc.id,
      definitionRevision: 1,
    };
    port.register(session, true);
    const owner = { session, ownerId: 'root' };
    const borrow = port.borrow(owner);
    if (borrow.kind !== 'borrowed') throw Error('workspace admission failed');
    const command = (operation: string, keys: string[], values?: Record<string, string>) => ({
      functionId: f.fn.id,
      input: {
        table: f.lookup.id,
        operation,
        keys: keys.map((value) => ({ field: 'REGION', value, prefix: '', postfix: '' })),
        values,
        order: '',
        fields: '',
        distinct: false,
      },
    });
    const child = port.borrow({ session, ownerId: 'nested' }, borrow.borrow);
    if (child.kind !== 'borrowed') throw Error('nested workspace admission failed');
    expect(() => child.borrow.view.execute(command('UPDATE', ['EA'], { LABEL: 'wrong' }))).toThrow(
      /共有取引/,
    );
    child.borrow.view.scope('savepoint', 'first_child', true);
    expect(child.borrow.view.execute(command('UPDATE', ['EA'], { LABEL: 'child-first' }))).toBe(1);
    child.borrow.view.scope('rollback-to', 'first_child');
    child.borrow.view.scope('release', 'first_child');
    expect(f.fixtures.txRows).toBeUndefined();
    const back = port.returnBorrow(child.borrow);
    if (back.kind !== 'returned' || !back.parent) throw Error('workspace return failed');
    const pending = back.parent;
    expect(pending.view.execute(command('UPDATE', ['EA'], { LABEL: 'tentative' }))).toBe(1);
    expect(pending.view.execute(command('SELECT', ['EA']))).toEqual([
      { REGION: 'EA', LABEL: 'tentative' },
    ]);
    expect(f.fixtures.rows[0]?.LABEL).toBe('East');
    expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toEqual([]);
    const next = port.borrow({ session, ownerId: 'another_child' }, pending);
    if (next.kind !== 'borrowed') throw Error('nested workspace admission failed');
    next.borrow.view.scope('savepoint', 'second_child', true);
    expect(next.borrow.view.execute(command('UPDATE', ['EA'], { LABEL: 'overridden' }))).toBe(1);
    next.borrow.view.scope('rollback-to', 'second_child');
    next.borrow.view.scope('release', 'second_child');
    const returned = port.returnBorrow(next.borrow);
    if (returned.kind !== 'returned' || !returned.parent) throw Error('workspace return failed');
    expect(returned.parent.view.execute(command('SELECT', ['EA']))).toEqual([
      { REGION: 'EA', LABEL: 'tentative' },
    ]);
    const rewound = port.rewind(returned.parent);
    if (rewound.kind !== 'borrowed') throw Error('workspace rewind failed');
    expect(f.fixtures.txRows).toBeUndefined();
    expect(
      rewound.borrow.view.execute(command('INSERT', [], { REGION: 'NW', LABEL: 'Northwest' })),
    ).toBe(1);
    expect(rewound.borrow.view.execute(command('DELETE', ['EA']))).toBe(1);
    expect(
      rewound.borrow.view.execute({
        functionId: f.fn.id,
        input: {
          ...command('INSERT', []).input,
          table: f.local.id,
          values: { ID: 'A1', REGION: 'NW' },
        },
      }),
    ).toBe(1);
    const checkpoint = port.commit({
      ...owner,
      use: rewound.borrow,
      outputIds: [],
      checkpointId: 'commit',
      reason: 'explicit',
    });
    if (checkpoint.kind === 'failed') throw checkpoint.cause;
    if (checkpoint.kind !== 'committed')
      throw Error('workspace checkpoint failed: ' + checkpoint.kind);
    expect(checkpoint.receipt.changedRows).toBe(3);
    expect(f.db.prepare('SELECT REGION FROM ' + local).get()?.REGION).toBe('NW');
    expect(f.fixtures.rows).toEqual([{ REGION: 'EA', LABEL: 'East' }]);
    expect(externalPublicationPending(f.db)).toBe(true);
    const settled = port.rebase({ use: rewound.borrow, receipt: checkpoint.receipt });
    if (settled.kind === 'failed') throw settled.cause;
    expect(settled.kind).toBe('borrowed');
    expect(f.fixtures.rows).toEqual([{ REGION: 'NW', LABEL: 'Northwest' }]);
    const independent = {
      session,
      origin: { kind: 'startup' } as const,
      statementId: 'raw-independent',
      command: {
        ...command('UPDATE', []),
        input: {
          ...command('UPDATE', []).input,
          sqlConstructor: true,
          sqlText: "UPDATE AVAILABLE SET LABEL='N''orth' WHERE LABEL='Northwest'",
        },
      },
    };
    if (settled.kind !== 'borrowed') throw Error('rebased owner missing');
    port.returnBorrow(settled.borrow);
    f.fixtures.rows.push({ REGION: 'NE', LABEL: 'Northwest' });
    const first = port.executeIndependent(independent);
    expect(first).toMatchObject({ kind: 'executed', result: 2, receipt: { changedRows: 2 } });
    expect(port.executeIndependent(independent)).toEqual(first);
    expect(f.fixtures.rows.map(({ LABEL }) => LABEL)).toEqual(["N'orth", "N'orth"]);
    const faults = [
      "UPDATE AVAILABLE SET LABEL=LABEL WHERE REGION='NE'",
      "UPDATE AVAILABLE SET LABEL='bad' WHERE REGION='NE' OR REGION='NW'",
      "UPDATE OTHER SET LABEL='bad' WHERE REGION='NE'",
    ];
    for (const sqlText of faults) {
      const size = f.calls.length;
      const refused = port.executeIndependent({
        ...independent,
        statementId: sqlText,
        command: { ...independent.command, input: { ...independent.command.input, sqlText } },
      });
      expect(refused.kind).toBe('failed');
      expect(f.calls).toHaveLength(size);
    }
    expect(externalPublicationPending(f.db)).toBe(false);
    expect(f.db.prepare('SELECT count(*) AS n FROM xtea_app_history').get()?.n).toBe(4);

    f.fixtures.failPrepare = true;
    const independentFailure = port.executeIndependent({
      ...independent,
      statementId: 'failed-prepare',
      command: {
        ...independent.command,
        input: {
          ...independent.command.input,
          sqlText: "UPDATE AVAILABLE SET LABEL='Failed' WHERE REGION='NE'",
        },
      },
    });
    expect(independentFailure.kind).toBe('failed');
    expect(f.fixtures.prepared).toBe('');
    expect(externalPublicationPending(f.db)).toBe(false);

    const nextEpoch = port.borrow(owner);
    if (nextEpoch.kind !== 'borrowed')
      throw Error('workspace admission failed after independent rollback');
    // Independent commits deliberately do not refresh a retained session's image.
    const refreshed = port.rewind(nextEpoch.borrow);
    if (refreshed.kind !== 'borrowed') throw Error('workspace refresh failed');
    const active = refreshed.borrow;
    expect(active.view.execute(command('UPDATE', ['NE'], { LABEL: 'Uncommitted' }))).toBe(1);
    expect(
      active.view.execute({
        functionId: f.fn.id,
        input: {
          ...command('INSERT', []).input,
          table: f.local.id,
          values: { ID: 'A2', REGION: 'NE' },
        },
      }),
    ).toBe(1);
    const failingCommit = {
      ...owner,
      use: active,
      outputIds: [],
      checkpointId: 'ambiguous',
      reason: 'explicit' as const,
    };
    const failed = port.commit(failingCommit);
    expect(failed).toMatchObject({
      kind: 'failed',
      cause: expect.objectContaining({ message: 'prepare acknowledgement lost' }),
    });
    expect(f.fixtures.prepared).toBe('');
    expect(externalPublicationPending(f.db)).toBe(false);
    // A rolled-back prepared epoch cannot be retried as a local-only commit.
    expect(port.commit(failingCommit).kind).toBe('failed');
    expect(f.db.prepare('SELECT ID FROM ' + local + ' ORDER BY ID').all()).toEqual([{ ID: 'A1' }]);
    expect(f.db.prepare('SELECT count(*) AS n FROM xtea_app_history').get()?.n).toBe(4);
    expect(f.fixtures.rows.map(({ LABEL }) => LABEL)).toEqual(["N'orth", "N'orth"]);
  } finally {
    port?.close();
    unbind();
    f.dispose();
  }
});

test.each(['success', 'lost-prepare', 'lost-finalize'] as const)(
  'S09 stages two runtime bindings, rolls back a child-only enlistment, and settles in ID order: %s',
  (fault) => {
    const f = setup();
    const peer = setup();
    const second = {
      ...structuredClone(f.lookup),
      id: 'SECOND',
      attributes: { ...f.lookup.attributes, DB: 'Z_REMOTE' },
    };
    const peerConfig = { ...f.config, schema: 'Peer Schema' };
    f.doc.tables.push(second);
    f.doc.editorSystem!.subDBs.push({
      id: 'Z_REMOTE',
      attributes: { ID: 'Z_REMOTE', Name: 'jdbc:postgresql:' },
    });
    writeFileSync(
      join(f.path, externalConfigFile),
      JSON.stringify({ [f.doc.id]: { CATALOG: f.config, Z_REMOTE: peerConfig } }),
      { mode: 0o600 },
    );
    const order: string[] = [];
    const adapter: ExternalAdapter = {
      query(connection, sql, params, tx) {
        const isPeer = connection.schema === peerConfig.schema;
        if (sql.startsWith('PREPARE TRANSACTION')) {
          using journal = new DatabaseSync(join(f.path, 'external-recovery.sqlite3'), {
            readOnly: true,
          });
          expect(journal.prepare('SELECT connection FROM intents ORDER BY rowid').all()).toEqual([
            { connection: 'CATALOG' },
            { connection: 'Z_REMOTE' },
          ]);
        }
        if (/^(?:PREPARE TRANSACTION|COMMIT PREPARED|ROLLBACK PREPARED) /.test(sql))
          order.push(`${sql.split(' ').slice(0, 2).join(' ')} ${isPeer ? 'Z_REMOTE' : 'CATALOG'}`);
        return (isPeer ? peer.adapter : f.adapter).query(connection, sql, params, tx);
      },
    };
    bindExternalAdapter(f.db, adapter);
    const unbind = bindExternalProjectAdapter(f.path, adapter);
    let port: SqliteSessionWorkspacePort | undefined;
    try {
      f.local.references = [];
      f.list.filters = [];
      f.fixtures.exists = peer.fixtures.exists = true;
      saveApplication(f.db, f.draft, 0, f.draft);
      applyApplication(f.db, f.draft, 1, f.doc.id, f.path);
      port = new SqliteSessionWorkspacePort(join(f.path, 'data.sqlite3'), 'project');
      const session = {
        projectId: 'project',
        sessionId: 'writer',
        definitionId: f.doc.id,
        definitionRevision: 1,
      };
      const owner = { session, ownerId: 'root' };
      port.register(session, true);
      const root = port.borrow(owner);
      if (root.kind !== 'borrowed') throw Error('root admission failed');
      const update = (table: string, label: string) => ({
        functionId: f.fn.id,
        input: {
          operation: 'update',
          table,
          keys: [{ field: 'REGION', value: 'EA', prefix: '', postfix: '' }],
          values: { LABEL: label },
          fields: '',
          order: '',
          distinct: false,
        },
      });
      // Enlist in reverse order; membership in a child is relative to its entry.
      expect(root.borrow.view.execute(update(second.id, 'peer-root'))).toBe(1);
      const child = port.borrow({ session, ownerId: 'nested' }, root.borrow);
      if (child.kind !== 'borrowed') throw Error('child admission failed');
      child.borrow.view.scope('savepoint', 'both', true);
      expect(child.borrow.view.execute(update(f.lookup.id, 'first-child'))).toBe(1);
      expect(child.borrow.view.execute(update(second.id, 'peer-child'))).toBe(1);
      child.borrow.view.scope('rollback-to', 'both');
      child.borrow.view.scope('release', 'both');
      expect(f.fixtures.txRows).toBeUndefined();
      expect(peer.fixtures.txRows?.[0]?.LABEL).toBe('peer-root');
      const back = port.returnBorrow(child.borrow);
      if (back.kind !== 'returned' || !back.parent) throw Error('workspace return failed');
      const use = back.parent;
      expect(use.view.execute(update(f.lookup.id, 'first-root'))).toBe(1);
      expect(
        use.view.execute({
          functionId: f.fn.id,
          input: {
            operation: 'insert',
            table: f.local.id,
            values: { ID: 'P1', REGION: 'EA' },
            keys: [],
            fields: '',
            order: '',
            distinct: false,
          },
        }),
      ).toBe(1);
      peer.fixtures.failPrepare = fault === 'lost-prepare';
      peer.fixtures.failCommit = fault === 'lost-finalize';
      const command = {
        ...owner,
        use,
        outputIds: [],
        checkpointId: 'commit',
        reason: 'explicit' as const,
      };
      const result = port.commit(command);
      const prepare = ['PREPARE TRANSACTION CATALOG', 'PREPARE TRANSACTION Z_REMOTE'];
      if (fault === 'lost-prepare') {
        expect(result.kind).toBe('failed');
        expect(port.commit(command).kind).toBe('failed');
        expect(order).toEqual([
          ...prepare,
          'ROLLBACK PREPARED CATALOG',
          'ROLLBACK PREPARED Z_REMOTE',
        ]);
        expect(f.db.prepare('SELECT count(*) AS n FROM xtea_app_history').get()?.n).toBe(0);
        expect(f.fixtures.rows[0]?.LABEL).toBe('East');
        expect(peer.fixtures.rows[0]?.LABEL).toBe('East');
      } else {
        if (result.kind !== 'committed') throw Error('checkpoint ' + result.kind);
        expect(result.receipt.changedRows).toBe(3);
        expect(order).toEqual(prepare);
        expect(externalPublicationPending(f.db)).toBe(true);
        const rebased = port.rebase({ use, receipt: result.receipt });
        if (fault === 'lost-finalize') {
          expect(rebased.kind).toBe('failed');
          expect(externalPublicationPending(f.db)).toBe(true);
          expect(peer.fixtures.rows[0]?.LABEL).toBe('East');
          peer.fixtures.failCommit = false;
          recoverExternalPublication(f.db, f.doc);
        } else expect(rebased.kind).toBe('borrowed');
        expect(order).toEqual([
          ...prepare,
          'COMMIT PREPARED CATALOG',
          'COMMIT PREPARED Z_REMOTE',
          ...(fault === 'lost-finalize' ? ['COMMIT PREPARED Z_REMOTE'] : []),
        ]);
        expect(f.fixtures.rows[0]?.LABEL).toBe('first-root');
        expect(peer.fixtures.rows[0]?.LABEL).toBe('peer-root');
        expect(f.db.prepare('SELECT count(*) AS n FROM xtea_app_history').get()?.n).toBe(3);
      }
      expect(externalPublicationPending(f.db)).toBe(false);
    } finally {
      port?.close();
      unbind();
      peer.dispose();
      f.dispose();
    }
  },
);

test('XF000 Session operator commits local and PostgreSQL changes and cancellation discards the next epoch', async () => {
  const f = setup();
  const store = new ProjectStore(join(f.path, 'projects'));
  store.enableSessionWorkspaceRoots();
  const project = store.create({ name: 'Fictional warehouse' }).id;
  const path = join(store.root, project);
  writeFileSync(
    join(path, externalConfigFile),
    JSON.stringify({ [f.doc.id]: { CATALOG: f.config } }),
    { mode: 0o600 },
  );
  const unbind = bindExternalProjectAdapter(path, f.adapter);
  try {
    f.fixtures.exists = true;
    f.local.references = [];
    f.list.filters = [];
    f.lookup.keys.push({ type: 'SK', fields: ['LABEL'] });
    f.fixtures.uniqueIndexes = [{ name: 'uq_label', fields: '["LABEL"]', supported: true }];
    const launcher = (id: string, text: string) => ({
      ...newFunction(id, f.local, 'XF000'),
      table: '',
      fields: [],
      columns: [],
      filters: [],
      scripts: [{ id: id + 'Rule', name: id, event: 'execute', phase: '', text, attributes: {} }],
    });
    const update = (
      label: string,
    ) => `var op=instance.createTableOperator('Update','${f.lookup.id}');
      op.addKeyValue('REGION','EA');op.setValueOf('LABEL','${label}');if(op.execute()!==1)throw Error('update count');`;
    f.doc.functions.push(
      launcher(
        'ConfirmMovement',
        update('Moved') +
          `var local=instance.createTableOperator('Insert','${f.local.id}');
        local.setValueOf('ID','P1');local.setValueOf('REGION','EA');local.execute();instance.commit();`,
      ),
      launcher(
        'CancelMovement',
        update('Cancelled') +
          `var local=instance.createTableOperator('Update','${f.local.id}');
          local.addKeyValue('ID','P1');local.setValueOf('REGION','NW');local.execute();
          var box=session.getOptionDialog();box.addOption('Continue');box.request('Confirm movement');`,
      ),
    );
    f.doc.functions.push(
      launcher(
        'RawSessionMovement',
        `
      var op=session.createTableOperator("UPDATE ${f.lookup.id} SET LABEL='Independent' WHERE REGION='EA'");
      if(!op || op.execute()!==1)throw Error('independent count');`,
      ),
    );
    f.doc.functions.push(
      launcher(
        'EvaluateMovement',
        `
      const ev=instance.createTableEvaluator('${f.lookup.id}');
      ev.setValueOf('${f.lookup.id}_REGION','ZZ');ev.setValueOf('${f.lookup.id}_LABEL','Trial');
      if(ev.insert(true)!==0 || ev.insert(false)!==1)throw Error('insert');
      ev.clear();ev.addKeyValue('REGION','ZZ');if(!ev.next())throw Error('next');
      ev.setValueOf('${f.lookup.id}_LABEL','Adjusted');
      if(ev.update(true)!==0 || ev.update(false)!==1)throw Error('update');
      ev.clear();ev.addKeyValue('REGION','ZZ');if(!ev.next())throw Error('next after update');
      if(ev.delete(true)!==0 || ev.delete()!==1)throw Error('delete');
      instance.commit();`,
      ),
    );
    store.saveApplication(project, 0, f.draft);
    store.applyApplication(project, 1, f.doc.id);
    const start = (fn: string) =>
      store.startExecution(
        project,
        fn,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'operator',
      );
    const committed = await start('ConfirmMovement');
    expect(committed, committed.error).toMatchObject({ status: 'completed', commits: 1 });
    expect(f.fixtures.rows[0]?.LABEL).toBe('Moved');
    expect(
      store.applicationRecord(project, f.fn.id, { ID: 'P1' }, 'operator').values['PARCEL.REGION'],
    ).toBe('EA');
    const waiting = await start('CancelMovement');
    expect(waiting, waiting.error).toMatchObject({ status: 'waiting' });
    expect(f.fixtures.rows[0]?.LABEL).toBe('Moved');
    await store.cancelExecution(project, waiting.id, 'operator');
    expect(
      store.applicationRecord(project, f.fn.id, { ID: 'P1' }, 'operator').values['PARCEL.REGION'],
    ).toBe('EA');
    expect(f.fixtures.rows[0]?.LABEL).toBe('Moved');
    expect(f.fixtures.txRows).toBeUndefined();
    const firstCall = f.calls.length;
    const evaluated = await start('EvaluateMovement');
    expect(evaluated, evaluated.error).toMatchObject({ status: 'completed', commits: 1 });
    const dml = f.calls
      .slice(firstCall)
      .filter(({ sql }) => /^(INSERT INTO|UPDATE ONLY|DELETE FROM ONLY) /.test(sql));
    expect(dml).toHaveLength(3);
    expect(f.fixtures.rows).toEqual([{ REGION: 'EA', LABEL: 'Moved' }]);
    const raw = await start('RawSessionMovement');
    expect(raw, raw.error).toMatchObject({ status: 'completed' });
    expect(f.fixtures.rows).toEqual([{ REGION: 'EA', LABEL: 'Independent' }]);
  } finally {
    await store.closeExecutions();
    unbind();
    f.dispose();
  }
});

test('S07 stages one parameterized INSERT for an entire SQL tuple list, preserving exact decimal spelling', async () => {
  const f = setup();
  const store = new ProjectStore(join(f.path, 'projects'));
  store.enableSessionWorkspaceRoots();
  const project = store.create({ name: 'Exact prices' }).id;
  const path = join(store.root, project);
  writeFileSync(
    join(path, externalConfigFile),
    JSON.stringify({ [f.doc.id]: { CATALOG: f.config } }),
    { mode: 0o600 },
  );
  const unbind = bindExternalProjectAdapter(path, f.adapter);
  try {
    f.fixtures.exists = true;
    f.local.references = [];
    f.list.filters = [];
    f.lookup.fields.push({
      ...newField('AMOUNT', 'Price'),
      type: 'DECIMAL',
      size: 26,
      scale: 5,
      attributes: { PhysicalID: 'Price' },
    });
    const launcher = (id: string, statement: string, count = 2) => ({
      ...newFunction(id, f.local, 'XF000'),
      table: '',
      fields: [],
      columns: [],
      filters: [],
      scripts: [
        {
          id: id + 'Rule',
          name: id,
          event: 'execute',
          phase: '',
          attributes: {},
          text: `var op=instance.createTableOperator(${JSON.stringify(statement)});if(op.execute()!==${count})throw Error('row count');instance.commit();`,
        },
      ],
    });
    f.doc.functions.push(
      launcher(
        'WritePrices',
        `INSERT INTO AVAILABLE (REGION, LABEL, AMOUNT) VALUES ('NW', 'Quoted ''name''', 900719925474099312345.12345), ('NE', NULL, -.25)`,
      ),
      launcher('FillPrices', `UPDATE AVAILABLE SET LABEL='Filled' WHERE (LABEL IS NULL)`, 1),
      launcher(
        'BadPrices',
        `INSERT INTO AVAILABLE (REGION, LABEL, AMOUNT) VALUES ('SW', 'No mutation', 1.0), (NULL, NULL, 2.0)`,
      ),
    );
    store.saveApplication(project, 0, f.draft);
    store.applyApplication(project, 1, f.doc.id);
    const start = (fn: string) =>
      store.startExecution(
        project,
        fn,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'operator',
      );
    const committed = await start('WritePrices');
    expect(committed, committed.error).toMatchObject({ status: 'completed', commits: 1 });
    const inserts = f.calls.filter(({ sql }) => sql.startsWith('INSERT INTO '));
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      sql: expect.stringContaining(
        '("region code", "LABEL", "Price") VALUES ($1, $2, $3), ($4, $5, $6) RETURNING',
      ),
      params: ['NW', "Quoted 'name'", '900719925474099312345.12345', 'NE', null, '-0.25000'],
    });
    expect(await start('FillPrices')).toMatchObject({ status: 'completed', commits: 1 });
    expect(f.fixtures.rows.find(({ REGION }) => REGION === 'NE')?.LABEL).toBe('Filled');
    expect(f.calls.find(({ sql }) => sql.startsWith('UPDATE ONLY '))).toMatchObject({
      sql: expect.stringContaining('WHERE "LABEL" IS NULL RETURNING'),
      params: ['Filled'],
    });
    const before = f.calls.length;
    expect((await start('BadPrices')).status).not.toBe('completed');
    expect(f.calls.slice(before).some(({ sql }) => /^(BEGIN|INSERT INTO )/.test(sql))).toBe(false);
    expect(f.fixtures.rows).toHaveLength(3);
  } finally {
    await store.closeExecutions();
    unbind();
    f.dispose();
  }
});

test('S07 binds Derby temporal literals for mapped columns and refuses lossy PostgreSQL coercion before enlistment', () => {
  const f = setup();
  f.fixtures.exists = true;
  f.local.references = [];
  f.lookup.fields.push({
    ...newField('STAMP', 'Stamp'),
    type: 'TIMESTAMP',
    attributes: { PhysicalID: 'sent at' },
    nullable: true,
  });
  f.list.filters = [];
  saveApplication(f.db, f.draft, 0, f.draft);
  applyApplication(f.db, f.draft, 1, f.doc.id, f.path);
  f.calls.length = 0;
  const target = externalTarget(f.db, f.doc, f.lookup)!;
  const epoch = new ExternalOperatorEpoch(f.db, f.doc);
  const request = (stamp: string) => ({
    operation: 'insert',
    table: f.lookup.id,
    keys: [],
    fields: '',
    order: '',
    distinct: false,
    sqlConstructor: true,
    sqlText: `INSERT INTO AVAILABLE(REGION, LABEL, STAMP) VALUES ('XY', 'first', ${stamp})`,
  });
  f.db.exec('BEGIN');
  try {
    for (const text of [
      "TIMESTAMP '2028-02-29 12:03:04.1234567'",
      "'2028-02-29 12:03:04+09:00'",
      "DATE '2028-02-29'",
      "TIMESTAMP '2028-02-30 12:03:04'",
    ])
      expect(() => epoch.write(target, request(text), f.fn.id, false)).toThrow();
    expect(f.calls).toHaveLength(0);
    expect(
      epoch.write(target, request("TIMESTAMP '2028-02-29 12:03:04.123456'"), f.fn.id, false),
    ).toBe(1);
    expect(f.calls.find(({ sql }) => sql.startsWith('INSERT INTO '))).toMatchObject({
      sql: expect.stringContaining('"sent at") VALUES ($1, $2, $3)'),
      params: ['XY', 'first', '2028-02-29 12:03:04.123456'],
    });
  } finally {
    epoch.close();
    f.db.exec('ROLLBACK');
    f.dispose();
  }
});

test('S08 allocates remote detail numbers within the epoch and owns a mapped counter (XF000 Evaluator)', async () => {
  const f = setup();
  const store = new ProjectStore(join(f.path, 'projects'));
  store.enableSessionWorkspaceRoots();
  const project = store.create({ name: 'Numbered remote detail' }).id;
  const path = join(store.root, project);
  writeFileSync(
    join(path, externalConfigFile),
    JSON.stringify({ [f.doc.id]: { CATALOG: f.config } }),
    { mode: 0o600 },
  );
  const unbind = bindExternalProjectAdapter(path, f.adapter);
  try {
    f.fixtures.exists = true;
    f.fixtures.rows = [{ REGION: 'EA', LINE: 4, LABEL: 'existing', REV: 7 }];
    f.local.references = [];
    f.list.filters = [];
    const { id } = f.lookup;
    f.lookup.attributes.DetailRowNumberAuto = 'T';
    f.lookup.attributes.UpdateCounter = 'REV';
    f.lookup.keys[0]!.fields.push('LINE');
    f.lookup.fields.push(
      {
        ...newField('LINE', 'Line'),
        type: 'INTEGER',
        size: 10,
        nullable: false,
        attributes: { PhysicalID: 'line no' },
      },
      {
        ...newField('REV', 'Revision'),
        type: 'INTEGER',
        size: 10,
        nullable: false,
        attributes: { PhysicalID: 'revision counter' },
      },
    );
    f.doc.functions.push({
      ...newFunction('NumberDetail', f.local, 'XF000'),
      table: '',
      fields: [],
      columns: [],
      filters: [],
      scripts: [
        {
          id: 'Rule',
          name: 'Rule',
          event: 'execute',
          phase: '',
          attributes: {},
          text: `
      const ev=instance.createTableEvaluator('${id}');
      ev.setValueOf('${id}_REGION','EA'); ev.setValueOf('${id}_LABEL','first');
      if(ev.insert(true)!==0 || ev.insert(false)!==1 || Number(ev.getValueOf('${id}_LINE'))!==5)throw Error('first detail');
      instance.rollback();
      ev.clear(); ev.setValueOf('${id}_REGION','EA'); ev.setValueOf('${id}_LABEL','second');
      if(ev.insert(false)!==1 || Number(ev.getValueOf('${id}_LINE'))!==5)throw Error('number reused after rollback');
      ev.clear(); ev.addKeyValue('REGION','EA'); ev.addKeyValue('AND','LINE',5,'');
      if(!ev.next())throw Error('next detail');
      ev.setValueOf('${id}_LABEL','updated'); ev.setValueOf('${id}_REV',90);
      if(ev.update(true)!==0 || ev.update(false)!==1)throw Error('detail update');
      instance.commit();`,
        },
      ],
    });
    store.saveApplication(project, 0, f.draft);
    store.applyApplication(project, 1, f.doc.id);
    const start = f.calls.length;
    const result = await store.startExecution(
      project,
      'NumberDetail',
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'operator',
    );
    expect(result, result.errorDiagnostics?.join('\n')).toMatchObject({
      status: 'completed',
      commits: 1,
    });
    expect(
      f.calls
        .slice(start)
        .filter(({ sql }) => sql.includes('SELECT MAX("line no")'))
        .map(({ params, tx }) => [params, !!tx]),
    ).toEqual([
      [['EA'], true],
      [['EA'], true],
    ]);
    expect(
      f.calls.slice(start).filter(({ sql }) => /^(INSERT INTO|UPDATE ONLY) /.test(sql)),
    ).toHaveLength(3);
    expect(f.fixtures.rows).toEqual([
      { REGION: 'EA', LINE: 4, LABEL: 'existing', REV: 7 },
      { REGION: 'EA', LINE: 5, LABEL: 'updated', REV: 1 },
    ]);
  } finally {
    await store.closeExecutions();
    unbind();
    f.dispose();
  }
});

test('S08 checks a mapped alternate key for insert and update, excluding only the current physical primary key', () => {
  const f = setup();
  try {
    f.fixtures.exists = true;
    f.fixtures.rows.push({ REGION: 'NW', LABEL: 'West' });
    f.lookup.keys.push({ type: 'SK', fields: ['LABEL'] });
    const values = { REGION: 'EA', LABEL: 'East' };
    expect(() => validateUniqueKeys(f.db, f.doc, f.lookup, { ...values, REGION: 'NE' })).toThrow(
      /キーが重複/,
    );
    expect(() => validateUniqueKeys(f.db, f.doc, f.lookup, values, values)).not.toThrow();
    expect(() =>
      validateUniqueKeys(f.db, f.doc, f.lookup, { ...values, LABEL: 'West' }, values),
    ).toThrow(/キーが重複/);
    expect(f.calls.at(-1)).toMatchObject({
      sql: expect.stringContaining('WHERE "LABEL" = $1 AND NOT ("region code" = $2)'),
      params: ['West', 'EA'],
    });
  } finally {
    f.dispose();
  }
});

test('O02 creates simple unique secondary keys; existing layouts must match without DDL or an active revision change', () => {
  const f = setup();
  try {
    f.lookup.keys.push({ type: 'SK', fields: ['LABEL', 'REGION'] });
    const plan = () => inspectExternalSchema(externalTarget(f.db, f.doc, f.lookup)!);
    expect(plan().statements[0]).toContain('UNIQUE ("LABEL", "region code")');
    const index = { name: 'uq_area', fields: '["LABEL", "region code"]', supported: true };
    f.fixtures.uniqueIndexes = [index];
    saveApplication(f.db, f.draft, 0, f.draft);
    applyApplication(f.db, f.draft, 1, f.doc.id, f.path);
    expect(f.calls.find(({ sql }) => sql.startsWith('CREATE TABLE'))).toMatchObject({
      sql: expect.stringContaining('UNIQUE ("LABEL", "region code")'),
      tx: expect.any(String),
    });
    const initial = plan();
    expect(initial.errors).toEqual([]);
    const active = applicationState(f.db, f.draft).activeRevision;
    f.fixtures.uniqueIndexes = [{ ...index, supported: false }];
    expect(plan().fingerprint).not.toBe(initial.fingerprint);
    expect(plan().errors.join()).toContain('物理副キー');
    const before = f.calls.length;
    expect(() => applyApplication(f.db, f.draft, 1, f.doc.id, f.path)).toThrow(/物理副キー/);
    expect(applicationState(f.db, f.draft).activeRevision).toBe(active);
    expect(
      f.calls
        .slice(before)
        .some(({ sql }) => /^(CREATE TABLE|ALTER TABLE|PREPARE TRANSACTION)/.test(sql)),
    ).toBe(false);
  } finally {
    f.dispose();
  }
});

test('O02 replaces an existing managed SK through confirmed apply; failure and stale catalog keep the old revision', () => {
  const f = setup();
  try {
    f.lookup.keys.push({ type: 'SK', fields: ['LABEL'] });
    const target = () => externalTarget(f.db, f.doc, f.lookup)!;
    const nameFrom = (sql: string) => /CONSTRAINT "(xtea_sk_[a-f0-9]+)" UNIQUE/.exec(sql)![1]!;
    const oldName = nameFrom(inspectExternalSchema(target()).statements[0]!);
    const old = {
      name: oldName,
      fields: '["LABEL"]',
      supported: true,
      plain_constraint: true,
      identity: '1',
    };
    f.fixtures.uniqueIndexes = [old];
    saveApplication(f.db, f.draft, 0, f.draft);
    applyApplication(f.db, f.draft, 1, f.doc.id, f.path);
    const prior = structuredClone(f.lookup);
    f.lookup.keys[1]!.fields = ['REGION', 'LABEL'];
    expect(inspectExternalSchema(target(), prior).errors.join()).toContain('物理副キー');
    f.lookup.attributes.WebExternalAlter = 'true';
    f.fixtures.uniqueIndexes = [{ ...old, name: 'legacy_user_constraint' }];
    expect(inspectExternalSchema(target(), prior).errors.join()).toContain('管理外');
    f.fixtures.uniqueIndexes = [old];
    const statements = inspectExternalSchema(target(), prior).statements;
    const replacement = {
      ...old,
      name: nameFrom(statements[0]!),
      fields: '["region code","LABEL"]',
      identity: '2',
    };
    expect(statements).toEqual([
      `ALTER TABLE ONLY "Lookup Data"."Region Codes" ADD CONSTRAINT "${replacement.name}" UNIQUE ("region code", "LABEL")`,
      `ALTER TABLE ONLY "Lookup Data"."Region Codes" DROP CONSTRAINT "${oldName}" RESTRICT`,
    ]);
    saveApplication(f.db, f.draft, 1, f.draft);
    const plan = () => planApplication(f.db, f.doc, f.draft);
    expect(plan().find(({ table }) => table === f.lookup.id)).toMatchObject({
      action: 'alter',
      destructive: true,
      errors: [],
    });
    const token = () =>
      externalPublicationToken(f.db, f.doc, applicationPlanToken(f.db, 2, f.doc.id), plan());
    const apply = (planToken: string, confirmDestructive = true) =>
      applyApplication(f.db, f.draft, 2, f.doc.id, f.path, { planToken, confirmDestructive });
    expect(() => apply(token(), false)).toThrow(/承認/);
    const stale = token();
    f.fixtures.uniqueIndexes = [{ ...old, identity: '3' }];
    expect(() => apply(stale)).toThrow(/差分確認後/);
    f.fixtures.uniqueIndexes = [old];
    let pending: ExternalRow[] | undefined;
    let dependent = true;
    const ordered: string[] = [];
    bindExternalAdapter(f.db, {
      query(connection, sql, params, tx) {
        if (sql.includes('ACCESS EXCLUSIVE MODE')) ordered.push('lock');
        if (sql.startsWith('SELECT pg_catalog.to_jsonb')) {
          ordered.push('backup');
          return { count: 1, rows: [{ row_json: '{"LABEL":"East"}' }] };
        }
        if (sql.includes('pg_catalog.pg_index') && tx && pending)
          return { count: pending.length, rows: pending };
        if (sql === statements[0]) {
          expect(tx).toBeTruthy();
          ordered.push('add');
          pending = [old, replacement];
        }
        if (sql === statements[1]) {
          expect(tx).toBeTruthy();
          ordered.push('drop');
          if (dependent) throw new Error('dependent foreign key');
          pending = [replacement];
        }
        if (sql === 'ROLLBACK') pending = undefined;
        if (sql.startsWith('COMMIT PREPARED') && pending) f.fixtures.uniqueIndexes = pending;
        return f.adapter.query(connection, sql, params, tx);
      },
    });
    expect(() => apply(token())).toThrow('dependent foreign key');
    expect(ordered).toEqual(['lock', 'backup', 'add', 'drop']);
    expect(applicationState(f.db, f.draft)).toMatchObject({ revision: 2, activeRevision: 1 });
    expect(f.fixtures.uniqueIndexes).toEqual([old]);
    expect(externalPublicationPending(f.db)).toBe(false);
    dependent = false;
    expect(apply(token()).activeRevision).toBe(2);
    expect(f.fixtures.uniqueIndexes).toEqual([replacement]);
    expect(f.fixtures.rows).toEqual([{ REGION: 'EA', LABEL: 'East' }]);
  } finally {
    f.dispose();
  }
});

test('E17 opts in to backed-up DROP COLUMN and VARCHAR widening, and refuses dependent columns', () => {
  const f = setup();
  try {
    f.fixtures.exists = true;
    const previous = structuredClone(f.lookup);
    f.lookup.fields = f.lookup.fields.filter((field) => field.id !== 'LABEL');
    f.lookup.attributes.WebExternalAlter = 'true';
    let dependent = false;
    bindExternalAdapter(f.db, {
      query(connection, sql, params, tx) {
        if (sql.includes('pg_catalog.format_type'))
          return {
            count: 2,
            rows: [
              {
                name: 'region code',
                type: 'character varying(4)',
                required: true,
                dependent: true,
              },
              { name: 'LABEL', type: 'character varying(40)', required: false, dependent },
            ],
          };
        return f.adapter.query(connection, sql, params, tx);
      },
    });
    const inspect = () => inspectExternalSchema(externalTarget(f.db, f.doc, f.lookup)!, previous);
    expect(inspect()).toMatchObject({
      destructive: true,
      errors: [],
      statements: ['ALTER TABLE ONLY "Lookup Data"."Region Codes" DROP COLUMN "LABEL" RESTRICT'],
    });
    dependent = true;
    expect(inspect().errors.join()).toMatch(/物理列を削除できません/);
    dependent = false;
    f.lookup.fields.push({ ...previous.fields[1]!, size: 80 });
    expect(inspect()).toMatchObject({
      destructive: true,
      errors: [],
      statements: [
        'ALTER TABLE ONLY "Lookup Data"."Region Codes" ALTER COLUMN "LABEL" TYPE character varying(80)',
      ],
    });
    f.lookup.fields[1]!.size = 10;
    expect(inspect().errors.join()).toMatch(/型、桁数/);
  } finally {
    f.dispose();
  }
});

test('O02 prepares both connections or neither; recovery completes both after the main commit', () => {
  const f = setup(),
    g = setup();
  try {
    const secondary = structuredClone(f.lookup);
    secondary.id = 'EXTRA';
    secondary.attributes.DB = 'SECOND';
    f.doc.tables.push(secondary);
    f.doc.editorSystem!.subDBs.push({
      id: 'SECOND',
      attributes: { ID: 'SECOND', Name: 'jdbc:postgresql:' },
    });
    writeFileSync(
      join(f.path, externalConfigFile),
      JSON.stringify({
        [f.doc.id]: { CATALOG: f.config, SECOND: { ...f.config, database: 'second' } },
      }),
    );
    bindExternalAdapter(f.db, {
      query(connection, ...args) {
        return (connection.database === 'second' ? g.adapter : f.adapter).query(
          connection,
          ...args,
        );
      },
    });
    f.db.exec('CREATE TABLE decisions (value INTEGER)');
    const publish = () =>
      publishWithExternal(f.db, f.doc, (stage) => {
        stage();
        f.db.exec('INSERT INTO decisions VALUES (1)');
      });
    g.fixtures.failPrepare = true;
    expect(publish).toThrow(/acknowledgement lost/);
    expect(f.fixtures.exists || g.fixtures.exists).toBe(false);
    expect(f.db.prepare('SELECT * FROM decisions').all()).toEqual([]);
    g.fixtures.failPrepare = false;
    g.fixtures.failCommit = true;
    expect(publish).toThrow(/未解決/);
    expect(f.db.prepare('SELECT * FROM decisions').all()).toEqual([{ value: 1 }]);
    expect(externalPublicationPending(f.db)).toBe(true);
    g.fixtures.failCommit = false;
    recoverExternalPublication(f.db);
    expect(f.fixtures.exists && g.fixtures.exists).toBe(true);
    expect(externalPublicationPending(f.db)).toBe(false);
  } finally {
    f.dispose();
    g.dispose();
  }
});

test('O02 takes a lossless bounded remote backup under a lock before attempting ALTER', () => {
  const f = setup();
  try {
    f.fixtures.exists = true;
    f.lookup.fields.push({ ...newField('ADDITION', 'Addition'), nullable: true });
    mkdirSync(join(f.path, 'backups'));
    const calls: string[] = [];
    const precise = '{"value":9223372036854775807}';
    bindExternalAdapter(f.db, {
      query(connection, sql, params, tx) {
        calls.push(sql);
        if (sql.startsWith('SELECT pg_catalog.to_jsonb')) {
          expect(tx).toBeTruthy();
          return { count: 1, rows: [{ row_json: precise }] };
        }
        if (sql.startsWith('ALTER TABLE')) throw new Error('rollback requested after backup');
        return f.adapter.query(connection, sql, params, tx);
      },
    });
    expect(() => publishWithExternal(f.db, f.doc, (stage) => stage())).toThrow(
      /rollback requested/,
    );
    expect(calls.findIndex((sql) => sql.includes('IN ACCESS EXCLUSIVE MODE'))).toBeLessThan(
      calls.findIndex((sql) => sql.startsWith('SELECT pg_catalog.to_jsonb')),
    );
    expect(calls.findIndex((sql) => sql.startsWith('SELECT pg_catalog.to_jsonb'))).toBeLessThan(
      calls.findIndex((sql) => sql.startsWith('ALTER TABLE')),
    );
    const files = readdirSync(join(f.path, 'backups'));
    expect(files).toHaveLength(1);
    expect(readFileSync(join(f.path, 'backups', files[0]!), 'utf8').split('\n')[1]).toBe(precise);
    expect(externalPublicationPending(f.db)).toBe(false);
  } finally {
    f.dispose();
  }
});

test('a lost PREPARE reply rolls PG back, while lost finalization uses the durable SQLite decision after reopening', () => {
  const f = setup();
  try {
    f.db.exec('CREATE TABLE local_decision (value TEXT)');
    const publish = () =>
      publishWithExternal(f.db, f.doc, (stage) => {
        stage();
        f.db.exec("INSERT INTO local_decision VALUES ('keep')");
      });
    f.fixtures.failPrepare = true;
    expect(publish).toThrow(/acknowledgement lost/);
    expect(f.db.prepare('SELECT * FROM local_decision').all()).toEqual([]);
    expect(f.calls.at(-1)?.sql).toMatch(/^ROLLBACK PREPARED/);
    expect(externalPublicationPending(f.db)).toBe(false);
    f.fixtures.failPrepare = false;
    f.fixtures.failCommit = true;
    expect(publish).toThrow(/未解決/);
    expect(f.db.prepare('SELECT * FROM local_decision').all()).toEqual([{ value: 'keep' }]);
    expect(externalPublicationPending(f.db)).toBe(true);
    f.fixtures.failCommit = false;
    const reopen = new DatabaseSync(join(f.path, 'data.sqlite3'));
    try {
      bindExternalAdapter(reopen, f.adapter);
      recoverExternalPublication(reopen, f.doc);
      expect(f.fixtures.committed).toBe(true);
      expect(externalPublicationPending(reopen)).toBe(false);
      const n = f.calls.length;
      recoverExternalPublication(reopen, f.doc);
      expect(f.calls).toHaveLength(n);
    } finally {
      reopen.close();
    }
  } finally {
    f.dispose();
  }
});
