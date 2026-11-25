import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ApplicationDefinition, ExecutionState } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  headerDetailReportEventsFixture,
  headerReportPhases,
  type HeaderReportReference,
} from '../../../tests/fixtures/header-detail-report-events';
import { inspectPdf, spacedPdfText } from '../../../tests/fixtures/pdf-inspection';
import { headerDetailReportFixture } from '../../../tests/fixtures/header-detail-report';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { BorrowedXf000Execution } from './application-execution';
import { bindSession, newRuntimeSession } from './application-session';
import { classifyTableOperatorConstruction } from './application-table-operator';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';

function setup(
  reference: HeaderReportReference = 'found',
  waits = false,
  native = false,
  change?: (f: ReturnType<typeof headerDetailReportEventsFixture>) => void,
  count = 2,
) {
  const f = headerDetailReportEventsFixture(
    native ? 'ImportedOutput' : 'WebOutput',
    reference,
    waits,
    count,
  );
  change?.(f);
  let definition: ApplicationDefinition = JSON.parse(JSON.stringify(f.definition));
  if (native) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Events',
      files: [
        {
          name: 'events.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 's02-xf390-')));
  const id = store.create({ name: 'Events' }).id;
  store.saveApplication(id, 0, definition);
  const documentId = definition.documents[0]!.id;
  store.applyApplication(id, 1, documentId);
  const input = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
  const start = () => store.startExecution(id, f.root.id, input, 'owner');
  const reply = (state: ExecutionState) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, values: {}, choice: 0, cancel: false },
      'owner',
    );
  const raw = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: f.document.tables.map((table) => {
          const statement = db.prepare(
            'SELECT * FROM ' + quote(physicalTable(db, documentId, table.id)) + ' ORDER BY rowid',
          );
          statement.setReadBigInts(true);
          return statement.all();
        }),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  return { ...f, store, id, input, start, reply, raw };
}

for (const native of [false, true])
  for (const reference of ['found', 'missing', 'nullable'] as const)
    test(`S02 XF390 ${native ? 'native' : 'Web'}/${reference}: exact header and independent block/reference targets, Hold and resumed input/child no replay`, async () => {
      const f = setup(reference, true, native);
      const before = f.raw();
      const saved = f.store.application(f.id).definition.documents[0]!;
      const savedReport = saved.functions.find((fn) => fn.id === f.report.id)!;
      for (const owner of [
        ...saved.tables.filter((t) => [f.table.id, f.lines.id, f.notes.id].includes(t.id)),
        savedReport,
        ...savedReport.details,
      ]) {
        expect(
          owner.scripts.filter((s) => s.attributes.Hold === 'T').map((s) => [s.event, s.phase]),
        ).toEqual(
          'keys' in owner
            ? [
                ['AR', 'AS()'],
                ['AR', 'BR(unknown)'],
              ]
            : [['AR', '']],
        );
      }
      let state = await f.start();
      expect(await f.start()).toEqual(state);
      for (const title of [
        'Header BR wait',
        'Header reference wait',
        'Detail child wait',
        'Detail child wait',
        'Detail terminal wait',
      ]) {
        expect(state.status, state.error).toBe('waiting');
        expect(state.pending!.dialog.title).toBe(title);
        expect(state.outputs).toBeUndefined();
        expect(f.raw()).toEqual(before);
        expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
        const previous = state;
        state = await f.reply(previous);
        expect(await f.reply(previous)).toEqual(state);
      }
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({ RETURN_CODE: '00', EVENTS: f.expected });
      expect(state.outputs).toHaveLength(1);
      const pdf = await inspectPdf(
        f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes,
      );
      for (const line of [
        'H / Reference party / ' + f.headerAlpha,
        'L1 / Reference party / ' + f.detailAlpha,
        'L2 / Reference party / ' + f.detailAlpha,
        'N1 / Reference party / ' + f.detailAlpha,
      ])
        expect(spacedPdfText(pdf)).toContain(line);
      expect(f.raw().tables.map((rows) => rows.length)).toEqual([1, 3, 3, 2]);
      expect(f.raw().history.length - before.history.length).toBe(9);
      // Event-only mutations affect actual PDF values, not the stored input rows.
      expect(f.raw().tables[2]![0]!.TEXT).toBe('Item 1');
    });

