import { e2eDataRoot } from './support/data-root';
import { recordSeedHeaders } from './support/record-seed';
import { test, expect, type Page } from '@playwright/test';
import {
  executionReplySchema,
  newFunction,
  retainedAggregateRemovalRequestSchema,
  retainedAggregateRemovalReplySchema,
} from '@xtea/model';
import {
  borrowedRemovalFixture,
  borrowedRemovalState,
} from '../fixtures/borrowed-aggregate-removal';
import { borrowedRemovalPresentation } from '../../apps/server/src/runtime-execution-presentation';
import { headerDetailFixture } from '../fixtures/header-detail';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import { focusOn, pressFocused, reloadSettled, typeKeys } from './support/settle';

async function setup(page: Page, disabled = false, rowAwareDelete = false) {
  const definition = headerDetailFixture('UX');
  const document = definition.documents[0]!;
  const fn = document.functions.find((fn) => fn.type === 'XF310')!;
  fn.buttons[0]!.number = '7';
  fn.buttons[0]!.position = 0;
  fn.scripts.push({
    id: 'initial-error',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `if(UX_PROJECT_TITLE.value==='before') UX_PROJECT_TITLE.setError('repair loaded header');`,
  });
  fn.scripts.push({
    id: 'header-calc',
    name: '',
    event: 'BU',
    phase: 'AS()',
    attributes: {},
    text: `if(UX_PROJECT_TITLE.getOldValue()!=='before' && UX_PROJECT_TITLE.getOldValue()!=='computed header') throw Error('header oldValue changed');
      if(UX_PROJECT_TITLE.value==='draft header' && !instance.getVariant('headerCalc')) {
        UX_PROJECT_TITLE.setValue('computed header'); UX_PROJECT_TITLE.setEnabled(false); instance.setVariant('headerCalc',1);
      }`,
  });
  fn.details[0]!.scripts.push({
    id: 'row-calc',
    name: '',
    event: 'BU',
    phase: 'AS()',
    attributes: {},
    text: `if(UX_TASK_SEQ.value===1 && UX_TASK_LABEL.value==='input row' && !instance.getVariant('rowCalc')) {
      if(UX_TASK_LABEL.getOldValue()!=='before row') throw Error('row oldValue changed');
      UX_TASK_LABEL.setValue('computed row'); UX_TASK_LABEL.setEnabled(false); instance.setVariant('rowCalc',1);
    }`,
  });
  fn.details[0]!.scripts.push({
    id: 'draft-preview',
    name: '',
    event: 'BC',
    phase: 'AR()',
    attributes: {},
    text: `if(!instance.getVariant('previewDefault')) {
      UX_TASK_LABEL.setValue('BC:'+UX_PROJECT_TITLE.value); instance.setVariant('previewDefault',true);
    }
    UX_TASK_COST.setValueList(UX_PROJECT_TITLE.value==='before'?['2.50']:['1.25']);`,
  });
  if (rowAwareDelete) {
    fn.buttons.push({ action: 'REMOVE_ROW', caption: '選択した行を削除', position: 4 });
    fn.scripts.push({
      id: 'row-aware-delete-veto',
      name: '',
      event: 'BD',
      phase: 'AS()',
      attributes: {},
      text: `var row=instance.getFieldObjectByID('UX_TASK','SEQ');
        if(row && row.getValue()===1) UX_PROJECT_TITLE.setError('cannot remove row one');
        if(row && row.getValue()===2 && UX_TASK_LABEL.getOldValue()!=='before second row')
          throw Error('header BD lost selected row oldValue');`,
    });
    fn.details[0]!.scripts.push({
      id: 'after-delete',
      name: '',
      event: 'AD',
      phase: '',
      attributes: {},
      text: `if(UX_TASK_SEQ.getValue()===1) throw Error('AD ran on vetoed row');`,
    });
  }
  const root = newFunction('UX_ROOT', document.tables[0]!, 'XF000');
  root.name = '共通入力の検証';
  root.scripts = [
    {
      id: 'call',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.parmMap.put('TENANT','2026'); instance.parmMap.put('CODE','A');
      ${disabled ? "instance.parmMap.put('DISABLED_BUTTON_LIST','7');" : ''}
      instance.callFunction('UX_BATCH');`,
    },
  ];
  document.functions.push(root);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'R20 review UI' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: 'UX' },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/UX_PROJECT_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'before' } },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/UX_TASK_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before row' },
        },
      })
    ).ok(),
  ).toBe(true);
  if (rowAwareDelete)
    expect(
      (
        await page.request.post(base + '/execute/UX_TASK_EDIT/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: { YEAR: '2026', OWNER: 'A', SEQ: '2', LABEL: 'before second row' },
          },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  return { base, projectId: project.id as string };
}
function raw(projectId: string) {
  // Nested-child waits intentionally deny competing HTTP runtime requests.
  // This separate connection only inspects committed business/audit/version data.
  const db = openDatabase(join(e2eDataRoot(), projectId, 'data.sqlite3'));
  try {
    return {
      header: db.prepare('SELECT * FROM ' + quote(physicalTable(db, 'UX', 'UX_PROJECT'))).all(),
      rows: db
        .prepare('SELECT * FROM ' + quote(physicalTable(db, 'UX', 'UX_TASK')) + ' ORDER BY SEQ')
        .all(),
      audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
    };
  } finally {
    db.close();
  }
}
async function open(page: Page, child: boolean) {
  if (child) {
    await page.getByRole('button', { name: /共通入力の検証.*UX_ROOT/ }).click();
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  } else {
    await page.getByRole('button', { name: /プロジェクトと作業を一括編集.*UX_BATCH/ }).click();
    await page.getByRole('button', { name: /2026 \/ A \/ before/ }).click();
  }
}

for (const child of [false, true]) {
  for (const width of [1280, 390]) {
    test(`R20 review ${child ? 'child' : 'ordinary'} ${width}px: initial error correction, draft-aware BC, continuous typing, calculated CHECK/restore/save`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const { base } = await setup(page);
      await open(page, child);
      const editor = child
        ? page.getByRole('dialog', { name: 'プロジェクトと作業を一括編集', exact: true })
        : page.locator('.aggregate-editor');
      await expect(editor).toBeVisible();
      await expect(editor.getByText('repair loaded header', { exact: true })).toBeVisible();
      await editor.getByLabel('プロジェクト名', { exact: true }).fill('draft header');
      const first = editor.getByRole('region', { name: '明細行 1', exact: true });
      await first.getByLabel('作業名', { exact: true }).fill('input row');
      await editor.getByRole('button', { name: '行を追加', exact: true }).click();
      const added = editor.getByRole('region', { name: '明細行 2', exact: true });
      const label = added.getByLabel('作業名', { exact: true });
      await expect(label).toHaveValue('BC:draft header');
      await added.getByLabel('作業番号', { exact: true }).fill('2');
      await label.fill('');
      await typeKeys(label, 'continuously typed text', { delay: 25 });
      await expect(label).toHaveValue('continuously typed text');
      await expect(label).toBeFocused();
      await added.getByLabel('費用', { exact: true }).selectOption('1.25');
      await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
      await expect(
        editor.getByRole('alert').filter({ hasText: 'まだ保存していません' }),
      ).toBeVisible();
      await expect(editor.getByText('repair loaded header', { exact: true })).toHaveCount(0);
      await expect(editor.getByLabel('プロジェクト名', { exact: true })).toHaveValue(
        'computed header',
      );
      await expect(first.getByLabel('作業名', { exact: true })).toHaveValue('computed row');
      await expect(first.getByLabel('作業名', { exact: true })).toBeDisabled();
      await expect(label).toHaveValue('continuously typed text');
      await reloadSettled(page);
      await expect(editor.getByLabel('プロジェクト名', { exact: true })).toHaveValue(
        'computed header',
      );
      await expect(first.getByLabel('作業名', { exact: true })).toHaveValue('computed row');
      await expect(label).toHaveValue('continuously typed text');
      await editor.getByRole('button', { name: 'まとめて保存', exact: true }).click();
      // Restored ordinary XF310 resumes its ordinary save/reopen owner; nested calls close.
      if (child) await expect(editor).toHaveCount(0);
      else
        await expect(
          page.getByRole('status').filter({ hasText: 'まとめて保存しました' }),
        ).toBeVisible();
      // SAVE/reopen can briefly be running before its next clean aggregate wait.
      let saved:
        | {
            header: { values: Record<string, unknown> };
            rows: { values: Record<string, unknown> }[];
          }
        | undefined;
      // Check the original Session first; a separate tab also observes the
      // committed SAVE rather than only the editor's local draft.
      const observe = async (tab?: string) => {
        await expect
          .poll(async () => {
            const response = await page.request.post(base + '/execute/UX_BATCH/aggregate', {
              ...(tab && { headers: { 'X-Xtea-Tab': tab } }),
              data: { TENANT: '2026', CODE: 'A' },
            });
            saved = await response.json();
            return response.status();
          })
          .toBe(200);
        if (!saved) throw Error('Missing saved aggregate');
        expect(saved.header.values['UX_PROJECT.TITLE']).toBe('computed header');
        expect(
          saved.rows.map((row: { values: Record<string, unknown> }) => row.values['UX_TASK.LABEL']),
        ).toEqual(['computed row', 'continuously typed text']);
      };
      const editorTab = await page.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'));
      expect(editorTab).toBeTruthy();
      if (!child && process.env.XTEA_S12_FORCE_HOST === '1') {
        // SAVE reopened a new retained editor; release its wait before asking
        // the same Session to perform the independent read.
        await expect(editor).toBeVisible();
        const closed = page.waitForResponse(
          (response) =>
            response.url().endsWith('/reply') && response.request().postDataJSON().cancel === true,
        );
        await editor.getByRole('button', { name: '画面を閉じる', exact: true }).click();
        expect((await (await closed).json()).status).toBe('completed');
      }
      await observe(editorTab!);
      await observe(randomUUID());
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      expect(errors).toEqual([]);
    });
  }
}

for (const child of [false, true]) {
  test(`RV-08 ${child ? 'child' : 'ordinary'}: row-aware header BD veto survives CHECK/save/reload; another row can be removed`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const { projectId } = await setup(page, false, true);
    const before = raw(projectId);
    await open(page, child);
    const editor = child
      ? page.getByRole('dialog', { name: 'プロジェクトと作業を一括編集', exact: true })
      : page.locator('.aggregate-editor');
    await editor.getByLabel('プロジェクト名', { exact: true }).fill('corrected header');
    const first = editor.getByRole('region', { name: '明細行 1', exact: true });
    const second = editor.getByRole('region', { name: '明細行 2', exact: true });
    await first.getByRole('button', { name: '行を削除', exact: true }).click();
    for (const action of ['入力を確認', 'まとめて保存']) {
      await editor.getByRole('button', { name: action, exact: true }).click();
      await expect(editor.getByRole('alert').first()).toContainText('cannot remove row one');
      await expect(first).toContainText('削除予定');
    }
    expect(raw(projectId)).toEqual(before);
    await reloadSettled(page);
    await expect(editor.getByLabel('プロジェクト名', { exact: true })).toHaveValue(
      'corrected header',
    );
    await expect(first).toContainText('削除予定');
    await first.getByRole('button', { name: '削除を取り消す', exact: true }).click();
    await focusOn(second.getByLabel('作業名', { exact: true }));
    await editor.getByRole('button', { name: '選択した行を削除（定義操作）', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: '明細行削除の確認', exact: true });
    await expect(confirmation).toContainText('確定前に入力確認・保存で削除ルールを検査します');
    expect(raw(projectId)).toEqual(before);
    await confirmation.getByRole('button', { name: '行を削除する', exact: true }).click();
    await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(
      editor.getByRole('alert').filter({ hasText: 'まだ保存していません' }),
    ).toBeVisible();
    await expect(editor.getByText('cannot remove row one', { exact: true })).toHaveCount(0);
    await editor.getByRole('button', { name: 'まとめて保存', exact: true }).click();
    if (child) await expect(editor).toHaveCount(0);
    else
      await expect(
        page.getByRole('status').filter({ hasText: 'まとめて保存しました' }),
      ).toBeVisible();
    const saved = raw(projectId);
    expect(saved.header[0]!.TITLE).toBe('corrected header');
    expect(saved.rows).toHaveLength(1);
    expect(saved.rows[0]!.SEQ).toBe(1);
    expect(errors).toEqual([]);
  });
}

for (const answer of ['closing No', 'Yes', 'No', 'Escape'] as const)
  test(`11a borrowed REMOVE_ROW: ${answer}`, async ({ page }) => {
    const closing = answer === 'closing No';
    const f = borrowedRemovalFixture(closing ? 'summary-no' : 'healthy');
    try {
      // The browser boots the ordinary app. Only the fixture's exact host turn
      // is relayed to the injected borrowed graph, never to a production switch.
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: 'U3 approval browser' } })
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
      const present = (state: Parameters<typeof borrowedRemovalPresentation>[0]) =>
        borrowedRemovalPresentation(state, f.document);
      await page.route(`**${base}/execute/${f.root.id}/start`, async (route) => {
        await route.fulfill({ json: present(await f.start()) });
      });
      let sent!: () => void;
      let release!: () => void;
      const submitted = new Promise<void>((resolve) => {
        sent = resolve;
      });
      const releaseOffer = new Promise<void>((resolve) => {
        release = resolve;
      });
      let approved: boolean | undefined;
      let removalInput: ReturnType<typeof retainedAggregateRemovalRequestSchema.parse> | undefined;
      let saveDraft: ReturnType<typeof executionReplySchema.parse>['aggregate'];
      const viaRow = answer === 'Yes' || answer === 'Escape';
      const selectedIndex = answer === 'Escape' ? 1 : 0;
      await page.route(`**${base}/execute/runs/${f.launchId}/reply`, async (route) => {
        const body: unknown = route.request().postDataJSON();
        const removal = retainedAggregateRemovalRequestSchema.safeParse(body);
        if (removal.success) {
          removalInput = removal.data;
          const outcome = await f.remove(removal.data);
          sent();
          await releaseOffer;
          await route.fulfill({
            json: present(borrowedRemovalState(f.launchId, f.root.id, outcome)),
          });
          return;
        }
        const reply = retainedAggregateRemovalReplySchema.safeParse(body);
        if (reply.success) {
          approved = reply.data.approve;
          const result = f.run.replyRemovalApproval(reply.data);
          const finished = result.then((outcome) =>
            borrowedRemovalState(f.launchId, f.root.id, outcome),
          );
          await route.fulfill({
            json: present(closing ? await finished : await Promise.race([f.editor, finished])),
          });
        } else {
          // Capture the real editor's SAVE packet without requesting generated DML.
          const save = executionReplySchema.parse(body);
          expect(save.action).toBe('save');
          saveDraft = save.aggregate;
          await route.fulfill({ json: present(await f.editor) });
        }
      });
      await page.goto('/#/projects/' + project.id + '/run');
      await page.getByRole('button', { name: /U3 private host.*U3_ROOT/ }).click();
      await page.getByRole('button', { name: '処理を開始', exact: true }).click();
      const editor = page.getByRole('dialog', {
        name: 'プロジェクトと作業を一括編集',
        exact: true,
      });
      const row = (index: number) =>
        editor.getByRole('region', { name: `明細行 ${index + 1}`, exact: true });
      const label = (index: number) => row(index).getByLabel('作業名', { exact: true });
      const definitionButton = editor.getByRole('button', {
        name: '選択した行を削除（定義操作）',
        exact: true,
      });
      if (!closing) {
        await label(0).fill('edited first');
        await label(1).fill('edited second');
      }
      await focusOn(label(selectedIndex));
      await expect(row(selectedIndex)).toHaveAttribute('aria-current', 'true');
      const approval = page.getByRole('dialog', { name: '明細行削除の確認', exact: true });
      await (
        viaRow
          ? row(selectedIndex).getByRole('button', { name: '行を削除', exact: true })
          : definitionButton
      ).click();
      await submitted;
      try {
        await expect(approval).toHaveCount(0);
        expect(removalInput?.rowIndex).toBe(selectedIndex);
        expect(removalInput?.source === undefined).toBe(viaRow);
        expect(f.phases).toEqual(['detail BD', 'detail BD AR', 'header BD AS']);
        expect(f.read()).toEqual(f.prefix());
        expect(f.workspace.receipts).toHaveLength(1);
      } finally {
        release();
      }
      await expect(approval).toContainText(`明細行 ${selectedIndex + 1}`);
      if (answer === 'Escape') await pressFocused(page, 'Escape');
      else
        await approval
          .getByRole('button', {
            name: answer === 'Yes' ? '行を削除する' : '削除しない',
            exact: true,
          })
          .click();
      await expect(approval).toHaveCount(0);
      expect(approved).toBe(answer === 'Yes');
      const bd = ['detail BD', 'detail BD AR', 'header BD AS'];
      if (closing) {
        expect(f.phases).toEqual(bd);
        expect(f.read()).toEqual(f.beforeReturn());
        expect(f.workspace.receipts.map(({ reason, auditRows }) => [reason, auditRows])).toEqual([
          ['explicit', 1],
          ['explicit', 3],
        ]);
      } else if (answer === 'Yes') {
        await expect(row(1)).toHaveCount(0);
        await expect(label(0)).toHaveValue('edited second');
        expect(f.phases).toEqual([...bd, 'CHECK header', 'CHECK detail 2:row 2', 'CHECK AS']);
        await editor.getByRole('button', { name: 'まとめて保存', exact: true }).click();
        await expect
          .poll(() => saveDraft?.rows)
          .toEqual([
            expect.objectContaining({
              key: { YEAR: '2026', OWNER: 'A', SEQ: '1' },
              operation: 'delete',
              values: expect.objectContaining({ LABEL: 'edited first' }),
            }),
            expect.objectContaining({
              key: { YEAR: '2026', OWNER: 'A', SEQ: '2' },
              operation: 'update',
              values: expect.objectContaining({ LABEL: 'edited second' }),
            }),
          ]);
        expect(f.read().rows).toEqual(f.prefix().rows);
      } else {
        await expect(label(0)).toHaveValue('edited first');
        await expect(label(1)).toHaveValue('edited second');
        await expect(row(selectedIndex)).toHaveAttribute('aria-current', 'true');
        await expect(definitionButton).toBeEnabled();
        expect(f.phases).toEqual(bd);
        expect(f.read()).toEqual(f.prefix());
      }
    } finally {
      await f.dispose();
    }
  });

test('R20 review: disabled numbered UPDATE cannot be submitted from the common-child editor', async ({
  page,
}) => {
  const { base } = await setup(page, true);
  await open(page, true);
  const editor = page.getByRole('dialog', { name: 'プロジェクトと作業を一括編集', exact: true });
  await editor.getByLabel('プロジェクト名', { exact: true }).fill('draft header');
  await expect(editor.getByRole('button', { name: 'まとめて保存', exact: true })).toBeDisabled();
  await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(editor.getByRole('alert').filter({ hasText: 'まだ保存していません' })).toBeVisible();
  await expect(editor.getByText('repair loaded header', { exact: true })).toHaveCount(0);
  await expect(editor.getByRole('button', { name: 'まとめて保存', exact: true })).toBeDisabled();
  await reloadSettled(page);
  await expect(editor.getByRole('button', { name: 'まとめて保存', exact: true })).toBeDisabled();
  page.once('dialog', (dialog) => dialog.accept());
  await editor.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const unchanged = await (
    await page.request.post(base + '/execute/UX_BATCH/aggregate', {
      data: { TENANT: '2026', CODE: 'A' },
    })
  ).json();
  expect(unchanged.header.values['UX_PROJECT.TITLE']).toBe('before');
});
