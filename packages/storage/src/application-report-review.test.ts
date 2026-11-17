import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ExecutionState, ScriptParameters } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { reportFixture, reportRule } from '../../../tests/fixtures/report-pdf';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';

function harness(change: (f: ReturnType<typeof reportFixture>) => void) {
  const f = reportFixture('Review');
  change(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-report-review-')));
  const id = store.create({ name: 'Report review' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (functionId = f.root.id, parameters: ScriptParameters = {}) =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters,
      },
      'owner',
    );
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: f.document.tables.map((t) => {
          const stmt = db.prepare(
            'SELECT * FROM ' + quote(physicalTable(db, f.document.id, t.id)) + ' ORDER BY rowid',
          );
          stmt.setReadBigInts(true);
          return stmt.all();
        }),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const pdf = (state: ExecutionState) =>
    store.executionOutput(id, state.id, state.outputs![0]!.id, 'owner');
  const seed = (key = 'one', title = 'Exact selected row') =>
    store.writeApplicationRecord(id, f.edit.id, 'create', {
      definitionRevision: 1,
      values: { KEY: key, TITLE: title },
    });
  return { ...f, store, id, start, snapshot, pdf, seed };
}

for (const mode of [
  'save',
  'preview',
  'lateFailure',
  'outerPreview',
  'rollback',
  'commitThenRollback',
] as const) {
  test(`RV01: report output belongs to evaluator atomic owner: ${mode}`, async () => {
    const f = harness((f) => {
      f.lookup.scripts = [
        reportRule(
          'callReport',
          'BC',
          'BR()',
          `
        if (${f.lookup.id}_CODE.value === 'E') {
          instance.parmMap.put('KEY','one');
          instance.callFunction('${f.report.id}');
          session.setAttribute('ReportOutput',instance.returnMap.get('OUTPUT_ID'));
        }
        if (${f.lookup.id}_CODE.value === 'OUTER') {
          var nested=instance.createTableEvaluator('${f.lookup.id}');
          nested.setValueOf('${f.lookup.id}_CODE','E'); nested.insert();
        }
      `,
        ),
        reportRule(
          'late',
          'AC',
          '',
          mode === 'lateFailure' ? `throw Error('late evaluator failure');` : '',
        ),
      ];
      f.table.scripts.push(
        reportRule(
          'sideEffect',
          'AR',
          'AR()',
          `
        var op=instance.createTableOperator('Insert','${f.lookup.id}');
        op.setValueOf('CODE','SIDE');op.setValueOf('LABEL','report effect');op.execute();
        session.setAttribute('ReportEffect','pending');
      `,
        ),
      );
      f.root.scripts[0]!.text = `
        var ev=instance.createTableEvaluator('${f.lookup.id}');
        ev.setValueOf('${f.lookup.id}_CODE','${mode === 'outerPreview' ? 'OUTER' : 'E'}');
        try { var count=ev.insert(${['preview', 'outerPreview'].includes(mode)}); instance.returnMap.put('COUNT',count); }
        catch(e) { instance.returnMap.put('ERROR',e.message); }
        instance.returnMap.put('EVALUATOR_OUTPUT',session.getAttribute('ReportOutput'));
        ${['save', 'commitThenRollback'].includes(mode) ? 'instance.commit();' : ''}
        ${['rollback', 'commitThenRollback'].includes(mode) ? 'instance.rollback();' : ''}
      `;
    });
    f.seed();
    const before = f.snapshot();
    const done = await f.start();
    expect(done.status, done.error).toBe('completed');
    const committed = ['save', 'commitThenRollback'].includes(mode);
    expect(done.commits).toBe(committed ? 1 : 0);
    if (committed) {
      expect(done.result?.COUNT, JSON.stringify(done.result)).toBe(1);
      expect(done.outputs).toHaveLength(1);
      expect((await inspectPdf(f.pdf(done).bytes)).text).toContain('Exact selected row');
      const after = f.snapshot();
      expect(after.tables[1]).toHaveLength(2);
      expect(after.history).toHaveLength(before.history.length + 2);
      expect(after.versions).toHaveLength(before.versions.length + 2);
      expect(f.store.activeApplication(f.id, 'owner').session.attributes.ReportEffect).toBe(
        'pending',
      );
    } else {
      expect(done.outputs ?? []).toEqual([]);
      expect(f.snapshot()).toEqual(before);
      expect(f.store.activeApplication(f.id, 'owner').session.attributes.ReportEffect).toBe(
        'pending',
      );
      if (mode === 'lateFailure') expect(done.result?.ERROR).toBe('late evaluator failure');
      else expect(done.result?.COUNT).toBe(mode === 'rollback' ? 1 : 0);
      if (mode === 'rollback') {
        expect(done.result?.EVALUATOR_OUTPUT).toEqual(expect.any(String));
        expect(() =>
          f.store.executionOutput(f.id, done.id, String(done.result?.EVALUATOR_OUTPUT), 'owner'),
        ).toThrow('出力ファイルが見つかりません');
      }
    }
  });
}

test('RV07: shared rollback removes only uncommitted outputs, rows, audit, versions and Session', async () => {
  const f = harness((f) => {
    f.lookup.scripts = [
      reportRule(
        'report',
        'BC',
        'BR()',
        `
      if (${f.lookup.id}_CODE.value === 'FIRST' || ${f.lookup.id}_CODE.value === 'SECOND') {
        instance.parmMap.put('KEY','one'); instance.callFunction('${f.report.id}');
        session.setAttribute('ReportOutput',instance.returnMap.get('OUTPUT_ID'));
      }
    `,
      ),
    ];
    f.table.scripts.push(
      reportRule(
        'effect',
        'AR',
        'AR()',
        `
      var mode=session.getAttribute('Mode');
      ${f.table.id}_TITLE.setValue(mode);
      var op=instance.createTableOperator('Insert','${f.lookup.id}');
      op.setValueOf('CODE','SIDE_'+mode);op.setValueOf('LABEL',mode);op.execute();
      session.setAttribute('ReportEffect',mode);
    `,
      ),
    );
    f.root.scripts[0]!.text = `
      var counts={},outputs={};
      for (var mode of ['FIRST','SECOND']) {
        session.setAttribute('Mode',mode);
        var ev=instance.createTableEvaluator('${f.lookup.id}');
        ev.setValueOf('${f.lookup.id}_CODE',mode);
        counts[mode]=ev.insert();
        outputs[mode]=session.getAttribute('ReportOutput');
        if (mode==='FIRST') instance.commit(); else instance.rollback();
      }
      for (var mode of ['FIRST','SECOND']) {
        instance.returnMap.put('COUNT_'+mode,counts[mode]);
        instance.returnMap.put('OUTPUT_'+mode,outputs[mode]);
      }
    `;
  });
  f.seed();
  const before = f.snapshot();
  const done = await f.start();
  expect(done.status, done.error).toBe('completed');
  expect(done.commits).toBe(1);
  expect(done.result?.COUNT_FIRST).toBe(1);
  expect(done.result?.COUNT_SECOND).toBe(1);
  expect(done.outputs).toHaveLength(1);
  expect(done.outputs![0]!.id).toBe(done.result?.OUTPUT_FIRST);
  expect((await inspectPdf(f.pdf(done).bytes)).text).toContain('FIRST');
  expect(() =>
    f.store.executionOutput(f.id, done.id, String(done.result?.OUTPUT_SECOND), 'owner'),
  ).toThrow('出力ファイルが見つかりません');
  const after = f.snapshot();
  expect(after.tables[0]).toEqual(before.tables[0]);
  expect(after.tables[1]!.map((row) => row.CODE).sort()).toEqual(['FIRST', 'SIDE_FIRST']);
  expect(after.history).toHaveLength(before.history.length + 2);
  expect(after.versions).toHaveLength(before.versions.length + 2);
  const attributes = f.store.activeApplication(f.id, 'owner').session.attributes;
  expect(attributes.Mode).toBe('SECOND');
  expect(attributes.ReportEffect).toBe('SECOND');
  expect(attributes.ReportOutput).toBe(done.result?.OUTPUT_SECOND);
});

for (const caller of ['direct', 'common', 'columns'] as const) {
  test(`RV02: ${caller} boxed Long report key selects exact SQL identity`, async () => {
    const f = harness((f) => {
      f.table.fields[0]!.type = 'BIGINT';
      f.root.scripts[0]!.text = `instance.callFunction('${f.report.id}');`;
      const list = f.document.functions.find((fn) => fn.type === 'XF100')!;
      list.attributes.ParmType = 'COLUMNS';
      list.attributes.DetailFunction = f.report.id;
    });
    f.seed('9007199254740993');
    f.store.writeApplicationRecord(f.id, f.edit.id, 'create', {
      definitionRevision: 1,
      values: { KEY: '9007199254740992', TITLE: 'Wrong rounded row' },
    });
    const before = f.snapshot();
    let done = await f.start(
      caller === 'direct' ? f.report.id : caller === 'common' ? f.root.id : 'Review_List',
      { KEY: { $xteaLong: '9007199254740993' } },
    );
    if (caller === 'columns') {
      const rows = f.store.queryExecution(f.id, done.id, done.pending!.stepId, {}, 'owner');
      const row = rows.records.find((r) => r.key.KEY === '9007199254740993')!;
      done = await f.store.replyExecution(
        f.id,
        done.id,
        {
          stepId: done.pending!.stepId,
          cancel: false,
          selection: { key: row.key, revision: row.revision },
          values: {},
        },
        'owner',
      );
      expect(done.outputs).toBeUndefined(); // The parent is still waiting; files are not public yet.
      done = await f.store.replyExecution(
        f.id,
        done.id,
        { stepId: done.pending!.stepId, cancel: true, values: {} },
        'owner',
      );
    }
    expect(done.status, done.error).toBe('completed');
    const text = (await inspectPdf(f.pdf(done).bytes)).text;
    expect(text).toContain('Exact selected row');
    expect(text).not.toContain('Wrong rounded row');
    expect(f.snapshot()).toEqual(before);
  });
}

for (const value of [null, '', 0]) {
  test(`RV03: qualified primary key presence wins for ${JSON.stringify(value)}`, async () => {
    const f = harness((f) => {
      f.root.scripts[0]!.text = '';
    });
    f.seed();
    f.seed('0', 'Zero selected row');
    const done = await f.start(f.report.id, { 'Review_Document.KEY': value, KEY: 'one' });
    expect(done.status).toBe(value === 0 ? 'completed' : 'failed');
    if (value !== 0) expect(done.outputs).toBeUndefined();
    else expect((await inspectPdf(f.pdf(done).bytes)).text).toContain('Zero selected row');
  });
  test(`RV03: qualified reference value presence wins for ${JSON.stringify(value)}`, async () => {
    const f = harness((f) => {
      // The value is visible at primary BR before the reference SQL read.
      f.table.scripts[0]!.text += `instance.returnMap.put('REFERENCE_INPUT',party_LABEL.getValue());`;
    });
    const done = await f.start(f.root.id, { 'party.LABEL': value, LABEL: 'fallback' });
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.REFERENCE_INPUT).toBe(value == null ? '' : String(value));
  });
}

