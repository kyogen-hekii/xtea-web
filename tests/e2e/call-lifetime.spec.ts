import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { test, expect, type Page } from './support/runtime-test';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { delayNextReportBootstrap, reloadReportWait } from './support/report-lifetime';
import { acknowledgeAggregateCancellation } from './support/aggregate-cancellation';
import { readRecords } from './support/read-records';
import type { TransactionReportKind } from '../fixtures/report-transactions';
import type { ExecutionState } from '@xtea/model';
import { openDatabase } from '../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import {
  aggregateCallLifetimeFixture,
  type AggregateCallPhase,
  type AggregateChildEnding,
} from '../fixtures/aggregate-call-lifetime';
import { callLifetimeFixture } from '../fixtures/call-lifetime';
import {
  reportCallLifetimeFixture,
  type ReportChildEnding,
  type ReportParentEnding,
} from '../fixtures/report-call-lifetime';
import { inspectPdf } from '../fixtures/pdf-inspection';
import {
  configureAggregateCancellation,
  retainedOwnerLifetimeFixture,
} from '../fixtures/retained-owner-lifetime';
import { reloadSettled, settled, startAndSettle } from './support/settle';

async function setupReportLifetime(
  page: Page,
  ending: ReportChildEnding,
  parentEnding: ReportParentEnding = 'success',
  kind: TransactionReportKind = 'XF290',
) {
  const f = reportCallLifetimeFixture(
    'BrowserReport' + ending.replaceAll('-', '') + parentEnding,
    ending,
    parentEnding,
    ending === '99' || kind === 'XF390-modern',
    '',
    false,
    kind,
  );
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
  expect(
    (
      await page.request.post(base + '/execute/' + f.record.id + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', KEY: 'one', TITLE: 'before' } },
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
            values: { ORG: '2026', OWNER: 'one', SEQ: '1', TEXT: 'before row' },
          },
        })
      ).ok(),
    ).toBe(true);
  const raw = () => {
    const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      return {
        tables: [f.table, f.lookup, ...(f.detailTable ? [f.detailTable] : [])].map((t) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, f.document.id, t.id)) + ' ORDER BY 1,2',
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
  const open = async (fn = f.report) => {
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: new RegExp(fn.name) }).click();
    if (fn.type === 'XF200') await page.getByRole('button', { name: '編集', exact: true }).click();
    else await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  };
  const child = async () => {
    if (ending === 'save' || ending === 'cancel') {
      const dialog = page.getByRole('dialog', { name: f.grandchild.name, exact: true });
      await expect(dialog).toBeVisible();
      await reloadReportWait(page, f.grandchild.name);
      await expect(dialog.getByLabel('Code', { exact: true })).toBeEnabled();
      if (ending === 'save') {
        await dialog.getByLabel('Code', { exact: true }).fill('SAVED');
        await dialog.getByLabel('Label', { exact: true }).fill('durable');
        await dialog.getByRole('button', { name: '保存する', exact: true }).click();
      } else await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
    } else {
      const dialog = page.getByRole('dialog', { name: 'Lifetime child wait', exact: true });
      await expect(dialog).toBeVisible();
      await reloadReportWait(page, 'Lifetime child wait');
      await expect(dialog.getByRole('button', { name: '確定', exact: true })).toBeEnabled();
      await dialog.getByRole('button', { name: '確定', exact: true }).click();
    }
  };
  return { f, base, raw, open, child };
}

async function answerReportLifetime(page: Page) {
  const input = page.getByRole('dialog', { name: 'Report lifetime input', exact: true });
  await expect(input).toBeVisible();
  await reloadReportWait(page, 'Report lifetime input');
  await expect(input.getByLabel('Lifetime answer', { exact: true })).toBeEnabled();
  await input.getByLabel('Lifetime answer', { exact: true }).fill('browser answer');
  await input.getByRole('button', { name: '確定', exact: true }).click();
}

async function finishReportLifetime(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Report lifetime continuation', exact: true });
  await expect(dialog).toBeVisible();
  await reloadReportWait(page, 'Report lifetime continuation');
  await expect(dialog.getByRole('button', { name: '確定', exact: true })).toBeEnabled();
  const response = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' && /\/runs\/[^/]+\/reply$/.test(new URL(r.url()).pathname),
  );
  await dialog.getByRole('button', { name: '確定', exact: true }).click();
  return (await response).json();
}

for (const ending of ['save', 'cancel', '99', 'committed-error'] as const)
  test(`R29 ordinary XF290 ${ending}: reload at input, nested child and continuation retains the VM and real shared checkpoints`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const t = await setupReportLifetime(page, ending);
    const before = t.raw();
    await t.open();
    await answerReportLifetime(page);
    await t.child();
    const continuation = page.getByRole('dialog', {
      name: 'Report lifetime continuation',
      exact: true,
    });
    await expect(continuation).toBeVisible();
    const checkpoint = t.raw();
    if (ending === 'cancel' || ending === '99') expect(checkpoint).toEqual(before);
    else
      expect(checkpoint.tables[1]!.map((r) => r.CODE)).toEqual(
        ending === 'save'
          ? ['CHILD_BEFORE', 'REPORT_BEFORE', 'SAVED']
          : ['CHILD_BEFORE', 'REPORT_BEFORE'],
      );
    const done = await finishReportLifetime(page);
    // XF000.java:349–357,579–627 returns99 and resumes the report, whose
    // definition explicitly overrides00 and writes REPORT_TAIL afterwards.
    if (ending === 'committed-error')
      expect(done.logs.join(' ')).toContain('lifetime child failure');
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({
      RETURN_CODE: '00',
      TURNS: 1,
      HELD: 'retained draft',
      ANSWER: 'browser answer',
      CHILD_CODE: ending === 'save' ? '10' : ending === 'cancel' ? '11' : '99',
    });
    const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
    await expect(link).toBeVisible();
    const pdf = await page.request.get((await link.getAttribute('href'))!);
    expect((await inspectPdf(await pdf.body())).text).toContain('retained draft');
    const after = t.raw();
    expect(after.tables[0]).toEqual(before.tables[0]);
    expect(after.tables[1]!.map((r) => r.CODE)).toEqual(
      ending === 'save'
        ? ['CHILD_BEFORE', 'REPORT_BEFORE', 'REPORT_TAIL', 'SAVED']
        : ending === 'cancel' || ending === 'committed-error'
          ? ['CHILD_BEFORE', 'REPORT_BEFORE', 'REPORT_TAIL']
          : ['REPORT_TAIL'],
    );
    expect(after.history.slice(0, checkpoint.history.length)).toEqual(checkpoint.history);
    expect(after.versions.slice(0, checkpoint.versions.length)).toEqual(checkpoint.versions);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(errors).toEqual([]);
  });

test('R29 ordinary report normal99 after a saved nested child returns normally with its rendered PDF, without another commit', async ({
  page,
}) => {
  const t = await setupReportLifetime(page, 'save', '99');
  await t.open();
  await answerReportLifetime(page);
  await t.child();
  await expect(
    page.getByRole('dialog', { name: 'Report lifetime continuation', exact: true }),
  ).toBeVisible();
  const checkpoint = t.raw();
  const done = await finishReportLifetime(page);
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toMatchObject({ RETURN_CODE: '99', TURNS: 1, ANSWER: 'browser answer' });
  expect(done.commits).toBe(1);
  expect(t.raw()).toEqual(checkpoint);
  const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
  await expect(link).toBeVisible();
  expect(
    (await inspectPdf(await (await page.request.get((await link.getAttribute('href'))!)).body()))
      .text,
  ).toContain('retained draft');
});

