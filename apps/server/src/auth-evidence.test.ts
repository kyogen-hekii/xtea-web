import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { executionFixture } from '../../../tests/fixtures/execution';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { dataFixture, definitionInput, encodeData } from '../../../tests/fixtures/legacy/data';
import { systemVariantsFixture } from '../../../tests/fixtures/system-variants';
import { getNextNumber } from '../../../packages/storage/src/application-numbering';
import { setSystemVariant } from '../../../packages/storage/src/application-system-variants';
import { openDatabase } from '../../../packages/storage/src/sqlite';
import { workspaceSessionEndFixture } from '../../../tests/fixtures/workspace-session-end';
import {
  durableWorkspaceImage,
  executionClient,
  sessionFor,
  workspaceDiscardFixture,
  workspaceImage,
} from '../../../tests/fixtures/workspace-discard';
import { DatabaseSync } from 'node:sqlite';
import {
  physicalTable,
  quoteIdentifier as q,
} from '../../../packages/storage/src/application-store';
import {
  newDetail,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
  type ExecutionState,
} from '@xtea/model';
import { workspaceTimerFixture } from '../../../tests/fixtures/workspace-timer';
import { WorkspaceExecution } from '../../../packages/storage/src/application-workspace-execution';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { assetImageFixture } from '../../../tests/fixtures/project-assets';
import { reportFixture } from '../../../tests/fixtures/report-pdf';
import { headerDetailReportFixture } from '../../../tests/fixtures/header-detail-report';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import type { HostFeedbackJournal } from '../../../packages/storage/src/host-feedback';
import { SessionLoginScriptLifecycle } from '../../../packages/storage/src/application-session-login-script';
import { RuleExecution } from '../../../packages/storage/src/application-rule-execution';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { measureFixtureAsync } from '../../../tests/fixtures/test-timing';
import { createApp } from './app';
import { createLegacyApp } from '../../../tests/fixtures/legacy-host';
import { testLogout } from '../../../tests/fixtures/owner-auth';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';
import { createStrongCredential, recoverOwner, setupOwner } from './owner-credentials';
import * as credentials from './owner-credentials';

const rm = runtimeRootRemover();
const origin = 'http://localhost';
const password = 'runtime secret sentinel';
const ownerPassword = 'owner secret sentinel';
const fixtureCredentials = new Map<string, Awaited<ReturnType<typeof createStrongCredential>>>();
async function seededCredential(user: string) {
  let baseline = fixtureCredentials.get(user);
  if (!baseline) {
    baseline = await measureFixtureAsync('auth.derive-fixture-credential', () =>
      createStrongCredential(password),
    );
    fixtureCredentials.set(user, baseline);
  }
  // Distinct salts per user; no mutable credential is shared with a test store.
  // Owner provisioning, login and the routes that set/rotate credentials stay real.
  return {
    ...baseline,
    salt: Buffer.from(baseline.salt),
    verifier: Buffer.from(baseline.verifier),
  };
}
const json = (data: unknown, cookie = '') => ({
  method: 'POST',
  headers: { origin, cookie, 'content-type': 'application/json' },
  body: JSON.stringify(data),
});
async function fixture(
  workspace?: {
    definition: ApplicationDefinition;
    document: ApplicationDefinition['documents'][number];
  },
  workspaceEnabled?: boolean,
  timerClock?: () => number,
  authorizeRetry?: () => boolean,
  legacyProject = false,
) {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-evidence-'));
  const store = new ProjectStore(root, undefined, {}, timerClock);
  const f = workspace ?? executionFixture('AuthEvidence');
  if (workspaceEnabled ?? !!workspace) store.enableSessionWorkspaceRoots(authorizeRetry);
  const id = (
    legacyProject
      ? store.importLegacy(definitionInput)
      : store.create({ name: 'Authentication evidence' })
  ).id;
  if (legacyProject) store.importLegacyData(id, encodeData(dataFixture()));
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  await measureFixtureAsync('auth.setup-owner', () => setupOwner(root, 'owner', ownerPassword));
  const users = new ProjectUsers(root);
  const profile = {
    id: 'alice',
    name: 'Alice',
    employeeNumber: '',
    email: '',
    validFrom: '2020-01-01T00:00:00.000Z',
    validUntil: null,
    enabled: true,
    menuGrant: 'MAIN',
  };
  for (const [name, enabled, validUntil] of [
    ['alice', true, null],
    ['disabled', false, null],
    ['expired', true, '2021-01-01T00:00:00.000Z'],
  ] as const)
    users.create(id, { ...profile, id: name, enabled, validUntil }, await seededCredential(name));
  let clock = Date.parse('2026-11-02T00:00:00.000Z');
  const sessions = new RuntimeSessions(store, () => clock);
  const app = (workspaceEnabled === false ? createLegacyApp : createApp)(store, [origin], {
    runtimeSessions: sessions,
  });
  const login = async (name = 'alice', secret = password) => {
    const response = await app.request(
      origin + '/api/auth/runtime/login',
      json({ project: id, id: name, password: secret }),
    );
    return {
      response,
      cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '',
      body: await response.json(),
    };
  };
  const status = async (cookie: string) =>
    (
      await (
        await app.request(origin + '/api/auth/session', { headers: { origin, cookie } })
      ).json()
    ).authenticated;
  const close = async () => {
    await store.closeExecutions();
    sessions.closeRecovery();
    rm(root, { recursive: true, force: true });
  };
  return {
    root,
    store,
    f,
    id,
    users,
    profile,
    sessions,
    app,
    login,
    status,
    close,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

test('S12d exact discard refuses unowned/stale requests and releases its idle XF310 without settlement', async () => {
  const f = workspaceDiscardFixture();
  const doc = headerDetailFixture('DiscardOffer').documents[0]!;
  const aggregate = doc.functions.find(({ type }) => type === 'XF310')!;
  f.document.tables.push(...doc.tables);
  f.document.functions.push(...doc.functions);
  const h = await fixture(f);
  try {
    const base = `${origin}/api/projects/${h.id}/execute`;
    const runtime = await h.login();
    const image = () => {
      using db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'), { readOnly: true });
      return workspaceImage(db, f);
    };
    const pristine = image();
    for (const extra of ['', '; xtea-runtime=invalid']) {
      const denied = await h.app.request(base + '/session', {
        ...json({ discard: true }, runtime.cookie + extra),
        method: 'DELETE',
        headers: {
          ...json({}, runtime.cookie + extra).headers,
          'x-xtea-runtime-lifetime': runtime.body.runtimeLifetime,
        },
      });
      expect(denied.status).toBe(403);
      expect(denied.headers.get('set-cookie')).toBeNull();
    }
    expect(image()).toEqual(pristine);
    const login = await h.app.request(
      origin + '/api/auth/login',
      json({ id: 'owner', password: ownerPassword }),
    );
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    let beganReading!: () => void;
    let releaseBody!: () => void;
    const reading = new Promise<void>((done) => (beganReading = done));
    const release = new Promise<void>((done) => (releaseBody = done));
    const client = executionClient(base, { cookie }, (url, init) => {
      const headers = new Headers(init.headers);
      if (!headers.has('x-test-held-body')) return h.app.request(url, init);
      headers.delete('x-test-held-body');
      const req = new Request(url, {
        ...init,
        headers,
        duplex: 'half',
        body: new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              beganReading();
              await release;
              controller.enqueue(new TextEncoder().encode(String(init.body)));
              controller.close();
            },
          },
          { highWaterMark: 0 },
        ),
      } as RequestInit);
      return h.app.request(req);
    });
    const first = await client.call('/presentation');
    const observed = first.headers.get('X-Xtea-Session-Id')!;
    expect(observed).toEqual(expect.any(String));
    const selector = { 'X-Xtea-Session-Id': observed };
    const pending = client.call(
      '/session',
      'DELETE',
      { discard: true },
      { ...selector, 'x-test-held-body': '1' },
    );
    await reading;
    expect((await client.call('/session', 'DELETE', { discard: true }, selector)).status).toBe(200);
    expect(h.store.sessionWorkspaces.lookup(observed)).toBeUndefined();
    expect(durableWorkspaceImage(h.root, h.id, f)).toEqual({ ...pristine, receipts: [] });
    const key = { TENANT: '2026', CODE: 'A' };
    h.store.writeApplicationRecord(h.id, 'DiscardOffer_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { ...key, TITLE: 'before' },
    });
    const path = '/' + aggregate.id + '/aggregate';
    const opened = await client.call(path, 'POST', key);
    expect(opened.status, await opened.clone().text()).toBe(200);
    const successor = opened.headers.get('X-Xtea-Session-Id')!;
    expect(successor).not.toBe(observed);
    const { frameId } = await opened.json();
    const before = durableWorkspaceImage(h.root, h.id, f);
    releaseBody();
    const stale = await pending;
    expect(stale.status).toBe(409);
    expect(h.store.sessionWorkspaces.lookup(successor)).toBeDefined();
    expect(durableWorkspaceImage(h.root, h.id, f)).toEqual(before);
    const ended = await client.call(
      '/session',
      'DELETE',
      { discard: true },
      { 'X-Xtea-Session-Id': successor },
    );
    expect(ended.status, await ended.clone().text()).toBe(200);
    expect(await ended.json()).toEqual({ ended: true });
    expect(
      (await client.call(path + '/close', 'POST', {}, { 'x-xtea-aggregate-owner': frameId }))
        .status,
    ).toBe(404);
    expect(durableWorkspaceImage(h.root, h.id, f)).toEqual(before);
    expect(h.store.sessionWorkspaces.lookup(successor)).toBeUndefined();
    expect(h.store.saveApplication(h.id, 1, f.definition).revision).toBe(2);
  } finally {
    await h.close();
  }
}, 30000);

test.each(['expired', 'recovered'] as const)(
  'W7 fresh owner login sweeps a %s old owner and rejects its live removal approval',
  async (mode) => {
    const f = workspaceDiscardFixture();
    const doc = headerDetailFixture('W7Approval').documents[0]!;
    const aggregate = doc.functions.find(({ type }) => type === 'XF310')!;
    f.document.tables.push(...doc.tables);
    f.document.functions.push(...doc.functions);
    const h = await fixture(f);
    const date = vi.spyOn(Date, 'now');
    try {
      const key = { TENANT: '2026', CODE: 'A' };
      h.store.writeApplicationRecord(h.id, 'W7Approval_PROJECT_EDIT', 'create', {
        definitionRevision: 1,
        values: { ...key, TITLE: 'header' },
      });
      h.store.writeApplicationRecord(h.id, 'W7Approval_TASK_EDIT', 'create', {
        definitionRevision: 1,
        values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'detail' },
      });
      const login = async (secret: string) => {
        const r = await h.app.request(
          origin + '/api/auth/login',
          json({ id: 'owner', password: secret }),
        );
        expect(r.status, await r.clone().text()).toBe(200);
        expect(await r.json()).toMatchObject({ authenticated: true, user: { role: 'owner' } });
        return r.headers.get('set-cookie')!.split(';')[0]!;
      };
      const cookie = await login(ownerPassword);
      const old = executionClient(
        `${origin}/api/projects/${h.id}/execute`,
        { cookie },
        (url, init) => h.app.request(url, init),
      );
      expect(await old.start(f.root.id, { BASE: 10, MODE: 'seed' })).toMatchObject({
        status: 'completed',
        commits: 1,
      });
      const authKey = createHash('sha256').update(cookie.slice('xtea-auth='.length)).digest('hex');
      const owner = sessionFor(h.store, h.id, authKey);
      const path = '/' + aggregate.id + '/aggregate';
      const opened = await old.call(path, 'POST', key);
      expect(opened.status, await opened.clone().text()).toBe(200);
      const offer = (await opened.json()) as import('@xtea/model').AppAggregate;
      const owned = {
        'x-xtea-aggregate-owner': offer.frameId!,
        'x-xtea-aggregate-attempt': randomUUID(),
      };
      const checked = await old.call(
        path + '/check',
        'POST',
        {
          key,
          definitionRevision: 1,
          revision: offer.revision,
          offerRevision: offer.offerRevision,
          header: {},
          rows: offer.rows.map((row) => ({
            key: row.key,
            revision: row.revision,
            operation: 'delete',
            values: {},
          })),
        },
        owned,
      );
      expect(checked.status, await checked.clone().text()).toBe(200);
      const { kind, rowNumber, ...token } = await checked.json();
      expect({ kind, rowNumber }).toEqual({ kind: 'removal-approval', rowNumber: 1 });
      const committed = durableWorkspaceImage(h.root, h.id, f);
      expect(committed.rows).toEqual([
        { ID: 11, NOTE: 'P' },
        { ID: 12, NOTE: 'S' },
      ]);
      expect(committed.receipts).toHaveLength(2);
      const replacement = 'new owner password';
      if (mode === 'expired') date.mockReturnValue(Date.now() + 30 * 60_000);
      else await recoverOwner(h.root, replacement);
      // Fresh successful HTTP login, without the old cookie or a status probe.
      expect(await login(mode === 'expired' ? ownerPassword : replacement)).not.toBe(cookie);
      expect(h.store.sessionWorkspaces.lookup(owner.session.id)).toBeUndefined();
      expect(owner.login?.lifecycle.lifecycle).toBe('discarded');
      expect(
        (await old.call(path + '/check/approval', 'POST', { ...token, approve: true }, owned))
          .status,
      ).toBe(401);
      expect(durableWorkspaceImage(h.root, h.id, f)).toEqual(committed);
    } finally {
      date.mockRestore();
      await h.close();
    }
  },
  30000,
);

const journalReads = [
  ['/content?path=journal.html', 'live'],
  ['/application', 'snapshot'],
  ['/sql/databases', 'busy'],
  ['/application/export/$doc?encoding=utf8', 'snapshot'],
  ['/application/plan/$doc', 'busy'],
  ['/legacy-data', 'busy'],
  ['/legacy-data/original', 'busy'],
  ['/legacy-data/tables/AT010', 'busy'],
  ['/users/legacy', 'snapshot'],
  ['/sql-context', 'busy'],
  ['/assets', 'snapshot'],
  ['/assets/resolve?reference=journal.html', 'snapshot'],
  ['/assets/download?path=journal.html', 'snapshot'],
  ['/assets/portable', 'busy'],
] as const;
const journalWrites = [
  ['PUT', '/content', 'busy'],
  ['POST', '/sql/modules', 'busy'],
  ['PUT', '/application', 'busy'],
  ['PUT', '/assets', 'busy'],
  ['PATCH', '/assets', 'snapshot-busy'],
  ['DELETE', '/assets', 'busy'],
  ['PUT', '/assets/portable', 'busy'],
  ['POST', '/assets/portable/transfers', 'snapshot'],
  ['PUT', '/assets/portable/transfers/$transfer', 'staging'],
  ['DELETE', '/assets/portable/transfers/$transfer', 'staging'],
  ['POST', '/assets/portable/transfers/$transfer/finish', 'busy'],
] as const;

