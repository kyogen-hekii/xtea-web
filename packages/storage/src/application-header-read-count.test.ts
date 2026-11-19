import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ExecutionState,
  type ExecutionReply,
  type ExecuteQuery,
  executeQuerySchema,
  excelOutputSchema,
  newField,
  validateApplication,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { readXlsxStrings } from '../../../tests/fixtures/read-xlsx';
import { headerReadCountFixture } from '../../../tests/fixtures/header-read-count';
import { headerRule } from '../../../tests/fixtures/header-execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { LIST_READ_SCAN_LIMIT, listSnapshotRetention } from './application-list-read-snapshot';

function setup(change?: (m: ReturnType<typeof headerReadCountFixture>) => void, rows = 3) {
  const m = headerReadCountFixture('Read' + randomUUID().replaceAll('-', ''));
  change?.(m);
  const directory = mkdtempSync(join(tmpdir(), 'xtea-header-read-'));
  const store = new ProjectStore(directory);
  const id = store.create({ name: 'Read' }).id;
  store.saveApplication(id, 0, m.definition);
  store.applyApplication(id, 1, m.document.id);
  const db = openDatabase(join(directory, id, 'data.sqlite3'));
  try {
    const insert = db.prepare(
      'INSERT INTO ' +
        quoteIdentifier(physicalTable(db, m.document.id, m.rows.id)) +
        ' (YEAR,OWNER,SEQ,LABEL,COST) VALUES (?,?,?,?,?)',
    );
    db.exec('BEGIN');
    for (let seq = 1; seq <= rows; seq++)
      insert.run(2026, 'A'.padEnd(8), seq, 'row ' + seq, String(seq));
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  store.writeApplicationRecord(id, m.edit.id, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'Parent' },
  });
  const start = () =>
    store.startExecution(
      id,
      m.header.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: 2026, CODE: 'A' } },
      'owner',
    );
  const reply = (
    state: ExecutionState,
    input: Omit<Partial<ExecutionReply>, 'query'> & { query?: ExecuteQuery } = {},
  ) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        values: {},
        cancel: false,
        ...input,
        query: input.query ? executeQuerySchema.parse(input.query) : undefined,
      },
      'owner',
    );
  return { ...m, store, id, start, reply };
}
function sparseHeader(m: ReturnType<typeof headerReadCountFixture>, every = 100) {
  const detail = m.header.details[0]!;
  detail.attributes.InitialReadCount = '0';
  detail.attributes.InitialListing = 'T';
  m.rows.fields.push({
    ...newField('SCORE', 'Score'),
    type: 'INTEGER',
    size: 10,
    virtual: true,
    attributes: { TypeOptions: 'VIRTUAL' },
  });
  detail.filters = [
    { source: m.rows.id + '.SCORE', caption: 'Score', visible: true, options: 'GE,VALUE(1)' },
  ];
  detail.scripts.push({
    ...headerRule(
      `${m.rows.id}_SCORE.value=${m.rows.id}_SEQ.value%${every}===0?${m.rows.id}_SEQ.value:0;instance.returnMap.put('TRACE',String(instance.returnMap.get('TRACE')||'')+${m.rows.id}_SEQ.value+',');`,
      'AR',
      'BR()',
    ),
    id: 'sparse-filter',
  });
}

for (const imported of [false, true])
  for (const readAll of [false, true])
    test(`D14 XF300 ${imported ? 'imported' : 'authored'} sparse ${readAll ? 'read-all' : 'continuation'} defers AS until EOF and runs every row once`, async () => {
      const before = listSnapshotRetention();
      const f = setup((m) => {
        sparseHeader(m);
        if (imported) {
          const { bundle, sources } = importLegacyFiles({
            name: 'Sparse header',
            files: [
              {
                name: 'header.xeaf',
                base64: Buffer.from(exportRuntimeFunctionsXml(m.document)).toString('base64'),
              },
            ],
          });
          Object.assign(
            m.document,
            applicationFromLegacy(
              bundle,
              Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
            ).documents[0]!,
          );
        }
      }, 1203);
      try {
        let s = await f.start();
        let p = header(s).page!;
        expect(p.readCount).toBeGreaterThan(0);
        expect(p.readCount).toBeLessThanOrEqual(LIST_READ_SCAN_LIMIT);
        expect(p).toMatchObject({ loadedCount: Math.floor(p.readCount! / 100), hasMore: true });
        s = await f.reply(s, { action: 'headerQuery', query: { offset: 0 } });
        expect(header(s).page).toEqual(p);
        while (p.hasMore) {
          const previous = p.readCount!;
          s = await f.reply(s, {
            action: 'headerQuery',
            query: readAll ? { readAll: true } : { more: true, offset: previous },
          });
          p = header(s).page!;
          expect(p.readCount! - previous).toBeGreaterThan(0);
          if (!readAll) expect(p.readCount! - previous).toBeLessThanOrEqual(LIST_READ_SCAN_LIMIT);
        }
        expect(p).toMatchObject({ readCount: 1203, loadedCount: 12, total: 12, hasMore: false });
        expect(p.records.map((r) => r.key.SEQ)).toEqual(
          Array.from({ length: 12 }, (_, i) => String((i + 1) * 100)),
        );
        s = await f.reply(s, { action: 'headerQuery', query: { readAll: true } });
        const done = await f.reply(s, { cancel: true });
        expect(done.result).toMatchObject({ READS: 1203, SUMMARIES: 1 });
        expect(String(done.result?.TRACE).split(',').filter(Boolean).map(Number)).toEqual(
          Array.from({ length: 1203 }, (_, i) => i + 1),
        );
        expect(listSnapshotRetention()).toEqual(before);
      } finally {
        await f.store.closeExecutions();
        rmSync(f.store.root, { recursive: true, force: true });
      }
    });

