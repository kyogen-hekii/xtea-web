import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { newDocument, newField, newTable, type ModelDocument } from '@xtea/model';
import { runtimeLoginAllowed } from './runtime-login-policy';

function fixture() {
  const db = new DatabaseSync(':memory:');
  const doc = newDocument('runtime', 'R', 'Login policy');
  const make = (id: string, fields: string[]) => {
    const table = newTable(id, id);
    table.fields = fields.map((field) => newField(field, field));
    doc.tables.push(table);
    return table;
  };
  const users = make('IdentityTable', [
    'IDUSER',
    'TXPASSWORD',
    'DTVALID',
    'DTEXPIRE',
    'TXNAME',
    'NREMPLOYEE',
    'TXEMAIL',
    'TXMENUS',
  ]);
  users.fields.find((field) => field.id === 'IDUSER')!.size = 5;
  const categories = make('CategoryTable', ['IDUSERKUBUN']);
  const variants = make('SettingsTable', ['IDVARIANT', 'TXVALUE']);
  doc.attributes.UserTable = users.id;
  doc.attributes.UserVariantsTable = categories.id;
  doc.attributes.VariantsTable = variants.id;
  db.exec(
    'CREATE TABLE xtea_table_bindings (document TEXT, table_id TEXT, physical TEXT, definition TEXT)',
  );
  for (const table of doc.tables) {
    const physical = 'mapped_' + table.id;
    db.prepare('INSERT INTO xtea_table_bindings VALUES (?,?,?,?)').run(
      doc.id,
      table.id,
      physical,
      JSON.stringify(table),
    );
    db.exec(
      `CREATE TABLE "${physical}" (${table.fields.map((field) => `"${field.id}" TEXT`).join(',')})`,
    );
  }
  return { db, doc, users, categories, variants };
}

test('unconfigured controls defer to account validity; every partial or malformed declaration denies', () => {
  const f = fixture();
  try {
    const blank = structuredClone(f.doc);
    delete blank.attributes.UserTable;
    delete blank.attributes.UserVariantsTable;
    delete blank.attributes.VariantsTable;
    expect(runtimeLoginAllowed(f.db, blank, 'user-without-inferred-length')).toBe(true);
    for (const key of ['UserTable', 'UserVariantsTable', 'VariantsTable']) {
      const partial = structuredClone(blank);
      partial.attributes[key] = f.doc.attributes[key]!;
      expect(runtimeLoginAllowed(f.db, partial, 'alice'), key).toBe(false);
      const missing = structuredClone(f.doc);
      missing.attributes[key] = 'Missing';
      expect(runtimeLoginAllowed(f.db, missing, 'alice'), key).toBe(false);
      const whitespace = structuredClone(f.doc);
      whitespace.attributes[key] = ' ';
      expect(runtimeLoginAllowed(f.db, whitespace, 'alice'), key).toBe(false);
    }
    const malformed = structuredClone(f.doc);
    malformed.tables.find((table) => table.id === f.users.id)!.fields = [];
    expect(runtimeLoginAllowed(f.db, malformed, 'alice')).toBe(false);
    const badType = structuredClone(f.doc);
    badType.tables
      .find((table) => table.id === f.variants.id)!
      .fields.find((field) => field.id === 'TXVALUE')!.type = 'INTEGER';
    expect(runtimeLoginAllowed(f.db, badType, 'alice')).toBe(false);
    const external = structuredClone(f.doc);
    external.tables.find((table) => table.id === f.variants.id)!.attributes.DB = 'external';
    expect(runtimeLoginAllowed(f.db, external, 'alice')).toBe(false);
    f.db.exec('DROP TABLE "mapped_IdentityTable"');
    expect(runtimeLoginAllowed(f.db, f.doc, 'alice')).toBe(false);
  } finally {
    f.db.close();
  }
});

test('login remains fail-closed for DB-tagged active or stored control bindings despite permissive local shadows', () => {
  const { db, doc, variants } = fixture();
  try {
    db.prepare('INSERT INTO "mapped_CategoryTable" VALUES (?)').run('KBCALENDAR');
    db.prepare('INSERT INTO "mapped_SettingsTable" VALUES (?,?)').run('LOGIN_PERMITTED', 'T');
    const before = db.prepare('SELECT * FROM "mapped_SettingsTable"').all();
    expect(runtimeLoginAllowed(db, doc, 'alice')).toBe(true);
    variants.attributes.DB = 'READ';
    expect(runtimeLoginAllowed(db, doc, 'alice')).toBe(false);
    delete variants.attributes.DB;
    const stored = { ...variants, attributes: { ...variants.attributes, DB: 'LEGACY' } };
    db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
      JSON.stringify(stored),
      doc.id,
      variants.id,
    );
    expect(runtimeLoginAllowed(db, doc, 'alice')).toBe(false);
    expect(db.prepare('SELECT * FROM "mapped_SettingsTable"').all()).toEqual(before);
  } finally {
    db.close();
  }
});

