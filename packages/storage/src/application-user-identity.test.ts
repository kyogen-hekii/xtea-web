import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { runtimePreloadFixture } from '../../../tests/fixtures/runtime-preload';
import { ProjectStore, type RuntimeUser } from './index';
import type { RuntimeSession } from './application-session';
import nativeExternal from '../../../docs/inventory/driver-external-outcomes-1113b-reference.json';

const script = (text: string) => ({
  id: 'identity',
  name: 'identity',
  event: 'LoginScript',
  phase: '',
  attributes: {},
  text,
});

test('trusted principal attributes reach login, retained and nested scripts without retaining host credentials', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-identity-'));
  try {
    const principals = new Map<string, RuntimeUser>();
    const store = new ProjectStore(root, (project, client) =>
      principals.get(project + ':' + client),
    );
    const f = runtimePreloadFixture();
    f.document.scripts = [
      script(`
        session.setAttribute('LoginID', session.userID);
        session.setAttribute('LoginName', session.getUserName());
        session.setAttribute('LoginEmployee', session.userEmployeeNo);
        session.setAttribute('LoginEmail', session.getUserEmailAddress());
      `),
    ];
    f.root.scripts[0]!.text = `
      if (session.getUserID() !== session.userID || session.getUserName() !== session.userName ||
          session.getUserEmployeeNo() !== session.userEmployeeNo ||
          session.getUserEmailAddress() !== session.userEmailAddress) throw Error('identity mismatch');
      instance.callFunction('CHILD');
      instance.returnMap.put('ROOT_ID', session.getUserID());
      instance.returnMap.put('ROOT_EMAIL', session.userEmailAddress);
    `;
    f.child.scripts[0]!.text = `
      instance.returnMap.put('CHILD_ID', instance.session.userID);
      instance.returnMap.put('CHILD_NAME', instance.getSession().getUserName());
    `;
    const id = store.create({ name: 'Identity' }).id;
    const other = store.create({ name: 'Separate project' }).id;
    for (const project of [id, other]) {
      store.saveApplication(project, 0, f.definition);
      store.applyApplication(project, 1, f.document.id);
    }
    const alice = {
      ID: 'alice',
      Name: 'Alice',
      EmployeeNo: '007',
      EmailAddress: 'alice@example.invalid',
      // An adapter's host-only fields must not become part of a runtime checkpoint.
      passwordHash: 'secret-hash',
      secretCallback: () => 'secret',
    };
    principals.set(id + ':client', alice);
    principals.set(other + ':client', {
      ID: 'bob',
      Name: 'Bob',
      EmployeeNo: '',
      EmailAddress: '',
    });
    const active = store.activeApplication(id, 'client');
    const native = nativeExternal.binary.userAttributes[0]!;
    expect(active.session.attributes).toMatchObject({
      LoginID: native.ID,
      LoginName: native.Name,
      LoginEmployee: native.EmployeeNo,
      LoginEmail: native.EmailAddress,
    });
    expect(active.session.attributes).toMatchObject({
      LoginID: 'alice',
      LoginName: 'Alice',
      LoginEmployee: '007',
      LoginEmail: 'alice@example.invalid',
    });
    expect(JSON.stringify(active)).not.toContain('secret-hash');
    const sessions = (store as unknown as { sessions: Map<string, RuntimeSession> }).sessions;
    expect(sessions.get('client:' + id)?.user).toEqual({
      ID: 'alice',
      Name: 'Alice',
      EmployeeNo: '007',
      EmailAddress: 'alice@example.invalid',
    });
    const run = await store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { ID: 'forged' } },
      'client',
    );
    expect(run.status, run.error).toBe('completed');
    expect(run.result).toMatchObject({
      CHILD_ID: 'alice',
      CHILD_NAME: 'Alice',
      ROOT_ID: 'alice',
      ROOT_EMAIL: 'alice@example.invalid',
    });
    const separate = store.activeApplication(other, 'client');
    const nativeBob = nativeExternal.binary.userAttributes[1]!;
    expect(separate.session.attributes).toMatchObject({
      LoginID: nativeBob.ID,
      LoginName: nativeBob.Name,
      LoginEmployee: nativeBob.EmployeeNo,
      LoginEmail: nativeBob.EmailAddress,
    });
    expect(separate.session.id).not.toBe(active.session.id);

    // Identity includes all four attributes, not just the ID; an old retained result
    // cannot outlive a trusted host changing that identity in the same namespace.
    principals.set(id + ':client', {
      ID: 'alice',
      Name: 'Alice changed',
      EmployeeNo: '008',
      EmailAddress: 'new@example.invalid',
    });
    expect(() => store.executionState(id, run.id, 'client')).toThrow('見つかりません');
    const updated = store.activeApplication(id, 'client');
    expect(updated.session.id).not.toBe(active.session.id);
    expect(updated.session.attributes).toMatchObject({
      LoginID: 'alice',
      LoginName: 'Alice changed',
      LoginEmployee: '008',
      LoginEmail: 'new@example.invalid',
    });
    const updatedRun = await store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'client',
    );
    expect(updatedRun.status).toBe('completed');
    expect(updatedRun.result).toMatchObject({
      ROOT_ID: nativeExternal.binary.userAttributes[2]!.ID,
      ROOT_EMAIL: nativeExternal.binary.userAttributes[2]!.EmailAddress,
      CHILD_NAME: nativeExternal.binary.userAttributes[2]!.Name,
    });
    expect(updatedRun.result).toMatchObject({
      ROOT_ID: 'alice',
      ROOT_EMAIL: 'new@example.invalid',
      CHILD_NAME: 'Alice changed',
    });

    // Another authenticated principal in the same client creates a new session;
    // the previous execution is not available to it, including completed results.
    principals.set(id + ':client', principals.get(other + ':client')!);
    expect(() => store.executionState(id, run.id, 'client')).toThrow('見つかりません');
    const changed = store.activeApplication(id, 'client');
    expect(changed.session.id).not.toBe(active.session.id);
    expect(changed.session.attributes.LoginID).toBe('bob');
    principals.delete(id + ':client');
    expect(() => store.executionState(id, run.id, 'client')).toThrow('見つかりません');
    expect(() => store.activeApplication(id, 'client')).toThrow('選択・認証');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('unbound or incomplete identities never become fabricated attributes; invalid email is rejected', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-identity-missing-'));
  try {
    let principal: RuntimeUser | undefined;
    const store = new ProjectStore(root, () => principal);
    const f = runtimePreloadFixture();
    f.root.scripts[0]!.text = `instance.returnMap.put('USER',session.userID);`;
    const id = store.create({ name: 'Unbound identity' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    // Even a cookie/tab or caller parameter carrying a name is not an identity.
    const unbound = await store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { userID: 'forged' } },
      'xtea-tab:00000000-0000-0000-0000-000000000000:alice',
    );
    expect(unbound.status).toBe('completed');
    expect(unbound.result?.RETURN_CODE).toBe('99');
    expect(unbound.logs.join('\n')).toContain('選択・認証');
    principal = { ID: 'alice' };
    f.document.scripts = [script("session.setAttribute('Email', session.userEmailAddress);")];
    store.saveApplication(id, 1, f.definition);
    store.applyApplication(id, 2, f.document.id);
    expect(() => store.activeApplication(id, 'alice')).toThrow('初期化');
    // Validation occurs before script execution and does not coerce host data.
    principal = { ID: 'alice', EmailAddress: 42 } as unknown as RuntimeUser;
    expect(() => store.activeApplication(id, 'alice')).toThrow('認証済み利用者の属性');
    principal = { ID: 'alice', EmailAddress: '' };
    expect(store.activeApplication(id, 'alice').session.attributes.Email).toBe('');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
