import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  newField,
  newTable,
  type ApplicationDefinition,
  type ExecutionState,
  type ExecutionReply,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import reference from '../../../docs/inventory/driver-session-scalars-1113a-reference.json';
import {
  o09SessionScalar,
  scalarRecordedDifferences,
} from '../../../tests/fixtures/o09-session-scalars';
import { inputPromptFixture } from '../../../tests/fixtures/prompt-exchange';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { RuleExecution } from './application-rule-execution';
import { bindSession, newRuntimeSession, type RuntimeSession } from './application-session';
import { isTerminalHostError } from './errors';

const stores: ProjectStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) {
    await store.closeExecutions();
    rmSync(store.root, { recursive: true, force: true });
  }
});
function setup(definition: ApplicationDefinition) {
  const document = definition.documents[0]!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'fix-b-review-')));
  stores.push(store);
  const id = store.create({ name: 'Independent review regressions' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const table = (logical: string) => q(physicalTable(db, document.id, logical));
  const snapshot = () => ({
    tables: document.tables.map((t) =>
      db.prepare('SELECT * FROM ' + table(t.id) + ' ORDER BY rowid').all(),
    ),
    history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
    versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
  });
  const start = (fn: string) =>
    store.startExecution(
      id,
      fn,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
  const reply = (s: ExecutionState, input: Partial<ExecutionReply> = {}) =>
    store.replyExecution(
      id,
      s.id,
      { stepId: s.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  return { document, store, id, db, table, snapshot, start, reply };
}
function scalarModel(imported: boolean, name: string) {
  return o09SessionScalar(
    imported,
    reference.binary.scalarApiCases.find((c) => c.case === name)!,
  );
}
function seed(h: ReturnType<typeof setup>, model: ReturnType<typeof scalarModel>) {
  for (const entry of model.seeds)
    for (const row of entry.rows) {
      const fields = model.document.tables.find((t) => t.id === entry.table)!.fields;
      const keys = Object.keys(row).filter((k) => fields.some((f) => f.id === k));
      h.db
        .prepare(
          'INSERT INTO ' +
            h.table(entry.table) +
            '(' +
            keys.map(q).join(',') +
            ') VALUES(' +
            keys.map(() => '?').join(',') +
            ')',
        )
        .run(...keys.map((k) => row[k]!));
    }
  for (let sql of model.changes) {
    for (const table of model.document.tables)
      sql = sql.replace(new RegExp('\\b' + table.id + '\\b', 'g'), h.table(table.id));
    h.db.exec(sql);
  }
}
for (const imported of [false, true]) {
  for (const name of scalarRecordedDifferences)
    for (const dynamic of [false, true])
      test(`RV-FIX-1113b-1111A-01 ${name} cannot hide refusal/commit dynamic=${dynamic} imported=${imported}`, async () => {
        const model = scalarModel(imported, name),
          ledger = newTable('PendingLedger', 'Pending ledger');
        ledger.fields = [
          { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
          { ...newField('NOTE', 'Note'), size: 64 },
        ];
        ledger.keys = [{ type: 'PK', fields: ['ID'] }];
        model.document.tables.push(ledger);
        const refusal = `try{${reference.binary.scalarApiCases.find((c) => c.case === name)!.webExpression};}catch(e){try{instance.commit();}catch(again){}}`;
        model.root.scripts[0]!.text = `var op=instance.createTableOperator('Insert','${ledger.id}');op.setValueOf('ID',1);op.setValueOf('NOTE','pending');op.execute();session.setAttribute('BEFORE_REFUSAL','retained');try{${dynamic ? 'instance.executeScript(' + JSON.stringify(refusal) + ');' : refusal}}catch(outer){}try{instance.commit();}catch(finalCommit){}instance.returnMap.put('HIDDEN',true);`;
        const h = setup(model.definition);
        try {
          seed(h, model);
          const before = h.snapshot();
          const state = await h.start(model.root.id);
          expect(state.status, state.error).toBe('failed');
          expect(state.error).toMatch(/未対応/);
          expect(state.commits).toBe(0);
          expect(state.outputs ?? []).toEqual([]);
          expect(state.result?.HIDDEN).toBeUndefined();
          expect(h.snapshot()).toEqual(before);
          expect(h.store.activeApplication(h.id, 'owner').session.attributes).toMatchObject({
            BEFORE_REFUSAL: 'retained',
          });
          expect(h.store.executionState(h.id, state.id, 'owner')).toEqual(state);
        } finally {
          h.db.close();
        }
      });

  for (const name of scalarRecordedDifferences)
    test(`RV-FIX-1113b-1111A-01 synchronous sticky refusal ${name} imported=${imported}`, () => {
      const model = scalarModel(imported, name),
        h = setup(model.definition);
      const session = newRuntimeSession(h.db, model.document, 1);
      bindSession(h.db, session, model.document);
      const rules = new RuleExecution(h.db, model.document, model.root.id);
      let commits = 0;
      rules.enableSyncControl(
        () => {
          commits++;
          h.db.exec('COMMIT');
        },
        () => {},
      );
      try {
        seed(h, model);
        const before = h.snapshot();
        h.db.exec('BEGIN');
        const run = (text: string) =>
          rules.run(
            [{ id: 'terminal', name: 'terminal', event: '', phase: '', attributes: {}, text }],
            'terminal',
          );
        const table = model.document.tables[0]!;
        const expression = reference.binary.scalarApiCases.find(
          (c) => c.case === name,
        )!.webExpression;
        let failure: unknown;
        try {
          run(
            `var op=instance.createTableOperator('Update','${table.id}');op.addKeyValue('ENTRY',1);op.setValueOf('TXVALUE','pending');op.execute();session.setAttribute('BEFORE_REFUSAL','retained');try{${expression};}catch(e){try{instance.commit();}catch(again){}}`,
          );
        } catch (error) {
          failure = error;
        }
        expect(isTerminalHostError(failure)).toBe(true);
        expect(() => run('try{instance.commit();}catch(e){}')).toThrow('未対応');
        expect(commits).toBe(0);
        h.db.exec('ROLLBACK');
        expect(h.snapshot()).toEqual(before);
        expect(session.attributes).toEqual({ BEFORE_REFUSAL: 'retained' });
      } finally {
        rules.close();
        if (h.db.isTransaction) h.db.exec('ROLLBACK');
        h.db.close();
      }
    });

  for (const missing of ['VLRATES', 'VLRATEB', 'VLRATEM'])
    test(`RV-FIX-1113b-1111A-02 rates read middle then selected; missing ${missing} imported=${imported}`, async () => {
      const model = scalarModel(imported, 'annual-buy');
      model.document.functions = [model.root];
      for (const attr of ['ExchangeRateAnnualTable', 'ExchangeRateMonthlyTable']) {
        const t = model.document.tables.find((t) => t.id === model.document.attributes[attr])!;
        t.fields = t.fields.filter((f) => f.id !== missing);
      }
      model.root.scripts[0]!.text = `instance.returnMap.put('VALUES',[session.getAnnualExchangeRate('EUR',2028,'TTB'),session.getAnnualExchangeRate('EUR',2028,'other'),session.getMonthlyExchangeRate('EUR',2028,1,'TTB'),session.getMonthlyExchangeRate('EUR',2028,1,'TTS')]);`;
      const h = setup(model.definition);
      try {
        seed(h, model);
        const before = h.snapshot();
        const state = await h.start(model.root.id);
        expect(state.status, state.error).toBe('completed');
        expect(state.result!.VALUES).toEqual(
          missing === 'VLRATES'
            ? [1.5, 1.125, 1.75, 0]
            : missing === 'VLRATEB'
              ? [1.125, 1.125, 0, 3.125]
              : [0, 0, 0, 0],
        );
        expect(h.snapshot()).toEqual(before);
      } finally {
        h.db.close();
      }
    });

  test(`RV-FIX-1113b-1111A-03 synchronous date bridge distinguishes undefined/null imported=${imported}`, () => {
    const model = scalarModel(imported, 'annual-buy'),
      h = setup(model.definition);
    bindSession(h.db, newRuntimeSession(h.db, model.document, 1), model.document);
    const rules = new RuleExecution(h.db, model.document, model.root.id);
    try {
      rules.run(
        [
          {
            id: 'dates',
            name: 'dates',
            event: '',
            phase: '',
            attributes: {},
            text: `var nullRefused=false;try{session.formatDate(null,'jp10');}catch(e){nullRefused=true;}instance.returnMap.put('DATES',[session.formatDate(),session.formatDate(undefined,'jp10'),session.formatDate('0000-01-01','jp10'),session.formatDate('2028-02/29','jp10')]);instance.returnMap.put('NULL_REFUSED',nullRefused);`,
          },
        ],
        'dates',
      );
      expect(rules.returnMap()).toMatchObject({ DATES: ['', '', '', ''], NULL_REFUSED: true });
    } finally {
      rules.close();
      h.db.close();
    }
  });

  for (const input of [
    undefined,
    '2028-02/29',
    '2028/02-29',
    '2028/02/29 -03:00',
    'not a date',
    '0000-01-01',
  ])
    test(`RV-FIX-1113b-1111A-03 mixed/precedence date ${input} stays empty under ADR0009 imported=${imported}`, async () => {
      const model = scalarModel(imported, 'annual-buy');
      model.root.scripts[0]!.text = `instance.returnMap.put('VALUE',session.formatDate(${JSON.stringify(input)},'jp10'));`;
      const h = setup(model.definition);
      try {
        const before = h.snapshot(),
          state = await h.start(model.root.id);
        expect(state.status, state.error).toBe('completed');
        expect(state.result?.VALUE).toBe('');
        expect(h.snapshot()).toEqual(before);
      } finally {
        h.db.close();
      }
    });

  for (const cancel of ['dialog', 'run'])
    test(`RV-FIX-1113b-1111A-04 empty LISTBOX retained prompt PUT preserves draft/wait; ${cancel} cancel imported=${imported}`, async () => {
      let definition = inputPromptFixture('RetainedEmpty');
      const doc = definition.documents[0]!,
        root = doc.functions.find((f) => f.type === 'XF000')!,
        child = doc.functions.filter((f) => f.type === 'XF000')[1]!,
        table = doc.tables[0]!;
      root.scripts[0]!.text = `var op=instance.createTableOperator('Insert','${table.id}');op.setValueOf('ID',1);op.setValueOf('TITLE','pending');op.execute();session.setAttribute('PARENT_RAN','retained');var d=session.getInputDialog();var trigger=d.addField('Draft','ALPHA',0,'draft');trigger.setSize(80);trigger.setValue('original');var empty=d.addField('No choice','LISTBOX',0,'empty');trigger.setPrompter('${child.id}','empty','VALUE','','');var result=d.request('Retained empty prompt');instance.returnMap.put('DRAFT',trigger.getValue());instance.returnMap.put('REQUEST',result);instance.rollback();`;
      child.scripts[0]!.text = `session.setAttribute('CHILD_RAN','unexpected');throw Error('child must never start');`;
      if (imported) {
        const parsed = importLegacyFiles({
          name: 'Imported retained empty prompt',
          files: [
            {
              name: 'empty.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(doc)).toString('base64'),
            },
          ],
        });
        definition = applicationFromLegacy(
          parsed.bundle,
          Object.fromEntries(parsed.sources.map((s) => [s.document.id, s.tree])),
        );
      }
      const h = setup(definition);
      try {
        const before = h.snapshot();
        const publishedBefore = h.store.activeApplication(h.id, 'owner').session.attributes;
        let state = await h.start(root.id);
        expect(state.status, state.error).toBe('waiting');
        const entry = (
          Reflect.get(h.store, 'executions') as Map<string, { execution: object }>
        ).get(state.id)!;
        const owned = Reflect.get(entry.execution, 'db') as ReturnType<typeof openDatabase>;
        const pendingRows = () =>
          owned.prepare('SELECT ID,TITLE FROM ' + h.table(table.id) + ' ORDER BY ID').all();
        const pending = pendingRows();
        expect(pending).toHaveLength(1);
        expect(h.snapshot()).toEqual(before);
        const sent = state,
          input = {
            action: 'inputPrompt' as const,
            source: '0',
            values: { '0': 'edited draft', '1': null },
          };
        state = await h.reply(sent, input);
        expect(await h.reply(sent, input)).toEqual(state);
        expect(state.status, state.error).toBe('waiting');
        expect(state.pending!.dialog.title).toBe('Retained empty prompt');
        expect(state.pending!.dialog.message).toContain('候補');
        expect(state.pending!.dialog.fields[0]!.value).toBe('edited draft');
        expect(state.pending!.dialog.fields[1]!.value).toBeNull();
        expect(h.store.executionState(h.id, state.id, 'owner')).toEqual(state);
        expect(pendingRows()).toEqual(pending);
        expect(h.snapshot()).toEqual(before);
        expect(state.commits).toBe(0);
        expect(state.outputs ?? []).toEqual([]);
        const liveSession = Reflect.get(entry.execution, 'session') as RuntimeSession;
        expect(liveSession.attributes).toEqual({ PARENT_RAN: 'retained' });
        // A retained wait does not publish live Session memory to a separate request.
        expect(h.store.activeApplication(h.id, 'owner').session.attributes).toEqual(
          publishedBefore,
        );
        expect(state.logs.join('\n')).not.toContain(child.id + ' を開始');
        const done =
          cancel === 'dialog'
            ? await h.reply(state, { cancel: true })
            : await h.store.cancelExecution(h.id, state.id, 'owner');
        expect(done.status, done.error).toBe(cancel === 'dialog' ? 'completed' : 'cancelled');
        if (cancel === 'dialog')
          expect(done.result).toMatchObject({ DRAFT: 'edited draft', REQUEST: -1 });
        expect(h.snapshot()).toEqual(before);
        expect(h.store.activeApplication(h.id, 'owner').session.attributes).toEqual({
          PARENT_RAN: 'retained',
        });
        expect(done.outputs ?? []).toEqual([]);
      } finally {
        h.db.close();
      }
    });
}
