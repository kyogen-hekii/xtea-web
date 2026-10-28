import { readFileSync } from 'node:fs';
import { expect, test, type Page } from './support/runtime-test';
import { chooseFiles, reloadSettled } from './support/settle';
import {
  importedFunctionDefinitionFixture,
  newFunctionDefinitionFixture,
} from '../fixtures/function-definition-editor';
import { newDocument, newTable, type ApplicationDefinition } from '@xtea/model';

async function setup(page: Page, definition: ApplicationDefinition) {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Timer definition' } })
  ).json();
  const base = `/api/projects/${project.id}`;
  const saved = await page.request.put(base + '/application', {
    data: { revision: 0, definition },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  await page.goto(`/#/projects/${project.id}/editor`);
  return { base, id: project.id as string };
}
async function open(page: Page, id: string) {
  await page
    .locator('.function-browser')
    .getByRole('button', { name: new RegExp(`\\b${id}\\b`) })
    .click();
  return page.locator('#definition-function-editor');
}
async function save(page: Page, base: string, revision: number) {
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
    .toBe(revision);
}

for (const origin of ['web', 'imported'] as const) {
  test(`R02 C1.1–C1.3 ${origin}: timer options and message survive editor save/reload and JSON export`, async ({
    page,
  }) => {
    const definition =
      origin === 'imported' ? importedFunctionDefinitionFixture() : newFunctionDefinitionFixture();
    if (origin === 'web') {
      definition.documents[0]!.functions = [];
      definition.documents[0]!.tables = [];
    }
    const originalTree = definition.documents[0]!.sourceTree;
    const { base } = await setup(page, definition);
    const id = origin === 'web' ? 'WEB_JOB' : 'F000';
    let panel = page.locator('#definition-function-editor');
    if (origin === 'web') {
      await page.getByLabel('追加する機能タイプ', { exact: true }).selectOption('XF000');
      await page.getByRole('button', { name: '機能を追加', exact: true }).click();
      await panel.getByLabel('機能属性 ID', { exact: true }).fill(id);
      await panel
        .getByLabel('機能属性 Script', { exact: true })
        .fill("instance.returnMap.put('RAN','unexpected');");
    } else panel = await open(page, id);
    let revision = 1;
    const options = ['', 'CONSOLE', 'NOW', '20:00', 'LIST(08:00,12:00) REPEAT(09:00,18:00,300)'];
    for (const [index, value] of options.entries()) {
      const message = origin === 'web' && index % 2 === 0 ? '' : '実行予定の通知';
      await panel.getByLabel('機能属性 TimerOption', { exact: true }).fill(value);
      await panel.getByLabel('機能属性 TimerMessage', { exact: true }).fill(message);
      await expect(panel.getByLabel('機能属性 TimerOption', { exact: true })).not.toHaveAttribute(
        'aria-invalid',
        'true',
      );
      await save(page, base, ++revision);
      await reloadSettled(page);
      panel = await open(page, id);
      await expect(panel.getByLabel('機能属性 TimerOption', { exact: true })).toHaveValue(value);
      await expect(panel.getByLabel('機能属性 TimerMessage', { exact: true })).toHaveValue(message);
      if (origin === 'web') {
        // Each authored mode goes through the same Web export/import/apply/runtime path.
        const download = page.waitForEvent('download');
        await page.getByRole('button', { name: '定義をエクスポート', exact: true }).click();
        const bytes = readFileSync((await (await download).path())!);
        await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
          name: 'timer-mode.json',
          mimeType: 'application/json',
          buffer: bytes,
        });
        await save(page, base, ++revision);
        const imported = (await (await page.request.get(base + '/application')).json()).definition;
        const authored = imported.documents[0].functions.find((fn: { id: string }) => fn.id === id);
        expect(imported.documents[0].tables).toEqual([]);
        expect(authored.attributes.TimerOption ?? '').toBe(value);
        expect(authored.attributes.TimerMessage ?? '').toBe(message);
        expect(authored.scripts[0].text).toContain("instance.returnMap.put('RAN','unexpected')");
        const applied = await page.request.post(base + '/application/apply', {
          data: { revision, documentId: imported.documents[0].id },
        });
        expect(applied.ok(), await applied.text()).toBe(true);
        const started = await page.request.post(base + '/execute/' + id + '/start', {
          data: { requestId: crypto.randomUUID(), definitionRevision: revision, parameters: {} },
        });
        expect(started.ok(), await started.text()).toBe(true);
        let run = await started.json();
        if (value) {
          expect(run.status).toBe('waiting');
          expect(run.console.lines.join('\n')).toContain(
            message || (value === 'CONSOLE' || value === 'NOW' ? '開始を押す' : '指定時刻に実行'),
          );
          if (run.console.schedule) expect(run.console.schedule.time).toBe(value);
          const values = run.console.schedule
            ? { time: value, repeat: false, runNow: true, runOnOffDays: true }
            : {};
          const execute = await page.request.post(`${base}/execute/runs/${run.id}/reply`, {
            data: { stepId: run.pending.stepId, choice: 0, values },
          });
          expect(execute.ok(), await execute.text()).toBe(true);
          run = await execute.json();
          expect(run.console.executed).toBe(true);
          const close = await page.request.post(`${base}/execute/runs/${run.id}/reply`, {
            data: { stepId: run.pending.stepId, choice: 1, values: {} },
          });
          expect(close.ok(), await close.text()).toBe(true);
          run = await close.json();
        }
        expect(run.status, run.error).toBe('completed');
        expect(run.result.RAN).toBe('unexpected');
        panel = await open(page, id);
      }
    }
    const prior = (await (await page.request.get(base + '/application')).json()).definition;
    expect(prior.documents[0].sourceTree).toBe(originalTree);
    if (origin === 'web') expect(prior.documents[0].tables).toEqual([]);
    else
      expect(
        prior.documents[0].functions.find((fn: { id: string }) => fn.id === id).attributes.Future,
      ).toBe('launcher');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '定義をエクスポート', exact: true }).click();
    const bytes = readFileSync((await (await download).path())!);
    await chooseFiles(page.locator('input[type=file][accept=".json"]'), {
      name: 'timer.json',
      mimeType: 'application/json',
      buffer: bytes,
    });
    await save(page, base, ++revision);
    const after = (await (await page.request.get(base + '/application')).json()).definition;
    expect(after.documents[0].functions).toEqual(prior.documents[0].functions);
    expect(after.documents[0].sourceTree).toBe(originalTree);
    const applied = await page.request.post(base + '/application/apply', {
      data: { revision, documentId: after.documents[0].id },
    });
    expect(applied.ok(), await applied.text()).toBe(true);
    const run = await page.request.post(base + '/execute/' + id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: revision, parameters: {} },
    });
    expect(run.ok(), await run.text()).toBe(true);
    const result = await run.json();
    // Opening a scheduled definition never executes it before Start and the due target.
    expect(result.status).toBe('waiting');
    expect(result.console.schedule).toMatchObject({ time: options.at(-1), armed: false });
    expect(result.result?.RAN).toBeUndefined();
    const closed = await (
      await page.request.post(`${base}/execute/runs/${result.id}/reply`, {
        data: { stepId: result.pending.stepId, choice: 1, values: {} },
      })
    ).json();
    expect(closed.status).toBe('completed');
    expect(closed.result.RAN).toBeUndefined();
  });
}

