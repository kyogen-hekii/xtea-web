import { recordSeedHeaders } from './support/record-seed';
import {
  test,
  expect,
  type APIResponse,
  type Page,
  type Response,
  type Route,
} from './support/runtime-test';
import { rowAdditionFixture } from '../fixtures/detail-row-add';
import { focusOn, pressFocused, reloadSettled, settled } from './support/settle';
import { test as workspaceTest } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { newField } from '@xtea/model';
import { timerOwner, timerServer } from './support/timer-server';
import { loginOwner } from './support/owner-auth';

workspaceTest(
  'W1f detached aggregate add restores the committed child and replays parent finish',
  async ({ page }) => {
    const server = await timerServer({ workspaceRoots: true });
    try {
      const credentials = timerOwner(server.origin)!;
      await page.context().clearCookies();
      await loginOwner(page.request, server.origin, credentials.id, credentials.password);
      const headers = { Origin: server.origin, 'x-xtea-tab': randomUUID() };
      const f = rowAdditionFixture('W1FBrowser');
      f.child.scripts[0]!.text = `
      const op=instance.createTableOperator('Update','${f.header.id}');
      op.addKeyValue('YEAR',2026);op.addKeyValue('ACCOUNT','B');op.setValueOf('TITLE','child prefix');
      if(op.execute()!==1)throw Error('expected child write');
      instance.commit();
      ${f.child.scripts[0]!.text}`;
      const created = await page.request.post(server.origin + '/api/projects', {
        headers,
        data: { name: 'Workspace addition' },
      });
      expect(created.ok(), await created.text()).toBe(true);
      const base = `${server.origin}/api/projects/${(await created.json()).project.id}`;
      expect(
        (
          await page.request.put(base + '/application', {
            headers,
            data: { revision: 0, definition: f.definition },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/application/apply', {
            headers,
            data: { revision: 1, documentId: f.document.id },
          })
        ).ok(),
      ).toBe(true);
      for (const ACCOUNT of ['A', 'B']) {
        const seed = await page.request.post(base + '/execute/' + f.header.id + '_CRUD/records', {
          headers: { ...headers, 'x-xtea-record-attempt': randomUUID() },
          data: { definitionRevision: 1, values: { YEAR: '2026', ACCOUNT, TITLE: 'seed' } },
        });
        expect(seed.status(), await seed.text()).toBe(201);
      }
      const path = base + '/execute/' + f.edit.id + '/aggregate';
      const open = () => page.request.post(path, { headers, data: f.key });
      const first = await open();
      expect(first.ok(), await first.text()).toBe(true);
      const { revision, frameId } = await first.json();
      const add = (data: object, attempt = randomUUID()) =>
        page.request.post(path + '/add', {
          headers: {
            ...headers,
            'x-xtea-aggregate-owner': frameId,
            'x-xtea-aggregate-attempt': attempt,
          },
          data: { key: f.key, revision, ...data },
        });
      const detached = await add({ action: 'call', button: 0, draft: { header: {}, rows: [] } });
      expect(detached.status()).toBe(200);
      await detached.dispose();
      const restored = (await (await open()).json()).rowAddition;
      expect(restored.child).toMatchObject({
        id: expect.any(String),
        commits: 1,
        status: 'completed',
      });
      const attempt = randomUUID();
      const finish = { action: 'finish', executionId: restored.child.id };
      const done = await add(finish, attempt);
      expect(done.ok(), await done.text()).toBe(true);
      const result = await done.json();
      expect(result.added).toHaveLength(2);
      expect(await (await add(finish, attempt)).json()).toEqual(result);
    } finally {
      await page.context().close();
      await server.close();
    }
  },
);