test('control identifiers are exact for VARCHAR but tolerate only CHAR space padding', () => {
  const { db, doc, categories, variants } = fixture();
  try {
    const allowed = () => runtimeLoginAllowed(db, doc, 'alice');
    db.prepare('INSERT INTO "mapped_CategoryTable" VALUES (?)').run('KBCALENDAR ');
    db.prepare('INSERT INTO "mapped_SettingsTable" VALUES (?,?)').run('LOGIN_PERMITTED', 'T');
    const variantId = variants.fields.find((field) => field.id === 'IDVARIANT')!;
    for (const type of ['VARCHAR', 'TEXT', 'LONG VARCHAR', 'CLOB', 'STRING']) {
      categories.fields[0]!.type = variantId.type = type;
      expect(allowed(), type + ' category').toBe(false);
    }
    db.prepare('UPDATE "mapped_CategoryTable" SET IDUSERKUBUN=?').run('KBCALENDAR');
    db.prepare('UPDATE "mapped_SettingsTable" SET IDVARIANT=?').run('LOGIN_PERMITTED ');
    for (const type of ['VARCHAR', 'TEXT', 'LONG VARCHAR', 'CLOB', 'STRING']) {
      categories.fields[0]!.type = variantId.type = type;
      expect(allowed(), type + ' variant').toBe(false);
    }
    categories.fields[0]!.type = variantId.type = 'VARCHAR';
    db.prepare('INSERT INTO "mapped_SettingsTable" VALUES (?,?)').run('LOGIN_PERMITTED', 'F');
    expect(allowed()).toBe(false); // The padded VARCHAR T must not override the exact F.
    db.prepare('UPDATE "mapped_SettingsTable" SET TXVALUE=? WHERE IDVARIANT=?').run(
      'T',
      'LOGIN_PERMITTED',
    );
    expect(allowed()).toBe(true);
    db.exec('DELETE FROM "mapped_SettingsTable"');
    categories.fields[0]!.type = 'CHAR';
    variantId.type = 'CHAR';
    db.prepare('UPDATE "mapped_CategoryTable" SET IDUSERKUBUN=?').run('KBCALENDAR'.padEnd(20));
    db.prepare('INSERT INTO "mapped_SettingsTable" VALUES (?,?)').run(
      'LOGIN_PERMITTED'.padEnd(20),
      'T',
    );
    expect(allowed()).toBe(true);
    db.prepare('UPDATE "mapped_CategoryTable" SET IDUSERKUBUN=?').run('KBCALENDAR\t');
    expect(allowed()).toBe(false); // Tabs and non-ASCII spaces are not CHAR padding.
    db.prepare('UPDATE "mapped_CategoryTable" SET IDUSERKUBUN=?').run('KBCALENDAR\u00a0');
    expect(allowed()).toBe(false);
    db.prepare('UPDATE "mapped_CategoryTable" SET IDUSERKUBUN=?').run('KBCALENDAR\0other');
    expect(allowed()).toBe(false);
    db.prepare('UPDATE "mapped_CategoryTable" SET IDUSERKUBUN=?').run(Buffer.from('KBCALENDAR'));
    expect(allowed()).toBe(false); // A malformed BLOB must not be coerced to a CHAR key.
    db.prepare('UPDATE "mapped_CategoryTable" SET IDUSERKUBUN=?').run('KBCALENDAR'.padEnd(20));
    db.prepare('UPDATE "mapped_SettingsTable" SET IDVARIANT=?').run(Buffer.from('LOGIN_PERMITTED'));
    expect(allowed()).toBe(false);
  } finally {
    db.close();
  }
});

test('configured controls require KBCALENDAR and one permitted system value, without mutating data', () => {
  const { db, doc } = fixture();
  try {
    const allowed = (input: ModelDocument = doc, userId = 'alice') =>
      runtimeLoginAllowed(db, input, userId);
    expect(allowed()).toBe(false);
    db.prepare('INSERT INTO "mapped_SettingsTable" VALUES (?,?)').run('LOGIN_PERMITTED', 'T');
    expect(allowed()).toBe(false);
    db.prepare('INSERT INTO "mapped_CategoryTable" VALUES (?)').run('KBCALENDAR');
    expect(allowed()).toBe(true);
    for (const id of ['alic', 'alice1', 'alic-', '日本語aa'])
      expect(allowed(doc, id), id).toBe(false);
    expect(allowed(doc, 'A1B2C')).toBe(true);
    const missingSize = structuredClone(doc);
    missingSize.tables
      .find((table) => table.id === 'IdentityTable')!
      .fields.find((field) => field.id === 'IDUSER')!.size = 0;
    expect(allowed(missingSize)).toBe(false);
    const legacyMissing = structuredClone(doc);
    const legacyId = legacyMissing.tables
      .find((table) => table.id === 'IdentityTable')!
      .fields.find((field) => field.id === 'IDUSER')!;
    legacyId.attributes.ID = 'IDUSER';
    expect(allowed(legacyMissing)).toBe(false);
    legacyId.attributes.Size = 'not-a-size';
    expect(allowed(legacyMissing)).toBe(false);
    legacyId.attributes.Size = '005';
    expect(allowed(legacyMissing)).toBe(true);
    for (const value of ['', 'F', ' F ', '\0']) {
      db.prepare('UPDATE "mapped_SettingsTable" SET TXVALUE = ?').run(value);
      expect(allowed(), JSON.stringify(value)).toBe(false);
    }
    for (const value of ['T', 'Y', 'true']) {
      db.prepare('UPDATE "mapped_SettingsTable" SET TXVALUE = ?').run(value);
      expect(allowed(), value).toBe(true); // Driver accepts any nonempty value except F.
    }
    db.prepare('INSERT INTO "mapped_SettingsTable" VALUES (?,?)').run('LOGIN_PERMITTED', 'T');
    const before = db.prepare('SELECT * FROM "mapped_SettingsTable"').all();
    expect(allowed()).toBe(false);
    expect(db.prepare('SELECT * FROM "mapped_SettingsTable"').all()).toEqual(before);
  } finally {
    db.close();
  }
});
