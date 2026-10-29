import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { executionFixture } from '../../../tests/fixtures/execution';
import { newRuntimeSession } from './application-session';
import { ScriptExecution, type ExecutionAuthorizationPhase } from './application-execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';

function setup(prefix: string) {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-engine-auth-'));
  const store = new ProjectStore(root);
  const f = executionFixture(prefix);
  const project = store.create({ name: prefix }).id;
  const apply = () => {
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
  };
  const create = (authorize: (phase: ExecutionAuthorizationPhase) => void) => {
    const db = openDatabase(join(root, project, 'data.sqlite3'));
    const session = newRuntimeSession(db, f.document, 1);
    const execution = new ScriptExecution(
      db,
      f.document,
      session,
      f.root.id,
      {},
      () => {},
      () => {},
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      authorize,
    );
    return execution;
  };
  const ids = () => {
    const list = f.document.functions.find((fn) => fn.type === 'XF100')!;
    return store.applicationList(project, list.id, {}).records.map((row) => row.key.ID);
  };
  return { root, store, f, apply, create, ids };
}

test('a failed authorization immediately before commit rolls back only the uncommitted tail', async () => {
  const h = setup('CommitBoundary');
  try {
    h.f.root.scripts[0]!.text = `
      var first=instance.createTableOperator('Insert','${h.f.table.id}');
      first.setValueOf('ID',1); first.setValueOf('COUNT',1); first.execute(); instance.commit();
      var second=instance.createTableOperator('Insert','${h.f.table.id}');
      second.setValueOf('ID',2); second.setValueOf('COUNT',2); second.execute(); instance.commit();
    `;
    h.apply();
    let execution!: ScriptExecution;
    execution = h.create((phase) => {
      if (phase === 'commit' && execution.state.commits === 1) throw Error('revoked before commit');
    });
    const ended = await execution.start();
    expect(ended.status).toBe('failed');
    expect(ended.error).toContain('revoked before commit');
    expect(ended.commits).toBe(1);
    expect(h.ids()).toEqual(['1']);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('a child dispatch is revalidated before the child can execute any rule or commit', async () => {
  const h = setup('ChildBoundary');
  try {
    h.f.root.scripts[0]!.text = `
      var first=instance.createTableOperator('Insert','${h.f.table.id}');
      first.setValueOf('ID',1); first.setValueOf('COUNT',1); first.execute(); instance.commit();
      instance.callFunction('${h.f.child.id}'); instance.commit();
    `;
    h.f.child.scripts[0]!.text = `
      var child=instance.createTableOperator('Insert','${h.f.table.id}');
      child.setValueOf('ID',2); child.setValueOf('COUNT',2); child.execute(); instance.commit();
    `;
    h.apply();
    let execution!: ScriptExecution;
    execution = h.create((phase) => {
      if (
        phase === 'dispatch' &&
        execution.authorizationFrames().at(-1)?.functionId === h.f.child.id
      )
        throw Error('revoked child dispatch');
    });
    const ended = await execution.start();
    expect(ended.status).toBe('failed');
    expect(ended.error).toContain('revoked child dispatch');
    expect(ended.commits).toBe(1);
    expect(h.ids()).toEqual(['1']);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);
