import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { ProjectStore } from './index';
import { physicalTable } from './application-store';
import { getNextNumber } from './application-numbering';
import { openDatabase } from './sqlite';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { portableReportAssetsFixture } from '../../../tests/fixtures/portable-report-assets';
import { mutateBackupSqlite as mutate } from '../../../tests/fixtures/project-backup-tamper';
import { dataFixture, definitionInput, encodeData } from '../../../tests/fixtures/legacy/data';

const root = () => mkdtempSync(join(tmpdir(), 'xtea-backup-review-'));
function numbered() {
  const store = new ProjectStore(root()),
    f = numberingFixture('ReviewNumbers');
  const id = store.create({ name: 'Numbered source' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const file = join(store.root, id, 'data.sqlite3'),
    db = openDatabase(file);
  try {
    db.prepare(
      'INSERT INTO "' +
        physicalTable(db, f.document.id, f.numbers.id) +
        "\"(IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES(?,9,3,'P','F')",
    ).run('PLAIN'.padEnd(16));
    expect(getNextNumber(db, f.document, 'PLAIN')).toBe('P009');
  } finally {
    db.close();
  }
  return { store, id, f, file, bundle: store.exportBackup(id) };
}
function rejectUnchanged(bytes: Buffer, message?: string) {
  const target = new ProjectStore(root()),
    existing = target.create({ name: 'Existing project' });
  const file = join(target.root, existing.id, 'data.sqlite3'),
    before = readFileSync(file);
  let extracted = false;
  const prepare = DatabaseSync.prototype.prepare;
  const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
    this: DatabaseSync,
    sql: string,
  ) {
    if (this.location()?.includes('.project-restores')) extracted = true;
    return prepare.call(this, sql);
  });
  try {
    expect(() => target.previewBackup(bytes)).toThrowError(
      expect.objectContaining({
        status: 422,
        ...(message ? { message: expect.stringContaining(message) } : {}),
      }),
    );
  } finally {
    spy.mockRestore();
  }
  expect(extracted).toBe(true);
  expect(target.list().projects).toEqual([existing]);
  expect(readFileSync(file)).toEqual(before);
  expect(readdirSync(join(target.root, '.project-restores'))).toEqual([]);
}
test.each(['\u3000', '\u00a0'])(
  'RV01 backup accepts distinct Unicode numbering keys (%j) and rejects a Unicode-stripped v2 journal key',
  (suffix) => {
    const { store, id, f, file } = numbered();
    const db = openDatabase(file);
    try {
      const insert = db.prepare(
        'INSERT INTO "' +
          physicalTable(db, f.document.id, f.numbers.id) +
          "\" (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,1,3,?,'F')",
      );
      insert.run('K'.padEnd(16), 'B');
      insert.run(('K' + suffix).padEnd(16), 'U');
      expect(getNextNumber(db, f.document, 'K')).toBe('B001');
      expect(getNextNumber(db, f.document, 'K' + suffix)).toBe('U001');
    } finally {
      db.close();
    }
    const bundle = store.exportBackup(id);
    const target = new ProjectStore(root());
    const restored = target.confirmRestore(
      target.previewBackup(Buffer.from(JSON.stringify(bundle))).id,
    );
    const recovered = openDatabase(join(target.root, restored.id, 'data.sqlite3'));
    try {
      expect(getNextNumber(recovered, f.document, 'K')).toBe('B002');
      expect(getNextNumber(recovered, f.document, 'K' + suffix)).toBe('U002');
    } finally {
      recovered.close();
    }
    // Current reservations declare keyVersion=2. The exact old unversioned
    // trimEnd encoding is upgrade input, not tamper (numbering-key-upgrade.test.ts).
    rejectUnchanged(
      mutate(
        bundle,
        'data.sqlite3.numbers',
        `UPDATE events SET target=json_set(target,'$.recordKey','["K"]') WHERE sequence=3`,
      ),
    );
  },
);