for (const reset of [false, true])
  test(`D14 XF300 empty partial ${reset ? 'new search resets the cursor' : 'redraw and continuation'}; close never runs AS`, async () => {
    const before = listSnapshotRetention();
    const f = setup((m) => sparseHeader(m, 1000), 1203);
    try {
      let s = await f.start();
      const first = header(s).page!;
      expect(first.readCount).toBeGreaterThan(0);
      expect(first.readCount).toBeLessThanOrEqual(LIST_READ_SCAN_LIMIT);
      expect(first).toMatchObject({ loadedCount: 0, records: [], hasMore: true });
      s = await f.reply(s, { action: 'headerQuery', query: { offset: 0 } });
      expect(header(s).page).toEqual(first);
      s = await f.reply(s, {
        action: 'headerQuery',
        query: reset ? { refresh: randomUUID() } : { more: true, offset: first.readCount },
      });
      const next = header(s).page!;
      const newScanned = next.readCount! - (reset ? 0 : first.readCount!);
      expect(newScanned).toBeGreaterThan(0);
      expect(newScanned).toBeLessThanOrEqual(LIST_READ_SCAN_LIMIT);
      expect(next).toMatchObject({
        loadedCount: Math.floor(next.readCount! / 1000),
        hasMore: true,
      });
      const done = await f.reply(s, { cancel: true });
      expect(done.result?.SUMMARIES).toBeUndefined();
      expect(String(done.result?.TRACE).split(',').filter(Boolean)).toHaveLength(
        first.readCount! + newScanned,
      );
      expect(listSnapshotRetention()).toEqual(before);
    } finally {
      await f.store.closeExecutions();
      rmSync(f.store.root, { recursive: true, force: true });
    }
  });

function read(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  if (state.pending?.dialog.kind !== 'headerRead')
    throw new Error('Expected read offer: ' + JSON.stringify(state));
  return state.pending.dialog;
}
function header(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  if (state.pending?.dialog.kind !== 'header')
    throw new Error('Expected header: ' + JSON.stringify(state));
  return state.pending.dialog;
}

test('native exact blocks wait in the same invocation, resume once, cancel listing only and summarize once', async () => {
  const f = setup();
  const first = await f.start();
  expect(read(first)).toMatchObject({
    tab: 'tasks',
    nextRow: 2,
    countUnit: 1,
    page: { readCount: 1 },
  });
  expect(read(first).page.records).toHaveLength(1);
  expect(f.store.executionState(f.id, first.id, 'owner')).toEqual(first);
  expect(() => f.store.executionState(f.id, first.id, 'stranger')).toThrow();
  expect(() => f.reply(first, { choice: 0, values: { nextRow: '9' } })).toThrow('読取位置');
  expect(() => f.reply(first, { choice: 0, values: { countUnit: 'NaN' } })).toThrow('整数');
  const second = await f.reply(first, { choice: 0 });
  expect(read(second).page.records).toHaveLength(2);
  expect(await f.reply(first, { choice: 0 })).toEqual(second);
  expect(() => f.reply(first, { choice: 2 })).toThrow('異なる内容');
  const final = await f.reply(second, { cancel: true });
  expect(header(final).page?.records).toHaveLength(2);
  const done = await f.reply(final, { cancel: true });
  expect(done.result).toMatchObject({ SUMMARIES: 1, READS: 2 });
});

test('changed count and exact EOF still offer; restart clears rows but deliberately rereads in the retained VM', async () => {
  const f = setup();
  let state = await f.start();
  state = await f.reply(state, { choice: 0, values: { countUnit: '2' } });
  expect(read(state)).toMatchObject({ nextRow: 4, countUnit: 2 });
  expect(read(state).page.records).toHaveLength(3);
  state = await f.reply(state, { choice: 1, values: { nextRow: '2', countUnit: '1' } });
  expect(read(state).page.records.map((r) => r.key.SEQ)).toEqual(['2']);
  state = await f.reply(state, { choice: 2 });
  expect(header(state).page?.records.map((r) => r.key.SEQ)).toEqual(['2', '3']);
  expect((await f.reply(state, { cancel: true })).result).toMatchObject({ READS: 5, SUMMARIES: 1 });
});