for (const mention of [
  '',
  '// party_LABEL getFieldObjectByID\n',
  '/* party_LABEL getFieldObjectByID */',
  `var note='party_LABEL getFieldObjectByID';`,
  'var note=`party_LABEL getFieldObjectByID`;',
  'var note=`\\${party_LABEL.value} getFieldObjectByID`;',
  'var note=`${/* party_LABEL getFieldObjectByID } */ "literal"}`;',
  'var note=/party_LABEL|getFieldObjectByID/;',
  'var note=`${/[}]/.test("}") /* party_LABEL getFieldObjectByID */}`;',
  'party_LABEL.getValue();',
]) {
  test(`RV04: only executable reference mentions enable rules: ${JSON.stringify(mention)}`, async () => {
    const f = harness((f) => {
      f.report.phrases![1]!.attributes.Value = `&DataSource(${f.table.id}.TITLE)`;
      f.table.scripts[0]!.text += '\n' + mention;
      for (const phase of ['BR(party)', 'AR(party)'])
        f.table.scripts.find((s) => s.phase === phase)!.text += `
        var op=instance.createTableOperator('Insert','${f.lookup.id}');
        op.setValueOf('CODE','${phase}');op.setValueOf('LABEL','side effect');op.execute();`;
    });
    const done = await f.start();
    expect(done.status, done.error).toBe('completed');
    const active = mention === 'party_LABEL.getValue();';
    expect(done.result?.EVENTS).toBe(active ? 'BR|BR()|BR(party)|AR(party)|AR()' : 'BR|BR()|AR()');
    const after = f.snapshot();
    expect(after.tables[1]).toHaveLength(active ? 3 : 1);
    expect(after.history).toHaveLength(active ? 4 : 2);
    expect(after.versions).toHaveLength(active ? 4 : 2);
  });
}

