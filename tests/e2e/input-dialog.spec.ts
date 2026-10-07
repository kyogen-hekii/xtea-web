import { expect, test, type Page } from '@playwright/test';
import { inputDialogFixture } from '../fixtures/input-dialog';
import { inputPromptFixture } from '../fixtures/prompt-exchange';

async function prepare(page: Page, definition: ReturnType<typeof inputPromptFixture>) {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Input fields' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: definition.documents[0]!.id },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  return { base, id: project.id };
}

for (const prefix of ['TypedBrowser', 'Other_Definitions_39']) {
  test(`typed fields, areas, responsive dimensions, errors, repeat request and cancellation (${prefix})`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await prepare(page, inputDialogFixture(prefix).definition);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    let dialog = page.getByRole('dialog', { name: 'Typed input', exact: true });
    await expect(dialog.getByLabel('Code', { exact: true })).toBeFocused();
    await expect(dialog.getByLabel('Code', { exact: true })).toHaveValue('abcd');
    await expect(dialog.getByLabel('Padded', { exact: true })).toHaveValue('12');
    await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('1.38');
    await expect(dialog.getByLabel('Date', { exact: true })).toHaveValue('2024-02-29');
    await expect(dialog.getByLabel('Candidate', { exact: true })).toHaveValue('0');
    await expect(dialog.getByLabel('Locked', { exact: true })).toBeDisabled();
    await expect(dialog.getByLabel('Flag', { exact: true })).toBeChecked();
    await expect(dialog.getByLabel('Password', { exact: true })).toHaveAttribute(
      'type',
      'password',
    );
    await expect(dialog.getByLabel('Hidden', { exact: true })).toHaveCount(0);
    expect(
      await dialog
        .locator('[data-input-area]')
        .evaluateAll((elements) =>
          elements.map((element) => element.getAttribute('data-input-area')),
        ),
    ).toEqual(['0', '1']);
    expect(
      await dialog.evaluate((element) => element.getBoundingClientRect().width),
    ).toBeGreaterThanOrEqual(920);
    expect(
      await dialog.locator('.input-dialog-message').evaluate((element) => element.clientHeight),
    ).toBe(90);
    await dialog.getByLabel('Code', { exact: true }).fill('abcdef');
    await expect(dialog.getByLabel('Code', { exact: true })).toHaveValue('abcd');
    await dialog.getByLabel('Amount', { exact: true }).fill('1.234');
    await dialog.getByRole('button', { name: '確定', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('Amount');
    await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('1.234');
    await expect(dialog.getByLabel('Amount', { exact: true })).toBeFocused();
    await expect(dialog.getByLabel('Amount', { exact: true })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await page.reload();
    dialog = page.getByRole('dialog', { name: 'Typed input', exact: true });
    await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('1.38');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await dialog.getByLabel('Amount', { exact: true }).fill('');
    await dialog.getByLabel('Date', { exact: true }).fill('');
    await dialog.getByLabel('Candidate', { exact: true }).selectOption('2'); // typed null, not fallback value
    await dialog.getByLabel('Flag', { exact: true }).uncheck();
    await dialog.getByLabel('Code', { exact: true }).fill('edit');
    await dialog.getByLabel('Note', { exact: true }).fill('multiple\nlines');
    await dialog.getByRole('button', { name: '確定', exact: true }).click();
    const repeat = page.getByRole('dialog', { name: 'Repeat input', exact: true });
    await expect(repeat.getByLabel('Amount', { exact: true })).toHaveValue('0.00');
    await expect(repeat.getByLabel('Code', { exact: true })).toHaveValue('edit');
    await expect(repeat.getByLabel('Code', { exact: true })).toBeFocused();
    await page.reload();
    await expect(repeat.getByLabel('Candidate', { exact: true })).toHaveValue('2');
    await repeat.getByLabel('Candidate', { exact: true }).selectOption('3');
    await repeat.getByLabel('Code', { exact: true }).fill('exit');
    const final = page.waitForResponse((response) => response.url().endsWith('/reply'));
    await repeat.getByLabel('Code', { exact: true }).press('Escape');
    expect(await (await final).json()).toMatchObject({
      status: 'completed',
      commits: 1,
      result: {
        REQUEST: 0,
        SECOND: -1,
        FIRST: { code: 'edit', amount: 0, date: null, candidate: null, flag: false },
        VALUES: {
          code: 'exit',
          padded: '0012',
          amount: 0,
          date: null,
          candidate: 7,
          candidateLabel: 'Second seven',
          flag: false,
          note: 'multiple\nlines',
          password: null,
          hidden: 'trusted',
          locked: 'fixed',
        },
      },
    });
    await expect(page.getByRole('status')).toContainText('Input complete');
    expect(errors).toEqual([]);
  });
}

test('keyboard Enter accepts a request, while Escape can close an unfinished numeric draft', async ({
  page,
}) => {
  const f = inputDialogFixture('Keyboard');
  f.root.scripts[0]!.text = `
    var d=session.getInputDialog();var f=d.addField('Keyboard field','ALPHA');
    if(d.request('Keyboard input')!==0)throw Error('Enter did not accept');
    d.clear();var n=d.addField('Number draft','NUMERIC');
    instance.returnMap.put('REQUEST',d.request('Cancel draft'));
    instance.returnMap.put('RETURN_MESSAGE','Keyboard complete');
  `;
  await prepare(page, f.definition);
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Keyboard input' })
    .getByLabel('Keyboard field')
    .press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Cancel draft' });
  await dialog.getByLabel('Number draft').fill('-');
  const final = page.waitForResponse((response) => response.url().endsWith('/reply'));
  await dialog.getByLabel('Number draft').press('Escape');
  expect(await (await final).json()).toMatchObject({
    status: 'completed',
    result: { REQUEST: -1 },
  });
});

test('nested prompt cancellation/restoration uses retained parent fields and trusted typed GET under changed IDs', async ({
  page,
}) => {
  const f = await prepare(page, inputPromptFixture('AnotherPrompt'));
  await page.request.post(f.base + '/execute/AnotherPrompt_EDIT/records', {
    data: { definitionRevision: 1, values: { ID: '1', TITLE: 'Chosen' } },
  });
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const parent = page.getByRole('dialog', { name: 'Parent input', exact: true });
  await parent.getByLabel('Code', { exact: true }).fill('parent draft');
  await parent.getByRole('button', { name: 'Codeを検索して選択' }).click();
  const child = page.getByRole('dialog', { name: 'Child input', exact: true });
  await child.getByLabel('Child value', { exact: true }).fill('nested draft');
  await child.getByRole('button', { name: 'Child valueを検索して選択' }).click();
  const choices = page.getByRole('dialog', { name: 'Nested choices', exact: true });
  await page.reload();
  await choices.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(child.getByLabel('Child value', { exact: true })).toHaveValue('nested draft');
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent.getByLabel('Code', { exact: true })).toHaveValue('parent draft');
  await page.reload();
  await parent.getByRole('button', { name: 'Codeを検索して選択' }).click();
  await child.getByRole('button', { name: 'Child valueを検索して選択' }).click();
  await choices.getByRole('button', { name: 'この行を選択' }).click();
  await child.getByRole('button', { name: '確定', exact: true }).click();
  await expect(parent.getByLabel('Code', { exact: true })).toHaveValue('Chosen');
  await expect(parent.getByLabel('Number', { exact: true })).toHaveValue('0');
  await expect(parent.getByLabel('Empty', { exact: true })).toHaveValue('');
  await expect(parent.getByLabel('Flag', { exact: true })).not.toBeChecked();
  const final = page.waitForResponse((response) => response.url().endsWith('/reply'));
  await parent.getByRole('button', { name: '確定', exact: true }).click();
  expect(await (await final).json()).toMatchObject({
    status: 'completed',
    result: { VALUES: { code: 'Chosen', number: 0, empty: '', flag: false, request: 0 } },
  });
});