test('D13 zero starts with a page; explicit read-all retains evaluated lists beyond 1000 and sorts without replay', async () => {
  const f = setup((m) => {
    m.header.details[0]!.attributes.InitialReadCount = '0';
    m.rows.fields.push({ ...newField('V', 'Computed'), virtual: true });
    m.header.details[0]!.columns.push({
      source: m.rows.id + '.V',
      caption: 'Computed',
      visible: true,
      options: '',
    });
    m.header.details[0]!.attributes.OrderBy = m.rows.id + '.V(D)';
    m.header.details[0]!.scripts.push(
      headerRule(
        `${m.rows.id}_V.setValue(String(2000 - Number(${m.rows.id}_SEQ.getValue())).padStart(4,'0'));`,
        'AR',
        'AR()',
      ),
    );
  }, 1002);
  let state = await f.start();
  expect(header(state).page).toMatchObject({
    total: 1002,
    readCount: 50,
    limit: 50,
    hasMore: true,
    loadedCount: 50,
  });
  state = await f.reply(state, {
    action: 'headerQuery',
    query: { offset: 50, more: true, readAll: true },
  });
  expect(header(state).page).toMatchObject({
    total: 1002,
    readCount: 1002,
    limit: 50,
    hasMore: false,
  });
  state = await f.reply(state, { action: 'headerQuery', query: { offset: 50 } });
  expect(header(state).page?.records[0]!.key.SEQ).toBe('51');
  state = await f.reply(state, { action: 'headerQuery', query: { offset: 0 } });
  state = await f.reply(state, {
    action: 'headerQuery',
    query: { sort: f.rows.id + '.SEQ', direction: 'desc' },
  });
  expect(header(state).page?.records[0]!.key.SEQ).toBe('1002');
  expect((await f.reply(state, { cancel: true })).result).toMatchObject({
    READS: 1002,
    SUMMARIES: 1,
  });
});

for (const imported of [false, true])
  test(`D13 header ${imported ? 'imported' : 'authored'} pages in one tab owner, preserves checks and runs AS once on complete read`, async () => {
    const f = setup((m) => {
      m.header.details[0]!.attributes.InitialReadCount = '0';
      m.header.details[0]!.attributes.DetailFunction = '';
      m.header.details[0]!.buttons.push({
        action: 'OUTPUT',
        caption: 'Excel',
        number: '8',
        position: 6,
      });
      m.header.scripts.find((s) => s.phase === 'AS()')!.text +=
        `\n${m.table.id}_TITLE.setValue('summary '+instance.getVariant('reads'));`;
      m.header.details[0]!.buttons.push({
        action: 'RETURN_ROWS',
        caption: '返信',
        number: '6',
        position: 5,
      });
      if (imported) {
        const { bundle, sources } = importLegacyFiles({
          name: 'Paged header',
          files: [
            {
              name: 'header.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(m.document)).toString('base64'),
            },
          ],
        });
        const importedDocument = applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
        ).documents[0]!;
        Object.assign(m.document, importedDocument);
      }
    }, 123);
    let state = await f.start();
    const first = header(state).page!;
    expect(header(state).header.values[f.table.id + '.TITLE']).toBe('Parent');
    expect(first).toMatchObject({ readCount: 50, loadedCount: 50, hasMore: true, pagedRead: true });
    expect(first.records).toHaveLength(50);
    const firstRow = first.records[0]!;
    state = await f.reply(state, {
      action: 'headerCheck',
      selection: { key: firstRow.key, revision: firstRow.revision },
    });
    state = await f.reply(state, { action: 'headerQuery', query: { offset: 50, more: true } });
    expect(header(state).page).toMatchObject({
      offset: 50,
      readCount: 100,
      loadedCount: 100,
      hasMore: true,
    });
    expect(header(state).checkedKeys).toHaveLength(1);
    expect(header(state).header.values[f.table.id + '.TITLE']).toBe('Parent');
    state = await f.reply(state, { action: 'headerQuery', query: { offset: 0 } });
    expect(header(state).page?.records).toEqual(first.records);
    state = await f.reply(state, {
      action: 'headerQuery',
      query: { readAll: true },
    });
    expect(header(state).page).toMatchObject({
      offset: 0,
      readCount: 123,
      loadedCount: 123,
      total: 123,
      hasMore: false,
    });
    expect(header(state).header.values[f.table.id + '.TITLE']).toBe('summary 123');
    const workbook = f.store.outputExecutionExcel(
      f.id,
      state.id,
      excelOutputSchema.parse({
        stepId: state.pending!.stepId,
        source: header(state).buttons.find((b) => b.action === 'OUTPUT')!.id,
        values: {},
      }),
      'owner',
    );
    expect(
      Object.values(readXlsxStrings(workbook.bytes)).some((value) => value.endsWith('row 123')),
    ).toBe(true);
    expect((await f.reply(state, { cancel: true })).result).toMatchObject({
      READS: 123,
      SUMMARIES: 1,
    });
  });