test('R29 ordinary XF000 caller cancellation after recovered report close preserves child/report checkpoints but discards its uncommitted tail', async ({
  page,
}) => {
  const t = await setupReportLifetime(page, 'save');
  await t.open(t.f.root);
  await answerReportLifetime(page);
  await t.child();
  const parent = await finishReportLifetime(page);
  expect(parent.pending?.dialog.title, parent.error).toBe('Caller after report');
  expect(parent.commits).toBe(2);
  const checkpoint = t.raw();
  await reloadSettled(page);
  const caller = page.getByRole('dialog', { name: 'Caller after report', exact: true });
  await expect(caller.getByRole('button', { name: 'キャンセル', exact: true })).toBeEnabled();
  // Use the active modal's cancellation; the outside stop control is behind it.
  // The fixture's caller explicitly converts this answer to a normal99 return.
  const stopped = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' && /\/runs\/[^/]+\/reply$/.test(new URL(r.url()).pathname),
  );
  await caller.getByRole('button', { name: 'キャンセル', exact: true }).click();
  const done = await (await stopped).json();
  expect(done.status, done.error).toBe('completed');
  expect(done.result.RETURN_CODE).toBe('99');
  expect(done.commits).toBe(2);
  expect(t.raw()).toEqual(checkpoint);
  const active = await (await page.request.get(t.base + '/execute')).json();
  expect(active.session.attributes.callerBefore).toBe('pending');
  expect(active.session.attributes.reportTail).toBe('pending');
  expect(active.session.attributes.callerTail).toBe('discard');
  // The completed report's own receipt survives the enclosing XF000's 99.
  // Only the caller's uncommitted SQL/outputs can be discarded (S12f-reports).
  expect(done.outputs).toHaveLength(1);
  expect(done.outputs[0]).toMatchObject({
    mime: 'application/pdf',
    reportFunction: { id: t.f.report.id },
  });
  const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
  await expect(link).toHaveCount(1);
  await expect(link).toBeVisible();
  expect(await link.getAttribute('href')).toContain(done.outputs[0].id);
  const pdf = await page.request.get((await link.getAttribute('href'))!);
  expect(pdf.ok()).toBe(true);
  expect((await inspectPdf(await pdf.body())).text).toContain('retained draft');
});

for (const ending of ['cancel', 'committed-error'] as const)
  test(`R29 ordinary record button → report ${ending}: recovery returns to accepted parent draft without reread`, async ({
    page,
  }) => {
    const t = await setupReportLifetime(page, ending);
    await t.open(t.f.record);
    const parent = page.getByRole('dialog', {
      name: new RegExp('^' + t.f.record.name + '(?:を編集)?$'),
    });
    await parent.getByLabel('Title', { exact: true }).fill('accepted record draft');
    await parent.getByRole('button', { name: 'Call lifetime report', exact: true }).click();
    await answerReportLifetime(page);
    await t.child();
    const returned = await finishReportLifetime(page);
    expect(returned.pending?.dialog.kind, returned.error).toBe('record');
    await expect(parent.getByLabel('Title', { exact: true })).toHaveValue('accepted record draft');
    await parent.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(parent.getByLabel('Title', { exact: true })).toHaveValue('accepted record draft');
    const checkpoint = t.raw();
    await parent.getByRole('button', { name: '閉じる', exact: true }).last().click();
    await expect(parent).toBeHidden();
    expect(t.raw()).toEqual(checkpoint);
  });

async function finishReportDetails(page: Page, blocks: number, state: ExecutionState) {
  for (let block = 0; block < blocks; block++) {
    const input = page.getByRole('dialog', { name: 'Detail lifetime input', exact: true });
    await expect(input).toBeVisible();
    await reloadReportWait(page, 'Detail lifetime input');
    await expect(input.getByRole('button', { name: '確定', exact: true })).toBeEnabled();
    await input.getByRole('button', { name: '確定', exact: true }).click();
    await settled(page);
    const child = page.getByRole('dialog', { name: 'Detail child wait', exact: true });
    await expect(child).toBeVisible();
    await reloadReportWait(page, 'Detail child wait');
    await expect(child.getByRole('button', { name: '確定', exact: true })).toBeEnabled();
    const response = page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' && /\/runs\/[^/]+\/reply$/.test(new URL(r.url()).pathname),
    );
    await child.getByRole('button', { name: '確定', exact: true }).click();
    state = await (await response).json();
  }
  return state;
}

for (const kind of ['XF390-modern', 'XF390-legacy'] as const) {
  for (const ending of ['save', 'cancel', 'committed-error'] as const)
    test(`R29 ordinary ${kind}/${ending}: reload preserves header and independent block scopes through nested waits and real checkpoints`, async ({
      page,
      browser,
    }) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const t = await setupReportLifetime(page, ending, 'success', kind);
      const before = t.raw();
      await t.open();
      await answerReportLifetime(page);
      await t.child();
      await expect(
        page.getByRole('dialog', { name: 'Report lifetime continuation', exact: true }),
      ).toBeVisible();
      const checkpoint = t.raw();
      if (ending === 'cancel') expect(checkpoint).toEqual(before);
      else
        expect(checkpoint.tables[1]!.map((r) => r.CODE)).toEqual(
          ending === 'save'
            ? ['CHILD_BEFORE', 'REPORT_BEFORE', 'SAVED']
            : ['CHILD_BEFORE', 'REPORT_BEFORE'],
        );
      const delayedBootstrap =
        kind === 'XF390-modern' && ending === 'save'
          ? await delayNextReportBootstrap(page, t.base)
          : undefined;
      const done = await finishReportDetails(
        page,
        t.f.report.details.length,
        await finishReportLifetime(page),
      );
      if (delayedBootstrap) expect(delayedBootstrap()).toBe(1);
      // XF000.java:349–357,579–627: native99 resumes the retained report;
      // this fixture deliberately overrides00, so output/tail still complete.
      if (ending === 'committed-error')
        expect(done.logs.join(' ')).toContain('lifetime child failure');
      expect(done.status, done.error).toBe('completed');
      expect(done.result).toMatchObject({
        RETURN_CODE: '00',
        TURNS: 1,
        BLOCKS: t.f.report.details.length,
        HELD: 'retained draft',
        ANSWER: 'browser answer',
      });
      const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
      await expect(link).toBeVisible();
      const event = page.waitForEvent('download');
      await link.click();
      const download = await event;
      const pdf = await inspectPdf(readFileSync((await download.path())!));
      expect(pdf.text).toContain('retained draft');
      for (let block = 1; block <= t.f.report.details.length; block++)
        expect(pdf.text).toContain('retained row ' + block);
      const foreign = await browser.newContext();
      try {
        expect(
          (
            await foreign.request.get(new URL((await link.getAttribute('href'))!, page.url()).href)
          ).status(),
        ).toBe(404);
      } finally {
        await foreign.close();
      }
      expect(t.raw().tables[0]).toEqual(before.tables[0]);
      expect(t.raw().history.slice(0, checkpoint.history.length)).toEqual(checkpoint.history);
      expect(errors).toEqual([]);
    });

  test(`R29 ordinary XF200 → ${kind}: retained parent draft restores before download and a new launch never reuses the consumed report`, async ({
    page,
  }) => {
    const t = await setupReportLifetime(page, 'cancel', 'success', kind);
    await t.open(t.f.record);
    const parent = page.getByRole('dialog', {
      name: new RegExp('^' + t.f.record.name + '(?:を編集)?$'),
    });
    await parent.getByLabel('Title', { exact: true }).fill('accepted parent draft');
    await parent.getByRole('button', { name: 'Call lifetime report', exact: true }).click();
    await answerReportLifetime(page);
    await t.child();
    const restored = await finishReportDetails(
      page,
      t.f.report.details.length,
      await finishReportLifetime(page),
    );
    expect(restored.pending?.dialog.kind, restored.error).toBe('record');
    await expect(parent.getByLabel('Title', { exact: true })).toHaveValue('accepted parent draft');
    await reloadSettled(page);
    await expect(parent.getByLabel('Title', { exact: true })).toHaveValue('accepted parent draft');
    await parent.getByRole('button', { name: '入力を確認', exact: true }).click();
    const checkpoint = t.raw();
    await parent.getByRole('button', { name: '閉じる', exact: true }).last().click();
    await expect(parent).toBeHidden();
    const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
    await expect(link).toBeVisible();
    const event = page.waitForEvent('download');
    await link.click();
    expect((await inspectPdf(readFileSync((await (await event).path())!))).text).toContain(
      'retained row 1',
    );
    expect(t.raw()).toEqual(checkpoint);
    // Recovery uses a direct retained launcher. Select the ordinary function
    // again to consume that launch snapshot and return to its record picker.
    await page.getByRole('button', { name: new RegExp(t.f.record.name) }).click();
    const started = page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        new URL(r.url()).pathname === t.base + '/execute/' + t.f.record.id + '/start',
    );
    await page.getByRole('button', { name: '編集', exact: true }).click();
    expect((await (await started).json()).id).not.toBe(restored.id);
    await expect(parent.getByLabel('Title', { exact: true })).toHaveValue('before');
    await parent.getByRole('button', { name: '閉じる', exact: true }).last().click();
  });
}

