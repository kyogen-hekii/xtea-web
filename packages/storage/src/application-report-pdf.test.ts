import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { newField, reportDefinition, reportPageSizes, type ExecutionState } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { subDbPath } from './subdb';
import { certificateReportFixture } from '../../../tests/fixtures/certificate-report';
import { reportFixture, reportRule } from '../../../tests/fixtures/report-pdf';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { renderReportPdf } from './application-report-pdf';

function setup(change?: (f: ReturnType<typeof reportFixture>) => void, prefix = 'Invoice') {
  const f = reportFixture(prefix);
  change?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-pdf-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const input = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
  const start = () => store.startExecution(id, f.root.id, input, 'owner');
  const output = (state: ExecutionState) =>
    store.executionOutput(id, state.id, state.outputs![0]!.id, 'owner');
  return { ...f, store, id, start, output, input };
}
test('I04 XF290 reads its sub-DB primary, references main and does not produce a partial PDF if unbound', async () => {
  const f = setup((fixture) => {
    fixture.document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
    fixture.root.scripts[0]!.text = `var party=instance.createTableOperator('Insert','${fixture.lookup.id}');party.setValueOf('CODE','P');party.setValueOf('LABEL','Reference party');party.execute();instance.parmMap.put('KEY','one');instance.callFunction('${fixture.report.id}');`;
  }, 'RemotePDF');
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  const shadow = quote(physicalTable(db, f.document.id, f.table.id));
  const party = quote(physicalTable(db, f.document.id, f.lookup.id));
  try {
    const source = join(f.store.root, 'remote-pdf.sqlite');
    const writer = new DatabaseSync(source);
    writer.exec(
      "CREATE TABLE physical_report(KEY TEXT NOT NULL PRIMARY KEY,TITLE TEXT,LOOKUP TEXT,PRIVATE TEXT); INSERT INTO physical_report VALUES('one','Snapshot PDF','P','hidden')",
    );
    writer.close();
    const binding = f.store.bindSubDb(f.id, 'READ', source, f.document.id);
    const snapshot = join(f.store.root, f.id, subDbPath(binding));
    const bytes = readFileSync(snapshot);
    f.table.attributes = { DB: 'READ', ModuleID: 'physical_report' };
    // Synthetic active metadata exercises routing, not publication/migration.
    db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
      JSON.stringify(f.definition),
    );
    db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
      JSON.stringify(f.table),
      f.document.id,
      f.table.id,
    );
    f.store.unbindSubDb(f.id, 'READ', f.document.id);
    const missing = await f.start();
    expect(missing.status).toBe('failed');
    expect(missing.error).toContain('サブDB');
    expect(missing.outputs).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) AS n FROM ' + party).get()!.n).toBe(0);
    f.store.bindSubDb(f.id, 'READ', source, f.document.id);
    const state = await f.store.startExecution(
      f.id,
      f.root.id,
      { ...f.input, requestId: randomUUID() },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    expect((await inspectPdf(f.output(state).bytes)).text).toContain(
      'Snapshot PDF / Reference party / computed',
    );
    expect(db.prepare('SELECT COUNT(*) AS n FROM ' + shadow).get()!.n).toBe(0);
    expect(readFileSync(snapshot)).toEqual(bytes);
  } finally {
    db.close();
  }
});

