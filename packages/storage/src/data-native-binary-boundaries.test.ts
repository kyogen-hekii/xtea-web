import { expect, test } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  recordWriteSchema,
  type ModelDocument,
  type LegacyDataExport,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

const families = ['BYTEA', 'BINARY', 'VARBINARY', 'BLOB'] as const;
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const wire = (bytes: Buffer, type: string) =>
  (type === 'BYTEA' ? Buffer.from(bytes.toString('base64'), 'ascii') : bytes).toString('base64');
const fileBytes = (value: string, type: string) => {
  const physical = Buffer.from(value, 'base64');
  return type === 'BYTEA' ? Buffer.from(physical.toString('ascii'), 'base64') : physical;
};
function definition(type: string, imported: boolean): ModelDocument {
  const document = newDocument('runtime', 'BYTEBOUNDARY', 'Byte boundaries');
  const table = newTable('FILES', 'Files');
  table.fields = [
    { ...newField('ID', 'Id'), type: 'INTEGER', size: 10, nullable: false },
    {
      ...newField('PAYLOAD', 'Payload'),
      type,
      size: ['BINARY', 'VARBINARY'].includes(type) ? 750_000 : 0,
      attributes: type === 'BYTEA' ? { ByteaTypeField: 'EXT' } : {},
    },
    { ...newField('EXT', 'Extension'), type: 'VARCHAR', size: 20 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  const edit = newFunction('EDIT', table, 'XF200');
  // XF200's NULL read sentinel is '', not null. BINARY/BLOB editable getters
  // intentionally cast to String and throw for a loaded object (native source).
  if (type === 'BYTEA')
    edit.scripts = [
      {
        id: 'carrier',
        name: 'carrier',
        event: 'AR',
        phase: '',
        attributes: {},
        text: `
    var v=FILES_PAYLOAD.getValue();
    if(v!=='' && !(v instanceof Int8Array))throw Error('BYTEA screen carrier');
  `,
      },
    ];
  const probe = newFunction('PROBE', table, 'XF000');
  probe.table = '';
  probe.scripts = [
    {
      id: 'probe',
      name: 'probe',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    var op=instance.createTableOperator('Select','FILES');op.addKeyValue('ID',3);
    if(!op.next())throw Error('missing bytes');var value=op.getValueOf('PAYLOAD');
    ${
      type === 'BLOB'
        ? "if(value.length()!==750000 || value.getBytes(1,1)[0]!==0)throw Error('Blob conversion');"
        : `if(!(value instanceof Int8Array) || value.length!==750000 || value[0]!==${type === 'BYTEA' ? 65 : 0})throw Error('byte conversion');`
    }
  `,
    },
  ];
  document.functions = [edit, probe];
  if (!imported) return document;
  const { bundle, sources } = importLegacyFiles({
    name: 'Imported binary',
    files: [
      {
        name: 'bytes.xeaf',
        base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
      },
    ],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}

for (const imported of [false, true]) {
  for (const type of families) {
    test(`${imported ? 'imported' : 'Web'} ${type}: NULL/empty and maximum wire bytes survive carriers, reopen and full backup export/restore`, async () => {
      const document = definition(type, imported);
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o07-bytes-')));
      const id = store.create({ name: 'Native byte boundary' }).id;
      store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
      store.applyApplication(id, 1, document.id);
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      const physical = quoteIdentifier(physicalTable(db, document.id, 'FILES'));
      const snapshot = () => ({
        rows: db.prepare(`SELECT *,typeof(PAYLOAD) AS storage FROM ${physical} ORDER BY ID`).all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      });
      try {
        for (const [key, value] of [
          ['1', null],
          ['2', ''],
        ] as const) {
          store.writeApplicationRecord(id, 'EDIT', 'create', {
            definitionRevision: 1,
            values: { ID: key, PAYLOAD: value, EXT: value === null ? null : 'bin' },
          });
          expect(store.applicationRecord(id, 'EDIT', { ID: key }).values['FILES.PAYLOAD']).toBe(
            value,
          );
        }
        // BYTEA stores Base64 file text in bytes, then transports those bytes as Base64.
        // Exactly 562500 file bytes => 750000 stored bytes => 1000000 wire units.
        // The raw BINARY/VARBINARY/BLOB paths permit 750000 bytes at the same wire ceiling.
        const bytes = Buffer.alloc(type === 'BYTEA' ? 562_500 : 750_000);
        for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
        const encoded = wire(bytes, type);
        expect(encoded.length).toBe(1_000_000);
        const created = store.writeApplicationRecord(id, 'EDIT', 'create', {
          definitionRevision: 1,
          values: { ID: '3', PAYLOAD: encoded, EXT: 'bin' },
        })!;
        const reopened = new ProjectStore(store.root);
        const read = reopened.applicationRecord(id, 'EDIT', { ID: '3' });
        expect(read.values['FILES.PAYLOAD']).toBe(encoded);
        expect(hash(fileBytes(read.values['FILES.PAYLOAD']!, type))).toBe(hash(bytes));
        const carrier = await store.startExecution(
          id,
          'PROBE',
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'probe-owner',
        );
        expect(carrier.status, carrier.error).toBe('completed');
        const before = snapshot();
        const oversized = wire(Buffer.concat([bytes, Buffer.from([0])]), type);
        expect(
          recordWriteSchema.safeParse({
            definitionRevision: 1,
            key: created.key,
            revision: created.revision,
            values: { PAYLOAD: oversized },
          }).success,
        ).toBe(false);
        // Match the HTTP boundary: the internal storage API has no wire-envelope
        // ceiling (BLOB/BYTEA may be larger); the route parses before invoking it.
        expect(() =>
          store.writeApplicationRecord(
            id,
            'EDIT',
            'update',
            recordWriteSchema.parse({
              definitionRevision: 1,
              key: created.key,
              revision: created.revision,
              values: { PAYLOAD: oversized },
            }),
          ),
        ).toThrow();
        expect(snapshot()).toEqual(before);
        const exported = store.exportBackup(id);
        // Serialize the actual download envelope, not an in-memory clone of the source DB.
        const exportBytes = Buffer.from(JSON.stringify(exported));
        const target = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o07-bytes-restore-')));
        const preview = target.previewBackup(exportBytes);
        const restored = target.confirmRestore(preview.id);
        for (const [key, value] of [
          ['1', null],
          ['2', ''],
          ['3', encoded],
        ] as const)
          expect(
            target.applicationRecord(restored.id, 'EDIT', { ID: key }).values['FILES.PAYLOAD'],
          ).toBe(value);
        const copy = openDatabase(join(target.root, restored.id, 'data.sqlite3'));
        try {
          expect(
            copy.prepare(`SELECT *,typeof(PAYLOAD) AS storage FROM ${physical} ORDER BY ID`).all(),
          ).toEqual(before.rows);
          expect(copy.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all()).toEqual(
            before.history,
          );
          expect(copy.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all()).toEqual(
            before.versions,
          );
        } finally {
          copy.close();
        }
        // Subsequent clear to empty/NULL remains a real revision/history change, not a no-op.
        const changed = store.writeApplicationRecord(id, 'EDIT', 'update', {
          definitionRevision: 1,
          key: created.key,
          revision: created.revision,
          values: { PAYLOAD: '' },
        })!;
        expect(changed.revision).not.toBe(created.revision);
        expect(store.applicationRecord(id, 'EDIT', { ID: '3' }).values['FILES.PAYLOAD']).toBe('');
        store.writeApplicationRecord(id, 'EDIT', 'update', {
          definitionRevision: 1,
          key: changed.key,
          revision: changed.revision,
          values: { PAYLOAD: null },
        });
        expect(store.applicationRecord(id, 'EDIT', { ID: '3' }).values['FILES.PAYLOAD']).toBeNull();
        await target.closeExecutions();
        await reopened.closeExecutions();
      } finally {
        db.close();
        await store.closeExecutions();
      }
    });
  }
}

test('native BLOB transfer file retains NULL/empty and the maximum cell through import, complete original export and backup restore', () => {
  const document = definition('BLOB', false);
  const xml = Buffer.from(exportRuntimeFunctionsXml(document));
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o07-blob-transfer-')));
  const input = {
    name: 'Blob transfer',
    files: [{ name: 'blob.xeaf', base64: xml.toString('base64') }],
  };
  const id = store.importLegacy(input).id;
  const bytes = Buffer.alloc(750_000);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
  const data: LegacyDataExport = {
    format: 'xtea-data',
    version: 1,
    source: {
      database: 'Apache Derby',
      databaseVersion: 'fixture',
      schema: 'XEAD',
      definitionSha256: hash(xml),
      snapshotSha256: 'a'.repeat(64),
    },
    tables: [
      {
        name: 'FILES',
        primaryKey: ['ID'],
        columns: [
          { name: 'ID', type: 'INTEGER', size: 10, scale: 0, nullable: false },
          { name: 'PAYLOAD', type: 'BLOB', size: 0, scale: 0, nullable: true },
          { name: 'EXT', type: 'VARCHAR', size: 20, scale: 0, nullable: true },
        ],
        rows: [
          ['1', null, null],
          ['2', '', 'bin'],
          ['3', bytes.toString('base64'), 'bin'],
        ],
      },
    ],
  };
  const original = Buffer.from(JSON.stringify(data));
  expect(store.importLegacyData(id, { base64: original.toString('base64') }).report.verified).toBe(
    true,
  );
  expect(store.legacyDataPage(id, 'FILES').rows).toEqual(data.tables[0]!.rows);
  expect(store.legacyDataOriginal(id)).toEqual(original);
  const target = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o07-blob-transfer-restore-')));
  const preview = target.previewBackup(Buffer.from(JSON.stringify(store.exportBackup(id))));
  const restored = target.confirmRestore(preview.id);
  expect(target.legacyDataOriginal(restored.id)).toEqual(original);
  expect(target.legacyDataPage(restored.id, 'FILES').rows).toEqual(data.tables[0]!.rows);
  const fresh = store.importLegacy(input).id;
  data.tables[0]!.rows[2]![1] += 'AAAA';
  expect(() =>
    store.importLegacyData(fresh, { base64: Buffer.from(JSON.stringify(data)).toString('base64') }),
  ).toThrow();
  expect(store.legacyDataReport(fresh)).toBeNull();
});