async function setup(
  page: Page,
  prefix: string,
  configure?: (fixture: ReturnType<typeof callLifetimeFixture>) => void,
) {
  const f = callLifetimeFixture(prefix);
  configure?.(f);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: prefix } })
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
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { ID: 'A', LABEL: '保存前' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const open = async () => {
    await page.getByRole('button', { name: '編集', exact: true }).click();
    await settled(page);
    await expect(
      page.getByRole('dialog', { name: f.form.name + 'を編集', exact: true }),
    ).toBeVisible();
  };
  const rows = async () => {
    const data = await readRecords(page, base + '/execute/' + f.child.id + '/records', {
      settle: true,
    });
    return data.records.map((row: { key: { ID: string } }) => row.key.ID).sort();
  };
  return { f, base, open, rows };
}

test('ordinary record button CALL suspends input and grandchild, reloads, and retains draft, mode and VM without replay', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { f, open, rows } = await setup(page, 'BrowserLifetime');
  const statelessWrites: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() !== 'GET' &&
      /\/execute\/[^/]+\/records$/.test(new URL(request.url()).pathname)
    )
      statelessWrites.push(request.url());
  });
  await open();
  const parent = page.getByRole('dialog', { name: new RegExp('^' + f.form.name + '(?:を編集)?$') });
  await parent.getByLabel('件名', { exact: true }).fill('unsaved draft');
  await parent.getByRole('button', { name: '呼出 normal', exact: true }).click();
  await settled(page);
  const input = page.getByRole('dialog', { name: '保持中の入力', exact: true });
  await expect(input.getByLabel('子の回答', { exact: true })).toHaveAttribute('maxlength', '40');
  await input.getByLabel('子の回答', { exact: true }).fill('browser answer');
  await expect(input.getByLabel('子の回答', { exact: true })).toHaveValue('browser answer');
  await input.getByRole('button', { name: '確定', exact: true }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: f.child.name, exact: true });
  await expect(child).toBeVisible();
  await reloadSettled(page);
  await expect(child.getByLabel('番号', { exact: true })).toBeEnabled();
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent.getByLabel('件名', { exact: true })).toHaveValue('unsaved draft');
  await expect(parent).toContainText('browser answer / retained');
  await parent.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(parent.getByLabel('呼出の状態', { exact: true })).toHaveValue('checks:2');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await parent.getByRole('button', { name: '閉じる', exact: true }).last().click();
  await expect(parent).toBeHidden();
  expect(await rows()).toEqual([]);
  expect(statelessWrites).toEqual([]);
  expect(errors).toEqual([]);
});

test('ordinary child save and explicit commit survive parent cancel; 99 and exceptions discard only uncommitted work', async ({
  page,
}) => {
  const { f, base, open, rows } = await setup(page, 'BrowserDurability');
  const parent = page.getByRole('dialog', { name: new RegExp('^' + f.form.name + '(?:を編集)?$') });
  await open();
  await parent.getByRole('button', { name: '呼出 normal', exact: true }).click();
  const input = page.getByRole('dialog', { name: '保持中の入力', exact: true });
  await input.getByLabel('子の回答', { exact: true }).fill('committed');
  await input.getByRole('button', { name: '確定', exact: true }).click();
  const child = page.getByRole('dialog', { name: f.child.name, exact: true });
  await child.getByLabel('番号', { exact: true }).fill('durable-child');
  await child.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(parent).toContainText('committed / retained');
  await parent.getByRole('button', { name: '閉じる', exact: true }).last().click();
  await expect(parent).toBeHidden();
  expect(await rows()).toEqual(['before-normal', 'durable-child']);
  for (const scenario of ['99', 'error', 'committed-error']) {
    await open();
    await parent.getByRole('button', { name: '呼出 ' + scenario, exact: true }).click();
    // XF000.java:349–357 returns Map99, not a thrown call error.
    await expect(parent).toContainText(/99|異常終了/);
    await parent.getByRole('button', { name: '閉じる', exact: true }).last().click();
    await expect(parent).toBeHidden();
  }
  expect(await rows()).toEqual(['before-committed-error', 'before-normal', 'durable-child']);
  const records = await readRecords(page, base + '/execute/' + f.form.id + '/records', {
    settle: true,
  });
  expect(records.records[0].values[f.table.id + '.LABEL']).toBe('保存前');
});

