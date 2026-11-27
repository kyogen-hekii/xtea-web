import { recordSeedHeaders } from './support/record-seed';
import { expect, test, type Locator, type Page } from './support/owner-test';
import { detailCallEditorFixture } from '../fixtures/detail-call-editor';
import { chooseFiles, reloadSettled, startAndSettle } from './support/settle';

const CALL_BOX = '明細行の選択時の動作';
const TARGET = '明細から開く機能ID';

/** <input list> の暗黙ロールは combobox。 */
const callTarget = (group: Locator) => group.getByRole('combobox', { name: TARGET });

async function setup(
  page: Page,
  name: string,
  mutate?: (m: ReturnType<typeof detailCallEditorFixture>) => void,
) {
  const m = detailCallEditorFixture();
  mutate?.(m);
  const { project } = await (await page.request.post('/api/projects', { data: { name } })).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: m.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: m.document.id },
  });
  await page.request.post(base + '/execute/' + m.edit.id + '/records', {
    headers: recordSeedHeaders(),
    data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: '呼出の親' } },
  });
  await page.request.post(base + '/execute/' + m.prefix + '_TASK_EDIT/records', {
    headers: recordSeedHeaders(),
    data: {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'row task' },
    },
  });
  await page.request.post(base + '/execute/' + m.prefix + '_NOTE_EDIT/records', {
    headers: recordSeedHeaders(),
    data: { definitionRevision: 1, values: { DAY: '2026-09-20', REF: 'A', TEXT: 'memo1' } },
  });
  return { m, base, projectId: project.id as string };
}

async function openDetailCall(page: Page, projectId: string, headerId: string, detailName: string) {
  await page.goto('/#/projects/' + projectId + '/editor');
  await page.getByRole('button', { name: new RegExp(headerId) }).click();
  return page
    .getByRole('region', { name: detailName, exact: true })
    .getByRole('group', { name: CALL_BOX, exact: true });
}

/** Waits until the run log shows the marker, then returns the full log text of the run. */
async function logContaining(page: Page, marker: string) {
  let text = '';
  await expect
    .poll(async () => {
      text = (await page.getByRole('log').textContent()) ?? '';
      return text;
    })
    .toContain(marker);
  return text;
}

async function applyDefinition(page: Page) {
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
}

async function savedRevision(page: Page, base: string) {
  return (await (await page.request.get(base + '/application')).json()) as {
    revision: number;
    issues: { target: string; message: string }[];
    definition: {
      documents: {
        functions: {
          id: string;
          details: {
            id: string;
            name: string;
            table: string;
            attributes: Record<string, string>;
          }[];
        }[];
      }[];
    };
  };
}

