import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { directlyLaunchableFunctions } from '@xtea/model';
import { runtimePreloadFixture } from '../../../tests/fixtures/runtime-preload';
import { runtimePreparation, runtimeUserPreparation } from './application-preparation';
import { bindSession, boundRuntimePreparation, newRuntimeSession } from './application-session';

test('selected-menu preparation is read-only, diagnostic, deduplicated and never an execution grant', () => {
  const { document } = runtimePreloadFixture();
  const before = structuredClone(document);
  const scope = { project: 'project-a', user: 'alice', revision: 1, menuGrant: 'MAIN' };
  const preparation = runtimeUserPreparation(document, scope);
  expect(preparation.summary.requested).toEqual(['ROOT', 'CHILD', 'MISSING', 'BAD', 'FUTURE']);
  expect(preparation.summary.prepared.map((entry) => entry.functionId)).toEqual(['ROOT', 'CHILD']);
  expect(preparation.summary.diagnostics.map((entry) => [entry.functionId, entry.status])).toEqual([
    ['MISSING', 'missing'],
    ['BAD', 'failed'],
    ['FUTURE', 'unsupported'],
  ]);
  expect([
    ...directlyLaunchableFunctions(document, { role: 'runtime', menuGrant: 'MAIN' }),
  ]).toEqual(['ROOT', 'LIST']);
  expect(
    directlyLaunchableFunctions(document, { role: 'runtime', menuGrant: 'MAIN' }).has('CHILD'),
  ).toBe(false);
  expect(document).toEqual(before);
  const skippedDocument = structuredClone(document);
  skippedDocument.attributes.WebSkipPreload = 'T';
  const skipped = runtimeUserPreparation(skippedDocument, scope);
  expect(skipped.summary).toEqual({
    skipped: true,
    requested: ['ROOT', 'CHILD', 'MISSING', 'BAD', 'FUTURE'],
    prepared: [],
    diagnostics: [],
  });
  expect('status' in skipped.prepare('ROOT')).toBe(false); // SKIP_PRELOAD is not denial.
});

test('ALL cannot prepare or diagnose an ambiguous menu even after owner preparation', () => {
  const { document } = runtimePreloadFixture();
  document.menus.push(structuredClone(document.menus[0]!));
  const owner = runtimePreparation(document);
  expect(owner.summary.requested).toContain('MISSING');
  const preparation = runtimeUserPreparation(document, {
    project: 'project-a',
    user: 'alice',
    revision: 1,
    menuGrant: 'ALL',
  });
  expect(preparation.summary.requested).toEqual(['CHILD', 'LIST', 'ROOT']);
  expect(preparation.summary.diagnostics).toEqual([]);
  expect(preparation).not.toBe(owner);
});

test('connection-bound preparation refuses a different document and clears on unscoped rebind', () => {
  const { document } = runtimePreloadFixture();
  const db = new DatabaseSync(':memory:');
  try {
    const session = newRuntimeSession(db, document, 1);
    const preparation = runtimeUserPreparation(document, {
      project: 'p',
      user: 'u',
      revision: 1,
      menuGrant: 'MAIN',
    });
    bindSession(db, session, document, preparation);
    expect(boundRuntimePreparation(db)).toBe(preparation);
    expect(() => bindSession(db, session, structuredClone(document), preparation)).toThrow('一致');
    expect(boundRuntimePreparation(db)).toBe(preparation);
    bindSession(db, session, document);
    expect(boundRuntimePreparation(db)).toBeUndefined();
  } finally {
    db.close();
  }
});

test('preparation cache isolates user, menu set, project, revision and applied document', () => {
  const { document } = runtimePreloadFixture();
  const a = { project: 'one', user: 'alice', revision: 1, menuGrant: 'MAIN' };
  const owner = runtimePreparation(document);
  const main = runtimeUserPreparation(document, a);
  expect(main).not.toBe(owner);
  expect(runtimeUserPreparation(document, { ...a, menuGrant: 'MAIN,MAIN,unknown' })).toBe(main);
  const otherMenu = runtimeUserPreparation(document, { ...a, menuGrant: 'OTHER' });
  expect(otherMenu.summary.requested).toEqual(['CHILD', 'LIST', 'ROOT']);
  const empty = runtimeUserPreparation(document, { ...a, menuGrant: '' });
  expect(empty.summary).toEqual({ skipped: false, requested: [], prepared: [], diagnostics: [] });
  for (const changed of [
    { ...a, user: 'bob' },
    { ...a, project: 'two' },
    { ...a, revision: 2 },
    { ...a, menuGrant: 'OTHER' },
    { ...a, menuGrant: '' },
  ])
    expect(runtimeUserPreparation(document, changed)).not.toBe(main);
  expect(runtimeUserPreparation(structuredClone(document), a)).not.toBe(main);
  const copy = structuredClone(main.summary);
  copy.diagnostics.length = 0;
  expect(main.summary.diagnostics).toHaveLength(3);
  expect(otherMenu.summary.diagnostics).toEqual([]);
  expect(() => runtimeUserPreparation(document, { ...a, user: '' })).toThrow();
  expect(() => runtimeUserPreparation(document, { ...a, revision: 0 })).toThrow();
});