for (const code of ['00', '20', '30']) {
  test(`RV-01: ordinary XF200 MENU/${code} preserves CALL code and finishes any routed reread first`, async ({
    page,
  }) => {
    const { f, open } = await setup(page, 'BrowserRoute' + code, (f) => {
      f.form.scripts.push(
        f.script(
          'AR',
          'BR()',
          `
        var count=(instance.getVariant('reads')||0)+1; instance.setVariant('reads',count);
        if(count===2) {
          if(instance.returnMap.get('RETURN_CODE')!=='${code}') throw new Error('reread before code copy');
          var input=session.getInputDialog(); input.request('MENU before returning');
        }
      `,
        ),
      );
      f.controller.scripts[0]!.text = `instance.returnMap.put('RETURN_TO','MENU'); instance.returnMap.put('RETURN_CODE','${code}');`;
    });
    await open();
    const reply = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        /\/runs\/[^/]+\/reply$/.test(new URL(response.url()).pathname),
    );
    await page
      .getByRole('dialog', { name: f.form.name + 'を編集', exact: true })
      .getByRole('button', { name: '呼出 normal', exact: true })
      .click();
    let result = await (await reply).json();
    if (code === '20') {
      expect(result.pending?.dialog.kind).toBe('input');
      const reread = page.getByRole('dialog', { name: 'MENU before returning', exact: true });
      const completed = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          /\/runs\/[^/]+\/reply$/.test(new URL(response.url()).pathname),
      );
      await reread.getByRole('button', { name: '確定', exact: true }).click();
      result = await (await completed).json();
    }
    expect(result.status, result.error).toBe('completed');
    expect(result.result).toMatchObject({ RETURN_TO: 'MENU', RETURN_CODE: code });
    await settled(page);
    await expect(page.getByRole('status')).toContainText(
      code === '00'
        ? '処理は正常に完了しました。'
        : code === '20'
          ? 'データは正常に更新されました。'
          : 'データは正常に削除されました。',
    );
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

test('ordinary XF100 read rules use the same retained stack, with input/child recovery and page recovery', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { f, rows } = await setup(page, 'BrowserListLifetime');
  await startAndSettle(page.getByRole('button', { name: new RegExp(f.list.name) }));
  const input = page.getByRole('dialog', { name: '一覧の読取中', exact: true });
  await expect(input).toBeVisible();
  await reloadSettled(page);
  await expect(input.getByLabel('一覧の回答', { exact: true })).toBeEnabled();
  await input.getByRole('button', { name: '確定', exact: true }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: f.child.name, exact: true });
  await expect(child).toBeVisible();
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await settled(page);
  const list = page.getByRole('dialog', { name: f.list.name, exact: true });
  await expect(list).toContainText('resumed once');
  await reloadSettled(page);
  await expect(list).toContainText('resumed once');
  await list.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(list).toBeHidden();
  expect(await rows()).toEqual([]);
  expect(errors).toEqual([]);
});

async function setupRetainedOwner(
  page: Page,
  prefix: string,
  configure?: (f: ReturnType<typeof retainedOwnerLifetimeFixture>) => void,
) {
  const f = retainedOwnerLifetimeFixture(prefix, prefix.includes('Alternate'));
  configure?.(f);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: prefix } })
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
      await page.request.post(base + '/execute/' + f.header.id + '_CRUD/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { ...f.key, TITLE: 'before' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const open = async (owner: 'batch' | 'edit') => {
    await page.getByRole('button', { name: new RegExp(f[owner].name) }).click();
    if (owner === 'edit') await page.getByRole('button', { name: /before/ }).click();
  };
  const logs = async () => {
    const response = await page.request.get(base + '/execute/' + f.logs.id + '/records');
    expect(response.ok()).toBe(true);
    return (await response.json()).records.map((row: { key: { ID: string } }) => row.key.ID).sort();
  };
  return { f, base, open, logs };
}

for (const owner of ['batch', 'edit'] as const)
  test(`ordinary ${owner === 'batch' ? 'XF110' : 'XF310'} read retains its owner through input, saved grandchild and reload without replay`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const { f, open, logs } = await setupRetainedOwner(page, 'BrowserOwner' + owner);
    await open(owner);
    const input = page.getByRole('dialog', { name: '共通ownerの入力', exact: true });
    await expect(input).toBeVisible();
    await reloadSettled(page);
    await expect(input.getByLabel('保持する回答', { exact: true })).toBeEnabled();
    await input.getByLabel('保持する回答', { exact: true }).fill('answer');
    await input.getByRole('button', { name: '確定', exact: true }).click();
    await settled(page);
    const child = page.getByRole('dialog', { name: f.grandchild.name, exact: true });
    await expect(child).toBeVisible();
    await reloadSettled(page);
    await expect(child.getByLabel('記録番号', { exact: true })).toBeEnabled();
    await child.getByLabel('記録番号', { exact: true }).fill('child');
    await child.getByRole('button', { name: '保存する', exact: true }).click();
    await settled(page);
    if (owner === 'batch')
      await expect(page.getByRole('dialog', { name: f.batch.name })).toContainText(
        'before / resumed',
      );
    else await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('before / resumed');
    await reloadSettled(page);
    if (owner === 'batch') {
      const parent = page.getByRole('dialog', { name: f.batch.name });
      await expect(parent).toContainText('before / resumed');
      await parent.getByRole('button', { name: '閉じる', exact: true }).click();
      await expect(parent).toBeHidden();
    } else {
      await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('before / resumed');
      const stopped = page.waitForResponse(
        (response) =>
          response.request().method() === 'DELETE' &&
          /\/runs\/[^/]+$/.test(new URL(response.url()).pathname),
      );
      await page.getByRole('button', { name: '処理を中止', exact: true }).click();
      expect((await (await stopped).json()).status).toBe('cancelled');
      await expect(page.getByLabel('見出し名', { exact: true })).toHaveCount(0);
    }
    expect(await logs()).toEqual(['before', 'child']);
    expect(errors).toEqual([]);
  });

