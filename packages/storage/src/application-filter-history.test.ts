import { expect, test } from 'vitest';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { newField, newFunction } from '@xtea/model';
import { filterHistoryFixture } from '../../../tests/fixtures/filter-history';
import { ProjectStore, type RuntimeUser } from './index';
import { copySQLiteSnapshotSync, openDatabase } from './sqlite';
import { subDbPath } from './subdb';
import { physicalTable, quoteIdentifier } from './application-store';
import { bindSession, newRuntimeSession } from './application-session';
import { getFilterValueMap, historyEligible, setFilterValue } from './application-filter-history';
import { isTerminalHostError } from './errors';

function setup(configure?: (f: ReturnType<typeof filterHistoryFixture>) => void) {
  const f = filterHistoryFixture('Arbitrary');
  configure?.(f);
  const root = mkdtempSync(join(tmpdir(), 'xtea-filter-history-'));
  let current: RuntimeUser | undefined;
  const resolve = (_project: string, client: string) =>
    current ??
    (client === 'anonymous'
      ? undefined
      : {
          ID: client.startsWith('alice') ? 'alice' : client,
          Name: '利用者 ' + client,
          EmployeeNo: '0',
        });
  const store = new ProjectStore(root, resolve);
  const create = () => {
    const id = store.create({ name: '検索履歴' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    for (const [ID, NOTE, N, FLAG] of [
      ['a', 'A', '0', 'N'],
      ['b', 'B', '0', 'N'],
      ['c', 'C', '0', 'N'],
      ['yes', 'A', '0', 'Y'],
    ] as const)
      store.writeApplicationRecord(id, f.edit.id, 'create', {
        definitionRevision: 1,
        values: { ID, NOTE, N, FLAG },
      });
    return id;
  };
  const id = create();
  const defaults = (client = 'alice', parameters?: string, functionId = f.list.id) =>
    store.applicationFieldOptions(id, functionId, client, parameters).filterMetadata
      ?.filterDefaults;
  const search = (
    values: Record<string, string>,
    client = 'alice',
    functionId = f.list.id,
    refresh = randomUUID(),
  ) =>
    store.applicationList(
      id,
      functionId,
      { filters: JSON.stringify(values), refresh, remember: true },
      client,
    );
  return {
    ...f,
    root,
    store,
    id,
    create,
    resolve,
    defaults,
    search,
    setUser: (user: RuntimeUser | undefined) => {
      current = user;
    },
  };
}

test('DB-tagged filter-history control cannot read a local copy or create an autonomous sidecar', () => {
  const f = setup();
  const path = join(f.root, f.id, 'data.sqlite3');
  const db = openDatabase(path);
  const session = newRuntimeSession(db, f.document, 1);
  session.user = { ID: 'alice' };
  bindSession(db, session, f.document);
  try {
    const source = f.table.id + '.NOTE';
    expect(existsSync(path + '.filters')).toBe(false);
    f.history.attributes.DB = 'HistoryDB';
    expect(() => getFilterValueMap(db, f.document, f.list.id)).toThrow(
      /HistoryDB.*Arbitrary_Preferences/,
    );
    expect(() => setFilterValue(db, f.document, f.list.id, source, 'changed')).toThrow(
      /HistoryDB.*Arbitrary_Preferences/,
    );
    expect(existsSync(path + '.filters')).toBe(false);
    delete f.history.attributes.DB;
    db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
      JSON.stringify({ ...f.history, attributes: { ...f.history.attributes, DB: 'OldHistory' } }),
      f.document.id,
      f.history.id,
    );
    expect(() => setFilterValue(db, f.document, f.list.id, source, 'changed')).toThrow(
      /OldHistory.*Arbitrary_Preferences/,
    );
    expect(existsSync(path + '.filters')).toBe(false);
    db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
      JSON.stringify(f.history),
      f.document.id,
      f.history.id,
    );
    setFilterValue(db, f.document, f.list.id, source, 'allowed');
    expect(getFilterValueMap(db, f.document, f.list.id)[source]).toBe('allowed');
    const atLimit = 'x'.repeat(1000);
    setFilterValue(db, f.document, f.list.id, source, atLimit);
    let refusal: unknown;
    try {
      setFilterValue(db, f.document, f.list.id, source, atLimit + 'x');
    } catch (error) {
      refusal = error;
    }
    expect(isTerminalHostError(refusal)).toBe(true);
    expect(getFilterValueMap(db, f.document, f.list.id)[source]).toBe(atLimit);
  } finally {
    db.close();
  }
});

