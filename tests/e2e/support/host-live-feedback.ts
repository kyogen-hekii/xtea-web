import type { Page } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { newFunction } from '@xtea/model';
import { rowAdditionFixture } from '../../fixtures/detail-row-add';
import { e2eDataRoot } from './data-root';

export async function liveHostFixture(page: Page) {
  const f = rowAdditionFixture('LiveHost');
  const emit = (name: string) =>
    `session.sendMail('from@example.test','to@example.test','','${name} failure','body');session.browseFile('https://example.test/${name}');`;
  const record = f.document.functions.find((fn) => fn.id === f.header.id + '_CRUD')!;
  record.name = '外部処理付き単票';
  record.scripts = [
    {
      id: 'host',
      name: 'host',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `if(!instance.getVariant('host')){instance.setVariant('host',true);${emit('record')}}`,
    },
  ];
  f.edit.name = '外部追加フォーム';
  f.child.scripts[0]!.text =
    emit('add') +
    `var option=session.getOptionDialog();option.addOption('子を閉じる');option.request('外部追加の確認');` +
    f.child.scripts[0]!.text;
  const console = newFunction('LiveHost_Console', f.header, 'XF000');
  console.name = '外部処理コンソール';
  console.attributes.TimerOption = 'CONSOLE';
  console.scripts = [
    { id: 'console', name: '', event: 'execute', phase: '', attributes: {}, text: emit('console') },
  ];
  f.document.functions.push(console);
  f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [record.id, f.edit.id, console.id] }];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Live host feedback' } })
  ).json();
  const base = '/api/projects/' + project.id;
  for (const response of [
    await page.request.put(base + '/application', {
      data: { revision: 0, definition: f.definition },
    }),
    await page.request.post(base + '/application/apply', {
      data: { revision: 1, documentId: f.document.id },
    }),
    await page.request.put(base + '/host-access', {
      data: {
        revision: 0,
        policy: { programs: [], destinations: ['https://example.test'], folders: [] },
      },
    }),
    await page.request.post(base + '/users', {
      data: {
        id: 'alice',
        name: 'Alice',
        employeeNumber: '',
        email: '',
        validFrom: '2020-01-01T00:00:00.000Z',
        validUntil: null,
        enabled: true,
        menuGrant: 'ALL',
        password: 'runtime password',
        confirmation: 'runtime password',
      },
    }),
  ])
    if (!response.ok()) throw Error(await response.text());
  const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'));
  try {
    const binding = db
      .prepare('SELECT physical FROM xtea_table_bindings WHERE table_id=?')
      .get(f.header.id)!;
    db.prepare(
      'INSERT INTO "' +
        String(binding.physical).replaceAll('"', '""') +
        "\"(YEAR,ACCOUNT,TITLE) VALUES(2026,'A       ','before')",
    ).run();
  } finally {
    db.close();
  }
  return { ...f, record, console, project, base };
}
