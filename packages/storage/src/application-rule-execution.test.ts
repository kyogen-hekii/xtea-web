import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  newDetail,
  type ModelScript,
} from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { RuleExecution } from './application-rule-execution';
import { bindSession, newRuntimeSession } from './application-session';
import { applicationList } from './application-runtime';

const script = (event: string, phase: string, text: string): ModelScript => ({
  id: event + phase,
  name: event + phase,
  event,
  phase,
  text,
  attributes: {},
});

function setup(
  prefix: string,
  configure?: (row: ReturnType<typeof newTable>, owner: ReturnType<typeof newTable>) => void,
) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-rule-state-'));
  const store = new ProjectStore(root),
    id = store.create({ name: prefix }).id;
  const document = newDocument('runtime', prefix, '一連のルール');
  const owner = newTable(prefix + '_Owner', '参照先');
  owner.fields = [{ ...newField('ID', 'キー'), nullable: false }, newField('LABEL', '名称')];
  owner.keys = [{ type: 'PK', fields: ['ID'] }];
  const row = newTable(prefix + '_Row', '記録');
  row.fields = [
    { ...newField('ID', 'キー'), nullable: false },
    newField('OWNER', '参照キー'),
    newField('LABEL', '名称'),
    { ...newField('EXACT', '大きい金額'), type: 'DECIMAL', size: 20, scale: 2 },
    { ...newField('TRACE', '処理結果'), virtual: true },
  ];
  row.keys = [{ type: 'PK', fields: ['ID'] }];
  row.references = [
    {
      id: 'owner',
      target: owner.id,
      alias: 'owner',
      fields: ['OWNER'],
      targetFields: ['ID'],
      displayFields: ['LABEL'],
      enforce: true,
      attributes: {},
    },
  ];
  configure?.(row, owner);
  document.tables = [owner, row];
  const form = newFunction(prefix + '_Form', row, 'XF200'),
    list = newFunction(prefix + '_List', row, 'XF100');
  document.functions = [form, list];
  document.scripts = [
    script(
      'ScriptFunctions',
      '',
      `\nvar sharedLoads=(typeof sharedLoads==='undefined'?0:sharedLoads)+1;
    function must(value,label) { if (!value) throw new Error(label); }`,
    ),
  ];
  const definition = { formatVersion: 2 as const, documents: [document], mappings: [] };
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  const physical = quote(physicalTable(db, document.id, row.id));
  const ownerPhysical = quote(physicalTable(db, document.id, owner.id));
  db.prepare('INSERT INTO ' + ownerPhysical + ' (ID,LABEL) VALUES (?,?)').run('P', 'reference');
  db.prepare('INSERT INTO ' + physical + ' (ID,OWNER,LABEL,EXACT) VALUES (?,?,?,?)').run(
    'A',
    'P',
    'before',
    '999999999999999999.99',
  );
  db.prepare('INSERT INTO ' + physical + ' (ID,OWNER,LABEL,EXACT) VALUES (?,?,?,?)').run(
    'B',
    'P',
    'second',
    '1.50',
  );
  return { root, store, id, document, row, owner, form, list, db, physical, ownerPhysical };
}

