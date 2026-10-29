import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { createApp } from './app';
import { classifyRuntimeProjectRoute } from './runtime-route-policy';

const project = randomUUID(),
  other = randomUUID(),
  run = randomUUID(),
  output = randomUUID();
const base = `/api/projects/${project}/execute`;

function paths() {
  return [
    ['GET', `${base}/presentation`],
    ['GET', `${base}/presentation/help`],
    ['GET', `${base}/presentation/help/download`],
    ['GET', `${base}/presentation/images`],
    ['GET', `${base}/presentation/images/resolve`],
    ['GET', `${base}/presentation/images/download`],
    ['DELETE', `${base}/session`],
    ['GET', `${base}/runs/${run}`],
    ['DELETE', `${base}/runs/${run}`],
    ['POST', `${base}/runs/${run}/reply`],
    ['POST', `${base}/runs/${run}/query`],
    ['POST', `${base}/runs/${run}/timer/heartbeat`],
    ['POST', `${base}/runs/${run}/timer/stop`],
    ['POST', `${base}/runs/${run}/output/excel`],
    ['GET', `${base}/runs/${run}/presentation`],
    ['GET', `${base}/runs/${run}/presentation/outputs/${output}`],
  ] as const;
}

test('classifies every actual direct function method, and every proposed safe/retained operation', () => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-route-policy-'));
  try {
    const app = createApp(new ProjectStore(root), ['http://localhost']);
    const routes = [
      ...new Map(
        app.routes
          .filter((route) => route.method !== 'ALL')
          .map((route) => [`${route.method} ${route.path}`, route]),
      ).values(),
    ];
    const direct = routes.filter((route) => route.path.includes('/:functionId/'));
    expect(direct).toHaveLength(15);
    for (const route of direct) {
      const concrete = route.path
        .replace(':id', project)
        .replace(':functionId', 'actual%20function')
        .replace(':detailId', 'detail')
        .replace(':referenceId', 'reference');
      expect(
        classifyRuntimeProjectRoute(route.method, concrete, project),
        `${route.method} ${concrete}`,
      ).toMatchObject({ kind: 'function', functionId: 'actual function' });
      expect(classifyRuntimeProjectRoute(route.method, concrete, other)).toBeUndefined();
    }
    const actual = new Set(
      routes.map(
        (route) =>
          `${route.method} ${route.path
            .replace(':id', project)
            .replace(':executionId', run)
            .replace(':outputId', output)}`,
      ),
    );
    for (const [method, path] of paths()) {
      expect(actual.has(`${method} ${path}`), `${method} ${path}`).toBe(true);
      expect(classifyRuntimeProjectRoute(method, path, project), `${method} ${path}`).toBeDefined();
      expect(classifyRuntimeProjectRoute(method, path, other)).toBeUndefined();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('unknown, owner-only, raw definition/output/asset, malformed and method-confused routes fail closed', () => {
  const denied = [
    ['GET', '/api/projects'],
    ['GET', `/api/projects/${project}`],
    ['GET', `/api/projects/${project}/application`],
    ['GET', `/api/projects/${project}/assets`],
    ['GET', `/api/projects/${project}/workspace`],
    ['GET', `${base}`],
    ['GET', `${base}/runs/${run}/outputs/${output}`],
    ['GET', `${base}/runs/${run}/presentation/outputs/not-a-uuid`],
    ['POST', `${base}/presentation`],
    ['GET', `${base}/presentation/extra`],
    ['PUT', `${base}/session`],
    ['GET', `${base}/f/start`],
    ['POST', `${base}/f/field-options`],
    ['POST', `${base}/f/aggregate/other`],
    ['POST', `${base}/f/details/x/y`],
    ['POST', `${base}/runs/${run}/other`],
    ['POST', `${base}/runs/${run}/reply/extra`],
    ['GET', `${base}/runs/not-uuid/presentation`],
    ['GET', `${base}/runs/${run}/../presentation`],
    ['GET', `${base}/presentation/%2e%2e/help`],
    ['GET', `${base}/%2e%2e/records`],
    ['GET', `${base}/a%2fb/records`],
    ['GET', `${base}/a%5Cb/records`],
    ['GET', `${base}/%zz/records`],
    ['GET', `${base}/f/records/`],
    ['GET', `/api/projects/${other}/execute/f/records`],
  ] as const;
  for (const [method, path] of denied)
    expect(classifyRuntimeProjectRoute(method, path, project), `${method} ${path}`).toBeUndefined();
  expect(classifyRuntimeProjectRoute('GET', `${base}/runs/records`, project)).toMatchObject({
    kind: 'function',
    functionId: 'runs',
    operation: 'records',
  });
});