for (const action of ['ADD', 'HEADER'] as const)
  test(`RV-03 ${action} relists after the second D13 page with a clean source cursor`, async () => {
    const f = setup((m) => {
      m.header.details[0]!.attributes.InitialReadCount = '0';
      m.header.attributes.HeaderFunction = m.child.id;
      m.child.scripts = [
        headerRule(
          `instance.returnMap.put('RETURN_CODE','${action === 'ADD' ? '10' : '20'}');`,
          'execute',
        ),
      ];
    }, 123);
    let state = await f.start();
    state = await f.reply(state, { action: 'headerQuery', query: { more: true, offset: 50 } });
    expect(header(state).page).toMatchObject({ loadedCount: 100, offset: 50 });
    state = await f.reply(state, { action: 'headerButton', source: action === 'ADD' ? '1' : '0' });
    expect(state.status, state.error).toBe('waiting');
    expect(header(state).page).toMatchObject({
      readCount: 50,
      loadedCount: 50,
      offset: 0,
      hasMore: true,
    });
    expect(header(state).query).toMatchObject({ offset: 0 });
    expect(header(state).query.more).toBeUndefined();
    expect(header(state).query.readAll).toBeUndefined();
    state = await f.reply(state, {
      action: 'headerQuery',
      query: { ...header(state).query, readAll: true },
    });
    expect((await f.reply(state, { cancel: true })).result).toMatchObject({
      READS: 223,
      // HEADER-20 also completes the fixture's other (empty, readable) tab.
      SUMMARIES: action === 'HEADER' ? 2 : 1,
    });
  });

for (const all of [false, true])
  test(`RV-02 XF300 keeps source positions after deletion during ${all ? 'read-all' : 'continuation'}`, async () => {
    const f = setup((m) => {
      m.header.details[0]!.attributes.InitialReadCount = '0';
      m.header.details[0]!.scripts.push(
        headerRule(
          `if(Number(${m.rows.id}_SEQ.value)===75){var op=instance.createTableOperator('DELETE','${m.rows.id}');op.addKeyValue('YEAR',2026);op.addKeyValue('OWNER','A');op.addKeyValue('SEQ',1);op.execute();}`,
          'AR',
          'AR()',
        ),
      );
    }, 101);
    let state = await f.start();
    while (header(state).page!.hasMore)
      state = await f.reply(state, {
        action: 'headerQuery',
        query: all ? { readAll: true } : { more: true, offset: header(state).page!.readCount },
      });
    expect(header(state).page).toMatchObject({
      readCount: 101,
      loadedCount: 101,
      missingCount: 0,
      hasMore: false,
    });
    expect((await f.reply(state, { cancel: true })).result).toMatchObject({
      READS: 101,
      SUMMARIES: 1,
    });
  });

for (const all of [false, true])
  test(`RV-02 XF300 undone delete/reinsert reports a missing key without repeating a source row (${all ? 'all' : 'more'})`, async () => {
    const f = setup((m) => {
      m.header.details[0]!.attributes.InitialReadCount = '0';
      m.header.details[0]!.scripts.push(
        headerRule(
          `if(Number(${m.rows.id}_SEQ.value)===1){var d=instance.createTableOperator('DELETE','${m.rows.id}');d.addKeyValue('YEAR',2026);d.addKeyValue('OWNER','A');d.addKeyValue('SEQ',40);d.execute();}if(Number(${m.rows.id}_SEQ.value)===50){var i=instance.createTableOperator('INSERT','${m.rows.id}');i.addValue('YEAR',2026);i.addValue('OWNER','A');i.addValue('SEQ',40);i.addValue('LABEL','reinserted');i.addValue('COST','40');i.execute();}`,
          'AR',
          'AR()',
        ),
      );
    }, 101);
    let state = await f.start();
    expect(header(state).page).toMatchObject({
      readCount: 51,
      loadedCount: 50,
      missingCount: 1,
      hasMore: true,
    });
    while (header(state).page!.hasMore)
      state = await f.reply(state, {
        action: 'headerQuery',
        query: all ? { readAll: true } : { more: true, offset: header(state).page!.readCount },
      });
    expect(header(state).page).toMatchObject({
      readCount: 101,
      loadedCount: 100,
      missingCount: 1,
      hasMore: false,
    });
    expect((await f.reply(state, { cancel: true })).result).toMatchObject({
      READS: 100,
      SUMMARIES: 1,
    });
  });