test('BR, reference phases and AR share field identities, variants, old snapshots and shared functions', () => {
  for (const prefix of ['Flow', 'Unrelated']) {
    const f = setup(prefix, (row, owner) => {
      owner.fields.push({ ...newField('COMPUTED', '参照先の仮想項目'), virtual: true });
      const cell = row.id + '_LABEL',
        trace = row.id + '_TRACE';
      row.scripts = [
        script(
          'BR',
          '',
          `instance.setVariant('originalField',${cell}); ${cell}.setEditable(false);
          ${trace}.value='before DB'; ${trace}.oldValue='old before DB';`,
        ),
        script(
          'AR',
          'BR()',
          `must(instance.getVariant('originalField')===${cell},'field identity');
          must(${trace}.value==='before DB' && ${trace}.oldValue==='old before DB','virtual survives DB load');
          must(${cell}.oldValue==='before','DB baseline'); must(!${cell}.isEditable(),'BR control');
          ${cell}.setWarning('notice'); ${cell}.setError('temporary'); ${cell}.setValue('computed');
          ${trace}.setValue('first'); ${trace}.setOldValue('remembered');
          instance.setVariant('state',{list:['before'],field:${cell}});`,
        ),
        script('AR', 'BR(owner)', "owner_COMPUTED.value='calculated reference';"),
        script(
          'AR',
          'AR(owner)',
          `must(owner_LABEL.getOldValue()==='reference','reference baseline');
          must(owner_COMPUTED.value==='','virtual reference cleared after BR(alias)');
          owner_LABEL.value='display';`,
        ),
        script(
          'AR',
          'AR()',
          `must(owner_LABEL.oldValue==='reference','stable reference old');
          must(${cell}.oldValue==='before' && ${cell}.isValueChanged(),'stable primary old');
          must(${trace}.oldValue==='remembered','explicit virtual old');
          must(sharedLoads===4,'shared statements follow each preceding rule body');
          must(instance.getVariant('state').field===${cell},'variant identity');
          must(${cell}.getWarning()==='notice','warning retained');
          ${cell}.setError(false); must(${cell}.getWarning()==='','clear warning');
          ${trace}.value='verified';`,
        ),
      ];
    });
    try {
      const record = f.store.applicationRecord(f.id, f.form.id, { ID: 'A' });
      expect(record.values).toMatchObject({
        [f.row.id + '.LABEL']: 'computed',
        [f.row.id + '.TRACE']: 'verified',
        'owner.LABEL': 'display',
        [f.row.id + '.EXACT']: '999999999999999999.99',
      });
      expect(
        f.db.prepare('SELECT LABEL,EXACT FROM ' + f.physical + ' WHERE ID=?').get('A'),
      ).toMatchObject({ LABEL: 'before', EXACT: '999999999999999999.99' });
      // A second request gets a new instance, while keeping its own BR -> AR sequence intact.
      expect(f.store.applicationRecord(f.id, f.form.id, { ID: 'A' }).values).toEqual(record.values);
    } finally {
      f.db.close();
    }
  }
});

test('dynamic scripts retain VM bindings, variants, field identities and exception continuation by bound function type', () => {
  for (const type of ['XF100', 'XF200', 'XF300', 'XF310'] as const) {
    const f = setup('Dynamic' + type);
    try {
      const fn = newFunction('Renamed_' + type, f.row, type);
      f.document.functions.push(fn);
      bindSession(f.db, newRuntimeSession(f.db, f.document, 1), f.document);
      const source = f.row.id + '_LABEL';
      const scope = { [f.row.id + '.LABEL']: 'before' };
      let values: Record<string, string | null> = { ID: 'A', LABEL: 'before' };
      const rules = new RuleExecution(f.db, f.document, fn.id);
      try {
        const evaluate = () => {
          values = rules.evaluate(f.row, fn, values, 'AR', 'AR()', undefined, scope);
        };
        fn.scripts = [
          script(
            'AR',
            'AR()',
            `
          if(instance.getVariant('missing')!=='') throw Error('missing variant');
          if(instance.getFieldObjectByID('${f.row.id}','LABEL')!==${source}) throw Error('lookup');
          if(instance.getFieldObjectByID('${f.row.id}','ABSENT')!==null) throw Error('unknown field');
          instance.executeScript("${source}.setValue('from dynamic'); var dynamicGlobal=41; function dynamicHelper(){return dynamicGlobal+1}");
          instance.setVariant('cell',${source});
          instance.setVariant('nil',null);
        `,
          ),
        ];
        rules.initialize(f.row, { ID: 'A', LABEL: 'before' }, scope);
        evaluate();
        fn.scripts = [
          script(
            'AR',
            'AR()',
            `
          if(instance.getVariant('nil')!==null || instance.getVariant('cell')!==${source}) throw Error('retained object');
          if(dynamicHelper()!==42 || ${source}.value!=='from dynamic') throw Error('dynamic binding');
          instance.executeScript("${source}.setWarning('dynamic warning')");
        `,
          ),
        ];
        evaluate();
        expect(rules.states(scope)[source]?.warning).toBe(
          ['XF100', 'XF300'].includes(type) ? '' : 'dynamic warning',
        );
        fn.scripts = [
          script(
            'AR',
            'AR()',
            `instance.executeScript("throw new Error('dynamic failure')"); instance.setVariant('continued',true)`,
          ),
        ];
        evaluate();
        expect(rules.states(scope)[source]).toBeDefined();
        fn.scripts = [
          script(
            'AR',
            'AR()',
            `if(instance.getVariant('cell')!==${source} || instance.getVariant('continued')!==true) throw Error('VM lost on dynamic exception')`,
          ),
        ];
        evaluate();
      } finally {
        rules.close();
      }
      const fresh = new RuleExecution(f.db, f.document, fn.id);
      try {
        fn.scripts = [
          script(
            'AR',
            'AR()',
            `if(instance.getVariant('cell')!=='') throw Error('leaked variant')`,
          ),
        ];
        fresh.evaluate(f.row, fn, { ID: 'B', LABEL: 'second' }, 'AR', 'AR()');
      } finally {
        fresh.close();
      }
    } finally {
      f.db.close();
    }
  }
});