test('editor-set row call keeps keys, columns and additional parms through save, apply and run', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { m, base, projectId } = await setup(page, '明細呼出の定義編集');

  // まず既定(KEYS)のまま、既存の共通実行で子呼出を通す。
  await page.goto('/#/projects/' + projectId + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(header.getByText('row task', { exact: true })).toBeVisible();
  await header.getByRole('button', { name: '行の処理を開く', exact: true }).click();
  await header.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(header).toHaveCount(0);
  const keysLog = await logContaining(page, 'child=');
  // KEYS: 主キーが無修飾フィールドIDで渡り、行カラムは渡らない。
  expect(keysLog).toContain('"SEQ":1');
  expect(keysLog).toContain('"YEAR":2026');
  expect(keysLog).not.toContain(m.prefix + '_TASK.SEQ');

  // Editor: 現在の属性が「機能を起動」＋KEYS既定として読める。
  let call = await openDetailCall(page, projectId, m.header.id, '明細定義 1');
  await expect(call.getByRole('radio', { name: '機能を起動' })).toBeChecked();
  await expect(callTarget(call)).toHaveValue(m.child.id);
  await expect(call.getByRole('radio', { name: 'KEYS（主キー）' })).toBeChecked();

  // COLUMNS＋追加の固定パラメータへ編集し、保存→再読込で保持を確認する。
  await call.getByRole('radio', { name: 'COLUMNS（全カラム）' }).check();
  await call
    .getByRole('textbox', { name: '追加の固定パラメータ' })
    .fill('INSTANCE_MODE:INQ;FROM:EDITOR');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect.poll(async () => (await savedRevision(page, base)).revision).toBe(2);
  await reloadSettled(page);
  call = await openDetailCall(page, projectId, m.header.id, '明細定義 1');
  await expect(call.getByRole('radio', { name: 'COLUMNS（全カラム）' })).toBeChecked();
  await expect(call.getByRole('textbox', { name: '追加の固定パラメータ' })).toHaveValue(
    'INSTANCE_MODE:INQ;FROM:EDITOR',
  );
  await applyDefinition(page);

  // 未適用の編集は実行へ漏れない: 保存せず書き換えても、適用済みの値が渡る。
  await page.getByRole('link', { name: '画面・ルールを設計' }).click();
  await page.getByRole('button', { name: new RegExp(m.header.id) }).click();
  await call.getByRole('textbox', { name: '追加の固定パラメータ' }).fill('FROM:DRAFT');
  await page.getByRole('link', { name: 'アプリを実行' }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  await expect(header.getByText('row task', { exact: true })).toBeVisible();
  await header.getByRole('button', { name: '行の処理を開く', exact: true }).click();
  await header.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(header).toHaveCount(0);
  const columnsLog = await logContaining(page, '"FROM":"EDITOR"');
  // COLUMNS: 行カラムがデータソース名で渡り、見出し項目がエイリアス_項目IDで補われる。
  expect(columnsLog).toContain('"' + m.prefix + '_TASK.SEQ":1');
  expect(columnsLog).toContain('"' + m.prefix + '_PROJECT_TENANT":"2026"');
  expect(columnsLog).toContain('"INSTANCE_MODE":"INQ"');
  expect(columnsLog).not.toContain('FROM:DRAFT');
  expect(columnsLog).not.toContain('"SEQ":1');
  expect(errors).toEqual([]);
});

test('editor-set row return returns the row to the caller and closes the frame with code 00', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { m, base, projectId } = await setup(page, '明細行返信の定義編集');

  const call = await openDetailCall(page, projectId, m.header.id, '明細定義 2');
  await call.getByRole('radio', { name: '起動元に返す' }).check();
  // 原典と同じく、返す側では機能ID・交換値・追加パラメータの入力が無効になる。
  await expect(callTarget(call)).toBeDisabled();
  await expect(call.getByRole('radio', { name: 'KEYS（主キー）' })).toBeDisabled();
  await expect(call.getByRole('textbox', { name: '追加の固定パラメータ' })).toBeDisabled();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect.poll(async () => (await savedRevision(page, base)).revision).toBe(2);
  await reloadSettled(page);
  await page.getByRole('button', { name: new RegExp(m.header.id) }).click();
  await expect(
    page
      .getByRole('region', { name: '明細定義 2', exact: true })
      .getByRole('group', { name: CALL_BOX, exact: true })
      .getByRole('radio', { name: '起動元に返す' }),
  ).toBeChecked();
  await applyDefinition(page);

  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await header.getByRole('tab').nth(1).click();
  await header.getByRole('button', { name: 'この行で閉じて戻る', exact: true }).click();
  await expect(header).toHaveCount(0);
  const log = await logContaining(page, 'row RC=[00]');
  expect(log).toContain('row TEXT=[memo1]');
  expect(log).toContain('row CODE=[A]');
  expect(errors).toEqual([]);
});

