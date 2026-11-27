import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { expect, test } from './support/runtime-test';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { reportTransactionFixture, transactionReportKinds } from '../fixtures/report-transactions';
import { reportRule } from '../fixtures/report-pdf';
import { nativeOwnerTerminalFixture } from '../fixtures/native-owner-terminal';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import { reloadSettled, settled } from './support/settle';

for (const kind of transactionReportKinds)
  for (const mode of ['child-checkpoint-close', 'missing-01', 'handled-99'] as const)
    test(`${kind} ${mode}: browser restore/cancel retains committed SQL and executed Session memory`, async ({
      page,
      browser,
    }) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      // A native authored Map99 only skips the report checkpoint; the old
      // Web caller wrapper discards its child-local SQL (OFF compatibility).
      const keepsReportTail = mode === 'handled-99' && process.env.XTEA_S12_FORCE_HOST === '1';
      const f = reportTransactionFixture(
        mode === 'child-checkpoint-close'
          ? 'BrowserReportTx'
          : mode === 'missing-01'
            ? 'BrowserMissingTx'
            : 'BrowserHandled99',
        mode === 'missing-01',
        kind,
      );
      if (mode === 'child-checkpoint-close') {
        f.root.scripts[0]!.text = `${f.pending}instance.parmMap.put('TENANT','2026');instance.parmMap.put('CODE','A');instance.callFunction('${f.parent.id}');if(instance.returnMap.get('RETURN_CODE')!=='20')throw Error('expected XF310 late BU close code 20');${f.note('LATER')}session.setAttribute('pending','discard');${f.wait('Parent after report')}`;
        f.parent.scripts.push(
          reportRule(
            'report',
            'BU',
            'AR()',
            `if(${f.prefix}Parent_PROJECT_TITLE.value!=='before'){instance.parmMap.put('MODE',${f.prefix}Parent_PROJECT_TITLE.value);${f.call}if(instance.returnMap.get('RETURN_CODE')==='99')throw Error('report failed after child checkpoint');}`, // The report returns 99; the enclosing XF310 rule explicitly throws.
          ),
        );
        f.table.scripts = [
          reportRule(
            'child',
            'AR',
            'AR()',
            `if(instance.parmMap.get('MODE')==='fail'){
      ${f.note('REPORT')}session.setAttribute('report','kept');instance.parmMap.remove('CODE');instance.callFunction('${f.prefix}_PartyEdit');
      ${f.note('AFTER_CHILD')}session.setAttribute('pending','discard');${f.wait('Report after child')}throw Error('report failed after child checkpoint');
    }`,
          ),
        ];
      } else if (mode === 'handled-99') {
        // Session.java:4289–4298: actual live getters must retain executed effects,
        // independently of the separate HTTP view's published checkpoint.
        const assertLiveMemory = `if(session.getAttribute('parent')!=='pending' || session.getAttribute('beforeReport')!=='retained' || session.getAttribute('reportOnly')!=='discard' || session.getAttribute('report')!=='kept')throw Error('live Session memory lost across handled99');`;
        f.root.scripts[0]!.text = `${f.pending}instance.parmMap.put('TENANT','2026');instance.parmMap.put('CODE','A');instance.callFunction('${f.parent.id}');${f.note('LATER')}session.setAttribute('pending','discard');${f.wait('Parent after report')}`;
        f.parent.scripts.push(
          reportRule(
            'handle99',
            'BU',
            'AR()',
            `if(${f.prefix}Parent_PROJECT_TITLE.value==='handled'){
        ${f.note('PARENT_BEFORE')}session.setAttribute('beforeReport','retained');${f.call}
        if(instance.returnMap.get('RETURN_CODE')!=='99')throw Error('expected report 99');
        ${keepsReportTail ? `var pending=instance.createTableOperator('Select','${f.lookup.id}');pending.addKeyValue('CODE','REPORT_ONLY');if(!pending.next())throw Error('report tail was discarded');` : ''}
        instance.returnMap.put('RETURN_CODE','00');session.setAttribute('report','kept');${assertLiveMemory}${f.wait('Handled report 99')}${assertLiveMemory}
      }`,
          ),
        );
        f.table.scripts = [
          reportRule(
            'normal99',
            'AR',
            'AR()',
            `${f.note('REPORT_ONLY')}session.setAttribute('reportOnly','discard');instance.returnMap.put('RETURN_CODE','99');`,
          ),
        ];
      } else {
        f.root.scripts[0]!.text = `${f.pending}instance.parmMap.put('TENANT','2026');instance.parmMap.put('KEY','missing');instance.callFunction('${f.report.id}');if(instance.returnMap.get('RETURN_CODE')!=='01')throw Error('expected report 01');${f.note('LATER')}session.setAttribute('pending','discard');${f.wait('Parent after report')}`;
        f.table.scripts = [
          reportRule('br', 'BR', '', `${f.note('BR')}session.setAttribute('report','kept');`),
        ];
      }
      // XF390 exercises the actual output-row owner, not only its header reader.
      if (f.detailTable && mode !== 'missing-01') {
        f.detailTable.scripts = f.table.scripts;
        f.table.scripts = [];
      }
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: f.prefix } })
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
      for (const [fn, values] of [
        [f.prefix + '_Edit', { TENANT: '2026', KEY: 'one', TITLE: 'before' }],
        [f.prefix + 'Parent_PROJECT_EDIT', { TENANT: '2026', CODE: 'A', TITLE: 'before' }],
        [f.prefix + 'Parent_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' }],
      ] as const)
        expect(
          (
            await page.request.post(base + '/execute/' + fn + '/records', {
              headers: recordSeedHeaders(),
              data: { definitionRevision: 1, values },
            })
          ).ok(),
        ).toBe(true);
      if (f.detailTable)
        expect(
          (
            await page.request.post(base + '/execute/' + f.prefix + '_OutputEdit/records', {
              headers: recordSeedHeaders(),
              data: {
                definitionRevision: 1,
                values: { ORG: '2026', OWNER: 'one', SEQ: '1', TEXT: 'output before' },
              },
            })
          ).ok(),
        ).toBe(true);
      const observe = () => {
        const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'), {
          readOnly: true,
        });
        try {
          return {
            tables: f.document.tables.map((t) =>
              db
                .prepare(
                  'SELECT * FROM ' +
                    quote(physicalTable(db, f.document.id, t.id)) +
                    ' ORDER BY 1,2',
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
      await page.goto('/#/projects/' + project.id + '/run');
      const started = page.waitForResponse((response) => response.url().endsWith('/start'));
      await page.getByRole('button', { name: '処理を開始', exact: true }).click();
      const run = await (await started).json();
      if (mode === 'child-checkpoint-close') {
        const editor = page.getByRole('dialog', { name: f.parent.name, exact: true });
        await editor.getByLabel('プロジェクト名', { exact: true }).fill('fail');
        await editor.getByRole('button', { name: 'まとめて保存', exact: true }).click();
        await settled(page);
        const form = page
          .getByRole('dialog')
          .filter({ has: page.getByLabel('Code', { exact: true }) });
        await expect(form).toBeVisible();
        expect(observe()).toEqual(before);
        await reloadSettled(page);
        await form.getByLabel('Code', { exact: true }).fill('CHILD');
        await form.getByLabel('Label', { exact: true }).fill('saved child');
        await form.getByRole('button', { name: '保存する', exact: true }).click();
        await settled(page);
        const wait = page.getByRole('dialog', { name: 'Report after child', exact: true });
        await expect(wait).toBeVisible();
        const childCheckpoint = observe();
        expect(childCheckpoint.tables[1]).toMatchObject([
          { CODE: 'CHILD' },
          { CODE: 'PARENT' },
          { CODE: 'REPORT' },
        ]);
        expect(childCheckpoint.history.length).toBe(before.history.length + 3);
        expect(childCheckpoint.versions.length).toBe(before.versions.length + 3);
        expect(await attributes()).toMatchObject({ parent: 'pending', report: 'kept' });
        expect((await attributes()).pending).toBeUndefined();
        await reloadSettled(page);
        await wait.getByRole('button', { name: 'Continue', exact: true }).click();
        // Finding 51: the BU handler rolls back and closes, then UPDATE's
        // tail stamps 20. The caller resumes without a saved aggregate or retry.
        await expect(
          page.getByRole('dialog', { name: 'Parent after report', exact: true }),
        ).toBeVisible();
        await expect(editor).toHaveCount(0);
        expect(observe()).toEqual(childCheckpoint);
        await reloadSettled(page);
        await expect(editor).toHaveCount(0);
        expect(observe()).toEqual(childCheckpoint);
      }
      if (mode === 'handled-99') {
        const editor = page.getByRole('dialog', { name: f.parent.name, exact: true });
        await editor.getByLabel('プロジェクト名', { exact: true }).fill('handled');
        await editor.getByRole('button', { name: 'まとめて保存', exact: true }).click();
        await settled(page);
        const handled = page.getByRole('dialog', { name: 'Handled report 99', exact: true });
        await expect(handled).toBeVisible();
        expect(observe()).toEqual(before);
        // No commit has occurred. GET /execute is a published-state observer,
        // not the live Session above (index.ts:1582–1597). Reload must not publish it.
        expect(await attributes()).toEqual({});
        await reloadSettled(page);
        expect(await attributes()).toEqual({});
        expect(observe()).toEqual(before);
        await handled.getByRole('button', { name: 'Continue', exact: true }).click();
      }
      const parent = page.getByRole('dialog', { name: 'Parent after report', exact: true });
      await expect(parent).toBeVisible();
      const checkpoint = observe();
      expect(checkpoint.tables[1]).toMatchObject(
        mode === 'child-checkpoint-close'
          ? [{ CODE: 'CHILD' }, { CODE: 'PARENT' }, { CODE: 'REPORT' }]
          : mode === 'missing-01'
            ? [{ CODE: 'BR' }, { CODE: 'PARENT' }]
            : [
                { CODE: 'PARENT' },
                { CODE: 'PARENT_BEFORE' },
                ...(keepsReportTail
                  ? [{ CODE: 'REPORT_ONLY', LABEL: 'REPORT_ONLY', UPDCOUNTER: 0 }]
                  : []),
              ],
      );
      expect(checkpoint.history.length).toBe(
        before.history.length +
          (mode === 'child-checkpoint-close' ? 3 : mode === 'handled-99' ? 4 : 2) +
          Number(keepsReportTail),
      );
      expect(checkpoint.versions.length).toBe(
        before.versions.length +
          (mode === 'child-checkpoint-close' ? 3 : 2) +
          Number(keepsReportTail),
      );
      expect((await attributes()).pending).toBeUndefined();
      expect((await attributes()).reportOnly).toBe(mode === 'handled-99' ? 'discard' : undefined);
      if (mode === 'handled-99') {
        if (keepsReportTail) {
          const writes = checkpoint.history.slice(before.history.length);
          expect(writes.filter((entry) => entry.function_id === f.report.id)).toMatchObject([
            {
              operation: 'operator-insert',
              after_json: expect.stringContaining('"CODE":"REPORT_ONLY"'),
            },
          ]);
          expect(
            checkpoint.versions.filter((entry) => entry.record_key === '["REPORT_ONLY"]'),
          ).toMatchObject([{ table_id: f.lookup.id, token: expect.any(String) }]);
        }
        expect(checkpoint.tables[2]![0]!.TITLE).toBe('handled');
        expect(await attributes()).toMatchObject({ beforeReport: 'retained' });
      }
      await expect(page.getByRole('link', { name: 'PDFをダウンロード', exact: true })).toHaveCount(
        0,
      );
      const foreign = await browser.newContext();
      try {
        expect(
          (
            await foreign.request.get(new URL(base + '/execute/runs/' + run.id, page.url()).href)
          ).ok(),
        ).toBe(false);
      } finally {
        await foreign.close();
      }
      await reloadSettled(page);
      await parent.getByRole('button', { name: 'キャンセル', exact: true }).click();
      await expect(parent).toHaveCount(0);
      expect(observe()).toEqual(checkpoint);
      // JDBC rollback/cancel never rewinds the executed Session attributeMap
      // (Session.java:3297–3328,4289–4298), including the formerly unpublished parent.
      expect(await attributes()).toEqual({
        parent: 'pending',
        report: 'kept',
        pending: 'discard',
        ...(mode === 'handled-99' ? { beforeReport: 'retained', reportOnly: 'discard' } : {}),
      });
      expect(errors).toEqual([]);
    });

for (const kind of transactionReportKinds)
  for (const ending of ['missingCode', 'ordinary'] as const)
    test(`RV08 ${kind}/${ending}: native record CALL keeps terminal origin and earlier checkpoint across replay/reload`, async ({
      page,
    }) => {
      const f = nativeOwnerTerminalFixture(kind, 'instance', ending);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: 'RV08 native owner' } })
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
            tables: f.document.tables.map((t) =>
              db
                .prepare(
                  'SELECT * FROM ' + quote(physicalTable(db, f.document.id, t.id)) + ' ORDER BY 1',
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
      const start = await page.request.post(base + '/execute/' + f.root.id + '/start', {
        data: { requestId: randomUUID(), definitionRevision: 1, parameters: f.parameters },
      });
      expect(start.ok()).toBe(true);
      const run = await start.json();
      expect(run.pending?.dialog.kind, run.error).toBe('record');
      expect(run.commits).toBe(1);
      const kept = observe(),
        notesIndex = f.document.tables.findIndex((t) => t.id === f.lookup.id);
      expect(kept.tables[notesIndex]).toEqual([
        { CODE: 'KEEP', LABEL: 'KEEP', UPDCOUNTER: 0 },
        ...before.tables[notesIndex]!,
      ]);
      expect(kept.tables.filter((_, index) => index !== notesIndex)).toEqual(
        before.tables.filter((_, index) => index !== notesIndex),
      );
      expect(kept.history.slice(0, before.history.length)).toEqual(before.history);
      expect(kept.versions.slice(0, before.versions.length)).toEqual(before.versions);
      expect(kept.history.length).toBe(before.history.length + 1);
      expect(kept.versions.length).toBe(before.versions.length + 1);
      expect(await attributes()).toEqual({ keep: 'kept' });
      await page.goto('/#/projects/' + project.id + '/run');
      const owner = page.getByRole('dialog', { name: f.owner.name, exact: true });
      await expect(owner).toBeVisible();
      await reloadSettled(page);
      const replyUrl = base + '/execute/runs/' + run.id + '/reply';
      const posted = page.waitForRequest(
        (request) => request.method() === 'POST' && request.url().endsWith(replyUrl),
      );
      const replied = page.waitForResponse((response) => response.url().endsWith(replyUrl));
      await owner.getByRole('button', { name: 'Run nested report', exact: true }).click();
      const input = (await posted).postDataJSON();
      let state = await (await replied).json();
      await settled(page);
      const replay = await page.request.post(replyUrl, { data: input });
      expect(replay.ok()).toBe(true);
      expect(await replay.json()).toEqual(state);
      if (ending === 'ordinary') {
        await expect(owner).toBeVisible();
        expect(state.status, state.error).toBe('waiting');
        expect(observe()).toEqual(kept);
        expect(await attributes()).toEqual({ keep: 'kept' });
        await reloadSettled(page);
        const closed = page.waitForResponse((response) => response.url().endsWith(replyUrl));
        await owner.getByRole('button', { name: 'Close owner', exact: true }).click();
        state = await (await closed).json();
        await settled(page);
        expect(state.status, state.error).toBe('completed');
        expect(state.result).toMatchObject({ RETURN_CODE: '99', AFTER_RAN: true });
        expect(state.commits).toBe(2);
        const after = observe();
        expect(after.tables[notesIndex]).toEqual([
          { CODE: 'AFTER', LABEL: 'AFTER', UPDCOUNTER: 0 },
          ...kept.tables[notesIndex]!,
        ]);
        expect(after.tables.filter((_, index) => index !== notesIndex)).toEqual(
          kept.tables.filter((_, index) => index !== notesIndex),
        );
        expect(after.history.slice(0, kept.history.length)).toEqual(kept.history);
        expect(after.versions.slice(0, kept.versions.length)).toEqual(kept.versions);
        expect(after.history.length).toBe(kept.history.length + 1);
        expect(after.versions.length).toBe(kept.versions.length + 1);
        // Native exception→99 rolls back SQL only; both pending markers ran.
        expect(await attributes()).toEqual({
          keep: 'kept',
          rootPending: 'discard',
          reportPending: 'discard',
          after: 'kept',
        });
      } else {
        expect(state.status, state.error).toBe('failed');
        expect(state.error).toContain('RETURN_CODE must be a non-null scalar');
        expect(state.result).toBeUndefined();
        expect(state.pending).toBeUndefined();
        expect(state.commits).toBe(1);
        expect(observe()).toEqual(kept);
        // Trusted refusal suppresses AFTER/commit/output, not already-run memory effects.
        expect(await attributes()).toEqual({
          keep: 'kept',
          rootPending: 'discard',
          reportPending: 'discard',
        });
      }
      expect(state.outputs ?? []).toEqual([]);
      await expect(owner).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'PDFをダウンロード', exact: true })).toHaveCount(
        0,
      );
      const final = observe(),
        session = await attributes();
      await reloadSettled(page);
      expect(observe()).toEqual(final);
      expect(await attributes()).toEqual(session);
      expect(await (await page.request.get(base + '/execute/runs/' + run.id)).json()).toEqual(
        state,
      );
      expect(errors).toEqual([]);
    });