test('XF100 Internal Script reuses its first successful text; XF200 retries fresh text; cancellation unwinds', () => {
  const f = setup('CacheContract');
  try {
    bindSession(f.db, newRuntimeSession(f.db, f.document, 1), f.document);
    for (const fn of [f.list, f.form]) {
      const rules = new RuleExecution(f.db, f.document, fn.id);
      const scope = { [f.row.id + '.LABEL']: 'before' };
      const run = (text: string) => {
        fn.scripts = [script('AR', 'AR()', text)];
        rules.evaluate(f.row, fn, { ID: 'A', LABEL: 'before' }, 'AR', 'AR()', undefined, scope);
      };
      try {
        run(
          `instance.executeScript("instance.setVariant('count',(instance.getVariant('count')||0)+1)")`,
        );
        run(
          `instance.executeScript("instance.setVariant('count',100)"); instance.returnMap.put('COUNT',instance.getVariant('count'))`,
        );
        expect(rules.returnMap().COUNT).toBe(fn.type === 'XF100' ? 2 : 100);
        run(
          `instance.executeScript("throw Error('ignored')"); instance.returnMap.put('SURVIVED','yes')`,
        );
        expect(rules.returnMap().SURVIVED).toBe('yes');
        if (fn.type === 'XF200') {
          // A failed (uncached) call cannot poison the next execution.
          run(
            `instance.executeScript("instance.setVariant('count',101)"); instance.returnMap.put('COUNT',instance.getVariant('count'))`,
          );
          expect(rules.returnMap().COUNT).toBe(101);
        }
        if (fn.type === 'XF200')
          expect(() => run(`instance.executeScript("instance.cancelWithMessage('stop')")`)).toThrow(
            'stop',
          );
      } finally {
        rules.close();
      }
    }
    const fresh = new RuleExecution(f.db, f.document, f.list.id);
    try {
      const run = (text: string) => {
        f.list.scripts = [script('AR', 'AR()', text)];
        fresh.evaluate(f.row, f.list, { ID: 'A', LABEL: 'before' }, 'AR', 'AR()');
      };
      run(`instance.executeScript("throw Error('first failed')")`);
      run(`instance.executeScript("instance.returnMap.put('RETRIED','yes')")`);
      expect(fresh.returnMap().RETRIED).toBe('yes');
    } finally {
      fresh.close();
    }
    const nested = new RuleExecution(f.db, f.document, f.form.id);
    try {
      const inner = `instance.cancelWithMessage('stop')`;
      const middle = `instance.executeScript(${JSON.stringify(inner)}); instance.setVariant('innerAfter',true)`;
      const outer = `instance.executeScript(${JSON.stringify(middle)}); instance.setVariant('middleAfter',true)`;
      f.form.scripts = [
        script(
          'AR',
          'AR()',
          `instance.executeScript(${JSON.stringify(outer)}); instance.setVariant('continued',true)`,
        ),
      ];
      expect(() =>
        nested.evaluate(f.row, f.form, { ID: 'A', LABEL: 'before' }, 'AR', 'AR()'),
      ).toThrow('stop');
      f.form.scripts = [
        script(
          'AR',
          'AR()',
          `
        instance.returnMap.put('AFTER', [instance.getVariant('innerAfter'),instance.getVariant('middleAfter'),instance.getVariant('continued')]);
        instance.executeScript("throw Error('ordinary failure')");
        instance.returnMap.put('RECOVERED',true);
      `,
        ),
      ];
      nested.evaluate(f.row, f.form, { ID: 'A', LABEL: 'before' }, 'AR', 'AR()');
      expect(nested.returnMap()).toMatchObject({ AFTER: ['', '', ''], RECOVERED: true });
    } finally {
      nested.close();
    }
    const cancelled = new RuleExecution(f.db, f.document, f.list.id);
    try {
      f.list.scripts = [
        script('AR', 'AR()', `instance.executeScript("instance.cancelWithMessage('stop')")`),
      ];
      expect(() =>
        cancelled.evaluate(f.row, f.list, { ID: 'A', LABEL: 'before' }, 'AR', 'AR()'),
      ).toThrow('stop');
    } finally {
      cancelled.close();
    }
  } finally {
    f.db.close();
  }
});