test('owner preferences never adopt equal-ID runtime/imported rows; additive namespaces preserve existing sidecars', () => {
  const f = setup();
  const path = join(f.root, f.id, 'data.sqlite3');
  const db = openDatabase(path);
  const session = newRuntimeSession(db, f.document, 1);
  session.user = { ID: 'same' };
  bindSession(db, session, f.document);
  const source = f.table.id + '.NOTE';
  try {
    db.prepare(
      'INSERT INTO ' +
        quoteIdentifier(physicalTable(db, f.document.id, f.history.id)) +
        ' (IDUSER,IDFUNCTION,IDFILTER,TXVALUE) VALUES (?,?,?,?)',
    ).run('same', f.list.id, source, 'imported');
    expect(getFilterValueMap(db, f.document, f.list.id)[source]).toBe('imported');
    setFilterValue(db, f.document, f.list.id, source, 'runtime');
    // The pre-owner schema is retained, not converted into owner preferences.
    const old = new DatabaseSync(path + '.filters');
    expect(
      old.prepare("SELECT name FROM sqlite_schema WHERE name='owner_filter_values'").get(),
    ).toBeUndefined();
    old.close();
    session.principalRole = 'owner';
    expect(getFilterValueMap(db, f.document, f.list.id)).toEqual({});
    setFilterValue(db, f.document, f.list.id, source, 'owner');
    expect(getFilterValueMap(db, f.document, f.list.id)[source]).toBe('owner');
    session.principalRole = 'runtime';
    expect(getFilterValueMap(db, f.document, f.list.id)[source]).toBe('runtime');
    session.user = { ID: 'owner-first' };
    session.principalRole = 'owner';
    setFilterValue(db, f.document, f.list.id, source, 'other owner');
    session.principalRole = 'runtime';
    expect(getFilterValueMap(db, f.document, f.list.id)).toEqual({});
  } finally {
    db.close();
  }
});

test('owner-first history reads do not create runtime tables, but an unknown schema cannot masquerade as empty history', () => {
  const f = setup();
  const path = join(f.root, f.id, 'data.sqlite3');
  const db = openDatabase(path);
  const session = newRuntimeSession(db, f.document, 1);
  session.user = { ID: 'same' };
  session.principalRole = 'owner';
  bindSession(db, session, f.document);
  try {
    setFilterValue(db, f.document, f.list.id, f.table.id + '.NOTE', 'owner-first');
    session.principalRole = 'runtime';
    expect(getFilterValueMap(db, f.document, f.list.id)).toEqual({});
    const history = new DatabaseSync(path + '.filters', { readOnly: true });
    try {
      expect(
        history.prepare("SELECT name FROM sqlite_schema WHERE name='filter_values'").get(),
      ).toBeUndefined();
    } finally {
      history.close();
    }
    const damaged = new DatabaseSync(path + '.filters');
    try {
      damaged.exec('ALTER TABLE owner_filter_values RENAME TO unknown_preferences');
    } finally {
      damaged.close();
    }
    expect(() => getFilterValueMap(db, f.document, f.list.id)).toThrow('検索履歴の保存形式');
  } finally {
    db.close();
  }
});

