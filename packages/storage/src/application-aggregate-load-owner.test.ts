import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { ModelScript } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import detail from '../../../docs/inventory/driver-detail-reference-endings-1118-reference.json';
import jdbc from '../../../docs/inventory/driver-jdbc-read-endings-1118-reference.json';
import reference from '../../../docs/inventory/driver-reference-phase-endings-1118-reference.json';
import {
  automaticDataKeys,
  automaticOwnerModel,
} from '../../../tests/fixtures/o09-automatic-owner-endings';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { reviewContent, s03ClobReply, s03ReviewFixture } from '../../../tests/fixtures/s03-review';
import { loadBorrowedAggregateInvocation } from './application-execution';
import { AggregateFrame } from './application-runtime';
import { OwnerClose } from './application-owner-close';
import { RuleExecution } from './application-rule-execution';
import { bindSession, newRuntimeSession } from './application-session';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { executeTableOperator } from './application-table-operator';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { isTerminalHostError, StorageError } from './errors';
import { openDatabase } from './sqlite';
import { ProjectStore } from './index';

type Capture =
  | (typeof detail.binary.detailReferenceEndings)[number]
  | (typeof reference.binary.referencePhaseEndings)[number]
  | (typeof jdbc.binary.jdbcReadEndings)[number];
type Document = ReturnType<typeof automaticOwnerModel>['document'];
const captures = [
  ...detail.binary.detailReferenceEndings.filter(
    (row) => row.owner === 'XF310' && row.action === 'script-error',
  ),
  ...reference.binary.referencePhaseEndings.filter(
    (row) => row.owner === 'XF310' && row.action === 'script-error' && row.phase === 'AS()',
  ),
];
const base = captures[0]!;
const detailCancel = detail.binary.detailReferenceEndings.find(
  (row) => row.case === 'XF310-BR-cancel-pending',
)!;
const cancelCases = [
  [
    'header',
    reference.binary.referencePhaseEndings.find(
      (row) => row.case === 'XF310-BR-HR-cancel-pending',
    )!,
  ],
  ['detail', detailCancel],
  ['detail with a later row', detailCancel],
] as const;
const missingHeader = jdbc.binary.jdbcReadEndings.find(
  (row) => row.case === 'XF310-primary-pending',
)!;
const explicit = { kind: 'explicit', permitted: true } as const;

for (const imported of [false, true])
  test(`XF310 successful load retains the CLOB row binding through repeated CHECK, imported=${imported}`, async () => {
    const { document, definition } = s03ReviewFixture('XF310', imported);
    const root = mkdtempSync(join(tmpdir(), 'xtea-clob-check-'));
    const store = new ProjectStore(root);
    store.enableSessionWorkspaceRoots();
    try {
      const id = store.create({ name: 'Review' }).id;
      store.saveApplication(id, 0, definition);
      store.applyApplication(id, 1, document.id);
      const start = (fn: string) =>
        store.startExecution(
          id,
          fn,
          { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
          'owner',
        );
      expect(await start('Seed')).toMatchObject({ status: 'completed', commits: 1 });
      let state = await start('Launch');
      for (const [value, mode] of [
        [reviewContent, 'same'],
        [reviewContent, 'same'],
        [null, 'null'],
        ['', 'empty'],
      ] as const) {
        expect(state.pending?.dialog.kind, state.error).toBe('aggregate');
        const sent = s03ClobReply(state, value, mode);
        state = await store.replyExecution(id, state.id, sent, 'owner');
        expect(state.pending?.dialog).toMatchObject({
          kind: 'aggregate',
          message: expect.stringContaining('まだ保存'),
        });
        expect(await store.replyExecution(id, state.id, sent, 'owner')).toEqual(state);
      }
      using db = new DatabaseSync(join(root, id, 'data.sqlite3'), { readOnly: true });
      const rows = quote(physicalTable(db, document.id, 'Rows'));
      expect(db.prepare(`SELECT CONTENT,MODE,PROTECTED FROM ${rows}`).all()).toEqual([
        { CONTENT: reviewContent, MODE: 'seed', PROTECTED: 'locked' },
      ]);
    } finally {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  });
const auditProbe = 'instance.createTableOperator("INSERT INTO AE_AUDIT (ID) VALUES(2)").execute();';
const key = { ID: 'head' };
const script = (id: string, event: string, phase: string, text: string): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: {},
});