test('RV-I04-R1-01 rejects both active/binding connection mismatches before publication', () => {
  const { bundle, f, store, id } = numbered();
  const path = '$.documents[0].tables[1].attributes.DB';
  const activeOnly = `UPDATE xtea_definition_versions SET definition=json_set(definition,'${path}','REMOTE') WHERE revision=(SELECT active FROM xtea_application)`;
  const bindingOnly = `UPDATE xtea_table_bindings SET definition=json_set(definition,'$.attributes.DB','REMOTE') WHERE table_id='${f.rows.id}'`;
  for (const sql of [
    activeOnly,
    bindingOnly,
    activeOnly + ';' + bindingOnly.replace("'REMOTE'", "'OTHER'"),
  ])
    rejectUnchanged(mutate(bundle, 'data.sqlite3', sql), '有効版とbindingの定義が一致しません');
  // Absent and empty both mean main; a matching nonempty DB is valid restore
  // metadata and the existing runtime guard must still refuse its local copy.
  const target = new ProjectStore(root());
  for (const sql of [activeOnly.replace("'REMOTE'", "''"), activeOnly + ';' + bindingOnly]) {
    const restored = target.confirmRestore(
      target.previewBackup(mutate(bundle, 'data.sqlite3', sql)).id,
    );
    const db = openDatabase(join(target.root, restored.id, 'data.sqlite3'));
    try {
      if (sql.includes("'REMOTE'"))
        expect(() => physicalTable(db, f.document.id, f.rows.id)).toThrow(/REMOTE/);
      else expect(physicalTable(db, f.document.id, f.rows.id)).toBeTruthy();
    } finally {
      db.close();
    }
  }
  // A later un-applied draft may choose a different target; only active-vs-binding must match.
  f.rows.attributes.DB = 'DraftOnly';
  store.saveApplication(id, 1, f.definition);
  const draft = target.confirmRestore(
    target.previewBackup(Buffer.from(JSON.stringify(store.exportBackup(id)))).id,
  );
  const state = target.application(draft.id);
  expect(state.activeRevision).toBe(1);
  expect(state.definition.documents[0]!.tables[1]!.attributes.DB).toBe('DraftOnly');
});

