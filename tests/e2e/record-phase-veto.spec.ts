import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { expect, test } from './support/runtime-test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { recordPhaseVetoFixture } from '../fixtures/record-phase-veto';
import { openDatabase } from '../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import { reloadSettled } from './support/settle';

for (const operation of ['create', 'update', 'delete'] as const)
  for (const samePhase of [false, true])
    test(`RV01 XF200 browser ${operation}/${samePhase ? 'same-phase' : 'cross-phase'}: input wait/reload/replay, CHECK, veto rollback and retry`, async ({
      page,
    }) => {
      const f = recordPhaseVetoFixture(operation, 'BR(zed)', samePhase, true);
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: 'XF200 phase veto' } })
      ).json();
      const base = '/api/projects/' + project.id;
      const seed = structuredClone(f.definition);
      for (const table of seed.documents[0]!.tables) table.scripts = [];
      for (const fn of seed.documents[0]!.functions) fn.scripts = [];
      expect(
        (
          await page.request.put(base + '/application', { data: { revision: 0, definition: seed } })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/application/apply', {
            data: { revision: 1, documentId: f.document.id },
          })
        ).ok(),
      ).toBe(true);
      for (const code of ['P', 'Q'])
        expect(
          (
            await page.request.post(base + '/execute/' + f.lookupEdit.id + '/records', {
              headers: recordSeedHeaders(),
              data: { definitionRevision: 1, values: { CODE: code, LABEL: code } },
            })
          ).ok(),
        ).toBe(true);
      expect(
        (
          await page.request.post(base + '/execute/' + f.form.id + '/records', {
            headers: recordSeedHeaders(),
            data: {
              definitionRevision: 1,
              values: {
                ID: 'A',
                TITLE: operation === 'delete' ? 'reject' : 'before',
                LOOKUP: 'P',
                NEXT: 'Q',
              },
            },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.put(base + '/application', {
            data: { revision: 1, definition: f.definition },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/application/apply', {
            data: { revision: 2, documentId: f.document.id },
          })
        ).ok(),
      ).toBe(true);
      const raw = () => {
        const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
        try {
          return {
            tables: f.document.tables.map((table) =>
              db
                .prepare(
                  'SELECT * FROM ' +
                    quote(physicalTable(db, f.document.id, table.id)) +
                    ' ORDER BY rowid',
                )
                .all(),
            ),
            audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
            versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
          };
        } finally {
          db.close();
        }
      };
      const baseline = raw();
      const started = await page.request.post(base + '/execute/' + f.form.id + '/start', {
        data: {
          requestId: randomUUID(),
          definitionRevision: 2,
          parameters:
            operation === 'create'
              ? { LOOKUP: 'P', NEXT: 'Q' }
              : { ID: 'A', ...(operation === 'update' ? { INSTANCE_MODE: 'EDIT' } : {}) },
        },
      });
      let state = await started.json();
      expect(state.status, state.error).toBe('waiting');
      await page.goto('/#/projects/' + project.id + '/run');
      if (operation !== 'delete') {
        await page.getByLabel('件名', { exact: true }).fill('reject');
        if (operation === 'create') await page.getByLabel('番号', { exact: true }).fill('B');
      }
      const click = async (caption: string, dialogTitle?: string) => {
        const response = page.waitForResponse(
          (r) => /\/runs\/[^/]+\/reply$/.test(r.url()) && r.request().method() === 'POST',
        );
        const scope = dialogTitle
          ? page.getByRole('dialog', { name: dialogTitle, exact: true })
          : page;
        await scope.getByRole('button', { name: caption, exact: true }).click();
        state = await (await response).json();
      };
      const resume = async () => {
        expect(state.pending?.dialog.title).toBe('Veto continuation');
        expect(raw()).toEqual(baseline);
        const previous = state;
        await reloadSettled(page);
        await expect(
          page.getByRole('dialog', { name: 'Veto continuation', exact: true }),
        ).toBeVisible();
        await click('Continue', 'Veto continuation');
        expect(
          await (
            await page.request.post(base + '/execute/runs/' + previous.id + '/reply', {
              data: { stepId: previous.pending.stepId, values: {}, cancel: false, choice: 0 },
            })
          ).json(),
        ).toEqual(state);
      };
      for (const caption of operation === 'delete' ? ['削除'] : ['入力を確認', '保存する']) {
        await click(caption);
        await resume();
        if (samePhase && caption !== '入力を確認') break;
        expect(state.pending?.dialog.kind).toBe('record');
        expect(state.pending.dialog.message).toContain(
          samePhase ? 'まだ保存していません' : 'phase veto',
        );
        expect(state.pending.dialog.values[f.table.id + '.TRACE']).toBe(f.expectedTrace(true));
        expect(raw()).toEqual(baseline);
        await reloadSettled(page);
        if (!samePhase)
          await expect(
            page.locator('.notice[role="alert"]').filter({ hasText: 'phase veto' }),
          ).toBeVisible();
      }
      if (!samePhase) {
        if (operation !== 'delete') {
          await page.getByLabel('件名', { exact: true }).fill('corrected');
          await click('入力を確認');
          expect(state.pending.dialog.message).toContain('まだ保存していません');
          expect(raw()).toEqual(baseline);
        }
        await click(operation === 'delete' ? '削除' : '保存する');
      }
      if (state.pending?.dialog.title === '削除の確認') await click('削除する', '削除の確認');
      if (state.pending?.dialog.title === '続けて登録') await click('終了する', '続けて登録');
      expect(state.status, state.error).toBe('completed');
      expect(state.result.AFTER_COUNT).toBe(1);
      expect(state.result.TRACE).toBe(f.expectedTrace(samePhase, true));
      expect(
        raw()
          .tables[1]!.map((row) => row.ID)
          .sort(),
      ).toEqual(['AFTER', 'BEFORE']);
      expect(raw().tables[0]!.length).toBe(
        operation === 'create' ? 2 : operation === 'delete' ? 0 : 1,
      );
    });