async function setup(
  page: Page,
  alternate = false,
  waiting = false,
  childScript?: string,
  configure?: (model: ReturnType<typeof rowAdditionFixture>) => void,
) {
  const model = rowAdditionFixture(alternate ? 'DELIVERY' : 'PURCHASE', alternate);
  configure?.(model);
  if (childScript) model.child.scripts[0]!.text = childScript;
  if (waiting)
    model.child.scripts[0]!.text = `const dialog=session.getOptionDialog(); dialog.addOption('行を受け取る'); if(dialog.request('外部追加の確認')!==0) { instance.returnMap.put('RETURN_CODE','01'); } else { ${model.child.scripts[0]!.text} }`;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: model.document.name } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: model.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: model.document.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + model.header.id + '_CRUD/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { ...model.key, TITLE: '元の見出し' } },
      })
    ).ok(),
  ).toBe(true);
  await page.request.post(base + '/execute/' + model.dictionary.id + '_CRUD/records', {
    headers: recordSeedHeaders(),
    data: { definitionRevision: 1, values: { STATE: 'Y', DESCRIPTION: '使用可能' } },
  });
  // Real XF200 writes share one Session checkpoint, so they stay sequential.
  for (const values of model.candidates) {
    const seeded = await page.request.post(base + '/execute/' + model.source.id + '_CRUD/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values },
    });
    expect(seeded.ok(), await seeded.text()).toBe(true);
  }
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /元の見出し/ }).click();
  await expect(page.getByLabel('見出し名', { exact: true })).toBeVisible();
  return { model, project, base };
}
test('XF310 candidates page after filtering and restore the active page', async ({
  page,
  runtimeSessionCleanup,
}) => {
  // Seed more than one full page through 204 sequential committed XF200 writes
  // (about 22 s alone, 37 s under the four-worker gate). Each 200-row candidate
  // page then costs about 5 s of server time (known slowness, see
  // docs/tasks/M2-W4LOAD.md), so 60 s was exhausted at the final add.
  test.setTimeout(120_000);
  await setup(page, false, false, undefined, ({ candidates }) => {
    for (let i = 0; i < 201; i++)
      candidates.push({
        ...candidates[0],
        CODE: `Q${String(i).padStart(3, '0')}`,
        NAME: `ページ候補${i}`,
      });
  });
  await page.getByRole('button', { name: '候補から行を追加' }).click();
  await settled(page);
  const dialog = page.getByRole('dialog', { name: '行追加候補', exact: true });
  const count = dialog.getByRole('status').filter({ hasText: '候補 全' });
  await expect(count).toContainText('候補 全204件');
  const filter = dialog.getByLabel('検索条件 候補名条件', { exact: true });
  await filter.fill('ページ候補');
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await settled(page);
  await expect(count).toContainText('200件を表示（候補 全201件）');
  const next = dialog.getByRole('button', { name: '次の候補ページ', exact: true });
  await focusOn(next);
  await pressFocused(page, 'Enter');
  await settled(page);
  await expect(count).toContainText('1件を表示（候補 全201件）');
  const lastRow = dialog.getByRole('checkbox', { name: '候補 2026 / A / Q200 / 1', exact: true });
  await expect(lastRow).toBeVisible();
  await expect(next).toHaveAttribute('aria-disabled', 'true');
  await expect(next).toBeFocused();
  // The cleanup observer also reads response bodies; let it finish before navigating.
  await runtimeSessionCleanup.drain();
  await reloadSettled(page);
  await expect(filter).toHaveValue('ページ候補');
  await expect(count).toContainText('1件を表示（候補 全201件）');
  await expect(dialog.getByRole('checkbox')).toHaveCount(1);
  await expect(next).toHaveAttribute('aria-disabled', 'true');
  await lastRow.check();
  await dialog.getByRole('button', { name: '選択した行を追加' }).click();
  await settled(page);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('region', { name: '明細行 1', exact: true })).toBeVisible();
});

test('owner XF310 candidate filter prompts restore the caller after cancelling a reloaded child', async ({
  page,
}) => {
  await setup(page, false, false, undefined, ({ edit, source, child }) => {
    const filter = edit.addRowList!.filters[0]!;
    filter.options += `,PROMPT_CALL(${child.id}),PROMPT_CALL_TO_GET(VALUE),PROMPT_CALL_TO_GET_TO(${source.id}.NAME)`;
    child.scripts[0]!.text = `var option=session.getOptionDialog();option.addOption('反映');
      instance.returnMap.put('RETURN_CODE',option.request('候補条件の子処理')===0?'00':'01');
      instance.returnMap.put('VALUE','候補2');`;
  });
  await page.getByRole('button', { name: '候補から行を追加' }).click();
  const candidates = page.getByRole('dialog', { name: '行追加候補' });
  const filter = candidates.getByLabel('検索条件 候補名条件', { exact: true });
  await filter.fill('候補0');
  await candidates.getByRole('button', { name: '候補名条件を検索して選択' }).click();
  const child = page.getByRole('dialog', { name: '候補条件の子処理' });
  await expect(child).toBeVisible();
  await reloadSettled(page);
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(filter).toHaveValue('候補0');
  await expect(candidates.getByRole('checkbox')).toHaveCount(3);
  await candidates.getByRole('button', { name: '検索', exact: true }).click();
  await expect(candidates.getByRole('checkbox')).toHaveCount(1);
});

const isReply = (response: Response, action: string) =>
  response.request().method() === 'POST' &&
  /\/runs\/[^/]+\/reply$/.test(response.url()) &&
  response.request().postDataJSON().action === action;
const runState = async (page: Page, base: string) =>
  (await (await page.request.get(base + '/execute')).json()).execution;
const recordObserverTabs = new WeakMap<Page, string>();
const recordObserverTab = (page: Page) => {
  const existing = recordObserverTabs.get(page);
  if (existing) return existing;
  const created = randomUUID();
  recordObserverTabs.set(page, created);
  return created;
};
async function records(page: Page, base: string, fn: string) {
  let data: { total: number; records: { values: Record<string, string | null> }[] } | undefined;
  // Ordinary SAVE opens a fresh retained editor; wait for its clean idle boundary, not a race with start.
  await expect
    .poll(async () => {
      const headers = { 'x-xtea-tab': recordObserverTab(page) };
      const response = await page.request.get(
        base + '/execute/' + fn + '/records',
        headers ? { headers } : undefined,
      );
      data = await response.json();
      return response.ok();
    })
    .toBe(true);
  if (!data) throw Error('No records response');
  return data;
}
async function select(page: Page, count = 1) {
  await page.getByRole('button', { name: '候補から行を追加' }).click();
  const candidates = page.getByRole('dialog', { name: '行追加候補' });
  for (let i = 0; i < count; i++) await candidates.getByRole('checkbox').nth(i).check();
  await candidates.getByRole('button', { name: '選択した行を追加' }).click();
  await expect(candidates).toHaveCount(0);
}
async function refreshRow(page: Page) {
  const reply = page.waitForResponse((response) => isReply(response, 'aggregateRow'));
  await page
    .getByRole('region', { name: '明細行 1', exact: true })
    .getByRole('button', { name: '行の初期値・候補を確認' })
    .click();
  return reply;
}
async function save(page: Page) {
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'まとめて保存しました' })).toBeVisible();
}
async function delayNextRowPreview(page: Page, action = 'aggregateRowPrepare') {
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => (release = resolve));
  let received!: (response: APIResponse) => void;
  const response = new Promise<APIResponse>((resolve) => (received = resolve));
  let captured = false;
  const handler = async (route: Route) => {
    if (captured || route.request().postDataJSON().action !== action) {
      await route.continue();
      return;
    }
    captured = true;
    const reply = await route.fetch();
    received(reply);
    await delayed;
    await route.fulfill({ response: reply });
    // Keep the inert handler until page disposal: removing it here can race
    // the immediately following common reply's routing in Playwright.
  };
  await page.route('**/runs/*/reply', handler);
  return { response, release };
}