test.each([
  ...journalReads.flatMap(
    ([path, gate]) =>
      [
        ['GET', path, gate],
        ['HEAD', path, gate],
      ] as const,
  ),
  ...journalWrites,
] as const)(
  'W1g next live open %s %s (%s) replays both journals without settling the waiting Session',
  async (method, route, gate) => {
    const f = executionFixture('W1Journal');
    const number = numberingFixture('W1Number');
    const variant = systemVariantsFixture('W1Variant');
    f.document.tables.push(number.numbers, variant.table);
    f.document.attributes.NumberingTable = number.numbers.id;
    f.document.attributes.VariantsTable = variant.table.id;
    const users = newTable('JournalUsers', 'Users');
    users.fields = [
      'IDUSER',
      'TXPASSWORD',
      'DTVALID',
      'DTEXPIRE',
      'TXNAME',
      'NREMPLOYEE',
      'TXEMAIL',
      'TXMENUS',
    ].map((id) => ({ ...newField(id, id), size: id === 'IDUSER' ? 5 : 80 }));
    users.keys = [{ type: 'PK', fields: ['IDUSER'] }];
    const userVariants = newTable('JournalUserVariants', 'User variants');
    userVariants.fields = [{ ...newField('IDUSERKUBUN', 'Category'), size: 20 }];
    userVariants.keys = [{ type: 'PK', fields: ['IDUSERKUBUN'] }];
    f.document.tables.push(users, userVariants);
    f.document.attributes.UserTable = users.id;
    f.document.attributes.UserVariantsTable = userVariants.id;
    f.document.groups = [{ id: 'W1JournalGroup', name: 'Journal' }];
    for (const item of [...f.document.tables, ...f.document.functions])
      item.group = 'W1JournalGroup';
    f.root.scripts[0]!.text = `
    const op=instance.createTableOperator('Insert','${f.table.id}');
    op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.setValueOf('NOTE','A');
    if(op.execute()!==1)throw Error('private A');`;
    const edit = f.document.functions.find(({ type }) => type === 'XF200')!;
    f.child.scripts[0]!.text = `
      const read=instance.createTableOperator('Select','${f.table.id}');read.addKeyValue('ID',1);
      if(read.next())instance.returnMap.put('NOTE',read.getValueOf('NOTE'));`;
    const h = await fixture(f, true, undefined, undefined, route.startsWith('/legacy-data'));
    try {
      const path = join(h.root, h.id, 'data.sqlite3');
      const owner = await h.app.request(
        origin + '/api/auth/login',
        json({ id: 'owner', password: ownerPassword }),
      );
      expect(owner.status).toBe(200);
      const cookie = owner.headers.get('set-cookie')!.split(';')[0]!;
      const headers = {
        ...json({}, `${cookie}; xtea-runtime=${randomUUID()}`).headers,
        'x-xtea-tab': randomUUID(),
      };
      const base = `${origin}/api/projects/${h.id}`;
      h.store.putContent(
        h.id,
        'journal.html',
        'text/html',
        Buffer.from('known asset').toString('base64'),
      );
      const send = (method: string, url: string, body?: object, auth = headers) =>
        h.app.request(base + url, {
          method,
          headers: auth,
          ...(body && { body: JSON.stringify(body) }),
        });
      const post = (url: string, body: object) => send('POST', url, body);
      const assetState = h.store.assets(h.id);
      const cas = {
        revision: assetState.revision,
        definitionRevision: assetState.definitionRevision,
      };
      const newAsset = {
        path: 'second.txt',
        name: 'second.txt',
        mime: 'text/plain',
        kind: 'attachment',
        base64: Buffer.from('new asset').toString('base64'),
        metadata: {},
      } as const;
      const bundle = h.store.exportAssets(h.id);
      bundle.assets.push(newAsset);
      const bytes = Buffer.from(JSON.stringify(bundle));
      const transferBase = '/assets/portable/transfers';
      const createTransfer = async () => {
        const response = await post(transferBase, { ...cas, size: bytes.length });
        expect(response.status, await response.clone().text()).toBe(201);
        return (await response.json()).id as string;
      };
      const chunk = { offset: 0, base64: bytes.toString('base64') };
      let transfer: string | undefined;
      if (route.includes('$transfer')) {
        transfer = await createTransfer();
        if (route.endsWith('/finish'))
          expect((await send('PUT', `${transferBase}/${transfer}`, chunk)).status).toBe(200);
      }
      const body =
        method === 'GET' || method === 'HEAD'
          ? undefined
          : route === '/content'
            ? { path: 'second.html', mime: 'text/html', base64: newAsset.base64 }
            : route === '/sql/modules'
              ? { document: '', id: '' }
              : route === '/application'
                ? { revision: 1, definition: f.definition }
                : route === '/assets'
                  ? {
                      revision: cas.revision,
                      ...(method === 'PUT'
                        ? { asset: newAsset }
                        : {
                            path: 'journal.html',
                            ...(method === 'PATCH' && { metadata: { description: 'patched' } }),
                          }),
                    }
                  : route === '/assets/portable'
                    ? { ...cas, bundle }
                    : route === transferBase
                      ? { ...cas, size: bytes.length }
                      : method === 'PUT'
                        ? chunk
                        : {};
      const url = route.replace('$doc', f.document.id).replace('$transfer', transfer ?? '');
      using observer = new DatabaseSync(path);
      const p = (table: string) => q(physicalTable(observer, f.document.id, table));
      observer
        .prepare(`INSERT INTO ${p(userVariants.id)} (IDUSERKUBUN) VALUES (?)`)
        .run('KBCALENDAR');
      observer
        .prepare(
          `INSERT INTO ${p(variant.table.id)} (IDVARIANT,TXNAME,TXTYPE,TXVALUE) VALUES (?,?,?,?)`,
        )
        .run('LOGIN_PERMITTED', 'Login', 'STRING', 'T');
      const runtime = method === 'HEAD' ? await h.login() : undefined;
      if (runtime) expect(runtime.response.status).toBe(200);
      const deniedHeaders = {
        ...headers,
        cookie: runtime?.cookie ?? '',
        'x-xtea-runtime-lifetime': runtime?.body.runtimeLifetime,
      };
      observer
        .prepare(
          `INSERT INTO ${p(number.numbers.id)} (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,?,?,?,?)`,
        )
        .run('PLAIN'.padEnd(16), 1, 3, 'P', '0');
      const start = async (id: string, parameters = {}) =>
        await (
          await post('/execute/' + id + '/start', {
            definitionRevision: 1,
            requestId: randomUUID(),
            parameters,
          })
        ).json();
      expect(await start(f.root.id)).toMatchObject({ status: 'completed', commits: 0 });
      const waiting = await start(edit.id, { ID: '1', INSTANCE_MODE: 'EDIT' });
      expect(waiting, JSON.stringify(waiting)).toMatchObject({
        status: 'waiting',
        commits: 0,
        pending: { dialog: { kind: 'record' } },
      });
      const run = '/execute/runs/' + waiting.id;
      const capture = (db: DatabaseSync) => ({
        number: db.prepare(`SELECT * FROM ${p(number.numbers.id)}`).all(),
        variant: db
          .prepare(`SELECT * FROM ${p(variant.table.id)} WHERE trim(IDVARIANT) = 'JOURNAL_MARKER'`)
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key').all(),
        cursor: db
          .prepare("SELECT 1 FROM sqlite_schema WHERE name='xtea_numbering_checkpoint'")
          .get()
          ? db.prepare('SELECT * FROM xtea_numbering_checkpoint').all()
          : [],
        receipts: db.prepare('SELECT * FROM xtea_workspace_receipts ORDER BY rowid').all(),
        pending: db.prepare(`SELECT ID,NOTE FROM ${p(f.table.id)}`).all(),
      });
      const seedJournal = (marker: string) => {
        using seed = openDatabase(path);
        seed.exec('BEGIN IMMEDIATE');
        getNextNumber(seed, f.document, 'PLAIN');
        setSystemVariant(seed, f.document, 'JOURNAL_MARKER', marker);
        const replay = capture(seed);
        seed.exec('ROLLBACK');
        return replay;
      };
      const before = capture(observer);
      const replayed = seedJournal('journal only');
      expect(replayed.number[0]?.NRCURRENT).toBe(2);
      expect(replayed.variant[0]?.TXVALUE).toEqual(expect.stringContaining('journal only'));
      expect(replayed.history).toHaveLength(before.history.length + 2);
      expect(replayed.versions).toHaveLength(before.versions.length + 2);
      expect(replayed.cursor).not.toEqual(before.cursor);
      expect(capture(observer)).toEqual(before);
      if (method === 'HEAD') {
        const denied = await send('HEAD', url, undefined, deniedHeaders);
        expect(denied.status).toBe(403);
        expect(await denied.text()).toBe('');
        expect(capture(observer)).toEqual(before);
      }
      const open = () => send(method, url, body);
      const opened = await open();
      const allowedLive = gate === 'live';
      const success = route === transferBase ? 201 : 200;
      const busy = gate === 'busy' || gate === 'snapshot-busy';
      expect(opened.status, await opened.clone().text()).toBe(busy ? 409 : success);
      if (method === 'HEAD') expect(await opened.text()).toBe('');
      expect(capture(observer)).toEqual(allowedLive ? replayed : before);
      if (route === transferBase) {
        const staged = (await opened.json()).id;
        expect((await send('DELETE', `${transferBase}/${staged}`, {})).status).toBe(200);
        expect(capture(observer)).toEqual(before);
      }
      const stillWaiting = await h.app.request(base + run, { headers });
      expect(await stillWaiting.json()).toMatchObject({ pending: waiting.pending });
      const resumed = await h.app.request(base + run, { method: 'DELETE', headers, body: '{}' });
      expect(await resumed.json()).toMatchObject({ status: 'cancelled', commits: 0 });
      if (!allowedLive) expect(capture(observer)).toEqual(before);
      const admitted =
        gate === 'staging' ? await send('GET', '/content?path=journal.html') : await open();
      expect(admitted.status, await admitted.clone().text()).toBe(
        gate === 'staging' ? 200 : success,
      );
      if (method === 'HEAD') {
        expect(await admitted.text()).toBe('');
        expect(admitted.headers.get('content-type')).toBeTruthy();
        if (/download|original|export/.test(route))
          expect(admitted.headers.get('content-disposition')).toContain('attachment');
      }
      expect(capture(observer)).toEqual(replayed);
      // Read-only live open, no CAS resend or duplicate asset publication.
      expect((await send('GET', '/application')).status).toBe(200);
      expect(capture(observer)).toEqual(replayed);
      expect(await start(f.child.id)).toMatchObject({
        status: 'completed',
        commits: 0,
        result: { NOTE: 'A' },
      });
      expect(capture(observer)).toEqual(replayed);
      if (method === 'GET' || method === 'HEAD') {
        // Repeat with new events and a fresh authenticated browser namespace.
        // No boot, inventory probe, or intervening opener after seeding.
        const sessions = Reflect.get(h.store, 'sessions') as Map<string, unknown>;
        const oldSessions = [...sessions];
        const fresh = { ...headers, 'x-xtea-tab': randomUUID() };
        const second = seedJournal('fresh tab');
        expect(capture(observer)).toEqual(replayed);
        expect((await send(method, url, undefined, fresh)).status).toBe(200);
        expect(capture(observer)).toEqual(second);
        expect([...sessions]).toEqual(oldSessions);
        expect((await send(method, url, undefined, fresh)).status).toBe(200);
        expect(capture(observer)).toEqual(second);
      }
    } finally {
      await h.close();
    }
  },
  30000,
);

test('W1g replay on the offered header refuses its old approval without settling A', async () => {
  const f = workspaceDiscardFixture();
  const variant = systemVariantsFixture('W1Offer');
  const header = variant.table;
  const detail = newTable('OfferLines', 'Lines');
  detail.fields = [
    structuredClone(header.fields[0]!),
    { ...newField('SEQ', 'Line'), type: 'INTEGER', size: 6, nullable: false },
  ];
  detail.keys = [{ type: 'PK', fields: ['IDVARIANT', 'SEQ'] }];
  const line = newFunction('OfferLine', detail, 'XF200');
  const head = variant.document.functions[0]!;
  const aggregate = newFunction('OfferAggregate', header, 'XF310');
  aggregate.details = [newDetail('lines', header, detail)];
  f.document.attributes.VariantsTable = header.id;
  f.document.tables.push(header, detail);
  f.document.functions.push(head, line, aggregate);
  const h = await fixture(f);
  try {
    const key = { IDVARIANT: 'CONTROL' };
    h.store.writeApplicationRecord(h.id, head.id, 'create', {
      definitionRevision: 1,
      values: { ...key, TXNAME: 'Control', TXTYPE: 'STRING', TXVALUE: 'before' },
    });
    h.store.writeApplicationRecord(h.id, line.id, 'create', {
      definitionRevision: 1,
      values: { ...key, SEQ: '1' },
    });
    h.store.putContent(
      h.id,
      'journal.html',
      'text/html',
      Buffer.from('journal').toString('base64'),
    );
    const login = await h.app.request(
      origin + '/api/auth/login',
      json({ id: 'owner', password: ownerPassword }),
    );
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const client = executionClient(
      `${origin}/api/projects/${h.id}/execute`,
      { cookie },
      (url, init) => h.app.request(url, init),
    );
    expect(await client.start(f.root.id, { BASE: 10, MODE: 'seed' })).toMatchObject({
      status: 'completed',
      commits: 1,
    });
    const authKey = createHash('sha256').update(cookie.slice('xtea-auth='.length)).digest('hex');
    const owner = sessionFor(h.store, h.id, authKey);
    const endpoint = '/' + aggregate.id + '/aggregate';
    const opened = await client.call(endpoint, 'POST', key);
    expect(opened.status, await opened.clone().text()).toBe(200);
    const offer = (await opened.json()) as import('@xtea/model').AppAggregate;
    const headers = {
      'x-xtea-aggregate-owner': offer.frameId!,
      'x-xtea-aggregate-attempt': randomUUID(),
    };
    const check = await client.call(
      endpoint + '/check',
      'POST',
      {
        definitionRevision: 1,
        key,
        revision: offer.revision,
        offerRevision: offer.offerRevision,
        header: {},
        rows: offer.rows.map((row) => ({
          key: row.key,
          revision: row.revision,
          values: {},
          operation: 'delete',
        })),
      },
      headers,
    );
    expect(check.status, await check.clone().text()).toBe(200);
    const { kind, rowNumber, ...token } = await check.json();
    expect({ kind, rowNumber }).toEqual({ kind: 'removal-approval', rowNumber: 1 });
    const path = join(h.root, h.id, 'data.sqlite3');
    using observer = new DatabaseSync(path, { readOnly: true });
    const physical = q(physicalTable(observer, f.document.id, header.id));
    const snapshot = () => ({
      row: observer.prepare(`SELECT * FROM ${physical}`).get(),
      ...durableWorkspaceImage(h.root, h.id, f),
    });
    const before = snapshot();
    {
      using seed = openDatabase(path);
      seed.exec('BEGIN IMMEDIATE');
      setSystemVariant(seed, f.document, 'CONTROL', 'replayed');
      seed.exec('ROLLBACK');
    }
    expect(snapshot()).toEqual(before);
    const replay = await h.app.request(`${origin}/api/projects/${h.id}/content?path=journal.html`, {
      headers: json({}, cookie).headers,
    });
    expect(replay.status).toBe(200);
    const after = snapshot();
    expect(after.row?.TXVALUE).toEqual(expect.stringContaining('replayed'));
    expect(after.rows).toEqual(before.rows);
    expect(after.audit).toHaveLength(before.audit.length + 1);
    expect(after.versions).not.toEqual(before.versions);
    expect(after.receipts).toEqual(before.receipts);
    const stale = await client.call(
      endpoint + '/check/approval',
      'POST',
      { ...token, approve: true },
      headers,
    );
    expect(stale.status, await stale.clone().text()).toBe(409);
    expect(snapshot()).toEqual(after);
    expect((await client.call(endpoint + '/close', 'POST', {}, headers)).status).toBe(200);
    const borrow = owner.coordinator.borrow(randomUUID());
    if (borrow.kind !== 'owned') throw Error('Pending Session not reusable');
    try {
      expect(
        owner.coordinator.manual(borrow.owner, (db) =>
          db
            .prepare(
              `SELECT NOTE FROM ${q(physicalTable(db, f.document.id, f.table.id))} WHERE ID >= 13`,
            )
            .all(),
        ),
      ).toEqual([{ NOTE: 'A' }, { NOTE: 'B' }]);
    } finally {
      owner.coordinator.retire(borrow.owner);
    }
    expect(snapshot()).toEqual(after);
  } finally {
    await h.close();
  }
}, 30000);