test('unknown stored targets and exchange values are kept with warnings and NONE disables rows', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { m, base, projectId } = await setup(page, '明細選択の保持と選択禁止', (m) => {
    // 旧XML取込を想定した、未対応・存在しない指定を事前に置く。
    m.header.details[0]!.attributes.DetailFunction = 'NO_SUCH_FUNC,EXTRA:1';
    m.header.details[0]!.attributes.ParmType = 'FOO';
  });

  const call = await openDetailCall(page, projectId, m.header.id, '明細定義 1');
  await expect(callTarget(call)).toHaveValue('NO_SUCH_FUNC,EXTRA:1');
  // 未対応の交換値はどちらのラジオも選ばず、値と警告を表示する。
  await expect(call.getByRole('radio', { name: 'KEYS（主キー）' })).not.toBeChecked();
  await expect(call.getByRole('radio', { name: 'COLUMNS（全カラム）' })).not.toBeChecked();
  await expect(call.getByText(/の定義がありません/)).toBeVisible();
  await expect(call.getByText(/「,」以降の指定/)).toBeVisible();
  await expect(call.getByText(/未対応の指定/)).toBeVisible();

  // 明細2を選択禁止(NONE)へ変更して保存。未知の指定は書き換えられない。
  const detail2 = page.getByRole('region', { name: '明細定義 2', exact: true });
  await detail2.getByRole('radio', { name: '行を選択できない（NONE）' }).check();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect.poll(async () => (await savedRevision(page, base)).revision).toBe(2);
  const saved = await savedRevision(page, base);
  const headerFn = saved.definition.documents[0]!.functions.find((fn) => fn.id === m.header.id)!;
  expect(headerFn.details[0]!.attributes.DetailFunction).toBe('NO_SUCH_FUNC,EXTRA:1');
  expect(headerFn.details[0]!.attributes.ParmType).toBe('FOO');
  expect(headerFn.details[1]!.attributes.DetailFunction).toBe('NONE');

  await reloadSettled(page);
  await page.getByRole('button', { name: new RegExp(m.header.id) }).click();
  await expect(callTarget(call)).toHaveValue('NO_SUCH_FUNC,EXTRA:1');
  await expect(call.getByText(/実行ではKEYSとして扱います/)).toBeVisible();
  // 390pxでも明細選択時の設定が横にはみ出さない。
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await call.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 720 });

  await applyDefinition(page);
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await header.getByRole('tab').nth(1).click();
  // NONEのタブは行の開始操作も選択列も表示しない（サーバー拒否は既存単体試験が守る）。
  await expect(header.getByRole('button', { name: 'この行で閉じて戻る' })).toHaveCount(0);
  await expect(header.getByRole('button', { name: '行の処理を開く' })).toHaveCount(0);
  await expect(header.getByRole('columnheader', { name: '選択', exact: true })).toHaveCount(0);
  await expect(header.getByRole('columnheader', { name: '操作', exact: true })).toHaveCount(0);
  await header.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(header).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a NONE detail can be switched to a call in the editor and the new call reaches the run', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { m, base, projectId } = await setup(page, 'NONEから呼出への切替', (m) => {
    // 取込想定: 明細1は別の呼出先、明細2は選択禁止(NONE)。
    m.header.details[0]!.attributes.DetailFunction = m.edit.id;
    m.header.details[1]!.attributes.DetailFunction = 'NONE';
  });

  const call2 = await openDetailCall(page, projectId, m.header.id, '明細定義 2');
  await expect(call2.getByRole('radio', { name: '行を選択できない（NONE）' })).toBeChecked();
  // NONEから「機能を起動」へ: 入力は空のまま有効化され、勝手に既存機能を選ばない。
  await call2.getByRole('radio', { name: '機能を起動' }).check();
  const target = callTarget(call2);
  await expect(target).toBeEnabled();
  await expect(target).toHaveValue('');
  await expect(call2.getByRole('radio', { name: 'KEYS（主キー）' })).toBeChecked();
  await expect(call2.getByText(/NONE）になります/)).toBeVisible();
  await target.fill(m.child.id);
  await expect(call2.getByText(/NONE）になります/)).toHaveCount(0);
  await call2.getByRole('textbox', { name: '追加の固定パラメータ' }).fill('FROM:SWITCH');
  // 状態は明細ごとに分かれ、明細1の呼出先と混線しない。
  const call1 = page
    .getByRole('region', { name: '明細定義 1', exact: true })
    .getByRole('group', { name: CALL_BOX, exact: true });
  await expect(callTarget(call1)).toHaveValue(m.edit.id);
  // 機能を切り替えて戻っても、編集中の定義の値がそのまま出る。
  await page.getByRole('button', { name: new RegExp(m.root.id) }).click();
  await page.getByRole('button', { name: new RegExp(m.header.id) }).click();
  await expect(call2.getByRole('radio', { name: '機能を起動' })).toBeChecked();
  await expect(target).toHaveValue(m.child.id);
  await expect(call2.getByRole('textbox', { name: '追加の固定パラメータ' })).toHaveValue(
    'FROM:SWITCH',
  );

  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect.poll(async () => (await savedRevision(page, base)).revision).toBe(2);
  await reloadSettled(page);
  const reopened = await openDetailCall(page, projectId, m.header.id, '明細定義 2');
  await expect(reopened.getByRole('radio', { name: '機能を起動' })).toBeChecked();
  await expect(callTarget(reopened)).toHaveValue(m.child.id);
  await expect(reopened.getByRole('textbox', { name: '追加の固定パラメータ' })).toHaveValue(
    'FROM:SWITCH',
  );
  await applyDefinition(page);

  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await header.getByRole('tab').nth(1).click();
  // NONEだった明細が、Editorで設定した呼出を持つことを実行で確認する。
  await header.getByRole('button', { name: '行の処理を開く', exact: true }).click();
  await header.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(header).toHaveCount(0);
  const log = await logContaining(page, '"DAY":"2026-09-20"');
  expect(log).toContain('"FROM":"SWITCH"');
  expect(errors).toEqual([]);
});

