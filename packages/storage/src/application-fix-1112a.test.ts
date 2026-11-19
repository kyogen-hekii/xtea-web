import { afterEach, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  newDocument,
  newField,
  newTable,
  newFunction,
  newDetail,
  type ApplicationDefinition,
  type BatchDialog,
  type ExecutionReply,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import reference from '../../../docs/inventory/driver-batch-1111a-reference.json';
import { o09NativeBatch } from '../../../tests/fixtures/o09-native-batch';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { inspectO09Xlsx } from '../../../tests/fixtures/o09-output-inspection';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { FieldValidationError, StorageError } from './errors';
import { applicationSqlValue } from './application-physical-values';

const stores: ProjectStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) {
    await store.closeExecutions();
    rmSync(store.root, { recursive: true, force: true });
  }
});
function route(definition: ApplicationDefinition, imported: boolean) {
  if (!imported) return definition;
  const { bundle, sources } = importLegacyFiles({
    name: 'Fix comparisons',
    files: [
      {
        name: 'fix.xeaf',
        base64: Buffer.from(exportRuntimeFunctionsXml(definition.documents[0]!)).toString('base64'),
      },
    ],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
}
function setup(definition: ApplicationDefinition) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-fix-1112a-')));
  stores.push(store);
  const id = store.create({ name: 'Bounded compatibility fixes' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, definition.documents[0]!.id);
  const start = (functionId: string, parameters = {}) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  return { store, id, start };
}
// Every publishable numeric DB type; INT/FLOAT/DOUBLE PRECISION aliases are
// rejected by application publication and are not silently reinterpreted here.
const numericTypes = ['INTEGER', 'SMALLINT', 'BIGINT', 'DECIMAL', 'NUMERIC', 'REAL', 'DOUBLE'];
for (const type of ['XF100', 'XF110', 'XF200', 'XF300', 'XF310'])
  test.each([false, true])(
    `O09-1111A-12 ${type} all numeric NULL types export zero without draft or DB mutation imported=%s`,
    async (imported) => {
      const document = newDocument('runtime', 'NullWorkbook', 'Numeric NULL export');
      const header = newTable('HEAD', 'Head'),
        detail = newTable('LINES', 'Lines');
      const numerics = () =>
        numericTypes.map((type, i) => ({
          ...newField('N' + i, 'Null ' + type),
          type,
          size: 12,
          scale: /INTEGER|INT|SMALLINT|BIGINT/.test(type) ? 0 : 2,
          nullable: true,
        }));
      header.fields = [
        { ...newField('ID', 'ID'), size: 8, nullable: false },
        ...numerics(),
        { ...newField('TEXT', 'Null text'), nullable: true },
      ];
      detail.fields = [
        { ...newField('OWNER', 'Owner'), size: 8, nullable: false },
        { ...newField('SEQ', 'Seq'), type: 'INTEGER', nullable: false },
        ...numerics(),
      ];
      header.keys = [{ type: 'PK', fields: ['ID'] }];
      detail.keys = [{ type: 'PK', fields: ['OWNER', 'SEQ'] }];
      const form = newFunction('FORM', header, 'XF200'),
        lineForm = newFunction('LINE_FORM', detail, 'XF200');
      const target = newFunction('OUTPUT', header, type);
      target.buttons = [{ caption: 'Excel', action: 'OUTPUT', number: '6', position: 4 }];
      target.attributes.InitialListing = 'T';
      if (['XF300', 'XF310'].includes(type)) {
        target.details = [newDetail('lines', header, detail)];
        target.details[0]!.headerFields = ['ID'];
        target.details[0]!.keyFields = ['OWNER', 'SEQ'];
        if (type === 'XF300') {
          target.details[0]!.buttons = target.buttons;
          target.buttons = [];
        }
      }
      document.tables = [header, detail];
      document.functions = [target, form, lineForm];
      const definition = route({ formatVersion: 2, documents: [document], mappings: [] }, imported);
      const live = definition.documents[0]!;
      const { store, id, start } = setup(definition);
      const nulls = Object.fromEntries(numericTypes.map((_, i) => ['N' + i, null]));
      store.writeApplicationRecord(id, form.id, 'create', {
        definitionRevision: 1,
        values: { ID: 'one', TEXT: null, ...nulls },
      });
      store.writeApplicationRecord(id, lineForm.id, 'create', {
        definitionRevision: 1,
        values: { OWNER: 'one', SEQ: '1', ...nulls },
      });
      const before = store.applicationRecord(id, form.id, { ID: 'one' }, 'owner').values;
      const state = await start(target.id, { ID: 'one', INSTANCE_MODE: 'EDIT' });
      expect(state.status, state.error).toBe('waiting');
      if (type === 'XF100') store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
      const offered = structuredClone(store.executionState(id, state.id, 'owner'));
      const output = store.outputExecutionExcel(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          source: type === 'XF200' ? 'definition-0' : '0',
          values: {},
        },
        'owner',
      );
      const web = inspectO09Xlsx(output.bytes);
      // Match by the exported caption's neighboring cell (forms) or header column
      // (lists), not by value counts that could accidentally count sequence zeros.
      for (const [i, fieldType] of numericTypes.entries()) {
        const captions = Object.entries(web.cells).filter(
          ([, cell]) => cell.value === 'Null ' + fieldType,
        );
        expect(captions, fieldType).toHaveLength(['XF300', 'XF310'].includes(type) ? 2 : 1);
        for (const [address] of captions) {
          const row = address.replace(/\D/g, '');
          const at = address.startsWith('A')
            ? 'C' + row
            : address.replace(/\d+$/, String(Number(row) + 1));
          expect(web.cells[at], fieldType).toMatchObject({
            type: 'number',
            value: '0',
            format: live.tables[0]!.fields[i + 1]!.scale ? '#,##0.00' : '#,##0',
          });
        }
      }
      const textCaption = Object.entries(web.cells).find(
        ([, cell]) => cell.value === 'Null text',
      )![0];
      const textRow = textCaption.replace(/\D/g, '');
      const textAt = textCaption.startsWith('A')
        ? 'C' + textRow
        : textCaption.replace(/\d+$/, String(Number(textRow) + 1));
      expect(web.cells[textAt]).toMatchObject({ type: 'blank', value: '' });
      expect(output.warnings).toEqual([]);
      expect(store.executionState(id, state.id, 'owner')).toEqual(offered);
      await store.cancelExecution(id, state.id, 'owner');
      expect(store.applicationRecord(id, form.id, { ID: 'one' }, 'owner').values).toEqual(before);
      for (const i of numericTypes.keys()) expect(before['HEAD.N' + i]).toBeNull();
      expect(before['HEAD.TEXT']).toBeNull();
    },
  );

for (const outcome of [
  'success',
  'invalid',
  'cancel',
  'exception',
  'batch-required',
  'batch-bc-error',
  'batch-type',
  'batch-range',
  'batch-length',
  'batch-choice',
  'batch-fixed-choice',
  'batch-reference',
  'batch-duplicate',
  'batch-exception',
  'batch-cancel',
  'batch-refusal',
  'batch-storage-refusal',
  'detail-key',
  'protected-key',
  'detail-required-integer',
  'detail-required-float',
  'detail-required-virtual',
  'detail-virtual-disabled',
  'detail-required-date',
  'detail-required-text',
  'detail-ymonth-empty',
  'detail-ymonth-short',
  'detail-fyear-empty',
  'detail-fyear-short',
  'detail-char-long',
  'batch-required-integer',
  'batch-required-date',
  'batch-required-text',
  'batch-ymonth-empty',
  'batch-ymonth-short',
  'batch-fyear-empty',
  'batch-fyear-short',
  'batch-char-long',
  'detail-reference',
  'detail-secondary',
  'batch-secondary',
  'detail-error-before-ref',
  'detail-error-after-ref',
  'detail-error-terminal',
  'batch-error-initial',
  'batch-error-before-ref',
  'batch-error-after-ref',
  'detail-warning',
  'batch-warning',
] as const)
  test.each([false, true])(
    `O09-1111A-13 CHECK ${outcome} checkpoints caller only on normal validation imported=%s`,
    async (imported) => {
      const original = reference.binary.batchWrites.find(
        (entry) => entry.case === 'check-parent-single',
      )!;
      const f = o09NativeBatch(false, original),
        numbers = numberingFixture('CheckNumbers');
      f.document.tables.push(numbers.numbers);
      f.document.attributes.NumberingTable = numbers.numbers.id;
      const controlForm = newFunction('NUMBERS', numbers.numbers, 'XF200');
      f.document.functions.push(controlForm);
      f.caller.scripts[0]!.text =
        `session.getNextNumber('PLAIN');session.setAttribute('prefix','kept');` +
        f.caller.scripts[0]!.text +
        `session.setAttribute('tail','discarded');instance.rollback();`;
      const total = f.header.fields.find((field) => field.id === 'TOTAL')!;
      const batchRules: Record<string, string> = {
        'batch-bc-error': "BATCH_HEADERS_TOTAL.setError('batch rejection');",
        'batch-type': "BATCH_HEADERS_TOTAL.value='not-a-date';",
        'batch-range': 'BATCH_HEADERS_TOTAL.value=40000;',
        'batch-length': "BATCH_HEADERS_TOTAL.value='too-long';",
        'batch-choice': "BATCH_HEADERS_TOTAL.setValueList(['1']);BATCH_HEADERS_TOTAL.value=2;",
        'batch-fixed-choice': 'BATCH_HEADERS_TOTAL.value=3;',
        'batch-exception': "throw Error('batch exception');",
        'batch-cancel': "instance.cancelWithMessage('batch cancel');",
        'batch-refusal': 'instance.commit();',
      };
      const detailRules: Record<string, string> = {
        'detail-key': 'BATCH_ROWS_ID.value=99;',
        'detail-required-integer': 'BATCH_ROWS_PROBE.value=0;',
        'detail-required-float': 'BATCH_ROWS_PROBE.value=0;',
        'detail-required-virtual': 'BATCH_ROWS_PROBE.value=0;',
        'detail-virtual-disabled': 'BATCH_ROWS_PROBE.value=0;BATCH_ROWS_PROBE.setEditable(false);',
        'detail-required-date': 'BATCH_ROWS_PROBE.value=null;',
        'detail-required-text': "BATCH_ROWS_PROBE.value='';",
        'detail-ymonth-empty': "BATCH_ROWS_PROBE.value='';",
        'detail-ymonth-short': "BATCH_ROWS_PROBE.value='20261';",
        'detail-fyear-empty': "BATCH_ROWS_PROBE.value='';",
        'detail-fyear-short': "BATCH_ROWS_PROBE.value='202';",
        'detail-char-long': "BATCH_ROWS_PROBE.value='too-long';",
        'detail-reference': "BATCH_ROWS_PROBE.value='404';",
        'detail-secondary': 'BATCH_ROWS_AMOUNT.value=2.675;',
        'detail-error-before-ref': "BATCH_ROWS_PROBE.setError('detail phase rejection');",
        'detail-error-after-ref': "BATCH_ROWS_PROBE.setError('detail phase rejection');",
        'detail-error-terminal': "BATCH_ROWS_AMOUNT.setError('detail phase rejection');",
        'detail-warning': "BATCH_ROWS_AMOUNT.setWarning('detail warning');",
      };
      Object.assign(batchRules, {
        'batch-required-integer': 'BATCH_HEADERS_TOTAL.value=0;',
        'batch-required-date': 'BATCH_HEADERS_TOTAL.value=null;',
        'batch-required-text': "BATCH_HEADERS_TOTAL.value='';",
        'batch-ymonth-empty': "BATCH_HEADERS_TOTAL.value='';",
        'batch-ymonth-short': "BATCH_HEADERS_TOTAL.value='20261';",
        'batch-fyear-empty': "BATCH_HEADERS_TOTAL.value='';",
        'batch-fyear-short': "BATCH_HEADERS_TOTAL.value='202';",
        'batch-char-long': "BATCH_HEADERS_TOTAL.value='too-long';",
        'batch-secondary': 'BATCH_HEADERS_TOTAL.value=1;',
        'batch-error-initial': "BATCH_HEADERS_TOTAL.setError('batch phase rejection');",
        'batch-error-before-ref': "BATCH_HEADERS_TOTAL.setError('batch phase rejection');",
        'batch-error-after-ref': "BATCH_HEADERS_TOTAL.setError('batch phase rejection');",
        'batch-warning': "BATCH_HEADERS_TOTAL.setWarning('batch warning');",
      });
      const needsDetailProbe =
        outcome.startsWith('detail-required-') ||
        /^detail-(?:virtual|ymonth|fyear|char|reference|error-before-ref|error-after-ref)/.test(
          outcome,
        );
      if (needsDetailProbe) {
        const probe = { ...newField('PROBE', 'Probe'), type: 'CHAR', size: 8, nullable: false };
        let seedValue = 'ok';
        if (outcome === 'detail-required-integer') {
          probe.type = 'INTEGER';
          seedValue = '1';
        }
        if (
          outcome === 'detail-required-float' ||
          outcome === 'detail-required-virtual' ||
          outcome === 'detail-virtual-disabled'
        ) {
          probe.type = 'DOUBLE';
          probe.virtual =
            outcome === 'detail-required-virtual' || outcome === 'detail-virtual-disabled';
          if (probe.virtual) probe.attributes.TypeOptions = 'VIRTUAL';
          seedValue = '1';
        }
        if (outcome === 'detail-required-date') {
          probe.type = 'DATE';
          probe.size = 10;
          seedValue = '2026-01-01';
        }
        if (outcome.includes('ymonth')) {
          probe.size = 6;
          probe.nullable = true;
          probe.attributes.TypeOptions = 'YMONTH';
          seedValue = '202601';
        }
        if (outcome.includes('fyear')) {
          probe.size = 4;
          probe.nullable = true;
          probe.attributes.TypeOptions = 'FYEAR';
          seedValue = '2026';
        }
        if (outcome === 'detail-char-long') probe.size = 4;
        if (outcome === 'detail-reference' || outcome.startsWith('detail-error-')) seedValue = '1';
        f.detail.fields.push(probe);
        f.batch.columns.push({ ...f.batch.columns[0]!, source: 'BATCH_ROWS.PROBE', options: '' });
        if (!probe.virtual)
          f.seed.scripts[0]!.text = f.seed.scripts[0]!.text.replaceAll(
            'op.execute();',
            `op.setValueOf('PROBE',${JSON.stringify(seedValue)});op.execute();`,
          );
      }
      if (outcome === 'batch-required-integer')
        Object.assign(total, { type: 'INTEGER', nullable: false, scale: 0 });
      if (outcome === 'batch-required-date')
        Object.assign(total, { type: 'DATE', size: 10, scale: 0, nullable: false });
      if (outcome === 'batch-required-text')
        Object.assign(total, { type: 'CHAR', size: 8, scale: 0, nullable: false });
      if (outcome.includes('batch-ymonth'))
        Object.assign(total, {
          type: 'CHAR',
          size: 6,
          scale: 0,
          nullable: true,
          attributes: { TypeOptions: 'YMONTH' },
        });
      if (outcome.includes('batch-fyear'))
        Object.assign(total, {
          type: 'CHAR',
          size: 4,
          scale: 0,
          nullable: true,
          attributes: { TypeOptions: 'FYEAR' },
        });
      if (outcome === 'batch-char-long') Object.assign(total, { type: 'CHAR', size: 4, scale: 0 });
      const batchRule = batchRules[outcome];
      if (outcome === 'batch-required') total.nullable = false;
      if (outcome === 'batch-storage-refusal')
        f.batch.attributes.BatchWithKeyFields = 'BATCH_ROWS.AMOUNT';
      if (outcome === 'batch-type') Object.assign(total, { type: 'DATE', size: 10, scale: 0 });
      if (outcome === 'batch-range') Object.assign(total, { type: 'SMALLINT', scale: 0 });
      if (outcome === 'batch-length') Object.assign(total, { type: 'VARCHAR', size: 4, scale: 0 });
      if (outcome === 'batch-fixed-choice') total.attributes.TypeOptions = 'VALUES(1;2)';
      if (batchRule)
        f.header.scripts.push({
          id: 'batch-check-effects',
          name: 'batch check effects',
          event: 'BC',
          phase:
            outcome === 'batch-error-initial'
              ? 'BR()'
              : outcome === 'batch-error-before-ref'
                ? 'BR(lookup)'
                : outcome === 'batch-error-after-ref'
                  ? 'AR(lookup)'
                  : 'AR()',
          attributes: {},
          text: `if(instance.getVariant('check-turn')){${batchRule}}`,
        });
      if (
        outcome === 'batch-reference' ||
        outcome === 'batch-error-before-ref' ||
        outcome === 'batch-error-after-ref'
      ) {
        const lookup = newTable('BATCH_LOOKUP', 'Required batch reference');
        lookup.fields = [
          { ...newField('ID', 'ID'), type: 'VARCHAR', size: 4, nullable: false },
          { ...newField('LABEL', 'Label'), type: 'VARCHAR', size: 20 },
        ];
        lookup.keys = [{ type: 'PK', fields: ['ID'] }];
        f.document.tables.push(lookup);
        f.header.references.push({
          id: 'lookup',
          alias: 'lookup',
          target: lookup.id,
          enforce: false,
          fields: ['TAG'],
          targetFields: ['ID'],
          displayFields: ['LABEL'],
          attributes: { Optional: 'F' },
        });
        f.batch.batchFields ??= [];
        f.batch.batchFields.push({ ...f.batch.batchFields[0]!, source: 'lookup.LABEL' });
        if (outcome !== 'batch-reference')
          f.seed.scripts[0]!.text +=
            "var lookup=instance.createTableOperator('Insert','BATCH_LOOKUP');lookup.setValueOf('ID','A');lookup.setValueOf('LABEL','found');lookup.execute();instance.commit();";
      }
      if (
        outcome === 'detail-reference' ||
        outcome === 'detail-error-before-ref' ||
        outcome === 'detail-error-after-ref'
      ) {
        const lookup = newTable('DETAIL_LOOKUP', 'Required detail reference');
        lookup.fields = [
          { ...newField('ID', 'ID'), type: 'CHAR', size: 8, nullable: false },
          { ...newField('LABEL', 'Label'), size: 20 },
        ];
        lookup.keys = [{ type: 'PK', fields: ['ID'] }];
        f.document.tables.push(lookup);
        f.detail.references.push({
          id: 'probe',
          alias: 'probe',
          target: lookup.id,
          enforce: false,
          fields: ['PROBE'],
          targetFields: ['ID'],
          displayFields: ['LABEL'],
          attributes: { Optional: 'F', Order: '1' },
        });
        f.batch.columns.push({ ...f.batch.columns[0]!, source: 'probe.LABEL', options: '' });
        f.seed.scripts[0]!.text +=
          "var lookup=instance.createTableOperator('Insert','DETAIL_LOOKUP');lookup.setValueOf('ID','1');lookup.setValueOf('LABEL','found');lookup.execute();instance.commit();";
      }
      if (outcome === 'detail-secondary') f.detail.keys.push({ type: 'SK', fields: ['AMOUNT'] });
      if (outcome === 'batch-secondary') {
        f.header.keys.push({ type: 'SK', fields: ['TOTAL'] });
        f.seed.scripts[0]!.text +=
          "var header=instance.createTableOperator('Insert','BATCH_HEADERS');header.setValueOf('TAG','Z');header.setValueOf('TOTAL',1);header.execute();instance.commit();";
      }
      if (outcome.startsWith('batch-error-'))
        f.header.scripts.push({
          id: 'late-clear',
          name: 'late clear',
          event: 'BC',
          phase: 'AR()',
          attributes: {},
          text: 'BATCH_HEADERS_TOTAL.setError(false);',
        });
      if (outcome === 'batch-duplicate')
        f.seed.scripts[0]!.text +=
          "var header=instance.createTableOperator('Insert','BATCH_HEADERS');header.setValueOf('TAG','A');header.setValueOf('TOTAL',1);header.execute();instance.commit();";
      // NEXT validates too; trigger the CHECK rule only on the offered edited value.
      f.detail.scripts.push({
        id: 'check-effects',
        name: 'check effects',
        event: 'BU',
        phase: 'BR()',
        attributes: {},
        text: `if(Number(${outcome === 'batch-storage-refusal' ? 'BATCH_HEADERS_TOTAL' : 'BATCH_ROWS_AMOUNT'}.value)===9){
      ${outcome === 'batch-storage-refusal' ? "BATCH_ROWS_AMOUNT.value='9007199254740993';" : ''}
      instance.setVariant('check-turn',true);
      ${!outcome.startsWith('detail-error-') ? (detailRules[outcome] ?? '') : ''}
      session.getNextNumber('PLAIN');
      var op=instance.createTableOperator('Insert','BATCH_AUDIT');op.setValueOf('TAG','X');op.execute();
      ${outcome === 'invalid' ? "BATCH_ROWS_AMOUNT.setError('retry');" : outcome === 'cancel' ? "instance.cancelWithMessage('stop');" : outcome === 'exception' ? "throw Error('check failure');" : ''}
    }`,
      });
      if (outcome.startsWith('detail-error-'))
        f.detail.scripts.push({
          id: 'detail-phase-rejection',
          name: 'detail phase rejection',
          event: 'BU',
          phase:
            outcome === 'detail-error-before-ref'
              ? 'BR(probe)'
              : outcome === 'detail-error-after-ref'
                ? 'AR(probe)'
                : 'AR()',
          attributes: {},
          text: `if(instance.getVariant('check-turn')){${detailRules[outcome]}}`,
        });
      if (outcome === 'detail-error-before-ref' || outcome === 'detail-error-after-ref')
        f.detail.scripts.push({
          id: 'late-detail-clear',
          name: 'late detail clear',
          event: 'BU',
          phase: 'AR()',
          attributes: {},
          text: 'BATCH_ROWS_PROBE.setError(false);',
        });
      const definition = route(f.definition, imported),
        live = definition.documents[0]!;
      const { store, id, start } = setup(definition);
      store.writeApplicationRecord(id, controlForm.id, 'create', {
        definitionRevision: 1,
        values: {
          IDNUMBER: 'PLAIN',
          NRCURRENT: '7',
          NRNUMDIGIT: '3',
          TXPREFIX: 'T',
          FGWITHCD: 'F',
        },
      });
      const seeded = await start(f.seed.id);
      expect(seeded.status, seeded.error).toBe('completed');
      const snapshot = () => {
        // Observation must not attempt journal recovery while the caller owns a
        // pending transaction. A raw read-only connection sees committed state only.
        const db = new DatabaseSync(join(store.root, id, 'data.sqlite3'), { readOnly: true });
        try {
          return {
            pending: db
              .prepare('SELECT * FROM ' + q(physicalTable(db, live.id, 'BATCH_PENDING')))
              .all(),
            audit: db
              .prepare('SELECT * FROM ' + q(physicalTable(db, live.id, 'BATCH_AUDIT')))
              .all(),
            headers: db
              .prepare(
                'SELECT * FROM ' + q(physicalTable(db, live.id, f.header.id)) + ' ORDER BY TAG',
              )
              .all(),
            details: db
              .prepare(
                'SELECT * FROM ' + q(physicalTable(db, live.id, f.detail.id)) + ' ORDER BY ID',
              )
              .all(),
            history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
            versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
          };
        } finally {
          db.close();
        }
      };
      const before = snapshot();
      let state = await start(f.caller.id);
      const dialog = () => state.pending!.dialog as BatchDialog;
      const reply = async (input: Partial<ExecutionReply>) =>
        (state = await store.replyExecution(
          id,
          state.id,
          { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
          'owner',
        ));
      await reply({ action: 'batchQuery', query: { search: '', offset: 0, direction: 'asc' } });
      await reply({
        action: 'batchButton',
        source: dialog().buttons.find((b) => b.action === 'NEXT')!.id,
        selections: dialog()
          .page!.records.slice(0, 1)
          .map(({ key, revision }) => ({ key, revision })),
      });
      const pendingBaseline = snapshot(); // number is journal-durable, not yet mirrored in committed business rows
      expect(pendingBaseline.pending).toEqual([]);
      if (outcome === 'protected-key') {
        const held = structuredClone(state);
        await expect(
          reply({
            action: 'batchCheck',
            edits: dialog().rows.map((row) => ({
              key: row.key,
              revision: row.revision,
              values: { 'BATCH_ROWS.ID': '99' },
            })),
          }),
        ).rejects.toThrow('変更できない列');
        expect(state).toEqual(held);
        expect(store.executionState(id, state.id, 'owner')).toEqual(held);
        expect(snapshot()).toEqual(pendingBaseline);
        expect(state.commits).toBe(0);
        await reply({ cancel: true });
      } else
        await reply({
          action: 'batchCheck',
          edits: dialog().rows.map((row): NonNullable<ExecutionReply['edits']>[number] => ({
            key: row.key,
            revision: row.revision,
            values: outcome === 'batch-storage-refusal' ? {} : { 'BATCH_ROWS.AMOUNT': '9' },
          })),
          ...(outcome === 'batch-required' || outcome === 'batch-storage-refusal'
            ? { batchValues: { 'BATCH_HEADERS.TOTAL': outcome === 'batch-required' ? '0' : '9' } }
            : {}),
        });
      const normal = ![
        'cancel',
        'exception',
        'batch-cancel',
        'batch-exception',
        'batch-refusal',
        'batch-storage-refusal',
        'protected-key',
      ].includes(outcome);
      if (normal) {
        expect(state.status, state.error).toBe('waiting');
        const diagnostic: Record<string, string> = {
          invalid: 'retry',
          'batch-required': '入力してください',
          'batch-bc-error': 'batch rejection',
          'batch-type': '型',
          'batch-range': '型',
          'batch-length': '桁数',
          'batch-choice': '候補',
          'batch-fixed-choice': '候補',
          'batch-reference': '見つかりません',
          'batch-duplicate': '重複',
          'detail-key': '主キー',
          'detail-required-integer': '入力してください',
          'detail-required-float': '入力してください',
          'detail-required-virtual': '入力してください',
          'detail-required-date': '入力してください',
          'detail-required-text': '入力してください',
          'detail-ymonth-empty': '入力してください',
          'detail-ymonth-short': '年月',
          'detail-fyear-empty': '入力してください',
          'detail-fyear-short': '年度',
          'detail-char-long': '桁数',
          'batch-required-integer': '入力してください',
          'batch-required-date': '入力してください',
          'batch-required-text': '入力してください',
          'batch-ymonth-empty': '入力してください',
          'batch-ymonth-short': '年月',
          'batch-fyear-empty': '入力してください',
          'batch-fyear-short': '年度',
          'batch-char-long': '桁数',
          'detail-reference': '見つかりません',
          'detail-secondary': '重複',
          'batch-secondary': '重複',
          'detail-error-before-ref': 'detail phase rejection',
          'detail-error-after-ref': 'detail phase rejection',
          'detail-error-terminal': 'detail phase rejection',
          'batch-error-initial': 'batch phase rejection',
          'batch-error-before-ref': 'batch phase rejection',
          'batch-error-after-ref': 'batch phase rejection',
          'detail-warning': 'detail warning',
          'batch-warning': 'batch warning',
        };
        expect(
          dialog().message,
          outcome === 'detail-required-virtual'
            ? JSON.stringify({
                field: live.tables
                  .find((table) => table.id === f.detail.id)!
                  .fields.find((field) => field.id === 'PROBE'),
                row: dialog().rows[0],
              })
            : outcome,
        ).toContain(diagnostic[outcome] ?? '全行');
        expect(state.commits).toBe(1);
        const checked = snapshot();
        expect(checked.pending).toEqual([{ ID: 1 }]);
        expect(checked.audit).toEqual([]);
        expect(checked.details).toEqual(before.details);
        expect(checked.headers).toEqual(before.headers);
        expect(store.activeApplication(id, 'owner').session.attributes.prefix).toBe('kept');
        expect(checked.history.length).toBe(pendingBaseline.history.length + 2); // number + caller insert
        expect(checked.versions.length).toBe(pendingBaseline.versions.length + 1);
        if (outcome === 'detail-key') {
          // Refusal persists on UPDATE too; never save the script's ID=99.
          await reply({
            action: 'batchButton',
            source: dialog().buttons.find((button) => button.action === 'UPDATE')!.id,
            edits: dialog().rows.map((row) => ({
              key: row.key,
              revision: row.revision,
              values: { 'BATCH_ROWS.AMOUNT': '10' },
            })),
          });
          expect(state.status, state.error).toBe('waiting');
          expect(dialog().message).toContain('主キー');
          expect(state.commits).toBe(1);
          expect(snapshot()).toEqual(checked);
        }
        await reply({ cancel: true });
        expect(state.status, state.error).toBe('completed');
        expect(snapshot()).toEqual(checked); // explicit caller rollback cannot undo checkpoint
      } else {
        // Exception continuation (finding02) is outside this fix; both terminal
        // paths must remain noncommitting and retain independent reservations.
        if (outcome === 'batch-storage-refusal') {
          expect(state.status, state.error).toBe('waiting');
          expect(dialog().message).toContain('D16(a)');
          expect(state.commits).toBe(0);
          await reply({ cancel: true });
        }
        const thrown = ['exception', 'batch-exception', 'batch-refusal'].includes(outcome);
        expect(state.status, state.error).toBe('completed');
        if (thrown) expect(state.result?.RETURN_CODE).toBe('99');
        if (outcome === 'exception') expect(state.logs.join('\n')).toContain('check failure');
        if (outcome === 'batch-exception')
          expect(state.logs.join('\n')).toContain('batch exception');
        if (outcome === 'batch-refusal') expect(state.logs.join('\n')).toContain('入力確認中');
        expect(state.commits).toBe(0);
        const cancelled = snapshot();
        expect(cancelled.pending).toEqual([]);
        expect(cancelled.audit).toEqual([]);
        expect(cancelled.details).toEqual(before.details);
        expect(cancelled.headers).toEqual(before.headers);
        expect(cancelled.history.length).toBe(before.history.length + 1); // independent number survives
        expect(cancelled.versions.length).toBe(before.versions.length);
      }
      const current = store.applicationRecord(id, controlForm.id, { IDNUMBER: 'PLAIN' }, 'owner');
      expect(current.values[numbers.numbers.id + '.NRCURRENT']).toBe('8');
      expect(store.activeApplication(id, 'owner').session.attributes.prefix).toBe('kept');
      // Owner99 resumes the actual caller, whose tail attribute survives its
      // later SQL discard under FIX-1113b's nontransactional memory contract.
      expect(store.activeApplication(id, 'owner').session.attributes.tail).toBe('discarded');
      const journal = openDatabase(join(store.root, id, 'data.sqlite3.numbers'));
      try {
        expect(journal.prepare('SELECT * FROM events').all()).toHaveLength(1);
      } finally {
        journal.close();
      }
    },
  );

test.each([
  ['SMALLINT', '40000', 8, 0],
  ['INTEGER', 'not-a-number', 8, 0],
  ['BIGINT', '9223372036854775808', 20, 0],
  ['DECIMAL', '123.45', 4, 2],
  ['REAL', '1e100', 8, 0],
  ['DOUBLE', '1e1000', 8, 0],
  ['DATE', 'not-a-date', 10, 0],
  ['CLOB', 'too-long', 2, 0],
  ['VARBINARY', 'not base64', 8, 0],
] as const)(
  'ordinary %s value diagnostics are classified separately from refusals',
  (type, value, size, scale) => {
    const field = { ...newField('VALUE', 'Value'), type, size, scale };
    expect(() => applicationSqlValue(field, value)).toThrow(FieldValidationError);
  },
);

test.each([
  { type: 'FUTURE_TYPE', size: 8, scale: 0 },
  { type: 'DECIMAL', size: 2, scale: 3 },
  { type: 'CLOB', size: -1, scale: 0 },
])('unsupported type/shape is not an ordinary validation count: %j', (spec) => {
  try {
    applicationSqlValue({ ...newField('VALUE', 'Value'), ...spec }, 'bad');
    expect.fail('unsupported type/shape must throw');
  } catch (error) {
    expect(error).toBeInstanceOf(StorageError);
    expect(error).not.toBeInstanceOf(FieldValidationError);
  }
});