test('retained HIDDEN history stays in its server snapshot across searches and rejects forged changes', async () => {
  const f = setup((f) => {
    f.list.filters[0]!.options = 'EQ,HIDDEN';
  });
  const save = (value: string) => {
    const db = openDatabase(join(f.root, f.id, 'data.sqlite3'));
    try {
      const session = newRuntimeSession(db, f.document, 1);
      session.user = { ID: 'alice' };
      bindSession(db, session, f.document);
      setFilterValue(db, f.document, f.list.id, f.table.id + '.NOTE', value);
    } finally {
      db.close();
    }
  };
  save('B');
  const state = await f.store.startExecution(
    f.id,
    f.start.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'alice',
  );
  if (state.pending?.dialog.kind !== 'selection') throw new Error('selection expected');
  const step = state.pending.stepId;
  expect(state.pending.dialog.metadata?.filterDefaults?.['0']).toBe('B');
  save('C'); // Another authenticated tab updates shared history after this invocation initialized.
  const other = new ProjectStore(f.root, f.resolve);
  expect(
    other.applicationFieldOptions(f.id, f.list.id, 'alice-tab').filterMetadata?.filterDefaults?.[
      '0'
    ],
  ).toBe('C');
  const first = f.store.queryExecution(f.id, state.id, step, { refresh: randomUUID() }, 'alice');
  expect(first.filterDefaults?.['0']).toBe('B');
  expect(first.records.map((row) => row.key.ID)).toEqual(['b']);
  const again = f.store.queryExecution(
    f.id,
    state.id,
    step,
    { filters: '{"0":"B"}', refresh: randomUUID() },
    'alice',
  );
  expect(again.records.map((row) => row.key.ID)).toEqual(['b']);
  for (const changed of ['C', ''])
    expect(() =>
      f.store.queryExecution(
        f.id,
        state.id,
        step,
        { filters: JSON.stringify({ 0: changed }), refresh: randomUUID(), remember: true },
        'alice',
      ),
    ).toThrow('変更不可');
  expect(
    f.store.queryExecution(f.id, state.id, step, { refresh: randomUUID() }, 'alice')
      .filterDefaults?.['0'],
  ).toBe('B');
  expect(
    (
      await f.store.replyExecution(
        f.id,
        state.id,
        { stepId: step, cancel: true, values: {} },
        'alice',
      )
    ).status,
  ).toBe('completed');
  expect(f.defaults()?.['0']).toBe('C'); // Rejected requests did not re-save or clear history.
});

test('datetime filters never auto-save or restore, while VARCHAR date expressions survive storage reopen', () => {
  const f = setup((f) => {
    for (const [id, type] of [
      ['D', 'DATE'],
      ['T', 'TIME'],
      ['TS', 'TIMESTAMP'],
      ['TEXT_DATE', 'VARCHAR'],
    ]) {
      f.table.fields.push({ ...newField(id!, id!), type: type! });
      f.list.filters.push({
        source: f.table.id + '.' + id,
        caption: id!,
        options: 'EQ',
        visible: true,
      });
    }
  });
  const oldValues = ['2028-02-29', '10:20:30', '2028-02-29 10:20:30', '2028-02-29'];
  const db = openDatabase(join(f.root, f.id, 'data.sqlite3'));
  const session = newRuntimeSession(db, f.document, 1);
  session.user = { ID: 'alice' };
  bindSession(db, session, f.document);
  try {
    for (const [i, value] of oldValues.entries())
      setFilterValue(db, f.document, f.list.id, f.list.filters[i + 3]!.source, value);
    expect(f.defaults()).toMatchObject({ 3: '', 4: '', 5: '', 6: '2028-02-29' });
    const newValues = ['2029-01-01', '12:30:40', '2029-01-01 12:30:40', '2029-01-01'];
    f.search(Object.fromEntries(newValues.map((value, i) => [String(i + 3), value])));
    const saved = getFilterValueMap(db, f.document, f.list.id);
    for (const [i, value] of oldValues.slice(0, 3).entries())
      expect(saved[f.list.filters[i + 3]!.source]).toBe(value); // Explicit APIs remain available; auto-save cannot overwrite them.
    expect(saved[f.list.filters[6]!.source]).toBe('2029-01-01');
  } finally {
    db.close();
  }
  f.store.endApplicationSession(f.id, 'alice');
  const reopened = new ProjectStore(f.root, f.resolve);
  expect(
    reopened.applicationFieldOptions(f.id, f.list.id, 'alice').filterMetadata?.filterDefaults,
  ).toMatchObject({ 3: '', 4: '', 5: '', 6: '2029-01-01' });
});

test.each(['DATE', 'TIME', 'TIMESTAMP', 'TIME WITH TIME ZONE', 'TIMESTAMP(6)', 'DATETIME'])(
  'native %s basic type is not eligible STRING history',
  (type) => {
    const f = filterHistoryFixture();
    f.table.fields.find((field) => field.id === 'NOTE')!.type = type;
    expect(historyEligible(f.document, f.table, f.list, 0)).toBe(false);
  },
);

