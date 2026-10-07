import { test, expect } from '@playwright/test';
import { recordControlsFixture } from '../fixtures/r14-record-controls';
import { importLegacyFiles, applicationFromLegacy } from '@xtea/legacy-import';
import { newField } from '@xtea/model';

test('Web layout editing and retained tab/control flow includes dependent choices, scalar options, input and prompt waits, retry and reload', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = recordControlsFixture('BrowserControls');
  f.root.scripts[0]!.text += `var inspect=instance.createTableOperator('Select','${f.table.id}');inspect.addKeyValue('ID','A');inspect.next();
    ['YM','FY','MS','ZERO','RATE','TIME','PHONE','ZIP','NOTE','SEARCH','EXACT','CODE','UNKNOWN'].forEach(function(id){instance.returnMap.put('SAVED_'+id,inspect.getValueOf(id));});`;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'タブと入力の検証' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
  await page.getByRole('button', { name: 'タブを追加', exact: true }).click();
  await page.getByLabel('タブ 4 の名前', { exact: true }).fill('補足');
  await page.getByRole('button', { name: 'タブ 4 を上へ', exact: true }).click();
  await page
    .getByLabel(f.table.id + '.NOTE の配置先', { exact: true })
    .selectOption({ label: '補足' });
  await page
    .getByLabel(f.table.id + '.UNKNOWN の配置先', { exact: true })
    .selectOption({ label: '補足' });
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
    .toBe(2);
  await page.reload();
  await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
  await expect(page.getByLabel('タブ 3 の名前', { exact: true })).toHaveValue('補足');
  await expect(
    page.getByLabel(f.table.id + '.NOTE の配置先', { exact: true }).locator('option:checked'),
  ).toHaveText('補足');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  for (const [group, code, label] of [
    ['A', '1', '第一候補'],
    ['A', '2', '第二候補'],
    ['B', '3', '別分類'],
  ]) {
    const response = await page.request.post(base + '/execute/' + f.catalogEdit.id + '/records', {
      data: { definitionRevision: 2, values: { GROUP: group, CODE: code, LABEL: label } },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  expect(
    (
      await page.request.post(base + '/execute/' + f.form.id + '/records', {
        data: {
          definitionRevision: 2,
          values: {
            ID: 'A',
            TITLE: 'before',
            STATE: 'new',
            GROUP: 'A',
            EXACT: '999999999999999999.99',
          },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/' + f.root.id + '/start'),
  );
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const initial = await (await started).json();
  const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  await expect(dialog.getByRole('tab')).toHaveText(['状態と候補', '日付と数値', '補足', '連絡先']);
  await expect(dialog.getByLabel('ルール管理値', { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel('状態', { exact: true })).toHaveCSS('color', 'rgb(0, 0, 255)');
  await expect(dialog.getByLabel('候補コード', { exact: true })).toHaveCount(0);
  await dialog.getByLabel('参照候補', { exact: true }).selectOption({ label: '第二候補' });
  await expect(dialog.getByLabel('参照候補', { exact: true })).toHaveValue('2');
  await dialog.getByRole('tab', { name: '日付と数値', exact: true }).click();
  await dialog.getByLabel('年月', { exact: true }).fill('2026-12');
  await dialog.getByLabel('年度', { exact: true }).selectOption({ label: '9999（未定）' });
  await dialog.getByLabel('月度', { exact: true }).selectOption({ label: '4月度' });
  await dialog.getByLabel('日付', { exact: true }).fill('2026-12-25');
  await dialog.getByLabel('ゼロ埋め', { exact: true }).fill('7');
  await dialog.getByLabel('率', { exact: true }).fill('-1234');
  await dialog.getByLabel('時分', { exact: true }).fill('09:30');
  await dialog.getByRole('tab', { name: '補足', exact: true }).click();
  await expect(dialog.getByText('未対応のオプション: FUTURE_INPUT', { exact: true })).toBeVisible();
  await dialog.getByLabel('複数行', { exact: true }).fill('1行目\n2行目');
  await dialog.getByLabel('未知の入力', { exact: true }).fill('keep hidden');
  await expect(dialog.getByLabel('複数行', { exact: true })).toHaveAttribute('rows', '4');
  await dialog.getByLabel('件名', { exact: true }).fill('wait');
  await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
  const input = page.getByRole('dialog', { name: '入力を確認', exact: true });
  await expect(input.getByLabel('確認入力', { exact: true })).toBeVisible();
  await page.reload();
  await input.getByRole('button', { name: '確定', exact: true }).click();
  await expect(dialog.getByRole('tab', { name: '補足', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(dialog.getByLabel('複数行', { exact: true })).toHaveValue('1行目\n2行目');
  await expect(dialog.getByLabel('未知の入力', { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(dialog.getByRole('tab', { name: '補足', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await dialog.getByRole('tab', { name: '連絡先', exact: true }).click();
  await dialog.getByLabel('電話', { exact: true }).fill('(03) 1234-5678');
  await dialog.getByLabel('郵便番号', { exact: true }).fill('1234567');
  await dialog.getByLabel('リンク', { exact: true }).fill('https://example.org/');
  await dialog.getByRole('button', { name: '検索入力を検索して選択', exact: true }).click();
  const prompt = page.getByRole('dialog', { name: '候補を検索', exact: true });
  await expect(prompt.getByRole('button', { name: 'この行を選択' })).toHaveCount(3);
  await page.reload();
  await prompt
    .getByRole('row')
    .filter({ hasText: '第一候補' })
    .getByRole('button', { name: 'この行を選択' })
    .click();
  await expect(dialog.getByRole('tab', { name: '連絡先', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(dialog.getByLabel('検索入力', { exact: true })).toHaveValue('第一候補');
  await expect(dialog.getByLabel('電話', { exact: true })).toHaveValue('031234-5678');
  await expect(dialog.getByLabel('郵便番号', { exact: true })).toHaveValue('123-4567');
  const state = await (await page.request.get(base + '/execute/runs/' + initial.id)).json();
  const forged = await page.request.post(base + '/execute/runs/' + initial.id + '/reply', {
    data: {
      stepId: state.pending.stepId,
      action: 'check',
      values: { [f.table.id + '.LOCKED']: 'forged' },
    },
  });
  expect(forged.status()).toBe(422);
  const hidden = await page.request.post(base + '/execute/runs/' + initial.id + '/reply', {
    data: {
      stepId: state.pending.stepId,
      action: 'check',
      values: { [f.table.id + '.UNKNOWN']: 'forged hidden' },
    },
  });
  expect(hidden.status()).toBe(422);
  await dialog.getByLabel('件名', { exact: true }).fill('reject');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog.getByRole('alert').first()).toContainText('登録できません');
  await page.reload();
  await expect(dialog.getByLabel('件名', { exact: true })).toHaveValue('reject');
  await dialog.getByLabel('件名', { exact: true }).fill('accepted');
  await dialog.getByRole('tab', { name: '状態と候補', exact: true }).click();
  await expect(dialog.getByLabel('正確な金額', { exact: true })).toHaveValue(
    '999999999999999999.99',
  );
  await expect(dialog.getByLabel('参照候補', { exact: true })).toHaveValue('2');
  await dialog.getByRole('tab', { name: '状態と候補', exact: true }).press('ArrowRight');
  await expect(dialog.getByRole('tab', { name: '日付と数値', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(dialog.getByLabel('年月', { exact: true })).toHaveValue('2026-12');
  await expect(dialog.getByLabel('ゼロ埋め', { exact: true })).toHaveValue('0007');
  await expect(dialog.getByLabel('時分', { exact: true })).toHaveValue('09:30');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '単票から戻りました' })).toBeVisible();
  const saved = await (await page.request.get(base + '/execute/runs/' + initial.id)).json();
  expect(saved.result).toMatchObject({
    SAVED_YM: '202612',
    SAVED_FY: '9999',
    SAVED_MS: '4',
    SAVED_ZERO: '7',
    SAVED_RATE: '-1234',
    SAVED_TIME: '930',
    SAVED_PHONE: '031234-5678',
    SAVED_ZIP: '123-4567',
    SAVED_NOTE: '1行目\n2行目',
    SAVED_SEARCH: '第一候補',
    SAVED_EXACT: '999999999999999999.99',
    SAVED_CODE: '2',
    SAVED_UNKNOWN: 'keep hidden',
  });
  expect(errors).toEqual([]);
});

test('hidden-tab required validation reaches the server, reveals the error tab and retries without losing protected negatives or textarea text', async ({
  page,
}) => {
  const f = recordControlsFixture('ReviewFixes');
  const note = f.table.fields.find((field) => field.id === 'NOTE')!;
  note.nullable = false;
  note.attributes.TypeOptions = 'DIAL'; // VARCHAR dispatches to textarea, not a dial text field.
  f.table.fields.find((field) => field.id === 'EXACT')!.attributes = {
    TypeOptions: '',
    NoUpdate: 'T',
  };
  f.root.scripts[0]!.text += `var saved=instance.createTableOperator('Select','${f.table.id}');saved.addKeyValue('ID','A');saved.next();
    ['TITLE','NOTE','EXACT'].forEach(function(id){instance.returnMap.put('SAVED_'+id,saved.getValueOf(id));});`;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '必須タブと保護値の回帰' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  const applied = await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  const seeded = await page.request.post(base + '/execute/' + f.form.id + '/records', {
    data: {
      definitionRevision: 1,
      values: {
        ID: 'A',
        TITLE: 'before',
        STATE: 'new',
        NOTE: '初期メモ',
        EXACT: '-999999999999999999.99',
      },
    },
  });
  expect(seeded.ok(), await seeded.text()).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  await expect(dialog.getByLabel('正確な金額', { exact: true })).toBeDisabled();
  await dialog.getByLabel('件名', { exact: true }).fill('accepted');
  await dialog.getByRole('tab', { name: '連絡先', exact: true }).click();
  await dialog.getByLabel('複数行', { exact: true }).fill('');
  await dialog.getByRole('tab', { name: '日付と数値', exact: true }).click();
  await expect(dialog.getByLabel('複数行', { exact: true })).toBeHidden();
  await expect(dialog.getByLabel('複数行', { exact: true })).toHaveAttribute('required', '');
  const saveResponse = () =>
    page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().method() === 'POST' &&
        response.request().postDataJSON()?.action === 'save',
    );
  const rejected = saveResponse();
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  const rejectedState = await (await rejected).json();
  expect(rejectedState.status).toBe('waiting');
  expect(rejectedState.pending.dialog.tab).toBe('extra');
  await expect(dialog.getByRole('alert').first()).toContainText('複数行');
  await expect(dialog.getByRole('tab', { name: '連絡先', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(dialog.getByLabel('複数行', { exact: true })).toBeVisible();
  await expect(dialog.getByLabel('件名', { exact: true })).toHaveValue('accepted');
  const raw = '修正したメモ\n電話 (03) 1234-5678';
  await dialog.getByLabel('複数行', { exact: true }).fill(raw);
  await dialog.getByRole('tab', { name: '状態と候補', exact: true }).click();
  await expect(dialog.getByLabel('正確な金額', { exact: true })).toHaveValue(
    '-999999999999999999.99',
  );
  await page.reload();
  await expect(dialog.getByRole('tab', { name: '状態と候補', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const accepted = saveResponse();
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  const saved = await (await accepted).json();
  expect(saved.status, saved.error).toBe('completed');
  expect(saved.result).toMatchObject({
    SAVED_TITLE: 'accepted',
    SAVED_NOTE: raw,
    SAVED_EXACT: '-999999999999999999.99',
  });
  await expect(dialog).toHaveCount(0);
});

test('FOR BIT DATA Base64 inputs remain editable and use shared validation before byte-exact save', async ({
  page,
}) => {
  const f = recordControlsFixture('ScalarBinary');
  f.table.scripts = [];
  const fields = [
    { id: 'FIXED_BIN', type: 'CHAR FOR BIT DATA', size: 2, value: 'AP8=', invalid: 'AA==' },
    { id: 'BIN', type: 'VARCHAR FOR BIT DATA', size: 4, value: '/wEC', invalid: 'bad base64' },
    {
      id: 'LONG_BIN',
      type: 'LONG VARCHAR FOR BIT DATA',
      size: 8,
      value: 'AAECAwQFBgc=',
      invalid: 'AAECAwQFBgcICQ==',
    },
  ];
  for (const field of fields) {
    f.table.fields.push({ ...newField(field.id, field.id), type: field.type, size: field.size });
    f.form.fields.push({
      source: f.table.id + '.' + field.id,
      caption: '',
      visible: true,
      options: '',
      tab: 'extra',
    });
  }
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Base64スカラーの回帰' } })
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
  expect(
    (
      await page.request.post(base + '/execute/' + f.form.id + '/records', {
        data: { definitionRevision: 1, values: { ID: 'A', TITLE: 'before', STATE: 'new' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  await dialog.getByRole('tab', { name: '連絡先', exact: true }).click();
  for (const field of fields) {
    const input = dialog.getByLabel(field.id, { exact: true });
    await expect(input).toBeEnabled();
    await expect(input).toHaveAttribute('placeholder', 'Base64');
    await input.fill(field.invalid);
  }
  await expect(dialog.getByText('バイナリ入出力はファイルサービスへの接続待ちです。')).toHaveCount(
    0,
  );
  for (const field of fields) {
    await dialog.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(dialog.getByRole('alert').first()).toContainText(field.id);
    await expect(dialog.getByLabel(field.id, { exact: true })).toHaveValue(field.invalid);
    await dialog.getByLabel(field.id, { exact: true }).fill(field.value);
  }
  await dialog.getByRole('tab', { name: '日付と数値', exact: true }).click();
  await page.reload();
  for (const field of fields)
    await expect(dialog.getByLabel(field.id, { exact: true })).toHaveValue(field.value);
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const saved = await (await page.request.get(base + '/execute/' + f.form.id + '/records')).json();
  expect(saved.records[0].values).toMatchObject(
    Object.fromEntries(fields.map((field) => [f.table.id + '.' + field.id, field.value])),
  );
});

test('native imported tab fields and unknown attributes survive editor changes, persistence and the same record UI', async ({
  page,
}) => {
  const xml = `<System Name="Imported"><Table ID="Any" Name="Any"><Field ID="ID" Name="番号" Type="CHAR" Size="10" Nullable="F"/><Field ID="MONTH" Name="年月" Type="CHAR" Size="6" TypeOptions="YMONTH"/><Field ID="NOTE" Name="メモ" Type="VARCHAR" Size="500"/><Key Type="PK" Fields="ID"/></Table><Function ID="FORM" Name="取込単票" Type="XF200" PrimaryTable="Any"><Field Order="010" DataSource="Any.ID" Future="main"/><Tab Order="020" Caption="メモ" Future="tab"><TabField Order="010" DataSource="Any.NOTE" FieldOptions="ROWS(4),COMMENT(元の案内)" Future="field"/></Tab><Tab Order="010" Caption="年月"><TabField Order="010" DataSource="Any.MONTH"/></Tab></Function><Menu ID="M" Name="Menu"><Option Index="0" FunctionID="FORM"/></Menu></System>`;
  const imported = importLegacyFiles({
    name: 'Imported',
    files: [{ name: 'controls.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    imported.bundle,
    Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
  );
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '取込タブ' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByLabel('タブ 2 の名前', { exact: true }).fill('案内');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
    .toBe(2);
  await page.reload();
  await expect(page.getByLabel('タブ 2 の名前', { exact: true })).toHaveValue('案内');
  const persisted = await (await page.request.get(base + '/application')).json();
  expect(persisted.definition.documents[0].functions[0].tabs[1].attributes).toMatchObject({
    Future: 'tab',
  });
  expect(persisted.definition.documents[0].functions[0].fields[2].attributes).toMatchObject({
    Future: 'field',
    FieldOptions: 'ROWS(4),COMMENT(元の案内)',
  });
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /^取込単票(?:を登録)?$/ });
  await expect(dialog.getByRole('tab')).toHaveText(['年月', '案内']);
  await dialog.getByLabel('番号', { exact: true }).fill('native');
  await dialog.getByRole('textbox', { name: '年月', exact: true }).fill('2027-01');
  await dialog.getByRole('tab', { name: '案内', exact: true }).click();
  await dialog.getByLabel('メモ', { exact: true }).fill('保存するメモ');
  await expect(dialog.getByText('元の案内', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
  await page.reload();
  await expect(dialog.getByRole('tab', { name: '案内', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(dialog.getByLabel('メモ', { exact: true })).toHaveValue('保存するメモ');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const records = await (await page.request.get(base + '/execute/FORM/records')).json();
  expect(records.records[0].values).toMatchObject({
    'Any.MONTH': '202701',
    'Any.NOTE': '保存するメモ',
  });
});
