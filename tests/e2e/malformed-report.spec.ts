import { recordSeedHeaders } from './support/record-seed';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, test } from './support/runtime-test';
import { e2eDataRoot } from './support/data-root';
import { reloadSettled, settled } from './support/settle';
import { malformedReportFixture } from '../fixtures/malformed-report';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';

for (const kind of ['XF390-modern', 'XF390-legacy'] as const)
  for (const caller of ['record', 'input', 'checklist', 'option'] as const)
    test(`malformed ${kind}/${caller}: diagnostic stays visible without converting returned99 into an exception`, async ({
      page,
    }) => {
      const f = malformedReportFixture(kind, caller);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: 'Malformed report visibility' } })
      ).json();
      const base = '/api/projects/' + project.id;
      expect(
        (
          await page.request.put(base + '/application', {
            data: { revision: 0, definition: f.definition },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/application/apply', {
            data: { revision: 1, documentId: f.document.id },
          })
        ).ok(),
      ).toBe(true);
      for (const seed of f.seeds)
        expect(
          (
            await page.request.post(base + '/execute/' + seed.functionId + '/records', {
              headers: recordSeedHeaders(),
              data: { definitionRevision: 1, values: seed.values },
            })
          ).ok(),
        ).toBe(true);
      const observe = () => {
        const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'), {
          readOnly: true,
        });
        try {
          return {
            tables: f.document.tables.map((table) =>
              db
                .prepare(
                  'SELECT * FROM ' +
                    quote(physicalTable(db, f.document.id, table.id)) +
                    ' ORDER BY 1',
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
      const attributes = async () =>
        (await (await page.request.get(base + '/execute')).json()).session.attributes;
      const before = observe();
      const started = await page.request.post(base + '/execute/' + f.root.id + '/start', {
        data: { requestId: randomUUID(), definitionRevision: 1, parameters: f.parameters },
      });
      expect(started.ok()).toBe(true);
      const run = await started.json();
      const replyUrl = base + '/execute/runs/' + run.id + '/reply';
      await page.goto('/#/projects/' + project.id + '/run');
      if (caller === 'input') {
        const dialog = page.getByRole('dialog', { name: 'Malformed report input', exact: true });
        await expect(dialog).toBeVisible();
        await dialog.getByLabel('Code', { exact: true }).fill('accepted draft');
        const sent = page.waitForRequest(
          (request) => request.method() === 'POST' && request.url().endsWith(replyUrl),
        );
        const replied = page.waitForResponse((response) => response.url().endsWith(replyUrl));
        await dialog.getByRole('button', { name: 'Codeを検索して選択', exact: true }).click();
        const input = (await sent).postDataJSON(),
          state = await (await replied).json();
        await settled(page);
        expect(state.status, state.error).toBe('waiting');
        expect(state.pending.dialog.message).toContain(f.diagnostic);
        expect(await (await page.request.post(replyUrl, { data: input })).json()).toEqual(state);
        await expect(dialog.getByLabel('Code', { exact: true })).toHaveValue('accepted draft');
        await expect(dialog.locator('.input-dialog-message')).toContainText('Caller message');
        await expect(dialog.locator('.input-dialog-message')).toContainText(f.diagnostic);
        expect(await attributes()).toEqual({ keep: 'kept' });
        await reloadSettled(page);
        await expect(dialog.locator('.input-dialog-message')).toContainText(f.diagnostic);
        await expect(dialog.getByLabel('Code', { exact: true })).toHaveValue('accepted draft');
        await dialog.getByRole('button', { name: '確定', exact: true }).click();
      } else {
        const dialog = page.getByRole('dialog', {
          name: caller === 'record' ? f.owner.name : 'After malformed report',
          exact: true,
        });
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText(f.diagnostic);
        const kept = observe();
        await reloadSettled(page);
        await expect(dialog).toContainText(f.diagnostic);
        expect(observe()).toEqual(kept);
        if (caller === 'record') {
          expect(await attributes()).toEqual({ keep: 'kept' });
          await dialog.getByRole('button', { name: 'Close record', exact: true }).click();
          const after = page.getByRole('dialog', { name: 'After malformed report', exact: true });
          await expect(after).toBeVisible();
          await expect(after).not.toContainText(f.diagnostic);
          await after.getByRole('button', { name: 'Continue', exact: true }).click();
        } else {
          expect(await attributes()).toEqual({ keep: 'kept', before: 'discard', after: 'kept' });
          await dialog
            .getByRole('button', {
              name: caller === 'checklist' ? '選択を確定' : 'Continue',
              exact: true,
            })
            .click();
        }
      }
      const followup = page.getByRole('dialog', { name: 'Clean followup', exact: true });
      await expect(followup).toBeVisible();
      await expect(followup).not.toContainText(f.diagnostic);
      await reloadSettled(page);
      await expect(followup).not.toContainText(f.diagnostic);
      const finished = page.waitForResponse((response) => response.url().endsWith(replyUrl));
      await followup
        .getByRole('button', { name: caller === 'input' ? '確定' : 'Continue', exact: true })
        .click();
      const done = await (await finished).json();
      await settled(page);
      expect(done.status, done.error).toBe('completed');
      expect(done.result.RETURN_CODE).toBe(caller === 'input' ? '00' : '99');
      expect(done.result).not.toHaveProperty('RETURN_MESSAGE');
      expect(done.commits).toBe(2);
      expect(done.outputs ?? []).toEqual([]);
      const after = observe(),
        notes = f.document.tables.findIndex((table) => table.id === f.lookup.id);
      expect(after.tables[notes]).toEqual([
        { CODE: 'AFTER', LABEL: 'AFTER', UPDCOUNTER: 0 },
        { CODE: 'KEEP', LABEL: 'KEEP', UPDCOUNTER: 0 },
        ...before.tables[notes]!,
      ]);
      expect(after.tables.filter((_, index) => index !== notes)).toEqual(
        before.tables.filter((_, index) => index !== notes),
      );
      expect(after.history.slice(0, before.history.length)).toEqual(before.history);
      expect(after.versions.slice(0, before.versions.length)).toEqual(before.versions);
      expect(after.history.length).toBe(before.history.length + 2);
      expect(after.versions.length).toBe(before.versions.length + 2);
      expect(await attributes()).toEqual({ keep: 'kept', before: 'discard', after: 'kept' });
      await expect(page.getByRole('log')).toContainText(f.diagnostic);
      await expect(page.getByRole('link', { name: 'PDFをダウンロード', exact: true })).toHaveCount(
        0,
      );
      expect(errors).toEqual([]);
    });