test('native precedence, boolean false and zero defaults, literal wrapper and explicit blank', () => {
  const f = setup();
  expect(f.defaults()).toEqual({ '0': '', '1': '0', '2': 'N' });
  f.store.applicationList(
    f.id,
    f.list.id,
    { filters: '{"0":"A"}', refresh: randomUUID() },
    'alice',
  );
  expect(f.defaults()?.['0']).toBe('');
  expect(existsSync(join(f.root, f.id, 'data.sqlite3.filters'))).toBe(false);
  f.search({ '0': 'B' });
  expect(f.defaults()).toEqual({ '0': 'B', '1': '0', '2': 'N' });
  expect(f.defaults('alice', JSON.stringify({ [f.table.id + '.NOTE']: 'A' }))?.['0']).toBe('A');
  // Native restore follows invocation parameters, and restores only when the current value is empty.
  expect(f.defaults('alice', JSON.stringify({ [f.table.id + '.NOTE']: '' }))?.['0']).toBe('B');
  expect(f.defaults('alice', JSON.stringify({ [f.table.id + '.N']: 0 }))?.['1']).toBe('0');
  expect(f.search({ '0': '' }).total).toBe(3);
  expect(f.defaults()?.['0']).toBe('');
  f.list.filters[0]!.options = 'VALUE(VALUE:A)';
  f.store.saveApplication(f.id, 1, f.definition);
  f.store.applyApplication(f.id, 2, f.document.id);
  expect(f.defaults()?.['0']).toBe('A');
  expect(
    f.store.applicationList(f.id, f.list.id, {}, 'alice').records.map((row) => row.key.ID),
  ).toEqual(['a']);
});

test('user attributes resolve documented keys; absent, missing and malformed attributes are diagnosed', () => {
  const f = setup((f) => {
    f.list.filters[0]!.options = 'VALUE(USER_ATTRIBUTE:EmployeeNo)';
  });
  expect(f.defaults()?.['0']).toBe('0');
  expect(
    f.store.applicationFieldOptions(f.id, f.list.id, 'anonymous').filterMetadata?.diagnostic,
  ).toContain('選択・認証');
  f.setUser({ ID: 'alice', Name: '' });
  // A missing attribute is held as a diagnostic, like an absent user, never an empty default.
  const missing = f.store.applicationFieldOptions(f.id, f.list.id, 'alice').filterMetadata;
  expect(missing?.diagnostic).toContain('初期化');
  expect(missing?.filterDefaults).toEqual({});
  expect(() => f.search({})).toThrow('初期化');
  expect(f.search({ '0': 'A' }).total).toBe(1); // missing attribute is not silently an empty predicate
  f.list.filters[0]!.options = 'VALUE(USER_ATTRIBUTE:Name)';
  f.store.saveApplication(f.id, 1, f.definition);
  f.store.applyApplication(f.id, 2, f.document.id);
  expect(f.defaults()?.['0']).toBe('');
  f.list.filters[0]!.options = 'VALUE(USER_ATTRIBUTE:Unknown)';
  f.store.saveApplication(f.id, 2, f.definition);
  f.store.applyApplication(f.id, 3, f.document.id);
  expect(() => f.search({ '0': 'A' })).toThrow('利用者属性の定義');
});

test('shared SQLite preferences survive storage reopen and isolate users, projects, functions; original rows are preserved', () => {
  const f = setup((f) => {
    f.document.functions.push({ ...structuredClone(f.list), id: 'OtherList' });
  });
  const db = openDatabase(join(f.root, f.id, 'data.sqlite3'));
  const control = quoteIdentifier(physicalTable(db, f.document.id, f.history.id));
  db.prepare(
    'INSERT INTO ' + control + ' (IDUSER,IDFUNCTION,IDFILTER,TXVALUE) VALUES (?,?,?,?)',
  ).run('alice', f.list.id, f.table.id + '.NOTE', "O'Reilly");
  db.close();
  expect(f.defaults()?.['0']).toBe("O'Reilly");
  const token = randomUUID();
  f.search({ '0': 'A', '1': '4', '2': 'Y' }, 'alice', f.list.id, token);
  f.search({ '0': 'B' }, 'alice-tab');
  f.search({ '0': 'C' }, 'bob');
  f.search({ '0': 'C' }, 'alice', 'OtherList');
  f.search({ '0': 'A', '1': '4', '2': 'Y' }, 'alice', f.list.id, token); // identical replay cannot overwrite the later preference
  expect(f.defaults()?.['0']).toBe('B');
  expect(f.defaults('bob')?.['0']).toBe('C');
  expect(f.defaults('alice', undefined, 'OtherList')?.['0']).toBe('C');
  expect(f.defaults()?.['1']).toBe('0'); // INTEGER never auto-saved
  expect(f.defaults()?.['2']).toBe('N'); // nonempty false default never auto-saved
  expect(
    f.store.applicationFieldOptions(f.create(), f.list.id, 'alice').filterMetadata
      ?.filterDefaults?.['0'],
  ).toBe('');
  f.store.endApplicationSession(f.id, 'alice');
  const reopened = new ProjectStore(f.root, f.resolve);
  expect(
    reopened.applicationFieldOptions(f.id, f.list.id, 'alice-tab').filterMetadata?.filterDefaults?.[
      '0'
    ],
  ).toBe('B');
  expect(
    reopened.applicationFieldOptions(f.id, f.list.id, 'anonymous').filterMetadata?.filterDefaults?.[
      '0'
    ],
  ).toBe('');
  const check = openDatabase(join(f.root, f.id, 'data.sqlite3'));
  expect(check.prepare('SELECT TXVALUE FROM ' + control).get()!.TXVALUE).toBe("O'Reilly");
  check.close();
});