test('dynamic scripts on actual XF100 list and XF200 record reads isolate rows and requests', () => {
  for (const prefix of ['ImportedStyle', 'WebRenamed']) {
    const f = setup(prefix);
    try {
      f.row.scripts = [
        script(
          'AR',
          'AR()',
          `
        var field=instance.getFieldObjectByID('${f.row.id}','LABEL');
        if(field!==${f.row.id}_LABEL) throw Error('field lookup');
        if(instance.getVariant('first')==='') instance.setVariant('first',field);
        instance.executeScript("${f.row.id}_LABEL.value=String(${f.row.id}_LABEL.value)+' via dynamic'");
        if(instance.getVariant('first')==null) throw Error('variant missing');
      `,
        ),
      ];
      const definition = f.store.application(f.id).definition;
      definition.documents[0]!.tables.find((table) => table.id === f.row.id)!.scripts =
        f.row.scripts;
      f.store.saveApplication(f.id, 1, definition);
      f.store.applyApplication(f.id, 2, f.document.id);
      const list = f.store.applicationList(f.id, f.list.id, {});
      expect(list.records.map((r) => r.replyValues?.[f.row.id + '.LABEL'])).toEqual([
        'before via dynamic',
        'second via dynamic',
      ]);
      expect(
        f.store.applicationRecord(f.id, f.form.id, { ID: 'A' }).values[f.row.id + '.LABEL'],
      ).toBe('before via dynamic');
    } finally {
      f.db.close();
    }
  }
});

test('imported runtime rules use the same dynamic adapter after definition rename and reapply', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-instance-import-')));
  const file = {
    name: 'foreign.xeaf',
    base64: Buffer.from(`<System Name="Foreign"><Table ID="DOC" Name="Document">
      <Field ID="ID" Name="Key" Type="VARCHAR" Size="8" Nullable="F"/>
      <Field ID="LABEL" Name="Label" Type="VARCHAR" Size="40"/>
      <Key Type="PK" Fields="ID"/></Table>
      <Function ID="EDIT" Name="Editor" Type="XF200" PrimaryTable="DOC"/>
    </System>`).toString('base64'),
  };
  const id = store.importLegacy({ name: 'Foreign', files: [file] }).id;
  const state = store.application(id);
  const definition = state.definition;
  const doc = definition.documents[0]!;
  doc.functions[0]!.id = 'RENAMED_EDIT';
  doc.tables[0]!.scripts.push(
    script(
      'AR',
      'AR()',
      `
    if(instance.getVariant('unassigned')!=='') throw Error('wrong absent variant');
    instance.executeScript("DOC_LABEL.setValue('imported dynamic')");
    if(instance.getFieldObjectByID('DOC','LABEL')!==DOC_LABEL) throw Error('imported binding');
  `,
    ),
  );
  const saved = store.saveApplication(id, state.revision, definition);
  store.applyApplication(id, saved.revision, doc.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    db.prepare(
      'INSERT INTO ' + quote(physicalTable(db, doc.id, 'DOC')) + ' (ID,LABEL) VALUES (?,?)',
    ).run('A', 'before');
    expect(store.applicationRecord(id, 'RENAMED_EDIT', { ID: 'A' }).values['DOC.LABEL']).toBe(
      'imported dynamic',
    );
  } finally {
    db.close();
  }
});

