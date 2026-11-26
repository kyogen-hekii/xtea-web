import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import type { ExecutionReply, ExecutionState, ScriptParameters } from '@xtea/model';
import { workspaceRootFixture } from '../../fixtures/workspace-root';
import { loginOwner } from './owner-auth';
import { timerOwner } from './timer-server';

export async function seedWorkspaceRoot(page: Page, origin: string, imported: boolean) {
  const owner = timerOwner(origin)!;
  await page.context().clearCookies();
  await page.context().setExtraHTTPHeaders({ Origin: origin });
  await loginOwner(page.request, origin, owner.id, owner.password);
  const headers = { Origin: origin, 'x-xtea-tab': randomUUID() };
  const other = { ...headers, 'x-xtea-tab': randomUUID() };
  await page.addInitScript(
    (tab) => sessionStorage.setItem('xtea-runtime-tab', tab),
    headers['x-xtea-tab'],
  );
  const f = workspaceRootFixture(imported);
  f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.writer, f.header.id, f.read] }];
  const created = await page.request.post(origin + '/api/projects', {
    headers,
    data: { name: 'Real workspace' },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const project = (await created.json()).project.id as string;
  const base = `${origin}/api/projects/${project}`;
  for (const response of [
    await page.request.put(base + '/application', {
      headers,
      data: { revision: 0, definition: f.definition },
    }),
    await page.request.post(base + '/application/apply', {
      headers,
      data: { revision: 1, documentId: f.document.id },
    }),
    await page.request.post(base + '/execute/' + f.edit + '/records', {
      headers: { ...headers, 'x-xtea-record-attempt': randomUUID() },
      data: { definitionRevision: 1, values: { ...f.key, TITLE: 'seed' } },
    }),
  ])
    expect(response.ok(), await response.text()).toBe(true);
  const launch = (id: string, parameters: ScriptParameters = {}, outside = false) =>
    page.request.post(base + '/execute/' + id + '/start', {
      headers: outside ? other : headers,
      data: { requestId: randomUUID(), definitionRevision: 1, parameters },
    });
  const start = async (...args: Parameters<typeof launch>): Promise<ExecutionState> => {
    const response = await launch(...args);
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const reply = (run: string, input: ExecutionReply, outside = false) =>
    page.request.post(base + '/execute/runs/' + run + '/reply', {
      headers: outside ? other : headers,
      data: input,
    });
  const get = (run: string) => page.request.get(base + '/execute/runs/' + run, { headers });
  const cancel = (run: string) =>
    page.request.delete(base + '/execute/runs/' + run, { headers, data: {} });
  const peerInsert = () =>
    page.request.post(base + '/execute/' + f.edit + '/records', {
      headers: { ...other, 'x-xtea-record-attempt': randomUUID() },
      data: { definitionRevision: 1, values: { ...f.key, CODE: 'X', TITLE: 'peer' } },
    });
  return { ...f, project, start, launch, reply, get, cancel, peerInsert };
}