test('a returning detail can be switched to a call and the target can be retyped before apply', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { m, base, projectId } = await setup(page, '行返信から呼出への切替', (m) => {
    m.header.details[1]!.attributes.DetailFunction = '';
  });

  const call2 = await openDetailCall(page, projectId, m.header.id, '明細定義 2');
  await expect(call2.getByRole('radio', { name: '起動元に返す' })).toBeChecked();
  await call2.getByRole('radio', { name: '機能を起動' }).check();
  const target = callTarget(call2);
  await expect(target).toBeEnabled();
  // 入力を空に戻しても「機能を起動」のまま編集を続けられる（空の保存はNONEになる警告のみ）。
  await target.fill(m.child.id);
  await target.fill('');
  await expect(call2.getByRole('radio', { name: '機能を起動' })).toBeChecked();
  await expect(target).toBeEnabled();
  await expect(call2.getByText(/NONE）になります/)).toBeVisible();
  await target.fill(m.child.id);
  await expect(call2.getByText(/NONE）になります/)).toHaveCount(0);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect.poll(async () => (await savedRevision(page, base)).revision).toBe(2);
  await reloadSettled(page);
  const reopened = await openDetailCall(page, projectId, m.header.id, '明細定義 2');
  await expect(reopened.getByRole('radio', { name: '機能を起動' })).toBeChecked();
  await expect(callTarget(reopened)).toHaveValue(m.child.id);
  await applyDefinition(page);

  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await header.getByRole('tab').nth(1).click();
  await header.getByRole('button', { name: '行の処理を開く', exact: true }).click();
  await header.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(header).toHaveCount(0);
  await logContaining(page, '"DAY":"2026-09-20"');
  expect(errors).toEqual([]);
});

