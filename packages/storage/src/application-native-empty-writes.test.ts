import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { newDocument, newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import { exportRuntimeFunctionsXml } from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { applicationSqlValue, nativeFieldWriteValue } from './application-physical-values';
import {
  normalizedNativeFields,
  normalizeFieldValue,
  boundNativeValue,
} from './application-record-values';
import { sqlValue } from './legacy-data';
import { executeTableOperator } from './application-table-operator';

const rule = (event: string, text: string): ModelScript => ({
  id: event,
  name: event,
  event,
  phase: 'AR()',
  text,
  attributes: {},
});
async function setup(
  configure?: (table: ReturnType<typeof newTable>) => void,
  route: 'authored' | 'imported' = 'authored',
) {
  const document = newDocument('runtime', 'NativeEmpty', 'Native empty writes');
  const table = newTable('NativeEmpty_Rows', 'Rows');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('N', 'Decimal'), type: 'DECIMAL', size: 25, scale: 2 },
    { ...newField('I', 'Integer'), type: 'INTEGER', size: 8 },
    { ...newField('D', 'Double'), type: 'DOUBLE' },
    newField('TEXT', 'Text'),
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const form = newFunction('NativeEmpty_Form', table, 'XF200');
  const root = newFunction('NativeEmpty_Root', table, 'XF000');
  root.table = '';
  const clear = ['N', 'I', 'D'].map((field) => `${table.id}_${field}.setValue('');`).join('');
  const after = ['N', 'I', 'D']
    .map(
      (field) =>
        `if(${table.id}_${field}.raw!=='')throw Error('after-event rebound the native component');`,
    )
    .join('');
  table.scripts = [
    rule('BC', clear),
    rule('BU', clear),
    { ...rule('AC', after), phase: '' },
    { ...rule('AU', after), phase: '' },
  ];
  configure?.(table);
  document.tables = [table];
  document.functions = [form, root];
  const directory = mkdtempSync(join(tmpdir(), 'xtea-native-empty-'));
  const store = new ProjectStore(directory);
  const id =
    route === 'authored'
      ? store.create({ name: 'Native empty' }).id
      : store.importLegacy({
          name: 'Native empty',
          files: [
            {
              name: 'native.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
            },
          ],
        }).id;
  const definition =
    route === 'authored'
      ? { formatVersion: 2 as const, documents: [document], mappings: [] }
      : store.application(id).definition;
  const active = definition.documents[0]!;
  const runner = active.functions.find((fn) => fn.id === root.id)!;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, active.id);
  const run = async (text: string) => {
    runner.scripts = [{ ...rule('execute', text), phase: '' }];
    const revision = store.application(id).revision;
    store.saveApplication(id, revision, definition);
    store.applyApplication(id, revision + 1, active.id);
    const done = await store.startExecution(
      id,
      root.id,
      { requestId: randomUUID(), definitionRevision: revision + 1, parameters: {} },
      'owner',
    );
    expect(done.status, JSON.stringify(done)).toBe('completed');
    expect(done.result?.RETURN_CODE, JSON.stringify(done.result)).not.toBe('99');
    return done;
  };
  const snapshot = () => {
    const db = openDatabase(join(directory, id, 'data.sqlite3'));
    try {
      return {
        rows: db
          .prepare(
            'SELECT * FROM ' + quote(physicalTable(db, active.id, table.id)) + ' ORDER BY ID',
          )
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
      };
    } finally {
      db.close();
    }
  };
  return {
    store,
    id,
    table,
    document: active,
    form,
    run,
    snapshot,
    close: async () => {
      await store.closeExecutions();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

test('native state retains numeric empty and SQL binds zero; required, generic, physical and legacy data validators stay strict', () => {
  const decimal = { ...newField('N', 'N'), type: 'DECIMAL', size: 25, scale: 2 };
  const table = newTable('CopyOnly', 'CopyOnly');
  table.fields = [decimal, newField('T', 'T')];
  const values = { N: '', T: '' };
  expect(normalizedNativeFields(table, values)).toEqual({ N: '', T: '' });
  expect(boundNativeValue(table, 'N', values.N)).toBe('0.00');
  expect(values).toEqual({ N: '', T: '' });
  expect(() =>
    normalizedNativeFields(
      { ...table, fields: [{ ...decimal, nullable: false }, table.fields[1]!] },
      values,
    ),
  ).toThrow(/入力/);
  expect(() =>
    normalizedNativeFields({ ...table, keys: [{ type: 'PK', fields: ['N'] }] }, values),
  ).toThrow(/入力/);
  for (const type of [
    'SMALLINT',
    'INTEGER',
    'BIGINT',
    'DECIMAL',
    'NUMERIC',
    'REAL',
    'FLOAT',
    'DOUBLE',
    'DOUBLE PRECISION',
  ]) {
    expect(nativeFieldWriteValue({ type }, '')).toBe('0');
    expect(nativeFieldWriteValue({ type }, null)).toBeNull();
    expect(nativeFieldWriteValue({ type }, ' ')).toBe(' ');
  }
  expect(() => normalizeFieldValue(decimal, '')).toThrow();
  expect(() => applicationSqlValue(decimal, '')).toThrow();
  expect(() =>
    sqlValue({ name: 'N', type: 'DECIMAL', size: 25, scale: 2, nullable: true }, ''),
  ).toThrow();
});

test('XF200 native BC/BU empty numeric fields store zero; text empty and mandatory failures remain distinct', async () => {
  const f = await setup();
  try {
    const created = f.store.writeApplicationRecord(f.id, f.form.id, 'create', {
      definitionRevision: 1,
      values: { ID: '1', N: '5.00', I: '5', D: '5', TEXT: '' },
    })!;
    expect(f.snapshot().rows[0]).toMatchObject({ N: '0.00', I: 0, D: 0, TEXT: '' });
    f.store.writeApplicationRecord(f.id, f.form.id, 'update', {
      definitionRevision: 1,
      key: created.key,
      revision: created.revision,
      values: { N: '6.00', I: '6', D: '6' },
    });
    expect(f.snapshot().rows[0]).toMatchObject({ N: '0.00', I: 0, D: 0, TEXT: '' });
    const before = f.snapshot();
    expect(() =>
      f.store.writeApplicationRecord(f.id, f.form.id, 'create', {
        definitionRevision: 1,
        values: { ID: '', N: '5.00' },
      }),
    ).toThrow();
    expect(f.snapshot()).toEqual(before);
  } finally {
    await f.close();
  }
});

test('native empty unique-key validation binds SQL zero without replacing the native value or accepting duplicates', async () => {
  const f = await setup((table) => {
    table.keys.push({ type: 'SK', fields: ['I'] });
  });
  try {
    f.store.writeApplicationRecord(f.id, f.form.id, 'create', {
      definitionRevision: 1,
      values: { ID: '1', N: '5.00', I: '5', D: '5' },
    });
    const before = f.snapshot();
    expect(() =>
      f.store.writeApplicationRecord(f.id, f.form.id, 'create', {
        definitionRevision: 1,
        values: { ID: '2', N: '6.00', I: '6', D: '6' },
      }),
    ).toThrow(/重複/);
    expect(f.snapshot()).toEqual(before);
  } finally {
    await f.close();
  }
});

test('native Evaluator insert/update/checkOnly use zero SQL transfer without replacing internal empty fields', async () => {
  const f = await setup();
  try {
    await f.run(
      `var ev=instance.createTableEvaluator('${f.table.id}');ev.setValueOf('${f.table.id}_ID',1);ev.setValueOf('${f.table.id}_N','');ev.setValueOf('${f.table.id}_I','');ev.setValueOf('${f.table.id}_D','');if(ev.insert(true)!==0)throw Error('check insert');var count=instance.createTableOperator('Count','${f.table.id}');if(count.execute()!==0)throw Error('CHECK wrote');if(ev.insert()!==1)throw Error('insert failed');if(ev.getFieldOf('${f.table.id}_N').raw!=='')throw Error('native field was replaced');instance.commit();ev.addKeyValue('ID',1);ev.select();ev.next();ev.setValueOf('${f.table.id}_N','');ev.setValueOf('${f.table.id}_I','');ev.setValueOf('${f.table.id}_D','');if(ev.update(true)!==0)throw Error('check update');if(ev.update()!==1)throw Error('update failed');if(ev.getFieldOf('${f.table.id}_N').raw!=='')throw Error('native field was replaced');instance.commit();`,
    );
    expect(f.snapshot().rows[0]).toMatchObject({ N: '0.00', I: 0, D: 0 });
    expect(f.snapshot().history).toHaveLength(2); // Only actual insert/update, never CHECK.
    expect(f.snapshot().rows).toHaveLength(1);
  } finally {
    await f.close();
  }
});

for (const route of ['authored', 'imported'] as const)
  test(`RV-ACC-1111A-03 ${route}: nullable Evaluator MSEQ/VALUES validate native empty, preserve AC/AU and bind SQL zero`, async () => {
    const f = await setup((table) => {
      table.fields.find((field) => field.id === 'I')!.attributes.TypeOptions = 'MSEQ';
      table.fields.find((field) => field.id === 'N')!.attributes.TypeOptions = 'VALUES(1.00;2.00)';
      table.scripts = ['AC', 'AU'].map((event) => ({
        ...rule(
          event,
          `if(${table.id}_I.getValue()!=='' || ${table.id}_N.getValue()!=='')throw Error('after-event lost native empty');instance.returnMap.put('AFTER_NATIVE',(instance.returnMap.get('AFTER_NATIVE')||'')+'${event},');`,
        ),
        phase: '',
      }));
    }, route);
    try {
      const t = f.table.id;
      const done = await f.run(
        `var ev=instance.createTableEvaluator('${t}');ev.setValueOf('${t}_ID',1);ev.setValueOf('${t}_N','');ev.setValueOf('${t}_I','');ev.setValueOf('${t}_D','');if(ev.insert(true)!==0)throw Error('check insert');var count=instance.createTableOperator('Count','${t}');if(count.execute()!==0)throw Error('CHECK wrote');if(ev.insert()!==1)throw Error('insert failed');instance.commit();ev.addKeyValue('ID',1);ev.select();ev.next();ev.setValueOf('${t}_N','');ev.setValueOf('${t}_I','');ev.setValueOf('${t}_D','');if(ev.update(true)!==0)throw Error('check update');if(ev.update()!==1)throw Error('update failed');if(ev.getFieldOf('${t}_I').getValue()!=='' || ev.getFieldOf('${t}_N').getValue()!=='')throw Error('SQL value leaked');instance.commit();ev.setValueOf('${t}_I',13);ev.setValueOf('${t}_N','1.00');if(ev.update(true)!==0 || !ev.getFieldOf('${t}_I').isError())throw Error('MSEQ nonempty invalid accepted');ev.setValueOf('${t}_I','');ev.setValueOf('${t}_N','3.00');if(ev.update(true)!==0 || !ev.getFieldOf('${t}_N').isError())throw Error('VALUES nonempty invalid accepted');ev.select();ev.next();ev.setValueOf('${t}_I','');ev.setValueOf('${t}_N','');ev.setValueOf('${t}_D','');if(ev.update(true)!==0 || ev.getFieldOf('${t}_I').isError() || ev.getFieldOf('${t}_N').isError())throw Error('valid empty CHECK retained errors: '+ev.getFieldOf('${t}_I').getError()+' / '+ev.getFieldOf('${t}_N').getError());`,
      );
      expect(done.result?.AFTER_NATIVE).toBe('AC,AU,');
      expect(f.snapshot().rows[0]).toMatchObject({ N: '0.00', I: 0, D: 0 });
      expect(f.snapshot().history).toHaveLength(2);
    } finally {
      await f.close();
    }
  });

for (const route of ['authored', 'imported'] as const)
  for (const counter of ['', 'REV', '*NONE'])
    test(`RV-ACC-1111A-04 ${route}: DELETE ignores unused numeric values with ${counter || 'default'} counter`, async () => {
      const f = await setup((table) => {
        table.attributes.UpdateCounter = counter;
        table.scripts = [
          {
            ...rule(
              'BD',
              "instance.returnMap.put('DELETE_TRACE',(instance.returnMap.get('DELETE_TRACE')||'')+'BD,');",
            ),
            phase: 'AR()',
          },
          {
            ...rule(
              'AD',
              ['N', 'I', 'D']
                .map(
                  (id) =>
                    `if(${table.id}_${id}.getValue()!=='bad')throw Error('DELETE rewrote unused native value');`,
                )
                .join('') +
                "instance.returnMap.put('DELETE_TRACE',(instance.returnMap.get('DELETE_TRACE')||'')+'AD,');",
            ),
            phase: '',
          },
        ];
      }, route);
      try {
        f.store.writeApplicationRecord(f.id, f.form.id, 'create', {
          definitionRevision: 1,
          values: { ID: '1', N: '5.00', I: '5', D: '5' },
        });
        if (counter === 'REV') {
          // A DELETE uses the current counter, not an unused next-counter value.
          const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
          try {
            db.prepare(
              'UPDATE ' +
                quote(physicalTable(db, f.document.id, f.table.id)) +
                ' SET ' +
                quote(counter) +
                '=?',
            ).run(2147483647);
          } finally {
            db.close();
          }
        }
        const before = f.snapshot();
        const read = `var ev=instance.createTableEvaluator('${f.table.id}');ev.addKeyValue('ID',1);ev.select();if(!ev.next())throw Error('missing row');`;
        if (counter === 'REV') {
          const overflow = await f.run(
            read +
              `ev.setValueOf('${f.table.id}_N','6.00');var error='';try{ev.update();}catch(e){error=e.message;}instance.returnMap.put('COUNTER_ERROR',error);`,
          );
          expect(overflow.result?.COUNTER_ERROR).toMatch(/上限/);
          expect(f.snapshot()).toEqual(before);
        }
        const readAndChange =
          read +
          ['N', 'I', 'D'].map((id) => `ev.setValueOf('${f.table.id}_${id}','bad');`).join('');
        const checked = await f.run(
          readAndChange +
            `if(ev.delete(true)!==0)throw Error('DELETE CHECK count');` +
            ['N', 'I', 'D']
              .map(
                (id) =>
                  `if(ev.getFieldOf('${f.table.id}_${id}').isError())throw Error('DELETE CHECK validated unused value');`,
              )
              .join(''),
        );
        expect(checked.result?.DELETE_TRACE).toBe('BD,');
        expect(f.snapshot()).toEqual(before);
        const deleted = await f.run(
          readAndChange + "if(ev.delete()!==1)throw Error('DELETE count');instance.commit();",
        );
        expect(deleted.result?.DELETE_TRACE).toBe('BD,AD,');
        expect(f.snapshot().rows).toEqual([]);
        expect(f.snapshot().history).toHaveLength(before.history.length + 1);
      } finally {
        await f.close();
      }
    });

for (const route of ['authored', 'imported'] as const)
  test(`RV-ACC-1111A-04 ${route}: skipping DELETE payload preserves BD veto, primary-key and conflict guards`, async () => {
    const f = await setup((table) => {
      table.scripts = [
        {
          ...rule(
            'BD',
            `if(${table.id}_TEXT.getValue()==='veto')${table.id}_N.setError('BD veto');`,
          ),
          phase: 'AR()',
        },
        { ...rule('AD', "instance.returnMap.put('DELETED',true);"), phase: '' },
      ];
    }, route);
    try {
      f.store.writeApplicationRecord(f.id, f.form.id, 'create', {
        definitionRevision: 1,
        values: { ID: '1', N: '5.00', I: '5', D: '5' },
      });
      const before = f.snapshot();
      const read = `var ev=instance.createTableEvaluator('${f.table.id}');ev.addKeyValue('ID',1);ev.select();ev.next();ev.setValueOf('${f.table.id}_N','bad');`;
      const vetoed = await f.run(
        read +
          `ev.setValueOf('${f.table.id}_TEXT','veto');if(ev.delete(true)!==0 || ev.delete()!==0)throw Error('BD veto bypassed');instance.returnMap.put('VETO',ev.getFieldOf('${f.table.id}_N').getError());`,
      );
      expect(vetoed.result?.VETO).toContain('BD veto');
      expect(vetoed.result?.DELETED).toBeUndefined();
      expect(f.snapshot()).toEqual(before);
      const key = await f.run(
        read +
          `ev.setValueOf('${f.table.id}_ID',2);var error='';try{ev.delete();}catch(e){error=e.message;}instance.returnMap.put('KEY_ERROR',error);`,
      );
      expect(key.result?.KEY_ERROR).toMatch(/主キー/);
      expect(key.result?.DELETED).toBeUndefined();
      expect(f.snapshot()).toEqual(before);
      const conflict = await f.run(
        read +
          `var op=instance.createTableOperator('Update','${f.table.id}');op.addKeyValue('ID',1);op.setValueOf('TEXT','concurrent');op.execute();var error='';try{ev.delete();}catch(e){error=e.message;}instance.rollback();instance.returnMap.put('CONFLICT',error);`,
      );
      expect(conflict.result?.CONFLICT).toMatch(/取得後にデータが変更/);
      expect(conflict.result?.DELETED).toBeUndefined();
      expect(f.snapshot()).toEqual(before);
    } finally {
      await f.close();
    }
  });

test('native operation-form TableOperator empties write zero, while quoted empty, raw SQL and literal-value input stay strict and atomic', async () => {
  const f = await setup();
  try {
    await f.run(
      `var op=instance.createTableOperator('Insert','${f.table.id}');op.setValueOf('ID',1);op.setValueOf('N','');op.setValueOf('I','');op.setValueOf('D','');op.setValueOf('TEXT','');op.execute();var update=instance.createTableOperator('Update','${f.table.id}');update.addKeyValue('ID',1);update.setValueOf('N','');update.setValueOf('I','');update.setValueOf('D','');update.execute();instance.commit();`,
    );
    expect(f.snapshot().rows[0]).toMatchObject({ N: '0.00', I: 0, D: 0, TEXT: '' });
    const before = f.snapshot();
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    try {
      db.exec('BEGIN');
      const request = {
        operation: 'Update',
        table: f.table.id,
        keys: [{ field: 'ID', value: '1', prefix: '', postfix: '' }],
        order: '',
        fields: '',
        distinct: false,
        values: { N: "''" },
      };
      expect(() => executeTableOperator(db, f.document, request)).toThrow();
      expect(() =>
        executeTableOperator(db, f.document, { ...request, values: { N: '' } }, '', {
          literalValues: true,
        }),
      ).toThrow();
      expect(() =>
        executeTableOperator(db, f.document, {
          ...request,
          values: undefined,
          sqlText: `UPDATE ${f.table.id} SET N='' WHERE ID=1`,
          sqlConstructor: true,
        }),
      ).toThrow();
      db.exec('ROLLBACK');
    } finally {
      db.close();
    }
    expect(f.snapshot()).toEqual(before);
  } finally {
    await f.close();
  }
});