for (const code of ['00', '99', 'missing'])
  test(`ordinary XF310 CALL_TO_ADD MENU/${code} closes after any mapped BC wait and preserves child commits`, async ({
    page,
  }) => {
    const { f, base, open, logs } = await setupRetainedOwner(page, 'BrowserMenu' + code, (f) => {
      f.edit.scripts = [];
      f.child.scripts[0]!.text = `
        var op=instance.createTableOperator('Insert','${f.log.id}'); op.addValue('ID','before'); op.execute(); instance.commit();
        var after=instance.createTableOperator('Insert','${f.log.id}'); after.addValue('ID','after'); after.execute();
        instance.returnMap.put('RETURN_TO','MENU'); instance.returnMap.put('RETURN_CODE','${code === 'missing' ? '00' : code}');
        ${code === 'missing' ? '' : "instance.returnMap.put('ITEM','X');"}
        instance.returnMap.put('VERSION','1'); instance.returnMap.put('LABEL','mapped');
      `;
      f.edit.details[0]!.scripts = [
        f.script(
          'BC',
          'AR()',
          `
        var option=session.getOptionDialog(); option.addOption('完了'); option.request('閉じたownerのBC');
      `,
        ),
      ];
    });
    await open('edit');
    await page.getByLabel('見出し名', { exact: true }).fill('unsaved');
    await page.getByRole('button', { name: '外部から行を追加', exact: true }).click();
    if (code === '00') {
      const bc = page.getByRole('dialog', { name: '閉じたownerのBC', exact: true });
      await expect(bc).toBeVisible();
      await reloadSettled(page);
      await expect(bc.getByRole('button', { name: '完了', exact: true })).toBeEnabled();
      await bc.getByRole('button', { name: '完了', exact: true }).click();
    }
    await expect(page.getByLabel('見出し名', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('status')).toHaveText('更新処理は取り消されました。');
    expect(await logs()).toEqual(['before']);
    const records = await readRecords(page, base + '/execute/' + f.header.id + '_CRUD/records', {
      settle: true,
    });
    expect(records.records[0].values[f.header.id + '.TITLE']).toBe('before');
  });

test('ordinary XF310 CALL_TO_ADD restores staged edits after cancel/99/error and explicit child commit survives parent stop', async ({
  page,
}) => {
  const { f, base, open, logs } = await setupRetainedOwner(page, 'BrowserAlternateFailure', (f) => {
    f.edit.scripts = [];
    f.child.scripts[0]!.text = `
      var option=session.getOptionDialog(); option.addOption('99'); option.addOption('error after commit');
      var answer=option.request('追加の終了方法');
      if(answer===1) {
        var op=instance.createTableOperator('Insert','${f.log.id}'); op.addValue('ID','before'); op.execute(); instance.commit();
        var after=instance.createTableOperator('Insert','${f.log.id}'); after.addValue('ID','after'); after.execute();
        throw Error('committed addition failure');
      }
      instance.returnMap.put('RETURN_CODE',answer<0?'01':'99');
    `;
  });
  await open('edit');
  await page.getByLabel('見出し名', { exact: true }).fill('accepted draft');
  for (const action of ['cancel', '99', 'error']) {
    await page.getByRole('button', { name: '外部から行を追加', exact: true }).click();
    await settled(page);
    const child = page.getByRole('dialog', { name: '追加の終了方法', exact: true });
    await expect(child).toBeVisible();
    await reloadSettled(page);
    await expect(child.getByRole('button', { name: '99', exact: true })).toBeEnabled();
    const replied = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        /\/runs\/[^/]+\/reply$/.test(new URL(response.url()).pathname),
    );
    await child
      .getByRole('button', {
        name: action === 'cancel' ? 'キャンセル' : action === '99' ? '99' : 'error after commit',
        exact: true,
      })
      .click();
    await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('accepted draft');
    await expect(page.getByRole('region', { name: '明細行 1', exact: true })).toHaveCount(0);
    // A native99 is a normal result; the original diagnostic stays in the log,
    // not an invented error alert/RETURN_MESSAGE. Draft/rows remain asserted above.
    const returned = await (await replied).json();
    if (action === 'error') expect(returned.logs.join(' ')).toContain('committed addition failure');
  }
  const stopped = page.waitForResponse(
    (response) =>
      response.request().method() === 'DELETE' &&
      /\/runs\/[^/]+$/.test(new URL(response.url()).pathname),
  );
  page.once('dialog', (dialog) => dialog.accept()); // Confirm discarding the accepted unsaved aggregate draft.
  await page.getByRole('button', { name: '処理を中止', exact: true }).click();
  expect((await (await stopped).json()).status).toBe('cancelled');
  await expect(page.getByLabel('見出し名', { exact: true })).toHaveCount(0);
  expect(await logs()).toEqual(['before']);
  const records = await readRecords(page, base + '/execute/' + f.header.id + '_CRUD/records', {
    settle: true,
  });
  expect(records.records[0].values[f.header.id + '.TITLE']).toBe('before');
});

test('ordinary XF310 recovery before key selection completes uses the live run and restarts only after SAVE with its resolved key', async ({
  page,
}) => {
  const { f, base } = await setupRetainedOwner(page, 'BrowserKeyRecovery', (f) => {
    f.edit.scripts = [
      f.script(
        'AR',
        'BR()',
        `
      if(!instance.getVariant('read')) {
        instance.setVariant('read',true);
        var option=session.getOptionDialog(); option.addOption('continue'); option.request('initial read owner');
      }
    `,
      ),
    ];
  });
  const started = await (
    await page.request.post(base + '/execute/' + f.edit.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(started.aggregateKey).toBeUndefined();
  expect(started.pending.dialog.title).toBe(f.edit.name + '・見出しキー');
  await reloadSettled(page);
  const keys = page.getByRole('dialog', { name: f.edit.name + '・見出しキー', exact: true });
  for (const [key, value] of Object.entries(f.key))
    await keys
      .getByLabel(f.header.fields.find((field) => field.id === key)!.name, { exact: true })
      .fill(value!);
  await keys.getByRole('button', { name: '確定', exact: true }).click();
  await settled(page);
  const read = page.getByRole('dialog', { name: 'initial read owner', exact: true });
  await expect(read).toBeVisible();
  await reloadSettled(page);
  await expect(read.getByRole('button', { name: 'continue', exact: true })).toBeEnabled();
  await read.getByRole('button', { name: 'continue', exact: true }).click();
  await page.getByLabel('見出し名', { exact: true }).fill('saved after recovery');
  const reopened = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === base + '/execute/' + f.edit.id + '/start',
  );
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  const fresh = await (await reopened).json();
  expect(fresh.id).not.toBe(started.id);
  expect(fresh.pending.dialog.title).toBe('initial read owner');
  await read.getByRole('button', { name: 'continue', exact: true }).click();
  await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('saved after recovery');
  await page.getByRole('button', { name: '処理を中止', exact: true }).click();
  await expect(page.getByLabel('見出し名', { exact: true })).toHaveCount(0);
});

for (const ending of ['key-cancel', 'parent-cancel', 'stop', 'header-reselect'])
  test(`RV-02: restored XF310 ${ending} then header reselection starts a fresh run, not the old recovery snapshot`, async ({
    page,
  }) => {
    const { f, base, open } = await setupRetainedOwner(
      page,
      'BrowserReselect' + ending.replaceAll('-', ''),
      (f) => {
        f.edit.scripts = [
          f.script(
            'BU',
            'AR()',
            `
        if(${f.header.id}_TITLE.value==='cancel parent') instance.cancelWithMessage('parent cancelled');
      `,
          ),
        ];
      },
    );
    if (ending === 'key-cancel') {
      expect(
        (
          await page.request.post(base + '/execute/' + f.edit.id + '/start', {
            data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
          })
        ).ok(),
      ).toBe(true);
    } else {
      await open('edit');
      await expect(page.getByLabel('見出し名', { exact: true })).toBeEnabled();
    }
    const original = (await (await page.request.get(base + '/execute')).json()).execution;
    expect(original.status).toBe('waiting');
    await reloadSettled(page);
    if (ending === 'key-cancel') {
      const keys = page.getByRole('dialog', { name: f.edit.name + '・見出しキー', exact: true });
      await keys.getByRole('button', { name: 'キャンセル', exact: true }).click();
    } else {
      await expect(page.getByLabel('見出し名', { exact: true })).toBeEnabled();
      if (ending === 'parent-cancel') {
        await page.getByLabel('見出し名', { exact: true }).fill('cancel parent');
        const notice = page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname === base + '/execute/runs/' + original.id + '/reply',
        );
        await page.getByRole('button', { name: '入力を確認', exact: true }).click();
        const completed = await (
          await acknowledgeAggregateCancellation(await notice, 'parent cancelled')
        ).json();
        expect(completed).toMatchObject({ id: original.id, status: 'completed' });
      } else if (ending === 'header-reselect') {
        const cancelled = page.waitForResponse(
          (response) =>
            response.request().method() === 'DELETE' &&
            new URL(response.url()).pathname === base + '/execute/runs/' + original.id,
        );
        await page.getByRole('button', { name: '見出しを選び直す', exact: true }).click();
        expect((await cancelled).ok()).toBe(true);
        await expect
          .poll(
            async () =>
              (await (await page.request.get(base + '/execute/runs/' + original.id)).json()).status,
          )
          .toBe('cancelled');
      } else await page.getByRole('button', { name: '処理を中止', exact: true }).click();
    }
    await expect(page.getByRole('button', { name: '見出しを開く', exact: true })).toBeVisible();
    const reopened = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === base + '/execute/' + f.edit.id + '/start',
      { timeout: 5000 },
    );
    await page.getByRole('button', { name: /before/ }).click();
    const fresh = await (await reopened).json();
    expect(fresh.id).not.toBe(original.id);
    expect(fresh.status, fresh.error).toBe('waiting');
    expect(fresh.pending.dialog.kind).toBe('aggregate');
    await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('before');
    await page.getByRole('button', { name: '処理を中止', exact: true }).click();
    await expect(page.getByLabel('見出し名', { exact: true })).toHaveCount(0);
  });

