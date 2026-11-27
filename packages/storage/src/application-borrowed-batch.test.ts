import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { newDocument, newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { ProjectStore } from './index';
import { bindTransactionGuard, openDatabase } from './sqlite';
import { FIXED_WHERE_ALIAS } from './application-fixed-where';
import { StorageError } from './errors';
import { bindSession, newRuntimeSession } from './application-session';
import { physicalTable, quoteIdentifier } from './application-store';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { BorrowedXf000Execution } from './application-execution';
import { classifyTableOperatorConstruction as classifyOperator } from './application-table-operator';

type Mode =
  | 'setter'
  | 'factory'
  | 'throw'
  | 'check'
  | 'exit'
  | 'evaluator'
  | 'remove-code'
  | 'refuse-message'
  | 'commit-setter'
  | 'commit-throw';
const script = (id: string, event: string, phase: string, text: string): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: {},
});
const write = (sql: string) =>
  `if(instance.createTableOperator(${JSON.stringify(sql)}).execute()!==1)throw Error('wrong effect count');`;
const trace = (text: string) =>
  `session.setAttribute('trace',(session.getAttribute('trace')||'')+${text});`;
const a = write("UPDATE EFFECTS SET NOTE='A' WHERE ID=1") + write('DELETE FROM EFFECTS WHERE ID=2');
const b = write("INSERT INTO EFFECTS (ID,NOTE) VALUES (4,'B')");
const c = write("INSERT INTO EFFECTS (ID,NOTE) VALUES (6,'C')");
const sample = (phase: string) =>
  `session.setAttribute('sample','${phase}');instance.setStatusMessage('${phase}');`;