async function fixture(
  imported: boolean,
  item: Capture,
  configure: (document: Document) => void = () => {},
  faultMissing?: 'RE_HEAD' | 'RE_ROWS' | 'RE_LOOK',
) {
  const f = automaticOwnerModel(false, item);
  // 10a registers only the load graph, not guest operator dispatch (1c/2c).
  // The test status hook enlists the original audited DML in the borrowed port.
  for (const table of f.document.tables)
    for (const rule of table.scripts)
      rule.text = rule.text.replace(auditProbe, "instance.setStatusMessage('fixture-audit');");
  configure(f.document);
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Private aggregate load',
      files: [
        {
          name: 'load.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
        },
      ],
    });
    f.document = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
    ).documents[0]!;
    f.definition.documents = [f.document];
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-load-owner-')));
  const id = store.create({ name: 'Private aggregate owner' }).id;
  let db: DatabaseSync | undefined;
  let observer: DatabaseSync | undefined;
  const dispose = async () => {
    if (observer?.isOpen) observer.close();
    if (db?.isOpen) db.close();
    await store.closeExecutions();
    rmSync(store.root, { recursive: true, force: true });
  };
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const path = join(store.root, id, 'data.sqlite3');
    const connection = (db = openDatabase(path));
    const committed = (observer = new DatabaseSync(path, { readOnly: true }));
    const session = newRuntimeSession(db, f.document, 1);
    bindSession(db, session, f.document);
    const tables = f.document.tables.map(
      ({ id }) => [id, physicalTable(connection, f.document.id, id)] as const,
    );
    for (const [table, physical] of tables) {
      const rows = item.before[automaticDataKeys[table as keyof typeof automaticDataKeys]];
      for (const row of rows) {
        const columns = Object.keys(row);
        db.prepare(
          `INSERT INTO ${quote(physical)} (${columns.map(quote).join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
        ).run(...(Object.values(row) as SQLInputValue[]));
      }
    }
    if (faultMissing)
      db.exec(
        `ALTER TABLE ${quote(tables.find(([table]) => table === faultMissing)![1])} RENAME TO "fixture_missing"`,
      );
    const snapshot = (view: DatabaseSync) => ({
      data: Object.fromEntries(
        tables.map(([table, physical]) => [
          automaticDataKeys[table as keyof typeof automaticDataKeys],
          view
            .prepare(
              `SELECT * FROM ${quote(table === faultMissing ? 'fixture_missing' : physical)} ORDER BY 1,${table === 'RE_ROWS' ? '2' : '1'}`,
            )
            .all(),
        ]),
      ),
      audit: view.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      versions: view.prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key').all(),
    });
    const identity = {
      sessionId: session.id,
      projectId: id,
      definitionId: f.document.id,
      definitionRevision: 1,
    };
    const { port, calls, receipts } = testApplicationWorkspacePort(db, identity);
    const tx = new ApplicationTransactionCoordinator(port, identity);
    const admission = tx.borrow(f.target);
    if (admission.kind !== 'owned') throw new Error('Workspace admission failed.');
    const { owner } = admission;
    const sql = (operation: 'insert' | 'update' | 'delete', text: string) =>
      expect(
        tx.manual(owner, (view) =>
          executeTableOperator(
            view,
            f.document,
            {
              operation,
              table: '',
              keys: [],
              order: '',
              fields: '',
              distinct: false,
              sqlText: text,
              sqlConstructor: true,
            },
            f.target,
          ),
        ),
      ).toBe(1);
    const load = (onStatus?: (text: string) => void, lookupKey = key) =>
      loadBorrowedAggregateInvocation(
        tx,
        owner,
        f.target,
        lookupKey,
        { ...item.parameters, ...lookupKey },
        { onStatus },
      );
    return {
      ...f,
      db: connection,
      session,
      tx,
      owner,
      epoch: admission.epoch,
      receipts,
      calls,
      dispose,
      load,
      sql,
      live: () => tx.manual(owner, snapshot),
      committed: () => snapshot(committed),
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

// Twenty ordinary private comparisons alongside the untouched public U1 alarms:
// four captured reference phases plus the outer AS catch, pending/prefix, both routes.
for (const item of captures)
  test.each([false, true])(`private XF310 matches ${item.case} imported=%s`, async (imported) => {
    const f = await fixture(imported, item);
    try {
      const original = f.committed();
      f.sql('insert', 'INSERT INTO AE_PENDING (ID) VALUES (1)');
      const prefix = item.case.endsWith('-prefix');
      const p = f.live();
      if (prefix) {
        expect(f.tx.checkpoint(f.owner, 'P', explicit)).toEqual({
          kind: 'committed',
          receipt: {
            session: f.tx.session,
            ownerId: f.target,
            checkpointId: 'P',
            reason: 'explicit',
            epoch: f.epoch,
            id: 'sql-receipt-1',
            auditRows: 1,
            changedRows: 1,
            revision: '1',
            outputIds: [],
          },
        });
      }
      const durable = prefix ? p : original;
      let sawBody = false;
      const result = await f.load((status) => {
        expect(status).toBe('fixture-audit');
        sawBody = true;
        expect(f.live()).toEqual(p);
        f.sql('insert', 'INSERT INTO AE_AUDIT (ID) VALUES (2)');
        const withA = f.live();
        expect(withA.data.audit).toEqual([{ ID: 2 }]);
        expect(withA.audit).toHaveLength(p.audit.length + 1);
        expect(withA.versions).toHaveLength(p.versions.length + 1);
        expect(f.committed()).toEqual(durable);
      });
      expect(sawBody).toBe(true);
      expect(result.kind).toBe('closed');
      if (result.kind !== 'closed') throw new Error('Unexpected aggregate offer.');
      expect(result.normalErrorReturn).toBe(true);
      expect(result.returnMap).toEqual(item.childReturn);
      expect(result.parameters).toEqual(item.parameters);
      expect(result.diagnostics).toEqual([expect.stringContaining('reference phase read failure')]);
      expect(result).not.toHaveProperty('snapshot');
      expect(f.live()).toEqual(durable);
      expect(f.committed()).toEqual(durable);
      expect(f.calls.filter((call) => call !== 'trial')).toEqual(
        prefix ? ['commit', 'rebase', 'rewind'] : ['rewind'],
      );
      expect(f.receipts).toHaveLength(prefix ? 1 : 0);
    } finally {
      await f.dispose();
    }
  });

for (const imported of [false, true]) {
  test(`XF310 continues materialized rows and summary once after a local reference fault, imported=${imported}`, async () => {
    const f = await fixture(imported, base, (document) => {
      const rows = document.tables.find((t) => t.id === 'RE_ROWS')!;
      rows.scripts = [
        script(
          'init',
          'BR',
          '',
          `
          const held=instance.getVariant('held-reference');
          if(held) instance.getReturnMap().put('NEXT_BR', held===DR_LABEL && held.getValue()==='');
        `,
        ),
        script(
          'failed-helper',
          'AR',
          'AR(DR)',
          `
          const seq=String(RE_ROWS_SEQ.getValue()).trim();
          const map=instance.getReturnMap();
          map.put('ROWS',(map.get('ROWS')||'')+seq+':'+RE_ROWS_LABEL.getValue()+'|');
          if(seq==='1') {
            instance.setVariant('held-reference', DR_LABEL);
            RE_ROWS_LABEL.setValue('partial cell');
            map.put('BEFORE_THROW','saved');
            instance.setStatusMessage('fault');
            throw Error('first row reference failure');
          } else {
            const held=instance.getVariant('held-reference');
            map.put('LATER_REFERENCE', held.getValue());
            map.put('SAME_REFERENCE', held===DR_LABEL);
            instance.setStatusMessage('later-'+seq);
          }
        `,
        ),
        script(
          'detail-tail',
          'BU',
          'AR()',
          `const m=instance.getReturnMap();m.put('DETAIL_TAIL',(m.get('DETAIL_TAIL')||'')+String(RE_ROWS_SEQ.getValue()).trim());`,
        ),
      ];
      document.tables.find((t) => t.id === 'RE_HEAD')!.scripts = [
        script(
          'summary-ar',
          'AR',
          'AS()',
          `const m=instance.getReturnMap();m.put('AS',(m.get('AS')||'')+'AR:'+String(RE_ROWS_SEQ.getValue()).trim());
          m.put('SUMMARY_REFERENCE',instance.getVariant('held-reference').getValue());instance.setStatusMessage('summary');`,
        ),
        script(
          'summary-bu',
          'BU',
          'AS()',
          `const m=instance.getReturnMap();m.put('AS',m.get('AS')+'|BU');m.put('RETURN_TO','MENU');`,
        ),
      ];
    });
    try {
      f.sql('insert', "INSERT INTO RE_LOOK (ID,LABEL) VALUES ('second','second reference')");
      f.sql(
        'insert',
        "INSERT INTO RE_ROWS (OWNER,SEQ,LOOK_ID,LABEL) VALUES ('head','2','second','durable second')",
      );
      f.sql(
        'insert',
        "INSERT INTO RE_ROWS (OWNER,SEQ,LOOK_ID,LABEL) VALUES ('head','3','known','durable third')",
      );
      expect(f.tx.checkpoint(f.owner, 'P', explicit).kind).toBe('committed');
      const p = f.committed();
      f.sql('update', "UPDATE RE_ROWS SET LABEL='cursor second' WHERE OWNER='head' AND SEQ='2'");
      f.sql('delete', "DELETE FROM RE_ROWS WHERE OWNER='head' AND SEQ='3'");
      const a = f.live();
      expect(a.data.detail!.map((row) => row.LABEL)).toEqual(['detail one', 'cursor second']);
      expect(a.audit).toHaveLength(p.audit.length + 2);
      expect(a.versions).not.toEqual(p.versions);
      const checkpoints: string[] = [];
      const result = await f.load((status) => {
        checkpoints.push(status);
        if (status === 'fault') {
          expect(f.live()).toEqual(a);
          f.session.attributes.u1 = 'live at throw';
        } else if (status === 'later-2') {
          expect(f.live()).toEqual(p);
          expect(f.session.attributes.u1).toBe('live at throw');
          f.sql('insert', 'INSERT INTO AE_AUDIT (ID) VALUES (3)');
        } else {
          expect(status).toBe('summary');
          expect(f.live().data.audit).toEqual([{ ID: 3 }]);
        }
        expect(f.committed()).toEqual(p);
      });
      expect(checkpoints).toEqual(['fault', 'later-2', 'summary']);
      expect(result).toMatchObject({
        kind: 'closed',
        normalErrorReturn: true,
        returnMap: {
          BEFORE_THROW: 'saved',
          RETURN_CODE: '99',
          RETURN_TO: 'MENU',
          ROWS: '1:detail one|2:cursor second|',
          NEXT_BR: true,
          SAME_REFERENCE: true,
          LATER_REFERENCE: 'second reference',
          SUMMARY_REFERENCE: 'second reference',
          DETAIL_TAIL: '2',
          AS: 'AR:2|BU',
        },
      });
      expect(result).not.toHaveProperty('snapshot');
      const b = f.live();
      expect(b.data).toEqual({ ...p.data, audit: [{ ID: 3 }] });
      expect(b.audit.slice(0, p.audit.length)).toEqual(p.audit);
      expect(b.audit.slice(p.audit.length)).toEqual([
        expect.objectContaining({
          operation: 'operator-insert',
          before_json: JSON.stringify({ table: 'AE_AUDIT', rows: [] }),
          after_json: JSON.stringify({ table: 'AE_AUDIT', rows: [{ ID: '3' }] }),
        }),
      ]);
      expect(b.versions).toEqual([
        expect.objectContaining({
          table_id: 'AE_AUDIT',
          record_key: '["3"]',
          token: expect.any(String),
        }),
        ...p.versions,
      ]);
      expect(f.committed()).toEqual(p);
      expect(f.calls).toEqual(['commit', 'rebase', 'rewind']);
      expect(f.tx.retire(f.owner)).toEqual({ kind: 'returned' });
      const next = f.tx.borrow('probe');
      if (next.kind !== 'owned') throw Error('next borrow lost');
      expect(f.tx.checkpoint(next.owner, 'B', explicit)).toEqual({
        kind: 'committed',
        receipt: {
          session: f.tx.session,
          ownerId: 'probe',
          checkpointId: 'B',
          reason: 'explicit',
          epoch: next.epoch,
          id: 'sql-receipt-2',
          auditRows: 1,
          changedRows: 1,
          revision: '4',
          outputIds: [],
        },
      });
      expect(f.committed()).toEqual(b);
    } finally {
      await f.dispose();
    }
  });

  test(`XF310 summary keeps live edits from a failing final detail helper, imported=${imported}`, async () => {
    const f = await fixture(imported, base, (document) => {
      document.tables.find((table) => table.id === 'RE_ROWS')!.scripts = [
        script(
          'last-row',
          'AR',
          'AR(DR)',
          `
          RE_ROWS_LABEL.setValue('partial cell');
          instance.getReturnMap().put('READ_REF', DR_LABEL.getValue());
          throw Error('last row reference failure');
        `,
        ),
        script(
          'skipped-tail',
          'BU',
          'AR()',
          `instance.setStatusMessage('unexpected detail tail');`,
        ),
      ];
      document.tables.find((table) => table.id === 'RE_HEAD')!.scripts = [
        script(
          'summary',
          'AR',
          'AS()',
          `instance.getReturnMap().put('LIVE_CELL', RE_ROWS_LABEL.getValue());`,
        ),
      ];
    });
    try {
      const prefix = f.committed();
      const result = await f.load((status) => {
        throw Error(status);
      });
      expect(result).toMatchObject({
        kind: 'closed',
        returnMap: { RETURN_CODE: '99', READ_REF: 'reference', LIVE_CELL: 'partial cell' },
      });
      expect(f.calls).toEqual(['rewind']);
      expect(f.receipts).toEqual([]);
      expect(f.live()).toEqual(prefix);
      expect(f.committed()).toEqual(prefix);
    } finally {
      await f.dispose();
    }
  });

  for (const [where, item] of cancelCases)
    test(`private XF310 ordinary ${where} cancel, imported=${imported}`, async () => {
      const laterRow = where === 'detail with a later row';
      const f = await fixture(imported, item, (document) => {
        const table = document.tables.find(
          (table) => table.id === (where === 'header' ? 'RE_HEAD' : 'RE_ROWS'),
        )!;
        const call = "instance.cancelWithMessage('');";
        const rule = table.scripts.find((script) => script.text.includes(call))!;
        // Enter with a different code; 21 must be visible in the same body.
        rule.text = rule.text.replace(
          call,
          `
          instance.getReturnMap().put('RETURN_CODE','00');
          ${call}
          if(instance.getReturnMap().get('RETURN_CODE')!=='21') throw Error('cancel did not set 21');
        `,
        );
        if (laterRow) rule.text = `if(String(RE_ROWS_SEQ.getValue()).trim()==='1'){${rule.text}}`;
      });
      try {
        const p = f.committed();
        f.sql('insert', 'INSERT INTO AE_PENDING (ID) VALUES (1)');
        if (laterRow)
          f.sql(
            'insert',
            "INSERT INTO RE_ROWS (OWNER,SEQ,LOOK_ID,LABEL) VALUES ('head','2','known','second row')",
          );
        const beforeCancel = f.live();
        let afterRule: ReturnType<typeof f.live> | undefined;
        const outcome = await f.load((status) => {
          expect(status).toBe('fixture-audit');
          expect(afterRule).toBeUndefined();
          expect(f.live()).toEqual(beforeCancel);
          f.sql('insert', 'INSERT INTO AE_AUDIT (ID) VALUES (2)');
          afterRule = f.live();
        });
        expect(outcome).toMatchObject({
          kind: 'closed',
          normalErrorReturn: false,
          diagnostics: [],
        });
        if (outcome.kind !== 'closed') throw Error('unexpected offer');
        // Both captured traces include the rest of the active helper. A second
        // detail row repeats the detail phases, then AS runs once.
        const trace = item.childReturn.TRACE;
        const rowTrace = trace.slice(trace.indexOf('D/BR|'), trace.indexOf('H/AR/AS()|'));
        expect(outcome.returnMap).toEqual({
          ...item.childReturn,
          TRACE: laterRow ? trace.replace('H/AR/AS()|', rowTrace + 'H/AR/AS()|') : trace,
        });
        expect(outcome.parameters).toEqual(item.parameters);
        expect(outcome).not.toHaveProperty('snapshot');
        const live = f.live();
        expect(live).toEqual(afterRule);
        expect(live.data).toEqual({
          ...beforeCancel.data,
          pending: [{ ID: 1 }],
          audit: [{ ID: 2 }],
        });
        expect(live.audit.slice(beforeCancel.audit.length)).toEqual([
          expect.objectContaining({
            after_json: JSON.stringify({ table: 'AE_AUDIT', rows: [{ ID: '2' }] }),
          }),
        ]);
        expect(live.versions).toEqual([
          expect.objectContaining({
            table_id: 'AE_AUDIT',
            record_key: '["2"]',
            token: expect.any(String),
          }),
          ...beforeCancel.versions,
        ]);
        expect(f.committed()).toEqual(p);
        expect(f.calls).toEqual([]);
        expect(f.receipts).toEqual([]);
        expect(f.tx.checkpoint(f.owner, 'caller after cancel', explicit).kind).toBe('committed');
        expect(f.committed()).toEqual(afterRule);
      } finally {
        await f.dispose();
      }
    });

  for (const miss of ['absent row', 'generated missing relation'] as const)
    test(`private XF310 closes 01 for ${miss} without settling pending SQL, imported=${imported}`, async () => {
      const missingRelation = miss === 'generated missing relation';
      const lookupKey = missingRelation ? key : { ID: 'absent' };
      const f = await fixture(
        imported,
        missingHeader,
        undefined,
        missingRelation ? 'RE_HEAD' : undefined,
      );
      try {
        const p = f.committed();
        f.sql('insert', 'INSERT INTO AE_PENDING (ID) VALUES (1)');
        const pending = f.live();
        const outcome = await f.load((status) => {
          throw Error('unexpected post-BR phase: ' + status);
        }, lookupKey);
        expect(outcome).toMatchObject({ kind: 'closed', normalErrorReturn: false });
        if (outcome.kind !== 'closed') throw Error('unexpected offer');
        expect(outcome.returnMap).toEqual({ ...missingHeader.childReturn, ...lookupKey });
        expect(outcome).not.toHaveProperty('snapshot');
        expect(outcome.parameters).toEqual({ ...missingHeader.parameters, ...lookupKey });
        expect(outcome.diagnostics).toEqual(
          missingRelation ? [expect.stringContaining('no such table')] : [],
        );
        expect(f.live()).toEqual(pending);
        expect(f.committed()).toEqual(p);
        expect(f.calls).toEqual([]);
        expect(f.receipts).toEqual([]);
        expect(f.tx.checkpoint(f.owner, 'caller after miss', explicit).kind).toBe('committed');
        expect(f.committed()).toEqual(pending);
      } finally {
        await f.dispose();
      }
    });

  for (const variant of ['header setter', 'header map99', 'outer detail BR', 'terminal'] as const)
    test(`XF310 ${variant} takes only its registered load boundary, imported=${imported}`, async () => {
      const f = await fixture(imported, base, (document) => {
        document.tables.find((t) => t.id === 'RE_HEAD')!.scripts = [
          script(
            'header',
            'AR',
            'AR()',
            variant === 'header setter'
              ? `instance.setErrorAndCloseFunction();instance.getReturnMap().put('RETURN_CODE','00');instance.getReturnMap().put('HEADER',true);`
              : variant === 'header map99'
                ? `instance.getReturnMap().put('RETURN_CODE','99');`
                : '',
          ),
          script('as', 'BU', 'AS()', `instance.setStatusMessage('summary');`),
        ];
        document.tables.find((t) => t.id === 'RE_ROWS')!.scripts = [
          script(
            'outer-br',
            'BR',
            '',
            variant === 'outer detail BR'
              ? `instance.setStatusMessage('outer br');throw Error('outer BR failed');`
              : `instance.setStatusMessage('detail BR');`,
          ),
          script(
            'detail-ar',
            'AR',
            'BR()',
            variant === 'terminal'
              ? `try{instance.setStatusMessage('deny')}catch(e){};`
              : `instance.setStatusMessage('detail helper');`,
          ),
        ];
      });
      try {
        const p = f.committed();
        f.sql('insert', 'INSERT INTO AE_PENDING (ID) VALUES (1)');
        if (variant === 'header map99')
          f.sql(
            'insert',
            "INSERT INTO RE_ROWS (OWNER,SEQ,LOOK_ID,LABEL) VALUES ('head','2','known','second row')",
          );
        const pending = f.live();
        const observed: string[] = [];
        // A real 404 refusal is not the generated-header not-found outcome.
        const denied = new StorageError('load grant revoked', 404);
        const load = f.load((status) => {
          observed.push(status);
          if (status === 'deny') throw denied;
        });
        if (variant === 'terminal') {
          await expect(load).rejects.toBe(denied);
          expect(isTerminalHostError(denied)).toBe(true);
          expect(observed).toEqual(['detail BR', 'deny']);
          expect(f.calls).toEqual(['discard']);
        } else {
          const result = await load;
          if (variant === 'header setter') {
            expect(observed).toEqual([]);
            expect(result).toMatchObject({
              kind: 'closed',
              normalErrorReturn: false,
              returnMap: { HEADER: true, RETURN_CODE: '00' },
            });
            expect(result).not.toHaveProperty('snapshot');
            expect(f.live()).toEqual(pending);
            expect(f.calls).toEqual([]);
          } else if (variant === 'outer detail BR') {
            expect(observed).toEqual(['outer br']);
            expect(result).toMatchObject({
              kind: 'closed',
              normalErrorReturn: true,
              returnMap: { RETURN_CODE: '99' },
            });
            expect(f.live()).toEqual(p);
            expect(f.calls).toEqual(['rewind']);
          } else {
            expect(observed).toEqual([
              'detail BR',
              'detail helper',
              'detail BR',
              'detail helper',
              'summary',
            ]);
            expect(result).toMatchObject({
              kind: 'loaded',
              snapshot: {
                rows: ['detail one', 'second row'].map((label) => ({
                  values: { 'RE_ROWS.LABEL': label },
                })),
              },
            });
            expect(f.live()).toEqual(pending);
          }
        }
        expect(f.committed()).toEqual(p);
        expect(f.receipts).toEqual([]);
      } finally {
        await f.dispose();
      }
    });
}

test.each([false, true])(
  'private XF310 cancel from field serialization still fails terminally, imported=%s',
  async (imported) => {
    const f = await fixture(imported, base, (document) => {
      document.tables.find((table) => table.id === 'RE_HEAD')!.scripts = [
        script(
          'close',
          'AR',
          'AR()',
          `
          Object.defineProperty(RE_HEAD_LABEL, 'warning', {
            get() { try { instance.cancelWithMessage(''); } catch(e) {} return ''; }
          });
        `,
        ),
      ];
    });
    try {
      const p = f.committed();
      f.sql('insert', 'INSERT INTO AE_PENDING (ID) VALUES (1)');
      await expect(f.load()).rejects.toSatisfy(
        (error: unknown) => isTerminalHostError(error) && error.message.includes('cancel'),
      );
      expect(f.calls).toEqual(['discard']);
      expect(f.receipts).toEqual([]);
      expect(f.committed()).toEqual(p);
    } finally {
      await f.dispose();
    }
  },
);

test.each([false, true])(
  'private XF310 generated read refusal remains degraded, not native close, imported=%s',
  async (imported) => {
    const f = await fixture(
      imported,
      base,
      (document) => {
        document.tables.find((t) => t.id === 'RE_ROWS')!.scripts = [];
      },
      'RE_ROWS',
    );
    try {
      const outcome = await f.load();
      expect(outcome).toMatchObject({
        kind: 'loaded',
        snapshot: { rows: [] },
        diagnostics: [expect.stringContaining('no such table')],
      });
      if (outcome.kind !== 'loaded') throw new Error('Unexpected close.');
      // Membership is deliberately withheld; the existing frame would otherwise
      // retry the missing SELECT merely to construct its optimistic write guard.
      const close = new OwnerClose('XF310', () => {}, { coordinator: f.tx, owner: f.owner });
      const rules = new RuleExecution(f.db, f.document, f.target, {}, undefined, undefined, {
        main: close,
      });
      try {
        const frame = new AggregateFrame(f.db, f.target, key, {
          rules,
          snapshot: outcome.snapshot,
        });
        expect(frame.membership).toBeUndefined();
      } finally {
        rules.close(); // the borrow, not the test frame, owns the connection
      }
      expect(f.calls).toEqual([]);
      expect(f.receipts).toEqual([]);
    } finally {
      await f.dispose();
    }
  },
);