for (const alternate of [false, true])
  test(`candidate selection ${alternate ? 'delivery DATE/CHAR' : 'purchase composite numeric'} supports cancellation, multiple rows and atomic final save`, async ({
    page,
  }) => {
    const { model, base } = await setup(page, alternate);
    await page.getByLabel('見出し名', { exact: true }).fill('保持する見出し');
    await page.getByRole('button', { name: '候補から行を追加' }).click();
    await settled(page);
    const dialog = page.getByRole('dialog', { name: '行追加候補' });
    await expect(dialog.getByRole('checkbox')).toHaveCount(3);
    await dialog.getByRole('checkbox').nth(0).check();
    await dialog.getByRole('checkbox').nth(0).uncheck();
    await expect(dialog.getByRole('button', { name: '選択した行を追加' })).toBeDisabled();
    await dialog.getByRole('button', { name: '追加を取り消す' }).click();
    await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('保持する見出し');
    await expect(page.getByRole('region', { name: '明細行 1', exact: true })).toHaveCount(0);
    await select(page, 2);
    await expect(
      page
        .getByRole('region', { name: '明細行 2', exact: true })
        .getByLabel('内容', { exact: true }),
    ).toHaveValue('');
    expect((await records(page, base, model.detail.id + '_CRUD')).total).toBe(0);
    await page.getByRole('button', { name: '候補から行を追加' }).click();
    await dialog.getByRole('checkbox').nth(0).check();
    await dialog.getByRole('button', { name: '選択した行を追加' }).click();
    await expect(dialog.getByRole('alert')).toContainText('重複');
    await dialog.getByRole('button', { name: '追加を取り消す' }).click();
    await save(page);
    expect((await records(page, base, model.detail.id + '_CRUD')).total).toBe(2);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: '候補から行を追加' }).click();
    await settled(page);
    await expect(dialog).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await dialog.getByRole('button', { name: '追加を取り消す' }).click();
  });

test('candidate F keys use the final slot, restore focus, and stage the shown source row', async ({
  page,
}) => {
  const { model, base } = await setup(page, false, false, undefined, ({ edit }) => {
    edit.addRowList!.columns[0]!.source = 'NAME';
    edit.addRowList!.buttons = [
      { caption: 'Overwritten selection', action: 'ADD_SELECTED', number: '6', position: 0 },
      { caption: 'Close candidates', action: 'EXIT', number: '7', position: 0 },
      { caption: 'Accept candidate', action: 'ADD_SELECTED', number: '8', position: 1 },
    ];
  });
  const opener = page.getByRole('button', { name: '候補から行を追加', exact: true });
  const picker = page.getByRole('dialog', { name: '行追加候補', exact: true });
  await opener.click();
  await expect(picker.getByText('候補0', { exact: true })).toBeVisible();
  const results = picker.getByRole('region', { name: '行追加候補をスクロール' });
  await focusOn(results.getByRole('checkbox').first());
  await pressFocused(page, 'Space');
  await expect(picker.getByRole('status')).toContainText('1行を選択');
  await pressFocused(page, 'F6');
  await expect(picker).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(picker.getByRole('button', { name: 'Accept candidate' })).toBeDisabled();
  await picker.getByRole('checkbox').first().check();
  await pressFocused(page, 'F8');
  await expect(picker).toHaveCount(0);
  await expect(
    page.getByRole('region', { name: '明細行 1', exact: true }).getByLabel('内容'),
  ).toHaveValue('候補0');
  expect((await records(page, base, model.detail.id + '_CRUD')).total).toBe(0);
  await save(page);
  expect((await records(page, base, model.detail.id + '_CRUD')).total).toBe(1);
});