test('R02 C1.4–C1.6: list and repeat boundaries are explained without rewriting author input', async ({
  page,
}) => {
  const { base } = await setup(page, newFunctionDefinitionFixture());
  const panel = await open(page, 'F000');
  const input = panel.getByLabel('機能属性 TimerOption', { exact: true });
  for (const value of [
    'LIST(00:00,08:00,08:00,23:59)',
    'LIST(8:00)', // Native Integer.parseInt accepts an unpadded list clock.
    'REPEAT(08:00,10:00,0.001)',
    'REPEAT(00:00,23:59,65536.003906250000001)',
    'REPEAT(00:00,23:59,0x1p-3)',
    'LIST(09:00) REPEAT(08:00,10:00,60)',
  ]) {
    await input.fill(value);
    await expect(input).toHaveValue(value);
    await expect(input).not.toHaveAttribute('aria-invalid', 'true');
  }
  for (const value of [
    'LIST(08:60)',
    'LIST(24:00)',
    'REPEAT(08:00,10:00,0)',
    'REPEAT(08:00,10:00,0.0001)',
    'REPEAT(08:00,10:00,0x1p)',
    'REPEAT(10:00,08:00,60)',
    'LIST(08:00) trailing',
  ]) {
    await input.fill(value);
    await expect(input).toHaveValue(value);
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(panel.getByRole('region', { name: '不正な定義の修正' })).toContainText(
      'TimerOption',
    );
  }
  await save(page, base, 2);
  expect(
    (await (await page.request.get(base + '/application')).json()).definition.documents[0]
      .functions[0].attributes.TimerOption,
  ).toBe('LIST(08:00) trailing');
});

