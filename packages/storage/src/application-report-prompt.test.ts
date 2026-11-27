import { describe, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newFunction,
  type ExecutionReply,
  type ExecutionState,
  type AggregateDialog,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import {
  reportPromptFixture,
  groupedReportPromptFixture,
  detailReportPromptFixture,
} from '../../../tests/fixtures/report-prompt';
import { inspectPdf, spacedPdfText } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';

describe.each(['XF290', 'XF390'] as const)('%s retained prompt target', (type) => {
  for (const cell of [false, true])
    test(`real ${type} XF110 ${cell ? 'cell' : 'BatchField'} caller preserves the edit stage across failure/cancel/99/10/00/reload`, async () => {
      const f = groupedReportPromptFixture('GroupedReport', type);
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-report-components-')));
      const id = store.create({ name: 'Report component prompt' }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.doc.id);
      const start = (functionId: string) =>
        store.startExecution(
          id,
          functionId,
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'owner',
        );
      const reply = (state: ExecutionState, input: Partial<ExecutionReply> = {}) =>
        store.replyExecution(
          id,
          state.id,
          { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
          'owner',
        );
      expect((await start(f.group.seed.id)).status).toBe('completed');
      store.writeApplicationRecord(id, f.reportEdit.id, 'create', {
        definitionRevision: 1,
        values: { KEY: '2026', TITLE: 'Component PDF' },
      });
      if (type === 'XF390')
        store.writeApplicationRecord(id, f.lineEdit.id, 'create', {
          definitionRevision: 1,
          values: { OWNER: '2026', SEQ: '1', TEXT: 'Independent component detail' },
        });
      let state = await start(f.group.batch.id);
      state = await reply(state, {
        action: 'batchQuery',
        query: { search: '', direction: 'asc', offset: 0 },
      });
      const main = state.pending!.dialog;
      if (main.kind !== 'batch') throw Error('batch');
      const row = main.page!.records.find((row) => row.key.ID === '1')!;
      state = await reply(state, {
        action: 'batchButton',
        source: main.buttons.find((button) => button.action === 'NEXT')!.id,
        selections: [{ key: row.key, revision: row.revision }],
      });
      const source = cell ? f.group.table.id + '.NOTE' : f.group.header.id + '.COMMENT';
      for (const scenario of ['explode', 'cancel draft', 'code99', 'code10', 'normal']) {
        state = await reply(state, {
          action: cell ? 'batchCellPrompt' : 'batchFieldPrompt',
          source,
          selection: cell ? { key: row.key, revision: row.revision } : undefined,
          edits: [
            {
              key: row.key,
              revision: row.revision,
              values: { [f.group.table.id + '.NOTE']: cell ? scenario : 'row draft' },
            },
          ],
          batchValues: { [f.group.header.id + '.COMMENT']: cell ? 'batch draft' : scenario },
        });
        if (scenario !== 'explode') {
          expect(state.pending!.dialog.title, JSON.stringify(state)).toBe('Report exchange');
          expect(store.executionState(id, state.id, 'owner')).toEqual(state);
          state = await reply(state, {
            cancel: scenario === 'cancel draft',
            values: { '0': 'report selected' },
          });
        } else expect(JSON.stringify(state.pending)).toContain('recoverable report prompt');
        const d = state.pending!.dialog;
        if (d.kind !== 'batch') throw Error(JSON.stringify(state));
        expect(d.stage).toBe('edit');
        expect(cell ? d.rows[0]!.values[source] : d.batch!.values[source]).toBe(
          scenario === 'normal' ? 'report selected' : scenario,
        );
        expect(
          cell
            ? d.batch!.values[f.group.header.id + '.COMMENT']
            : d.rows[0]!.values[f.group.table.id + '.NOTE'],
        ).toBe(cell ? 'batch draft' : 'row draft');
        expect(store.executionState(id, state.id, 'owner')).toEqual(state);
      }
      state = await reply(state, { cancel: true });
      expect(state.status, JSON.stringify(state)).toBe('completed');
      expect(state.outputs).toHaveLength(3); // normal99 and code10 render too; only 00 exchanges the component
      expect(
        (
          await inspectPdf(
            store.executionOutput(id, state.id, state.outputs![0]!.id, 'owner').bytes,
          )
        ).text,
      ).toContain('Component PDF');
    });

  test(`native XF200 → ${type} ordered mapping and table rule survive Web edit/save/apply with zero/empty/null and unknown metadata`, async () => {
    const options =
      'PROMPT_CALL(Print),PROMPT_CALL_TO_PUT(Row.ID;Row.VALUE;Row.EMPTY),PROMPT_CALL_TO_PUT_TO(ID;SENT;EMPTY),PROMPT_CALL_TO_GET(ZERO;EMPTY;NIL),PROMPT_CALL_TO_GET_TO(Row.VALUE;Row.EMPTY;Row.OTHER)';
    const xml = `<System Name="Native report prompt"><PrintFont ID="BODY" PDFFontName="Helvetica" PDFEncoding="Cp1252"/><Table ID="Row"><Field ID="ID" Type="INTEGER" Nullable="F"/><Field ID="VALUE" Type="VARCHAR" Size="40"/><Field ID="EMPTY" Type="VARCHAR" Size="40"/><Field ID="OTHER" Type="VARCHAR" Size="40"/><Key Type="PK" Fields="ID"/><Script Name="Exchange" EventP="AR" EventR="AR()" Text="if(instance.parmMap.containsKey('SENT')){if(instance.parmMap.get('EMPTY')!=='')throw Error('empty PUT lost');instance.returnMap.put('ZERO',0);instance.returnMap.put('EMPTY','');instance.returnMap.put('NIL',null);}"/></Table><Function ID="Form" Type="XF200" PrimaryTable="Row"><Field DataSource="Row.ID"/><Field DataSource="Row.VALUE" FieldOptions="${options}" FutureField="keep"/><Field DataSource="Row.EMPTY"/><Field DataSource="Row.OTHER"/></Function><Function ID="Print" Type="${type}" ${type === 'XF390' ? 'HeaderTable' : 'PrimaryTable'}="Row" PageSize="A5" Direction="NORMAL" FutureReport="keep"><${type === 'XF390' ? 'HeaderPhrase' : 'Phrase'} Block="PARAGRAPH" FontID="BODY" Value="&amp;DataSource(Row.VALUE)" FuturePhrase="keep"/>${type === 'XF390' ? '<Detail Table="Row" HeaderKeyFields="ID" KeyFields="ID" FontID="BODY"><Column DataSource="Row.VALUE"/></Detail>' : ''}</Function></System>`;
    const imported = importLegacyFiles({
      name: 'Native',
      files: [{ name: 'native.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    const definition = applicationFromLegacy(
      imported.bundle,
      Object.fromEntries(imported.sources.map((s) => [s.document.id, s.tree])),
    );
    const doc = definition.documents[0]!;
    doc.functions[0]!.fields[1]!.caption = 'Web edited prompt';
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-native-report-prompt-')));
    const id = store.create({ name: 'Native' }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, doc.id);
    const saved = store.application(id).definition.documents[0]!;
    expect(saved.sourceTree).toBe(doc.sourceTree);
    expect(saved.functions[0]!.fields[1]).toMatchObject({
      options,
      caption: 'Web edited prompt',
      attributes: { FutureField: 'keep' },
    });
    expect(saved.functions[1]!.attributes.FutureReport).toBe('keep');
    expect(saved.functions[1]!.phrases![0]!.attributes.FuturePhrase).toBe('keep');
    expect(saved.tables[0]!.scripts[0]!.text).toContain("put('NIL',null)");
    store.writeApplicationRecord(id, 'Form', 'create', {
      definitionRevision: 1,
      values: { ID: '1', VALUE: 'before', EMPTY: '', OTHER: 'keep null' },
    });
    let state = await store.startExecution(
      id,
      'Form',
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { ID: '1', INSTANCE_MODE: 'EDIT' },
      },
      'owner',
    );
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        action: 'prompt',
        source: 'Row.VALUE',
        values: { 'Row.VALUE': 'unsaved draft' },
      },
      'owner',
    );
    const d = state.pending!.dialog;
    if (d.kind !== 'record') throw Error(JSON.stringify(state));
    expect(d.values, JSON.stringify(state)).toMatchObject({
      'Row.VALUE': '0',
      'Row.EMPTY': '',
      'Row.OTHER': 'keep null',
    });
    expect(store.executionState(id, state.id, 'owner')).toEqual(state);
    state = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, action: 'save', values: {} },
      'owner',
    );
    expect(state.status, JSON.stringify(state)).toBe('completed');
    expect(state.outputs).toHaveLength(1);
    expect(
      (await inspectPdf(store.executionOutput(id, state.id, state.outputs![0]!.id, 'owner').bytes))
        .text,
    ).toContain('before');
  });

  type Caller = 'record' | 'list' | 'batch' | 'headerFilter' | 'header' | 'detail' | 'input';
  const callers: Caller[] = [
    'record',
    'list',
    'batch',
    'headerFilter',
    'header',
    'detail',
    'input',
  ];
  function setup(
    caller: Caller,
    imported = false,
    configure?: (f: ReturnType<typeof reportPromptFixture>) => void,
    detailPrompt = false,
    workspace = false,
  ) {
    const f = detailPrompt
      ? detailReportPromptFixture('Exchange')
      : reportPromptFixture('Exchange', type);
    configure?.(f);
    let definition = f.definition;
    if (imported) {
      const source = importLegacyFiles({
        name: 'Native report prompt',
        files: [
          {
            name: 'report.xeaf',
            base64: Buffer.from(exportRuntimeFunctionsXml(f.doc)).toString('base64'),
          },
        ],
      });
      definition = applicationFromLegacy(
        source.bundle,
        Object.fromEntries(source.sources.map((s) => [s.document.id, s.tree])),
      );
      definition.documents[0]!.editorSystem = structuredClone(f.doc.editorSystem);
      // Runtime-only export omits supporting references/table rules; add them through Web editing.
      for (const table of definition.documents[0]!.tables) {
        const original = f.doc.tables.find((t) => t.id === table.id)!;
        table.references = structuredClone(original.references);
        table.scripts = structuredClone(original.scripts);
      }
      definition.documents[0]!.functions.find((fn) => fn.id === f.report.id)!.name =
        'Web edited native report';
    }
    // Assert live screen field identity and oldValue after successful/cancelled/failed prompts.
    const document = definition.documents[0]!;
    if (['record', 'header', 'detail'].includes(caller)) {
      const table = document.tables.find(
        (t) => t.id === (caller === 'detail' ? f.detail.id : f.header.id),
      )!;
      const field = table.id + '_' + (caller === 'detail' ? 'LABEL' : 'TITLE');
      table.scripts.push({
        id: 'identity',
        name: '',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `${field}.marker=73;instance.setVariant('same',${field});`,
      });
      table.scripts.push({
        id: 'check',
        name: '',
        event: 'AU',
        phase: '',
        attributes: {},
        text: `if(instance.getVariant('same')!==${field} || ${field}.marker!==73 || ${field}.getOldValue()!==${JSON.stringify(caller === 'detail' ? 'before' : 'A title')})throw Error('field/variant/oldValue lost');`,
      });
    }
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-report-prompt-')));
    const id = store.create({ name: 'Report exchange' }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    for (const code of ['A', 'B'])
      store.writeApplicationRecord(id, f.record.id, 'create', {
        definitionRevision: 1,
        values: { TENANT: '2026', CODE: code, TITLE: code + ' title' },
      });
    store.writeApplicationRecord(id, 'Exchange_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before', COST: '1.25' },
    });
    store.writeApplicationRecord(id, f.reportEdit.id, 'create', {
      definitionRevision: 1,
      values: { KEY: 'A', TITLE: 'Actual report bytes' },
    });
    if (type === 'XF390')
      store.writeApplicationRecord(id, f.lineEdit.id, 'create', {
        definitionRevision: 1,
        values: { OWNER: 'A', SEQ: '1', TEXT: 'Independent report detail' },
      });
    if (workspace) {
      store.endApplicationSession(id);
      store.enableSessionWorkspaceRoots();
    }
    const fn = {
      record: f.record,
      list: f.filter,
      batch: f.batch,
      headerFilter: f.headerCaller,
      header: f.aggregate,
      detail: f.aggregate,
      input: f.input,
    }[caller];
    const start = (functionId = fn.id) =>
      store.startExecution(
        id,
        functionId,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: { TENANT: '2026', CODE: 'A', INSTANCE_MODE: 'EDIT' },
        },
        'owner',
      );
    const reply = (state: ExecutionState, input: Partial<ExecutionReply> = {}) =>
      store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      );
    const prompt = (state: ExecutionState, value: string) => {
      switch (caller) {
        case 'input':
          return reply(state, { action: 'inputPrompt', source: '0', values: { '0': value } });
        case 'record':
          return reply(state, {
            action: 'prompt',
            source: f.header.id + '.TITLE',
            values: { [f.header.id + '.TITLE']: value },
          });
        case 'list':
          return reply(state, {
            action: 'selectionPrompt',
            source: f.header.id + '.TITLE',
            values: { '1': value },
          });
        case 'batch':
          return reply(state, {
            action: 'batchPrompt',
            source: f.header.id + '.TITLE',
            values: { '1': value },
          });
        case 'headerFilter':
          return reply(state, {
            action: 'headerPrompt',
            source: f.detail.id + '.LABEL',
            values: { '0': value },
          });
        default: {
          const d = state.pending!.dialog as AggregateDialog;
          const input = d.input ?? {
            key: d.snapshot.header.key,
            revision: d.snapshot.revision,
            definitionRevision: 1,
            offerRevision: d.snapshot.offerRevision,
            header: { TITLE: 'unsaved header' },
            rows: d.snapshot.rows.map((row) => ({
              operation: 'update' as const,
              key: row.key,
              revision: row.revision,
              values: { LABEL: 'unsaved row', COST: '7.12' },
            })),
          };
          if (caller === 'header') input.header.TITLE = value;
          else input.rows[0]!.values.LABEL = value;
          return reply(state, {
            action: 'prompt',
            source: caller === 'header' ? f.header.id + '.TITLE' : f.detail.id + '.LABEL',
            aggregatePromptRow: caller === 'detail' ? 0 : undefined,
            aggregate: input,
          });
        }
      }
    };
    const value = (state: ExecutionState) => {
      const d = state.pending!.dialog;
      switch (d.kind) {
        case 'record':
          return d.values[f.header.id + '.TITLE'];
        case 'selection':
          return (d.filterDraft ?? JSON.parse(d.lastQuery?.filters ?? '{}'))['1'];
        case 'batch':
          return d.filters['1'];
        case 'header':
          return JSON.parse(d.query.filters ?? '{}')['0'];
        case 'aggregate':
          return caller === 'header' ? d.input!.header.TITLE : d.input!.rows[0]!.values.LABEL;
        case 'input':
          return d.fields[0]!.value;
        default:
          throw Error(JSON.stringify(d));
      }
    };
    return { ...f, definition, store, id, fn, start, reply, prompt, value };
  }

  if (type === 'XF390')
    test('XF390 detail rule → InputDialog → nested list keeps header/detail objects and pre-render filename private through reload/error/cancel/99', async () => {
      const f = setup('input', false, undefined, true);
      let state = await f.start();
      for (const scenario of ['explode', 'cancel draft', 'code99', 'normal']) {
        state = await f.prompt(state, scenario);
        if (scenario === 'explode') {
          expect(JSON.stringify(state.pending)).toContain('recoverable report prompt');
          expect(f.value(state)).toBe('explode');
          continue;
        }
        expect(state.pending!.dialog.title, JSON.stringify(state)).toBe('Report exchange');
        expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
        if (scenario === 'normal') {
          state = await f.reply(state, { action: 'inputPrompt', source: '0' });
          state = await f.reply(state, {
            action: 'selectionQuery',
            query: { search: '', direction: 'asc', offset: 0 },
          });
          const d = state.pending!.dialog;
          if (d.kind !== 'selection') throw Error('selection');
          const row = d.page!.records.find((row) => row.key.CODE === 'B')!;
          expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
          state = await f.reply(state, { selection: { key: row.key, revision: row.revision } });
        }
        state = await f.reply(state, {
          cancel: scenario === 'cancel draft',
          values: { '0': 'detail selected' },
        });
        expect(f.value(state)).toBe(scenario === 'code99' ? 'code99' : 'detail selected');
        const file = String(
          state.pending!.dialog.fields.find((field) => field.parmID === 'file')!.value,
        );
        // XF390 stamps the name before detail scripts, even if they later cancel.
        expect(file).toMatch(/^report-.*\.pdf$/);
        expect(() => f.store.executionOutput(f.id, state.id, file.slice(7, -4), 'owner')).toThrow();
        expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
      }
      state = await f.reply(state);
      expect(state.status, JSON.stringify(state)).toBe('completed');
      expect(state.outputs).toHaveLength(3); // detail cancel01, ordinary99 and normal00 all finish PDF creation
      for (const out of state.outputs!) {
        const pdf = await inspectPdf(
          f.store.executionOutput(f.id, state.id, out.id, 'owner').bytes,
        );
        expect(pdf.text).toContain('Actual report bytes');
        expect(spacedPdfText(pdf)).toContain('Independent report detail');
      }
    });

  if (type === 'XF390')
    for (const caller of ['record', 'input'] as const)
      for (const detailStage of [false, true])
        test(`RV-R28-07: ${caller} GET on native cancel01 at ${detailStage ? 'detail' : 'header'} stage is independent of PDF completion`, async () => {
          const f = setup(caller, false, undefined, detailStage);
          let state = await f.start();
          state = await f.prompt(state, 'cancel draft');
          expect(state.pending!.dialog.title).toBe('Report exchange');
          expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
          state = await f.reply(state, { cancel: true, values: { '0': 'cancel reply' } });
          // Field prompts exchange only00; InputDialog exchanges non99, including01.
          expect(f.value(state)).toBe(caller === 'input' ? 'cancel reply' : 'cancel draft');
          expect(state.commits).toBe(1);
          expect(state.outputs).toBeUndefined();
          expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
          const name =
            caller === 'input'
              ? String(state.pending!.dialog.fields.find((field) => field.parmID === 'file')!.value)
              : '';
          if (caller === 'input') {
            expect(name).toEqual(detailStage ? expect.stringMatching(/^report-.*\.pdf$/) : '');
            if (detailStage)
              expect(() =>
                f.store.executionOutput(f.id, state.id, name.slice(7, -4), 'owner'),
              ).toThrow();
          }
          state = await f.reply(state, caller === 'record' ? { action: 'save' } : {});
          expect(state.status, JSON.stringify(state)).toBe('completed');
          expect(state.outputs).toHaveLength(detailStage ? 1 : 0);
          if (detailStage) {
            const out = state.outputs![0]!;
            if (caller === 'input') expect(out.name).toBe(name);
            const pdf = await inspectPdf(
              f.store.executionOutput(f.id, state.id, out.id, 'owner').bytes,
            );
            expect(pdf.text).toContain('Actual report bytes');
            expect(spacedPdfText(pdf)).toContain('Independent report detail');
            expect(() => f.store.executionOutput(f.id, state.id, out.id, 'foreign')).toThrow();
          }
        });

  for (const outcome of ['code99', 'cancel draft', 'explode'])
    test(`RV-R28-05: ${outcome} separates report rendering from GET and successful parent completion`, async () => {
      const f = setup('input');
      let state = await f.start();
      state = await f.prompt(state, outcome);
      if (outcome !== 'explode') {
        expect(state.pending!.dialog.title).toBe('Report exchange');
        state = await f.reply(state, {
          cancel: outcome === 'cancel draft',
          values: { '0': 'report return' },
        });
      } else expect(JSON.stringify(state.pending)).toContain('recoverable report prompt');
      expect(f.value(state)).toBe(outcome === 'cancel draft' ? 'report return' : outcome);
      expect(state.pending!.dialog.fields.find((field) => field.parmID === 'file')!.value).toBe('');
      expect(state.commits).toBe(outcome === 'cancel draft' ? 1 : 0);
      state = await f.reply(state);
      expect(state.status, JSON.stringify(state)).toBe('completed');
      expect(state.result!.RETURN_CODE).toBe('00');
      expect(state.outputs).toHaveLength(outcome === 'code99' ? 1 : 0);
      if (outcome === 'code99') {
        const file = f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner');
        expect((await inspectPdf(file.bytes)).text).toContain('Actual report bytes');
        expect(() => f.store.executionOutput(f.id, state.id, file.id, 'foreign')).toThrow();
      }
    });

  for (const checkpoint of [false, true])
    test(`RV-R28-06: explicit shared rollback ${checkpoint ? 'retains checkpointed' : 'discards pending'} normal99 output`, async () => {
      const f = setup('input', false, (f) => {
        f.input.scripts[0]!.text += `${checkpoint ? 'instance.commit();' : ''}instance.rollback();`;
      });
      let state = await f.start();
      state = await f.prompt(state, 'code99');
      state = await f.reply(state, { values: { '0': 'must not GET' } });
      expect(f.value(state)).toBe('code99');
      state = await f.reply(state);
      expect(state.status, JSON.stringify(state)).toBe('completed');
      expect(state.result!.RETURN_CODE).toBe('00');
      expect(state.commits).toBe(checkpoint ? 1 : 0);
      expect(state.outputs).toHaveLength(checkpoint ? 1 : 0);
    });

  for (const checkpoint of [false, true])
    for (const end of ['cancel', 'save'] as const)
      test(`RV-R28-06: shared rollback discards pending99, retains ${checkpoint ? 'committed' : 'no'} PDFs, then XF200 ${end} returns to successful XF000`, async () => {
        const rootId = 'OutputBoundaryRoot';
        const f = setup('record', false, (f) => {
          const root = newFunction(rootId, f.header, 'XF000');
          root.table = '';
          root.scripts = [
            {
              id: 'root',
              name: '',
              event: 'execute',
              phase: '',
              attributes: {},
              text: `instance.callFunction('${f.record.id}');instance.returnMap.put('RETURN_CODE','00');`,
            },
          ];
          f.doc.functions.unshift(root);
        });
        let state = await f.start(rootId);
        if (checkpoint) {
          // The subsequent 00 close commits both its own PDF and the preceding 99 PDF.
          for (const value of ['code99', 'normal']) {
            state = await f.prompt(state, value);
            state = await f.reply(state, { values: { '0': 'committed report' } });
          }
          expect(state.commits).toBe(1);
        }
        state = await f.prompt(state, 'code99');
        state = await f.reply(state, { values: { '0': 'must not GET' } });
        expect(f.value(state)).toBe('code99');
        expect(state.commits).toBe(checkpoint ? 1 : 0);
        state = await f.prompt(state, 'explode');
        expect(JSON.stringify(state.pending)).toContain('recoverable report prompt');
        expect(f.value(state)).toBe('explode');
        expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
        expect(state.outputs).toBeUndefined();
        state = await f.reply(state, end === 'cancel' ? { cancel: true } : { action: 'save' });
        expect(state.status, JSON.stringify(state)).toBe('completed');
        expect(state.result!.RETURN_CODE).toBe('00');
        expect(state.outputs).toHaveLength(checkpoint ? 2 : 0);
        for (const output of state.outputs!)
          expect(
            (await inspectPdf(f.store.executionOutput(f.id, state.id, output.id, 'owner').bytes))
              .text,
          ).toContain('Actual report bytes');
      });

  test.each([false, true])(
    'switched RV-R28-06: recovered prompt fault preserves only the checkpointed PDF prefix (%s)',
    async (checkpoint) => {
      const rootId = 'WorkspaceReportBoundary';
      const f = setup(
        'record',
        false,
        (fixture) => {
          const root = newFunction(rootId, fixture.header, 'XF000');
          root.table = '';
          root.scripts = [
            {
              id: 'root',
              name: '',
              event: 'execute',
              phase: '',
              attributes: {},
              text: `instance.callFunction('${fixture.record.id}');instance.returnMap.put('RETURN_CODE','00');`,
            },
          ];
          fixture.doc.functions.push(root);
        },
        false,
        true,
      );
      try {
        let state = await f.start(rootId);
        for (const scenario of checkpoint ? ['code99', 'normal', 'code99'] : ['code99']) {
          state = await f.prompt(state, scenario);
          state = await f.reply(state, { values: { '0': 'returned' } });
          expect(f.value(state)).toBe(scenario === 'normal' ? 'returned' : scenario);
          expect(state.outputs).toBeUndefined();
        }
        state = await f.prompt(state, 'explode');
        expect(state.pending?.dialog).toMatchObject({
          kind: 'record',
          message: expect.stringContaining('recoverable report prompt'),
        });
        expect(f.value(state)).toBe('explode');
        expect(state.outputs).toBeUndefined();
        const done = await f.reply(state, { cancel: true });
        expect(done).toMatchObject({
          status: 'completed',
          commits: checkpoint ? 1 : 0,
          result: { RETURN_CODE: '00' },
        });
        expect(done.outputs).toHaveLength(checkpoint ? 2 : 0);
        for (const output of done.outputs!)
          expect(
            (await inspectPdf(f.store.executionOutput(f.id, done.id, output.id, 'owner').bytes))
              .text,
          ).toContain('Actual report bytes');
      } finally {
        await f.store.closeExecutions();
      }
    },
  );

  for (const end of ['cancel', 'error'])
    test(`RV-R28-05: staged normal99 bytes cannot escape parent ${end}`, async () => {
      const f = setup('input', false, (f) => {
        if (end === 'error')
          f.input.scripts[0]!.text += "throw Error('parent rejected rendered99');";
      });
      let state = await f.start();
      state = await f.prompt(state, 'code99');
      state = await f.reply(state);
      expect(f.value(state)).toBe('code99');
      state =
        end === 'cancel'
          ? await f.store.cancelExecution(f.id, state.id, 'owner')
          : await f.reply(state);
      expect(state.status, JSON.stringify(state)).toBe(
        end === 'cancel' ? 'cancelled' : 'completed',
      );
      if (end === 'error') {
        expect(state.result?.RETURN_CODE).toBe('99');
        expect(state.logs.join('\n')).toContain('parent rejected rendered99');
      }
      expect(state.outputs ?? []).toEqual([]);
      expect(state.commits).toBe(0);
    });

  test('RV-R28-05: a normal99 report still attempts rendering, and a render exception returns to the same parent without bytes', async () => {
    const f = setup('input', false, (f) => {
      f.report.phrases![0]!.attributes.FontID = 'missing-font';
    });
    let state = await f.start();
    state = await f.prompt(state, 'code99');
    state = await f.reply(state, { values: { '0': 'must not GET' } });
    expect(f.value(state)).toBe('code99');
    // XF290:148–161 / XF390:188–201 shows the renderer diagnostic and
    // returns99, not a fabricated prompt-call exception prefix.
    expect(JSON.stringify(state.pending)).toContain('PDF');
    expect(state.logs.join('\n')).toContain('PDF');
    expect(state.commits).toBe(0);
    state = await f.reply(state);
    expect(state.status, JSON.stringify(state)).toBe('completed');
    expect(state.outputs).toEqual([]);
  });

  for (const imported of [false, true])
    for (const caller of callers)
      test(`real ${type} ${imported ? 'imported/Web-edited' : 'Web'} target from ${caller}: error, native cancel01, 99, 00, nested/reload and protected state`, async () => {
        const f = setup(caller, imported);
        let state = await f.start();
        expect(state.status, JSON.stringify(state)).toBe('waiting');
        state = await f.prompt(state, 'explode');
        expect(JSON.stringify(state.pending)).toContain('recoverable report prompt');
        expect(f.value(state)).toBe('explode');
        for (const scenario of ['cancel draft', 'code99', 'code10', 'normal']) {
          const parent = state;
          state = await f.prompt(state, scenario);
          expect(state.pending?.dialog.title, JSON.stringify(state)).toBe('Report exchange');
          expect(state.pending?.dialog.message).toContain(
            ' / ' + (caller === 'input' ? f.report.id : f.fn.id),
          );
          expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
          expect(() => f.store.executionState(f.id, state.id, 'foreign')).toThrow();
          expect(() =>
            f.reply(state, { values: { '0': 'valid', forged: 'return injection' } }),
          ).toThrow();
          expect(() =>
            f.store.replyExecution(
              f.id,
              state.id,
              { stepId: parent.pending!.stepId, cancel: true, values: {} },
              'owner',
            ),
          ).toThrow();
          if (scenario === 'normal') {
            state = await f.reply(state, {
              action: 'inputPrompt',
              source: '0',
              values: { '0': 'nested draft' },
            });
            expect(state.pending?.dialog.kind).toBe('selection');
            state = await f.reply(state, {
              action: 'selectionQuery',
              query: { search: '', direction: 'asc', offset: 0, refresh: randomUUID() },
            });
            const d = state.pending!.dialog;
            if (d.kind !== 'selection') throw Error('selection');
            expect(() =>
              f.reply(state, {
                selection: { key: { TENANT: '2026', CODE: 'forged' }, revision: 'forged' },
              }),
            ).toThrow();
            const row = d.page!.records.find((row) => row.key.CODE === 'B')!;
            expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
            state = await f.reply(state, { selection: { key: row.key, revision: row.revision } });
          }
          const waiting = state;
          const answer = {
            cancel: scenario === 'cancel draft',
            values: { '0': scenario === 'normal' ? '' : 'returned ' + scenario },
          };
          state = await f.reply(state, answer);
          expect(await f.reply(waiting, answer)).toEqual(state); // idempotent, no second report
          const non99 = ['list', 'batch', 'headerFilter', 'input'].includes(caller);
          const expected =
            scenario === 'normal'
              ? ''
              : scenario === 'code99' || !non99
                ? scenario
                : 'returned ' + scenario;
          expect(f.value(state), JSON.stringify(state)).toBe(expected);
          expect(state.outputs).toBeUndefined(); // retained parent cannot leak report bytes
          expect(() => f.store.executionOutput(f.id, state.id, 'forged.pdf', 'owner')).toThrow();
          if (caller === 'input' && scenario === 'normal') {
            const name = String(
              state.pending!.dialog.fields.find((field) => field.parmID === 'file')!.value,
            );
            expect(name).toMatch(/^report-.*\.pdf$/);
            expect(() =>
              f.store.executionOutput(f.id, state.id, name.slice(7, -4), 'owner'),
            ).toThrow();
          }
          if (scenario === 'normal' && caller === 'detail') {
            const d = state.pending!.dialog as AggregateDialog;
            expect(d.input!.header.TITLE).toBe('unsaved header');
            expect(d.input!.rows[0]!.values.COST).toBe('0');
            expect(d.input!.rows[0]!.values.YEAR).toBe('2026');
          }
          expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
        }
        // A later failed attempt cannot discard an earlier report's committed bytes or parent objects.
        state = await f.prompt(state, 'explode');
        expect(JSON.stringify(state.pending)).toContain('recoverable report prompt');
        expect(f.value(state)).toBe('explode');
        expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
        // Source-generated protected key changes reject the entire exchange, not only the key.
        if (['record', 'header', 'detail'].includes(caller)) {
          state = await f.prompt(state, 'protected');
          state = await f.reply(state, { values: { '0': 'must not apply' } });
          expect(JSON.stringify(state.pending)).toContain('変更できないキー項目');
          expect(f.value(state)).toBe('protected');
        }
        // Close via a successful parent path; report output is execution/owner scoped and real PDF.
        if (caller === 'record') state = await f.reply(state, { action: 'save' });
        else if (caller === 'header' || caller === 'detail')
          state = await f.reply(state, {
            action: 'save',
            aggregate: (state.pending!.dialog as AggregateDialog).input!,
          });
        else if (caller === 'input') state = await f.reply(state);
        else state = await f.reply(state, { cancel: true });
        expect(state.status, JSON.stringify(state)).toBe('completed');
        expect(state.outputs!.length).toBeGreaterThan(0);
        const output = state.outputs![0]!;
        const file = f.store.executionOutput(f.id, state.id, output.id, 'owner');
        const pdf = await inspectPdf(file.bytes);
        expect(pdf.text).toContain('Actual report bytes');
        if (type === 'XF390') expect(spacedPdfText(pdf)).toContain('Independent report detail');
        expect(() => f.store.executionOutput(f.id, state.id, output.id, 'foreign')).toThrow();
        const other = f.store.create({ name: 'other' }).id;
        expect(() => f.store.executionOutput(other, state.id, output.id, 'owner')).toThrow();
        if (caller === 'input')
          expect(state.result!.VALUES).toMatchObject({
            number: 0,
            empty: '',
            flag: false,
            note: 'keep null',
            file: expect.stringMatching(/^report-.*\.pdf$/),
          });
        f.store.endApplicationSession(f.id, 'owner');
        expect(() => f.store.executionOutput(f.id, state.id, output.id, 'owner')).toThrow();
      });

  for (const caller of callers)
    for (const route of ['', 'self', 'Ancestor', 'MENU'])
      test(`real ${type} ${caller}: route ${JSON.stringify(route)} obeys caller routing before GET without adopting child map`, async () => {
        const f = setup(caller);
        let state = await f.start();
        state = await f.prompt(state, 'route:' + (route === 'self' ? f.fn.id : route));
        state = await f.reply(state, { values: { '0': 'report selected' } });
        const closes = route === 'MENU' || (caller !== 'input' && route === 'Ancestor');
        expect(state.status, JSON.stringify(state)).toBe(closes ? 'completed' : 'waiting');
        if (caller === 'input' && route === 'MENU')
          expect(state.result!.VALUES).toMatchObject({ accepted: -1, value: 'report selected' });
        else if (closes) {
          expect(state.result!.RETURN_TO).toBe(route === 'MENU' ? 'MENU' : undefined);
          expect(state.result!.VALUE).toBeUndefined();
        } else {
          expect(f.value(state)).toBe('report selected');
          expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
          await f.store.cancelExecution(f.id, state.id, 'owner');
        }
      });
});
