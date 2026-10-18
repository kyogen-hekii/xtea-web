import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { reportComponentBoundariesFixture } from '../../../tests/fixtures/report-component-boundaries';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';

for (const boundary of ['primary', 'reference', 'exponent'] as const)
  test(`RV-S03-${boundary === 'exponent' ? '06/07/08' : '05'}: ${boundary} internal strings reach SQL/PDF without replacing raw DB text`, async () => {
    const prefix = 'RenamedBoundary' + boundary;
    const f = reportComponentBoundariesFixture(prefix, { [boundary]: true });
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-component-boundary-')));
    const id = store.create({ name: prefix }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    for (const fn of [f.root, f.report]) {
      let state = await store.startExecution(id, fn.id, {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: f.parameters,
      });
      if (boundary === 'exponent') {
        expect(state.status, state.error).toBe('waiting');
        state = await store.replyExecution(id, state.id, {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          choice: 0,
        });
      }
      expect(state.status, state.error).toBe('completed');
      expect(String(state.result!.EVENTS)).toContain('AR(party)');
      const pdf = await inspectPdf(
        store.executionOutput(id, state.id, state.outputs![0]!.id).bytes,
      );
      expect(pdf.text).toContain(`KEY=${f.key} LINK=${f.target} / Reference party`);
      if (boundary === 'exponent') {
        expect(pdf.text).toContain('DIAL=1000.0 ZIP=100-0.00');
        expect(pdf.text).toContain('NUMBER=0.0000001 / 0.0-0000 SUFFIX=1000.0 / 100-0.00');
      }
      const row = store.applicationList(id, prefix + '_List', {}).records[0]!;
      expect(row.values[f.table.id + '.KEY']).toBe(f.key);
      expect(row.values[f.table.id + '.LOOKUP']).toBe(f.link);
      if (boundary === 'exponent') {
        expect(row.values[f.table.id + '.DIAL']).toBe('1E3');
        expect(row.values[f.table.id + '.ZIP']).toBe('1E3');
      }
      const target = store.applicationList(id, prefix + '_PartyList', {}).records[0]!;
      expect(target.values[f.lookup.id + '.CODE']).toBe(f.target);
    }
  });