for (const owner of ['edit', 'batch'] as const)
  test(`RV-02 adjacent: leaving a restored ${owner} for another function consumes its snapshot before the first return`, async ({
    page,
  }) => {
    const { f, base, open } = await setupRetainedOwner(
      page,
      'BrowserRestoreDeparture' + owner,
      (f) => {
        f.edit.scripts = [];
        f.batch.scripts = [];
      },
    );
    await open(owner);
    if (owner === 'edit') await expect(page.getByLabel('見出し名', { exact: true })).toBeEnabled();
    else await expect(page.getByRole('dialog', { name: f.batch.name, exact: true })).toBeVisible();
    const original = (await (await page.request.get(base + '/execute')).json()).execution;
    await reloadSettled(page);
    if (owner === 'batch') {
      const restored = page.getByRole('dialog', { name: f.batch.name, exact: true });
      await expect(restored.getByRole('button', { name: '閉じる', exact: true })).toBeEnabled();
      await restored.getByRole('button', { name: '閉じる', exact: true }).click();
      await expect(restored).toBeHidden();
    } else await expect(page.getByLabel('見出し名', { exact: true })).toBeEnabled();
    const other = owner === 'edit' ? f.child : f.edit;
    // A script launch/picker does not auto-start and race the old launcher's DELETE.
    // Select it through the full function menu rather than the fixture's restricted menu.
    await page.getByRole('combobox', { name: '実行メニュー', exact: true }).selectOption('');
    if (owner === 'edit') {
      const cancelled = page.waitForResponse(
        (response) =>
          response.request().method() === 'DELETE' &&
          new URL(response.url()).pathname === base + '/execute/runs/' + original.id,
      );
      await page.getByRole('button', { name: new RegExp(other.name) }).click();
      expect((await cancelled).ok()).toBe(true);
      await expect
        .poll(
          async () =>
            (await (await page.request.get(base + '/execute/runs/' + original.id)).json()).status,
        )
        .toBe('cancelled');
    } else await page.getByRole('button', { name: new RegExp(other.name) }).click();
    const staleRecoveries: string[] = [];
    page.on('request', (request) => {
      if (
        request.method() === 'GET' &&
        new URL(request.url()).pathname === base + '/execute/runs/' + original.id
      )
        staleRecoveries.push(request.url());
    });
    const reopened = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === base + '/execute/' + f[owner].id + '/start',
      { timeout: 5000 },
    );
    await page.getByRole('button', { name: new RegExp(f[owner].name) }).click();
    if (owner === 'edit') await page.getByRole('button', { name: /before/ }).click();
    const fresh = await (await reopened).json();
    expect(fresh.id).not.toBe(original.id);
    expect(fresh.status, fresh.error).toBe('waiting');
    expect(fresh.pending.dialog.kind).toBe(owner === 'edit' ? 'aggregate' : 'batch');
    expect(staleRecoveries).toEqual([]);
    if (owner === 'edit')
      await page.getByRole('button', { name: '処理を中止', exact: true }).click();
    else
      await page
        .getByRole('dialog', { name: f.batch.name, exact: true })
        .getByRole('button', { name: '閉じる', exact: true })
        .click();
  });

test('RV-03: ordinary CALL_TO_ADD BC parent cancel after reload closes the retained owner and preserves the saved grandchild', async ({
  page,
}) => {
  const { f, open, logs } = await setupRetainedOwner(page, 'BrowserBCCancel', (f) => {
    f.edit.scripts = [];
    f.child.scripts[0]!.text = `
      instance.parmMap.clear(); instance.callFunction('${f.grandchild.id}');
      var after=instance.createTableEvaluator('${f.log.id}'); after.setValueOf('${f.log.id}_ID','after'); after.insert(false);
      instance.returnMap.put('RETURN_TO',''); instance.returnMap.put('RETURN_CODE','00');
      instance.returnMap.put('ITEM','X'); instance.returnMap.put('VERSION','1'); instance.returnMap.put('LABEL','mapped');
    `;
    f.edit.details[0]!.scripts = [
      f.script(
        'BC',
        'AR()',
        `
      var input=session.getInputDialog(); input.request('BC cancel after reload');
      instance.cancelWithMessage('BC parent cancelled');
    `,
      ),
    ];
  });
  await open('edit');
  await page.getByLabel('見出し名', { exact: true }).fill('unsaved');
  await page.getByRole('button', { name: '外部から行を追加', exact: true }).click();
  const child = page.getByRole('dialog', { name: f.grandchild.name, exact: true });
  await child.getByLabel('記録番号', { exact: true }).fill('durable');
  await child.getByRole('button', { name: '保存する', exact: true }).click();
  await settled(page);
  const bc = page.getByRole('dialog', { name: 'BC cancel after reload', exact: true });
  await expect(bc).toBeVisible();
  await reloadSettled(page);
  await expect(bc.getByRole('button', { name: '確定', exact: true })).toBeEnabled();
  const notice = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/runs\/[^/]+\/reply$/.test(new URL(response.url()).pathname),
  );
  await bc.getByRole('button', { name: '確定', exact: true }).click();
  const completed = await (
    await acknowledgeAggregateCancellation(await notice, 'BC parent cancelled')
  ).json();
  expect(completed.status, completed.error).toBe('completed');
  expect(completed.result).toMatchObject({ RETURN_CODE: '21' });
  expect(completed.result).not.toHaveProperty('RETURN_MESSAGE');
  expect(completed.logs).toContain('BC parent cancelled');
  await expect(page.getByLabel('見出し名', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '見出しを開く', exact: true })).toBeVisible();
  expect(await logs()).toEqual(['durable']);
});

async function setupAggregateCall(
  page: Page,
  phase: AggregateCallPhase,
  ending: AggregateChildEnding = 'save',
  parentEnding: 'cancel' | 'success' | 'error' = 'cancel',
) {
  const f = aggregateCallLifetimeFixture(phase, ending, parentEnding, phase === 'header-AD');
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'R29 ' + phase } })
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
    ['HeaderEdit', { ...f.key, TITLE: 'original' }],
    ['LineEdit', { ...f.rowLinks(f.key), TEXT: 'original line' }],
  ] as const)
    expect(
      (
        await page.request.post(base + '/execute/' + fn + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  const raw = () => {
    const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      return {
        tables: [f.header, f.line, f.log].map((table) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, f.document.id, table.id)) + ' ORDER BY 1',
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
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /採番と見出し削除.*Aggregate/ }).click();
  await page
    .getByRole('button', {
      name: phase === 'header-AD' ? '2026-10-01 / original' : 'north / A / original',
      exact: true,
    })
    .click();
  const editor = page.locator('.aggregate-editor');
  await editor
    .locator('.aggregate-header')
    .getByLabel('見出し名', { exact: true })
    .fill('accepted draft');
  if (phase === 'number-BC')
    await editor.getByRole('button', { name: '行を追加', exact: true }).click();
  else {
    await editor.getByRole('button', { name: '行を削除', exact: true }).click();
    await editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: '見出し削除の確認', exact: true });
    await confirmation.getByRole('button', { name: '削除する', exact: true }).click();
  }
  return { f, base, raw, editor };
}

