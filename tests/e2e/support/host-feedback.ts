import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { executionFixture } from '../../fixtures/execution';
import { e2eDataRoot } from './data-root';

export async function standaloneHostFixture(page: Page, imported: boolean, failed = false) {
  const f = executionFixture('StandaloneBrowser');
  const project = imported
    ? randomUUID()
    : ((
        await (
          await page.request.post('/api/projects', {
            data: { name: 'Standalone external feedback' },
          })
        ).json()
      ).project.id as string);
  const folder = join(e2eDataRoot(), '.s26-standalone-' + project);
  mkdirSync(folder);
  writeFileSync(join(folder, '通知.txt'), 'standalone browser bytes');
  const login = `session.browseFile('https://example.test/login');session.editFile(${JSON.stringify(join(folder, '通知.txt'))});session.executeProgram('not-granted');session.sendMail('from@example.test','to@example.test','','standalone mail failure','body');${failed ? "throw Error('bootstrap deliberately failed');" : ''}`;
  const rule = `session.browseFile('https://example.test/rule');session.editFile(${JSON.stringify(join(folder, '通知.txt'))});session.sendMail('from@example.test','to@example.test','','stateless rule failure','body');`;
  let id = project;
  if (imported) {
    const escape = (text: string) =>
      text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
    const xml = `<System Name="Imported standalone" LoginScript="${escape(login)}"><Table ID="StandaloneBrowser_Rows" Name="Rows"><Field ID="ID" Name="ID" Type="INTEGER" Size="8" Nullable="F"/><Field ID="COUNT" Name="Count" Type="INTEGER" Size="8" Nullable="F"/><Field ID="NOTE" Name="Note" Type="VARCHAR" Size="100"/><Key Type="PK" Fields="ID"/><Script Name="rule" EventP="BR" EventR="AR()" Text="${escape(rule)}"/></Table><Function ID="StandaloneBrowser_List" Name="記録一覧" Type="XF100" PrimaryTable="StandaloneBrowser_Rows"><Column DataSource="StandaloneBrowser_Rows.ID"/></Function><Menu ID="MAIN" Name="Main"><Option FunctionID="StandaloneBrowser_List" Index="0"/></Menu></System>`;
    const response = await page.request.post('/api/imports', {
      data: {
        name: 'Imported standalone',
        files: [{ name: 'host.xeaf', base64: Buffer.from(xml).toString('base64') }],
      },
    });
    if (!response.ok()) throw Error(await response.text());
    id = (await response.json()).project.id;
  }
  const base = '/api/projects/' + id;
  if (!imported) {
    f.document.scripts.push({
      id: 'login',
      name: 'login',
      event: 'LoginScript',
      phase: '',
      attributes: {},
      text: login,
    });
    f.table.scripts.push({
      id: 'rule',
      name: 'rule',
      event: 'BR',
      phase: 'AR()',
      attributes: {},
      text: rule,
    });
  }
  const state = imported
    ? await (await page.request.get(base + '/application')).json()
    : { revision: 0, definition: f.definition };
  const document = state.definition.documents[0];
  const save = await page.request.put(base + '/application', {
    data: { revision: state.revision, definition: state.definition },
  });
  if (!save.ok()) throw Error(await save.text());
  const apply = await page.request.post(base + '/application/apply', {
    data: { revision: state.revision + 1, documentId: document.id },
  });
  if (!apply.ok()) throw Error(await apply.text());
  const db = new DatabaseSync(join(e2eDataRoot(), id, 'data.sqlite3'));
  try {
    const table = db
      .prepare('SELECT physical FROM xtea_table_bindings WHERE table_id=?')
      .get('StandaloneBrowser_Rows')!;
    db.prepare(
      'INSERT INTO "' +
        String(table.physical).replaceAll('"', '""') +
        "\"(ID,COUNT,NOTE) VALUES(1,1,'row')",
    ).run();
  } finally {
    db.close();
  }
  const policy = await page.request.put(base + '/host-access', {
    data: {
      revision: 0,
      policy: { programs: [], destinations: ['https://example.test'], folders: [folder] },
    },
  });
  if (!policy.ok()) throw Error(await policy.text());
  const users = await page.request.post(base + '/users', {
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
  });
  if (!users.ok()) throw Error(await users.text());
  return { id, base, cleanup: () => rmSync(folder, { recursive: true, force: true }) };
}