test('unsupported virtual SQL prompt candidates are visible; external add can still stage rows', async ({
  page,
}) => {
  const { model, base } = await setup(page, false, false, undefined, ({ edit, source }) => {
    source.fields.push({ ...newField('VIRTUAL_CHOICE', 'Virtual choice'), virtual: true });
    edit.addRowList!.filters.push({
      source: source.id + '.VIRTUAL_CHOICE',
      caption: 'Virtual choice',
      options: 'PROMPT_LIST0',
      visible: true,
    });
  });
  await page.getByRole('button', { name: '候補から行を追加', exact: true }).click();
  await settled(page);
  const refusal = page.getByRole('alert').filter({ hasText: /仮想SQL、D8.*未対応/ });
  await expect(refusal).toBeVisible();
  await expect(page.getByRole('dialog', { name: '行追加候補', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '外部から行を追加', exact: true }).click();
  await expect(page.getByRole('region', { name: '明細行 2', exact: true })).toBeVisible();
  await expect(refusal).toHaveCount(0);
  expect((await records(page, base, model.detail.id + '_CRUD')).total).toBe(0);
});

test('owner aggregate navigation still guards an external button bearing the runtime recovery attribute', async ({
  page,
}) => {
  await setup(page);
  await page.getByLabel('見出し名', { exact: true }).fill('未保存の所有者入力');
  await page.evaluate(() => {
    const panel = document.createElement('div');
    panel.setAttribute('data-runtime-detached-recovery', '');
    panel.style.cssText = 'position:fixed;top:20px;right:20px;z-index:2147483647';
    const button = document.createElement('button');
    button.textContent = 'External recovery-shaped control';
    button.addEventListener('click', () => {
      button.textContent = 'clicked';
    });
    panel.append(button);
    document.body.append(panel);
  });
  const confirmed = page.waitForEvent('dialog');
  const click = page.getByRole('button', { name: 'External recovery-shaped control' }).click();
  const dialog = await confirmed;
  expect(dialog.message()).toContain('保存していない一括編集');
  await dialog.dismiss();
  await click;
  await expect(
    page.getByRole('button', { name: 'External recovery-shaped control' }),
  ).toBeVisible();
  await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('未保存の所有者入力');
});

test('external-add waits use the parent common execution, restore edits and reject forged/replayed steps', async ({
  page,
}) => {
  const { model, base } = await setup(page, false, true);
  await page.getByLabel('見出し名', { exact: true }).fill('子の待機中も保持');
  await page.getByRole('button', { name: '外部から行を追加', exact: true }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: '外部追加の確認' });
  await expect(child).toBeVisible();
  const cancelled = await runState(page, base);
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(child).toHaveCount(0);
  await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('子の待機中も保持');
  expect(
    (
      await page.request.post(base + '/execute/runs/' + cancelled.id + '/reply', {
        data: { stepId: cancelled.pending.stepId, choice: 0, values: {} },
      })
    ).status(),
  ).toBe(409);
  await page.getByRole('button', { name: '外部から行を追加', exact: true }).click();
  await settled(page);
  await expect(child).toBeVisible();
  const held = await runState(page, base);
  expect(held.id).toBe(cancelled.id); // Not a second unowned invocation.
  expect(
    (
      await page.request.post(base + '/execute/runs/' + held.id + '/reply', {
        data: {
          stepId: held.pending.stepId,
          values: {},
          result: { RETURN_CODE: '00', ITEM: 'forged' },
        },
      })
    ).status(),
  ).toBe(422);
  expect(
    (
      await page.request.post(base + '/execute/runs/' + held.id + '/reply', {
        data: {
          stepId: held.pending.stepId,
          action: 'aggregateAddition',
          aggregateAddition: {
            key: model.key,
            revision: '0'.repeat(64),
            action: 'finish',
            executionId: held.id,
          },
          values: {},
        },
      })
    ).status(),
  ).toBe(422);
  await reloadSettled(page);
  await expect(child).toBeVisible();
  const received = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().endsWith('/runs/' + held.id + '/reply'),
  );
  await child.getByRole('button', { name: '行を受け取る', exact: true }).click();
  const response = await received;
  await expect(child).toHaveCount(0);
  await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('子の待機中も保持');
  await expect(page.getByRole('region', { name: '明細行 2', exact: true })).toBeVisible();
  expect(
    (
      await page.request.post(base + '/execute/runs/' + held.id + '/reply', {
        data: response.request().postDataJSON(),
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/runs/' + held.id + '/reply', {
        data: { ...response.request().postDataJSON(), cancel: true },
      })
    ).status(),
  ).toBe(409);
  await expect(page.getByRole('region', { name: /^明細行/ })).toHaveCount(2);
  await save(page);
  expect((await records(page, base, model.detail.id + '_CRUD')).total).toBe(2);
});

test('RV-R21-03 multi-row BC updates the visible header, readonly constraint and next external PUT', async ({
  page,
}) => {
  const { model, base } = await setup(
    page,
    false,
    false,
    undefined,
    ({ header, detail, edit, child }) => {
      detail.scripts.push({
        id: 'header-BC',
        name: '',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `${header.id}_TITLE.value='計算後';${header.id}_TITLE.setEditable(false);`,
      });
      edit.buttons[0]!.action = edit.buttons[0]!.action.replace(
        `PUT_FROM(${header.id}.ACCOUNT) PUT_TO(OWNER)`,
        `PUT_FROM(${header.id}.ACCOUNT;${header.id}.TITLE) PUT_TO(OWNER;TEXT)`,
      );
      child.scripts[0]!.text = `if(instance.parmMap.get('TEXT')!=='計算後') throw Error('stale header'); instance.returnMap.put('RETURN_CODE','01');`;
    },
  );
  await select(page, 2);
  await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('計算後');
  await expect(page.getByLabel('見出し名', { exact: true })).toBeDisabled();
  const called = page.waitForResponse(
    (response) =>
      isReply(response, 'aggregateAddition') &&
      response.request().postDataJSON().aggregateAddition.action === 'call',
  );
  await page.getByRole('button', { name: '外部から行を追加', exact: true }).click();
  const state = await (await called).json();
  expect(state.pending.dialog.kind).toBe('aggregate');
  expect(state.pending.dialog.message).toBe('');
  await expect(page.getByRole('region', { name: '明細行 2', exact: true })).toBeVisible();
  await save(page);
  expect((await records(page, base, model.detail.id + '_CRUD')).total).toBe(2);
});