test('RV-O03-01 rejects a rehashed hostile BEFORE INSERT journal trigger after extraction', () => {
  const { bundle } = numbered();
  rejectUnchanged(
    mutate(
      bundle,
      'data.sqlite3.numbers',
      `CREATE TRIGGER ignore_reservation BEFORE INSERT ON events BEGIN SELECT RAISE(IGNORE); END;`,
    ),
  );
});
test('RV-O03-01 rejects an applied non-numbered DB with its binding table removed after extraction', () => {
  const store = new ProjectStore(root()),
    f = portableReportAssetsFixture();
  const id = store.create({ name: 'Applied source' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  rejectUnchanged(mutate(store.exportBackup(id), 'data.sqlite3', 'DROP TABLE xtea_table_bindings'));
});

test.each(['double', 'bracket', 'backtick'])(
  'RV-O03-01 accepts supported %s identifier/type quoting and comments, preserving successive reservations',
  (style) => {
    const { bundle, f } = numbered();
    const q = (name: string) =>
      style === 'double'
        ? '"' + name + '"'
        : style === 'bracket'
          ? '[' + name + ']'
          : '`' + name + '`';
    const compatible = mutate(
      bundle,
      'data.sqlite3.numbers',
      `ALTER TABLE events RENAME TO saved;
    CREATE TABLE ${q('events')} (${q('sequence')} ${q('integer')} PRIMARY /* actual keyword */ KEY, ${q('id')} ${q('text')} NOT NULL UNIQUE, ${q('target')} text NOT NULL, ${q('before_state')} text NOT NULL, ${q('after_state')} text NOT NULL, ${q('occurred_at')} text NOT NULL);
    INSERT INTO events SELECT * FROM saved; DROP TABLE saved;`,
    );
    const target = new ProjectStore(root()),
      restored = target.confirmRestore(target.previewBackup(compatible).id);
    const db = openDatabase(join(target.root, restored.id, 'data.sqlite3'));
    try {
      expect(getNextNumber(db, f.document, 'PLAIN')).toBe('P010');
      expect(getNextNumber(db, f.document, 'PLAIN')).toBe('P011');
      expect(db.prepare('SELECT sequence FROM xtea_numbering_checkpoint').get()!.sequence).toBe(3);
    } finally {
      db.close();
    }
  },
);

test('RV-O03-01 rejects quoted PRIMARY KEY type words instead of a real INTEGER rowid alias', () => {
  const { bundle } = numbered();
  rejectUnchanged(
    mutate(
      bundle,
      'data.sqlite3.numbers',
      `ALTER TABLE events RENAME TO saved;
      CREATE TABLE events (sequence INTEGER "PRIMARY" "KEY", id TEXT NOT NULL UNIQUE, target TEXT NOT NULL, before_state TEXT NOT NULL, after_state TEXT NOT NULL, occurred_at TEXT NOT NULL);
      INSERT INTO events SELECT * FROM saved; DROP TABLE saved;`,
    ),
  );
});

function imported() {
  const store = new ProjectStore(root()),
    id = store.importLegacy(definitionInput).id,
    data = dataFixture();
  data.tables[2]!.columns.push(
    { name: 'LARGE_NUMBER', type: 'BIGINT', size: 19, scale: 0, nullable: false },
    { name: 'AMOUNT', type: 'DECIMAL', size: 31, scale: 4, nullable: false },
    { name: 'PAYLOAD', type: 'VARCHAR FOR BIT DATA', size: 100, scale: 0, nullable: false },
    { name: 'CHANGED_AT', type: 'TIMESTAMP', size: 29, scale: 9, nullable: false },
  );
  data.tables[2]!.rows[0]!.push(
    '9223372036854775807',
    '12345678901234567890123456.7800',
    'AAEC//4=',
    '2024-02-29 12:34:56.123456789',
  );
  const { report } = store.importLegacyData(id, encodeData(data));
  return { store, id, data, report, bundle: store.exportBackup(id) };
}
test.each([
  ['report', "UPDATE legacy_data_import SET report='{'"],
  ['original', "UPDATE legacy_data_import SET original=X'7b'"],
])('RV-O03-02 rejects corrupt imported management %s JSON after extraction', (_name, sql) => {
  rejectUnchanged(mutate(imported().bundle, 'data.sqlite3', sql));
});

const legacyAttacks: [string, string][] = [
  ['missing singleton', 'DELETE FROM legacy_data_import'],
  ['null report', "UPDATE legacy_data_import SET report='null'"],
  ['array report', "UPDATE legacy_data_import SET report='[]'"],
  [
    'unknown report field',
    "UPDATE legacy_data_import SET report=json_set(report,'$.unexpected',1)",
  ],
  [
    'import timestamp',
    "UPDATE legacy_data_import SET report=json_set(report,'$.importedAt','yesterday')",
  ],
  [
    'verified flag',
    "UPDATE legacy_data_import SET report=json_set(report,'$.verified',json('false'))",
  ],
  [
    'source relationship',
    "UPDATE legacy_data_import SET report=json_set(report,'$.source.schema','OTHER')",
  ],
  [
    'file hash',
    "UPDATE legacy_data_import SET report=json_set(report,'$.fileSha256','" + '0'.repeat(64) + "')",
  ],
  ['missing table', "UPDATE legacy_data_import SET report=json_remove(report,'$.tables[0]')"],
  [
    'duplicate table',
    "UPDATE legacy_data_import SET report=json_set(report,'$.tables[1]',json_extract(report,'$.tables[0]'))",
  ],
  [
    'columns',
    "UPDATE legacy_data_import SET report=json_set(report,'$.tables[0].columns[0].type','INTEGER')",
  ],
  [
    'keys',
    "UPDATE legacy_data_import SET report=json_set(report,'$.tables[0].primaryKey[0]','MISSING')",
  ],
  [
    'import-time row count',
    "UPDATE legacy_data_import SET report=json_set(report,'$.tables[0].rowCount',3)",
  ],
  [
    'content hash',
    "UPDATE legacy_data_import SET report=json_set(report,'$.tables[0].contentSha256','" +
      '0'.repeat(64) +
      "')",
  ],
  [
    'extra columns',
    "UPDATE legacy_data_import SET report=json_set(report,'$.tables[0].extraColumns',json('[]'))",
  ],
  [
    'virtual fields',
    "UPDATE legacy_data_import SET report=json_set(report,'$.tables[3].virtualFields',json('[]'))",
  ],
  [
    'references',
    "UPDATE legacy_data_import SET report=json_set(report,'$.references[0].missing',1)",
  ],
  ['empty original', "UPDATE legacy_data_import SET original=X''"],
  ['invalid UTF-8', "UPDATE legacy_data_import SET original=X'ff'"],
  [
    'unsupported original format',
    "UPDATE legacy_data_import SET original=CAST(json_set(CAST(original AS TEXT),'$.version',99) AS BLOB)",
  ],
  [
    'valid but substituted original',
    "UPDATE legacy_data_import SET original=CAST(json_set(CAST(original AS TEXT),'$.tables[0].rows[0][4]','different') AS BLOB)",
  ],
  [
    'invalid original value',
    "UPDATE legacy_data_import SET original=CAST(json_set(CAST(original AS TEXT),'$.tables[2].rows[0][2]','2025-02-29') AS BLOB)",
  ],
  [
    'duplicate original primary key',
    "UPDATE legacy_data_import SET original=CAST(json_set(CAST(original AS TEXT),'$.tables[0].rows[1]',json_extract(CAST(original AS TEXT),'$.tables[0].rows[0]')) AS BLOB)",
  ],
];
test.each(legacyAttacks)(
  'RV-O03-02 rejects imported %s after extraction without changing projects',
  (_name, sql) => {
    rejectUnchanged(mutate(imported().bundle, 'data.sqlite3', sql));
  },
);

test('RV-O03-02 preserves a supported generic-format import with original whitespace and reported orphan references', () => {
  const store = new ProjectStore(root()),
    id = store.importLegacy(definitionInput).id;
  const data = dataFixture();
  data.format = 'xtea-data';
  data.tables[0]!.rows[0]![2] = '99999';
  const original = Buffer.from(JSON.stringify(data, null, 2) + '\n');
  const { report } = store.importLegacyData(id, { base64: original.toString('base64') });
  expect(report.references.some((r) => r.missing === 1)).toBe(true);
  const target = new ProjectStore(root());
  const restored = target.confirmRestore(
    target.previewBackup(Buffer.from(JSON.stringify(store.exportBackup(id)))).id,
  );
  expect(new ProjectStore(target.root).legacyDataReport(restored.id)).toEqual(report);
  expect(target.legacyDataOriginal(restored.id)).toEqual(original);
});

test.each(['unapplied', 'edited', 'migrated'])(
  'RV-O03-02 actual business import %s roundtrips original/report and current typed rows across another root/restart',
  (form) => {
    const { store, id, data, report } = imported();
    const initial = store.application(id);
    const document = initial.definition.documents[0]!;
    if (form !== 'unapplied') {
      store.saveApplication(id, 0, initial.definition);
      store.applyApplication(id, 1, document.id);
      store.writeApplicationRecord(id, 'AF012', 'create', {
        definitionRevision: 1,
        values: {
          CDBUMON: 'OPS',
          TXBUMON: 'Edited after import',
          NRKANRISYA: '00001',
          TXTEKIYO: null,
        },
      });
    }
    if (form === 'migrated') {
      // A valid supported schema evolution removes a column from current rows;
      // retained report/original still describe the historical import faithfully.
      const draft = store.application(id);
      const table = draft.definition.documents[0]!.tables.find((t) => t.id === 'AT010')!;
      table.fields = table.fields.filter((f) => f.id !== 'TXTEKIYO');
      for (const fn of draft.definition.documents[0]!.functions)
        fn.fields = fn.fields.filter((f) => f.source !== 'AT010.TXTEKIYO');
      store.saveApplication(id, 1, draft.definition);
      store.applyApplication(id, 2, document.id, { confirmDestructive: true });
    }
    const original = store.legacyDataOriginal(id),
      state = store.application(id),
      summary = store.legacyDataSummary(id),
      bundle = store.exportBackup(id),
      target = new ProjectStore(root());
    const restored = target.confirmRestore(
      target.previewBackup(Buffer.from(JSON.stringify(bundle))).id,
    );
    const reopened = new ProjectStore(target.root);
    expect(restored.id).not.toBe(id);
    expect(reopened.application(restored.id)).toEqual(state);
    expect(reopened.legacyDataReport(restored.id)).toEqual(report);
    expect(reopened.legacyDataOriginal(restored.id)).toEqual(original);
    expect(reopened.legacyDataSummary(restored.id)).toEqual(summary);
    const roundtrip = reopened.exportBackup(restored.id);
    expect(roundtrip.files.filter((f) => f.path !== 'project.json')).toEqual(
      bundle.files.filter((f) => f.path !== 'project.json'),
    );
    expect(reopened.importLegacyData(restored.id, encodeData(data))).toEqual({
      report,
      unchanged: true,
    });
    expect(
      reopened
        .planApplication(restored.id, document.id)
        .changes.every((change) => change.errors.length === 0),
    ).toBe(true);
    if (form === 'unapplied') {
      for (const table of data.tables)
        expect(reopened.legacyDataPage(restored.id, table.name).rows).toEqual(table.rows);
      reopened.saveApplication(restored.id, 0, state.definition);
      reopened.applyApplication(restored.id, 1, document.id);
    } else {
      expect(summary.currentCounts!.AT010).toBe(3);
      expect(report.tables[0]!.rowCount).toBe(2);
      expect(
        reopened.applicationList(restored.id, 'AF010', { search: 'Edited after import' }).total,
      ).toBe(1);
    }
    expect(store.legacyDataOriginal(id)).toEqual(original);
    expect(store.application(id)).toEqual(state);
    expect(readdirSync(join(target.root, '.project-restores'))).toEqual([]);
  },
);

const journalAttacks: [string, string][] = [
  [
    'quoted NOT NULL type words',
    'ALTER TABLE identity RENAME TO saved; CREATE TABLE identity(id TEXT PRIMARY KEY,version INTEGER "NOT" "NULL"); INSERT INTO identity SELECT * FROM saved; DROP TABLE saved',
  ],
  [
    'identity trigger',
    "CREATE TRIGGER switch_identity AFTER INSERT ON events BEGIN UPDATE identity SET id='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'; END",
  ],
  [
    'view masquerading as events',
    'ALTER TABLE events RENAME TO saved; CREATE VIEW events AS SELECT * FROM saved',
  ],
  [
    'missing primary/unique constraints',
    'CREATE TABLE altered AS SELECT * FROM events; DROP TABLE events; ALTER TABLE altered RENAME TO events',
  ],
  [
    'constraint collations',
    'ALTER TABLE identity RENAME TO saved; CREATE TABLE identity(id TEXT PRIMARY KEY COLLATE NOCASE,version INTEGER NOT NULL); INSERT INTO identity SELECT * FROM saved; DROP TABLE saved',
  ],
  ['extra index', 'CREATE INDEX by_target ON events(target)'],
  ['extra table', 'CREATE TABLE hidden(value TEXT)'],
  ['negative sequence', 'UPDATE events SET sequence=-1'],
  ['invalid event identity', "UPDATE events SET id='not-a-uuid'"],
  ['invalid identity', "UPDATE identity SET id='not-a-uuid'"],
  ['invalid target JSON shape', "UPDATE events SET target=json_set(target,'$.unexpected','value')"],
  ['invalid target record key', "UPDATE events SET target=json_set(target,'$.recordKey','{}')"],
  [
    'invalid counter transition',
    "UPDATE events SET after_state=json_set(after_state,'$.UPDCOUNTER','0')",
  ],
  [
    'invalid prefix transition',
    "UPDATE events SET after_state=json_set(after_state,'$.TXPREFIX','OTHER')",
  ],
  [
    'invalid number state',
    "UPDATE events SET after_state=json_set(after_state,'$.NRNUMDIGIT','-1')",
  ],
];
test.each(journalAttacks)(
  'RV-O03-01 rejects journal %s, not only one trigger spelling',
  (_name, sql) => {
    rejectUnchanged(mutate(numbered().bundle, 'data.sqlite3.numbers', sql));
  },
);
const mainAttacks: [string, string][] = [
  ['missing runtime family member', 'DROP TABLE xtea_app_versions'],
  [
    'quoted NOT NULL type words',
    'ALTER TABLE xtea_numbering_checkpoint RENAME TO saved; CREATE TABLE xtea_numbering_checkpoint(journal TEXT PRIMARY KEY,sequence INTEGER "NOT" "NULL"); INSERT INTO xtea_numbering_checkpoint SELECT * FROM saved; DROP TABLE saved',
  ],
  ['missing binding row', "DELETE FROM xtea_table_bindings WHERE table_id='ReviewNumbers_Rows'"],
  [
    'missing physical table',
    "UPDATE xtea_table_bindings SET physical='missing' WHERE table_id='ReviewNumbers_Rows'",
  ],
  [
    'managed physical target',
    "UPDATE xtea_table_bindings SET physical='xtea_app_history' WHERE table_id='ReviewNumbers_Rows'",
  ],
  [
    'binding definition identity',
    "UPDATE xtea_table_bindings SET definition=json_set(definition,'$.id','wrong') WHERE table_id='ReviewNumbers_Rows'",
  ],
  [
    'active/binding shape disagreement',
    "UPDATE xtea_table_bindings SET definition=json_set(definition,'$.fields[1].size',99) WHERE table_id='ReviewNumbers_Rows'",
  ],
  ['physical missing column', `ALTER TABLE app_review_placeholder RENAME COLUMN LABEL TO lost`],
  [
    'physical view substitution',
    `DROP TABLE app_review_placeholder; CREATE VIEW app_review_placeholder AS SELECT 'x' AS ID,'label' AS LABEL,0 AS UPDCOUNTER`,
  ],
  ['missing physical unique key', 'DROP INDEX index_review_placeholder'],
  [
    'managed trigger',
    'CREATE TRIGGER suppress_history BEFORE INSERT ON xtea_app_history BEGIN SELECT RAISE(IGNORE); END',
  ],
  [
    'management CHECK/default semantics',
    'ALTER TABLE xtea_application RENAME TO saved; CREATE TABLE xtea_application(id INTEGER PRIMARY KEY,draft INTEGER NOT NULL,active INTEGER,document TEXT) STRICT; INSERT INTO xtea_application SELECT * FROM saved; DROP TABLE saved',
  ],
  ['missing asset family member', 'DROP TABLE xtea_assets'],
  ['invalid asset revision', 'UPDATE xtea_asset_state SET revision=-1'],
  ['invalid checkpoint', 'UPDATE xtea_numbering_checkpoint SET sequence=-1'],
  [
    'invalid version key',
    "INSERT INTO xtea_app_versions VALUES('ReviewNumbers','ReviewNumbers_Rows','{}','token')",
  ],
  ['invalid history JSON', "UPDATE xtea_app_history SET before_json='[]'"],
];
test.each(mainAttacks)('RV-O03-01 rejects main metadata %s after extraction', (_name, sql) => {
  const { bundle, store, id } = numbered();
  if (sql.includes('app_review_placeholder')) {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      sql = sql.replaceAll(
        'app_review_placeholder',
        '"' + physicalTable(db, 'ReviewNumbers', 'ReviewNumbers_Rows') + '"',
      );
    } finally {
      db.close();
    }
  }
  if (sql.includes('index_review_placeholder')) {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const index = db
        .prepare(
          'PRAGMA index_list("' + physicalTable(db, 'ReviewNumbers', 'ReviewNumbers_Rows') + '")',
        )
        .all()
        .find((i) => i.unique === 1 && i.origin === 'c')!;
      sql = sql.replace('index_review_placeholder', '"' + String(index.name) + '"');
    } finally {
      db.close();
    }
  }
  rejectUnchanged(mutate(bundle, 'data.sqlite3', sql));
});

