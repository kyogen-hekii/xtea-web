import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  aggregateAdditionSchema,
  newField,
  newFunction,
  type AggregateWrite,
  type ExecutionState,
} from '@xtea/model';
import { capacityDefinition } from '../../../tools/capacity-workload';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { ProjectStore } from './index';
import { backupDatabase, openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { listSnapshotRetention } from './application-list-read-snapshot';

const stores: ProjectStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) {
    await store.closeExecutions();
    rmSync(store.root, { recursive: true, force: true });
  }
  expect(listSnapshotRetention()).toEqual({ bytes: 0, keys: 0 });
});
type Outcome = 'normal' | 'failure' | 'get-failure' | 'auto-failure' | 'pure';
function setup(
  rows: number,
  outcome: Outcome,
  http?: 'success' | 'failure',
  lateAggregate = false,
) {
  const definition = capacityDefinition(true);
  const doc = definition.documents[0]!;
  const numbers = numberingFixture('IndependentControl');
  doc.tables.push(numbers.numbers, numbers.rows);
  doc.attributes.NumberingTable = numbers.numbers.id;
  const list = newFunction('CONTROL_LIST', numbers.numbers, 'XF100');
  list.attributes.InitialListing = 'T';
  list.attributes.InitialReadCount = '0';
  const root = newFunction('INDEPENDENT', doc.tables[0]!, 'XF000');
  root.table = '';
  root.scripts = [
    {
      id: 'reserve',
      name: 'reserve',
      event: 'execute',
      phase: '',
      attributes: {},
      text:
        outcome === 'pure'
          ? "throw Error('pure rollback');"
          : (outcome === 'get-failure'
              ? "session.getNextNumber('PLAIN');"
              : outcome === 'auto-failure'
                ? `var ev=instance.createTableEvaluator('${numbers.rows.id}');ev.setValueOf('${numbers.rows.id}_LABEL','must roll back');ev.insert();`
                : "session.setNextNumber('PLAIN',42);") +
            (outcome === 'normal' ? '' : "throw Error('after independent reservation');"),
    },
  ];
  const aggregate = doc.functions.find((fn) => fn.type === 'XF310')!;
  aggregate.buttons = [
    { caption: 'Call', action: 'CALL_TO_ADD(INDEPENDENT) GET_FROM(ITEMS.ID) GET_TO(LINES.SEQ)' },
  ];
  doc.functions.push(root, list);
  if (lateAggregate) {
    const lines = doc.tables.find((table) => table.id === 'LINES')!;
    lines.fields.push({
      ...newField('SERIAL', 'Serial'),
      attributes: { TypeOptions: 'AUTO_NUMBER(PLAIN)' },
    });
    aggregate.details[0]!.columns.push({
      source: 'LINES.SERIAL',
      caption: 'Serial',
      visible: true,
      options: '',
    });
    aggregate.details[0]!.scripts.push({
      id: 'late',
      name: 'late',
      event: 'AC',
      phase: '',
      attributes: {},
      text: "LINES_LABEL.setError('late create failure');",
    });
  }
  if (http)
    doc.tables[0]!.scripts.push({
      id: 'number-from-read',
      name: 'number-from-read',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text:
        "if(Number(ITEMS_ID.getValue())===1){session.setNextNumber('PLAIN',42);" +
        (http === 'failure' ? "throw Error('numbered read failure');" : '') +
        '}',
    });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-persistent-list-')));
  stores.push(store);
  const id = store.create({ name: 'Independent persistence' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    const item = db.prepare(
      `INSERT INTO ${quoteIdentifier(physicalTable(db, doc.id, 'ITEMS'))}(ID,TITLE,AMOUNT) VALUES (?,'parent','1.00')`,
    );
    for (let i = 1; i <= (http ? 123 : 1); i++) item.run(i);
    const insert = db.prepare(
      `INSERT INTO ${quoteIdentifier(physicalTable(db, doc.id, numbers.numbers.id))}(IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,9,8,'N','F')`,
    );
    for (let i = 0; i < rows; i++)
      insert.run((i === 0 ? 'PLAIN' : 'Z' + String(i).padStart(4, '0')).padEnd(16));
  } finally {
    db.close();
  }
  return { store, id, doc, numbers, root, list, aggregate };
}
for (const native of [false, true])
  for (const rows of [2, 123])
    test(`${native ? 'native' : 'detached'} failed aggregate save publishes independent changes while its frame stays open (${rows} control rows)`, async () => {
      const f = setup(rows, 'normal', undefined, true);
      const key = '6'.repeat(64),
        one = `xtea-auth:${key}:tab`,
        two = `xtea-auth:${'7'.repeat(64)}:tab`;
      let state: ExecutionState | undefined;
      if (native)
        state = await f.store.startExecution(
          f.id,
          f.aggregate.id,
          { requestId: randomUUID(), definitionRevision: 1, parameters: { ID: 1 } },
          one,
        );
      const dialog = state?.pending?.dialog;
      if (native && dialog?.kind !== 'aggregate') throw Error('aggregate expected');
      const snapshot =
        dialog?.kind === 'aggregate'
          ? dialog.snapshot
          : f.store.applicationAggregate(f.id, f.aggregate.id, { ID: '1' }, one);
      const query = { refresh: randomUUID() };
      f.store.applicationList(f.id, f.list.id, query, two);
      const request: AggregateWrite = {
        definitionRevision: 1,
        key: snapshot.header.key,
        revision: snapshot.revision,
        offerRevision: snapshot.offerRevision,
        header: {},
        rows: [{ operation: 'create', values: { SEQ: '1', LABEL: 'new' } }],
      };
      if (native) {
        state = await f.store.replyExecution(
          f.id,
          state!.id,
          {
            stepId: state!.pending!.stepId,
            cancel: false,
            values: {},
            action: 'save',
            aggregate: request,
          },
          one,
        );
        expect(state.status, state.error).toBe('waiting');
        expect(state.commits).toBe(0);
      } else
        expect(() =>
          f.store.writeApplicationAggregate(f.id, f.aggregate.id, request, one),
        ).toThrow();
      if (rows > 50)
        expect(() =>
          f.store.applicationList(f.id, f.list.id, { ...query, more: true, offset: 50 }, two),
        ).toThrow('保持期間');
      const after = f.store.applicationList(f.id, f.list.id, query, two);
      expect(after.records[0]!.values[f.numbers.numbers.id + '.NRCURRENT']).toBe('10');
      await f.store.revokeAuthenticatedSession(key);
      // A later pure cancellation must not re-publish an already observed token.
      expect(
        f.store.applicationList(
          f.id,
          f.list.id,
          rows > 50 ? { ...query, more: true, offset: 50 } : query,
          two,
        ).loadedCount,
      ).toBe(Math.min(rows, 100));
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
      try {
        expect(
          db
            .prepare(
              `SELECT COUNT(*) AS n FROM ${quoteIdentifier(physicalTable(db, f.doc.id, 'LINES'))}`,
            )
            .get()!.n,
        ).toBe(0);
      } finally {
        db.close();
      }
    });

for (const rows of [2, 123])
  for (const outcome of ['success', 'failure'] as const)
    test(`HTTP numbered read ${outcome} invalidates a peer ${rows}-row cache without discarding a successful origin cursor`, () => {
      const f = setup(rows, 'normal', outcome);
      const one = `xtea-auth:${'4'.repeat(64)}:tab`,
        two = `xtea-auth:${'5'.repeat(64)}:tab`;
      const query = { refresh: randomUUID() };
      f.store.applicationList(f.id, f.list.id, query, two);
      const origin = f.doc.functions.find((fn) => fn.id === 'LIST')!;
      const originQuery = { refresh: randomUUID() };
      if (outcome === 'failure')
        expect(() => f.store.applicationList(f.id, origin.id, originQuery, one)).toThrow(
          'numbered read failure',
        );
      else {
        expect(f.store.applicationList(f.id, origin.id, originQuery, one)).toMatchObject({
          loadedCount: 50,
          hasMore: true,
        });
        expect(
          f.store.applicationList(f.id, origin.id, { ...originQuery, more: true, offset: 50 }, one),
        ).toMatchObject({ loadedCount: 100 });
      }
      if (rows > 50)
        expect(() =>
          f.store.applicationList(f.id, f.list.id, { ...query, more: true, offset: 50 }, two),
        ).toThrow('保持期間');
      const after = f.store.applicationList(f.id, f.list.id, query, two);
      expect(after.records[0]!.values[f.numbers.numbers.id + '.NRCURRENT']).toBe('42');
    });

for (const rows of [2, 123])
  for (const recoverer of [
    'list',
    'missing-content',
    'put-content',
    'backup-helper',
    'other-store',
  ] as const)
    test(`startup recovery via ${recoverer} invalidates a ${rows}-row cached list before a cached reply can escape`, async () => {
      const f = setup(rows, 'normal'),
        owner = `xtea-auth:${'3'.repeat(64)}:tab`;
      const query = { refresh: randomUUID() };
      const before = f.store.applicationList(f.id, f.list.id, query, owner);
      // A separate producer cannot share this process's scope registry. Only the
      // journal is durable; another API, not the list request, must perform replay.
      const definition = join(f.store.root, 'pending-number-definition.json');
      writeFileSync(
        definition,
        JSON.stringify({ formatVersion: 2, documents: [f.doc], mappings: [] }),
      );
      execFileSync(
        process.execPath,
        [
          '--import',
          'tsx',
          'tests/fixtures/numbering-worker.ts',
          join(f.store.root, f.id, 'data.sqlite3'),
          definition,
          'set-rollback',
        ],
        { windowsHide: true, stdio: 'pipe' },
      );
      if (recoverer === 'missing-content')
        expect(() => f.store.getContent(f.id, 'missing.html')).toThrow('見つかりません');
      else if (recoverer === 'put-content')
        f.store.putContent(
          f.id,
          'recovered.html',
          'text/html',
          Buffer.from('<p>recovered</p>').toString('base64'),
        );
      else if (recoverer === 'backup-helper')
        await backupDatabase(
          join(f.store.root, f.id, 'data.sqlite3'),
          join(f.store.root, 'recovered.sqlite3'),
        );
      else if (recoverer === 'other-store') {
        const other = new ProjectStore(
          process.platform === 'win32' ? f.store.root.toUpperCase() : f.store.root,
        );
        try {
          expect(() => other.getContent(f.id, 'missing.html')).toThrow('見つかりません');
        } finally {
          await other.closeExecutions();
        }
      }
      if (rows > 50)
        expect(() =>
          f.store.applicationList(f.id, f.list.id, { ...query, more: true, offset: 50 }, owner),
        ).toThrow('保持期間');
      const after = f.store.applicationList(f.id, f.list.id, query, owner);
      expect(after.records[0]!.values[f.numbers.numbers.id + '.NRCURRENT']).toBe('42');
      expect(after.records[0]!.revision).not.toBe(before.records[0]!.revision);
    });

for (const path of ['root', 'borrowed'] as const)
  for (const rows of [2, 123])
    for (const outcome of ['normal', 'failure', 'get-failure', 'auto-failure', 'pure'] as const)
      test(`${path} ${outcome}, ${rows} control rows: independent durability invalidates cached lists, pure rollback does not`, async () => {
        const f = setup(rows, outcome);
        const key = '1'.repeat(64),
          one = `xtea-auth:${key}:tab`,
          two = `xtea-auth:${'2'.repeat(64)}:tab`;
        const snapshot =
          path === 'borrowed'
            ? f.store.applicationAggregate(f.id, f.aggregate.id, { ID: '1' }, one)
            : undefined;
        const query = { refresh: randomUUID() };
        const before = f.store.applicationList(f.id, f.list.id, query, two);
        const value = f.numbers.numbers.id + '.NRCURRENT';
        expect(before.records[0]!.key.IDNUMBER).toBe('PLAIN');
        expect(before.records[0]!.values[value]).toBe('9');
        expect(before).toMatchObject({ loadedCount: Math.min(rows, 50), hasMore: rows > 50 });
        const state =
          path === 'root'
            ? await f.store.startExecution(
                f.id,
                f.root.id,
                {
                  requestId: randomUUID(),
                  definitionRevision: 1,
                  parameters: {},
                },
                one,
              )
            : (
                await f.store.aggregateAddition(
                  f.id,
                  f.aggregate.id,
                  aggregateAdditionSchema.parse({
                    action: 'call',
                    button: 0,
                    key: { ID: '1' },
                    revision: snapshot!.revision,
                    draft: { header: { ID: '1', TITLE: 'unsaved', AMOUNT: '1.00' }, rows: [] },
                  }),
                  one,
                )
              ).child!;
        expect(state.status, state.error).toBe('completed');
        if (outcome !== 'normal') expect(state.result?.RETURN_CODE).toBe('99');
        expect(state.commits).toBe(0); // There was no ordinary commit notification.
        await f.store.revokeAuthenticatedSession(key);
        if (outcome === 'pure') {
          const retained = f.store.applicationList(
            f.id,
            f.list.id,
            rows > 50 ? { ...query, more: true, offset: 50 } : query,
            two,
          );
          expect(retained.loadedCount).toBe(Math.min(rows, 100));
          expect(f.store.applicationList(f.id, f.list.id, query, two).records[0]!.revision).toBe(
            before.records[0]!.revision,
          );
        } else {
          if (rows > 50)
            expect(() =>
              f.store.applicationList(f.id, f.list.id, { ...query, more: true, offset: 50 }, two),
            ).toThrow('保持期間');
          // For completed caches the same identity must no longer return old values.
          const after = f.store.applicationList(
            f.id,
            f.list.id,
            { refresh: rows > 50 ? randomUUID() : query.refresh },
            two,
          );
          expect(after.records[0]!.values[value]).toBe(
            outcome === 'normal' || outcome === 'failure' ? '42' : '10',
          );
          expect(after.records[0]!.revision).not.toBe(before.records[0]!.revision);
        }
        const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
        try {
          const expected = outcome === 'pure' ? 0 : 1;
          expect(
            db
              .prepare(
                "SELECT COUNT(*) AS n FROM xtea_app_history WHERE operation='number-reservation'",
              )
              .get()!.n,
          ).toBe(expected);
          expect(
            db
              .prepare('SELECT COUNT(*) AS n FROM xtea_app_versions WHERE table_id=?')
              .get(f.numbers.numbers.id)!.n,
          ).toBe(expected);
          expect(
            db
              .prepare(
                `SELECT COUNT(*) AS n FROM ${quoteIdentifier(physicalTable(db, f.doc.id, f.numbers.rows.id))}`,
              )
              .get()!.n,
          ).toBe(0);
        } finally {
          db.close();
        }
      });