test('RV-R21-02 accepted row versions survive child-wait reload and preserve the first new edit', async ({
  page,
}) => {
  const { model, base } = await setup(page, false, true);
  await select(page);
  const label = page
    .getByRole('region', { name: '明細行 1', exact: true })
    .getByLabel('内容', { exact: true });
  await label.fill('待機前の編集');
  const held = await (await refreshRow(page)).json();
  const version = held.pending.dialog.snapshot.rowAddition.added[0].version;
  expect(version).toBeGreaterThan(0);
  await page.getByRole('button', { name: '外部から行を追加', exact: true }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: '外部追加の確認' });
  await expect(child).toBeVisible();
  await reloadSettled(page);
  await expect(child).toBeVisible();
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(child).toHaveCount(0);
  await expect(label).toHaveValue('待機前の編集');
  await label.fill('復元後の最初の編集');
  const response = await refreshRow(page);
  expect(response.request().postDataJSON().row.version).toBeGreaterThan(version);
  await expect(label).toHaveValue('復元後の最初の編集');
  await save(page);
  expect(
    (await records(page, base, model.detail.id + '_CRUD')).records[0]!.values[
      model.detail.id + '.LABEL'
    ],
  ).toBe('復元後の最初の編集');
});

for (const scenario of ['deleted row', 'deleted row error', 'newer header preview'] as const)
  test(`RV-R21-06 ${scenario} ignores a delayed common reply and preserves final saved input`, async ({
    page,
  }) => {
    const { model, base } = await setup(page, false, false, undefined, ({ detail }) => {
      if (scenario === 'deleted row error')
        detail.scripts.push({
          id: 'reject-late-preview',
          name: '',
          event: 'BC',
          phase: 'BR()',
          attributes: {},
          text: `if(${detail.id}_LABEL.value==='遅延する行の編集') throw Error('遅延した行エラー');`,
        });
    });
    await select(page);
    const row = page.getByRole('region', { name: '明細行 1', exact: true });
    const delayed = await delayNextRowPreview(page);
    try {
      await row.getByLabel('内容', { exact: true }).fill('遅延する行の編集');
      await row.getByRole('button', { name: '行の初期値・候補を確認' }).click();
      const original = await delayed.response;
      expect(original.ok()).toBe(true);
      const offered = (await original.json()).pending.dialog;
      // Obsolete error scripts, just like obsolete calculations, have not run.
      expect(offered.message).toBe('');
      expect(offered.previewIntent).toBeDefined();
      expect(offered.snapshot.header.values[model.header.id + '.TITLE']).toBe('元の見出し');
      if (scenario !== 'newer header preview') {
        await row.getByRole('button', { name: '行を削除', exact: true }).click();
        await expect(row).toHaveCount(0);
      }
      const newTitle = '遅延返信より新しい入力';
      await page.getByLabel('見出し名', { exact: true }).fill(newTitle);
      const replied = page.waitForResponse((response) => isReply(response, 'aggregateRowDiscard'));
      delayed.release();
      await replied;
      await expect(page.getByRole('button', { name: 'まとめて保存', exact: true })).toBeEnabled();
      await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue(newTitle);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(row).toHaveCount(scenario === 'newer header preview' ? 1 : 0);
      if (scenario === 'newer header preview') {
        // Common steps serialize previews. The next explicit refresh uses the newer draft,
        // while local generation rejection above prevents the older response overwriting it.
        expect((await refreshRow(page)).request().postDataJSON().row.header.TITLE).toBe(newTitle);
        await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue(newTitle);
      }
      await save(page);
      expect(
        (await records(page, base, model.header.id + '_CRUD')).records[0]!.values[
          model.header.id + '.TITLE'
        ],
      ).toBe(newTitle);
      const saved = await records(page, base, model.detail.id + '_CRUD');
      expect(saved.total).toBe(scenario === 'newer header preview' ? 1 : 0);
      if (scenario === 'newer header preview')
        expect(saved.records[0]!.values[model.detail.id + '.LABEL']).toBe('遅延する行の編集');
    } finally {
      delayed.release();
    }
  });