for (const [label, ownerIndex] of [
  ['H', 0],
  ['L', 1],
  ['N', 2],
] as const)
  for (const phase of headerReportPhases)
    test(`S02 XF390 ${label}/${phase} exception rolls back caller and rule effects, never publishes partial PDF`, async () => {
      const f = setup('found', false, false, (f) => {
        const table = [f.table, f.lines, f.notes][ownerIndex]!;
        const script = table.scripts.find((s) => s.id === label + '-table-' + phase)!;
        script.text += `var op=instance.createTableOperator('Insert','${f.lookup.id}');op.setValueOf('CODE','effect');op.execute();throw Error('stop:${label}/${phase}');`;
        const owner = [f.report, f.first, f.second][ownerIndex]!;
        owner.scripts.find((s) => s.id === label + '-owner-' + phase)!.text =
          "throw Error('continued after failure');";
      });
      const before = f.raw();
      const state = await f.start();
      // XF390:188–201,493–507 returns caught-error99 to XF000:471–497.
      expect(state.status).toBe('completed');
      expect(state.result?.RETURN_CODE).toBe('99');
      expect(state.logs.join('\n')).toContain('stop:' + label + '/' + phase);
      expect(state.outputs ?? []).toEqual([]);
      expect(f.raw()).toEqual(before);
    });

test('S02 XF390 late terminal failure after all input/child replies rolls back buffered blocks and audit/versions', async () => {
  const f = setup('found', true, false, (f) => {
    f.second.scripts.find((s) => s.phase === 'AR()')!.text +=
      "throw Error('late resumed failure');";
  });
  const before = f.raw();
  let state = await f.start();
  for (let i = 0; i < 5; i++) {
    expect(state.status, state.error).toBe('waiting');
    state = await f.reply(state);
  }
  expect(state.status).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('99');
  expect(state.logs.join('\n')).toContain('late resumed failure');
  expect(state.outputs ?? []).toEqual([]);
  expect(f.raw()).toEqual(before);
});

for (const role of ['header-table', 'function', 'detail-table', 'detail'] as const)
  for (const phase of ['AS()', '', 'BR(unknown)'])
    test(`S02 XF390 released ${role} ${phase || 'empty'} keeps target and refuses unsupported AR before publication`, async () => {
      const f = setup('found', false, false, (f) => {
        const owner =
          role === 'header-table'
            ? f.table
            : role === 'function'
              ? f.report
              : role === 'detail-table'
                ? f.lines
                : f.first;
        // This roundtrip re-applies committed data: omit the blank-key probe used
        // by nullable cases, because ordinary publication validates required PKs.
        f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace("['Q','']", "['Q']");
        // Place all three unsupported targets at each role, not only the fixture's alternating Hold distribution.
        owner.scripts.push({
          id: 'released',
          name: 'released',
          event: 'AR',
          phase,
          text: "throw Error('released unsupported rule ran');",
          attributes: { Hold: 'F' },
        });
      });
      const held = f.store.application(f.id).definition;
      const document = held.documents[0]!;
      const report = document.functions.find((fn) => fn.id === f.report.id)!;
      const owner =
        role === 'header-table'
          ? document.tables.find((t) => t.id === f.table.id)!
          : role === 'function'
            ? report
            : role === 'detail-table'
              ? document.tables.find((t) => t.id === f.lines.id)!
              : report.details[0]!;
      const script = owner.scripts.find((s) => s.id === 'released')!;
      script.attributes.Hold = 'T';
      f.store.saveApplication(f.id, 1, held);
      f.store.applyApplication(f.id, 2, document.id);
      const heldRun = await f.store.startExecution(
        f.id,
        f.root.id,
        { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
        'owner',
      );
      expect(heldRun.status, heldRun.error).toBe('completed');
      const released = f.store.application(f.id).definition;
      const releasedDocument = released.documents[0]!;
      const releasedReport = releasedDocument.functions.find((fn) => fn.id === f.report.id)!;
      const releasedOwner =
        role === 'header-table'
          ? releasedDocument.tables.find((t) => t.id === f.table.id)!
          : role === 'function'
            ? releasedReport
            : role === 'detail-table'
              ? releasedDocument.tables.find((t) => t.id === f.lines.id)!
              : releasedReport.details[0]!;
      const releasedScript = releasedOwner.scripts.find((s) => s.id === 'released')!;
      expect(releasedScript).toMatchObject({ event: 'AR', phase, attributes: { Hold: 'T' } });
      releasedScript.attributes.Hold = 'F';
      releasedDocument.functions.find((fn) => fn.id === f.root.id)!.scripts[0]!.text =
        `instance.parmMap.put('KEY','before');instance.callFunction('${f.report.id}');`;
      f.store.saveApplication(f.id, 2, released);
      f.store.applyApplication(f.id, 3, releasedDocument.id);
      const before = f.raw();
      const state = await f.store.startExecution(
        f.id,
        f.root.id,
        { requestId: randomUUID(), definitionRevision: 3, parameters: {} },
        'owner',
      );
      expect(state.status).toBe('failed');
      expect(state.error).toContain('実行段階は未対応');
      expect(state.error).not.toContain('released unsupported rule ran');
      expect(state.outputs).toBeUndefined();
      expect(f.raw()).toEqual(before);
    });

test('S02 XF390 missing header resumes BR then closes01 without any AR or block dispatch', async () => {
  const f = setup('found', true, false, (f) => {
    f.table.scripts[0]!.text = f.table.scripts[0]!.text.replace(
      "_KEY.value='one'",
      "_KEY.value='absent'",
    );
    f.report.scripts[0]!.text +=
      "instance.returnMap.put('EVENTS',instance.getVariant('trace').join('|'));";
    for (const table of [f.table, f.lines, f.notes])
      for (const script of table.scripts)
        if (script.event === 'AR' || table !== f.table)
          script.text = "throw Error('event after missing header');";
  });
  const pending = await f.start();
  expect(pending.status, pending.error).toBe('waiting');
  const done = await f.reply(pending);
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toMatchObject({ RETURN_CODE: '01', EVENTS: 'H.t.BR|H.o.BR' });
  expect(done.outputs).toEqual([]);
});

test('S02 XF390 empty blocks dispatch no BR/AR and leave completed header output intact', async () => {
  const f = setup(
    'found',
    false,
    true,
    (f) => {
      f.second.attributes.FixedWhere = 'N=999';
      for (const table of [f.lines, f.notes])
        for (const script of table.scripts) script.text = "throw Error('empty block event');";
    },
    0,
  );
  const done = await f.start();
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.EVENTS).toBe(f.expected.split('|N0.')[0]);
  expect(
    (await inspectPdf(f.store.executionOutput(f.id, done.id, done.outputs![0]!.id, 'owner').bytes))
      .text,
  ).toContain('H / Reference party / Second party');
});