for (const phase of ['number-BC', 'detail-BD', 'detail-AD', 'header-BD', 'header-AD'] as const)
  test(`R22 ordinary ${phase}: reload at rule/child/return retains VM and cancels only uncommitted effects`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const ending = phase === 'number-BC' ? 'cancel' : 'save';
    const { f, base, raw, editor } = await setupAggregateCall(page, phase, ending);
    const before = raw();
    const rule = page.getByRole('dialog', { name: 'owner ' + phase, exact: true });
    await expect(rule).toBeVisible();
    await reloadSettled(page);
    await expect(rule.getByRole('button', { name: '確定', exact: true })).toBeEnabled();
    await rule.getByRole('button', { name: '確定', exact: true }).click();
    await settled(page);
    const child = page.getByRole('dialog', { name: f.child.name, exact: true });
    await expect(child).toBeVisible();
    await reloadSettled(page);
    await expect(child.getByLabel('記録番号', { exact: true })).toBeEnabled();
    if (ending === 'save') {
      await child.getByLabel('記録番号', { exact: true }).fill('durable');
      await child.getByRole('button', { name: '保存する', exact: true }).click();
    } else await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await settled(page);
    const after = page.getByRole('dialog', { name: 'parent after child', exact: true });
    await expect(after).toBeVisible();
    const checkpoint = raw();
    if (phase === 'number-BC') expect(checkpoint).toEqual(before);
    else {
      expect(checkpoint.tables[2]).toMatchObject([{ ID: 'durable' }]);
      expect(checkpoint.tables[0]).toHaveLength(phase === 'header-AD' ? 0 : 1);
      expect(checkpoint.tables[1]).toHaveLength(
        ['detail-AD', 'header-BD', 'header-AD'].includes(phase) ? 0 : 1,
      );
    }
    await reloadSettled(page);
    await expect(after.getByRole('button', { name: '確定', exact: true })).toBeEnabled();
    const notice = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        /\/runs\/[^/]+\/reply$/.test(new URL(response.url()).pathname),
    );
    await after.getByRole('button', { name: '確定', exact: true }).click();
    const completed = await (
      await acknowledgeAggregateCancellation(await notice, 'lifetime parent cancelled')
    ).json();
    expect(completed.status, completed.error).toBe('completed');
    expect(completed.result).toMatchObject({
      RETURN_CODE: phase === 'number-BC' ? '21' : '30',
      TURNS: 1,
      NUMBER: phase === 'number-BC' ? '2' : '1',
    });
    expect(completed.logs).toContain('lifetime parent cancelled');
    expect(completed.commits).toBe(phase === 'number-BC' ? 0 : 2);
    const final = raw();
    if (phase === 'number-BC') expect(final).toEqual(checkpoint);
    else {
      expect(final.tables).toMatchObject([
        [],
        [],
        [{ ID: 'durable' }, { ID: 'parent-tail', TEXT: 'parent-tail' }],
      ]);
      const deletes = phase === 'detail-BD' ? 2 : phase === 'header-AD' ? 0 : 1;
      expect(final.history.slice(0, checkpoint.history.length)).toEqual(checkpoint.history);
      expect(final.history.slice(checkpoint.history.length).map((row) => row.operation)).toEqual([
        'operator-insert',
        ...Array(deletes).fill('delete'),
      ]);
      expect(final.versions).toHaveLength(checkpoint.versions.length + 1);
      expect(final.versions.at(-1)).toMatchObject({
        table_id: f.log.id,
        record_key: '["parent-tail"]',
      });
      expect(final.versions.filter((row) => row.table_id === f.log.id).slice(0, -1)).toEqual(
        checkpoint.versions.filter((row) => row.table_id === f.log.id),
      );
    }
    await expect(editor).toHaveCount(0);
    const session = await (await page.request.get(base + '/execute')).json();
    expect(session.session.attributes.LifetimeTail).toBe('pending');
    expect(errors).toEqual([]);
  });

test('R22 pre-BC native number and accepted draft survive cancelled child and repeated reload without another BC', async ({
  page,
}) => {
  const { base, f, raw, editor } = await setupAggregateCall(page, 'number-BC', 'cancel', 'success');
  const before = raw();
  await page
    .getByRole('dialog', { name: 'owner number-BC', exact: true })
    .getByRole('button', { name: '確定', exact: true })
    .click();
  await page
    .getByRole('dialog', { name: f.child.name, exact: true })
    .getByRole('button', { name: 'キャンセル', exact: true })
    .click();
  await page
    .getByRole('dialog', { name: 'parent after child', exact: true })
    .getByRole('button', { name: '確定', exact: true })
    .click();
  await expect(
    editor.locator('.aggregate-header').getByLabel('見出し名', { exact: true }),
  ).toHaveValue('accepted draft');
  for (let i = 0; i < 2; i++) {
    await reloadSettled(page);
    await expect(editor.getByRole('region')).toHaveCount(2);
    await expect(
      editor.locator('.aggregate-header').getByLabel('見出し名', { exact: true }),
    ).toHaveValue('accepted draft');
    const { execution } = await (await page.request.get(base + '/execute')).json();
    const previews = Object.values(execution.pending.dialog.previews) as {
      values: Record<string, string>;
    }[];
    expect(previews[0]!.values[f.line.id + '.' + f.number]).toBe('2');
    expect(execution.logs).toContain('retained number-BC / 1 / 2');
    expect(raw()).toEqual(before);
  }
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '処理を中止', exact: true }).click();
  await expect(editor).toHaveCount(0);
  expect(raw()).toEqual(before);
});