for (const remove of [false, true])
  test(`INT-RV01 delayed BC constraints/diagnostics are discarded with ${remove ? 'row deletion' : 'newer row input'} through final SAVE`, async ({
    page,
  }) => {
    const { model, base } = await setup(page, false, false, undefined, ({ header, detail }) => {
      detail.scripts.push({
        id: 'stale-constraints',
        name: '',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `if(${header.id}_TITLE.oldValue!=='元の見出し')throw Error('old header lost');if(${detail.id}_LABEL.value==='stale') {${header.id}_TITLE.value='stale calculation';${header.id}_TITLE.setEditable(false);${header.id}_TITLE.setEnabled(false);${header.id}_TITLE.setError('stale diagnostic');${header.id}_TITLE.setWarning('stale warning');${header.id}_TITLE.setColor('red');${header.id}_TITLE.setValueList(['stale calculation']);${detail.id}_LABEL.setEditable(false);${detail.id}_LABEL.setError('stale row diagnostic');}`,
      });
    });
    await select(page);
    const row = page.getByRole('region', { name: '明細行 1', exact: true });
    const title = page.getByLabel('見出し名', { exact: true });
    const delayed = await delayNextRowPreview(page);
    try {
      await row.getByLabel('内容', { exact: true }).fill('stale');
      await row.getByRole('button', { name: '行の初期値・候補を確認' }).click();
      const original = await delayed.response;
      const stale = (await original.json()).pending.dialog;
      const source = model.header.id + '.TITLE';
      expect(stale.previewIntent).toBeDefined();
      expect(stale.snapshot.header.fieldStates[source]).toMatchObject({
        editable: true,
        enabled: true,
        invalid: false,
        error: '',
        warning: '',
        color: 'black',
        valueList: null,
      });
      if (remove) await row.getByRole('button', { name: '行を削除', exact: true }).click();
      else await row.getByLabel('内容', { exact: true }).fill('newer row');
      await title.fill('newer header');
      const reconciled = page.waitForResponse((response) =>
        isReply(response, 'aggregateRowDiscard'),
      );
      delayed.release();
      const dialog = (await (await reconciled).json()).pending.dialog;
      expect(dialog.snapshot.header.fieldStates[source]).toMatchObject({
        editable: true,
        enabled: true,
        invalid: false,
        error: '',
        warning: '',
        color: 'black',
        valueList: null,
      });
      expect(dialog.input.header.TITLE).toBe('newer header');
      expect(dialog.input.rows).toHaveLength(remove ? 0 : 1);
      await expect(title).toBeEnabled();
      await expect(title).not.toHaveAttribute('readonly');
      await expect(title).toHaveValue('newer header');
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'まとめて保存', exact: true })).toBeEnabled();
      const checked = page.waitForResponse((response) => isReply(response, 'check'));
      await page.getByRole('button', { name: '入力を確認', exact: true }).click();
      expect((await (await checked).json()).pending.dialog.message).toContain(
        'まだ保存していません',
      );
      await expect(title).toHaveValue('newer header');
      await expect(title).toBeEnabled();
      await save(page);
      expect(
        (await records(page, base, model.header.id + '_CRUD')).records[0]!.values[source],
      ).toBe('newer header');
      const saved = await records(page, base, model.detail.id + '_CRUD');
      expect(saved.total).toBe(remove ? 0 : 1);
      if (!remove) expect(saved.records[0]!.values[model.detail.id + '.LABEL']).toBe('newer row');
    } finally {
      delayed.release();
    }
  });

for (const check of [false, true])
  test(`INT-RV01 round 2 initial automatic preview discard preserves row identity/offer for ${check ? 'CHECK then SAVE' : 'direct SAVE'}`, async ({
    page,
  }) => {
    const { model, base } = await setup(page, false, false, undefined, ({ header, detail }) => {
      detail.scripts.push({
        id: 'first-preview',
        name: '',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `if(${header.id}_TITLE.value==='元の見出し') {${header.id}_TITLE.value='破棄する初回計算';${header.id}_TITLE.setEnabled(false);${header.id}_TITLE.setWarning('破棄する警告');}`,
      });
    });
    const title = page.getByLabel('見出し名', { exact: true });
    const row = page.getByRole('region', { name: '明細行 1', exact: true });
    const delayed = await delayNextRowPreview(page);
    try {
      await page.getByRole('button', { name: '行を追加', exact: true }).click();
      const offered = (await (await delayed.response).json()).pending.dialog;
      const rowId = offered.input.rows[0].rowId;
      expect(offered.previewIntent).toBeDefined();
      expect(offered.snapshot.header.values[model.header.id + '.TITLE']).toBe('元の見出し');
      await title.fill('初回返信より新しい見出し');
      await expect(page.getByRole('button', { name: '行を追加', exact: true })).toBeDisabled();
      const reconciled = page.waitForResponse((response) =>
        isReply(response, 'aggregateRowDiscard'),
      );
      delayed.release();
      const dialog = (await (await reconciled).json()).pending.dialog;
      expect(dialog.input.rows[0].rowId).toBe(rowId);
      expect(dialog.previews[rowId]).toBeDefined();
      await expect(title).toHaveValue('初回返信より新しい見出し');
      await expect(title).toBeEnabled();
      await expect(row.getByRole('button', { name: '行の初期値・候補を確認' })).toBeEnabled();
      await row.getByLabel('商品コード', { exact: true }).fill('NEW');
      await row.getByLabel('版', { exact: true }).fill('1');
      await row.getByLabel('内容', { exact: true }).fill('初回行を残して訂正');
      await row.getByLabel('数量', { exact: true }).fill('3.50');
      if (check) {
        const checked = page.waitForResponse((response) => isReply(response, 'check'));
        await page.getByRole('button', { name: '入力を確認', exact: true }).click();
        const next = (await (await checked).json()).pending.dialog;
        expect(next.message).toContain('まだ保存していません');
        await reloadSettled(page);
        await expect(title).toHaveValue('初回返信より新しい見出し');
        await row.getByLabel('内容', { exact: true }).fill('復元して再確認');
        const refreshed = await refreshRow(page);
        expect(refreshed.request().postDataJSON().row.version).toBeGreaterThan(
          next.snapshot.previewVersions[rowId],
        );
        expect(
          (await refreshed.json()).pending.dialog.previews[rowId].values[
            model.detail.id + '.LABEL'
          ],
        ).toBe('復元して再確認');
      }
      await save(page);
      expect(
        (await records(page, base, model.header.id + '_CRUD')).records[0]!.values[
          model.header.id + '.TITLE'
        ],
      ).toBe('初回返信より新しい見出し');
      const saved = await records(page, base, model.detail.id + '_CRUD');
      expect(saved.total).toBe(1);
      expect(saved.records[0]!.values[model.detail.id + '.LABEL']).toBe(
        check ? '復元して再確認' : '初回行を残して訂正',
      );
      expect(saved.records[0]!.values[model.detail.id + '.COST']).toBe('3.50');
    } finally {
      delayed.release();
    }
  });