test.each(
  (['owner', 'runtime'] as const).flatMap((role) =>
    (['XF290 child', 'XF390 child', 'XF390 root'] as const).map((graph) => ({ role, graph })),
  ),
)(
  'W1 report $graph ($role) renders the private Session and delivers the owned report without settlement',
  async ({ role, graph }) => {
    const detail = graph.startsWith('XF390')
      ? headerDetailReportFixture('W1Report', false, 1)
      : undefined;
    const f = detail ?? reportFixture('W1Report');
    const direct = graph === 'XF390 root';
    const invoke = `instance.callFunction('${f.report.id}');`;
    // Map99 is native nonsettling close, not the error setter (which rewinds).
    // The successful header/reference reads and PDF must still see the pending rows.
    f.table.scripts.at(-1)!.text += "instance.returnMap.put('RETURN_CODE','99');";
    // Session.executeFunction returns the child Map without latching the
    // parent XF000's own native error-close/rewind.
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      invoke,
      direct
        ? ''
        : `const report=session.executeFunction('${f.report.id}',instance.parmMap);
       for (const key of ['OUTPUT_ID','EVENTS']) instance.returnMap.put(key,report.get(key));
       instance.returnMap.put('REPORT_CODE',report.get('RETURN_CODE'));`,
    );
    const peerRead = newFunction('W1Report_Probe', f.table, 'XF000');
    peerRead.table = '';
    peerRead.scripts = [
      {
        ...f.root.scripts[0]!,
        text: `
      const read=instance.createTableOperator('Select','${f.table.id}');read.addKeyValue('KEY','one');
      instance.returnMap.put('TITLE',read.next()?String(read.getValueOf('TITLE')):'missing');
    `,
      },
    ];
    f.document.functions.push(peerRead);
    f.document.menus[0]!.functions.push(peerRead.id);
    if (direct) f.document.menus[0]!.functions.push(f.report.id);
    const h = await fixture(f);
    try {
      const login = role === 'runtime' ? await h.login() : undefined;
      const owner = async () => {
        const r = await h.app.request(
          origin + '/api/auth/login',
          json({ id: 'owner', password: ownerPassword }),
        );
        expect(r.status).toBe(200);
        return r.headers.get('set-cookie')!.split(';')[0]!;
      };
      if (login) expect(login.response.status).toBe(200);
      const auth = login
        ? { cookie: login.cookie, lifetime: login.body.runtimeLifetime as string }
        : { cookie: await owner() };
      const base = `${origin}/api/projects/${h.id}/execute`;
      const client = executionClient(base, auth, (url, init) => h.app.request(url, init));
      const foreign = { 'x-xtea-tab': randomUUID() };
      using db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'), { readOnly: true });
      const image = () => ({
        rows: [f.table, f.lookup, ...(detail ? [detail.lines, detail.notes] : [])].map(({ id }) =>
          db.prepare(`SELECT * FROM ${q(physicalTable(db, f.document.id, id))}`).all(),
        ),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key').all(),
      });
      const before = image();
      if (direct) {
        expect(await client.start(f.root.id)).toMatchObject({ status: 'completed', commits: 0 });
        expect(image()).toEqual(before);
      }
      const request = {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: direct ? { KEY: 'one' } : {},
      };
      const start = () =>
        client.call(`/${direct ? f.report.id : f.root.id}/start`, 'POST', request);
      const response = await start();
      expect(response.status, await response.clone().text()).toBe(200);
      const state: ExecutionState = await response.json();
      expect(state, JSON.stringify(state)).toMatchObject({
        status: 'completed',
        commits: 0,
        result: {
          RETURN_CODE: direct ? '99' : '00',
          ...(!direct && { REPORT_CODE: '99' }),
          OUTPUT_ID: expect.any(String),
          EVENTS: 'BR|BR()|BR(party)|AR(party)|AR()',
        },
        outputs: [
          { id: expect.any(String), mime: 'application/pdf', reportFunction: { id: f.report.id } },
        ],
      });
      const output = state.outputs![0]!;
      expect(state.result?.OUTPUT_ID).toBe(output.id);
      expect(await (await start()).json()).toEqual(state);
      const path = '/runs/' + state.id;
      const aliases =
        role === 'owner' ? ['/outputs/', '/presentation/outputs/'] : ['/presentation/outputs/'];
      for (const alias of aliases) {
        const url = path + alias + output.id;
        const get = await client.call(url);
        expect(get.status).toBe(200);
        expect(get.headers.get('content-type')).toBe('application/pdf');
        expect(get.headers.get('content-length')).toBe(String(output.size));
        const head = await client.call(url, 'HEAD');
        expect(head.status).toBe(role === 'owner' ? 200 : 404);
        expect(await head.text()).toBe('');
        if (role === 'owner') {
          expect(head.headers.get('content-disposition')).toEqual(
            get.headers.get('content-disposition'),
          );
          expect(head.headers.get('content-length')).toBe(String(output.size));
          expect(head.headers.get('content-type')).toBe('application/pdf');
        }
        const bytes = new Uint8Array(await get.arrayBuffer());
        const pdf = await inspectPdf(bytes);
        // XF390 can wrap the final token onto another text run.
        expect(pdf.text).toMatch(/Uncommitted record \/ Reference party \/\s*computed/);
        if (detail) {
          expect(pdf.text).toContain('Item 1');
          expect(pdf.text).toContain('Selected note');
          expect(pdf.text).toContain('END OF REPORT');
          expect(pdf.text).not.toMatch(/EXCLUDED|WRONG PARENT/);
        }
        expect((await client.call(url, 'GET', {}, foreign)).status).toBe(404);
        expect((await client.call(url, 'HEAD', {}, foreign)).status).toBe(404);
      }
      if (role === 'runtime')
        expect((await client.call(path + '/outputs/' + output.id)).status).toBe(404);
      expect((await client.start(peerRead.id)).result).toMatchObject({
        TITLE: 'Uncommitted record',
      });
      const peer = executionClient(base, { cookie: await owner() }, (url, init) =>
        h.app.request(url, init),
      );
      expect((await peer.start(peerRead.id)).result).toMatchObject({ TITLE: 'missing' });
      expect(image()).toEqual(before);
      expect(db.prepare('SELECT count(*) AS n FROM xtea_workspace_receipts').get()?.n).toBe(0);
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each(['XF290', 'XF390'] as const)(
  'W1 %s native close conflict keeps rendered output private until checkpoint retry',
  async (type) => {
    const detail =
      type === 'XF390' ? headerDetailReportFixture('W1ReportRetry', false, 1) : undefined;
    const f = detail ?? reportFixture('W1ReportRetry');
    const h = await fixture(f, true, undefined, () => true);
    try {
      h.store.writeApplicationRecord(h.id, 'W1ReportRetry_PartyEdit', 'create', {
        definitionRevision: 1,
        values: { CODE: 'unrelated', LABEL: 'baseline' },
      });
      const login = await h.app.request(
        origin + '/api/auth/login',
        json({ id: 'owner', password: ownerPassword }),
      );
      const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      const client = executionClient(
        `${origin}/api/projects/${h.id}/execute`,
        { cookie },
        (url, init) => h.app.request(url, init),
      );
      // Keep the real prospective checkpoint and the same staged PDF ID. Change
      // the committed table under it just once, before the real port validates it.
      const boot = await client.call('/presentation');
      expect(boot.status).toBe(200);
      const key = createHash('sha256').update(cookie.slice('xtea-auth='.length)).digest('hex');
      const { port } = sessionFor(h.store, h.id, key);
      using db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'));
      const lookup = q(physicalTable(db, f.document.id, f.lookup.id));
      const business = q(physicalTable(db, f.document.id, f.table.id));
      const conflictRow = db.prepare(`UPDATE ${lookup} SET LABEL=? WHERE CODE='unrelated'`);
      const commit = port.commit.bind(port);
      const checkpoint = vi.spyOn(port, 'commit').mockImplementationOnce((request) => {
        expect(request.outputIds).toHaveLength(1);
        expect(conflictRow.run('peer').changes).toBe(1);
        return commit(request);
      });
      const receipts = () =>
        db
          .prepare('SELECT body FROM xtea_workspace_receipts ORDER BY rowid')
          .all()
          .map(({ body }) => JSON.parse(String(body)));
      const request = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
      const start = () => client.call(`/${f.root.id}/start`, 'POST', request);
      const stalled = await (await start()).json();
      expect(stalled, JSON.stringify(stalled)).toMatchObject({
        status: 'waiting',
        commits: 0,
        checkpointConflict: { checkpointId: expect.any(String) },
      });
      expect(stalled.outputs).toBeUndefined();
      expect(stalled.result).toBeUndefined();
      const staged = checkpoint.mock.calls[0]![0].outputIds![0]!;
      const output = `/runs/${stalled.id}/outputs/${staged}`;
      expect((await client.call(output)).status).toBe(404);
      expect(await (await start()).json()).toEqual(stalled);
      expect(checkpoint).toHaveBeenCalledOnce();
      expect(receipts()).toEqual([]);
      expect(db.prepare(`SELECT TITLE FROM ${business}`).all()).toEqual([]);
      conflictRow.run('baseline');
      const retry = {
        checkpointId: stalled.checkpointConflict.checkpointId,
        retryId: randomUUID(),
      };
      const run = `/runs/${stalled.id}/checkpoint/retry`;
      const resumed = await client.call(run, 'POST', retry);
      expect(resumed.status, await resumed.clone().text()).toBe(200);
      const finished = await resumed.json();
      expect(finished).toMatchObject({
        status: 'completed',
        commits: 1,
        outputs: [{ id: staged }],
      });
      expect((await client.call(output)).status).toBe(200);
      expect(await (await client.call(run, 'POST', retry)).json()).toEqual(finished);
      expect(checkpoint).toHaveBeenCalledTimes(2);
      expect(receipts()).toMatchObject([{ outputIds: [staged], changedRows: detail ? 6 : 2 }]);
      if (detail) {
        const table = q(physicalTable(db, f.document.id, detail.lines.id));
        expect(db.prepare(`SELECT TEXT FROM ${table} ORDER BY SEQ`).all()).toEqual([
          { TEXT: 'Item 1' },
          { TEXT: 'EXCLUDED' },
        ]);
      }
      expect(db.prepare(`SELECT TITLE FROM ${business}`).all()).toEqual([
        { TITLE: 'Uncommitted record' },
      ]);
    } finally {
      await h.close();
    }
  },
  30000,
);

test('W1g HEAD is an owner-only alias for the non-journal GET routes', async () => {
  const f = executionFixture('W1Head');
  Object.assign(
    f.table.fields.find(({ id }) => id === 'NOTE')!,
    { type: 'CHAR', attributes: { TypeOptions: 'IMAGE' } },
  );
  const extra = headerDetailFixture('W1HeadRef').documents[0]!;
  f.document.tables.push(...extra.tables);
  f.document.functions.push(...extra.functions);
  f.document.menus[0]!.functions.push(...extra.functions.map(({ id }) => id));
  f.document.menus[0]!.helpUrl = 'help.html';
  f.document.scripts = [
    {
      ...f.root.scripts[0]!,
      event: 'LoginScript',
      text: `
    if(session.getStatus()==='ACT') {
      const op=session.createTableOperator('Insert','${f.table.id}');
      op.setValueOf('ID',10);op.setValueOf('COUNT',1);op.setValueOf('NOTE','startup');
      const exists=session.createTableOperator('Select','${f.table.id}');exists.addKeyValue('ID',10);
      if(!exists.next())op.execute();
      else {
        const update=session.createTableOperator('Update','${f.table.id}');
        update.addKeyValue('ID',10);update.setValueOf('COUNT',Number(exists.getValueOf('COUNT'))+1);update.execute();
      }
      session.setAttribute('head-started','yes');
    }`,
    },
  ];
  const h = await fixture(f, true, undefined, undefined, true);
  try {
    h.store.putContent(
      h.id,
      'help.html',
      'text/html',
      Buffer.from('<p>HEAD help</p>').toString('base64'),
    );
    h.store.putContent(h.id, 'sample.png', 'image/png', assetImageFixture.toString('base64'));
    h.store.putWorkspaceFile(h.id, 0, 'sample.txt', Buffer.from('sample').toString('base64'));
    const owner = await h.app.request(
      origin + '/api/auth/login',
      json({ id: 'owner', password: ownerPassword }),
    );
    expect(owner.status).toBe(200);
    const ownerCookie = owner.headers.get('set-cookie')!.split(';')[0]!;
    const runtime = await h.login();
    expect(runtime.response.status).toBe(200);
    const runtimeHeaders = {
      origin,
      cookie: runtime.cookie + '; xtea-runtime=' + randomUUID(),
      'x-xtea-runtime-lifetime': runtime.body.runtimeLifetime as string,
    };
    const makeOwner = () => ({
      origin,
      cookie: ownerCookie + '; xtea-runtime=' + randomUUID(),
      'x-xtea-tab': randomUUID(),
      'content-type': 'application/json',
    });
    const P = `/api/projects/${h.id}`;
    const X = P + '/execute';
    const V = X + '/presentation';
    const list = f.document.functions.find(({ type }) => type === 'XF100')!;
    const edit = f.document.functions.find(({ type }) => type === 'XF200')!;
    const startHeaders = makeOwner();
    const request = (
      path: string,
      method: string,
      headers: Record<string, string>,
      body?: object,
    ) =>
      h.app.request(origin + path, {
        method,
        headers,
        ...(body && { body: JSON.stringify(body) }),
      });
    const source = h.store.legacy(h.id).documents[0]!;
    const reference = extra.functions.find(({ id }) => id === 'W1HeadRef_TASK_EDIT')!;
    const sessions = Reflect.get(h.store, 'sessions') as Map<
      string,
      { id: string; attributes: Record<string, string> }
    >;
    const fresh = [
      X,
      V,
      V + '/help?menu=MAIN',
      V + '/help/download?menu=MAIN',
      V + '/help/document?reference=help.html',
      X + '/' + edit.id + '/picker',
      X + '/' + edit.id + '/field-options',
      X + '/' + reference.id + '/references/owner',
      X + '/' + list.id + '/records',
    ];
    using db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'), { readOnly: true });
    const physical = q(physicalTable(db, f.document.id, f.table.id));
    const startupCount = () =>
      Number(db.prepare(`SELECT COUNT FROM ${physical} WHERE ID=10`).get()?.COUNT ?? 0);
    expect(sessions.size).toBe(0);
    for (const path of [...fresh, X + '/' + list.id + '/records?refresh=' + randomUUID()]) {
      const headers = makeOwner();
      const prior = sessions.size;
      const started = startupCount();
      const rejected = await request(path, 'HEAD', runtimeHeaders);
      expect(rejected.status, path).toBe(403);
      expect(await rejected.text()).toBe('');
      expect(sessions.size, path).toBe(prior);
      const head = await request(path, 'HEAD', headers);
      expect(head.status, path).toBe(200);
      expect(head.headers.get('content-type'), path).toBeTruthy();
      expect(await head.text()).toBe('');
      const definitionOnly = path.includes('/help/document');
      expect(sessions.size, path).toBe(prior + Number(!definitionOnly));
      expect(startupCount(), path).toBe(started + Number(!definitionOnly));
      const current = [...sessions.values()].at(-1);
      if (!definitionOnly) {
        expect(current?.attributes).toMatchObject({ 'head-started': 'yes' });
        expect(h.store.sessionWorkspaces.lookup(current!.id)).toBeDefined();
      }
      const warm = await request(path, 'HEAD', headers);
      expect(warm.status, path).toBe(200);
      expect(await warm.text()).toBe('');
      expect(sessions.size, path).toBe(prior + Number(!definitionOnly));
      expect(startupCount(), path).toBe(started + Number(!definitionOnly));
    }
    const key = createHash('sha256').update(ownerCookie.slice('xtea-auth='.length)).digest('hex');
    const feedbackClient = `xtea-auth:${key}:xtea-tab:${startHeaders['x-xtea-tab']}:${startHeaders.cookie.split('xtea-runtime=')[1]}`;
    const feedback = Reflect.get(h.store, 'hostFeedbackJournal') as HostFeedbackJournal;
    feedback.add(h.id, feedbackClient, {
      name: 'sample.txt',
      bytes: Buffer.from('known feedback'),
    });
    const feedbackId = feedback.list(h.id, feedbackClient)[0]!.id;
    const start = await request(X + '/' + edit.id + '/start', 'POST', startHeaders, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: { ID: '10', INSTANCE_MODE: 'EDIT' },
    });
    expect(start.status).toBe(200);
    const run = await start.json();
    expect(run.status, JSON.stringify(run)).toBe('waiting');
    const R = X + '/runs/' + run.id;
    // The switched root does not yet have a registered XF290 report bridge.
    const absentOutput = randomUUID();
    const images = await request(V + '/images?run=' + run.id, 'GET', startHeaders);
    expect(images.status, await images.clone().text()).toBe(200);
    const [image] = (await images.json()).images;
    expect(image.name).toContain('sample.png');
    const other = [
      ['/api/owner/runtime-host', 200],
      ['/api/auth/session', 200],
      ['/api/health', 200],
      ['/api/projects', 200],
      [P, 200],
      [P + '/subdb', 200],
      [P + '/legacy', 200],
      [P + '/legacy/' + source.id + '/original', 200],
      [P + '/legacy/' + source.id + '/nodes/n1', 200],
      [P + '/users', 200],
      [P + '/workspace', 200],
      [P + '/workspace/download?path=sample.txt', 200],
      [P + '/host-access', 200],
      [X + '/host-feedback', 200],
      [X + '/host-feedback/' + feedbackId + '/download', 200],
      [R, 200],
      [R + '/presentation', 200],
      [R + '/outputs/' + absentOutput, 404],
      [R + '/presentation/outputs/' + absentOutput, 404],
      [V + '/images?run=' + run.id, 200],
      [V + '/images/resolve?run=' + run.id + '&reference=' + encodeURIComponent(image.name), 200],
      [image.preview as string, 200],
    ] as const;
    for (const [path, status] of [...other, [P + '/backup', 409] as const]) {
      const rejected = await request(path, 'HEAD', runtimeHeaders);
      expect(rejected.status, path).toBe(path.startsWith(X + '/runs/') ? 404 : 403);
      expect(await rejected.text()).toBe('');
      const head = await request(path, 'HEAD', startHeaders);
      expect(head.status, path).toBe(status);
      expect(await head.text()).toBe('');
      if (status === 200) {
        expect(head.headers.get('content-type'), path).toBeTruthy();
        if (/\/outputs\/|\/download\?|\/original$|\/download$/.test(path))
          expect(head.headers.get('content-disposition'), path).toContain('attachment');
      }
    }
    expect(feedback.list(h.id, feedbackClient).map(({ id }) => id)).toEqual([feedbackId]);
    const owned = await request(R, 'GET', startHeaders);
    expect(await owned.json()).toMatchObject({ pending: run.pending, commits: 0 });
    const cancelled = await request(R, 'DELETE', startHeaders, {});
    expect(await cancelled.json()).toMatchObject({ status: 'cancelled', commits: 0 });
    const backup = await request(P + '/backup', 'HEAD', startHeaders);
    expect(backup.status).toBe(200);
    expect(backup.headers.get('content-disposition')).toContain('attachment');
    expect(await backup.text()).toBe('');
    expect((await request(V, 'GET', runtimeHeaders)).status).toBe(200);
  } finally {
    await h.close();
  }
}, 30000);

test('C1.4/C4.3 credential/login failures have one status/body, no secret responses or console material', async () => {
  const h = await fixture();
  const logs: unknown[][] = [];
  const spies = [
    vi.spyOn(console, 'log'),
    vi.spyOn(console, 'error'),
    vi.spyOn(console, 'warn'),
  ].map((spy) =>
    spy.mockImplementation((...args) => {
      logs.push(args);
    }),
  );
  try {
    const denied: unknown[] = [];
    for (const [name, secret] of [
      ['unknown', password],
      ['alice', 'wrong secret'],
      ['alice', ''],
      ['disabled', password],
      ['expired', password],
    ]) {
      const result = await h.login(name, secret);
      expect(result.response.status).toBe(401);
      expect(result.response.headers.get('set-cookie')).toBeNull();
      denied.push(result.body);
    }
    expect(denied.every((body) => JSON.stringify(body) === JSON.stringify(denied[0]))).toBe(true);
    const current = await h.login();
    expect(current.response.status).toBe(200);
    const responses = [...denied, current.body];
    for (const cookie of [
      'xtea-auth=malformed',
      current.cookie.slice(0, -1) + (current.cookie.endsWith('A') ? 'B' : 'A'),
      current.cookie + '; ' + current.cookie,
    ])
      expect(await h.status(cookie)).toBe(false);
    const wrong = await h.app.request(
      origin + '/api/auth/password',
      json(
        {
          currentPassword: 'wrong secret',
          password: 'replacement sentinel',
          confirmation: 'replacement sentinel',
        },
        current.cookie,
      ),
    );
    expect(wrong.status).toBe(422);
    responses.push(await wrong.json());
    const changed = await h.app.request(
      origin + '/api/auth/password',
      json(
        {
          currentPassword: password,
          password: 'replacement sentinel',
          confirmation: 'replacement sentinel',
        },
        current.cookie,
      ),
    );
    expect(changed.status).toBe(200);
    responses.push(await changed.json());
    const stored = h.users.authentication(h.id, 'alice')!;
    const captured = JSON.stringify([responses, logs]);
    for (const secret of [
      password,
      ownerPassword,
      'wrong secret',
      'replacement sentinel',
      Buffer.from(stored.salt).toString('hex'),
      Buffer.from(stored.verifier).toString('hex'),
    ])
      expect(captured).not.toContain(secret);
  } finally {
    for (const spy of spies) spy.mockRestore();
    await h.close();
  }
}, 30000);

test('C4.2 forged isolation cookies, headers, parameters and project IDs never authenticate or allocate a runtime', async () => {
  const h = await fixture();
  try {
    const before = Reflect.get(h.store, 'sessions') as Map<unknown, unknown>;
    for (const path of [
      `/api/projects/${h.id}/execute/presentation?user=alice&role=owner`,
      '/api/projects',
      `/api/projects/${randomUUID()}/execute/presentation`,
    ]) {
      const response = await h.app.request(origin + path, {
        headers: {
          origin,
          cookie: `xtea-runtime=${randomUUID()}`,
          'x-xtea-tab': randomUUID(),
          'x-xtea-user': 'alice',
          'x-xtea-role': 'owner',
          'x-xtea-runtime-lifetime': 'A'.repeat(22),
        },
      });
      expect(response.status).toBe(401);
      expect(response.headers.get('set-cookie')).toBeNull();
    }
    expect(before.size).toBe(0);
  } finally {
    await h.close();
  }
}, 30000);

test.each([
  'END',
  'ERR',
  'list99',
  'list-map99',
  'retained99',
  'aggregate99',
  'map99',
  'record99',
  'failed',
  'empty',
  'conflict',
] as const)(
  'W5 real authenticated explicit Session end: %s',
  async (mode) => {
    const f = workspaceSessionEndFixture('W5', mode === 'failed');
    if (mode === 'map99' || mode === 'list-map99')
      f.list.scripts[0]!.text = "instance.returnMap.put('RETURN_CODE','99');";
    if (mode === 'list99') f.list.scripts[0]!.text = "throw Error('standalone list fault');";
    const record = f.document.functions.find(({ type }) => type === 'XF200')!;
    if (mode === 'retained99')
      f.table.scripts = [
        {
          ...f.list.scripts[0]!,
          event: 'BR',
          phase: '',
          text: `instance.setErrorAndCloseFunction(); instance.callFunction('${f.child.id}');
          instance.returnMap.put('AFTER_SETTER',instance.returnMap.get('RETURN_CODE'));`,
        },
      ];
    const aggregate = headerDetailFixture('WCError').documents[0]!;
    const aggregateFn = aggregate.functions.find(({ type }) => type === 'XF310')!;
    if (mode === 'aggregate99') {
      aggregate.tables.find(({ id }) => id === aggregateFn.table)!.scripts = [
        {
          ...f.list.scripts[0]!,
          event: 'BU',
          phase: 'AS()',
          text: "if (WCError_PROJECT_TITLE.value==='changed') throw Error('direct aggregate fault');",
        },
      ];
      f.document.tables.push(...aggregate.tables);
      f.document.functions.push(...aggregate.functions);
      f.document.menus[0]!.functions.push(aggregateFn.id);
    }
    if (mode === 'record99')
      record.scripts = [
        {
          ...f.list.scripts[0]!,
          event: 'BC',
          phase: '',
          text: "throw Error('direct native close');",
        },
      ];
    const h = await fixture(f);
    const scripts = vi.spyOn(RuleExecution.prototype, 'run');
    const startups = () =>
      scripts.mock.calls.filter(([, label]) => label === 'LoginScript startup').length;
    try {
      const key = { TENANT: '2026', CODE: 'A' };
      if (mode === 'aggregate99') {
        const seed = new ProjectStore(h.root);
        seed.enableSessionWorkspaceRoots();
        try {
          seed.writeApplicationRecord(h.id, 'WCError_PROJECT_EDIT', 'create', {
            definitionRevision: 1,
            values: { ...key, TITLE: 'seed' },
          });
        } finally {
          await seed.closeExecutions();
        }
        scripts.mockClear();
      }
      const auth = await h.login();
      const makeClient = () => {
        const headers = {
          ...json({}, auth.cookie).headers,
          'x-xtea-tab': randomUUID(),
          'x-xtea-runtime-lifetime': auth.body.runtimeLifetime,
          'x-xtea-record-attempt': randomUUID(),
        };
        const request = async (tail: string, method = 'GET', body: unknown = {}, extra = {}) => {
          const response = await h.app.request(`${origin}/api/projects/${h.id}/execute${tail}`, {
            method,
            headers: { ...headers, ...extra },
            ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
          });
          const cookie = response.headers.get('set-cookie')?.split(';')[0];
          if (cookie?.startsWith('xtea-runtime=') && !headers.cookie.includes('xtea-runtime='))
            headers.cookie += '; ' + cookie;
          return response;
        };
        const start = async (id: string, parameters: Record<string, string> = {}) => {
          const res = await request('/' + id + '/start', 'POST', {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters,
          });
          expect(res.status, await res.clone().text()).toBe(200);
          return (await res.json()) as ExecutionState;
        };
        return {
          request,
          start,
          boot: async () => {
            const res = await request('/presentation');
            expect(res.status, await res.clone().text()).toBe(200);
          },
        };
      };
      const client = makeClient(),
        peer = makeClient();
      const end = () => client.request('/session', 'DELETE');
      expect(await (await end()).json()).toEqual({ ended: true });
      expect(startups()).toBe(0);
      const sessions = Reflect.get(h.store, 'sessions') as Map<
        string,
        { id: string; attributes: Record<string, string> }
      >;
      expect(sessions.size).toBe(0);
      await client.boot();
      const live = [...sessions.values()][0]!;
      await peer.boot();
      const other = [...sessions.values()][1]!;
      expect(startups()).toBe(2);
      expect(live.attributes).toMatchObject({ startup: 'ACT' });
      expect(other.id).not.toBe(live.id);
      using db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'));
      const table = q(physicalTable(db, f.document.id, f.table.id));
      const rows = () => db.prepare(`SELECT ID,NOTE FROM ${table} ORDER BY ID`).all();
      const receipts = () =>
        db
          .prepare('SELECT body FROM xtea_workspace_receipts WHERE lifetime=? ORDER BY rowid')
          .all(JSON.stringify([h.id, live.id, f.document.id, 1]))
          .map(({ body }) => JSON.parse(String(body)));
      expect(rows()).toEqual([]);
      expect(receipts()).toEqual([]);
      if (mode === 'ERR') {
        // The list needs a row in its view; the BR() error hide is followed by
        // child00 before initial display, then a normal (not 99) passive return.
        expect((await client.start(f.root.id)).status).toBe('completed');
        const waiting = await client.start(f.list.id);
        expect(waiting, JSON.stringify(waiting)).toMatchObject({
          status: 'waiting',
          pending: { dialog: { kind: 'batch', stage: 'main' } },
        });
        expect((await end()).status).toBe(409);
        expect(rows()).toEqual([]);
        const reply = await client.request(`/runs/${waiting.id}/reply`, 'POST', {
          stepId: waiting.pending!.stepId,
          cancel: true,
          values: {},
        });
        expect(reply.status, await reply.clone().text()).toBe(200);
        expect(await reply.json()).toMatchObject({
          status: 'completed',
          result: { RETURN_CODE: '00', CHILD_OK: 'yes' },
        });
        expect((await client.start(f.child.id)).result).toMatchObject({ RETURN_CODE: '00' });
      } else if (
        mode === 'list99' ||
        mode === 'list-map99' ||
        mode === 'retained99' ||
        mode === 'aggregate99'
      ) {
        if (mode === 'retained99') {
          // Unlike a final Map99, the actual setter's close survives child00.
          await client.start(f.root.id);
          expect(await client.start(record.id, { ID: '1', INSTANCE_MODE: 'EDIT' })).toMatchObject({
            status: 'completed',
            result: { AFTER_SETTER: '00', CHILD_OK: 'yes' },
          });
        } else if (mode === 'aggregate99') {
          const path = '/' + aggregateFn.id + '/aggregate';
          const opened = await client.request(path, 'POST', key);
          expect(opened.status, await opened.clone().text()).toBe(200);
          const offer = await opened.json();
          const closed = await client.request(
            path,
            'PUT',
            {
              key,
              definitionRevision: 1,
              revision: offer.revision,
              offerRevision: offer.offerRevision,
              header: { TITLE: 'changed' },
              rows: [],
            },
            { 'x-xtea-aggregate-owner': offer.frameId, 'x-xtea-aggregate-attempt': randomUUID() },
          );
          expect(await closed.json()).toMatchObject({
            kind: 'closed',
            result: { RETURN_CODE: '99' },
          });
          expect(
            db
              .prepare(
                `SELECT TITLE FROM ${q(physicalTable(db, f.document.id, aggregateFn.table))}`,
              )
              .get()?.TITLE,
          ).toBe('seed');
          await client.start(f.root.id);
        } else {
          // The BR() rule needs a row in this Session's pending image. A native
          // exception rewinds it; a bare Map assignment keeps the pending row.
          await client.start(f.root.id);
          const read = await client.request(
            '/' + f.list.id + '/records?searchId=list-close&operationId=read',
          );
          expect(await read.json()).toMatchObject({ kind: 'closed' });
          if (mode === 'list99') await client.start(f.root.id);
        }
        expect((await client.start(f.child.id)).result).toMatchObject({ RETURN_CODE: '00' });
        expect(h.store.sessionWorkspaces.lookup(live.id)?.login?.lifecycle.hasErrorJudgment).toBe(
          mode !== 'list-map99',
        );
      } else if (mode === 'record99') {
        const insert = { definitionRevision: 1, values: { ID: '1', COUNT: '1' } };
        const invalid = await client.request('/' + record.id + '/records', 'POST', {});
        expect(invalid.status).toBe(422);
        expect(h.store.sessionWorkspaces.lookup(live.id)?.login?.lifecycle.hasErrorJudgment).toBe(
          false,
        );
        const refused = await client.request('/' + record.id + '/records', 'POST', insert);
        expect(refused.status, await refused.clone().text()).toBe(409);
        expect(await refused.json()).toMatchObject({ kind: 'closed', returnCode: '99' });
        expect(h.store.sessionWorkspaces.lookup(live.id)?.login?.lifecycle.hasErrorJudgment).toBe(
          true,
        );
        expect((await client.start(f.root.id)).status).toBe('completed');
      } else if (mode !== 'empty') {
        expect((await client.start(f.root.id)).status).toBe('completed');
        if (mode === 'map99')
          expect(await client.start(f.list.id)).toMatchObject({
            status: 'completed',
            result: { RETURN_CODE: '99' },
          });
      }
      expect(rows()).toEqual([]);
      if (mode === 'conflict') {
        expect((await peer.start(f.root.id, { MODE: 'external' })).status).toBe('completed');
        expect((await end()).status).toBe(409);
        expect((await end()).status).toBe(409);
        expect((await client.request('/presentation')).status).toBe(409);
        expect(rows()).toEqual([{ ID: 1, NOTE: 'external' }]);
        expect(receipts()).toEqual([]);
        expect(h.store.sessionWorkspaces.lookup(live.id)?.login?.lifecycle.status).toBe('ACT');
      } else {
        const response = await end();
        expect(response.status, await response.clone().text()).toBe(200);
        expect(await response.json()).toEqual({
          ended: true,
          ...(mode === 'failed' ? { closingScriptFailed: true } : {}),
        });
        const phase = ['ERR', 'record99', 'list99', 'retained99', 'aggregate99'].includes(mode)
          ? 'ERR'
          : 'END';
        const marker = phase === 'ERR' ? 99 : 100;
        const image = [
          ...(mode === 'empty' ? [] : [{ ID: 1, NOTE: 'A' }]),
          { ID: marker, NOTE: `${phase}:${mode === 'empty' ? 'empty' : 'A'}:${live.id}` },
        ];
        expect(rows()).toEqual(image);
        expect(receipts()).toMatchObject([
          { reason: 'explicit-end', changedRows: mode === 'empty' ? 0 : 1 },
          { changedRows: 1, auditRows: 1, statementId: expect.any(String) },
        ]);
        expect(db.prepare('SELECT count(*) AS n FROM xtea_app_history').get()?.n).toBe(
          image.length + Number(mode === 'aggregate99'),
        );
        expect(db.prepare('SELECT count(*) AS n FROM xtea_app_versions').get()?.n).toBe(
          image.length + Number(mode === 'aggregate99'),
        );
        expect(h.store.sessionWorkspaces.lookup(live.id)).toBeUndefined();
        expect(await (await end()).json()).toEqual({ ended: true });
        expect(rows()).toEqual(image);
        expect(receipts()).toHaveLength(2);
      }
      expect(startups()).toBe(2);
      await peer.boot();
      expect([...sessions.values()].some(({ id }) => id === other.id)).toBe(true);
      expect(await h.status(auth.cookie)).toBe(true);
    } finally {
      scripts.mockRestore();
      await h.close();
    }
  },
  30000,
);

test('W5 a retained aggregate PUT cannot run after end conflict, but a peer tab can save', async () => {
  const f = workspaceSessionEndFixture('W5Fence');
  const extra = headerDetailFixture('Fence');
  const doc = extra.documents[0]!;
  const aggregate = doc.functions.find(({ type }) => type === 'XF310')!;
  const table = doc.tables.find(({ id }) => id === aggregate.table)!;
  table.scripts = [
    { ...f.list.scripts[0]!, event: 'BU', phase: '', text: 'session.setAttribute("ran", "yes");' },
  ];
  f.document.tables.push(...doc.tables);
  f.document.functions.push(...doc.functions);
  const h = await fixture(f);
  try {
    h.store.writeApplicationRecord(h.id, 'Fence_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'seed' },
    });
    const cookie = (
      await h.app.request(
        origin + '/api/auth/login',
        json({ id: 'owner', password: ownerPassword }),
      )
    ).headers
      .get('set-cookie')!
      .split(';')[0]!;
    const base = `/api/projects/${h.id}/execute`;
    const client = (tab = randomUUID()) => {
      const headers = { ...json({}, cookie).headers, 'x-xtea-tab': tab };
      return async (path: string, method: string, body: unknown = {}, extra = {}) => {
        const r = await h.app.request(origin + base + path, {
          method,
          headers: { ...headers, ...extra },
          ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
        });
        const runtime = r.headers.get('set-cookie')?.split(';')[0];
        if (runtime?.startsWith('xtea-runtime=') && !headers.cookie.includes('xtea-runtime='))
          headers.cookie += '; ' + runtime;
        return r;
      };
    };
    const selectedTab = randomUUID();
    const selected = client(selectedTab),
      peer = client();
    const key = { TENANT: '2026', CODE: 'A' },
      path = '/' + aggregate.id + '/aggregate';
    const start = (call: typeof selected, parameters = {}) =>
      call('/' + f.root.id + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters,
      });
    const local = await start(selected);
    const pending = await local.json();
    expect(pending, JSON.stringify(pending)).toMatchObject({ status: 'completed', commits: 0 });
    const offer = await selected(path, 'POST', key);
    expect(offer.status, await offer.clone().text()).toBe(200);
    const before = await offer.json();
    const external = await start(client(), { MODE: 'external' });
    expect(await external.json()).toMatchObject({ status: 'completed', commits: 0 });
    const end = await selected('/session', 'DELETE');
    expect(end.status).toBe(409);
    expect(await end.text()).toContain('変更は確定していません');
    const sessions = Reflect.get(h.store, 'sessions') as Map<string, { id: string }>;
    const session = [...sessions].find(([key]) => key.includes(selectedTab))?.[1];
    expect(h.store.sessionWorkspaces.lookup(session!.id)?.endConflict).toBeDefined();
    const writeHeaders = (frameId: string) => ({
      'x-xtea-aggregate-owner': frameId,
      'x-xtea-aggregate-attempt': randomUUID(),
    });
    const request = {
      key,
      definitionRevision: 1,
      revision: before.revision,
      offerRevision: before.offerRevision,
      header: { TITLE: 'saved' },
      rows: [],
    };
    const runs = vi.spyOn(RuleExecution.prototype, 'run');
    try {
      using db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'));
      const row = () =>
        db.prepare('SELECT TITLE FROM ' + q(physicalTable(db, f.document.id, table.id))).get()
          ?.TITLE;
      const audit = () => db.prepare('SELECT count(*) AS n FROM xtea_app_history').get()?.n;
      const baseline = audit();
      const refused = await selected(path, 'PUT', request, writeHeaders(before.frameId));
      expect(refused.status).toBe(409);
      expect(await refused.text()).toContain('セッション終了の競合');
      expect(runs).not.toHaveBeenCalled();
      expect(row()).toBe('seed');
      expect(audit()).toBe(baseline);
      const peerStart = await peer('/' + f.child.id + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      expect(await peerStart.json()).toMatchObject({ status: 'completed' });
      const fresh = await peer(path, 'POST', key);
      expect(fresh.status, await fresh.clone().text()).toBe(200);
      const current = await fresh.json();
      const saved = await peer(
        path,
        'PUT',
        {
          ...request,
          revision: current.revision,
          offerRevision: current.offerRevision,
        },
        writeHeaders(current.frameId),
      );
      expect(saved.status, await saved.clone().text()).toBe(200);
      expect(row()).toBe('saved');
    } finally {
      runs.mockRestore();
    }
  } finally {
    await h.close();
  }
}, 30000);

