import { expect, test } from './support/owner-test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ownerIdentity } from '../../apps/server/src/owner-credentials';
import { e2eDataRoot } from './support/data-root';
import { testOwnerId } from './support/owner-auth';

test.describe.configure({ mode: 'parallel' });

for (const name of ['first', 'second']) {
  test(`controller, owner setup, server and ${name} worker use the same E2E root`, async ({
    request,
  }) => {
    const root = e2eDataRoot();
    expect(ownerIdentity(root)?.id).toBe(testOwnerId);
    const response = await request.post('/api/projects', { data: { name: `ER1 ${name}` } });
    expect(response.ok()).toBe(true);
    const { project } = await response.json();
    expect(existsSync(join(root, project.id, 'project.json'))).toBe(true);
    const catalog = await (await request.get('/api/projects')).json();
    expect(catalog.projects.some((entry: { id: string }) => entry.id === project.id)).toBe(true);
    // A local two-worker probe can compare these markers; no test depends on their existence.
    writeFileSync(join(root, `.er1-${name}.json`), JSON.stringify({ root, pid: process.pid }));
  });
}