for (const invalid of [false, true])
  test(`INT-RV01 round 2 stale preview discard restores ${invalid ? 'invalid' : 'valid'} one-time BC variant/field coherence when only quantity changes`, async ({
    page,
  }) => {
    const { model, base } = await setup(page, false, false, undefined, ({ header, detail }) => {
      header.scripts.push({
        id: 'identity',
        name: '',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `instance.setVariant('identity',${header.id}_TITLE);instance.setVariant('saved',{once:0,items:[0]});`,
      });
      detail.scripts.push({
        id: 'once',
        name: '',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `var saved=instance.getVariant('saved');if(instance.getVariant('identity')!==${header.id}_TITLE || ${header.id}_TITLE.oldValue!=='元の見出し')throw Error('identity lost');
        if(${detail.id}_LABEL.value==='stale' && !instance.getVariant('once') && !saved.once) {${header.id}_TITLE.value=${JSON.stringify(invalid ? '' : '一回限りの計算')};instance.setVariant('once',1);saved.once=1;saved.items.push(1);}
        if(instance.getVariant('once')) {${header.id}_TITLE.setEnabled(false);${header.id}_TITLE.setWarning('one-time calculation');}
        if(${detail.id}_LABEL.value==='stale' && instance.getVariant('once') && (${header.id}_TITLE.value!==${JSON.stringify(invalid ? '' : '一回限りの計算')} || saved.items.length!==2))throw Error('variant/calculation incoherent');`,
      });
    });
    await select(page);
    const title = page.getByLabel('見出し名', { exact: true });
    const row = page.getByRole('region', { name: '明細行 1', exact: true });
    const delayed = await delayNextRowPreview(page);
    try {
      await row.getByLabel('内容', { exact: true }).fill('stale');
      await row.getByRole('button', { name: '行の初期値・候補を確認' }).click();
      const stale = (await (await delayed.response).json()).pending.dialog;
      expect(stale.previewIntent).toBeDefined();
      expect(stale.snapshot.header.values[model.header.id + '.TITLE']).toBe('元の見出し');
      await row.getByLabel('数量', { exact: true }).fill('3.50');
      const reconciled = page.waitForResponse((response) =>
        isReply(response, 'aggregateRowDiscard'),
      );
      delayed.release();
      const dialog = (await (await reconciled).json()).pending.dialog;
      expect(dialog.input.rows[0].values.LABEL).toBe('stale');
      expect(dialog.snapshot.header.values[model.header.id + '.TITLE']).toBe('元の見出し');
      await expect(title).toBeEnabled();
      await expect(row.getByLabel('数量', { exact: true })).toHaveValue('3.50');
      for (const action of invalid ? ['check', 'check', 'save'] : ['check', 'check']) {
        const checked = page.waitForResponse((response) => isReply(response, action));
        await page
          .getByRole('button', {
            name: action === 'save' ? 'まとめて保存' : '入力を確認',
            exact: true,
          })
          .click();
        const next = (await (await checked).json()).pending.dialog;
        expect(next.message).not.toContain('variant/calculation incoherent');
        expect(next.message).toContain(invalid ? '入力' : 'まだ保存していません');
        await expect(title).toHaveValue(invalid ? '' : '一回限りの計算');
        await expect(title).toBeDisabled();
      }
      if (invalid) {
        expect(
          (await records(page, base, model.header.id + '_CRUD')).records[0]!.values[
            model.header.id + '.TITLE'
          ],
        ).toBe('元の見出し');
        expect((await records(page, base, model.detail.id + '_CRUD')).total).toBe(0);
      } else {
        await save(page);
        expect(
          (await records(page, base, model.header.id + '_CRUD')).records[0]!.values[
            model.header.id + '.TITLE'
          ],
        ).toBe('一回限りの計算');
        expect(
          (await records(page, base, model.detail.id + '_CRUD')).records[0]!.values[
            model.detail.id + '.COST'
          ],
        ).toBe('3.50');
      }
    } finally {
      delayed.release();
    }
  });

for (const kind of ['global var', 'closure', 'lexical graph'] as const)
  test(`INT-RV01 round 3 ${kind}: quantity-only stale intent cannot consume an invalid one-time calculation`, async ({
    page,
  }) => {
    const { model, base } = await setup(page, false, false, undefined, ({ header, detail }) => {
      const title = header.id + '_TITLE';
      const init =
        kind === 'global var'
          ? `var previewOnce=0;var identity=${title};function consumed(){return previewOnce;}function consume(){previewOnce++;}`
          : kind === 'closure'
            ? `var identity=${title};var state=(function(){let once=0;const box={title:identity,items:[]};return {get:()=>once,put:()=>{once++;box.items.push(box);},identity:()=>box.title===identity};})();function consumed(){return state.get();}function consume(){state.put();}`
            : `let previewOnce=0;const box={title:${title},items:[],map:new Map()};box.self=box;var identity=${title};function consumed(){return previewOnce;}function consume(){previewOnce++;box.items.push(box);box.map.set(box,previewOnce);}`;
      header.scripts.push({
        id: 'global-state',
        name: '',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: init,
      });
      detail.scripts.push({
        id: 'global-calc',
        name: '',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `if(identity!==${title} || ${title}.oldValue!=='元の見出し')throw Error('identity/oldValue lost');if(${detail.id}_LABEL.value==='stale' && !consumed()){${title}.value='';consume();}if(consumed()){${title}.setEnabled(false);if(consumed()!==1)throw Error('global/calculation incoherent');}`,
      });
    });
    await select(page);
    const row = page.getByRole('region', { name: '明細行 1', exact: true });
    const title = page.getByLabel('見出し名', { exact: true });
    const delayed = await delayNextRowPreview(page);
    try {
      await row.getByLabel('内容', { exact: true }).fill('stale');
      await row.getByRole('button', { name: '行の初期値・候補を確認' }).click();
      const staged = (await (await delayed.response).json()).pending.dialog;
      expect(staged.previewIntent).toBeDefined();
      expect(staged.snapshot.header.values[model.header.id + '.TITLE']).toBe('元の見出し');
      await row.getByLabel('数量', { exact: true }).fill('3.50');
      const discarded = page.waitForResponse((response) =>
        isReply(response, 'aggregateRowDiscard'),
      );
      delayed.release();
      await discarded;
      await expect(title).toHaveValue('元の見出し');
      await expect(row.getByLabel('内容', { exact: true })).toHaveValue('stale');
      for (const action of ['check', 'check', 'save']) {
        const checked = page.waitForResponse((response) => isReply(response, action));
        await page
          .getByRole('button', {
            name: action === 'save' ? 'まとめて保存' : '入力を確認',
            exact: true,
          })
          .click();
        const result = (await (await checked).json()).pending.dialog;
        expect(result.message).not.toContain('global/calculation incoherent');
        expect(result.message).toContain('入力');
        await expect(title).toHaveValue('');
        await expect(title).toBeDisabled();
      }
      expect(
        (await records(page, base, model.header.id + '_CRUD')).records[0]!.values[
          model.header.id + '.TITLE'
        ],
      ).toBe('元の見出し');
      expect((await records(page, base, model.detail.id + '_CRUD')).total).toBe(0);
    } finally {
      delayed.release();
    }
  });

