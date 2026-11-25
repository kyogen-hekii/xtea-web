import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { executionFixture } from '../../fixtures/execution';
import { loginOwner } from './owner-auth';
import { timerOwner, type timerServer } from './timer-server';

export async function workspaceRecordBrowser(
  page: Page,
  server: Awaited<ReturnType<typeof timerServer>>,
  read: boolean,
) {
  const owner = timerOwner(server.origin)!;
  await page.context().clearCookies();
  await loginOwner(page.request, server.origin, owner.id, owner.password);
  const headers = { Origin: server.origin, 'x-xtea-tab': randomUUID() };
  const f = executionFixture('W1ERecord');
  const record = f.document.functions.find(({ type }) => type === 'XF200')!;
  const write = (id: number, note: string) => `{
    const op=instance.createTableOperator('Update','${f.table.id}');
    op.addKeyValue('ID',${id});op.setValueOf('NOTE','${note}');
    if(op.execute()!==1)throw Error('rule write');
  }`;
  f.root.scripts[0]!.text = `
    const op=instance.createTableOperator('Select','${f.table.id}');
    op.addKeyValue('ID',3);if(op.next())instance.returnMap.put('NOTE',op.getValueOf('NOTE'));
  `;
  if (read)
    record.scripts = [
      {
        ...f.root.scripts[0]!,
        id: 'br',
        phase: '',
        event: 'BR',
        text: write(2, 'prefix') + 'instance.commit();',
      },
      { ...f.root.scripts[0]!, id: 'ar', phase: '', event: 'AR', text: write(3, 'private suffix') },
    ];
  const created = await page.request.post(server.origin + '/api/projects', {
    headers,
    data: { name: 'Record checkpoint' },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const id = (await created.json()).project.id as string;
  const base = server.origin + '/api/projects/' + id;
  const saved = await page.request.put(base + '/application', {
    headers,
    data: { revision: 0, definition: f.definition },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const applied = await page.request.post(base + '/application/apply', {
    headers,
    data: { revision: 1, documentId: f.document.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  const records = base + '/execute/' + record.id + '/records';
  const keys = new Map<string, string>();
  for (const ID of ['1', '2', '3']) {
    const response = await page.request.post(records, {
      headers: { ...headers, 'x-xtea-record-attempt': randomUUID() },
      data: { definitionRevision: 1, values: { ID, COUNT: '1', NOTE: 'seed ' + ID } },
    });
    expect(response.status(), await response.text()).toBe(201);
    keys.set(ID, (await response.json()).record.revision);
  }
  return { id, f, base, record, records, headers, revisions: keys };
}
