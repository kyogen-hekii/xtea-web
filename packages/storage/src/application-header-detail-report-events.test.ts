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

for (const [failedIndex, mode, imported] of [
  [0, 'throw', false],
  [1, 'throw', false],
  [0, 'null', false],
  [1, 'null', false],
  [0, 'throw', true],
  [1, 'throw', true],
  [0, 'null', true],
  [1, 'null', true],
  [1, 'commit', true],
  [1, 'footer', false],
  [1, 'policy', false],
  [1, 'render', false],
] as const) {
  test(`9b private XF390 block ${failedIndex + 1}/${mode}/${imported ? 'XML' : 'Web'}: caption, rows, next block and footer`, async () => {
    const f = headerDetailReportFixture('BLOCKREPORT', false, 3);
    const middle = structuredClone(f.first);
    middle.id = 'middle';
    f.report.details.splice(1, 0, middle);
    const op = (operation: string) =>
      `instance.createTableOperator('${operation}','${f.lookup.id}')`;
    const insert = (value: string) =>
      `var write=${op('INSERT')};write.setValueOf('CODE','${value}');write.setValueOf('LABEL','${value}');write.execute();`;
    const header = `${f.table.id}_TITLE`;
    const headerKey = `${f.table.id}_KEY`;
    const updateDelete = `
      var u=${op('UPDATE')}; u.addKeyValue('CODE','U'); u.setValueOf('LABEL','updated'); u.execute();
      var d=${op('DELETE')}; d.addKeyValue('CODE','D'); d.execute();`;
    f.table.scripts = [reportRule('prefix', 'AR', 'AR()', `${insert('P')} instance.commit();`)];
    f.report.phrases!.at(-1)!.attributes.Value =
      `&Text(Footer )&DataSource(${f.table.id}.TITLE)&Text( key )&DataSource(${f.table.id}.KEY)`;
    for (const [i, block] of [f.first, middle].entries()) {
      const label = i === 0 ? 'Alpha' : 'Beta';
      block.name = label + ' caption';
      block.attributes.OrderBy = `${f.lines.id}.SEQ(A)`;
      block.columns = [
        { ...block.columns[0]!, caption: label + ' heading', attributes: { Width: '90' } },
      ];
      block.scripts = [
        reportRule('before', 'BR', '', `instance.setStatusMessage('${label} BR');`),
        reportRule(
          'read',
          'AR',
          'BR()',
          `
          var row=String(${f.lines.id}_SEQ.value);
          instance.setStatusMessage('${label} BR() '+row);
          ${f.lines.id}_TEXT.value='${label} row '+row;
          if(row==='2' && ${i === failedIndex}) {
            ${updateDelete}
            ${insert('A')}
            ${header}.value='changed header';
            ${headerKey}.value='moved';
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
          `var row=String(${f.lines.id}_SEQ.value);
           instance.setStatusMessage('${label} AR() '+row);
           instance.returnMap.put('${label}_TAIL',row);`,
        ),
      ];
    }
    f.second.name = 'Notes caption';
    f.second.columns[0]!.caption = 'Notes heading';
    f.second.scripts = [
      reportRule(
        'notes',
        'AR',
        'AR()',
        `
      instance.setStatusMessage('Notes AR() '+${f.notes.id}_PARENT.value+' '+${f.notes.id}_N.value);
      instance.returnMap.put('NEXT_PARENT',${f.notes.id}_PARENT.value);
      instance.returnMap.put('NEXT_VALUE',${header}.value);
      var readA=${op('SELECT')};readA.addKeyValue('CODE','A');
      instance.returnMap.put('A_COUNT',readA.execute());
      ${insert('B')}
      instance.createTableOperator('SELECT','${f.table.id}'); // Observe right after B, before any commit.
      ${mode === 'commit' ? `instance.commit();${insert('C')}` : ''}
      ${mode === 'render' ? `${f.notes.id}_MEMO.value='漢';` : ''}
    `,
      ),
    ];
    const dir = mkdtempSync(join(tmpdir(), 'xf390-block-close-'));
    const store = new ProjectStore(dir);
    try {
      const projectId = store.create({ name: 'Block report' }).id;
      let definition: ApplicationDefinition = f.definition;
      if (imported) {
        const { bundle, sources } = importLegacyFiles({
          name: 'Block report',
          files: [
            {
              name: 'blocks.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
            },
          ],
        });
        definition = applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
        );
        definition.documents[0]!.editorSystem = structuredClone(f.document.editorSystem);
      }
      const document = definition.documents[0]!;
      store.saveApplication(projectId, 0, definition);
      store.applyApplication(projectId, 1, document.id);
      const file = join(dir, projectId, 'data.sqlite3');
      using db = openDatabase(file);
      using observer = new DatabaseSync(file, { readOnly: true });
      const table = (id: string) => quote(physicalTable(db, document.id, id));
      db.prepare(
        `INSERT INTO ${table(f.table.id)} (KEY,TITLE) VALUES('one','initial title')`,
      ).run();
      db.prepare(
        `INSERT INTO ${table(f.lines.id)} (OWNER,SEQ,TEXT,ACTIVE) VALUES('one',1,'first',1),('one',2,'second',1),('one',3,'third',1),('moved',4,'new fourth',1),('moved',5,'new fifth',1)`,
      ).run();
      const note = db.prepare(`INSERT INTO ${table(f.notes.id)} (PARENT,N,MEMO) VALUES(?,?,?)`);
      note.run('one', 1, 'Old note must not render');
      if (mode !== 'footer') note.run('moved', 2, 'New note only');
      db.prepare(
        `INSERT INTO ${table(f.lookup.id)} (CODE,LABEL) VALUES('D','original delete'),('U','original update')`,
      ).run();
      const seedToken = db.prepare(
        'INSERT INTO xtea_app_versions(document,table_id,record_key,token) VALUES(?,?,?,?)',
      );
      for (const id of ['D', 'U'])
        seedToken.run(document.id, f.lookup.id, JSON.stringify([id]), `seed-${id}`);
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
      const baseline = image(observer);
      const session = newRuntimeSession(db, document, 1);
      bindSession(db, session, document);
      const identity = {
        projectId,
        sessionId: session.id,
        definitionId: document.id,
        definitionRevision: 1,
      };
      const workspace = testApplicationWorkspacePort(db, identity);
      const capture = () => ({ local: image(db), durable: image(observer) });
      const rewinds: { before: ReturnType<typeof capture>; after: ReturnType<typeof capture> }[] =
        [];
      const checkpoints: ReturnType<typeof capture>[] = [];
      const afterWrites: ReturnType<typeof capture>[] = [];
      const coordinator = new ApplicationTransactionCoordinator(
        {
          ...workspace.port,
          rewind(use) {
            const before = capture();
            const result = workspace.port.rewind(use);
            rewinds.push({ before, after: capture() });
            return result;
          },
          commit(request) {
            const result = workspace.port.commit(request);
            checkpoints.push(capture());
            return result;
          },
        },
        identity,
      );
      const run = new BorrowedXf000Execution(
        {
          document,
          coordinator,
          reports: true,
          classifyOperator(view, doc, request) {
            if (request.form.kind === 'named' && request.form.tableId === f.table.id)
              afterWrites.push(capture());
            return classifyTableOperatorConstruction(view, doc, request);
          },
          authorize: () => {},
        },
        f.report.id,
        { KEY: 'one' },
      );
      const outcome = await run.start();
      expect(
        outcome.receipts,
        outcome.kind === 'failed' ? outcome.error.message : outcome.diagnostics.join('\n'),
      ).toHaveLength(mode === 'commit' ? 2 : 1);
      for (const receipt of outcome.receipts)
        expect(receipt).toMatchObject({ reason: 'explicit', outputIds: [], auditRows: 1 });
      const filename = String(session.attributes.FILE_AT_FAULT);
      expect(filename).toMatch(/^report-.+\.pdf$/);
      const outputId = filename.slice(7, -4);
      const failed = failedIndex === 0 ? 'Alpha' : 'Beta';
      const phaseRows = (label: string) =>
        label === 'Beta' && failedIndex === 0 ? [4, 5] : [1, 2, 3];
      const expectedLogs = ['Alpha', 'Beta'].flatMap((label) => {
        const interrupted = label === failed && mode !== 'null';
        return (interrupted ? [1, 2] : phaseRows(label)).flatMap((row) => [
          `${label} BR`,
          `${label} BR() ${row}`,
          ...(interrupted && row === 2 ? [] : [`${label} AR() ${row}`]),
        ]);
      });
      const row = (CODE: string, LABEL = CODE) => ({ CODE, LABEL });
      const entry = (
        operation: string,
        before: ReturnType<typeof row>[],
        after: ReturnType<typeof row>[],
      ) => {
        const payload = (rows: ReturnType<typeof row>[]) =>
          JSON.stringify({
            table: f.lookup.id,
            rows: rows.map((r) => ({ ...r, UPDCOUNTER: '0' })),
          });
        return {
          function_id: f.report.id,
          operation: 'operator-' + operation,
          before_json: payload(before),
          after_json: payload(after),
        };
      };
      const added = (from: ReturnType<typeof image>, code: string) => ({
        rows: [...from.rows, row(code)].sort((a, b) =>
          String(a.CODE).localeCompare(String(b.CODE)),
        ),
        audit: [...from.audit, entry('insert', [], [row(code)])],
        versions: [
          ...from.versions,
          { record_key: JSON.stringify([code]), token: expect.any(String) },
        ].sort((a, b) => String(a.record_key).localeCompare(String(b.record_key))),
      });
      const prefix = checkpoints[0]!.durable;
      expect(checkpoints[0]).toEqual({ local: prefix, durable: added(baseline, 'P') });
      if (mode === 'policy') {
        expect(outcome).toMatchObject({
          kind: 'failed',
          error: { message: expect.stringContaining('SQL replacement') },
        });
        expect(outcome.logs.filter((line) => line !== 'guest caught policy')).toEqual(expectedLogs);
        expect(outcome.diagnostics).toEqual([]);
        expect(run.reportOutput(outputId)).toBeUndefined();
        expect(rewinds).toEqual([]);
        expect(afterWrites).toEqual([]);
        expect(capture()).toEqual({ local: prefix, durable: prefix });
      } else {
        if (outcome.kind !== 'returned')
          throw outcome.kind === 'failed' ? outcome.error : Error('Unexpected report outcome');
        expect(outcome.logs).toEqual(
          mode === 'footer' ? expectedLogs : [...expectedLogs, 'Notes AR() moved 2'],
        );
        expect(outcome.result.returnMap).toMatchObject({
          RETURN_CODE: '99',
          AT_FAULT: failed,
          FILE_NAME: filename,
          Alpha_TAIL: failedIndex === 0 && mode !== 'null' ? '1' : '3',
          Beta_TAIL: failedIndex === 0 ? '5' : mode === 'null' ? '3' : '1',
        });
        if (mode === 'footer') {
          expect(outcome.result.returnMap).not.toHaveProperty('NEXT_PARENT');
          expect(outcome.result.returnMap).not.toHaveProperty('NEXT_VALUE');
        } else
          expect(outcome.result.returnMap).toMatchObject({
            NEXT_PARENT: 'moved',
            NEXT_VALUE: 'changed header',
            A_COUNT: 0,
          });
        const fault = rewinds[0]!;
        expect(fault.before.durable).toEqual(prefix);
        expect(fault.before.local).toEqual({
          rows: [row('A'), row('P'), row('U', 'updated')],
          audit: [
            ...prefix.audit,
            entry('update', [row('U', 'original update')], [row('U', 'updated')]),
            entry('delete', [row('D', 'original delete')], []),
            entry('insert', [], [row('A')]),
          ],
          versions: [
            { record_key: '["A"]', token: expect.any(String) },
            ...prefix.versions.map((v) =>
              v.record_key === '["P"]' ? v : { ...v, token: expect.any(String) },
            ),
          ],
        });
        for (const key of ['D', 'U']) {
          const before = prefix.versions.find((v) => v.record_key === JSON.stringify([key]))!;
          const changed = fault.before.local.versions.find(
            (v) => v.record_key === before.record_key,
          )!;
          expect(changed.token).not.toBe(before.token);
        }
        expect(fault.after).toEqual({ local: prefix, durable: prefix });
        if (mode !== 'null')
          expect(rewinds[1]).toEqual({ before: fault.after, after: fault.after });
        expect(afterWrites).toEqual(
          mode === 'footer' ? [] : [{ local: added(prefix, 'B'), durable: prefix }],
        );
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
          const inOrder = ['Alpha', 'Beta'].flatMap((label) => {
            const caption = [`${label} caption`];
            const rows = label === failed && mode !== 'null' ? [] : phaseRows(label);
            if (!rows.length) expect(text).not.toContain(`${label} heading`);
            for (const index of [1, 2, 3, 4, 5])
              if (!rows.includes(index)) expect(text).not.toContain(`${label} row ${index}`);
            return rows.length
              ? [...caption, `${label} heading`, ...rows.map((n) => `${label} row ${n}`)]
              : caption;
          });
          expect(text).not.toContain('Old note must not render');
          if (mode === 'footer') expect(text).not.toContain('New note only');
          inOrder.push(
            'Notes caption',
            'Notes heading',
            ...(mode === 'footer' ? [] : ['New note only']),
            'Footer changed header key moved',
          );
          for (const mark of inOrder) expect(text).toContain(mark);
          const positions = inOrder.map((mark) => text.indexOf(mark));
          expect(positions).toEqual(positions.toSorted((a, b) => a - b));
          expect(await run.start()).toEqual(outcome);
          expect(run.reportOutput(outputId)?.bytes).toEqual(pdf.bytes);
        }
        const probe = coordinator.borrow('inspect report pending tail');
        if (probe.kind !== 'owned') throw Error('Report did not retire its borrow');
        const pending = coordinator.manual(probe.owner, image);
        const durable = image(observer);
        if (mode === 'commit') {
          const b = afterWrites[0]!.local;
          expect(checkpoints[1]).toEqual({ local: b, durable: b });
          expect(durable).toEqual(b);
          expect(pending).toEqual(added(b, 'C'));
        } else {
          expect(durable).toEqual(prefix);
          expect(pending).toEqual(
            mode === 'render' || mode === 'footer' ? prefix : afterWrites[0]!.local,
          );
        }
        expect(coordinator.retire(probe.owner).kind).toBe('returned');
      }
    } finally {
      await store.closeExecutions();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