for (const [failedIndex, mode] of [
  [0, 'throw'],
  [1, 'throw'],
  [0, 'null'],
  [1, 'null'],
  [1, 'policy'],
  [1, 'render'],
] as const) {
  test(`9b private XF390 block ${failedIndex + 1}/${mode}: caption, rows, next block and footer`, async () => {
    const f = headerDetailReportFixture('BLOCKREPORT', false, 3);
    const middle = structuredClone(f.first);
    middle.id = 'middle';
    f.report.details.splice(1, 0, middle);
    const op = (operation: string) =>
      `instance.createTableOperator('${operation}','${f.lookup.id}')`;
    const insert = (value: string) =>
      `var write=${op('INSERT')};write.setValueOf('CODE','${value}');write.setValueOf('LABEL','${value}');write.execute();`;
    const header = `${f.table.id}_TITLE`;
    f.table.scripts = [reportRule('prefix', 'AR', 'AR()', `${insert('P')} instance.commit();`)];
    f.report.phrases!.at(-1)!.attributes.Value = `&Text(Footer )&DataSource(${f.table.id}.TITLE)`;
    for (const [i, block] of [f.first, middle].entries()) {
      const label = i === 0 ? 'Alpha' : 'Beta';
      block.name = label + ' caption';
      block.attributes.OrderBy = `${f.lines.id}.SEQ(A)`;
      block.columns = [
        { ...block.columns[0]!, caption: label + ' heading', attributes: { Width: '90' } },
      ];
      block.scripts = [
        reportRule(
          'read',
          'AR',
          'BR()',
          `
          var row=String(${f.lines.id}_SEQ.value);
          instance.setStatusMessage('${label} '+row);
          ${f.lines.id}_TEXT.value='${label} row '+row;
          if(row==='2' && ${i === failedIndex}) {
            ${insert('A')}
            ${header}.value='changed header';
            instance.returnMap.put('AT_FAULT','${label}');
            session.setAttribute('FILE_AT_FAULT', instance.returnMap.get('FILE_NAME'));
            ${
              mode === 'null'
                ? `var invalid=instance.createTableOperator('SELECT','ABSENT_BLOCK_RELATION');
                 instance.returnMap.put('FACTORY_NULL',invalid===null);
                 instance.returnMap.put('CODE_IN_ROW',instance.returnMap.get('RETURN_CODE'));`
                : mode === 'policy'
                  ? `try { instance.createTableOperator('SELECT','${f.lookup.id}').setSqlText('SELECT * FROM ${f.lookup.id}'); }
                   catch(e) { instance.setStatusMessage('guest caught policy'); }`
                  : "throw Error('block reader threw');"
            }
          }
        `,
        ),
        reportRule(
          'after',
          'AR',
          'AR()',
          `instance.returnMap.put('${label}_TAIL',String(${f.lines.id}_SEQ.value));`,
        ),
      ];
    }
    f.second.name = 'Notes caption';
    f.second.scripts = [
      reportRule(
        'notes',
        'AR',
        'AR()',
        `
      instance.setStatusMessage('Notes reached');
      instance.returnMap.put('NEXT_VALUE',${header}.value);
      var readA=${op('SELECT')};readA.addKeyValue('CODE','A');
      instance.returnMap.put('A_COUNT',readA.execute());
      ${insert('B')}
      ${f.notes.id}_MEMO.value='${mode === 'render' ? '漢' : 'Notes row'}';
    `,
      ),
    ];
    const dir = mkdtempSync(join(tmpdir(), 'xf390-block-close-'));
    const store = new ProjectStore(dir);
    try {
      const projectId = store.create({ name: 'Block report' }).id;
      store.saveApplication(projectId, 0, f.definition);
      store.applyApplication(projectId, 1, f.document.id);
      const file = join(dir, projectId, 'data.sqlite3');
      using db = openDatabase(file);
      using observer = new DatabaseSync(file, { readOnly: true });
      const table = (id: string) => quote(physicalTable(db, f.document.id, id));
      db.prepare(
        `INSERT INTO ${table(f.table.id)} (KEY,TITLE) VALUES('one','initial title')`,
      ).run();
      db.prepare(
        `INSERT INTO ${table(f.lines.id)} (OWNER,SEQ,TEXT,ACTIVE) VALUES('one',1,'first',1),('one',2,'second',1),('one',3,'third',1)`,
      ).run();
      db.prepare(
        `INSERT INTO ${table(f.notes.id)} (PARENT,N,MEMO) VALUES('one',1,'input note')`,
      ).run();
      const image = (view: DatabaseSync) => ({
        rows: view.prepare(`SELECT CODE,LABEL FROM ${table(f.lookup.id)} ORDER BY CODE`).all(),
        audit: view
          .prepare(
            'SELECT function_id,operation,before_json,after_json FROM xtea_app_history ORDER BY rowid',
          )
          .all(),
        versions: view
          .prepare(
            'SELECT record_key,token FROM xtea_app_versions WHERE table_id=? ORDER BY record_key',
          )
          .all(f.lookup.id),
      });
      const session = newRuntimeSession(db, f.document, 1);
      bindSession(db, session, f.document);
      const identity = {
        projectId,
        sessionId: session.id,
        definitionId: f.document.id,
        definitionRevision: 1,
      };
      const workspace = testApplicationWorkspacePort(db, identity);
      const coordinator = new ApplicationTransactionCoordinator(workspace.port, identity);
      const run = new BorrowedXf000Execution(
        {
          document: f.document,
          coordinator,
          reports: true,
          classifyOperator: classifyTableOperatorConstruction,
          authorize: () => {},
        },
        f.report.id,
        { KEY: 'one' },
      );
      const outcome = await run.start();
      expect(
        outcome.receipts,
        outcome.kind === 'failed' ? outcome.error.message : outcome.diagnostics.join('\n'),
      ).toHaveLength(1);
      expect(outcome.receipts[0]).toMatchObject({ reason: 'explicit', outputIds: [] });
      const filename = String(session.attributes.FILE_AT_FAULT);
      expect(filename).toMatch(/^report-.+\.pdf$/);
      const outputId = filename.slice(7, -4);
      const failed = failedIndex === 0 ? 'Alpha' : 'Beta';
      const expectedLogs = ['Alpha', 'Beta'].flatMap((label) => {
        return (label !== failed || mode === 'null' ? [1, 2, 3] : [1, 2]).map(
          (row) => `${label} ${row}`,
        );
      });
      if (mode === 'policy') {
        expect(outcome).toMatchObject({
          kind: 'failed',
          error: { message: expect.stringContaining('SQL replacement') },
        });
        expect(outcome.logs.filter((line) => line !== 'guest caught policy')).toEqual(expectedLogs);
        expect(outcome.diagnostics).toEqual([]);
        expect(run.reportOutput(outputId)).toBeUndefined();
        expect(image(db)).toEqual(image(observer));
      } else {
        if (outcome.kind !== 'returned')
          throw outcome.kind === 'failed' ? outcome.error : Error('Unexpected report outcome');
        expect(outcome.logs).toEqual([...expectedLogs, 'Notes reached']);
        expect(outcome.result.returnMap).toMatchObject({
          RETURN_CODE: '99',
          AT_FAULT: failed,
          FILE_NAME: filename,
          A_COUNT: 0,
          NEXT_VALUE: 'changed header',
          Alpha_TAIL: failedIndex === 0 && mode !== 'null' ? '1' : '3',
          Beta_TAIL: failedIndex === 1 && mode !== 'null' ? '1' : '3',
        });
        expect(outcome.result.returnMap.FACTORY_NULL).toBe(mode === 'null' ? true : undefined);
        expect(outcome.result.returnMap.CODE_IN_ROW).toBe(mode === 'null' ? '99' : undefined);
        expect(workspace.calls.filter((operation) => operation === 'rewind')).toHaveLength(
          mode === 'null' ? 1 : mode === 'render' ? 3 : 2,
        );
        expect(outcome.diagnostics).toHaveLength(mode === 'render' ? 2 : 1);
        expect(outcome.diagnostics[0]).toContain(
          mode === 'null' ? 'ABSENT_BLOCK_RELATION' : 'block reader threw',
        );
        if (mode === 'render') {
          expect(outcome.diagnostics[1]).toContain('漢');
          expect(outcome.result.returnMap).not.toHaveProperty('OUTPUT_ID');
          expect(run.reportOutput(outputId)).toBeUndefined();
        } else {
          expect(outcome.result.returnMap.OUTPUT_ID).toBe(outputId);
          const pdf = run.reportOutput(outputId)!;
          expect(pdf.name).toBe(filename);
          const text = spacedPdfText(await inspectPdf(pdf.bytes));
          const inOrder = [
            'Alpha caption',
            'Beta caption',
            'Notes caption',
            'Notes row',
            'Footer changed header',
          ];
          const positions = inOrder.map((mark) => text.indexOf(mark));
          expect(positions).toEqual(positions.toSorted((a, b) => a - b));
          for (const mark of inOrder) expect(text).toContain(mark);
          for (const label of ['Alpha', 'Beta']) {
            for (const mark of [
              `${label} heading`,
              `${label} row 1`,
              `${label} row 2`,
              `${label} row 3`,
            ]) {
              if (label === failed && mode === 'throw') expect(text).not.toContain(mark);
              else expect(text).toContain(mark);
            }
          }
          expect(await run.start()).toEqual(outcome);
          expect(run.reportOutput(outputId)?.bytes).toEqual(pdf.bytes);
        }
        const probe = coordinator.borrow('inspect report pending tail');
        if (probe.kind !== 'owned') throw Error('Report did not retire its borrow');
        const pending = coordinator.manual(probe.owner, image);
        const durable = image(observer);
        const pendingB = mode !== 'render';
        expect(pending.rows).toEqual(
          pendingB ? [{ CODE: 'B', LABEL: 'B' }, ...durable.rows] : durable.rows,
        );
        expect(pending.audit).toEqual(
          pendingB
            ? [
                ...durable.audit,
                {
                  function_id: f.report.id,
                  operation: 'operator-insert',
                  before_json: JSON.stringify({ table: f.lookup.id, rows: [] }),
                  after_json: JSON.stringify({
                    table: f.lookup.id,
                    rows: [{ CODE: 'B', LABEL: 'B', UPDCOUNTER: '0' }],
                  }),
                },
              ]
            : durable.audit,
        );
        expect(pending.versions).toEqual(
          pendingB
            ? [{ record_key: '["B"]', token: expect.any(String) }, ...durable.versions]
            : durable.versions,
        );
        expect(coordinator.retire(probe.owner).kind).toBe('returned');
      }
      expect(image(observer).rows).toEqual([{ CODE: 'P', LABEL: 'P' }]);
      expect(image(observer).audit).toHaveLength(1);
      expect(image(observer).versions).toHaveLength(1);
    } finally {
      await store.closeExecutions();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