test.each(['Invoice', 'Inspection'])(
  'XF290 %s reads caller-uncommitted data, references, retained variants and returns real replay-safe PDF',
  async (prefix) => {
    const f = setup(undefined, prefix);
    const state = await f.start();
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({
      RETURN_CODE: '00',
      EVENTS: 'BR|BR()|BR(party)|AR(party)|AR()',
    });
    expect(state.commits).toBe(1);
    expect(state.outputs).toHaveLength(1);
    const output = f.output(state);
    expect(Buffer.from(output.bytes).subarray(0, 5).toString()).toBe('%PDF-');
    expect(state.result!.FILE_NAME).toBe(output.name);
    const inspected = await inspectPdf(output.bytes);
    expect(inspected.sizes).toEqual([{ width: 595, height: 420 }]);
    expect(inspected.text).toContain('Uncommitted record / Reference party / computed');
    expect(inspected.text).toContain('Report title');
    expect(inspected.text).toContain('--1--');
    expect(inspected.operators[0]).toMatch(/0\.5 w/);
    expect((await f.start()).id).toBe(state.id);
    expect(f.output(state).bytes).toEqual(output.bytes);
    expect(() => f.store.executionOutput(f.id, state.id, output.id, 'foreign')).toThrow();
    const other = f.store.create({ name: 'Foreign project' }).id;
    expect(() => f.store.executionOutput(other, state.id, output.id, 'owner')).toThrow();
    f.store.endApplicationSession(f.id, 'owner');
    expect(() => f.output(state)).toThrow();
  },
);
test('primary qualified keys take precedence; missing keys fail and missing records close with 01', async () => {
  const f = setup((f) => {
    f.root.scripts[0]!.text = '';
  });
  const run = (parameters: Record<string, unknown>) =>
    f.store.startExecution(
      f.id,
      f.report.id,
      { ...f.input, requestId: randomUUID(), parameters },
      'owner',
    );
  expect((await run({})).error).toContain('キー');
  const missing = await run({ KEY: 'missing' });
  expect(missing.status, missing.error).toBe('completed');
  expect(missing.result!.RETURN_CODE).toBe('01');
  expect(missing.outputs).toEqual([]);
  f.store.writeApplicationRecord(f.id, f.edit.id, 'create', {
    definitionRevision: 1,
    values: { KEY: 'one', TITLE: 'One' },
  });
  const state = await run({ KEY: 'wrong', [f.table.id + '.KEY']: 'one' });
  expect(state.status, state.error).toBe('completed');
  expect((await inspectPdf(f.output(state).bytes)).text).toContain('One');
});
test.each(['rule', 'font', 'format', 'graphics'])(
  'failure at %s never commits caller effects or delivers an output',
  async (kind) => {
    const f = setup((f) => {
      if (kind === 'rule')
        f.table.scripts.push(
          reportRule('failure', 'AR', 'AR()', `throw Error('report-rule-failure');`),
        );
      if (kind === 'font') f.report.phrases![0]!.attributes.FontID = 'missing-font';
      if (kind === 'format')
        f.report.phrases![1]!.attributes.Value = `&DataSource(${f.table.id}.TITLE;unknown)`;
      if (kind === 'graphics')
        f.report.phrases![1]!.attributes.Value = '&Image(mark.png;0;NaN;20;20)';
    });
    const state = await f.start();
    // XF290:148–161,315–329 returns native99; XF000:471–497 continues.
    expect(state.status).toBe('completed');
    expect(state.result?.RETURN_CODE).toBe('99');
    expect(state.logs.join('\n')).not.toBe('');
    expect(state.commits).toBe(0);
    expect(state.outputs ?? []).toEqual([]);
    expect(f.store.applicationList(f.id, 'Invoice_List', {}, 'owner').total).toBe(0);
  },
);
test('native cancelWithMessage returns 01 without a document; external cancel while a report rule waits rolls back', async () => {
  const f = setup((f) => {
    f.table.scripts.push(
      reportRule('cancel', 'AR', 'AR()', `instance.cancelWithMessage('cancelled report');`),
    );
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  expect(state.result!.RETURN_CODE).toBe('01');
  expect(state.outputs).toEqual([]);
  const waiting = setup((f) => {
    f.table.scripts.push(
      reportRule('wait', 'AR', 'AR()', `session.getOptionDialog().request('Wait before PDF');`),
    );
  });
  const wait = await waiting.start();
  expect(wait.status).toBe('waiting');
  const stopped = await waiting.store.cancelExecution(waiting.id, wait.id, 'owner');
  expect(stopped.status).toBe('cancelled');
  expect(stopped.outputs).toBeUndefined();
  expect(waiting.store.applicationList(waiting.id, 'Invoice_List', {}, 'owner').total).toBe(0);
});
test('renderer repeats two-column headers, wraps paragraphs, honors ordering/alignment/negative spacing and page breaks', async () => {
  const f = reportFixture();
  f.report.attributes.PageSize = 'A6';
  f.report.attributes.Direction = 'NORMAL';
  const base = f.report.phrases![0]!;
  f.report.phrases = [
    {
      ...base,
      id: 'second',
      attributes: { ...base.attributes, Value: '&Text(RIGHT)', Alignment: 'RIGHT', Order: '20' },
    },
    { ...base, id: 'first', attributes: { ...base.attributes, Value: '&Text(LEFT)', Order: '10' } },
    {
      ...base,
      id: 'body',
      attributes: {
        ...base.attributes,
        Block: 'PARAGRAPH',
        Value: '&Text(' + 'Wrapped output '.repeat(500) + ')',
        Alignment: 'CENTER',
        AlignmentMargin: '10',
        Order: '30',
        SpacingAfter: '-18',
      },
    },
  ];
  const bytes = await renderReportPdf({
    document: f.document,
    fn: f.report,
    definition: reportDefinition(f.document, f.report),
    assets: [],
    text: (token) => ({ text: token.args[0]! }),
  });
  const inspected = await inspectPdf(bytes);
  expect(inspected.pdf.getPageCount()).toBeGreaterThan(2);
  for (const page of inspected.operators) {
    expect(page).toContain('4C454654');
    expect(page).toContain('5249474854');
  }
  expect(inspected.sizes.every((size) => size.width === 297 && size.height === 420)).toBe(true);
  expect(inspected.text).toContain('--2--');
});
test.each(Object.entries(reportPageSizes))(
  'PDF paper %s has native dimensions and landscape swap',
  async (name, dimensions) => {
    const f = reportFixture();
    f.report.attributes.PageSize = name;
    const bytes = await renderReportPdf({
      document: f.document,
      fn: f.report,
      definition: reportDefinition(f.document, f.report),
      assets: [],
      text: () => ({ text: 'page' }),
    });
    expect((await inspectPdf(bytes)).sizes).toEqual([
      { width: dimensions[1], height: dimensions[0] },
    ]);
  },
);
test('Japanese uses project Unicode font with embedded font and ToUnicode; unsupported encoding, glyph and asset fail explicitly', async () => {
  const f = reportFixture();
  f.document.editorSystem!.printFonts[0]!.attributes = {
    PDFFontName: 'fonts/jp.ttf',
    PDFEncoding: 'Identity-H',
  };
  f.report.phrases = [f.report.phrases![1]!];
  f.report.phrases[0]!.attributes.Value = '&Text(日本語)';
  f.report.attributes.WithPageNumber = 'F';
  const asset = {
    path: 'fonts/jp.ttf',
    name: 'jp.ttf',
    kind: 'font' as const,
    mime: 'font/ttf',
    metadata: {},
    base64: readFileSync(
      new URL('../../../tests/fixtures/fonts/noto-sans-jp-three-glyphs.ttf', import.meta.url),
    ).toString('base64'),
  };
  const input = {
    document: f.document,
    fn: f.report,
    definition: reportDefinition(f.document, f.report),
    assets: [asset],
    text: () => ({ text: '日本語' }),
  };
  const inspected = await inspectPdf(await renderReportPdf(input));
  const cmap = inspected.streams.find((stream) => stream.includes('begincmap'))!;
  expect(cmap).toMatch(/65e5/i);
  expect(cmap).toMatch(/672c/i);
  expect(cmap).toMatch(/8a9e/i);
  expect(
    inspected.pdf.context
      .enumerateIndirectObjects()
      .some(([, obj]) => obj.toString().includes('/FontFile2')),
  ).toBe(true);
  await expect(renderReportPdf({ ...input, assets: [] })).rejects.toThrow('フォント');
  await expect(renderReportPdf({ ...input, text: () => ({ text: '別' }) })).rejects.toThrow('文字');
  f.document.editorSystem!.printFonts[0]!.attributes.PDFEncoding = 'Shift_JIS';
  await expect(renderReportPdf(input)).rejects.toThrow('Identity-H');
});
test('shared format provider API receives final rule state and original field metadata', async () => {
  const f = reportFixture('Shared');
  f.table.fields.push({ ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', scale: 2, size: 10 });
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    'row.execute();',
    "row.setValueOf('AMOUNT','1234.50');row.execute();",
  );
  f.report.phrases![1]!.attributes.Value = `&DataSource(${f.table.id}.AMOUNT;#,##0.00)`;
  const calls: unknown[] = [];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-pdf-format-')), undefined, {
    format(input) {
      calls.push([input.source, input.format, input.field.scale]);
      return '1,234.50';
    },
  });
  const id = store.create({ name: 'Format' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const state = await store.startExecution(id, f.root.id, {
    definitionRevision: 1,
    requestId: randomUUID(),
    parameters: {},
  });
  expect(state.status, state.error).toBe('completed');
  expect(calls).toContainEqual([f.table.id + '.AMOUNT', '#,##0.00', 2]);
});
test('unrelated certificate schema uses composite processing keys, two-column header, dates and explicit duplicate-key failure', async () => {
  const f = certificateReportFixture();
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-certificates-')));
  const id = store.create({ name: 'Certificates' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const input = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
  const state = await store.startExecution(id, f.root.id, input);
  expect(state.status, state.error).toBe('completed');
  const pdf = await inspectPdf(store.executionOutput(id, state.id, state.outputs![0]!.id).bytes);
  expect(pdf.text).toContain('Certificate for Robin: Pass');
  expect(pdf.text).toMatch(/[A-Z][a-z]{2}\d{2},\d{4}/);
  expect(pdf.sizes).toEqual([{ width: 612, height: 792 }]);
  const duplicate = structuredClone(f.definition);
  duplicate.documents[0]!.functions[0]!.scripts[0]!.text =
    duplicate.documents[0]!.functions[0]!.scripts[0]!.text.replace('cert-001', 'cert-002');
  store.saveApplication(id, 1, duplicate);
  store.applyApplication(id, 2, f.document.id);
  const failure = await store.startExecution(id, f.root.id, {
    ...input,
    requestId: randomUUID(),
    definitionRevision: 2,
  });
  expect(failure.status).toBe('failed');
  expect(failure.outputs).toBeUndefined();
});
test('report fields expose native read-only/no-op controls, current oldValue, color and primary/key state', async () => {
  const f = setup((f) => {
    f.table.scripts.push(
      reportRule(
        'state',
        'AR',
        'AR()',
        `
      var field=${f.table.id}_TITLE;
      field.setEditable(true);field.setEnabled(false);field.setError('ignored');field.setWarning('ignored');field.setValueList(['ignored']);
      field.setOldValue('ignored');field.setColor('blue');
      if(field.isEditable() || !field.isEnabled() || field.getError()!=='' || field.getWarning()!=='' || field.getValueList().length!==0 || field.isValueChanged() || field.getOldValue()!==field.getValue()) throw Error('report field controls');
      if(!field.isFieldOnPrimaryTable() || !${f.table.id}_KEY.isKey() || party_LABEL.isFieldOnPrimaryTable()) throw Error('report primary/key state');
    `,
      ),
    );
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  expect((await inspectPdf(f.output(state).bytes)).operators.join('')).toContain('0 0 1 rg');
});
test('unused references do not run; a missing used reference skips AR(alias) and cannot reuse stale values', async () => {
  const unused = setup((f) => {
    f.report.phrases![1]!.attributes.Value = `&DataSource(${f.table.id}.TITLE)`;
  });
  const first = await unused.start();
  expect(first.status, first.error).toBe('completed');
  expect(first.result!.EVENTS).toBe('BR|BR()|AR()');
  const missing = setup((f) => {
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "row.setValueOf('LOOKUP','P')",
      "row.setValueOf('LOOKUP','absent')",
    );
  });
  const second = await missing.start();
  expect(second.status, second.error).toBe('completed');
  expect(second.result!.EVENTS).toBe('BR|BR()|BR(party)|AR()');
  expect((await inspectPdf(missing.output(second).bytes)).text).not.toContain('Reference party');
});
test('return serialization failures are drained before report commit, and later caller failure withholds already-generated files', async () => {
  const broken = setup((f) => {
    f.table.scripts.push(
      reportRule(
        'wire',
        'AR',
        'AR()',
        `instance.returnMap.put('BAD',{get value(){throw Error('wire failure');}});`,
      ),
    );
  });
  const failed = await broken.start();
  expect(failed.status).toBe('failed');
  expect(failed.commits).toBe(0);
  expect(failed.outputs).toBeUndefined();
  expect(broken.store.applicationList(broken.id, 'Invoice_List', {}, 'owner').total).toBe(0);
  const later = setup((f) => {
    f.root.scripts[0]!.text += `throw Error('after report close');`;
  });
  const after = await later.start();
  expect(after.status).toBe('completed');
  expect(after.result?.RETURN_CODE).toBe('99');
  expect(after.logs.join('\n')).toContain('after report close');
  expect(after.commits).toBe(1);
  expect(after.outputs).toEqual([]);
});