test('session/locked defaults override saved values and cannot be changed; malformed control definitions fail clearly', () => {
  const f = setup();
  f.search({ '0': 'B' });
  f.document.scripts = [
    {
      id: 'login',
      name: 'login',
      event: 'LoginScript',
      phase: '',
      attributes: {},
      text: "session.setAttribute('Initial','A');",
    },
  ];
  f.list.filters[0]!.options = 'VALUE(SESSION_ATTRIBUTE:Initial),NON_EDITABLE';
  f.store.saveApplication(f.id, 1, f.definition);
  f.store.applyApplication(f.id, 2, f.document.id);
  expect(f.defaults()?.['0']).toBe('A');
  expect(() => f.search({ '0': 'B' })).toThrow('変更不可');
  f.search({ '0': 'A' });
  f.list.filters[0]!.options = 'EQ';
  f.store.saveApplication(f.id, 2, f.definition);
  f.store.applyApplication(f.id, 3, f.document.id);
  expect(f.defaults()?.['0']).toBe('B');
  f.document.attributes.UserFilterValueTable = 'Missing';
  f.store.saveApplication(f.id, 3, f.definition);
  f.store.applyApplication(f.id, 4, f.document.id);
  expect(() => f.defaults()).toThrow('UserFilterValueTable');
});

test('retained initialization is a snapshot; searches save autonomously without dirtying business data; owner/stale requests rejected', async () => {
  const f = setup();
  f.search({ '0': 'B' });
  const input = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
  const state = await f.store.startExecution(f.id, f.start.id, input, 'alice');
  if (state.pending?.dialog.kind !== 'selection') throw new Error('selection expected');
  const step = state.pending.stepId;
  expect(state.pending.dialog.metadata?.filterDefaults?.['0']).toBe('B');
  // A second runtime/storage instance observes shared history, not a browser draft.
  const other = new ProjectStore(f.root, f.resolve);
  other.applicationList(
    f.id,
    f.list.id,
    { filters: '{"0":"C"}', refresh: randomUUID(), remember: true },
    'alice-tab',
  );
  const page = f.store.queryExecution(
    f.id,
    state.id,
    step,
    { refresh: randomUUID(), remember: true },
    'alice',
  );
  expect(page.filterDefaults?.['0']).toBe('B');
  expect(page.records[0]?.key.ID).toBe('b');
  expect(() =>
    f.store.queryExecution(f.id, state.id, step, { filters: '{"0":"A"}' }, 'bob'),
  ).toThrow('見つかりません');
  expect(() => f.store.queryExecution(f.id, state.id, randomUUID(), {}, 'alice')).toThrow('終了');
  f.store.queryExecution(
    f.id,
    state.id,
    step,
    { filters: '{"0":"A"}', refresh: randomUUID(), remember: true },
    'alice',
  );
  f.setUser({ ID: 'different' });
  expect(() => f.store.queryExecution(f.id, state.id, step, {}, 'alice')).toThrow('見つかりません');
  expect(() => f.store.activeApplication(f.id, 'alice')).toThrow('見つかりません');
  expect(() => f.store.startExecution(f.id, f.start.id, input, 'alice')).toThrow('見つかりません');
  f.setUser({ ID: 'alice', Name: 'Changed', EmployeeNo: '0' });
  expect(() => f.store.queryExecution(f.id, state.id, step, {}, 'alice')).toThrow('見つかりません');
  f.setUser({ ID: 'alice', Name: '利用者 alice', EmployeeNo: '0' });
  const done = await f.store.replyExecution(
    f.id,
    state.id,
    { stepId: step, cancel: true, values: {} },
    'alice',
  );
  expect(done.status).toBe('completed');
  expect(f.defaults()?.['0']).toBe('A');
  expect(() =>
    f.store.queryExecution(f.id, state.id, step, { refresh: randomUUID() }, 'alice'),
  ).toThrow();
});

