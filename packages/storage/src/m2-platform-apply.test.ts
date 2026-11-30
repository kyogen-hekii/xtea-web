import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { newField, parseCreateTable, parseSqlDefault } from '@xtea/model';
import {
  authoredApplyDefinition,
  importedApplyDefinition,
} from '../../../tests/fixtures/application-apply';
import { ProjectStore } from './index';
import { applicationPlanToken } from './application-migration';

const expression = 'DATE(CASE WHEN TRUE THEN 2 ELSE "Routines"."Holiday"(1) END)';
const javaType = '"Types"."BusinessDay"';

test('DEFAULT and CREATE TABLE show qualified names and do not classify unknown bare calls as rare', () => {
  expect(() => parseSqlDefault(expression)).toThrow(/D16\(a\).*"Routines"\."Holiday".*位置/);
  expect(() => parseSqlDefault('DATE(CAST(NULL AS ' + javaType + '))')).toThrow(
    /D16\(a\).*Java SQL UDT.*"Types"\."BusinessDay".*位置/,
  );
  expect(() => parseCreateTable('CREATE TABLE T (V ' + javaType + ')')).toThrow(
    /V: D16\(a\).*型catalog/,
  );
  expect(() => parseSqlDefault('DATE(UnknownAlias(1))')).toThrow(/無修飾名解決/);
  expect(parseSqlDefault('DATE(INTEGER(SYSFUN.PI()))').kind).toBe('temporal');
});

test.each([authoredApplyDefinition, importedApplyDefinition])(
  'Java SQL type/routine leave draft editable and refuse publication without making a checkpoint',
  (makeDefinition) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-m2-apply-'));
    try {
      const store = new ProjectStore(root);
      const { id } = store.create({ name: 'Classification' });
      const definition = makeDefinition();
      const doc = definition.documents[0]!;
      store.saveApplication(id, 0, definition);
      const first = store.planApplication(id, doc.id);
      store.applyApplication(id, 1, doc.id, { planToken: first.planToken });
      const checkpointDir = join(root, id, 'backups');
      const backups = readdirSync(checkpointDir);
      const db = new DatabaseSync(join(root, id, 'data.sqlite3'), { readOnly: true });
      try {
        const snapshot = () => ({
          schema: db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all(),
          bindings: db.prepare('SELECT * FROM xtea_table_bindings ORDER BY table_id').all(),
        });
        const before = snapshot();
        const fields = doc.tables[0]!.fields;
        fields.push({ ...newField('OBJECT_VALUE', 'Object'), type: javaType });
        fields.push({
          ...newField('DATE_VALUE', 'Date'),
          type: 'DATE',
          attributes: { Default: expression },
        });
        store.saveApplication(id, 1, definition);
        const plan = store.planApplication(id, doc.id);
        const diagnostics = plan.changes.flatMap((change) => change.errors).join('\n');
        expect(diagnostics).toMatch(/OBJECT_VALUE:.*D16\(a\).*BusinessDay/);
        expect(diagnostics).toMatch(/DATE_VALUE:.*D16\(a\).*Holiday/);
        expect(() =>
          store.applyApplication(id, 2, doc.id, {
            planToken: plan.planToken,
            confirmDestructive: true,
          }),
        ).toThrow('D16(a)');
        expect(store.application(id)).toMatchObject({ revision: 2, activeRevision: 1, definition });
        expect(snapshot()).toEqual(before);
        expect(readdirSync(checkpointDir)).toEqual(backups);
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('inspection and copied-main checkpoints ignore connection-local TEMP shadows', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE cells(value TEXT); INSERT INTO cells(rowid,value) VALUES (19,'main')");
    const token = () => applicationPlanToken(db, 1, 'runtime');
    const before = token();
    db.exec(
      "CREATE TEMP TABLE cells(rowid TEXT, unrelated INTEGER); INSERT INTO temp.cells VALUES ('shadow', 1)",
    );
    expect(token()).toBe(before);
    db.exec("UPDATE main.cells SET value='changed'");
    expect(token()).not.toBe(before);
  } finally {
    db.close();
  }
});
