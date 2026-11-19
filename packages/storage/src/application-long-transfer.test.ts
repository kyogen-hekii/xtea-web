import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDetail, newDocument, newField, newFunction, newTable } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { RuleExecution } from './application-rule-execution';
import { bindSession, newRuntimeSession } from './application-session';

// XF100's boxed Long survives both rule VMs and returnMap replacement; neither path
// substitutes the rounded JS arithmetic value for the original SQL integer identity.
test.each(['XF200', 'XF300'] as const)(
  'XF100 COLUMNS → %s returns exact boxed Long',
  async (kind) => {
    const document = newDocument('runtime', 'LongFrame', 'Long frame');
    const table = newTable('LongRows', 'Long rows');
    table.fields = [
      { ...newField('ID', 'ID'), type: 'BIGINT', nullable: false },
      newField('LABEL', 'Label'),
    ];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    const child = newFunction('LongChild', table, kind);
    if (kind === 'XF300') {
      const lines = newTable('LongLines', 'Lines');
      lines.fields = [
        { ...newField('RID', 'Parent'), type: 'BIGINT', nullable: false },
        { ...newField('SEQ', 'Sequence'), type: 'INTEGER', nullable: false },
      ];
      lines.keys = [{ type: 'PK', fields: ['RID', 'SEQ'] }];
      const detail = newDetail('line', table, lines);
      detail.headerFields = ['ID'];
      detail.keyFields = ['RID'];
      child.details = [detail];
      document.tables.push(table, lines);
    } else document.tables.push(table);
    child.scripts = [
      {
        id: 'boxed',
        name: 'boxed',
        event: kind === 'XF300' ? 'AR' : 'BR',
        phase: '',
        attributes: {},
        text: `
      var n=instance.parmMap.get('LongRows.ID');
      if(typeof n!=='object' || String(n)!=='9007199254740993' || n+0!==9007199254740992)
        throw Error('Long box was lost');
      if(JSON.stringify(n)!=='9007199254740993' || JSON.stringify({n:n})!=='{"n":9007199254740993}')
        throw Error('exact Long JSON was lost');
      instance.returnMap.put('COPIED',n);
      instance.returnMap.put('RETURN_TO','OUTER');
    `,
      },
    ];
    const list = newFunction('LongList', table, 'XF100');
    list.attributes.ParmType = 'COLUMNS';
    list.attributes.DetailFunction = child.id;
    document.functions = [list, child];
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-longframe-')));
    const id = store.create({ name: 'longframe' }).id;
    store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
    store.applyApplication(id, 1, document.id);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    const physical = quoteIdentifier(physicalTable(db, document.id, table.id));
    db.prepare('INSERT INTO ' + physical + ' (ID,LABEL) VALUES (?,?)').run(
      '9007199254740993',
      'keep',
    );
    db.close();
    const state = await store.startExecution(
      id,
      list.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    const page = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
    const row = page.records[0]!;
    const waiting = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        selection: { key: row.key, revision: row.revision },
        values: {},
      },
      'owner',
    );
    expect(waiting.status, waiting.error).toBe('waiting');
    expect(waiting.pending?.dialog.kind).toBe(kind === 'XF300' ? 'header' : 'record');
    const done = await store.replyExecution(
      id,
      state.id,
      { stepId: waiting.pending!.stepId, cancel: true, values: {} },
      'owner',
    );
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.COPIED).toEqual({ $xteaLong: '9007199254740993' });
    const verify = openDatabase(join(store.root, id, 'data.sqlite3'));
    expect(
      (
        verify.prepare('SELECT CAST(ID AS TEXT) AS exact FROM ' + physical).get() as {
          exact: string;
        }
      ).exact,
    ).toBe('9007199254740993');
    const boxed = { $xteaLong: '9007199254740993' };
    bindSession(verify, newRuntimeSession(verify, document, 1), document);
    const rules = new RuleExecution(verify, document, child.id, { VALUE: boxed });
    expect(rules.parameterMap().VALUE).toEqual(boxed);
    rules.reconcileChildParameters(rules.parameterMap(), rules.mapGraph(), rules.mapGraph());
    expect(rules.parameterMap().VALUE).toEqual(boxed);
    rules.mergeReturnMap({ VALUE: boxed });
    expect(rules.returnMap().VALUE).toEqual(boxed);
    rules.close();
    verify.close();
  },
);