test('explicit instance and Session history APIs use the same autonomous storage; no configured table is a no-op', async () => {
  const f = setup((f) => {
    const script = newFunction('PreferencesApi', f.table, 'XF000');
    script.table = '';
    script.scripts = [
      {
        id: 'api',
        name: 'api',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `
      instance.setUserValueOf('arbitrary.source', 0);
      instance.returnMap.put('value',instance.getUserValueOf('arbitrary.source'));
      session.setFilterValue('${f.list.id}','${f.table.id}.NOTE','B');
      instance.returnMap.put('saved',session.getFilterValueMap('${f.list.id}').get('${f.table.id}.NOTE'));
    `,
      },
    ];
    f.document.functions.push(script);
  });
  const result = await f.store.startExecution(
    f.id,
    'PreferencesApi',
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'alice',
  );
  expect(result).toMatchObject({ status: 'completed', result: { value: '0', saved: 'B' } });
  expect(f.defaults()?.['0']).toBe('B');
  expect(existsSync(join(f.root, f.id, 'data.sqlite3.filters'))).toBe(true);
  delete f.document.attributes.UserFilterValueTable;
  f.store.saveApplication(f.id, 1, f.definition);
  f.store.applyApplication(f.id, 2, f.document.id);
  const noop = await f.store.startExecution(
    f.id,
    'PreferencesApi',
    { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
    'alice',
  );
  expect(noop).toMatchObject({ status: 'completed', result: { value: '', saved: null } });
});

test('imported native options/control configuration use the same canonical defaults and history model', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-import-history-')), () => ({
    ID: 'trusted',
    EmployeeNo: '0',
  }));
  const xml = `<?xml version="1.0"?><System Name="Native" UserFilterValueTable="PREFERENCES">
    <Table ID="LINES" Name="Lines"><Field ID="ID" Name="ID" Type="VARCHAR" Size="30" Nullable="F"/><Field ID="TEXT" Name="Text" Type="VARCHAR" Size="30"/><Key Type="PK" Fields="ID"/></Table>
    <Table ID="PREFERENCES" Name="Preferences">
      <Field ID="IDUSER" Name="User" Type="VARCHAR" Size="100" Nullable="F"/><Field ID="IDFUNCTION" Name="Function" Type="VARCHAR" Size="100" Nullable="F"/><Field ID="IDFILTER" Name="Source" Type="VARCHAR" Size="100" Nullable="F"/><Field ID="TXVALUE" Name="Value" Type="VARCHAR" Size="1000"/><Key Type="PK" Fields="IDUSER;IDFUNCTION;IDFILTER"/>
    </Table>
    <Function ID="PLAIN" Name="Plain" Type="XF100" PrimaryTable="LINES"><Column DataSource="LINES.ID"/><Filter DataSource="LINES.TEXT" FieldOptions="EQ"/></Function>
    <Function ID="USER" Name="User" Type="XF100" PrimaryTable="LINES"><Column DataSource="LINES.ID"/><Filter DataSource="LINES.TEXT" FieldOptions="VALUE(USER_ATTRIBUTE:EmployeeNo)"/></Function>
  </System>`;
  const id = store.importLegacy({
    name: 'native',
    files: [{ name: 'native.xeaf', base64: Buffer.from(xml).toString('base64') }],
  }).id;
  const initial = store.application(id);
  const document = initial.definition.documents[0]!;
  expect(document.attributes.UserFilterValueTable).toBe('PREFERENCES');
  store.saveApplication(id, initial.revision, initial.definition);
  store.applyApplication(id, initial.revision + 1, document.id);
  expect(store.applicationFieldOptions(id, 'USER').filterMetadata?.filterDefaults?.['0']).toBe('0');
  store.applicationList(id, 'PLAIN', {
    filters: '{"0":"native value"}',
    refresh: randomUUID(),
    remember: true,
  });
  expect(store.applicationFieldOptions(id, 'PLAIN').filterMetadata?.filterDefaults?.['0']).toBe(
    'native value',
  );
  const reloaded = store.application(id);
  expect(
    reloaded.definition.documents[0]!.functions.find((fn) => fn.id === 'USER')!.filters[0]!.options,
  ).toBe('VALUE(USER_ATTRIBUTE:EmployeeNo)');
});