test('RV-06 XF300 tab re-search replaces its key reservation and frame close releases it', async () => {
  const before = listSnapshotRetention(),
    f = setup((m) => {
      m.header.details[0]!.attributes.InitialReadCount = '0';
    }, 123);
  try {
    let s = await f.start();
    expect(header(s).page!.loadedCount).toBe(50);
    const held = listSnapshotRetention();
    expect(held.keys - before.keys).toBe(123);
    s = await f.reply(s, {
      action: 'headerQuery',
      query: { offset: 0, refresh: randomUUID() },
    });
    expect(listSnapshotRetention()).toEqual(held);
    s = await f.reply(s, { cancel: true });
    expect(s.status, s.error).toBe('completed');
    expect(listSnapshotRetention()).toEqual(before);
  } finally {
    await f.store.closeExecutions();
  }
});

test('per-tab count, composite parent conditions and unrelated schema retain their pages and query', async () => {
  const f = setup((m) => {
    m.header.details[1]!.attributes.InitialReadCount = '2';
  });
  f.store.writeApplicationRecord(f.id, f.document.id + '_NOTE_EDIT', 'create', {
    definitionRevision: 1,
    values: { DAY: '2026-10-13', REF: 'A', TEXT: 'note' },
  });
  let state = await f.start();
  state = await f.reply(state, { choice: 2 });
  expect(header(state).page?.records).toHaveLength(3);
  state = await f.reply(state, { action: 'headerTab', source: 'notes' });
  expect(header(state).page?.records[0]?.values[f.document.id + '_NOTE.TEXT']).toBe('note');
  state = await f.reply(state, { action: 'headerTab', source: 'tasks' });
  expect(header(state).page?.records).toHaveLength(3);
  state = await f.reply(state, { action: 'headerQuery', query: { search: 'missing' } });
  expect(header(state).page?.records).toEqual([]);
  await f.reply(state, { cancel: true });
});

test('primary-stage rejection ends a short native SQL block; terminal rejection still counts toward the offer', async () => {
  for (const phase of ['BR()', 'AR()']) {
    const f = setup((m) => {
      m.header.details[0]!.attributes.InitialReadCount = '2';
      m.rows.fields.push({ ...newField('V', 'Computed'), virtual: true });
      m.header.details[0]!.columns.push({
        source: m.rows.id + '.V',
        caption: 'Computed',
        visible: true,
        options: '',
      });
      m.header.details[0]!.filters = [
        {
          source: m.rows.id + '.V',
          caption: 'Computed',
          visible: true,
          options: 'VALUE(accept),SCAN',
        },
      ];
      m.header.details[0]!.scripts.push({
        ...headerRule(`${m.rows.id}_V.setValue('accept');`, 'BR'),
        attributes: {},
      });
      m.header.details[0]!.attributes.InitialListing = 'T';
      m.header.details[0]!.scripts.push(
        headerRule(
          `${m.rows.id}_V.setValue(${m.rows.id}_SEQ.getValue() == 1 ? 'reject' : 'accept');`,
          'AR',
          phase,
        ),
      );
    });
    let state = await f.start();
    if (phase === 'BR()') {
      expect(header(state).page?.records.map((r) => r.key.SEQ)).toEqual(['2']);
    } else {
      expect(read(state).page.records.map((r) => r.key.SEQ)).toEqual(['2']);
      state = await f.reply(state, { cancel: true });
    }
    await f.reply(state, { cancel: true });
  }
});

test('failed or cancelled read waits roll back pending rule writes', async () => {
  for (const failure of ['cancel', 'throw']) {
    const f = setup((m) => {
      m.header.scripts.unshift({
        ...headerRule(
          `var op=instance.createTableOperator('UPDATE','${m.table.id}');op.addValue('TITLE','pending');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();`,
          'AR',
          'AR()',
        ),
        id: 'pending-update',
      });
      if (failure === 'throw')
        m.header.details[0]!.scripts.push(
          headerRule(
            `if(instance.getVariant('reads') == 2) throw 'late read failure';`,
            'AR',
            'AR()',
          ),
        );
    });
    const first = await f.start();
    read(first);
    const done =
      failure === 'cancel'
        ? await f.store.cancelExecution(f.id, first.id, 'owner')
        : await f.reply(first, { choice: 0 });
    expect(done.status).toBe(failure === 'cancel' ? 'cancelled' : 'completed');
    if (failure !== 'cancel') expect(done.result?.RETURN_CODE).toBe('99');
    expect(
      f.store.applicationRecord(f.id, f.edit.id, { TENANT: '2026', CODE: 'A' }).values[
        f.table.id + '.TITLE'
      ],
    ).toBe('Parent');
  }
});

test('read count validation accepts native int syntax and retains unknown settings', () => {
  for (const value of ['', '0', '+01', '2147483647']) {
    const m = headerReadCountFixture();
    m.header.details[0]!.attributes = { InitialReadCount: value, UNKNOWN: 'retained' };
    expect(
      validateApplication(m.definition).filter((i) => i.message.includes('InitialReadCount')),
    ).toEqual([]);
  }
  for (const value of ['-1', ' 1', '1.5', '2147483648']) {
    const m = headerReadCountFixture();
    m.header.details[0]!.attributes.InitialReadCount = value;
    expect(
      validateApplication(m.definition).some((i) => i.message.includes('InitialReadCount')),
    ).toBe(true);
  }
});