test('XF100 synchronous read-rule Evaluator preview, failure and caller rollback share one DB boundary', () => {
  const f = setup('ListEval', (row, owner) => {
    row.scripts = [
      script(
        'AR',
        'AR()',
        `
      if (ListEval_Row_ID.value==='A') {
        var ev=instance.createTableEvaluator('${owner.id}');ev.addKeyValue('ID','P');ev.next();
        ev.setValueOf('${owner.id}_LABEL','changed');
        if (ev.update(true)!==0 || ev.update()!==1) throw new Error('evaluator update');
      }
    `,
      ),
    ];
  });
  try {
    bindSession(f.db, newRuntimeSession(f.db, f.document, 1), f.document);
    const before = f.db.prepare('SELECT * FROM ' + f.ownerPhysical).all();
    const history = () =>
      Number(f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n);
    const initial = history();
    f.db.exec('BEGIN IMMEDIATE');
    applicationList(f.db, f.list.id, {});
    expect(
      f.db.prepare('SELECT LABEL FROM ' + f.ownerPhysical + ' WHERE ID=?').get('P')!.LABEL,
    ).toBe('changed');
    expect(history()).toBe(initial + 1); // preview did not publish a second history row
    f.db.exec('ROLLBACK');
    expect(f.db.prepare('SELECT * FROM ' + f.ownerPhysical).all()).toEqual(before);
    expect(history()).toBe(initial);
    f.row.scripts.push(
      script('AR', 'AR()', "if (ListEval_Row_ID.value==='B') throw new Error('read failed');"),
    );
    f.db.exec('BEGIN IMMEDIATE');
    expect(() => applicationList(f.db, f.list.id, {})).toThrow('read failed');
    f.db.exec('ROLLBACK');
    expect(f.db.prepare('SELECT * FROM ' + f.ownerPhysical).all()).toEqual(before);
    expect(history()).toBe(initial);
  } finally {
    if (f.db.isTransaction) f.db.exec('ROLLBACK');
    f.db.close();
  }
});

test('save rules retain live evaluator/field objects through AU and roll back after-rule failures', () => {
  const f = setup('Save', (row, owner) => {
    row.scripts = [
      script(
        'BU',
        'BR()',
        `must(Save_Row_LABEL.oldValue==='before','update baseline');
        must(owner_LABEL.oldValue==='reference','old joined row');
        var lookup=instance.createTableEvaluator('${owner.id}'); lookup.addKeyValue('ID','P');
        must(lookup.next(),'evaluator next'); instance.setVariant('lookup',lookup);
        Save_Row_LABEL.setWarning('check'); Save_Row_LABEL.setEnabled(false);
        Save_Row_LABEL.setValueList(['ok','fail']);`,
      ),
      script(
        'BU',
        'AR()',
        `must(!Save_Row_LABEL.isEnabled(),'enabled retained');
        must(Save_Row_LABEL.getWarning()==='check','warning retained');
        must(Save_Row_LABEL.getValueList()===null,'native candidate getter');
        must(Save_Row_LABEL.toJSON().valueList[1]==='fail','UI candidates retained');`,
      ),
      script(
        'AU',
        '',
        `must(Save_Row_LABEL.oldValue==='','AU replacement component baseline');
        must(Save_Row_LABEL.getWarning()==='check','AU warning');
        var lookup=instance.getVariant('lookup'); lookup.setValueOf('${owner.id}_LABEL','side effect');
        must(lookup.update()===1,'evaluator update');
        if (Save_Row_LABEL.value==='fail') throw new Error('after failure');`,
      ),
    ];
  });
  try {
    const original = f.store.applicationRecord(f.id, f.form.id, { ID: 'A' });
    const input = {
      definitionRevision: 1,
      key: original.key,
      revision: original.revision,
      values: { LABEL: 'fail' },
    };
    const history = () => Number(f.db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n);
    const count = history();
    expect(() => f.store.writeApplicationRecord(f.id, f.form.id, 'update', input)).toThrow(
      'after failure',
    );
    expect(f.db.prepare('SELECT LABEL FROM ' + f.physical + ' WHERE ID=?').get('A')!.LABEL).toBe(
      'before',
    );
    expect(
      f.db.prepare('SELECT LABEL FROM ' + f.ownerPhysical + ' WHERE ID=?').get('P')!.LABEL,
    ).toBe('reference');
    expect(history()).toBe(count);
    f.store.writeApplicationRecord(f.id, f.form.id, 'update', {
      ...input,
      values: { LABEL: 'ok' },
    });
    expect(f.db.prepare('SELECT LABEL FROM ' + f.physical + ' WHERE ID=?').get('A')!.LABEL).toBe(
      'ok',
    );
    expect(
      f.db.prepare('SELECT LABEL FROM ' + f.ownerPhysical + ' WHERE ID=?').get('P')!.LABEL,
    ).toBe('side effect');
    expect(history()).toBe(count + 2);
  } finally {
    f.db.close();
  }
});

