import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { newDocument, newTable, newField, newFunction } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { s03ReviewFixture, s03ClobReply, reviewContent } from '../../../tests/fixtures/s03-review';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { boundValue } from './application-record-values';
import { bindQueryValue } from './application-sql';

for (const imported of [false, true]) {
  for (const owner of ['XF110', 'XF310'] as const)
    test(`RV-01/02 ${imported ? 'imported' : 'Web'} real ${owner} CLOB same-content/NULL/empty input retains old through CHECK/restoration`, async () => {
      const f = s03ReviewFixture(owner, imported),
        store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-s03-review-'))),
        id = store.create({ name: 'Review' }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      const start = (functionId: string) =>
        store.startExecution(
          id,
          functionId,
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'owner',
        );
      expect((await start('Seed')).status).toBe('completed');
      let state = await start('Launch');
      if (state.pending?.dialog.kind === 'batch') {
        const d = state.pending.dialog;
        state = await store.replyExecution(
          id,
          state.id,
          {
            stepId: state.pending.stepId,
            cancel: false,
            values: {},
            action: 'batchButton',
            source: d.buttons.find((b) => b.action === 'NEXT')!.id,
            selections: d.page!.records.map(({ key, revision }) => ({ key, revision })),
          },
          'owner',
        );
      }
      expect(state.pending?.dialog.kind, state.error).toBe(
        owner === 'XF110' ? 'batch' : 'aggregate',
      );
      for (const [mode, content] of [
        ['same', reviewContent],
        ['null', null],
        ['empty', ''],
        ['same', reviewContent],
      ] as const) {
        state = await store.replyExecution(
          id,
          state.id,
          s03ClobReply(state, content, mode),
          'owner',
        );
        expect(state.status, state.error).toBe('waiting');
        const d = state.pending!.dialog;
        expect(d.kind).toBe(owner === 'XF110' ? 'batch' : 'aggregate');
        expect('message' in d ? d.message : 'missing').toContain(
          owner === 'XF110' ? '全行' : 'まだ保存',
        );
        expect(store.executionState(id, state.id, 'owner')).toEqual(state);
        // A second CHECK uses the retained/restored draft and must not recapture old.
        state = await store.replyExecution(
          id,
          state.id,
          s03ClobReply(state, content, mode),
          'owner',
        );
        expect(state.status, state.error).toBe('waiting');
        const db = openDatabase(join(store.root, id, 'data.sqlite3'));
        try {
          expect(
            db
              .prepare(
                'SELECT CONTENT FROM ' + quoteIdentifier(physicalTable(db, f.document.id, 'Rows')),
              )
              .get()!.CONTENT,
          ).toBe(reviewContent);
          expect(
            db
              .prepare(
                'SELECT BIN FROM ' + quoteIdentifier(physicalTable(db, f.document.id, 'Header')),
              )
              .get()!.BIN,
          ).toEqual(new Uint8Array([1, 2]));
        } finally {
          db.close();
        }
      }
      await store.cancelExecution(id, state.id, 'owner');
    });

  test(`RV-05 ${imported ? 'imported' : 'Web'} CLOB fetch/update/duplicate/reference conditions preserve NULL, empty, Unicode and spaces`, () => {
    let doc = newDocument('runtime', imported ? 'ImportedClobKeys' : 'OtherClobKeys', 'Clob keys');
    const targets = newTable('Targets', 'Targets');
    targets.fields = [
      { ...newField('KEY', 'Key'), type: 'CLOB', size: 0, nullable: false },
      { ...newField('TAG', 'Tag'), type: 'CLOB', size: 0 },
      newField('LABEL', 'Label'),
    ];
    targets.keys = [
      { type: 'PK', fields: ['KEY'] },
      { type: 'SK', fields: ['TAG'] },
    ];
    const links = newTable('Links', 'Links');
    links.fields = [
      { ...newField('ID', 'ID'), nullable: false },
      { ...newField('LINK', 'Link'), type: 'CLOB', size: 0 },
    ];
    links.keys = [{ type: 'PK', fields: ['ID'] }];
    links.references = [
      {
        id: 'target',
        target: 'Targets',
        alias: 'target',
        fields: ['LINK'],
        targetFields: ['KEY'],
        displayFields: ['LABEL'],
        enforce: true,
        attributes: {},
      },
    ];
    doc.tables = [targets, links];
    doc.functions = [
      newFunction('TargetEdit', targets, 'XF200'),
      newFunction('LinkEdit', links, 'XF200'),
    ];
    if (imported) {
      const { bundle, sources } = importLegacyFiles({
        name: 'Keys',
        files: [
          {
            name: 'keys.xeaf',
            base64: Buffer.from(exportRuntimeFunctionsXml(doc)).toString('base64'),
          },
        ],
      });
      doc = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      ).documents[0]!;
    }
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-clob-keys-'))),
      id = store.create({ name: 'Clob comparisons' }).id;
    store.saveApplication(id, 0, { formatVersion: 2, documents: [doc], mappings: [] });
    store.applyApplication(id, 1, doc.id);
    for (const [key, tag, label] of [
      [' 日本 ', null, 'padded'],
      ['日本', '', 'plain'],
      ['😀', ' x ', 'emoji'],
      ['other', 'x', 'other'],
    ] as const)
      store.writeApplicationRecord(id, 'TargetEdit', 'create', {
        definitionRevision: 1,
        values: { KEY: key, TAG: tag, LABEL: label },
      });
    for (const [key, label] of [
      [' 日本 ', 'padded'],
      ['日本', 'plain'],
      ['😀', 'emoji'],
    ] as const)
      expect(store.applicationRecord(id, 'TargetEdit', { KEY: key }).values['Targets.LABEL']).toBe(
        label,
      );
    const before = store.applicationRecord(id, 'TargetEdit', { KEY: ' 日本 ' });
    store.writeApplicationRecord(id, 'TargetEdit', 'update', {
      definitionRevision: 1,
      key: before.key,
      revision: before.revision,
      values: { LABEL: 'changed' },
    });
    expect(
      store.applicationRecord(id, 'TargetEdit', { KEY: ' 日本 ' }).values['Targets.LABEL'],
    ).toBe('changed');
    expect(store.applicationRecord(id, 'TargetEdit', { KEY: '日本' }).values['Targets.LABEL']).toBe(
      'plain',
    );
    for (const key of [null, '', ' '])
      expect(() =>
        store.writeApplicationRecord(id, 'TargetEdit', 'create', {
          definitionRevision: 1,
          values: { KEY: key, TAG: 'unused' },
        }),
      ).toThrow('入力');
    expect(() =>
      store.writeApplicationRecord(id, 'TargetEdit', 'create', {
        definitionRevision: 1,
        values: { KEY: '日本', TAG: 'unique' },
      }),
    ).toThrow('重複');
    expect(() =>
      store.writeApplicationRecord(id, 'TargetEdit', 'create', {
        definitionRevision: 1,
        values: { KEY: 'empty-copy', TAG: '' },
      }),
    ).toThrow('重複');
    expect(() =>
      store.writeApplicationRecord(id, 'TargetEdit', 'create', {
        definitionRevision: 1,
        values: { KEY: 'space-copy', TAG: ' x ' },
      }),
    ).toThrow('重複');
    store.writeApplicationRecord(id, 'TargetEdit', 'create', {
      definitionRevision: 1,
      values: { KEY: 'second-null', TAG: null },
    });
    for (const [key, value] of [
      ['padded', ' 日本 '],
      ['plain', '日本'],
      ['emoji', '😀'],
      ['null', null],
      ['empty', ''],
    ] as const)
      store.writeApplicationRecord(id, 'LinkEdit', 'create', {
        definitionRevision: 1,
        values: { ID: key, LINK: value },
      });
    expect(() =>
      store.writeApplicationRecord(id, 'LinkEdit', 'create', {
        definitionRevision: 1,
        values: { ID: 'missing', LINK: '日本 ' },
      }),
    ).toThrow('参照');
    expect(store.applicationRecord(id, 'LinkEdit', { ID: 'null' }).values['Links.LINK']).toBeNull();
    expect(store.applicationRecord(id, 'LinkEdit', { ID: 'empty' }).values['Links.LINK']).toBe('');
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const target = doc.tables.find((t) => t.id === 'Targets')!,
        field = target.fields.find((f) => f.id === 'TAG')!;
      const sql =
        'SELECT KEY FROM ' +
        quoteIdentifier(physicalTable(db, doc.id, 'Targets')) +
        ' WHERE TAG IS ? ORDER BY KEY';
      expect(
        db
          .prepare(sql)
          .all(boundValue(target, 'TAG', null))
          .map((r) => r.KEY),
      ).toEqual([' 日本 ', 'second-null']);
      for (const [value, key] of [
        ['', '日本'],
        [' x ', '😀'],
        ['x', 'other'],
      ] as const)
        expect(
          db
            .prepare(sql)
            .all(bindQueryValue(field, value))
            .map((r) => r.KEY),
        ).toEqual([key]);
    } finally {
      db.close();
    }
  });
}