test('row input and child waits resume exactly once before native continuation, keeping the tab cell identity', async () => {
  const f = setup((m) => {
    m.header.details[0]!.scripts.push(
      headerRule(
        `
      if (instance.getVariant('reads') === 2) {
        var cellBefore = ${m.rows.id}_LABEL;
        session.getInputDialog().request('row wait');
        if (cellBefore !== ${m.rows.id}_LABEL) throw 'wait identity';
        instance.callFunction('${m.child.id}');
        instance.returnMap.put('RESUMED', (instance.returnMap.get('RESUMED') || 0) + 1);
      }
    `,
        'AR',
        'AR()',
      ),
    );
  });
  const first = await f.start();
  read(first);
  const wait = await f.reply(first, { choice: 0 });
  expect(wait.pending?.dialog.title).toBe('row wait');
  const second = await f.reply(wait, {});
  expect(read(second).page.records).toHaveLength(2);
  expect(await f.reply(wait, {})).toEqual(second);
  const final = await f.reply(second, { cancel: true });
  const done = await f.reply(final, { cancel: true });
  expect(done.result).toMatchObject({ RESUMED: 1, READS: 2, SUMMARIES: 1 });
});

test('child return 20 requeries with a fresh native read dialog; cancellation preserves only explicitly committed effects', async () => {
  for (const commit of [false, true]) {
    const f = setup((m) => {
      m.child.scripts = [
        headerRule(
          `
        var op=instance.createTableOperator('UPDATE','${m.table.id}');
        op.addValue('TITLE','child');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();
        ${commit ? 'instance.commit();' : ''}
        instance.returnMap.put('RETURN_CODE','20');
      `,
          'execute',
        ),
      ];
    });
    const first = await f.start();
    const frame = await f.reply(first, { cancel: true });
    const requery = await f.reply(frame, { action: 'headerButton', source: '2' });
    expect(read(requery).page.records).toHaveLength(1);
    expect(requery.commits).toBe(commit ? 1 : 0);
    await f.store.cancelExecution(f.id, requery.id, 'owner');
    expect(
      f.store.applicationRecord(f.id, f.edit.id, { TENANT: '2026', CODE: 'A' }).values[
        f.table.id + '.TITLE'
      ],
    ).toBe(commit ? 'child' : 'Parent');
  }
});

test('RV-01 reused native numeric cells initialize to number zero on every row/block/restart/requery', async () => {
  const f = setup((m) => {
    m.header.details[0]!.scripts.unshift({
      ...headerRule(
        `
        if (${m.rows.id}_SEQ.getValue() !== 0 || ${m.rows.id}_COST.getValue() !== 0) throw 'numeric BR initialization';
        if (typeof numericCell !== 'undefined' && numericCell !== ${m.rows.id}_SEQ) throw 'numeric cell identity';
        var numericCell = ${m.rows.id}_SEQ;
      `,
        'BR',
      ),
      attributes: {},
    });
    m.header.details[0]!.scripts.push(
      headerRule(`${m.rows.id}_SEQ.setValue(''); ${m.rows.id}_COST.setValue('');`, 'AR', 'AR()'),
    );
  });
  let state = await f.start();
  read(state);
  state = await f.reply(state, { choice: 0 });
  expect(read(state).page.records).toHaveLength(2);
  state = await f.reply(state, { choice: 1, values: { nextRow: '1' } });
  expect(read(state).page.records).toHaveLength(1);
  state = await f.reply(state, { choice: 2 });
  expect(header(state).page?.records).toHaveLength(3);
  state = await f.reply(state, { action: 'headerQuery', query: {} });
  read(state);
  state = await f.reply(state, { choice: 2 });
  expect((await f.reply(state, { cancel: true })).result).toMatchObject({ READS: 8, SUMMARIES: 2 });
});

test('RV-02 browser-shaped empty filters page completed rows without repeating read effects or summary', async () => {
  const f = setup(undefined, 52);
  let state = await f.start();
  state = await f.reply(state, { choice: 2 });
  state = await f.reply(state, {
    action: 'headerQuery',
    query: { search: '', filters: '{}', direction: 'asc', offset: 50 },
  });
  expect(header(state).page?.records.map((r) => r.key.SEQ)).toEqual(['51', '52']);
  state = await f.reply(state, {
    action: 'headerQuery',
    query: { search: '', filters: '{}', direction: 'asc', offset: 0 },
  });
  expect(header(state).page?.records[0]?.key.SEQ).toBe('1');
  expect((await f.reply(state, { cancel: true })).result).toMatchObject({
    READS: 52,
    SUMMARIES: 1,
  });
});

