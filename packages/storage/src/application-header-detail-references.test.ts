import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { moveReference } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeReferenceXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  headerDetailReferenceEditorFixture,
  referenceReportTrace,
} from '../../../tests/fixtures/header-detail-reference-editor';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';

for (const form of ['web', 'modern', 'legacy'] as const)
  test(`E08 XF390 ${form}: persisted composite hidden dependency, alias/order/condition, BR repair, optional/null/missing PDF and failure preservation`, async () => {
    const f = headerDetailReferenceEditorFixture(form);
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'e08-xf390-')));
    const id = store.create({ name: form }).id;
    let revision = 0;
    const definition = f.definition;
    const document = definition.documents[0]!;
    const report = document.functions.find((fn) => fn.type === 'XF390')!;
    const source = document.sourceTree;
    const publish = () => {
      store.saveApplication(id, revision++, definition);
      store.applyApplication(id, revision, document.id);
    };
    const run = (ROW = 'one', REPAIR = 'F', fn = f.root.id) =>
      store.startExecution(
        id,
        fn,
        {
          requestId: randomUUID(),
          definitionRevision: store.application(id).activeRevision!,
          parameters: { ROW, REPAIR },
        },
        'owner',
      );
    const raw = () => {
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        return {
          tables: document.tables.map((table) =>
            db
              .prepare(
                'SELECT * FROM ' +
                  quote(physicalTable(db, document.id, table.id)) +
                  ' ORDER BY rowid',
              )
              .all(),
          ),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        };
      } finally {
        db.close();
      }
    };
    const pdf = async (state: Awaited<ReturnType<typeof run>>) => {
      expect(state.status, state.error).toBe('completed');
      expect(state.outputs).toHaveLength(1);
      return (
        await inspectPdf(store.executionOutput(id, state.id, state.outputs![0]!.id, 'owner').bytes)
      ).text.replace(/\s+/g, ' ');
    };
    publish();
    const seeded = await run('one', 'F', f.seed.id);
    expect(seeded.status, seeded.error).toBe('completed');
    const before = raw();
    const stored = store.application(id).definition.documents[0]!;
    expect(stored.sourceTree).toBe(source);
    if (form !== 'web') {
      expect(source).toContain('FutureReference');
      const xml = exportRuntimeReferenceXml(stored);
      expect(xml).toContain('FutureReference');
      const { bundle, sources } = importLegacyFiles({
        name: form,
        files: [{ name: 'roundtrip.xeaf', base64: Buffer.from(xml).toString('base64') }],
      });
      const roundtrip = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((item) => [item.document.id, item.tree])),
      ).documents[0]!;
      const ref = roundtrip.tables[0]!.references[0]!;
      expect(ref.fields).toEqual(stored.tables[0]!.references[0]!.fields);
      expect(ref.targetFields).toEqual(['CODE', 'AREA']);
      expect(ref.attributes.Future).toBe('keep-0');
      // Feature-scoped export completes native hidden dependency Fields, without
      // changing the explicit canonical projection or any unrelated Function tree.
      expect(ref.displayFields).toEqual(['NEXT', 'ZONE']);
      const originalTree = JSON.parse(source!);
      const exportedTree = JSON.parse(roundtrip.sourceTree!);
      expect(
        exportedTree.children.filter((node: { name: string }) => node.name === 'Function'),
      ).toEqual(originalTree.children.filter((node: { name: string }) => node.name === 'Function'));
    }
    expect(stored.tables[0]!.references).toEqual(document.tables[0]!.references);
    for (const [row, repair, found] of [
      ['one', 'F', true],
      ['missing', 'F', false],
      ['nullable', 'F', false],
      ['sqlnull', 'F', false],
      ['repair', 'T', true],
    ] as const) {
      const state = await run(row, repair);
      expect(state.result?.EVENTS, state.error).toBe(
        referenceReportTrace(found, form === 'legacy'),
      );
      const text = await pdf(state);
      expect(text).toContain('Header:' + (found ? 'arrived' : 'Prepared'));
      expect(text).toContain(row + '-line-2');
      expect(text.indexOf(row + '-line-2')).toBeLessThan(text.indexOf(row + '-line-1'));
      if (form !== 'legacy') expect(text).toContain(row + '-note');
      expect(raw()).toEqual(before);
    }
    const empty = await run('empty');
    expect(await pdf(empty)).toContain('Header:arrived');
    expect(empty.result?.EVENTS).toBe(
      referenceReportTrace(true, true)
        .split('|')
        .filter((phase) => phase.startsWith('H:'))
        .join('|'),
    );
    const absent = await run('not-present');
    expect(absent.status, absent.error).toBe('completed');
    expect(absent.result?.RETURN_CODE).toBe('01');
    expect(absent.outputs ?? []).toEqual([]);
    expect(raw()).toEqual(before);
    // An invalid saved graph cannot replace the active plan or mutate source metadata.
    const header = document.tables[0]!;
    const original = structuredClone(header.references);
    header.references = moveReference(header, 1, -1).references;
    store.saveApplication(id, revision++, definition);
    expect(() => store.applyApplication(id, revision, document.id)).toThrow();
    expect((await run()).result?.EVENTS).toBe(referenceReportTrace(true, form === 'legacy'));
    expect(raw()).toEqual(before);
    header.references = original;
    // FixedWhere remains a labeled Web extension and draft edits do not affect active output.
    for (const table of document.tables.filter((table) => table.references.length))
      table.references[1]!.attributes.FixedWhere = "STATE = 'inactive'";
    store.saveApplication(id, revision++, definition);
    expect(await pdf(await run())).toContain('Header:arrived');
    store.applyApplication(id, revision, document.id);
    const filtered = await run();
    expect(await pdf(filtered)).toContain('Header:Prepared');
    expect(filtered.result?.EVENTS).toBe(
      referenceReportTrace(true, form === 'legacy')
        .split('|')
        .filter((phase) => !phase.endsWith(':AR(alpha)'))
        .join('|'),
    );
    expect(raw()).toEqual(before);
    // Optional=F must not invent report write-time existence checks.
    for (const table of document.tables.filter((table) => table.references.length)) {
      table.references[1]!.attributes.Optional = 'F';
      table.references[1]!.attributes.FixedWhere = "STATE = 'active'";
    }
    publish();
    expect(await pdf(await run('missing'))).toContain('Header:Prepared');
    expect(raw()).toEqual(before);
    // Malformed conditions are saveable drafts, but publication fails without
    // replacing the active revision. Also guard old already-published definitions.
    header.references[0]!.attributes.FixedWhere = 'NOT_A_COLUMN = 1';
    store.saveApplication(id, revision++, definition);
    expect(() => store.applyApplication(id, revision, document.id)).toThrow('NOT_A_COLUMN');
    const activeRevision = store.application(id).activeRevision!;
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=?').run(
        JSON.stringify(definition),
        activeRevision,
      );
    } finally {
      db.close();
    }
    const malformed = await run('nullable');
    expect(malformed.status).toBe('failed');
    expect(malformed.error).toContain('NOT_A_COLUMN');
    expect(malformed.outputs).toBeUndefined();
    expect(raw()).toEqual(before);
    delete header.references[0]!.attributes.FixedWhere;
    // A late detail failure after real tentative DB effects rolls back all effects and output.
    const lastTable = document.tables.find((table) => table.id === report.details.at(-1)!.table)!;
    const terminal = lastTable.scripts.find((script) => script.phase === 'AR()')!;
    const originalText = terminal.text;
    terminal.text += `var effect=instance.createTableOperator('Insert','${f.destination.id}');effect.setValueOf('NO','effect');effect.setValueOf('AREA','temp');effect.execute();throw Error('late reference output failure');`;
    publish();
    const failed = await run();
    // XF390:188–201,493–507 catches read/render errors and returns99 to its caller.
    expect(failed.status).toBe('completed');
    expect(failed.result?.RETURN_CODE).toBe('99');
    expect(failed.logs.join('\n')).toContain('late reference output failure');
    expect(failed.outputs ?? []).toEqual([]);
    expect(raw()).toEqual(before);
    terminal.text = originalText;
    publish();
    expect(await pdf(await run())).toContain('Header:arrived');
    expect(raw()).toEqual(before);
    expect(store.application(id).definition.documents[0]!.sourceTree).toBe(source);
    expect(
      store.application(id).definition.documents[0]!.tables[0]!.references[0]!.displayFields,
    ).toEqual([]);
  });