test('INT-RV01 accepted BC holds edits through a delayed executed reply and retains complete lexical state with its calculation', async ({
  page,
}) => {
  const { model, base } = await setup(page, false, false, undefined, ({ header, detail }) => {
    const title = header.id + '_TITLE';
    header.scripts.push({
      id: 'lexical-state',
      name: '',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `const state={title:${title},count:0};var lexicalIdentity=state.title;var compute=(function(){let once=0;return function(){if(!once){state.title.value='acknowledged calculation';state.count++;once++;}if(state.count!==1 || once!==1)throw Error('lexical state lost');};})();`,
    });
    detail.scripts.push({
      id: 'compute',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `if(${detail.id}_LABEL.value==='stale'){if(lexicalIdentity!==${title} || ${title}.oldValue!=='元の見出し')throw Error('identity/oldValue lost');compute();${title}.setEnabled(false);}`,
    });
  });
  await select(page);
  const title = page.getByLabel('見出し名', { exact: true });
  const row = page.getByRole('region', { name: '明細行 1', exact: true });
  const delayed = await delayNextRowPreview(page, 'aggregateRow');
  try {
    await row.getByLabel('内容', { exact: true }).fill('stale');
    await row.getByRole('button', { name: '行の初期値・候補を確認' }).click();
    const executed = (await (await delayed.response).json()).pending.dialog;
    expect(executed.previewIntent).toBeUndefined();
    expect(executed.snapshot.header.values[model.header.id + '.TITLE']).toBe(
      'acknowledged calculation',
    );
    await expect(title).toBeDisabled();
    await expect(row.getByLabel('数量', { exact: true })).toBeDisabled();
    await expect(row.getByRole('button', { name: '行を削除', exact: true })).toBeDisabled();
    delayed.release();
    await expect(title).toHaveValue('acknowledged calculation');
    await expect(row.getByLabel('数量', { exact: true })).toBeEnabled();
    await row.getByLabel('数量', { exact: true }).fill('3.50');
    const checked = page.waitForResponse((response) => isReply(response, 'check'));
    await page.getByRole('button', { name: '入力を確認', exact: true }).click();
    expect((await (await checked).json()).pending.dialog.message).toContain('まだ保存していません');
    await reloadSettled(page);
    await expect(title).toHaveValue('acknowledged calculation');
    await save(page);
    expect(
      (await records(page, base, model.header.id + '_CRUD')).records[0]!.values[
        model.header.id + '.TITLE'
      ],
    ).toBe('acknowledged calculation');
    expect(
      (await records(page, base, model.detail.id + '_CRUD')).records[0]!.values[
        model.detail.id + '.COST'
      ],
    ).toBe('3.50');
  } finally {
    delayed.release();
  }
});

test('external child failure and malformed mapped replies show useful errors without replacing edits', async ({
  page,
}) => {
  for (const failure of [true, false]) {
    const { base, model } = await setup(
      page,
      false,
      false,
      failure
        ? `throw Error('外部処理の失敗');`
        : `instance.returnMap.put('RETURN_CODE','00'); instance.returnMap.put('ITEM','X;Y'); instance.returnMap.put('VERSION','1;2;3'); instance.returnMap.put('LABEL','wrong');`,
    );
    await page.getByLabel('見出し名', { exact: true }).fill('失敗しても保持');
    await page.getByRole('button', { name: '外部から行を追加', exact: true }).click();
    await expect(
      page
        .getByRole('alert')
        .filter({ hasText: failure ? '外部処理の失敗' : '返信行数' })
        .first(),
    ).toBeVisible();
    await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('失敗しても保持');
    await expect(page.getByLabel('見出し名', { exact: true })).toBeEnabled();
    await expect(page.getByRole('region', { name: '明細行 1', exact: true })).toHaveCount(0);
    expect((await records(page, base, model.detail.id + '_CRUD')).total).toBe(0);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '最新版を読み込む', exact: true }).click();
    await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('元の見出し');
  }
});
