import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';

const script = (event: string, text: string) => ({
  id: event,
  name: event,
  event,
  phase: '',
  attributes: {},
  text,
});

test('session metadata stays logical and LoginScript attributes and shared functions use separate scopes', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-m2-session-'));
  const store = new ProjectStore(directory);
  store.enableSessionWorkspaceRoots();
  try {
    const f = executionFixture('Metadata');
    Object.assign(f.document.attributes, {
      DatabaseName: 'jdbc:driver:/private/data?password=never-show',
      DatabaseUser: 'private-user',
      DatabasePassword: 'never-show',
      ImageFileFolder: '<CURRENT>/pictures',
      DateFormat: 'jp11',
      SystemFont: 'Sample Font',
      SmtpAdminEmail: 'operator@example.test',
    });
    f.document.editorSystem!.subDBs.push({
      id: 'Archive',
      attributes: { ID: 'Archive', Name: '/private/archive', Password: 'never-show' },
    });
    f.document.scripts = [
      script(
        'LoginScript',
        `
        if (session.status === 'ACT') {
          session.setAttribute('   ', ' blank key ');
          if (typeof helper !== 'undefined') throw Error('wrong scope');
          session.setAttribute('audit', [session.databaseName, session.fileFolder, session.fileName,
            session.imageFileFolder, session.logFileFolder, session.outputFolder, session.adminEmail,
            session.subDBListSize, session.getSubDBName(0), session.getSubDBName('Archive')].join('|'));
          session.setAttribute(' \t__proto__ ', ' \u00a0value\u00a0 ');
        }
      `,
      ),
      script('ScriptFunctions', 'function helper(id) { return session.getFunctionName(id); }'),
    ];
    f.root.scripts[0]!.text = `
      instance.returnMap.put('Name',helper('${f.child.id}'));
      instance.returnMap.put('Status',session.getStatus());
      instance.returnMap.put('Image',session.imageFileFolder);
      instance.returnMap.put('Identity',session.sessionID);
      instance.returnMap.put('Public',[session.dateFormat,session.getDateFormat(),session.systemFont,session.appServerName,
        session.getAttribute(''),session.getAttribute('   '),session.getSystemProperty('user.language')]);
    `;
    f.child.scripts[0]!.text = `
      try { session.databasePassword; } catch(e) { instance.returnMap.put('BYPASS','bad'); }
      instance.commit();
    `;
    const project = store.create({ name: 'Session metadata' }).id;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    const tabA = store.activeApplication(project, 'tab-a').session;
    const tabB = store.activeApplication(project, 'tab-b').session;
    expect(tabA.id).not.toBe(tabB.id);
    expect(tabA.attributes.audit).toBe(
      [
        'xtea://database/main',
        'xtea://project',
        `xtea://project/definitions/${f.document.id}.xeaf`,
        'xtea://project/pictures/',
        'xtea://project/log/',
        '',
        'operator@example.test',
        '1',
        'xtea://database/sub/Archive',
        'xtea://database/sub/Archive',
      ].join('|'),
    );
    expect(Object.hasOwn(tabA.attributes, '__proto__')).toBe(true);
    expect(tabA.attributes['__proto__']).toBe('\u00a0value\u00a0');
    const run = (fn: string) =>
      store.startExecution(
        project,
        fn,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        },
        'tab-a',
      );
    expect(await run(f.root.id)).toMatchObject({
      status: 'completed',
      result: {
        Name: f.child.name,
        Status: 'ACT',
        Image: 'xtea://project/pictures/',
        Identity: tabA.id,
        Public: [
          'jp11',
          'jp11',
          'Sample Font',
          '',
          'blank key',
          null,
          new Intl.Locale(new Intl.DateTimeFormat().resolvedOptions().locale).language,
        ],
      },
    });
    const blocked = await run(f.child.id);
    expect(blocked.status).toBe('failed');
    expect(blocked.error).toContain('databasePassword');
    expect(JSON.stringify(blocked)).not.toContain('never-show');
    expect(store.endApplicationSession(project, 'tab-a')).toEqual({ ended: true });
    expect(store.endApplicationSession(project, 'tab-a')).toEqual({ ended: true });
    expect(store.activeApplication(project, 'tab-a').session.id).not.toBe(tabA.id);
    expect(store.activeApplication(project, 'tab-b').session.id).toBe(tabB.id);

    const broken = structuredClone(f.definition);
    broken.documents[0]!.scripts[0]!.text = `session.setAttribute('partial','value'); throw Error('startup refused');`;
    store.saveApplication(project, 1, broken);
    expect(store.activeApplication(project, 'tab-b').session.id).toBe(tabB.id);
    store.applyApplication(project, 2, f.document.id);
    expect(() => store.activeApplication(project, 'tab-b')).toThrow('startup refused');
    expect(store.observedApplicationSession(project, 'tab-b')).toBeUndefined();
    expect(store.endApplicationSession(project, 'tab-b')).toEqual({ ended: true });
    store.saveApplication(project, 2, f.definition);
    store.applyApplication(project, 3, f.document.id);
    const recovered = store.activeApplication(project, 'tab-b').session;
    expect(recovered.id).not.toBe(tabB.id);
    expect(recovered.attributes).not.toHaveProperty('partial');
  } finally {
    await store.closeExecutions();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('an unlabelled cookie session expires after inactivity without replacing a tab session', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-m2-unlabelled-'));
  const store = new ProjectStore(directory);
  store.enableSessionWorkspaceRoots();
  vi.useFakeTimers();
  try {
    const f = executionFixture('Idle cookie');
    const project = store.create({ name: 'Idle cookie' }).id;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    const auth = 'xtea-auth:' + 'a'.repeat(64) + ':';
    const cookie = randomUUID();
    const client = auth + cookie;
    const tab = auth + 'xtea-tab:' + randomUUID() + ':' + cookie;
    const initial = store.activeApplication(project, client).session.id;
    const separate = store.activeApplication(project, tab).session.id;
    await vi.advanceTimersByTimeAsync(25 * 60_000);
    store.observeUnlabelledClient(client);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(store.observedApplicationSession(project, client)).toBe(initial);
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(store.observedApplicationSession(project, client)).toBeUndefined();
    expect(store.observedApplicationSession(project, tab)).toBe(separate);
    expect(store.activeApplication(project, client).session.id).not.toBe(initial);
  } finally {
    await store.closeExecutions();
    vi.useRealTimers();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('embedded default client expires and logs forced retirement without expiring another client', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-embedded-idle-'));
  vi.useFakeTimers();
  const store = new ProjectStore(directory);
  store.enableSessionWorkspaceRoots();
  try {
    const f = executionFixture('Embedded idle');
    const project = store.create({ name: 'Embedded idle' }).id;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    const initial = store.activeApplication(project).session.id;
    const other = store.activeApplication(project, 'explicit-host').session.id;
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(store.activeApplication(project).session.id).toBe(initial);
    await vi.advanceTimersByTimeAsync(29 * 60_000);
    expect(
      store
        .operationalHistory(project)
        .entries.some(
          ({ record }) => record.sessionId === initial && record.sessionEvent === 'ERR',
        ),
    ).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(
      store
        .operationalHistory(project)
        .entries.filter(
          ({ record }) => record.sessionId === initial && record.sessionEvent === 'ERR',
        ),
    ).toHaveLength(1);
    expect(store.activeApplication(project).session.id).not.toBe(initial);
    expect(store.activeApplication(project, 'explicit-host').session.id).toBe(other);
  } finally {
    await store.closeExecutions();
    vi.useRealTimers();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('ending the last project session clears its unlabelled timer immediately', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-m2-idle-end-'));
  vi.useFakeTimers();
  const store = new ProjectStore(directory);
  try {
    const f = executionFixture('Idle timer');
    const client = 'xtea-auth:' + 'e'.repeat(64) + ':' + randomUUID();
    const projects = [store.create({ name: 'First' }).id, store.create({ name: 'Second' }).id];
    for (const project of projects) {
      store.saveApplication(project, 0, f.definition);
      store.applyApplication(project, 1, f.document.id);
    }
    const baseline = vi.getTimerCount();
    for (const project of projects) store.activeApplication(project, client);
    expect(vi.getTimerCount()).toBe(baseline + 1);
    await store.endApplicationSession(projects[0]!, client);
    expect(vi.getTimerCount()).toBe(baseline + 1);
    await store.endApplicationSession(projects[1]!, client);
    expect(vi.getTimerCount()).toBe(baseline);
  } finally {
    await store.closeExecutions();
    vi.useRealTimers();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('closed tab reclamation ignores a stale page and discards only its own Session', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-m2-tab-'));
  const store = new ProjectStore(directory);
  store.enableSessionWorkspaceRoots();
  try {
    const f = executionFixture('Tab reclaim');
    const project = store.create({ name: 'Tab reclaim' }).id;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    const auth = 'xtea-auth:' + 'a'.repeat(64) + ':xtea-tab:';
    const cookie = randomUUID();
    const first = auth + randomUUID() + ':' + cookie;
    const other = auth + randomUUID() + ':' + cookie;
    const one = store.activeApplication(project, first).session.id;
    const two = store.activeApplication(project, other).session.id;
    vi.useFakeTimers();
    const oldPage = randomUUID(),
      newPage = randomUUID();
    store.observeTabPage(first, oldPage);
    store.releaseTabPage(first, oldPage);
    store.observeTabPage(first, newPage);
    store.releaseTabPage(first, oldPage);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(store.observedApplicationSession(project, first)).toBe(one);
    store.releaseTabPage(first, newPage);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(store.observedApplicationSession(project, first)).toBeUndefined();
    expect(store.observedApplicationSession(project, other)).toBe(two);
  } finally {
    vi.useRealTimers();
    await store.closeExecutions();
    rmSync(directory, { recursive: true, force: true });
  }
});