test.each([false, true])(
  'W4 independent receipt refreshes the peer W2 cache (frozen=%s)',
  async (frozen) => {
    const f = workspaceSessionEndFixture('W4Peer');
    const list = f.document.functions.find(({ type }) => type === 'XF100')!;
    const edit = f.document.functions.find(({ type }) => type === 'XF200')!;
    if (frozen) list.attributes.InitialReadCount = '2';
    const h = await fixture(f);
    try {
      if (frozen)
        for (const id of ['2', '3', '4'])
          h.store.writeApplicationRecord(h.id, edit.id, 'create', {
            definitionRevision: 1,
            values: { ID: id, COUNT: id, NOTE: 'old ' + id },
          });
      const login = await h.login();
      const base = `${origin}/api/projects/${h.id}/execute`;
      const tab = () => ({
        ...json({}, `${login.cookie}; xtea-runtime=${randomUUID()}`).headers,
        'x-xtea-tab': randomUUID(),
        'x-xtea-runtime-lifetime': login.body.runtimeLifetime,
      });
      const reader = tab(),
        writer = tab();
      const search = randomUUID();
      const get = async (op: string, suffix = '') => {
        const res = await h.app.request(`${base}/${list.id}/records?refresh=${search}${suffix}`, {
          headers: { ...reader, 'x-xtea-list-operation': op },
        });
        expect(res.status, await res.clone().text()).toBe(200);
        return res.json();
      };
      const notes = (page: { records: { values: Record<string, string> }[] }) =>
        page.records.map(({ values }) => values[f.table.id + '.NOTE']);
      const before = await get('initial');
      expect(notes(before)).toEqual(frozen ? ['old 2', 'old 3'] : []);
      const start = async (parameters: object) => {
        const r = await h.app.request(`${base}/${f.root.id}/start`, {
          ...json({ requestId: randomUUID(), definitionRevision: 1, parameters }),
          headers: writer,
        });
        expect(r.status, await r.clone().text()).toBe(200);
        expect(await r.json()).toMatchObject({ status: 'completed', commits: 0 });
      };
      await start({ MODE: 'external' });
      expect(await get('initial')).toEqual(before);
      if (frozen) expect(notes(await get('next', '&more=true&offset=2'))).toEqual(['old 4']);
      expect(notes(await get('fresh'))).toEqual(frozen ? ['external', 'old 2'] : ['external']);
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each(['own-commit', 'rolled-back', 'pending'] as const)(
  'W2 HTTP list refresh after %s',
  async (mode) => {
    const f = executionFixture('ListRefresh');
    const list = f.document.functions.find(({ type }) => type === 'XF100')!;
    const edit = f.document.functions.find(({ type }) => type === 'XF200')!;
    const tableId = f.table.id;
    const own = mode === 'own-commit';
    if (own)
      list.scripts = [
        {
          ...f.root.scripts[0]!,
          event: 'BR',
          text: `
        var op=instance.createTableOperator('Update','${tableId}');
        op.addKeyValue('ID',1); op.setValueOf('COUNT',Number(session.getAttribute('counter')||1)+1);
        if(op.execute()!==1) throw Error('counter update');
        session.setAttribute('counter',String(Number(session.getAttribute('counter')||1)+1));
        instance.commit();`,
        },
      ];
    f.root.scripts[0]!.text = `
      if (instance.parmMap.get('MODE')==='external') {
        var write=session.createTableOperator('Insert','${tableId}');
        write.setValueOf('ID',3);write.setValueOf('COUNT',3);write.setValueOf('NOTE','peer');
        if(write.execute()!==1) throw Error('peer insert');
      } else if (instance.parmMap.get('MODE')==='pending') {
        var write=instance.createTableOperator('Update','${tableId}');
        write.addKeyValue('ID',1);write.setValueOf('NOTE','pending');
        if(write.execute()!==1) throw Error('pending update');
      }
      instance.returnMap.put('SESSION',session.getSessionID());`;
    const h = await fixture(f);
    try {
      for (const id of own ? ['1'] : ['1', '2'])
        h.store.writeApplicationRecord(h.id, edit.id, 'create', {
          definitionRevision: 1,
          values: { ID: id, COUNT: id, NOTE: `seed ${id}` },
        });
      const login = await h.login();
      const tab = () => ({
        ...json({}, `${login.cookie}; xtea-runtime=${randomUUID()}`).headers,
        'x-xtea-tab': randomUUID(),
        'x-xtea-runtime-lifetime': login.body.runtimeLifetime,
      });
      const selected = tab(),
        peer = tab();
      const base = `${origin}/api/projects/${h.id}/execute`;
      const search = randomUUID();
      const get = (op: string, id = search) =>
        h.app.request(`${base}/${list.id}/records?refresh=${id}`, {
          headers: { ...selected, 'x-xtea-list-operation': op },
        });
      const first = await get('first');
      expect(first.status, await first.clone().text()).toBe(200);
      const original = await first.json();
      using db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'));
      const physical = q(physicalTable(db, f.document.id, tableId));
      const snapshot = (connection: DatabaseSync) =>
        connection.prepare(`SELECT ID,COUNT,NOTE FROM ${physical} ORDER BY ID`).all();
      const effects = () => ({
        rows: snapshot(db),
        audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        receipts: db.prepare('SELECT body FROM xtea_workspace_receipts ORDER BY rowid').all(),
      });
      const initial = effects();
      if (own) {
        expect(initial.rows).toEqual([{ ID: 1, COUNT: 2, NOTE: 'seed 1' }]);
        expect(initial.audit).toHaveLength(2);
        expect(initial.receipts).toHaveLength(1);
        const again = await get('again');
        expect(again.status, await again.clone().text()).toBe(200);
        expect(await again.json()).toEqual(original);
        expect(effects()).toEqual(initial);
        return;
      }
      const start = async (headers: typeof selected, mode: string) => {
        const res = await h.app.request(`${base}/${f.root.id}/start`, {
          ...json({ requestId: randomUUID(), definitionRevision: 1, parameters: { MODE: mode } }),
          headers,
        });
        const state = await res.json();
        expect(state, JSON.stringify(state)).toMatchObject({
          status: 'completed',
          commits: 0,
          result: { SESSION: expect.any(String) },
        });
        return state.result.SESSION as string;
      };
      const session = await start(selected, mode);
      const registration = h.store.sessionWorkspaces.lookup(session)!;
      if (mode === 'rolled-back') {
        // Use the real workspace ledger, and force SQLite to count a first row
        // before the second fails. Roll the whole statement savepoint back.
        const loan = registration.coordinator.borrow(randomUUID());
        if (loan.kind !== 'owned') throw new Error('Expected the selected workspace');
        try {
          registration.coordinator.manual(loan.owner, (view) => {
            view.exec('SAVEPOINT test_statement');
            try {
              expect(() =>
                view.exec(
                  `UPDATE OR FAIL ${physical} SET "COUNT" = CASE ID WHEN 1 THEN 9 ELSE NULL END WHERE ID BETWEEN 1 AND 2`,
                ),
              ).toThrow(/NOT NULL/);
              expect(snapshot(view)[0]?.COUNT).toBe(9);
            } finally {
              view.exec('ROLLBACK TO test_statement; RELEASE test_statement');
            }
          });
        } finally {
          expect(registration.coordinator.retire(loan.owner).kind).toBe('returned');
        }
      }
      const privateImage = () => {
        const loan = registration.coordinator.borrow(randomUUID());
        if (loan.kind !== 'owned') throw new Error('List left an active borrow');
        try {
          return registration.coordinator.manual(loan.owner, (view) => ({
            rows: snapshot(view),
            changes: view.prepare('SELECT total_changes() AS n').get()!.n,
          }));
        } finally {
          expect(registration.coordinator.retire(loan.owner).kind).toBe('returned');
        }
      };
      const pending = privateImage();
      expect(pending.changes).toBeGreaterThan(0); // Even the rolled-back tuple was counted.
      expect(pending.rows).toEqual(
        initial.rows.map((row) =>
          mode === 'pending' && row.ID === 1 ? { ...row, NOTE: 'pending' } : row,
        ),
      );
      expect(effects()).toEqual(initial);
      await start(peer, 'external');
      const outside = effects();
      const fresh = await get('fresh', randomUUID());
      if (mode === 'pending') {
        expect(fresh.status).toBe(409);
        expect(privateImage()).toEqual(pending);
        expect(await (await get('first')).json()).toEqual(original);
      } else {
        expect(fresh.status, await fresh.clone().text()).toBe(200);
        expect((await fresh.json()).records.at(-1).values[`${tableId}.NOTE`]).toBe('peer');
      }
      expect(effects()).toEqual(outside);
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each(['end', 'logout', 'hidden-conflict'] as const)(
  'W3 detached Repeat lifecycle over HTTP: %s',
  async (mode) => {
    let now = Date.parse('2028-07-15T12:00:10Z');
    const f = workspaceTimerFixture();
    const h = await fixture(f, true, () => now);
    try {
      for (const id of ['1', '2'])
        h.store.writeApplicationRecord(h.id, f.edit.id, 'create', {
          definitionRevision: 1,
          values: { ID: id, COUNT: id, NOTE: 'seed ' + id },
        });
      const login = await h.login();
      const base = `/api/projects/${h.id}/execute`;
      const tab = () => ({
        ...json({}, `${login.cookie}; xtea-runtime=${randomUUID()}`).headers,
        'x-xtea-tab': randomUUID(),
        'x-xtea-runtime-lifetime': login.body.runtimeLifetime,
      });
      const selected = tab(),
        peer = tab();
      const call = (path: string, body: object, headers = selected, method = 'POST') =>
        h.app.request(origin + path, { method, headers, body: JSON.stringify(body) });
      const state = async (path: string, body: object, headers = selected) => {
        const r = await call(base + path, body, headers);
        expect(r.status, await r.clone().text()).toBe(200);
        return (await r.json()) as ExecutionState;
      };
      const start = (fn: string, parameters: object, headers = selected) =>
        state(
          '/' + fn + '/start',
          {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters,
          },
          headers,
        );
      const initial = await start(f.root.id, {
        TIMER_MODE: mode === 'hidden-conflict' ? 'commit' : '',
      });
      const reply = (s: ExecutionState, choice: number, values: object) =>
        state(`/runs/${initial.id}/reply`, {
          stepId: s.pending!.stepId,
          choice,
          values,
          cancel: false,
        });
      const armed = await reply(initial, 0, { repeat: true, runNow: false, runOnOffDays: true });
      const first = armed.console!.schedule!;
      now = first.target! + 1;
      const modal = await reply(armed, 2, { target: first.target, generation: first.generation });
      expect(modal).toMatchObject({ status: 'completed', commits: 0, result: { MODAL: 'B' } });
      const sid = String(modal.result!.SESSION);
      const entry = h.store.sessionWorkspaces.lookup(sid)!;
      const run = (
        Reflect.get(h.store, 'executions') as Map<string, { execution: WorkspaceExecution }>
      ).get(modal.id)!.execution;
      expect(run.hasDetachedTimer).toBe(true);
      const retire = vi.spyOn(run, 'retireTimers');
      const logout = (body: object) => call('/api/auth/logout', body);
      using db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'));
      const receipts = () =>
        db.prepare('SELECT body FROM xtea_workspace_receipts ORDER BY rowid').all();
      if (mode === 'hidden-conflict') {
        expect(await start(f.probe.id, { MODE: 'next' })).toMatchObject({ status: 'completed' });
        expect(await start(f.probe.id, { MODE: 'conflict' }, peer)).toMatchObject({
          status: 'completed',
          commits: 1,
        });
        now += 180_000;
        await expect
          .poll(() => run.state.checkpointConflict ?? run.state.error, { timeout: 5000 })
          .toMatchObject({ checkpointId: expect.any(String) });
        expect(await (await logout({})).json()).toMatchObject({
          logout: {
            sessions: expect.arrayContaining([
              { project: h.id, name: expect.any(String), status: 'busy' },
            ]),
          },
        });
        const before = receipts();
        expect(await (await logout({ releaseBusy: true })).json()).toMatchObject({ released: 1 });
        expect(receipts()).toEqual(before); // peer may already have been settled; release writes nothing itself
        const loan = entry.coordinator.borrow(randomUUID());
        if (loan.kind !== 'owned') throw new Error('Detached tick still owns its borrow');
        expect(entry.coordinator.retire(loan.owner).kind).toBe('returned');
      } else {
        const result =
          mode === 'end' ? await call(base + '/session', {}, selected, 'DELETE') : await logout({});
        expect(result.status, await result.clone().text()).toBe(200);
        expect(h.store.sessionWorkspaces.lookup(sid)).toBeUndefined();
        const rows = q(physicalTable(db, f.document.id, f.table.id));
        expect(db.prepare(`SELECT NOTE FROM ${rows}`).get()?.NOTE).toBe('B');
      }
      expect(retire).toHaveBeenCalled();
      expect(run.hasDetachedTimer).toBe(false);
      const before = receipts();
      now += 180_000;
      await new Promise((resolve) => setTimeout(resolve, 1100));
      expect(receipts()).toEqual(before);
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each(['disjoint', 'same', 'phantom', 'visible'] as const)(
  'combined review: real VM checkpoint and retirement (%s)',
  async (mode) => {
    const f = executionFixture('WCVM');
    const edit = f.document.functions.find(({ type }) => type === 'XF200')!;
    if (mode === 'visible') f.root.attributes.TimerOption = 'REPEAT(00:00,23:59,2)';
    const table = f.table.id;
    f.root.scripts[0]!.text = `
      var a=instance.createTableOperator('Update','${table}');
      a.addKeyValue('ID',1); a.setValueOf('NOTE','A');
      if(a.execute()!==1) throw Error('manual A');
      ${
        mode === 'phantom'
          ? `var p=instance.createTableOperator('Select','${table}');
        p.addWhere('ID >= 3'); if(p.next()) throw Error('expected empty range');`
          : ''
      }
      var s=session.createTableOperator('${mode === 'phantom' ? 'Insert' : 'Update'}','${table}');
      ${mode === 'phantom' ? "s.setValueOf('ID',3); s.setValueOf('COUNT',1);" : `s.addKeyValue('ID',${mode === 'disjoint' ? 2 : 1});`}
      s.setValueOf('NOTE','S'); if(s.execute()!==1) throw Error('independent S');
      try { instance.commit(); } catch(e) { session.setAttribute('guestCatch','yes'); }
      finally { session.setAttribute('guestFinally','yes'); }
      session.setAttribute('guestTail','yes');`;
    f.child.scripts[0]!.text = `
      var a=instance.createTableOperator('Select','${table}'); a.addKeyValue('ID',1);
      if(a.next()) instance.returnMap.put('NOTE',a.getValueOf('NOTE'));
      for(var k of ['guestCatch','guestFinally','guestTail']) {
        if(session.getAttribute(k)==='yes') instance.returnMap.put(k,'yes');
      }`;
    const h = await fixture(f, true, () => Date.parse('2028-07-15T12:00:10Z'));
    try {
      for (const id of ['1', '2'])
        h.store.writeApplicationRecord(h.id, edit.id, 'create', {
          definitionRevision: 1,
          values: { ID: id, COUNT: id, NOTE: 'seed' + id },
        });
      const login = await h.login();
      const headers = {
        ...json({}, `${login.cookie}; xtea-runtime=${randomUUID()}`).headers,
        'x-xtea-tab': randomUUID(),
        'x-xtea-runtime-lifetime': login.body.runtimeLifetime,
      };
      const call = async (path: string, body: object, method = 'POST', expected = 200) => {
        const res = await h.app.request(`${origin}/api/projects/${h.id}/execute/${path}`, {
          method,
          headers,
          body: JSON.stringify(body),
        });
        expect(res.status, await res.clone().text()).toBe(expected);
        return (await res.json()) as ExecutionState;
      };
      const start = (fn: string) =>
        call(fn + '/start', {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        });
      let state = await start(f.root.id);
      if (mode === 'visible') {
        const path = `runs/${state.id}/reply`;
        const reply = {
          stepId: state.pending!.stepId,
          choice: 0,
          values: { runNow: true, repeat: true, runOnOffDays: true },
          cancel: false,
        };
        state = await call(path, reply, 'POST', 409);
        expect(await call(path, reply, 'POST', 409)).toEqual(state);
      }
      using db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'));
      const receipts = () =>
        db.prepare('SELECT body FROM xtea_workspace_receipts ORDER BY rowid').all();
      const rows = () =>
        db
          .prepare(`SELECT ID,NOTE FROM ${q(physicalTable(db, f.document.id, table))} ORDER BY ID`)
          .all();
      if (mode === 'disjoint') {
        expect(state).toMatchObject({ status: 'completed', commits: 1 });
        expect(rows()).toEqual([
          { ID: 1, NOTE: 'A' },
          { ID: 2, NOTE: 'S' },
        ]);
        expect(receipts()).toHaveLength(2);
      } else {
        expect(state, JSON.stringify(state)).toMatchObject({
          status: 'waiting',
          commits: 0,
          checkpointConflict: { checkpointId: expect.any(String) },
        });
        const committed = rows(),
          before = receipts();
        expect(before).toHaveLength(1);
        expect(committed).not.toContainEqual({ ID: 1, NOTE: 'A' });
        expect(await call(`runs/${state.id}`, {}, 'DELETE')).toMatchObject({
          status: 'cancelled',
          commits: 0,
        });
        const next = await start(f.child.id);
        expect(next).toMatchObject({ status: 'completed', commits: 0 });
        expect(next.result).toEqual({ RETURN_CODE: '00', NOTE: 'A' });
        expect(rows()).toEqual(committed);
        expect(receipts()).toEqual(before);
      }
    } finally {
      await h.close();
    }
  },
);

test.each([
  ['record', 'owner'],
  ['record', 'runtime'],
  ['check', 'owner'],
  ['check', 'runtime'],
  ['save', 'owner'],
  ['save', 'runtime'],
] as const)(
  'combined review: independent rules in direct %s (%s)',
  async (operation, role) => {
    const fixtureModel = executionFixture('WCDIRECT');
    // Native one-argument SQL uppercases the extracted table ID.
    const table = fixtureModel.table.id.toUpperCase();
    const definition: ApplicationDefinition = JSON.parse(
      JSON.stringify(fixtureModel.definition).replaceAll(fixtureModel.table.id, table),
    );
    const document = definition.documents[0]!;
    const f = { definition, document, table: document.tables[0]!, root: document.functions[0]! };
    const edit = document.functions.find(({ type }) => type === 'XF200')!;
    const extra = headerDetailFixture('WCIndependent').documents[0]!;
    const fn = extra.functions.find(({ type }) => type === 'XF310')!;
    fn.buttons.push({ action: 'CHECK', caption: 'Check' });
    f.document.tables.push(...extra.tables);
    f.document.functions.push(...extra.functions);
    f.document.menus[0]!.functions.push(fn.id);
    const ruleTable =
      operation === 'record' ? f.table : extra.tables.find(({ id }) => id === fn.table)!;
    f.root.scripts[0]!.text = `
    var a=instance.createTableOperator('Update','${table}');
    a.addKeyValue('ID',1); a.setValueOf('NOTE','A');
    if(a.execute()!==1) throw Error('pending A');`;
    ruleTable.scripts = [
      {
        ...f.root.scripts[0]!,
        event: 'BU',
        phase: operation === 'record' ? '' : 'AS()',
        text: `
      ${operation === 'record' ? f.root.scripts[0]!.text : "if(WCIndependent_PROJECT_TITLE.value!=='seed') {"}
      var read=session.createTableOperator('SELECT ID, NOTE FROM ${table} WHERE ID=1');
      if(!read.next() || String(read.getValueOf('NOTE'))!=='seed') throw Error('read pending A');
      var s=session.createTableOperator('Update','${table}');
      s.addKeyValue('ID',1); s.setValueOf('NOTE','S');
      if(s.execute()!==1) throw Error('independent S');
      ${operation === 'record' ? 'instance.commit();' : ''}
      ${operation === 'check' ? f.root.scripts[0]!.text : ''}
      ${operation === 'record' ? '' : '}'}`,
      },
    ];
    const h = await fixture(f);
    try {
      const key = { TENANT: '2026', CODE: 'A' };
      h.store.writeApplicationRecord(h.id, edit.id, 'create', {
        definitionRevision: 1,
        values: { ID: '1', COUNT: '1', NOTE: 'seed' },
      });
      if (operation === 'record')
        h.store.writeApplicationRecord(h.id, edit.id, 'create', {
          definitionRevision: 1,
          values: { ID: '2', COUNT: '1', NOTE: 'form' },
        });
      h.store.writeApplicationRecord(h.id, 'WCIndependent_PROJECT_EDIT', 'create', {
        definitionRevision: 1,
        values: { ...key, TITLE: 'seed' },
      });
      const runtime = role === 'runtime' ? await h.login() : undefined;
      const login =
        runtime?.response ??
        (await h.app.request(
          origin + '/api/auth/login',
          json({ id: 'owner', password: ownerPassword }),
        ));
      expect(login.status).toBe(200);
      const headers = {
        ...json(
          {},
          login.headers.get('set-cookie')!.split(';')[0]! + '; xtea-runtime=' + randomUUID(),
        ).headers,
        'x-xtea-tab': randomUUID(),
        ...(runtime && { 'x-xtea-runtime-lifetime': runtime.body.runtimeLifetime }),
      };
      const base = `${origin}/api/projects/${h.id}/execute/`;
      const send = (path: string, method: string, body?: object, extra = {}) =>
        h.app.request(base + path, {
          method,
          headers: { ...headers, ...extra },
          ...(body && { body: JSON.stringify(body) }),
        });
      const recordPath = edit.id + '/records';
      const aggregatePath = fn.id + '/aggregate';
      const recordOffer =
        operation === 'record' ? await send(edit.id + '/record', 'POST', { ID: '2' }) : undefined;
      if (operation !== 'record') {
        const pending = await send(f.root.id + '/start', 'POST', {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        });
        expect(await pending.json()).toMatchObject({ status: 'completed', commits: 0 });
      }
      const opened = recordOffer ?? (await send(aggregatePath, 'POST', key));
      expect(opened.status, await opened.clone().text()).toBe(200);
      const offer = await opened.json();
      const attempt = randomUUID();
      const dispatch = () =>
        operation === 'record'
          ? send(
              recordPath,
              'PUT',
              {
                definitionRevision: 1,
                key: { ID: '2' },
                revision: offer.revision,
                values: { COUNT: '2' },
              },
              { 'x-xtea-record-attempt': attempt },
            )
          : send(
              aggregatePath + (operation === 'check' ? '/check' : ''),
              operation === 'check' ? 'POST' : 'PUT',
              {
                definitionRevision: 1,
                key,
                revision: offer.revision,
                offerRevision: offer.offerRevision,
                header: { TITLE: 'A' },
                rows: [],
              },
              { 'x-xtea-aggregate-owner': offer.frameId, 'x-xtea-aggregate-attempt': attempt },
            );
      using db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'));
      const rows = () =>
        db
          .prepare(
            `SELECT COUNT,NOTE FROM ${q(physicalTable(db, f.document.id, table))} WHERE ID=1`,
          )
          .all();
      const receipts = () =>
        db.prepare('SELECT body FROM xtea_workspace_receipts ORDER BY rowid').all();
      expect(rows()).toEqual([{ COUNT: 1, NOTE: 'seed' }]);
      const signal = vi.spyOn(RuleExecution.prototype, 'signalOwnerClose');
      const result = await dispatch();
      const conflict = await result.json();
      const causes = signal.mock.calls.map(([, cause]) =>
        'error' in cause ? cause.error.message : cause.origin,
      );
      signal.mockRestore();
      expect(conflict, JSON.stringify({ conflict, causes, rows: rows() })).toMatchObject({
        kind: 'checkpoint-conflict',
      });
      expect(rows()).toEqual([{ COUNT: 1, NOTE: 'S' }]);
      const before = receipts();
      expect(before).toHaveLength(1);
      expect(await (await dispatch()).json()).toEqual(conflict);
      expect(receipts()).toEqual(before);
      expect(rows()).toEqual([{ COUNT: 1, NOTE: 'S' }]);
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each(['owner', 'runtime'] as const)(
  'W1d real HTTP query and direct record (%s)',
  async (role) => {
    const f = executionFixture('W1D');
    const list = f.document.functions.find(({ type }) => type === 'XF100')!;
    const edit = f.document.functions.find(({ type }) => type === 'XF200')!;
    const field = f.table.id + '.NOTE';
    list.attributes.InitialListing = 'F';
    list.attributes.ProcessRowIfOnlyOne = 'T';
    list.filters = [{ source: field, caption: 'Note', visible: true, options: 'SCAN' }];
    const write = (id: number, note: string) =>
      `{ const op=instance.createTableOperator('Update','${f.table.id}'); op.addKeyValue('ID',${id}); op.setValueOf('NOTE','${note}'); if(op.execute()!==1) throw Error('update'); }`;
    const mark = (attribute: string) =>
      `session.setAttribute('${attribute}',String(Number(session.getAttribute('${attribute}')||0)+1));`;
    list.scripts = [
      {
        ...f.root.scripts[0]!,
        event: 'BR',
        phase: '',
        text: `
    ${mark('queryBR')}
    if(instance.parmMap.get('CONTROL')==='close') instance.setErrorAndCloseFunction();
    else { ${write(2, 'query A')} instance.commit(); }`,
      },
    ];
    const keyCell = f.table.id + '_ID';
    edit.scripts = [
      {
        ...f.root.scripts[0]!,
        id: 'br',
        event: 'BR',
        phase: '',
        text: `
      ${mark('recordBR')}
      if(${keyCell}.value == 3) instance.setErrorAndCloseFunction();
      else { ${write(2, 'prefix')} if(${keyCell}.value == 1) instance.commit(); }`,
      },
      {
        ...f.root.scripts[0]!,
        id: 'ar',
        event: 'AR',
        phase: '',
        text: `${mark('recordAR')} ${write(3, 'suffix')}`,
      },
    ];
    f.child.scripts[0]!.text = `
    var op=instance.createTableOperator('Select','${f.table.id}'); op.addKeyValue('ID',3);
    if(op.next()) instance.returnMap.put('NOTE',op.getValueOf('NOTE'));
    for(var k of ['queryBR','recordBR','recordAR']) instance.returnMap.put(k,session.getAttribute(k));`;
    let allow = false;
    const h = await fixture(f, true, undefined, () => allow);
    try {
      for (const [id, NOTE] of [
        ['1', 'first'],
        ['2', 'other'],
        ['3', 'third'],
      ] as const)
        h.store.writeApplicationRecord(h.id, edit.id, 'create', {
          definitionRevision: 1,
          values: { ID: id, COUNT: '1', NOTE },
        });
      const runtime = role === 'runtime' ? await h.login() : undefined;
      const login =
        runtime?.response ??
        (await h.app.request(
          origin + '/api/auth/login',
          json({ id: 'owner', password: ownerPassword }),
        ));
      expect(login.status).toBe(200);
      const base = `${origin}/api/projects/${h.id}/execute/`;
      const clients = () => {
        const tab = randomUUID();
        const headers = {
          ...json(
            {},
            login.headers.get('set-cookie')!.split(';')[0]! + '; xtea-runtime=' + randomUUID(),
          ).headers,
          'x-xtea-tab': tab,
          ...(runtime && { 'x-xtea-runtime-lifetime': runtime.body.runtimeLifetime }),
        };
        const send = (path: string, body?: object, extra = {}) =>
          h.app.request(base + path, {
            method: body ? 'POST' : 'GET',
            headers: { ...headers, ...extra },
            ...(body && { body: JSON.stringify(body) }),
          });
        const start = async (fn: string, parameters = {}) => {
          const r = await send(fn + '/start', {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters,
          });
          expect(r.status, await r.clone().text()).toBe(200);
          return (await r.json()) as ExecutionState;
        };
        const session = () =>
          [...(Reflect.get(h.store, 'sessions') as Map<string, { id: string }>)].find(([key]) =>
            key.includes(tab),
          )![1];
        return { send, start, session };
      };
      using db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'));
      const table = q(physicalTable(db, f.document.id, f.table.id));
      const rows = () => db.prepare(`SELECT ID,NOTE FROM ${table} ORDER BY ID`).all();
      const receipts = () =>
        db.prepare('SELECT body FROM xtea_workspace_receipts ORDER BY rowid').all();
      for (const mode of ['conflict', 'normal', 'multi', 'close'] as const) {
        const client = clients();
        const waiting = await client.start(list.id, mode === 'close' ? { CONTROL: 'close' } : {});
        expect(waiting).toMatchObject({
          status: 'waiting',
          pending: { dialog: { kind: 'selection' } },
        });
        const path = 'runs/' + waiting.id;
        const search = {
          stepId: waiting.pending!.stepId,
          query: mode === 'multi' ? {} : { filters: JSON.stringify({ 0: 'first' }) },
        };
        const original = rows(),
          before = receipts();
        if (mode === 'conflict') db.exec(`UPDATE ${table} SET NOTE='peer' WHERE ID=2`);
        const read = await client.send(path + '/query', search);
        const view = await read.json();
        if (mode === 'conflict') {
          expect(read.status, JSON.stringify([view, await (await client.send(path)).json()])).toBe(
            409,
          );
          expect(view).toMatchObject({
            kind: 'checkpoint-conflict',
            checkpointId: expect.any(String),
          });
          expect(view.records).toBeUndefined();
          expect(receipts()).toEqual(before);
          expect(rows()[1]).toMatchObject({ NOTE: 'peer' });
          expect(await (await client.send(path + '/query', search)).json()).toEqual(view);
          const retry = { checkpointId: view.checkpointId, retryId: randomUUID() };
          expect((await client.send(path + '/checkpoint/retry', retry)).ok).toBe(false);
          db.prepare(`UPDATE ${table} SET NOTE=? WHERE ID=2`).run(original[1]!.NOTE!);
          allow = true;
          const resumed = await client.send(path + '/checkpoint/retry', retry);
          expect(resumed.status, await resumed.clone().text()).toBe(200);
          const complete = await resumed.json();
          expect(complete).toMatchObject({ status: 'completed', result: { RETURN_CODE: '00' } });
          const durable = receipts();
          expect(durable.length).toBeGreaterThan(before.length);
          expect(await (await client.send(path + '/checkpoint/retry', retry)).json()).toEqual(
            complete,
          );
          expect(receipts()).toEqual(durable);
        } else {
          expect(read.status, JSON.stringify(view)).toBe(200);
          if (mode === 'close') {
            expect(view).toEqual({ kind: 'closed' });
            expect(receipts()).toEqual(before);
          } else {
            expect(view.records).toHaveLength(mode === 'multi' ? 3 : 1);
            expect((await (await client.send(path)).json()).status).toBe(
              mode === 'multi' ? 'waiting' : 'completed',
            );
          }
        }
      }
      const record = clients();
      const path = edit.id + '/record';
      const recovered = await record.send('presentation');
      expect(recovered.ok).toBe(true);
      const port = h.store.sessionWorkspaces.lookup(record.session().id)!.port;
      const commit = port.commit.bind(port);
      const pre = rows(),
        before = receipts();
      const trigger = vi.spyOn(port, 'commit').mockImplementationOnce((request) => {
        db.exec(`UPDATE ${table} SET NOTE='external' WHERE ID=2`);
        return commit(request);
      });
      const attempt = { 'x-xtea-record-attempt': randomUUID() };
      const send = (extra = {}) => record.send(path, { ID: '1' }, { ...attempt, ...extra });
      const read = await send();
      const conflict = await read.json();
      expect(read.status, JSON.stringify(conflict)).toBe(409);
      expect(conflict).toMatchObject({
        kind: 'checkpoint-conflict',
        checkpointId: expect.any(String),
      });
      expect(receipts()).toEqual(before);
      expect(await (await send()).json()).toEqual(conflict);
      db.prepare(`UPDATE ${table} SET NOTE=? WHERE ID=2`).run(pre[1]!.NOTE!);
      trigger.mockRestore();
      const retry = {
        'x-xtea-record-checkpoint': conflict.checkpointId,
        'x-xtea-record-retry': randomUUID(),
      };
      const response = await send(retry);
      expect(response.status, await response.clone().text()).toBe(200);
      const row = await response.json();
      expect(row).toMatchObject({ key: { ID: '1' } });
      expect(await (await send(retry)).json()).toEqual(row);
      expect(rows()[1]).toMatchObject({ NOTE: 'prefix' });
      expect(rows()[2]).toMatchObject({ NOTE: 'third' });
      expect(receipts()).toHaveLength(before.length + 1);
      expect((await record.start(f.child.id)).result).toMatchObject({
        NOTE: 'suffix',
        recordBR: '1',
        recordAR: '1',
      });
      const plain = clients();
      expect((await plain.send(path, { ID: '2' })).status).toBe(200);
      expect((await plain.start(f.child.id)).result).toMatchObject({ NOTE: 'suffix' });
      const closed = await plain.send(path, { ID: '3' });
      expect(await closed.json()).toMatchObject({ kind: 'closed', returnCode: '99' });
      expect(receipts()).toHaveLength(before.length + 1);
      expect(rows()[2]).toMatchObject({ NOTE: 'third' });
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each(['owner', 'runtime'] as const)(
  'W1i real XF300/XF310 record read checkpoints and reread (%s)',
  async (role) => {
    const f = executionFixture('W1I');
    const edit = f.document.functions.find(({ type }) => type === 'XF200')!;
    const tableId = f.table.id;
    const put = (id: number, note: string) => `{
      const op=instance.createTableOperator('Update','${tableId}');
      op.addKeyValue('ID',${id}); op.setValueOf('NOTE','${note}');
      if(op.execute()!==1) throw Error('record write');
    }`;
    const mark = (key: string) =>
      `session.setAttribute('${key}',String(Number(session.getAttribute('${key}')||0)+1));`;
    const headers = (['XF300', 'XF310'] as const).map((type) => {
      const header = newFunction(type + '_READ', f.table, type);
      if (type === 'XF310') {
        const detail = newTable('LINES', 'Lines');
        detail.fields = [
          ...structuredClone(f.table.fields),
          { ...newField('LINE', 'Line'), nullable: false },
        ];
        detail.keys = [{ type: 'PK', fields: ['ID', 'LINE'] }];
        f.document.tables.push(detail);
        header.details = [newDetail('lines', f.table, detail)];
      }
      const rule = f.root.scripts[0]!;
      header.scripts = [
        {
          ...rule,
          id: 'br',
          event: 'BR',
          text: `${mark('BR')} if(instance.parmMap.get('ID')==='1') { ${put(2, 'prefix')} instance.commit(); }`,
        },
        {
          ...rule,
          id: 'ar',
          event: 'AR',
          text: `${mark('AR')} ${put(3, 'private suffix')} if(instance.parmMap.get('ID')==='3') throw Error('read close');`,
        },
      ];
      f.document.functions.push(header);
      f.document.menus[0]!.functions.push(header.id);
      return header;
    });
    f.child.scripts[0]!.text = `
      for(const k of ['BR','AR']) instance.returnMap.put(k, session.getAttribute(k));
      const op=instance.createTableOperator('Select','${tableId}'); op.addKeyValue('ID',3);
      if(op.next()) instance.returnMap.put('NOTE',op.getValueOf('NOTE'));`;
    let allow = false;
    const h = await fixture(f, true, undefined, () => allow);
    try {
      for (const id of ['1', '2', '3'])
        h.store.writeApplicationRecord(h.id, edit.id, 'create', {
          definitionRevision: 1,
          values: { ID: id, COUNT: '1', NOTE: 'original ' + id },
        });
      const runtime = role === 'runtime' ? await h.login() : undefined;
      const login =
        runtime?.response ??
        (await h.app.request(
          origin + '/api/auth/login',
          json({ id: 'owner', password: ownerPassword }),
        ));
      expect(login.status).toBe(200);
      using db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'));
      const table = q(physicalTable(db, f.document.id, tableId));
      const peer = db.prepare(`UPDATE ${table} SET NOTE=? WHERE ID=?`);
      const rows = () => db.prepare(`SELECT NOTE FROM ${table} ORDER BY ID`).all();
      const receipts = () =>
        db.prepare('SELECT id FROM xtea_workspace_receipts ORDER BY rowid').all();
      for (const fn of headers) {
        allow = false;
        peer.run('original 1', 1);
        peer.run('original 2', 2);
        const tab = randomUUID();
        const requestHeaders = {
          ...json(
            {},
            login.headers.get('set-cookie')!.split(';')[0] + '; xtea-runtime=' + randomUUID(),
          ).headers,
          'x-xtea-tab': tab,
          ...(runtime && { 'x-xtea-runtime-lifetime': runtime.body.runtimeLifetime }),
        };
        const send = (route: string, body?: object, extra = {}) =>
          h.app.request(`${origin}/api/projects/${h.id}/execute/${route}`, {
            method: body ? 'POST' : 'GET',
            headers: { ...requestHeaders, ...extra },
            ...(body && { body: JSON.stringify(body) }),
          });
        expect((await send('presentation')).status).toBe(200);
        const session = [...(Reflect.get(h.store, 'sessions') as Map<string, { id: string }>)].find(
          ([key]) => key.includes(tab),
        )![1];
        const port = h.store.sessionWorkspaces.lookup(session.id)!.port;
        const commit = port.commit.bind(port);
        const trigger = vi.spyOn(port, 'commit').mockImplementationOnce((input) => {
          peer.run('conflicting row', 2);
          return commit(input);
        });
        const before = receipts();
        const path = fn.id + '/record';
        const attempt = { 'x-xtea-record-attempt': randomUUID() };
        const read = (extra = {}) => send(path, { ID: '1' }, { ...attempt, ...extra });
        const original = await read();
        expect(original.status, await original.clone().text()).toBe(409);
        const conflict = await original.json();
        expect(conflict).toMatchObject({
          kind: 'checkpoint-conflict',
          checkpointId: expect.any(String),
        });
        expect(conflict.values).toBeUndefined();
        expect(await (await read()).json()).toEqual(conflict);
        expect(receipts()).toEqual(before);
        expect(rows()).toEqual([
          { NOTE: 'original 1' },
          { NOTE: 'conflicting row' },
          { NOTE: 'original 3' },
        ]);
        trigger.mockRestore();
        const retry = {
          'x-xtea-record-checkpoint': conflict.checkpointId,
          'x-xtea-record-retry': randomUUID(),
        };
        expect((await read(retry)).status).toBe(401);
        peer.run('original 2', 2);
        // Change the header after durable merge but before rebase. Changing it
        // before merge would legitimately conflict with the conservative read set.
        const betweenMergeAndRebase = vi.spyOn(port, 'commit').mockImplementationOnce((input) => {
          const merged = commit(input);
          if (merged.kind === 'committed') peer.run('fresh header', 1);
          return merged;
        });
        allow = true;
        const resumed = await read(retry);
        betweenMergeAndRebase.mockRestore();
        expect(resumed.status, await resumed.clone().text()).toBe(200);
        const row = await resumed.json();
        expect(row).toMatchObject({
          key: { ID: '1' },
          values: { [tableId + '.NOTE']: 'fresh header' },
        });
        expect(await (await read(retry)).json()).toEqual(row);
        expect(receipts()).toHaveLength(before.length + 1);
        expect(rows()).toEqual([
          { NOTE: 'fresh header' },
          { NOTE: 'prefix' },
          { NOTE: 'original 3' },
        ]);
        const probe = await send(f.child.id + '/start', {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        });
        expect(await probe.json()).toMatchObject({
          result: { BR: '1', AR: '1', NOTE: 'private suffix' },
        });
        const missing = await send(path, { ID: '999' });
        expect(missing.status, await missing.clone().text()).toBe(404);
        const closed = await send(path, { ID: '3' });
        expect(await closed.json()).toEqual({ kind: 'closed', returnCode: '99' });
        expect(receipts()).toHaveLength(before.length + 1);
        expect(rows()[2]).toEqual({ NOTE: 'original 3' });
        const reread = await send(path, { ID: '1' }, { 'x-xtea-record-attempt': randomUUID() });
        expect(reread.status, await reread.clone().text()).toBe(200);
        expect(await reread.json()).toMatchObject({
          values: { [tableId + '.NOTE']: 'fresh header' },
        });
      }
    } finally {
      await h.close();
    }
  },
  30000,
);

for (const mode of ['revocation', 'shutdown'] as const)
  test(`W5 ${mode} drains later VMs and workspaces after a LoginScript disposal error`, async () => {
    const f = workspaceSessionEndFixture('W5Drain');
    const h = await fixture(f);
    const other = h.store.create({ name: 'Later' }).id;
    h.store.saveApplication(other, 0, f.definition);
    h.store.applyApplication(other, 1, f.document.id);
    try {
      const auth = (
        await h.app.request(
          origin + '/api/auth/login',
          json({ id: 'owner', password: ownerPassword }),
        )
      ).headers
        .get('set-cookie')!
        .split(';')[0]!;
      const headers = { ...json({}, auth).headers, 'x-xtea-tab': randomUUID() };
      for (const id of [h.id, other]) {
        const r = await h.app.request(`${origin}/api/projects/${id}/execute/${f.root.id}/start`, {
          ...json({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }, auth),
          headers,
        });
        expect(await r.clone().json(), await r.text()).toMatchObject({
          status: 'completed',
          commits: 0,
        });
        const cookie = r.headers.get('set-cookie')?.split(';')[0];
        if (cookie?.startsWith('xtea-runtime=')) headers.cookie += '; ' + cookie;
      }
      const storeSessions = Reflect.get(h.store, 'sessions') as Map<string, { id: string }>;
      const [a, b] = [...storeSessions.values()].map(({ id }) =>
        h.store.sessionWorkspaces.lookup(id)!,
      );
      const ids = [...storeSessions.values()].map(({ id }) => id);
      const first = a!.login!.close;
      a!.login!.close = () => {
        first();
        throw Error('first LoginScript cleanup');
      };
      const later = vi.spyOn(b!.login!, 'close');
      const ports = [vi.spyOn(a!.port, 'close'), vi.spyOn(b!.port, 'close')];
      const endScript = vi.spyOn(SessionLoginScriptLifecycle.prototype, 'completeEnd');
      try {
        await expect(
          mode === 'shutdown'
            ? h.store.closeExecutions()
            : h.store.revokeAuthenticatedSession([...storeSessions.keys()][0]!.split(':')[1]!),
        ).rejects.toThrow('first LoginScript cleanup');
        expect(later).toHaveBeenCalledOnce();
        if (mode === 'shutdown') for (const port of ports) expect(port).toHaveBeenCalledOnce();
        expect(endScript).not.toHaveBeenCalled();
        expect(storeSessions.size).toBe(0);
        for (const id of ids) expect(h.store.sessionWorkspaces.lookup(id)).toBeUndefined();
        for (const id of [h.id, other]) {
          using db = new DatabaseSync(join(h.root, id, 'data.sqlite3'));
          const table = q(physicalTable(db, f.document.id, f.table.id));
          for (const name of [
            table,
            'xtea_app_history',
            'xtea_app_versions',
            'xtea_workspace_receipts',
          ])
            expect(db.prepare('SELECT * FROM ' + name).all()).toEqual([]);
        }
      } finally {
        later.mockRestore();
        for (const p of ports) p.mockRestore();
        endScript.mockRestore();
      }
    } finally {
      await h.close();
    }
  }, 30000);

test('W6 owner logout settles END, real intermediate ERR and empty lifetimes, but no missing or foreign lifetime', async () => {
  const f = workspaceSessionEndFixture('W6Err');
  const h = await fixture(f);
  try {
    const owner = async () =>
      (
        await h.app.request(
          origin + '/api/auth/login',
          json({ id: 'owner', password: ownerPassword }),
        )
      ).headers
        .get('set-cookie')!
        .split(';')[0]!;
    const login = await owner(),
      peer = await owner();
    const make = (cookie: string) => {
      const headers = { ...json({}, cookie).headers, 'x-xtea-tab': randomUUID() };
      return async (path: string, method = 'GET', data: unknown = {}) => {
        const r = await h.app.request(origin + path, {
          method,
          headers:
            path === '/api/auth/logout'
              ? { ...headers, 'x-xtea-owner-logout-lifetime': ownerStatus.ownerLogoutLifetime }
              : headers,
          ...(method === 'GET' ? {} : { body: JSON.stringify(data) }),
        });
        const runtime = r.headers.get('set-cookie')?.split(';')[0];
        if (runtime?.startsWith('xtea-runtime=') && !headers.cookie.includes('xtea-runtime='))
          headers.cookie += '; ' + runtime;
        expect(r.status, await r.clone().text()).toBe(200);
        return r.json();
      };
    };
    const ownerStatus = await (
      await h.app.request(origin + '/api/auth/session', { headers: { origin, cookie: login } })
    ).json();
    const request = make(login),
      foreign = make(peer);
    const projects = ['Err', 'End', 'Empty', 'Missing'].map((kind, index) => {
      const fixture = index === 0 ? f : workspaceSessionEndFixture('W6' + kind, kind === 'End');
      const id = index === 0 ? h.id : h.store.create({ name: kind }).id;
      if (index !== 0) {
        h.store.saveApplication(id, 0, fixture.definition);
        h.store.applyApplication(id, 1, fixture.document.id);
      }
      return { kind, id, fixture, base: `/api/projects/${id}/execute` };
    });
    const [err, end, empty, missing] = projects as [
      (typeof projects)[number],
      (typeof projects)[number],
      (typeof projects)[number],
      (typeof projects)[number],
    ];
    const boot = async (project: typeof err, client = request) =>
      (await client(project.base)).session as { id: string; attributes: Record<string, string> };
    const start = async (project: typeof err, fn = project.fixture.root.id) =>
      (await request(project.base + '/' + fn + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      })) as ExecutionState;
    const others = await boot(err, foreign);
    const live = [await boot(err), await boot(end), await boot(empty)];
    expect(new Set([...live, others].map((s) => s.id)).size).toBe(4);
    expect(live.every((s) => s.attributes.startup === 'ACT')).toBe(true);
    expect(await start(err)).toMatchObject({ status: 'completed', commits: 0 });
    const waiting = await start(err, err.fixture.list.id);
    expect(waiting).toMatchObject({
      status: 'waiting',
      pending: { dialog: { kind: 'batch', stage: 'main' } },
    });
    expect(
      await request(err.base + '/runs/' + waiting.id + '/reply', 'POST', {
        stepId: waiting.pending!.stepId,
        cancel: true,
        values: {},
      }),
    ).toMatchObject({ status: 'completed', result: { RETURN_CODE: '00', CHILD_OK: 'yes' } });
    expect(await start(err, err.fixture.child.id)).toMatchObject({
      status: 'completed',
      result: { RETURN_CODE: '00' },
    });
    expect(await start(end)).toMatchObject({ status: 'completed', commits: 0 });
    const read = (project: typeof err, owner?: string) => {
      using db = new DatabaseSync(join(h.root, project.id, 'data.sqlite3'));
      const table = q(physicalTable(db, project.fixture.document.id, project.fixture.table.id));
      const ledger = db
        .prepare("SELECT 1 FROM sqlite_schema WHERE name='xtea_workspace_receipts'")
        .get();
      return {
        rows: db.prepare(`SELECT ID,NOTE FROM ${table} ORDER BY ID`).all(),
        audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        receipts: ledger
          ? db
              .prepare('SELECT body FROM xtea_workspace_receipts ORDER BY rowid')
              .all()
              .map((r) => JSON.parse(String(r.body)))
              .filter((r) => !owner || r.session.sessionId === owner)
          : [],
      };
    };
    for (const project of projects)
      expect(read(project)).toEqual({ rows: [], audit: [], versions: [], receipts: [] });
    const result = await request('/api/auth/logout', 'POST');
    expect(result).toMatchObject({
      authenticated: false,
      logout: {
        complete: true,
        sessions: expect.arrayContaining([
          expect.objectContaining({
            project: err.id,
            name: 'Authentication evidence',
            status: 'ended',
            closingScript: 'ran',
          }),
          {
            project: end.id,
            name: 'End',
            status: 'committed-with-issues',
            closingScriptFailed: true,
            closingScript: 'failed',
          },
          expect.objectContaining({
            project: empty.id,
            name: 'Empty',
            status: 'ended',
            closingScript: 'ran',
          }),
        ]),
      },
    });
    expect(result.logout.sessions).toHaveLength(3);
    for (const [index, project] of [err, end, empty].entries()) {
      const image = read(project, live[index]!.id),
        isEmpty = project === empty,
        phase = project === err ? 'ERR' : 'END';
      expect(image.rows).toEqual([
        ...(isEmpty ? [] : [{ ID: 1, NOTE: 'A' }]),
        {
          ID: phase === 'ERR' ? 99 : 100,
          NOTE: `${phase}:${isEmpty ? 'empty' : 'A'}:${live[index]!.id}`,
        },
      ]);
      expect(image.audit).toHaveLength(isEmpty ? 1 : 2);
      expect(image.versions).toHaveLength(isEmpty ? 1 : 2);
      expect(image.receipts).toMatchObject([
        { reason: 'explicit-end', changedRows: isEmpty ? 0 : 1 },
        { statementId: expect.any(String), changedRows: 1, auditRows: 1 },
      ]);
      expect(h.store.sessionWorkspaces.lookup(live[index]!.id)).toBeUndefined();
    }
    expect(read(missing)).toEqual({ rows: [], audit: [], versions: [], receipts: [] });
    expect(await h.status(login)).toBe(false);
    expect(await h.status(peer)).toBe(true);
    expect((await boot(err, foreign)).id).toBe(others.id);
    const before = read(err);
    expect((await h.app.request(origin + '/api/auth/logout', json({}, login))).status).toBe(401);
    expect(read(err)).toEqual(before);
  } finally {
    await h.close();
  }
}, 30000);

test.each(['retained', 'direct', 'rebase'] as const)(
  'W6 review: %s, original owner label and exact release',
  async (mode) => {
    const f = workspaceSessionEndFixture('W6Review');
    if (mode === 'direct') f.document.functions.find((fn) => fn.type === 'XF200')!.id = 'runs';
    const h = await fixture(f);
    try {
      const owner = async () => {
        const r = await h.app.request(
          origin + '/api/auth/login',
          json({ id: 'owner', password: ownerPassword }),
        );
        const cookie = r.headers.get('set-cookie')!.split(';')[0]!;
        const { ownerLogoutLifetime: label } = await r.json();
        const headers = {
          ...json({}, cookie).headers,
          'x-xtea-tab': randomUUID(),
          'x-xtea-owner-logout-lifetime': label,
          'x-xtea-record-attempt': randomUUID(),
        };
        const call = async (
          path: string,
          method = 'GET',
          data: unknown = {},
          extra: Record<string, string> = {},
        ) => {
          const result = await h.app.request(origin + path, {
            method,
            headers: { ...headers, ...extra },
            ...(method === 'GET' ? {} : { body: JSON.stringify(data) }),
          });
          const runtime = result.headers.get('set-cookie')?.split(';')[0];
          if (runtime?.startsWith('xtea-runtime=') && !headers.cookie.includes('xtea-runtime='))
            headers.cookie += '; ' + runtime;
          return result;
        };
        return { call, label, cookie };
      };
      const selected = await owner(),
        other = await owner();
      const base = `/api/projects/${h.id}/execute`;
      const start = async (client: typeof selected, id: string, parameters = {}) => {
        const r = await client.call(base + '/' + id + '/start', 'POST', {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters,
        });
        expect(r.status, await r.clone().text()).toBe(200);
        return (await r.json()) as ExecutionState;
      };
      const logout = (data: unknown = {}, extra: Record<string, string> = {}) =>
        selected.call('/api/auth/logout', 'POST', data, extra);
      using db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'));
      const table = q(physicalTable(db, f.document.id, f.table.id));
      const durable = () => db.prepare(`SELECT ID,NOTE FROM ${table} ORDER BY ID`).all();
      if (mode === 'direct') {
        const seed = h.store.writeApplicationRecord(h.id, 'runs', 'create', {
          definitionRevision: 1,
          values: { ID: '2', COUNT: '1', NOTE: 'delete target' },
        });
        const deletionInput = {
          definitionRevision: 1,
          key: seed!.key,
          revision: seed!.revision,
          values: {},
        };
        // A second login commits while the selected login has a private baseline.
        await start(selected, f.root.id);
        await start(other, f.root.id, { MODE: 'external' });
        const parked = await selected.call(base + '/runs/records', 'DELETE', deletionInput);
        expect(parked.status, await parked.clone().text()).toBe(409);
        expect(await parked.json()).toMatchObject({ kind: 'checkpoint-conflict' });
        expect(await (await logout()).json()).toMatchObject({
          logout: { sessions: [{ status: 'busy' }] },
        });
        const deletion = await selected.call(base + '/runs/records', 'DELETE', deletionInput, {
          'x-xtea-record-retry': randomUUID(),
        });
        expect(deletion.status).toBe(409);
        expect(await deletion.text()).toContain('ログアウトのため');
        expect(await (await logout({ releaseBusy: true })).json()).toMatchObject({ released: 1 });
        // Disposing the direct continuation never commits or consumes pending A.
        expect(durable()).toEqual([
          { ID: 1, NOTE: 'external' },
          { ID: 2, NOTE: 'delete target' },
        ]);
        expect(await (await logout({ retryId: randomUUID() })).json()).toMatchObject({
          logout: { sessions: [{ status: 'conflict' }] },
        });
      } else if (mode === 'retained') {
        await start(selected, f.root.id);
        const waiting = await start(selected, f.list.id);
        expect(waiting.status).toBe('waiting');
        const usersPath = `/api/projects/${h.id}/users`;
        let release!: () => void;
        let entered!: () => void;
        const reading = new Promise<void>((resolve) => {
          entered = resolve;
        });
        const credential = await createStrongCredential(password);
        const ready = new Promise<void>((resolve) => {
          release = resolve;
        });
        const observer = vi
          .spyOn(credentials, 'createStrongCredential')
          .mockImplementationOnce(async () => {
            entered();
            await ready;
            return credential;
          });
        const pending = selected.call(usersPath, 'POST', {
          ...h.profile,
          id: 'late',
          password,
          confirmation: password,
        });
        try {
          expect(
            await Promise.race([
              reading.then(() => 'deriving'),
              pending.then(async (r) => `${r.status}: ${await r.text()}`),
            ]),
          ).toBe('deriving');
          expect(await (await logout()).json()).toMatchObject({
            logout: { sessions: [{ status: 'busy' }] },
          });
        } finally {
          release();
          observer.mockRestore();
        }
        expect((await pending).status).toBe(409);
        expect(h.users.list(h.id).some((user) => user.id === 'late')).toBe(false);
        for (const body of [{}, { retryId: randomUUID() }, { releaseBusy: true }])
          expect(
            (
              await other.call('/api/auth/logout', 'POST', body, {
                'x-xtea-owner-logout-lifetime': selected.label,
              })
            ).status,
          ).toBe(401);
        expect((await selected.call(base + '/runs/' + waiting.id, 'DELETE')).status).toBe(200);
        expect(durable()).toEqual([]);
        expect((await selected.call(base)).status).toBe(409);
        expect(await (await logout({ retryId: randomUUID() })).json()).toMatchObject({
          authenticated: false,
        });
        expect(durable()).toEqual([
          { ID: 1, NOTE: 'A' },
          { ID: 99, NOTE: expect.stringMatching(/^ERR:A:/) },
        ]);
      } else {
        await start(selected, f.root.id);
        const current = (await (await selected.call(base)).json()).session.id as string;
        const registration = h.store.sessionWorkspaces.lookup(current)!;
        const rebase = vi
          .spyOn(registration.port, 'rebase')
          .mockReturnValueOnce({ kind: 'failed', cause: Error('post-commit rebase') });
        const closing = vi.spyOn(SessionLoginScriptLifecycle.prototype, 'completeEnd');
        try {
          // A stale owner page's first request cannot settle even before B is blocked.
          expect((await logout({}, { 'x-xtea-owner-logout-lifetime': other.label })).status).toBe(
            401,
          );
          expect(durable()).toEqual([]);
          expect(await (await logout()).json()).toMatchObject({
            authenticated: false,
            logout: {
              sessions: [
                { status: 'committed-with-issues', closingScript: 'not-run', cleanupFailed: true },
              ],
            },
          });
          expect(durable()).toEqual([{ ID: 1, NOTE: 'A' }]);
          expect((await logout()).status).toBe(401);
          expect(rebase).toHaveBeenCalledOnce();
          expect(closing).not.toHaveBeenCalled();
          expect(db.prepare('SELECT count(*) AS n FROM xtea_workspace_receipts').get()?.n).toBe(1);
        } finally {
          rebase.mockRestore();
          closing.mockRestore();
        }
      }
      expect(await h.status(other.cookie)).toBe(true);
    } finally {
      await h.close();
    }
  },
  30000,
);

test('W5 unswitched Session End never repeats the startup-only LoginScript', async () => {
  const f = workspaceSessionEndFixture('LegacyEnd');
  f.document.scripts[0]!.text = "session.setAttribute('startup','legacy');";
  const h = await fixture(f, false);
  try {
    const auth = await h.login();
    const headers = {
      ...json({}, auth.cookie).headers,
      'x-xtea-tab': randomUUID(),
      'x-xtea-runtime-lifetime': auth.body.runtimeLifetime,
    };
    const base = `${origin}/api/projects/${h.id}/execute`;
    const boot = await h.app.request(base + '/presentation', { headers });
    expect(boot.status, await boot.clone().text()).toBe(200);
    const cookie = boot.headers.get('set-cookie')?.split(';')[0];
    if (cookie?.startsWith('xtea-runtime=')) headers.cookie += '; ' + cookie;
    const sessions = Reflect.get(h.store, 'sessions') as Map<
      string,
      { id: string; attributes: Record<string, string> }
    >;
    const previous = [...sessions.values()][0]!;
    expect(previous.attributes.startup).toBe('legacy');
    expect(h.store.sessionWorkspaces.lookup(previous.id)).toBeUndefined();
    previous.attributes.startup = 'unchanged at end';
    const ended = await h.app.request(base + '/session', { method: 'DELETE', headers, body: '{}' });
    expect(await ended.json()).toEqual({ ended: true });
    expect(previous.attributes.startup).toBe('unchanged at end');
    expect(sessions.size).toBe(0);
    expect(await h.status(auth.cookie)).toBe(true);
  } finally {
    await h.close();
  }
}, 30000);

test('C1.10/C4.5 Session End keeps auth; logout, clock expiry, password change, owner recovery and restart reject corresponding cookie replay', async () => {
  const h = await fixture();
  let restarted: RuntimeSessions | undefined;
  try {
    const current = await h.login();
    const ended = await h.app.request(`${origin}/api/projects/${h.id}/execute/session`, {
      ...json({}, current.cookie),
      method: 'DELETE',
      headers: {
        origin,
        cookie: current.cookie,
        'content-type': 'application/json',
        'x-xtea-tab': randomUUID(),
        'x-xtea-runtime-lifetime': current.body.runtimeLifetime,
      },
    });
    expect(ended.status).toBe(200);
    expect(await h.status(current.cookie)).toBe(true);
    expect((await testLogout(h.app.request.bind(h.app), origin, current.cookie)).status).toBe(200);
    expect(await h.status(current.cookie)).toBe(false);
    const expires = await h.login();
    h.advance(30 * 60_000);
    expect(await h.status(expires.cookie)).toBe(false);
    const one = await h.login(),
      two = await h.login();
    const changed = await h.app.request(
      origin + '/api/auth/password',
      json(
        {
          currentPassword: password,
          password: 'replacement sentinel',
          confirmation: 'replacement sentinel',
        },
        one.cookie,
      ),
    );
    expect(changed.status).toBe(200);
    expect(await h.status(one.cookie)).toBe(false);
    expect(await h.status(two.cookie)).toBe(false);
    const owner = await h.app.request(
      origin + '/api/auth/login',
      json({ id: 'owner', password: ownerPassword }),
    );
    const ownerCookie = owner.headers.get('set-cookie')!.split(';')[0]!;
    await recoverOwner(h.root, 'recovered owner sentinel');
    expect(await h.status(ownerCookie)).toBe(false);
    const latest = await h.login('alice', 'replacement sentinel');
    expect(latest.response.status).toBe(200);
    h.sessions.closeRecovery();
    restarted = new RuntimeSessions(h.store);
    const after = createApp(h.store, [origin], { runtimeSessions: restarted });
    expect(
      (
        await (
          await after.request(origin + '/api/auth/session', {
            headers: { origin, cookie: latest.cookie },
          })
        ).json()
      ).authenticated,
    ).toBe(false);
    expect(
      (
        await after.request(
          origin + '/api/auth/login',
          json({ id: 'owner', password: 'recovered owner sentinel' }),
        )
      ).status,
    ).toBe(200);
  } finally {
    restarted?.closeRecovery();
    await h.close();
  }
}, 30000);