test('replacing a detail table clears its remembered target without treating edits or save as replacement', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { m, base, projectId } = await setup(page, '明細テーブル置換で一時入力を破棄', (m) => {
    const detail = m.header.details[1]!;
    detail.attributes.DetailFunction = '';
    delete detail.attributes.ParmType;
    delete detail.attributes.ParmAdditional;
  });

  const panel = page.getByRole('region', { name: '明細定義 2', exact: true });
  const call = await openDetailCall(page, projectId, m.header.id, '明細定義 2');
  const target = callTarget(call);

  // A hidden call target remains useful while editing the same logical detail. Ordinary text
  // editing and replacing the draft object with the save response are not target replacement.
  await call.getByRole('radio', { name: '機能を起動' }).check();
  await target.fill(m.child.id);
  await call.getByRole('radio', { name: '起動元に返す' }).check();
  await panel.getByRole('textbox', { name: '明細名' }).fill('一時呼出を保持する明細');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect.poll(async () => (await savedRevision(page, base)).revision).toBe(2);
  await call.getByRole('radio', { name: '機能を起動' }).check();
  await expect(target).toHaveValue(m.child.id);
  await call.getByRole('radio', { name: '起動元に返す' }).check();

  // Changing the table calls newDetail with the same detail ID. It replaces the logical target,
  // so the old table's transient call ID must not be resurrected into the new detail.
  const replacementTable = m.prefix + '_TASK';
  await panel
    .getByRole('combobox', { name: '明細テーブル', exact: true })
    .selectOption(replacementTable);
  await expect(panel.getByRole('combobox', { name: '明細テーブル', exact: true })).toHaveValue(
    replacementTable,
  );
  await expect(call.getByRole('radio', { name: '起動元に返す' })).toBeChecked();
  await call.getByRole('radio', { name: '機能を起動' }).check();
  await expect(target).toBeEnabled();
  await expect(target).toHaveValue('');

  // Persist the replacement and prove the stale ID was not merely hidden in the UI.
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect.poll(async () => (await savedRevision(page, base)).revision).toBe(3);
  const saved = await savedRevision(page, base);
  const replaced = saved.definition.documents[0]!.functions.find(
    (fn) => fn.id === m.header.id,
  )!.details.find((detail) => detail.id === 'notes')!;
  expect(replaced.table).toBe(replacementTable);
  expect(replaced.attributes.DetailFunction).toBe('NONE');
  expect(replaced.attributes.DetailFunction).not.toBe(m.child.id);
  expect(errors).toEqual([]);
});

test('re-importing the same definition discards a remembered call target', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { m, base, projectId } = await setup(page, '同一取込で一時入力を破棄', (m) => {
    m.header.details[1]!.attributes.DetailFunction = 'NONE';
  });

  const call2 = await openDetailCall(page, projectId, m.header.id, '明細定義 2');
  await expect(call2.getByRole('radio', { name: '行を選択できない（NONE）' })).toBeChecked();
  // 呼出先を入力してからNONEへ戻す。入力値は保存済み属性には残っていない。
  await call2.getByRole('radio', { name: '機能を起動' }).check();
  const target = callTarget(call2);
  await target.fill(m.child.id);
  await call2.getByRole('radio', { name: '行を選択できない（NONE）' }).check();
  await expect(call2.getByRole('radio', { name: '行を選択できない（NONE）' })).toBeChecked();

  // 同じ内容・同じIDの定義を再取込する。破棄した一時入力を復活させてはいけない。
  const saved = (await (await page.request.get(base + '/application')).json()).definition;
  page.once('dialog', (dialog) => dialog.accept());
  await chooseFiles(page.getByLabel('Web定義をインポート', { exact: true }), {
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(saved)),
  });
  await expect(page.getByText('定義を読み込みました。')).toBeVisible();
  await call2.getByRole('radio', { name: '機能を起動' }).check();
  await expect(target).toBeEnabled();
  await expect(target).toHaveValue('');

  // 新しい下書きへの書込みは、この画面から入れた値だけであること。
  await target.fill(m.child.id);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect.poll(async () => (await savedRevision(page, base)).revision).toBe(2);
  await reloadSettled(page);
  const reopened = await openDetailCall(page, projectId, m.header.id, '明細定義 2');
  await expect(callTarget(reopened)).toHaveValue(m.child.id);
  expect(errors).toEqual([]);
});