test('list rows retain their own field objects while sharing operation variants; new requests are isolated', () => {
  const f = setup('Rows', (row) => {
    row.scripts = [
      script(
        'AR',
        'BR()',
        `var seen=instance.getVariant('seen')||[];
        seen.push(Rows_Row_LABEL); instance.setVariant('seen',seen);
        Rows_Row_LABEL.setWarning(Rows_Row_ID.value);`,
      ),
      script(
        'AR',
        'AR()',
        `var seen=instance.getVariant('seen');
        must(seen[0].value==='before','first row stable');
        must(Rows_Row_LABEL.getWarning()==='' && !Rows_Row_LABEL.isEditable(),'read-only column APIs');
        Rows_Row_TRACE.value=String(seen.length)+':'+String(sharedLoads);`,
      ),
    ];
  });
  try {
    for (let attempt = 0; attempt < 2; attempt++)
      expect(
        f.store
          .applicationList(f.id, f.list.id, {})
          .records.map((row) => row.values['Rows_Row.TRACE']),
      ).toEqual(['1:1', '2:3']);
  } finally {
    f.db.close();
  }
});

test('source palette, replacement/clear and read-only column API matrix apply to unrelated definitions', () => {
  for (const prefix of ['PaletteA', 'PaletteB']) {
    const f = setup(prefix, (row) => {
      row.scripts = [
        script(
          'AR',
          '',
          `
        ${row.id}_LABEL.setColor('orange');
        ${row.id}_LABEL.setColor('ORANGE');
        ${row.id}_LABEL.setColor('green');
        ${row.id}_LABEL.setValueList(['first','second']);
        ${row.id}_LABEL.setValueList(['replacement']);
        ${row.id}_LABEL.setWarning('note');
        ${row.id}_LABEL.setError('bad');
        ${row.id}_LABEL.setEnabled(false);
        ${row.id}_LABEL.setEditable(false);
      `,
        ),
      ];
    });
    bindSession(f.db, newRuntimeSession(f.db, f.document, 1), f.document);
    try {
      const page = applicationList(f.db, f.list.id, {});
      expect(page.records).toHaveLength(2);
      for (const row of page.records) {
        const state = row.fieldStates![f.row.id + '.LABEL']!;
        expect(state).toMatchObject({
          color: 'green',
          enabled: false,
          editable: false,
          error: '',
          warning: '',
          valueList: [],
        });
      }
      const rules = new RuleExecution(f.db, f.document, f.form.id);
      const scope = { [f.row.id + '.LABEL']: 'before' };
      try {
        rules.evaluate(
          f.row,
          f.form,
          { LABEL: 'before' },
          'AR',
          '',
          undefined,
          scope,
          undefined,
          false,
        );
        expect(rules.states(scope)[f.row.id + '_LABEL']).toMatchObject({
          color: 'green',
          enabled: false,
          editable: false,
          error: 'bad',
          warning: 'note',
          valueList: ['replacement'],
        });
        f.row.scripts = [
          script(
            'AR',
            '',
            `${f.row.id}_LABEL.setError(false);var clearError='';try{${f.row.id}_LABEL.setValueList(null);}catch(e){clearError=e.name;}instance.returnMap.put('CLEAR_ERROR',clearError);${f.row.id}_LABEL.setColor('invalid');`,
          ),
        ];
        rules.evaluate(f.row, f.form, { LABEL: 'before' }, 'AR', '', undefined, scope);
        expect(rules.states(scope)[f.row.id + '_LABEL']).toMatchObject({
          color: 'black',
          error: '',
          warning: '',
          valueList: ['replacement'],
          oldValue: null,
        });
        expect(rules.returnMap().CLEAR_ERROR).toBe('NullPointerException');
      } finally {
        rules.close();
      }
    } finally {
      f.db.close();
    }
  }
});

