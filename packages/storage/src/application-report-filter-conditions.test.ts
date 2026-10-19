import { expect, test } from 'vitest';
import type { ApplicationDefinition } from '@xtea/model';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { reportFilterConditionsFixture } from '../../../tests/fixtures/report-filter-conditions';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';

function setup(native: boolean, compound = false) {
  const f = reportFilterConditionsFixture(
    (native ? 'ImportedConditions' : 'AuthoredConditions') + (compound ? 'Compound' : 'Single'),
    compound,
  );
  let definition: ApplicationDefinition = f.definition;
  if (native) {
    const xml = exportRuntimeFunctionsXml(f.document);
    const { bundle, sources } = importLegacyFiles({
      name: 'Report conditions',
      files: [{ name: 'conditions.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-report-conditions-')));
  const id = store.create({ name: 'Report conditions' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, definition.documents[0]!.id);
  const run = (functionId = f.root.id, parameters = {}) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  return { ...f, store, id, run };
}

for (const native of [false, true]) {
  test.each([false, true])(
    `XF390 ${native ? 'native' : 'web'} compound=%s FixedWhere keeps typed OR inside parent constraints, before row rules and across PDF pages`,
    async (compound) => {
      const f = setup(native, compound);
      const seeded = await f.run();
      expect(seeded.status, seeded.error).toBe('completed');
      expect(seeded.pending).toBeUndefined();
      const document = f.store.application(f.id).definition.documents[0]!;
      const saved = document.functions.find((fn) => fn.id === f.report.id)!;
      expect(saved.filters).toEqual([]);
      expect(saved.details.map((detail) => detail.filters)).toEqual([[], []]);
      expect(saved.details[0]!.attributes.FixedWhere).toBe(f.condition);
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
      try {
        const rows = quote(physicalTable(db, document.id, f.lines.id));
        const storedRows = db.prepare('SELECT * FROM ' + rows + ' ORDER BY SEQ');
        storedRows.setReadBigInts(true);
        const snapshot = () => ({
          rows: storedRows.all(),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        });
        const before = snapshot();
        const state = await f.run(f.report.id, {
          ...(compound ? { TENANT: 'north' } : {}),
          KEY: 'one',
        });
        expect(state.status, state.error).toBe('completed');
        expect(state.pending).toBeUndefined();
        expect(state.result?.LAST_STAGES).toBe('BR>primary>ref:Reference party>terminal');
        expect(state.result?.NOTE_IDS).toBe('one:1,');
        expect(
          String(state.result?.READ_IDS)
            .split(',')
            .filter(Boolean)
            .map(Number)
            .sort((a, b) => a - b),
        ).toEqual(Array.from({ length: 65 }, (_, index) => index + 1));
        const pdf = await inspectPdf(
          f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes,
        );
        // Every selected row survives even though terminal AR changes TEXT so it
        // no longer satisfies the physical predicate. No post-rule re-filtering.
        expect([...pdf.text.matchAll(/Printed (\d+)/g)].map((match) => Number(match[1]))).toEqual(
          Array.from({ length: 65 }, (_, index) => 65 - index),
        );
        expect(pdf.pdf.getPageCount()).toBeGreaterThan(3);
        expect(pdf.text).toContain('9,007,199,254,741,057');
        expect(pdf.text).toContain('Selected note');
        expect(pdf.text).not.toContain('EXCLUDED');
        expect(pdf.text).not.toContain('WRONG PARENT');
        expect(snapshot()).toEqual(before);
        expect(before.rows).toHaveLength(compound ? 74 : 73);
        expect(before.rows.filter((row) => row.SEQ === 1n)[0]!.TEXT).toBe('Item 1');
      } finally {
        db.close();
      }
    },
    60000,
  );

  test.each(['root', 'detail'])(
    `XF390 ${native ? 'native' : 'web'} %s Filter definitions remain editable drafts but server publication rejects rather than ignoring REFLECT`,
    (location) => {
      const f = setup(native);
      const definition = f.store.application(f.id).definition;
      const report = definition.documents[0]!.functions.find((fn) => fn.id === f.report.id)!;
      const owner = location === 'root' ? report : report.details[0]!;
      owner.filters = [
        {
          source: location === 'root' ? f.table.id + '.COMPUTED' : f.lines.id + '.TEXT',
          caption: 'Not a report filter',
          options: 'SCAN,REFLECT,IGNORE_IF_ZERO,VALUE(unused)',
          visible: true,
        },
      ];
      const saved = f.store.saveApplication(f.id, 1, definition);
      expect(saved.issues.some((issue) => issue.severity === 'error')).toBe(true);
      const reloaded = f.store
        .application(f.id)
        .definition.documents[0]!.functions.find((fn) => fn.id === f.report.id)!;
      expect((location === 'root' ? reloaded : reloaded.details[0]!).filters).toEqual(
        owner.filters,
      );
      expect(() => f.store.applyApplication(f.id, 2, definition.documents[0]!.id)).toThrow(
        /filters|Filter/,
      );
      expect(f.store.application(f.id).activeRevision).toBe(1);
    },
  );
}