test('re-importing the same NONE definition discards an empty call edit', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { m, base, projectId } = await setup(page, '同一NONE取込で空編集を破棄', (m) => {
    m.header.details[1]!.attributes.DetailFunction = 'NONE';
  });

  const call2 = await openDetailCall(page, projectId, m.header.id, '明細定義 2');
  // 値を入れないまま呼出編集だけを開始する。
  await call2.getByRole('radio', { name: '機能を起動' }).check();
  await expect(callTarget(call2)).toBeEnabled();

  const saved = (await (await page.request.get(base + '/application')).json()).definition;
  page.once('dialog', (dialog) => dialog.accept());
  await chooseFiles(page.getByLabel('Web定義をインポート', { exact: true }), {
    name: 'definition.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(saved)),
  });
  await expect(page.getByText('定義を読み込みました。')).toBeVisible();
  // 取込済みのNONEがそのまま表示され、呼出編集は破棄される。
  await expect(call2.getByRole('radio', { name: '行を選択できない（NONE）' })).toBeChecked();
  await expect(callTarget(call2)).toBeDisabled();

  // 改めて設定すれば通常どおり保存・適用できる。
  await call2.getByRole('radio', { name: '機能を起動' }).check();
  await callTarget(call2).fill(m.child.id);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect.poll(async () => (await savedRevision(page, base)).revision).toBe(2);
  await reloadSettled(page);
  const reopened = await openDetailCall(page, projectId, m.header.id, '明細定義 2');
  await expect(reopened.getByRole('radio', { name: '機能を起動' })).toBeChecked();
  await expect(callTarget(reopened)).toHaveValue(m.child.id);
  expect(errors).toEqual([]);
});

test('a comma-prefixed call target keeps the raw value and calls the first ID at runtime', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { m, base, projectId } = await setup(page, 'カンマ付き呼出先', (m) => {
    m.header.details[1]!.attributes.DetailFunction = m.child.id + ',EXTRA:2';
  });

  const call2 = await openDetailCall(page, projectId, m.header.id, '明細定義 2');
  const target = callTarget(call2);
  await expect(target).toHaveValue(m.child.id + ',EXTRA:2');
  // 最初のIDは存在するため未定義の誤診断は出さず、カンマ以降の注意のみ。
  await expect(call2.getByText(/の定義がありません/)).toHaveCount(0);
  await expect(call2.getByText(/「,」以降の指定/)).toBeVisible();
  // 保存を有効化するため、呼出先とは無関係な編集（追加パラメータ）を行う。
  await call2.getByRole('textbox', { name: '追加の固定パラメータ' }).fill('FROM:PRESERVE');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect.poll(async () => (await savedRevision(page, base)).revision).toBe(2);
  const saved = await savedRevision(page, base);
  expect(
    saved.definition.documents[0]!.functions.find((fn) => fn.id === m.header.id)!.details[1]!
      .attributes.DetailFunction,
  ).toBe(m.child.id + ',EXTRA:2');
  // 実行診断（modelのwarning）でも未定義として扱わない。
  expect(saved.issues.some((issue) => issue.message.includes('明細から開く機能がありません'))).toBe(
    false,
  );
  await reloadSettled(page);
  const reopened = await openDetailCall(page, projectId, m.header.id, '明細定義 2');
  // 生値と、今回入れた追加パラメータの両方が保存・再読込で保持される。
  await expect(callTarget(reopened)).toHaveValue(m.child.id + ',EXTRA:2');
  await expect(reopened.getByRole('textbox', { name: '追加の固定パラメータ' })).toHaveValue(
    'FROM:PRESERVE',
  );
  await applyDefinition(page);

  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await header.getByRole('tab').nth(1).click();
  // 実行は最初のIDで呼び、生値も追加パラメータも適用後の実行まで保持される。
  await header.getByRole('button', { name: '行の処理を開く', exact: true }).click();
  await header.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(header).toHaveCount(0);
  const log = await logContaining(page, 'child=');
  expect(log).toContain('"FROM":"PRESERVE"');
  expect(errors).toEqual([]);
});