test('XF310 NoUpdate header and non-editable detail keys cannot be re-enabled by scripts', () => {
  const f = setup('Immutable');
  f.owner.fields.find((field) => field.id === 'LABEL')!.attributes.NoUpdate = 'T';
  const fn = newFunction('Immutable_Batch', f.owner, 'XF310');
  fn.details = [newDetail('rows', f.owner, f.row)];
  f.document.functions.push(fn);
  bindSession(f.db, newRuntimeSession(f.db, f.document, 1), f.document);
  const rules = new RuleExecution(f.db, f.document, fn.id);
  const header = { 'Immutable_Owner.ID': 'P', 'Immutable_Owner.LABEL': 'before' };
  const detail = { 'Immutable_Row.ID': 'A', 'Immutable_Row.LABEL': 'before' };
  f.owner.scripts = [
    script(
      'AR',
      '',
      `Immutable_Owner_LABEL.setEditable(true);
    if(Immutable_Owner_LABEL.isEditable()) throw new Error('NoUpdate header unlocked');`,
    ),
  ];
  f.row.scripts = [
    script(
      'AR',
      '',
      `Immutable_Row_ID.setEditable(true);
    if(Immutable_Row_ID.isEditable()) throw new Error('detail key unlocked');
    Immutable_Row_LABEL.setEditable(false); Immutable_Row_LABEL.setEditable(true);`,
    ),
  ];
  try {
    rules.evaluate(f.owner, fn, { ID: 'P', LABEL: 'before' }, 'AR', '', undefined, header);
    expect(rules.states(header).Immutable_Owner_LABEL!.editable).toBe(false);
    rules.evaluate(
      f.row,
      { ...fn, table: f.row.id },
      { ID: 'A', LABEL: 'before' },
      'AR',
      '',
      undefined,
      detail,
    );
    expect(rules.states(detail).Immutable_Row_ID!.editable).toBe(false);
    expect(rules.states(detail).Immutable_Row_LABEL!.editable).toBe(true);
  } finally {
    rules.close();
    f.db.close();
  }
});

test('XF310 referenced detail fields are editable only with PROMPT options', () => {
  const f = setup('PromptDetail');
  const fn = newFunction('PromptDetail_Batch', f.owner, 'XF310');
  fn.details = [newDetail('rows', f.owner, f.row)];
  const source = 'owner.LABEL';
  const column = { source, caption: '参照名称', options: '', visible: true };
  fn.details[0]!.columns.push(column);
  f.document.functions.push(fn);
  bindSession(f.db, newRuntimeSession(f.db, f.document, 1), f.document);
  const rules = new RuleExecution(f.db, f.document, fn.id);
  try {
    for (const [options, expected] of [
      ['', false],
      ['PROMPT_LIST', true],
      ['PROMPT_CALL(Search)', true],
    ] as const) {
      column.options = options;
      const scope = { [source]: 'reference', 'PromptDetail_Row.ID': 'A' };
      rules.evaluate(f.row, { ...fn, table: f.row.id }, { ID: 'A' }, 'AR', '', undefined, scope);
      expect(rules.states(scope).owner_LABEL?.editable).toBe(expected);
      rules.resetEditable(scope);
      expect(rules.states(scope).owner_LABEL?.editable).toBe(expected);
      rules.evaluate(f.row, { ...fn, table: f.row.id }, { ID: 'A' }, 'AR', '', undefined, scope);
    }
  } finally {
    rules.close();
    f.db.close();
  }
});