test.each(['VARCHAR', 'CHAR'])(
  'real-applied %s snapshot history reads only the trusted user and refuses explicit/automatic writes before sidecar effects',
  (type) => {
    const f = setup((f) => {
      for (const field of f.history.fields) field.type = type;
    });
    const path = join(f.root, f.id, 'data.sqlite3');
    const source = f.table.id + '.NOTE';
    // Leave an autonomous preference from the earlier MAIN assignment. It must
    // neither override remote history nor become a writable fallback.
    const main = openDatabase(path);
    const state = newRuntimeSession(main, f.document, 1);
    state.user = { ID: 'alice' };
    bindSession(main, state, f.document);
    setFilterValue(main, f.document, f.list.id, source, 'stale-main');
    const physical = physicalTable(main, f.document.id, f.history.id);
    main
      .prepare(
        'INSERT INTO ' +
          quoteIdentifier(physical) +
          ' (IDUSER,IDFUNCTION,IDFILTER,TXVALUE) VALUES(?,?,?,?)',
      )
      .run('alice', f.list.id, source, 'main shadow');
    main.close();
    const snapshotSource = join(f.root, 'history.sqlite');
    copySQLiteSnapshotSync(path, snapshotSource);
    const remote = openDatabase(snapshotSource);
    remote
      .prepare('UPDATE ' + quoteIdentifier(physical) + ' SET TXVALUE=?')
      .run(type === 'CHAR' ? 'snapshot'.padEnd(100) : 'snapshot');
    remote
      .prepare(
        'INSERT INTO ' +
          quoteIdentifier(physical) +
          ' (IDUSER,IDFUNCTION,IDFILTER,TXVALUE) VALUES(?,?,?,?)',
      )
      .run('bob', f.list.id, source, type === 'CHAR' ? 'other-user'.padEnd(100) : 'other-user');
    if (type === 'CHAR') {
      // Storage padding is not a different authenticated identity or preference key.
      for (const user of ['alice', 'bob'])
        remote
          .prepare(
            'UPDATE ' +
              quoteIdentifier(physical) +
              ' SET IDUSER=?,IDFUNCTION=?,IDFILTER=? WHERE IDUSER=?',
          )
          .run(user.padEnd(100), f.list.id.padEnd(100), source.padEnd(100), user);
    }
    remote.close();
    f.document.editorSystem!.subDBs = [{ id: 'HISTORY', attributes: { ID: 'HISTORY' } }];
    f.history.attributes = { DB: 'HISTORY', ModuleID: physical };
    f.store.saveApplication(f.id, 1, f.definition);
    const binding = f.store.bindSubDb(f.id, 'HISTORY', snapshotSource, f.document.id);
    f.store.applyApplication(f.id, 2, f.document.id, { confirmDestructive: true });
    const snapshot = join(f.root, f.id, subDbPath(binding));
    const before = readFileSync(snapshot),
      sidecar = readFileSync(path + '.filters');
    expect(f.defaults()).toMatchObject({ '0': 'snapshot' });
    expect(f.defaults('bob')).toMatchObject({ '0': 'other-user' });
    expect(f.defaults('anonymous')).toMatchObject({ '0': '' });
    expect(() => f.search({ '0': 'C' })).toThrow(/UserFilterValueTable.*HISTORY/);
    const db = openDatabase(path);
    const session = newRuntimeSession(db, f.document, 2);
    session.user = { ID: 'alice' };
    bindSession(db, session, f.document);
    try {
      expect(() => setFilterValue(db, f.document, f.list.id, source, 'denied')).toThrow(/HISTORY/);
      session.user = undefined;
      expect(getFilterValueMap(db, f.document, f.list.id)).toEqual({});
      expect(() => setFilterValue(db, f.document, f.list.id, source, 'ignored')).not.toThrow();
      expect(db.prepare('SELECT TXVALUE FROM ' + quoteIdentifier(physical)).get()?.TXVALUE).toBe(
        'main shadow',
      );
    } finally {
      db.close();
    }
    expect(readFileSync(snapshot)).toEqual(before);
    expect(readFileSync(path + '.filters')).toEqual(sidecar);
  },
);