for (const raw of ['LIST(08:00', 'FUTURE_TIMER']) {
  test(`R02 C1.7 ${raw}: invalid imported timer stays visible, navigable, saved and correctable`, async ({
    page,
  }) => {
    const definition = importedFunctionDefinitionFixture();
    definition.documents[0]!.functions[0]!.attributes.TimerOption = raw;
    const { base } = await setup(page, definition);
    let panel = await open(page, 'F000');
    const input = panel.getByLabel('機能属性 TimerOption', { exact: true });
    await expect(input).toHaveValue(raw);
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(panel.getByRole('region', { name: '不正な定義の修正' })).toContainText(
      'TimerOption',
    );
    // Exercise an unrelated edit: the initial imported definition is already saved.
    await panel.getByLabel('機能属性 TimerMessage', { exact: true }).fill('変更して保存');
    await save(page, base, 2);
    await reloadSettled(page);
    panel = await open(page, 'F000');
    await expect(panel.getByLabel('機能属性 TimerOption', { exact: true })).toHaveValue(raw);
    const saved = await (await page.request.get(base + '/application')).json();
    expect(saved.definition.documents[0].functions[0].attributes).toMatchObject({
      TimerOption: raw,
      TimerMessage: '変更して保存',
      Future: 'launcher',
    });
    expect(saved.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          target: 'F000/TimerOption',
          severity: 'error',
          message: expect.stringContaining(raw),
        }),
      ]),
    );
    const unsafeApply = await page.request.post(base + '/application/apply', {
      data: { revision: 2, documentId: saved.definition.documents[0].id },
    });
    expect(unsafeApply.status()).toBe(422);
    expect(await unsafeApply.text()).toContain(raw);
    expect(
      (await (await page.request.get(base + '/application')).json()).activeRevision,
    ).toBeNull();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '定義をエクスポート', exact: true }).click();
    const exported = JSON.parse(readFileSync((await (await download).path())!, 'utf8'));
    expect(exported.documents[0].functions[0].attributes.TimerOption).toBe(raw);
    const diagnostic = page
      .getByRole('region', { name: '機能の参照を検査', exact: true })
      .getByRole('listitem')
      .filter({ hasText: 'TimerOption' });
    await diagnostic.getByRole('button', { name: '定義へ移動', exact: true }).click();
    await expect(panel.getByLabel('機能属性 TimerOption', { exact: true })).toBeFocused();
    await panel.getByLabel('機能属性 TimerOption', { exact: true }).fill('09:00');
    await expect(panel.getByLabel('機能属性 TimerOption', { exact: true })).not.toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(diagnostic).toHaveCount(0);
    await save(page, base, 3);
    await reloadSettled(page);
    panel = await open(page, 'F000');
    await expect(panel.getByLabel('機能属性 TimerOption', { exact: true })).toHaveValue('09:00');
  });
}

test('R02 C6.3: an unrelated design-only document remains editable without applying a timer runtime', async ({
  page,
}) => {
  const runtime = newFunctionDefinitionFixture().documents[0]!;
  runtime.functions[0]!.attributes.TimerOption = 'NOW';
  const design = newDocument('design', 'DesignOnly', 'Design only');
  design.tables = [newTable('DesignTable', 'Design table')];
  const definition: ApplicationDefinition = {
    formatVersion: 2,
    documents: [design, runtime],
    mappings: [],
  };
  const { base, id } = await setup(page, definition);
  const executions: string[] = [];
  page.on('request', (request) => {
    if (/\/execute(?:\/|$)|\/application\/apply/.test(request.url()))
      executions.push(request.url());
  });
  await page.goto(`/#/projects/${id}`);
  await page.getByRole('button', { name: '設計機能', exact: true }).click();
  await page.getByRole('button', { name: '機能を追加', exact: true }).click();
  await page.getByLabel('設計機能 ID', { exact: true }).fill('DESIGN_JOB');
  await page.getByLabel('設計機能名', { exact: true }).fill('Design work');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('button', { name: '閉じる', exact: true }).click();
  await save(page, base, 2);
  await reloadSettled(page);
  const state = await (await page.request.get(base + '/application')).json();
  expect(state.activeRevision).toBeNull();
  expect(
    state.definition.documents.find((doc: { id: string }) => doc.id === 'DesignOnly').functions,
  ).toMatchObject([{ id: 'DESIGN_JOB', name: 'Design work' }]);
  expect(
    state.definition.documents.find((doc: { kind: string }) => doc.kind === 'runtime').functions[0]
      .attributes.TimerOption,
  ).toBe('NOW');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '定義をエクスポート', exact: true }).click();
  const exported = JSON.parse(readFileSync((await (await download).path())!, 'utf8'));
  expect(
    exported.documents.find((doc: { id: string }) => doc.id === 'DesignOnly').functions,
  ).toMatchObject([{ id: 'DESIGN_JOB', name: 'Design work' }]);
  expect(executions).toEqual([]);
});