for (const expression of [
  '`${party_LABEL.value}`',
  '`raw party_UNUSED ${({label: `${party_LABEL.getValue()}`}).label}`',
  '`${/[}]/.test("}") ? party_LABEL.value : ""}`',
  '`${/\\}\\//.test("}/") ? /* comment } party_UNUSED */ party_LABEL.value : ""}`',
  '`${/[}\\/\\\\]/.test("}") ? party_LABEL.value : ""}`',
  '`${(12 / 3 / 2 === 2) ? party_LABEL.value : ""}`',
  '`${(() => { let n=12; n /= 3; return n / 2 === 2 ? party_LABEL.value : ""; })()}`',
  '`${(() => { if (true) /[}]/.test("}"); return party_LABEL.value; })()}`',
  '`${(() => { function noop() {} /[}]/.test("}"); return party_LABEL.value; })()}`',
  '`${((function(){}) / 1 / 2, party_LABEL.value)}`',
  '`${/[}]/.test("}") ? party_L\\u0041BEL.value : ""}`',
  '`${(12 / /* comment } */ 3) / (/[}]/.test("}") ? 2 : 1) === 2 ? party_LABEL.value : ""}`',
]) {
  test(`RV08: template interpolation alone activates reference reads: ${expression}`, async () => {
    const f = harness((f) => {
      f.report.phrases![1]!.attributes.Value = `&DataSource(${f.table.id}.TITLE)`;
      f.table.scripts.find((s) => s.phase === 'AR()')!.text +=
        `instance.returnMap.put('LABEL', ${expression});`;
    });
    const done = await f.start();
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.LABEL).toBe(
      expression.startsWith('`raw') ? 'raw party_UNUSED Reference party' : 'Reference party',
    );
    expect(done.result?.EVENTS).toBe('BR|BR()|BR(party)|AR(party)|AR()');
    expect((await inspectPdf(f.pdf(done).bytes)).text).toContain('Uncommitted record');
  });
}

for (const [name, operator] of Object.entries({
  black: '0 0 0 rg',
  red: '1 0 0 rg',
  blue: '0 0 1 rg',
  green: `0 ${178 / 255} 0 rg`,
  orange: `${178 / 255} ${140 / 255} 0 rg`,
  magenta: '1 0 1 rg',
})) {
  test(`RV06: native ${name} field color survives in PDF color operators`, async () => {
    const f = harness((f) =>
      f.table.scripts.push(
        reportRule('color', 'AR', 'AR()', `${f.table.id}_TITLE.setColor('${name}');`),
      ),
    );
    const done = await f.start();
    expect(done.status, done.error).toBe('completed');
    expect((await inspectPdf(f.pdf(done).bytes)).operators.join('')).toContain(operator);
  });
}