test.each([1000, 1])(
  'RV-03 initial (%i) and additional 1000-row native blocks are not XF310 batch limits',
  async (initial) => {
    const f = setup((m) => {
      m.header.details[0]!.attributes.InitialReadCount = String(initial);
    }, 1001);
    let state = await f.start();
    expect(read(state).page.records).toHaveLength(initial);
    state = await f.reply(state, { choice: 0, values: { countUnit: '1000' } });
    if (initial === 1) {
      expect(read(state).page.records).toHaveLength(1001);
      state = await f.reply(state, { cancel: true });
    }
    expect(header(state).page?.total).toBe(1001);
    expect((await f.reply(state, { cancel: true })).result).toMatchObject({
      READS: 1001,
      SUMMARIES: 1,
    });
  },
);

test('RV-04 physical definition order remains source SQL order even when AR changes its display values', async () => {
  const f = setup((m) => {
    m.header.details[0]!.attributes.InitialReadCount = '2';
    m.header.details[0]!.attributes.OrderBy = m.rows.id + '.COST(A)';
    m.header.details[0]!.scripts.push(
      headerRule(
        `${m.rows.id}_COST.setValue(-Number(${m.rows.id}_COST.getValue()));`,
        'AR',
        'AR()',
      ),
    );
  });
  let state = await f.start();
  expect(read(state).page.records.map((r) => r.key.SEQ)).toEqual(['1', '2']);
  state = await f.reply(state, { choice: 2 });
  expect(header(state).page?.records.map((r) => r.key.SEQ)).toEqual(['1', '2', '3']);
  expect(header(state).page?.records.map((r) => r.values[f.rows.id + '.COST'])).toEqual([
    '-1',
    '-2',
    '-3',
  ]);
  state = await f.reply(state, {
    action: 'headerQuery',
    query: { sort: f.rows.id + '.COST', direction: 'asc' },
  });
  expect(header(state).page?.records.map((r) => r.key.SEQ)).toEqual(['3', '2', '1']);
  expect((await f.reply(state, { cancel: true })).result).toMatchObject({ READS: 3, SUMMARIES: 1 });
});

test('RV-04 physical descending SQL order survives REFLECT selection on its order field', async () => {
  const f = setup((m) => {
    m.header.details[0]!.attributes.InitialReadCount = '0';
    m.header.details[0]!.attributes.InitialListing = 'T';
    m.header.details[0]!.attributes.OrderBy = m.rows.id + '.COST(D)';
    m.header.details[0]!.filters = [
      { source: m.rows.id + '.COST', caption: 'Cost', visible: true, options: 'VALUE(99),REFLECT' },
    ];
  });
  const state = await f.start();
  expect(header(state).page?.records.map((r) => r.key.SEQ)).toEqual(['3', '2', '1']);
  expect(header(state).page?.records.map((r) => r.values[f.rows.id + '.COST'])).toEqual([
    '99.00',
    '99.00',
    '99.00',
  ]);
  await f.reply(state, { cancel: true });
});

test('RV-04 evaluated blocks stay in source order until the post-AS final sort; summary wait does not replay reads', async () => {
  const f = setup((m) => {
    m.header.details[0]!.attributes.InitialReadCount = '2';
    m.rows.fields.push({ ...newField('V', 'Computed'), virtual: true });
    m.header.details[0]!.attributes.OrderBy = m.rows.id + '.V(D)';
    m.header.details[0]!.scripts.push(
      headerRule(`${m.rows.id}_V.setValue(String(${m.rows.id}_SEQ.getValue()));`, 'AR', 'AR()'),
    );
    m.header.scripts.push({
      ...headerRule("session.getInputDialog().request('AS before final sort');", 'AR', 'AS()'),
      id: 'summary-dialog',
    });
  });
  let state = await f.start();
  expect(read(state).page.records.map((r) => r.key.SEQ)).toEqual(['1', '2']);
  state = await f.reply(state, { choice: 2 });
  expect(state.pending?.dialog.title).toBe('AS before final sort');
  state = await f.reply(state, {});
  expect(header(state).page?.records.map((r) => r.key.SEQ)).toEqual(['3', '2', '1']);
  expect((await f.reply(state, { cancel: true })).result).toMatchObject({ READS: 3, SUMMARIES: 1 });
});