test('R22 header AD native child99 after explicit commit survives reload and parent cancellation without replay', async ({
  page,
}) => {
  const { raw, editor } = await setupAggregateCall(page, 'header-AD', 'committed-error');
  await page
    .getByRole('dialog', { name: 'owner header-AD', exact: true })
    .getByRole('button', { name: '確定', exact: true })
    .click();
  await settled(page);
  const child = page.getByRole('dialog', { name: '子の終了前', exact: true });
  await expect(child).toBeVisible();
  await reloadSettled(page);
  await expect(child.getByRole('button', { name: '確定', exact: true })).toBeEnabled();
  await child.getByRole('button', { name: '確定', exact: true }).click();
  await settled(page);
  const after = page.getByRole('dialog', { name: 'parent after child', exact: true });
  await expect(after).toBeVisible();
  const checkpoint = raw();
  expect(checkpoint.tables[0]).toEqual([]);
  expect(checkpoint.tables[1]).toEqual([]);
  expect(checkpoint.tables[2]).toMatchObject([{ ID: 'child-before' }]);
  await reloadSettled(page);
  await expect(after.getByRole('button', { name: '確定', exact: true })).toBeEnabled();
  const notice = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/runs\/[^/]+\/reply$/.test(new URL(response.url()).pathname),
  );
  await after.getByRole('button', { name: '確定', exact: true }).click();
  const completed = await (
    await acknowledgeAggregateCancellation(await notice, 'lifetime parent cancelled')
  ).json();
  // The child returns 99, then header AD cancels with the deleted flag set.
  // XF310.java:1070–1091,1932–1935 closes as 30 and commits the AD tail.
  expect(completed.status, completed.error).toBe('completed');
  expect(completed.result.RETURN_CODE).toBe('30');
  expect(completed.logs.join(' ')).toContain('child lifetime failure');
  expect(completed.commits).toBe(2);
  expect(completed.logs).toContain('retained header-AD / 1 / 1');
  await expect(editor).toHaveCount(0);
  const saved = raw();
  expect(saved.tables.slice(0, 2)).toEqual(checkpoint.tables.slice(0, 2));
  expect(saved.tables[2]).toMatchObject([{ ID: 'child-before' }, { ID: 'parent-tail' }]);
  expect(saved.history.slice(0, checkpoint.history.length)).toEqual(checkpoint.history);
  expect(saved.history).toHaveLength(checkpoint.history.length + 1);
  expect(saved.versions).toHaveLength(checkpoint.versions.length + 1);
});

for (const ending of ['99', 'rollback'] as const)
  test(`RV-05 ordinary header AD ${ending}: reload resumes once, returns99 rather than false deletion30, and preserves the shared checkpoint`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const { base, f, raw, editor } = await setupAggregateCall(page, 'header-AD', ending, 'success');
    const before = raw();
    const owner = page.getByRole('dialog', { name: 'owner header-AD', exact: true });
    await expect(owner).toBeVisible();
    await reloadSettled(page);
    await expect(owner.getByRole('button', { name: '確定', exact: true })).toBeEnabled();
    await owner.getByRole('button', { name: '確定', exact: true }).click();
    await settled(page);
    const child = page.getByRole('dialog', { name: '子の終了前', exact: true });
    await expect(child).toBeVisible();
    await reloadSettled(page);
    await expect(child.getByRole('button', { name: '確定', exact: true })).toBeEnabled();
    await child.getByRole('button', { name: '確定', exact: true }).click();
    await settled(page);
    const after = page.getByRole('dialog', { name: 'parent after child', exact: true });
    await expect(after).toBeVisible();
    expect(raw()).toEqual(before); // Shared rollback, not just a callee-local savepoint.
    await reloadSettled(page);
    await expect(after.getByRole('button', { name: '確定', exact: true })).toBeEnabled();
    const terminal = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        /\/runs\/[^/]+\/reply$/.test(new URL(response.url()).pathname),
    );
    await after.getByRole('button', { name: '確定', exact: true }).click();
    const completed = await (await terminal).json();
    expect(completed.status, completed.error).toBe('completed');
    expect(completed.pending).toBeUndefined();
    expect(completed.result).toMatchObject({ RETURN_CODE: '99', TURNS: 1, NUMBER: '1' });
    expect(completed.commits).toBe(1); // Native DELETE's explicit commit after AD, not ordinary99 close.
    expect(completed.logs).toContain('retained header-AD / 1 / 1');
    await expect(editor).toHaveCount(0);
    const final = raw();
    expect(final.tables[0]).toEqual(before.tables[0]);
    expect(final.tables[1]).toEqual(before.tables[1]);
    expect(final.tables[2]).toMatchObject([{ ID: 'parent-tail' }]);
    expect(final.history.slice(0, before.history.length)).toEqual(before.history);
    expect(final.history).toHaveLength(before.history.length + 1);
    expect(final.history.at(-1)).toMatchObject({
      function_id: f.aggregate.id,
      operation: 'operator-insert',
    });
    expect(JSON.parse(String(final.history.at(-1)!.after_json))).toMatchObject({
      table: f.log.id,
      rows: [{ ID: 'parent-tail' }],
    });
    expect(final.versions.slice(0, before.versions.length)).toEqual(before.versions);
    expect(final.versions).toHaveLength(before.versions.length + 1);
    const active = await (await page.request.get(base + '/execute')).json();
    expect(active.session.attributes.LifetimeTail).toBe('pending');
    expect(errors).toEqual([]);
  });

for (const path of ['row-input', 'row-call', 'reload', 'save'] as const)
  test(`RV-04: ordinary XF310 ${path} cancellation after browser reload closes the owner, preserving the saved child`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const { f, base, open, logs } = await setupRetainedOwner(
      page,
      'BrowserCancelTurn' + path.replaceAll('-', ''),
      (f) => {
        configureAggregateCancellation(f, path);
      },
    );
    await open('edit');
    const savedChild = page.getByRole('dialog', { name: f.grandchild.name, exact: true });
    await savedChild.getByLabel('記録番号', { exact: true }).fill('durable');
    await savedChild.getByLabel('記録内容', { exact: true }).fill('saved child');
    await savedChild.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('before');
    if (path === 'reload')
      await page.getByRole('button', { name: '最新版を読み込む', exact: true }).click();
    else {
      await page.getByLabel('見出し名', { exact: true }).fill('unsaved');
      await page
        .getByRole('button', { name: path === 'save' ? 'まとめて保存' : '行を追加', exact: true })
        .click();
    }
    const wait = page.getByRole('dialog', {
      name: path === 'row-call' ? 'cancel owner after child wait' : 'cancel owner after rule wait',
      exact: true,
    });
    await expect(wait).toBeVisible();
    await reloadSettled(page);
    await expect(wait.getByRole('button', { name: '確定', exact: true })).toBeEnabled();
    const notice = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        /\/runs\/[^/]+\/reply$/.test(new URL(response.url()).pathname),
    );
    await wait.getByRole('button', { name: '確定', exact: true }).click();
    const completed = await (
      await acknowledgeAggregateCancellation(await notice, 'aggregate parent cancelled')
    ).json();
    expect(completed.status, completed.error).toBe('completed');
    expect(completed.pending).toBeUndefined();
    expect(completed.result).toMatchObject({ RETURN_CODE: path === 'save' ? '20' : '21' });
    expect(completed.aggregateSaved).toBeUndefined();
    expect(completed.result).not.toHaveProperty('RETURN_MESSAGE');
    expect(completed.logs).toContain('aggregate parent cancelled');
    expect(completed.commits).toBe(1);
    await expect(page.getByLabel('見出し名', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '見出しを開く', exact: true })).toBeVisible();
    expect(await logs()).toEqual(['durable']);
    const headers = await readRecords(page, base + '/execute/' + f.header.id + '_CRUD/records', {
      settle: true,
    });
    expect(headers.records[0].values[f.header.id + '.TITLE']).toBe('before');
    const details = await readRecords(page, base + '/execute/' + f.detail.id + '_CRUD/records', {
      settle: true,
    });
    expect(details.records).toEqual([]);
    const reopened = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === base + '/execute/' + f.edit.id + '/start',
    );
    await page.getByRole('button', { name: /before/ }).click();
    expect((await (await reopened).json()).id).not.toBe(completed.id);
    await expect(savedChild).toBeVisible();
    await savedChild.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('before');
    await page.getByRole('button', { name: '処理を中止', exact: true }).click();
    await expect(page.getByLabel('見出し名', { exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  });