test('RV-O03-01 preserves legitimate business triggers and their effects across restart and two successive reservations', () => {
  const { store, id, f, file } = numbered(),
    db = openDatabase(file);
  try {
    const table = physicalTable(db, f.document.id, f.numbers.id);
    db.exec(
      'CREATE TABLE business_audit(value INTEGER); CREATE TRIGGER ignore_reservation AFTER UPDATE ON "' +
        table +
        '" BEGIN INSERT INTO business_audit VALUES(new.NRCURRENT); END; CREATE VIEW business_audit_view AS SELECT * FROM business_audit',
    );
  } finally {
    db.close();
  }
  const target = new ProjectStore(root()),
    restored = target.confirmRestore(
      target.previewBackup(Buffer.from(JSON.stringify(store.exportBackup(id)))).id,
    );
  new ProjectStore(target.root).application(restored.id);
  const reader = openDatabase(join(target.root, restored.id, 'data.sqlite3'));
  try {
    expect(getNextNumber(reader, f.document, 'PLAIN')).toBe('P010');
    expect(getNextNumber(reader, f.document, 'PLAIN')).toBe('P011');
    expect(reader.prepare('SELECT * FROM business_audit_view').all()).toEqual([
      { value: 11 },
      { value: 12 },
    ]);
    expect(reader.prepare('SELECT sequence FROM xtea_numbering_checkpoint').get()!.sequence).toBe(
      3,
    );
  } finally {
    reader.close();
  }
  const journal = new DatabaseSync(join(target.root, restored.id, 'data.sqlite3.numbers'), {
    readOnly: true,
  });
  try {
    expect(journal.prepare('SELECT COUNT(*) AS n FROM events').get()!.n).toBe(3);
  } finally {
    journal.close();
  }
});