test('RV-06 column resort prepends the clicked column to definition order, including tied values and RETURN_ROWS', async () => {
  for (const orderBy of ['COST(D)', 'qualified', 'evaluated']) {
    const f = setup((m) => {
      const detail = m.header.details[0]!;
      detail.attributes.OrderBy = orderBy === 'qualified' ? m.rows.id + '.COST(D)' : orderBy;
      if (orderBy === 'evaluated') {
        m.rows.fields.push({ ...newField('V', 'Computed'), virtual: true });
        detail.attributes.OrderBy = 'project.TITLE(A);' + m.rows.id + '.V(D)';
        detail.scripts.push(
          headerRule(`${m.rows.id}_V.setValue(String(${m.rows.id}_SEQ.getValue()));`, 'AR', 'AR()'),
        );
      }
      detail.attributes.DetailFunction = '';
      detail.buttons.push({ action: 'RETURN_ROWS', caption: '返信', number: '6', position: 5 });
      detail.scripts.push(headerRule(`${m.rows.id}_LABEL.setValue('tied');`, 'AR', 'AR()'));
    });
    let state = await f.start();
    state = await f.reply(state, { choice: 2 });
    expect(header(state).page?.records.map((r) => r.key.SEQ)).toEqual(['3', '2', '1']);
    for (const row of header(state).page!.records)
      state = await f.reply(state, {
        action: 'headerCheck',
        selection: { key: row.key, revision: row.revision },
      });
    for (const direction of ['asc', 'desc'] as const) {
      state = await f.reply(state, {
        action: 'headerQuery',
        query: { sort: f.rows.id + '.LABEL', direction },
      });
      expect(header(state).page?.records.map((r) => r.key.SEQ)).toEqual(['3', '2', '1']);
      expect(header(state).checkedKeys).toHaveLength(3);
      state = await f.reply(state, { action: 'headerRows', selections: [] });
    }
    expect((await f.reply(state, { cancel: true })).result).toMatchObject({
      [f.rows.id + '.SEQ']: '3<ListSeparator>2<ListSeparator>1',
      READS: 3,
      SUMMARIES: 1,
    });
  }
});

test('RV-07 delayed read replies preserve serialized snapshots after further blocks, restart, resort and requery', async () => {
  const f = setup();
  const first = await f.start();
  const savedFirst = structuredClone(first);
  const second = await f.reply(first, { choice: 0 });
  const savedSecond = structuredClone(second);
  expect(read(savedSecond).page).toMatchObject({ readCount: 2 });
  expect(read(savedSecond).page.records).toHaveLength(2);
  const third = await f.reply(second, { choice: 0 });
  const savedThird = structuredClone(third);
  expect(read(third).page.records).toHaveLength(3);
  expect(await f.reply(first, { choice: 0 })).toEqual(savedSecond);
  expect(await f.reply(second, { choice: 0 })).toEqual(savedThird);
  expect(first).toEqual(savedFirst);
  expect(second).toEqual(savedSecond);
  expect(f.store.executionState(f.id, first.id, 'owner')).toEqual(savedThird);
  expect(() => f.reply(first, { choice: 2 })).toThrow('異なる内容');
  let state = await f.reply(third, { choice: 1, values: { nextRow: '1' } });
  state = await f.reply(state, { choice: 2 });
  state = await f.reply(state, {
    action: 'headerQuery',
    query: { sort: f.rows.id + '.SEQ', direction: 'desc' },
  });
  expect(header(state).page?.records.map((r) => r.key.SEQ)).toEqual(['3', '2', '1']);
  state = await f.reply(state, { action: 'headerQuery', query: { refresh: randomUUID() } });
  read(state);
  state = await f.reply(state, { choice: 2 });
  expect((await f.reply(state, { cancel: true })).result).toMatchObject({ READS: 9, SUMMARIES: 2 });
  expect(await f.reply(first, { choice: 0 })).toEqual(savedSecond);
  expect(await f.reply(second, { choice: 0 })).toEqual(savedThird);
});

test('RV-05 RETURN_ROWS resolves all server-owned checks across pages, rejects forged selections and follows retained resort order', async () => {
  const f = setup((m) => {
    m.header.details[0]!.attributes.InitialReadCount = '0';
    m.header.details[0]!.attributes.DetailFunction = '';
    m.header.details[0]!.buttons.push({
      action: 'RETURN_ROWS',
      caption: '返信',
      number: '6',
      position: 5,
    });
  }, 52);
  let state = await f.start();
  const first = header(state).page!.records[0]!;
  state = await f.reply(state, {
    action: 'headerCheck',
    selection: { key: first.key, revision: first.revision },
  });
  state = await f.reply(state, {
    action: 'headerQuery',
    query: { filters: '{}', offset: 50, more: true },
  });
  const last = header(state).page!.records[1]!;
  state = await f.reply(state, {
    action: 'headerCheck',
    selection: { key: last.key, revision: last.revision },
  });
  const unchecked = header(state).page!.records[0]!;
  expect(() =>
    f.reply(state, {
      action: 'headerRows',
      selections: [{ key: unchecked.key, revision: unchecked.revision }],
    }),
  ).toThrow('チェックボックス');
  expect(() =>
    f.reply(state, { action: 'headerRows', selections: [{ key: last.key, revision: 'forged' }] }),
  ).toThrow('表示された');
  state = await f.reply(state, {
    action: 'headerRows',
    selections: [{ key: last.key, revision: last.revision }],
  });
  header(state);
  state = await f.reply(state, {
    action: 'headerQuery',
    query: { filters: '{}', sort: f.rows.id + '.SEQ', direction: 'desc' },
  });
  state = await f.reply(state, { action: 'headerRows', selections: [] });
  expect((await f.reply(state, { cancel: true })).result?.[f.rows.id + '.SEQ']).toBe(
    '52<ListSeparator>1',
  );
});