function fixture(imported: boolean, mode: Mode, observeScratch?: () => void) {
  const doc = newDocument('runtime', 'SIXB', 'Batch owner');
  const table = newTable('DETAILS', 'Details');
  const idField = { ...newField('ID', 'ID'), type: 'INTEGER' as const, size: 8, nullable: false };
  const note = { ...newField('NOTE', 'Note'), size: 30 };
  table.fields = [idField, note];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const group = { ...structuredClone(table), id: 'GROUPS', name: 'Groups' };
  const effects = { ...structuredClone(table), id: 'EFFECTS', name: 'Effects' };
  const fn = newFunction('Batch', table, 'XF110');
  fn.filters = [];
  fn.attributes = {
    InitialListing: 'T',
    InitialReadCount: '10',
    BatchTable: group.id,
    BatchKeyFields: 'ID',
    BatchWithKeyFields: 'ID',
    BatchRecordFunction: 'Follow',
  };
  fn.batchFields = [{ source: 'GROUPS.ID', caption: 'ID', visible: true, options: '' }];
  fn.buttons = [
    { caption: 'Next', action: 'NEXT' },
    { caption: 'Save', action: 'UPDATE' },
    { caption: 'Exit', action: 'EXIT' },
  ];
  const explicit = mode === 'commit-setter' || mode === 'commit-throw';
  fn.scripts = [
    script(
      'read',
      'BR',
      '',
      `if(!session.getAttribute('started')){session.setAttribute('started','yes');${a}}`,
    ),
    script(
      'update',
      'AU',
      '',
      `
      ${trace("'AU'+DETAILS_ID.value+';'")}
      if(Number(DETAILS_ID.value)===1) {
        const map=instance.returnMap;
        ${mode === 'setter' || explicit ? "instance.setErrorAndCloseFunction(); if(map.get('RETURN_CODE')!=='21')throw Error('setter wrote main code');" : ''}
        ${mode === 'factory' ? "if(instance.createTableOperator('Select','MISSING_TABLE')!==null || map.get('RETURN_CODE')!=='99')throw Error('wrong constructor receiver');" : ''}
        ${mode === 'setter' || mode === 'factory' || explicit ? sample('signal') : ''}
        ${mode === 'evaluator' ? "const ev=instance.createTableEvaluator('EFFECTS');ev.setValueOf('EFFECTS_ID',5);ev.setValueOf('EFFECTS_NOTE','discarded evaluator');if(ev.insert()!==1)throw Error('no evaluator count');" : ''}
        if(instance.returnMap!==map)throw Error('Map replaced');
        map.put('AU_TAIL',true);
        ${b}
        ${explicit ? `instance.commit(); ${sample('explicit')} ${c} ${sample('tail')}` : ''}
        ${mode === 'remove-code' ? "map.remove('RETURN_CODE');" : ''}
        ${mode === 'refuse-message' ? "map.remove('RETURN_MESSAGE'); Object.preventExtensions(map.data);" : ''}
        ${mode === 'throw' || mode === 'commit-throw' ? "throw Error('AU failed');" : ''}
      }
    `,
    ),
    script('check', 'BU', '', trace("'BU'+DETAILS_ID.value+';'")),
  ];
  if (mode === 'evaluator')
    effects.scripts = [
      script('ac', 'AC', '', "if(Number(EFFECTS_ID.value)===5)throw Error('evaluator AC failed');"),
    ];
  group.scripts = [script('ac', 'AC', '', trace("'AC'+GROUPS_ID.value+';'"))];
  const child = {
    ...newFunction('Follow', table, 'XF000'),
    table: '',
    fields: [],
    columns: [],
    scripts: [
      script(
        'follow',
        'execute',
        '',
        `
    ${trace("'child'+instance.parmMap.get('ID')+';'")}
    instance.returnMap.put('RETURN_CODE','01');instance.returnMap.put('RETURN_TO','MENU');instance.returnMap.put('CHILD_ONLY',true);
  `,
      ),
    ],
  };
  doc.tables = [table, group, effects];
  doc.functions = [fn, child];
  const authored = { formatVersion: 2 as const, documents: [doc], mappings: [] };
  const definition = imported
    ? (() => {
        const { bundle, sources } = importLegacyFiles({
          name: '6b',
          files: [
            {
              name: 'batch.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(doc)).toString('base64'),
            },
          ],
        });
        return applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
        );
      })()
    : authored;
  const document = definition.documents[0]!;
  const dir = mkdtempSync(join(tmpdir(), 'xtea-sublist-'));
  const store = new ProjectStore(dir);
  const id = store.create({ name: 'SubList' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const path = join(dir, id, 'data.sqlite3');
  const db = openDatabase(path),
    observer = new DatabaseSync(path, { readOnly: true });
  const physical = (name: string) => quoteIdentifier(physicalTable(db, document.id, name));
  db.exec(
    `INSERT INTO ${physical('DETAILS')} (ID,NOTE) VALUES (1,'old1'),(2,'old2'); INSERT INTO ${physical('EFFECTS')} (ID,NOTE) VALUES (1,'first'),(2,'second'),(3,'P');`,
  );
  for (const key of ['1', '2', '3'])
    db.prepare('INSERT INTO xtea_app_versions VALUES(?,?,?,?)').run(
      document.id,
      'EFFECTS',
      JSON.stringify([key]),
      'seed-' + key,
    );
  const snapshot = (view: DatabaseSync) => ({
    data: ['DETAILS', 'GROUPS', 'EFFECTS'].map((name) =>
      view
        .prepare(`SELECT ID,NOTE FROM ${physical(name)} ORDER BY ID`)
        .all()
        .map(({ ID, NOTE }) => [ID, NOTE]),
    ),
    audit: view
      .prepare(
        'SELECT function_id,operation,before_json,after_json FROM xtea_app_history ORDER BY rowid',
      )
      .all(),
    versions: view
      .prepare(
        'SELECT table_id,record_key,token FROM xtea_app_versions ORDER BY table_id,record_key',
      )
      .all(),
  });
  const pending = () => snapshot(db),
    durable = () => snapshot(observer);
  const p = durable();
  const session = newRuntimeSession(db, document, 1);
  bindSession(db, session, document);
  const identity = {
    sessionId: session.id,
    projectId: id,
    definitionId: document.id,
    definitionRevision: 1,
  };
  const port = testApplicationWorkspacePort(db, identity, observeScratch);
  const capture = () => ({ pending: pending(), durable: durable(), receipts: [...port.receipts] });
  const samples = new Map<string, ReturnType<typeof capture>>();
  const discards: ReturnType<typeof capture>[] = [];
  const rewinds: { before: ReturnType<typeof pending>; after: ReturnType<typeof pending> }[] = [];
  const coordinator = new ApplicationTransactionCoordinator(
    {
      ...port.port,
      forceDiscard(session, discard) {
        discards.push(capture());
        return port.port.forceDiscard(session, discard);
      },
      rewind(use) {
        const before = pending();
        const result = port.port.rewind(use);
        rewinds.push({ before, after: pending() });
        return result;
      },
    },
    identity,
  );
  return {
    db,
    physical,
    document,
    fn,
    coordinator,
    session,
    port,
    p,
    pending,
    durable,
    rewinds,
    capture,
    samples,
    discards,
    authorize(phase: string) {
      if (phase !== 'dispatch') return;
      const label = session.attributes.sample;
      if (!label) return;
      delete session.attributes.sample;
      expect(samples.has(label)).toBe(false);
      samples.set(label, capture());
    },
    async close() {
      await store.closeExecutions();
      observer.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

type Options = ConstructorParameters<typeof BorrowedXf000Execution>[0];
const update = (
  stepId: string,
  dialog: Parameters<NonNullable<Options['batch']>['present']>[0]['dialog'],
  operationId = 'save',
  value = 'changed',
) => ({
  stepId,
  operationId,
  cancel: false,
  values: {},
  action: 'batchButton' as const,
  source: dialog.buttons.find(({ action }) => action === 'UPDATE')!.id,
  edits: dialog.rows.map(({ key, revision }) => ({
    key,
    revision,
    values: { 'DETAILS.NOTE': value },
  })),
});

test('S12M-01 revocation in the first SubList offer getter prevents the next row read', async () => {
  const denied = new StorageError('owner revoked during serialization', 401);
  let revoked = false;
  const f = fixture(false, 'exit', () => {
    // Projection SQL asks for its scratch image only after authorizing the getter.
    expect(revoked).toBe(false);
    revoked = true;
  });
  const guard = () => {
    if (revoked) throw denied;
  };
  bindTransactionGuard(f.db, guard);
  f.fn.scripts = [
    script(
      'warning',
      'BU',
      'AR()',
      `
      const cell=DETAILS_NOTE;
      const rows=instance.createTableOperator('Select','DETAILS');
      let reads=0;
      Object.defineProperty(cell,'warning',{
        get(){
          // The first read is the rule's collect(). The second is row 1's offeredStates().
          if(Number(DETAILS_ID.value)===1 && ++reads===2){
            if(!rows.next())throw Error('missing first row in getter projection');
          }
          return '';
        },set(_value){}
      });
    `,
    ),
  ];
  const pointReadsAfterRevocation: unknown[] = [];
  const prepare = f.db.prepare.bind(f.db);
  const detailRead = `FROM ${f.physical('DETAILS')} AS "${FIXED_WHERE_ALIAS}"`;
  // Observe execution (not merely preparation) of the generated keyed reread
  // on the writable workspace, not the getter's disposable scratch database.
  const instrument = vi.spyOn(f.db, 'prepare').mockImplementation((sql) => {
    const statement = prepare(sql);
    if (sql.includes(detailRead)) {
      const get = statement.get.bind(statement);
      vi.spyOn(statement, 'get').mockImplementation((...params) => {
        if (revoked) pointReadsAfterRevocation.push(params);
        return get(...params);
      });
    }
    return statement;
  });
  const presented = vi.fn();
  try {
    const execution = new BorrowedXf000Execution(
      {
        document: f.document,
        coordinator: f.coordinator,
        classifyOperator,
        authorize: guard,
        generatedListReadGuard: guard,
        selection: async (turn) => {
          expect(turn.selectable.map(({ key }) => key.ID)).toEqual(['1', '2']);
          return { action: 'batch', rows: [...turn.selectable] };
        },
        batch: {
          present: async ({ stepId, dialog }) => {
            presented();
            return update(stepId, dialog);
          },
        },
      },
      f.fn.id,
    );
    const [delivery] = await Promise.allSettled([execution.start()]);
    const result = await execution.whenFinished();
    expect(revoked, result.kind === 'failed' ? result.error.message : result.kind).toBe(true);
    expect(pointReadsAfterRevocation).toEqual([]);
    expect(result).toMatchObject({ kind: 'failed', error: { message: denied.message } });
    expect(delivery).toMatchObject({ status: 'rejected', reason: denied });
    expect(presented).not.toHaveBeenCalled();
    expect(f.port.receipts).toEqual([]);
    expect(f.durable()).toEqual(f.p);
  } finally {
    instrument.mockRestore();
    await f.close();
  }
});

for (const imported of [false, true]) {
  test.each([
    ['setter', false],
    ['setter', true],
    ['factory', false],
    ['factory', true],
    ['throw', false],
    ['evaluator', false],
  ] as const)('6b %s mainClosing=%s imported=' + imported, async (mode, mainClosing) => {
    const f = fixture(imported, mode);
    try {
      let offers = 0;
      const run = new BorrowedXf000Execution(
        {
          document: f.document,
          coordinator: f.coordinator,
          classifyOperator,
          authorize: f.authorize,
          selection: async (turn) => ({ action: 'batch', rows: [...turn.selectable] }),
          batch: {
            mainIsClosing: () => mainClosing,
            present: async ({ stepId, dialog }) => {
              ++offers;
              expect(f.durable()).toEqual(f.p);
              expect(f.pending().data[2]).toEqual([
                [1, 'A'],
                [3, 'P'],
              ]);
              return update(stepId, dialog);
            },
          },
        },
        f.fn.id,
      );
      const result = await run.start();
      if (result.kind !== 'returned')
        throw Error(result.kind === 'failed' ? result.error.stack : result.kind);
      expect(offers).toBe(1);
      expect(result.result.returnMap, result.diagnostics.join('\n')).toMatchObject({
        RETURN_CODE: mode === 'throw' ? '99' : '20',
        AU_TAIL: true,
      });
      expect(result.result.returnMap).not.toHaveProperty('CHILD_ONLY');
      expect(result.result.returnMap).not.toHaveProperty('RETURN_TO');
      const expected = mode === 'throw' ? 'BU1;BU2;AU1;' : 'BU1;BU2;AU1;AU2;AC1;AC2;child1;child2;';
      expect(f.session.attributes.trace).toBe(expected);
      if (mode === 'setter' || mode === 'factory') {
        const signal = f.samples.get('signal')!;
        expect(signal.durable).toEqual(f.p);
        expect(signal.receipts).toEqual([]);
        expect(signal.pending.data).toEqual([
          [
            [1, 'changed'],
            [2, 'old2'],
          ],
          [[1, null]],
          [
            [1, 'A'],
            [3, 'P'],
          ],
        ]);
        expect(signal.pending.audit.map(({ operation }) => operation)).toEqual([
          'operator-update',
          'operator-delete',
          'create',
          'update',
        ]);
        expect(signal.pending.versions).toEqual(
          expect.arrayContaining([
            { table_id: 'DETAILS', record_key: '["1"]', token: expect.any(String) },
            { table_id: 'GROUPS', record_key: '["1"]', token: expect.any(String) },
          ]),
        );
        expect(
          signal.pending.versions.filter(
            ({ table_id, record_key }) => table_id === 'EFFECTS' && record_key !== '["3"]',
          ),
        ).toHaveLength(2);
        expect(signal.pending.versions).not.toContainEqual(f.p.versions[0]);
        expect(signal.pending.versions).not.toContainEqual(f.p.versions[1]);
      }
      if (mainClosing || mode === 'throw') {
        expect(f.port.receipts).toHaveLength(0);
        expect(f.durable()).toEqual(f.p);
        expect(f.pending()).toEqual(f.p);
        expect(f.rewinds).toHaveLength(1);
        expect(f.rewinds[0]!.before.data[2]).toEqual([
          [1, 'A'],
          [3, 'P'],
          [4, 'B'],
        ]);
        expect(f.rewinds[0]!.before.audit.map(({ operation }) => operation)).toEqual(
          mode === 'throw'
            ? ['operator-update', 'operator-delete', 'create', 'update', 'operator-insert']
            : [
                'operator-update',
                'operator-delete',
                'create',
                'update',
                'operator-insert',
                'create',
                'update',
              ],
        );
        expect(f.rewinds[0]!.after).toEqual(f.p);
        expect(
          f.rewinds[0]!.before.versions.find(
            ({ table_id, record_key }) => table_id === 'EFFECTS' && record_key === '["2"]',
          )?.token,
        ).not.toBe('seed-2');
      } else if (mode === 'evaluator') {
        expect(f.rewinds).toHaveLength(1);
        expect(f.rewinds[0]!.before.data[2]).toContainEqual([5, 'discarded evaluator']);
        expect(f.durable().data[2]).toEqual([
          [1, 'first'],
          [2, 'second'],
          [3, 'P'],
          [4, 'B'],
        ]);
        expect(result.receipts).toHaveLength(1);
      } else {
        expect(f.rewinds).toEqual([]);
        expect(f.durable().data).toEqual([
          [
            [1, 'changed'],
            [2, 'changed'],
          ],
          [
            [1, null],
            [2, null],
          ],
          [
            [1, 'A'],
            [3, 'P'],
            [4, 'B'],
          ],
        ]);
        expect(f.durable().audit.map(({ operation }) => operation)).toEqual([
          'operator-update',
          'operator-delete',
          'create',
          'update',
          'operator-insert',
          'create',
          'update',
        ]);
        const ending = f.durable();
        expect(ending.versions).toHaveLength(8);
        for (const key of ['1', '2', '3', '4']) {
          const token = ending.versions.find(
            ({ table_id, record_key }) =>
              table_id === 'EFFECTS' && record_key === JSON.stringify([key]),
          )?.token;
          if (key === '3') expect(token).toBe('seed-3');
          else {
            expect(token).toEqual(expect.any(String));
            expect(token).not.toBe('seed-' + key);
          }
        }
        expect(JSON.parse(String(ending.audit[0]!.before_json))).toMatchObject({
          table: 'EFFECTS',
          rows: [{ ID: '1', NOTE: 'first' }],
        });
        expect(JSON.parse(String(ending.audit[0]!.after_json))).toMatchObject({
          table: 'EFFECTS',
          rows: [{ ID: '1', NOTE: 'A' }],
        });
        expect(JSON.parse(String(ending.audit[1]!.after_json))).toEqual({
          table: 'EFFECTS',
          rows: [],
        });
        expect(result.receipts).toEqual([
          expect.objectContaining({ reason: 'native-automatic', auditRows: 7 }),
        ]);
      }
      const after = f.durable();
      expect(await run.start()).toEqual(result);
      expect(f.durable()).toEqual(after);
      expect(f.session.attributes.trace).toBe(expected);
    } finally {
      await f.close();
    }
  });

  test.each(['remove-code', 'refuse-message'] as const)(
    '6b prepares final reply before checkpoint: %s imported=' + imported,
    async (mode) => {
      const f = fixture(imported, mode);
      try {
        const run = new BorrowedXf000Execution(
          {
            document: f.document,
            coordinator: f.coordinator,
            classifyOperator,
            authorize: () => {},
            selection: async (turn) => ({ action: 'batch', rows: [...turn.selectable] }),
            batch: { present: async ({ stepId, dialog }) => update(stepId, dialog) },
          },
          f.fn.id,
        );
        const result = await run.start();
        expect(f.session.attributes.trace).toBe('BU1;BU2;AU1;AU2;AC1;AC2;child1;child2;');
        if (mode === 'remove-code') {
          if (result.kind !== 'returned')
            throw Error(result.kind === 'failed' ? result.error.stack : result.kind);
          const message = '2件のDetailsを更新しました。2件のGroupsを登録しました。';
          expect(result.result.returnMap).toMatchObject({
            RETURN_CODE: '20',
            RETURN_MESSAGE: message,
            AU_TAIL: true,
          });
          expect(result.result.graph.returned.v).toMatchObject({
            RETURN_CODE: '20',
            RETURN_MESSAGE: message,
          });
          expect(result.receipts).toEqual([
            expect.objectContaining({ reason: 'native-automatic', auditRows: 7 }),
          ]);
          expect(f.pending()).toEqual(f.durable());
        } else {
          expect(result).toMatchObject({ kind: 'failed', receipts: [] });
          expect(f.port.commits).toEqual([]);
          expect(f.discards).toHaveLength(1);
          const [discard] = f.discards;
          expect(discard!.pending.data[0]).toEqual([
            [1, 'changed'],
            [2, 'changed'],
          ]);
          expect(discard!.pending.audit).toHaveLength(7);
          expect(discard!.pending.versions).toHaveLength(8);
          expect(discard!.durable).toEqual(f.p);
          expect(f.capture()).toEqual({ pending: f.p, durable: f.p, receipts: [] });
        }
      } finally {
        await f.close();
      }
    },
  );

  test.each(['commit-setter', 'commit-throw'] as const)(
    '6b explicit B precedes the final rewind: %s imported=' + imported,
    async (mode) => {
      const f = fixture(imported, mode);
      try {
        const run = new BorrowedXf000Execution(
          {
            document: f.document,
            coordinator: f.coordinator,
            classifyOperator,
            authorize: f.authorize,
            selection: async (turn) => ({ action: 'batch', rows: [...turn.selectable] }),
            batch: {
              mainIsClosing: () => mode === 'commit-setter',
              present: async ({ stepId, dialog }) => update(stepId, dialog),
            },
          },
          f.fn.id,
        );
        const result = await run.start();
        if (result.kind !== 'returned')
          throw Error(result.kind === 'failed' ? result.error.stack : result.kind);
        const signal = f.samples.get('signal')!,
          explicit = f.samples.get('explicit')!,
          tail = f.samples.get('tail')!;
        expect(signal.durable).toEqual(f.p);
        expect(signal.receipts).toEqual([]);
        expect(signal.pending.data).toEqual([
          [
            [1, 'changed'],
            [2, 'old2'],
          ],
          [[1, null]],
          [
            [1, 'A'],
            [3, 'P'],
          ],
        ]);
        expect(signal.pending.audit.map(({ operation }) => operation)).toEqual([
          'operator-update',
          'operator-delete',
          'create',
          'update',
        ]);
        expect(signal.pending.versions).toHaveLength(5);
        expect(signal.pending.versions).not.toContainEqual(f.p.versions[0]);
        expect(signal.pending.versions).not.toContainEqual(f.p.versions[1]);
        const withEffect = (before: typeof f.p, key: string, value: string) => ({
          data: [before.data[0], before.data[1], [...before.data[2]!, [Number(key), value]]],
          audit: [
            ...before.audit,
            {
              function_id: f.fn.id,
              operation: 'operator-insert',
              before_json: JSON.stringify({ table: 'EFFECTS', rows: [] }),
              after_json: JSON.stringify({
                table: 'EFFECTS',
                rows: [{ ID: key, NOTE: value, UPDCOUNTER: '0' }],
              }),
            },
          ],
          versions: [
            ...before.versions.filter(({ table_id }) => table_id !== 'GROUPS'),
            { table_id: 'EFFECTS', record_key: JSON.stringify([key]), token: expect.any(String) },
            ...before.versions.filter(({ table_id }) => table_id === 'GROUPS'),
          ],
        });
        expect(explicit.durable).toEqual(withEffect(signal.pending, '4', 'B'));
        expect(explicit.pending).toEqual(explicit.durable);
        expect(explicit.receipts).toEqual([
          expect.objectContaining({ reason: 'explicit', auditRows: 5 }),
        ]);
        expect(tail.durable).toEqual(explicit.durable);
        expect(tail.pending).toEqual(withEffect(explicit.pending, '6', 'C'));
        expect(tail.receipts).toEqual(explicit.receipts);
        expect(f.rewinds).toHaveLength(1);
        expect(f.rewinds[0]!.before.data[2]).toEqual(tail.pending.data[2]);
        expect(f.rewinds[0]!.after).toEqual(explicit.durable);
        expect(result.result.returnMap.RETURN_CODE).toBe(mode === 'commit-setter' ? '20' : '99');
        expect(result.receipts).toEqual(explicit.receipts);
        expect(f.capture()).toEqual(explicit);
        const events = f.session.attributes.trace;
        expect(events).toBe(
          mode === 'commit-setter' ? 'BU1;BU2;AU1;AU2;AC1;AC2;child1;child2;' : 'BU1;BU2;AU1;',
        );
        expect(await run.start()).toEqual(result);
        expect(f.capture()).toEqual(explicit);
        expect(f.session.attributes.trace).toBe(events);
      } finally {
        await f.close();
      }
    },
  );

  test(
    '6b CHECK checkpoints A but no row DML and rejects stale/replayed actions imported=' + imported,
    async () => {
      const f = fixture(imported, 'check');
      try {
        let turn = 0;
        let firstStep = '';
        let draft: unknown;
        let checked: ReturnType<typeof f.capture>;
        let save: ReturnType<typeof update> | undefined;
        const run = new BorrowedXf000Execution(
          {
            document: f.document,
            coordinator: f.coordinator,
            classifyOperator,
            authorize: () => {},
            selection: async (offer) => ({ action: 'batch', rows: [...offer.selectable] }),
            batch: {
              present: async ({ stepId, dialog }) => {
                switch (++turn) {
                  case 1:
                    firstStep = stepId;
                    return {
                      stepId,
                      operationId: 'check',
                      action: 'batchCheck',
                      values: {},
                      cancel: false,
                    };
                  case 2:
                    checked = f.capture();
                    draft = structuredClone({ rows: dialog.rows, batch: dialog.batch });
                    expect(checked.receipts).toEqual([expect.objectContaining({ auditRows: 2 })]);
                    expect(checked.pending).toEqual(checked.durable);
                    expect(checked.durable.data).toEqual([
                      f.p.data[0],
                      [],
                      [
                        [1, 'A'],
                        [3, 'P'],
                      ],
                    ]);
                    expect(checked.durable.audit.map(({ operation }) => operation)).toEqual([
                      'operator-update',
                      'operator-delete',
                    ]);
                    expect(checked.durable.versions).not.toEqual(f.p.versions);
                    expect(f.session.attributes.trace).toBe('BU1;BU2;');
                    return update(firstStep, dialog, 'stale', 'refused stale step');
                  case 3:
                  case 4:
                  case 5: {
                    expect({ rows: dialog.rows, batch: dialog.batch }).toEqual(draft);
                    expect(f.capture()).toEqual(checked);
                    expect(f.session.attributes.trace).toBe('BU1;BU2;');
                    if (turn === 3) return update(stepId, dialog, 'check', 'refused duplicate');
                    if (turn === 4) {
                      const stale = update(stepId, dialog, 'old-revision', 'refused old revision');
                      // First edit is valid, but the second has an old revision.
                      stale.edits[1]!.revision = 'old-' + stale.edits[1]!.revision;
                      return stale;
                    }
                    const input = update(stepId, dialog, 'save', 'saved sparse value');
                    save = { ...input, edits: input.edits.slice(0, 1) };
                    return save;
                  }
                  default:
                    throw Error('unexpected extra offer');
                }
              },
            },
          },
          f.fn.id,
        );
        const result = await run.start();
        if (result.kind !== 'returned')
          throw Error(result.kind === 'failed' ? result.error.stack : result.kind);
        expect(result.result.returnMap.RETURN_CODE).toBe('20');
        expect(save?.edits).toHaveLength(1);
        expect(turn).toBe(5);
        const events = 'BU1;BU2;BU1;BU2;AU1;AU2;AC1;AC2;child1;child2;';
        expect(f.session.attributes.trace).toBe(events);
        const saved = f.capture();
        expect(saved.durable.data[0]).toEqual([
          [1, 'saved sparse value'],
          [2, 'old2'],
        ]);
        expect(saved.pending).toEqual(saved.durable);
        expect(saved.receipts.map(({ auditRows }) => auditRows)).toEqual([2, 5]);
        // The registered host supplies each reply once; resending retrieval of
        // this finished SAVE uses the same retained execution/delivery.
        expect(await run.start()).toEqual(result);
        expect(turn).toBe(5);
        expect(f.capture()).toEqual(saved);
        expect(f.session.attributes.trace).toBe(events);
      } finally {
        await f.close();
      }
    },
  );

  test('6b ordinary main close leaves A pending imported=' + imported, async () => {
    const f = fixture(imported, 'exit');
    try {
      const run = new BorrowedXf000Execution(
        {
          document: f.document,
          coordinator: f.coordinator,
          classifyOperator,
          authorize: () => {},
          selection: async () => ({ action: 'close' }),
          batch: {
            present: async () => {
              throw Error('not NEXT');
            },
          },
        },
        f.fn.id,
      );
      const result = await run.start();
      if (result.kind !== 'returned')
        throw Error(result.kind === 'failed' ? result.error.stack : result.kind);
      expect(result.result.returnMap.RETURN_CODE).toBe('21');
      expect(f.durable()).toEqual(f.p);
      expect(f.pending().data[2]).toEqual([
        [1, 'A'],
        [3, 'P'],
      ]);
      expect(f.pending().audit.map(({ operation }) => operation)).toEqual([
        'operator-update',
        'operator-delete',
      ]);
      expect(f.pending().versions).toHaveLength(3);
      expect(f.pending().versions[2]).toEqual(f.p.versions[2]);
      expect(f.port.receipts).toEqual([]);
    } finally {
      await f.close();
    }
  });
}