test('screen and evaluator field controls preserve the original differences and clear behavior', () => {
  const reference = JSON.parse(
    readFileSync(
      new URL('../../../docs/inventory/driver-field-reference.json', import.meta.url),
      'utf8',
    ),
  );
  const f = setup('Controls');
  bindSession(f.db, newRuntimeSession(f.db, f.document, 1), f.document);
  const rules = new RuleExecution(f.db, f.document, f.form.id);
  const scope = { 'Controls_Row.LABEL': 'after' };
  f.row.scripts = [
    script(
      'AR',
      '',
      `
    function configure(field) {
      field.setOldValue('before'); field.setEditable(false); field.setEnabled(false); field.setColor('red');
      field.setValueList(['after','other']);
      field.setError('first error'); field.setError('second error'); field.setError('first error');
      field.setWarning('first warning'); field.setWarning('second warning'); field.setWarning('first warning');
    }
    configure(Controls_Row_LABEL);
    var screen=Controls_Row_LABEL;
    instance.returnMap.put('SCREEN_CONTROLS',JSON.stringify({value:screen.value,oldValue:screen.oldValue,changed:screen.isValueChanged(),editable:screen.isEditable(),enabled:screen.isEnabled(),color:screen.getColor(),valueList:screen.getValueList(),error:screen.getError(),warning:screen.getWarning()}));
    var evaluator=instance.createTableEvaluator('Controls_Row');
    var field=evaluator.getFieldOf('Controls_Row_LABEL'); field.value='after'; configure(field);
    var result={value:field.value,oldValue:field.oldValue,changed:field.isValueChanged(),editable:field.isEditable(),enabled:field.isEnabled(),color:field.getColor(),valueList:field.getValueList(),error:field.getError(),warning:field.getWarning()};
    Controls_Row_TRACE.value=JSON.stringify(result);
  `,
    ),
  ];
  try {
    const values = rules.evaluate(
      f.row,
      f.form,
      { LABEL: 'after' },
      'AR',
      '',
      undefined,
      scope,
      undefined,
      false,
    );
    const {
      changed: _changed,
      oldValue: _old,
      valueList: _list,
      ...expected
    } = reference.binary.fieldControls.field;
    expect(JSON.parse(String(rules.returnMap().SCREEN_CONTROLS))).toEqual(
      reference.binary.fieldControls.field,
    );
    expect(rules.states(scope).Controls_Row_LABEL).toMatchObject({
      ...expected,
      oldValue: null,
      valueList: ['after', 'other'],
    });
    expect(reference.pinned.fieldControls.field.oldValue).toBe('before');
    expect(reference.pinned.fieldControls.field.valueList).toEqual(['after', 'other']);
    expect(JSON.parse(values.TRACE!)).toEqual(reference.binary.evaluatorFieldControls.field);
    expect(reference.binary.evaluatorFieldControls).toEqual(
      reference.pinned.evaluatorFieldControls,
    );
    f.row.scripts = [
      script(
        'AR',
        '',
        `Controls_Row_LABEL.setError(false);var clearError='';try{Controls_Row_LABEL.setValueList(null);}catch(e){clearError=e.name;}
      instance.returnMap.put('SCREEN_CLEARED',JSON.stringify({error:Controls_Row_LABEL.getError(),warning:Controls_Row_LABEL.getWarning(),valueList:Controls_Row_LABEL.getValueList(),clearListError:clearError}));
      field.setError(false); field.setValueList(null);
      Controls_Row_TRACE.value=JSON.stringify({error:field.getError(),warning:field.getWarning(),valueList:field.getValueList()});`,
      ),
    ];
    const cleared = rules.evaluate(f.row, f.form, values, 'AR', '', undefined, scope);
    expect(rules.states(scope).Controls_Row_LABEL).toMatchObject({
      error: '',
      warning: '',
      invalid: false,
      valueList: ['after', 'other'],
      oldValue: null,
    });
    expect(JSON.parse(String(rules.returnMap().SCREEN_CLEARED))).toEqual(
      reference.binary.fieldControls.cleared,
    );
    // Historical direct-Java Boolean clear is context, not the W12 guest binding.
    expect(reference.binary.evaluatorFieldControls.cleared.warning).toBe('');
    expect(JSON.parse(cleared.TRACE!)).toEqual({
      ...reference.binary.evaluatorFieldControls.cleared,
      warning: reference.binary.evaluatorFieldControls.field.warning,
    });
  } finally {
    rules.close();
    f.db.close();
  }
});
