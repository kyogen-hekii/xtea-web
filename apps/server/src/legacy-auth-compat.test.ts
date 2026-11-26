import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { newField, newFunction, newTable } from '@xtea/model';
import { subDbPath } from '../../../packages/storage/src/subdb';
import { evaluateLoginScript } from '../../../packages/storage/src/application-rules';
import { bindSession, newRuntimeSession } from '../../../packages/storage/src/application-session';
import type { WorkspaceIndependentReceipt } from '../../../packages/storage/src/application-workspace-port';
import { ProjectStore } from '@xtea/storage';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../../packages/storage/src/application-store';
import { legacyReferenceFixture } from '../../../tests/fixtures/legacy-auth-compat';
import { legacyRuntimeReadFixture } from '../../../tests/fixtures/legacy-auth-runtime-reads';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';
import { createApp } from './app';

const rm = runtimeRootRemover();
const origin = 'http://localhost';

/** The switched host may initialize its empty receipt schema on a cold read.
 * Preserve every other schema object and logical row, and check receipts too. */
function startupStorageImage(file: string, workspace: boolean) {
  if (!workspace) return readFileSync(file);
  using db = new DatabaseSync(file, { readOnly: true });
  const schema = db
    .prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name')
    .all();
  const receipts = 'xtea_workspace_receipts';
  const digest = (rows: unknown[]) =>
    createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  const content = (table: string) => {
    const read = db.prepare(`SELECT * FROM ${quote(table)}`);
    read.setReadBigInts(true);
    return digest(
      read
        .all()
        .map((row) =>
          JSON.stringify(row, (_name, value) =>
            typeof value === 'bigint' ? { integer: String(value) } : value,
          ),
        )
        .sort(),
    );
  };
  return {
    schema: schema.filter(({ tbl_name }) => tbl_name !== receipts),
    contents: schema
      .filter(({ type, name }) => type === 'table' && name !== receipts)
      .map(({ name }) => [name, content(String(name))]),
    receipts: schema.some(({ name }) => name === receipts)
      ? db.prepare(`SELECT * FROM ${quote(receipts)} ORDER BY id`).all()
      : [],
  };
}

async function fixture(
  imported = false,
  credential = false,
  runtimeReads = false,
  generated?: 'STORED' | 'VIRTUAL',
  configure?: (
    f: ReturnType<typeof legacyRuntimeReadFixture> | ReturnType<typeof legacyReferenceFixture>,
  ) => void,
  loginScript?: { text: string; ownerless: boolean; independent?: boolean },
) {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-legacy-compat-'));
  const f = runtimeReads
    ? legacyRuntimeReadFixture(imported, credential)
    : legacyReferenceFixture(imported, credential, loginScript?.text);
  if (generated)
    f.users.fields.push(
      newField('HASH_COPY', 'Generated credential copy'),
      newField('INDEPENDENT', 'Independent generated column'),
    );
  configure?.(f);
  const store = new ProjectStore(root),
    id = store.create({ name: 'Legacy references' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const file = join(root, id, 'data.sqlite3');
  if (loginScript?.independent) store.enableSessionWorkspaceRoots();
  const receipts: WorkspaceIndependentReceipt[] = [];
  const unregisterLogin = loginScript?.ownerless
    ? store.registerOwnerlessLoginScript(id, (receipt) => receipts.push(receipt))
    : undefined;
  const db = new DatabaseSync(file);
  try {
    if (generated) {
      const table = quote(physicalTable(db, f.document.id, f.users.id));
      // Real existing-schema metadata: the applied model declares ordinary
      // fields, but SQLite stores generated columns. Rebuild neither model nor data.
      db.exec(
        `ALTER TABLE ${table} DROP COLUMN HASH_COPY; ALTER TABLE ${table} DROP COLUMN INDEPENDENT; ALTER TABLE ${table} ADD COLUMN HASH_COPY TEXT GENERATED ALWAYS AS (TXPASSWORD) ${generated}; ALTER TABLE ${table} ADD COLUMN INDEPENDENT TEXT GENERATED ALWAYS AS ('independent constant') ${generated}`,
      );
    }
    db.prepare(
      `INSERT INTO ${quote(physicalTable(db, f.document.id, f.users.id))}(IDUSER,TXPASSWORD,DTVALID,DTEXPIRE,TXNAME,NREMPLOYEE,TXEMAIL,TXMENUS) VALUES(?,?,?,?,?,?,?,?)`,
    ).run(
      'alice',
      '5f4dcc3b5aa765d61d8327deb882cf99',
      '2020-01-01',
      null,
      'Alice',
      '007',
      'alice@example.test',
      'MAIN',
    );
    db.prepare(
      `INSERT INTO ${quote(physicalTable(db, f.document.id, f.categories.id))}(IDUSERKUBUN) VALUES(?)`,
    ).run('KBCALENDAR');
    db.prepare(
      `INSERT INTO ${quote(physicalTable(db, f.document.id, f.variants.id))}(IDVARIANT,TXVALUE) VALUES(?,?)`,
    ).run('LOGIN_PERMITTED', 'T');
    if (runtimeReads) {
      const groups = f.document.tables.find((table) => table.id === 'WorkGroups')!;
      db.prepare(
        `INSERT INTO ${quote(physicalTable(db, f.document.id, groups.id))}(ID) VALUES(1)`,
      ).run();
      db.prepare(
        `INSERT INTO ${quote(physicalTable(db, f.document.id, f.table.id))}(GROUP_ID,ID,OWNER,NOTE) VALUES(1,1,'alice','before')`,
      ).run();
    } else {
      db.prepare(
        `INSERT INTO ${quote(physicalTable(db, f.document.id, f.table.id))}(ID,OWNER) VALUES(?,?)`,
      ).run(1, 'alice');
    }
  } finally {
    db.close();
  }
  const users = new ProjectUsers(root);
  if (loginScript) {
    // 7d tests cold runtime startup, not first-login migration. Seed a fresh
    // strong credential in this fixture's own project, still linked to the
    // legacy profile so the real auth and grant checks run on every request.
    const legacy = store.legacyAccount(id, 'alice');
    if (!legacy) throw new Error('Expected a legacy profile for the LoginScript fixture');
    users.create(id, legacy.profile, await createStrongCredential('password'), legacy.source);
  } else users.setLegacyCharset(id, 'UTF-8');
  const sessions = new RuntimeSessions(store);
  const app = createApp(store, [origin], { runtimeSessions: sessions });
  const login = await app.request(origin + '/api/auth/runtime/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ project: id, id: 'alice', password: 'password' }),
  });
  expect(login.status).toBe(200);
  const lifetime = (await login.json()).runtimeLifetime as string;
  const headers: Record<string, string> = {
    origin,
    cookie:
      login.headers.get('set-cookie')!.split(';')[0]! +
      (loginScript ? '; xtea-runtime=' + randomUUID() : ''),
    'x-xtea-runtime-lifetime': lifetime,
    'x-xtea-tab': randomUUID(),
    'content-type': 'application/json',
  };
  const aggregateHeaders = (snapshot: { frameId?: string }) => {
    if (!store.sessionWorkspaceRootsEnabled) return headers;
    expect(snapshot.frameId).toEqual(expect.any(String));
    return {
      ...headers,
      'x-xtea-aggregate-owner': snapshot.frameId!,
      'x-xtea-aggregate-attempt': randomUUID(),
    };
  };
  const request = async (
    path: string,
    method = 'GET',
    body?: unknown,
    selectors?: { frameId?: string },
  ) => {
    const response = await app.request(origin + `/api/projects/${id}/execute` + path, {
      method,
      headers: selectors ? aggregateHeaders(selectors) : headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const runtimeCookie = response.headers.get('set-cookie')?.split(';')[0];
    if (runtimeCookie?.startsWith('xtea-runtime=') && !headers.cookie!.includes('xtea-runtime='))
      headers.cookie += '; ' + runtimeCookie;
    return response;
  };
  return {
    ...f,
    root,
    store,
    id,
    file,
    users,
    sessions,
    request,
    unregisterLogin,
    receipts,
    editWork: async (
      snapshot: { frameId?: string; offerRevision?: string },
      payload: { key: object; rows: { key: object }[] },
    ) => {
      const path = '/EditWork/aggregate';
      const draft = { ...payload, offerRevision: snapshot.offerRevision };
      const checked = await request(path + '/check', 'POST', draft, snapshot);
      expect(checked.status, await checked.clone().text()).toBe(200);
      let saved: Response;
      if (store.sessionWorkspaceRootsEnabled) {
        expect(await checked.json()).toEqual({ kind: 'checked' });
        const reopened = await request(path, 'POST', payload.key);
        expect(reopened.status, await reopened.clone().text()).toBe(200);
        const offer = await reopened.json();
        expect(offer.rows.map(({ key }: { key: object }) => key)).toEqual(
          payload.rows.map(({ key }) => key),
        );
        saved = await request(
          path,
          'PUT',
          {
            ...draft,
            revision: offer.revision,
            offerRevision: offer.offerRevision,
            rows: payload.rows.map((row, i) => ({ ...row, revision: offer.rows[i].revision })),
          },
          offer,
        );
      } else {
        saved = await request(path, 'PUT', draft);
      }
      expect(saved.status, await saved.clone().text()).toBe(200);
    },
    closing: () => store.sessionWorkspaces.lookup(receipts[0]!.session.sessionId)!,
    workspaceEnabled: store.sessionWorkspaceRootsEnabled,
    storageImage: () => startupStorageImage(file, store.sessionWorkspaceRootsEnabled),
    authSession: () => app.request(origin + '/api/auth/session', { headers }),
    close: async () => {
      unregisterLogin?.();
      await store.closeExecutions();
      sessions.closeRecovery();
      rm(root, { recursive: true, force: true });
    },
  };
}

test.each(
  [false, true].flatMap((imported) =>
    (['STORED', 'VIRTUAL'] as const).map((kind) => ({ imported, kind })),
  ),
)(
  'RV-S12-CP3-1102B-04 real runtime protects $kind generated fields declared ordinary (imported=$imported)',
  async ({ imported, kind }) => {
    const h = await fixture(imported, false, true, kind, (f) => {
      const list = newFunction('SafeAccounts', f.users, 'XF100');
      list.columns = list.columns.filter((field) => field.source.endsWith('.TXNAME'));
      const probe = newFunction('ProbeGeneratedAccounts', f.users, 'XF000');
      probe.table = '';
      probe.scripts = [
        {
          id: 'probe',
          name: 'probe',
          event: 'execute',
          phase: '',
          attributes: {},
          text: `var ev=instance.createTableEvaluator('${f.users.id}'); if(!ev.next()) throw Error('Missing account'); var op=instance.createTableOperator('Select','${f.users.id}'); if(!op.next()) throw Error('Missing account operator'); instance.returnMap.put('NAME',ev.getValueOf('${f.users.id}_TXNAME')); instance.returnMap.put('COLUMNS',JSON.stringify(Object.keys(op.rows[0]))); var diagnostic=instance.createTableOperator(ev.getSQLToSelect()); if(!diagnostic.next() || diagnostic.getValueOf('TXNAME')!=='Alice') throw Error('Diagnostic name missing'); var denied=0; for(var column of ['HASH_COPY','INDEPENDENT']) { try {instance.createTableOperator('SELECT '+column+' FROM ${f.users.id}').execute();} catch(e) {if(String(e).indexOf('prohibited')>=0) denied++;} } try {ev.getValueOf('${f.users.id}_HASH_COPY');} catch(e) {if(String(e).indexOf('prohibited')>=0) denied++;} instance.returnMap.put('DENIED',String(denied));`,
        },
      ];
      const report = newFunction('GeneratedSafeReport', f.users, 'XF290');
      report.attributes.PageSize = 'A4';
      report.phrases = [
        {
          id: 'name',
          attributes: {
            Block: 'PARAGRAPH',
            Value: '&DataSource(' + f.users.id + '.TXNAME)',
            FontID: 'BODY',
            FontSize: '12',
          },
        },
      ];
      const forbidden = structuredClone(report);
      forbidden.id = 'GeneratedForbiddenReport';
      forbidden.phrases![0]!.attributes.Value = '&DataSource(' + f.users.id + '.HASH_COPY)';
      f.document.editorSystem!.printFonts.push({
        id: 'BODY',
        attributes: { ID: 'BODY', PDFFontName: 'Helvetica', PDFEncoding: 'Cp1252' },
      });
      f.document.functions.push(list, probe, report, forbidden);
      for (const fn of [list, probe, report, forbidden]) {
        f.document.menus[0]!.functions.push(fn.id);
        f.document.menus[0]!.options!.push({
          functionId: fn.id,
          index: String(f.document.menus[0]!.options!.length + 1),
        });
      }
    });
    try {
      const before = h.storageImage();
      const primary = await h.request('/SafeAccounts/records?search=Alice');
      expect(primary.status, await primary.clone().text()).toBe(200);
      const page = await primary.json();
      expect(page.records[0].values[h.document.attributes.UserTable! + '.TXNAME']).toBe('Alice');
      expect(JSON.stringify(page)).not.toMatch(/HASH_COPY|INDEPENDENT|5f4dcc3b/);
      const started = await h.request('/' + h.fn.id + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      expect(started.status, await started.clone().text()).toBe(200);
      const run = await started.json();
      const reference = await h.request('/runs/' + run.id + '/query', 'POST', {
        stepId: run.pending.stepId,
        query: {},
      });
      expect(reference.status, await reference.clone().text()).toBe(200);
      expect(JSON.stringify(await reference.json())).not.toMatch(/HASH_COPY|INDEPENDENT|5f4dcc3b/);
      expect((await h.request('/runs/' + run.id, 'DELETE', {})).status).toBe(200);
      const probe = await h.request('/ProbeGeneratedAccounts/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      const probed = await probe.json();
      expect(probed, probed.error).toMatchObject({
        status: 'completed',
        result: { NAME: 'Alice', DENIED: '3' },
      });
      expect(JSON.parse(probed.result.COLUMNS)).not.toContain('HASH_COPY');
      expect(JSON.parse(probed.result.COLUMNS)).not.toContain('INDEPENDENT');
      expect(h.storageImage()).toEqual(before);
      const report = await h.request('/GeneratedSafeReport/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { IDUSER: 'alice' },
      });
      const reported = await report.json();
      expect(reported, reported.error).toMatchObject({ status: 'completed' });
      const output = await h.request(
        '/runs/' + reported.id + '/presentation/outputs/' + reported.outputs[0].id,
      );
      expect(output.status, output.status === 200 ? undefined : await output.clone().text()).toBe(
        200,
      );
      const pdf = await inspectPdf(Buffer.from(await output.arrayBuffer()));
      expect(pdf.text).toContain('Alice');
      expect(pdf.text).not.toContain('5f4dcc3b');
      const afterReport = h.storageImage();
      if (Buffer.isBuffer(before) || Buffer.isBuffer(afterReport)) {
        expect(afterReport).toEqual(before);
      } else {
        // Successful output publication records a checkpoint, not a data write.
        expect(afterReport).toEqual({ ...before, receipts: afterReport.receipts });
        expect(afterReport.receipts).toEqual(expect.arrayContaining(before.receipts));
        const added = afterReport.receipts.filter(
          (row) => !before.receipts.some(({ id }) => id === row.id),
        );
        expect(added).toHaveLength(1);
        expect(added[0]!.changed).toBe(0);
        expect(JSON.parse(String(added[0]!.body))).toMatchObject({
          changedRows: 0,
          auditRows: 0,
          outputIds: [reported.outputs[0].id],
        });
      }
      const forbidden = await h.request('/GeneratedForbiddenReport/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { IDUSER: 'alice' },
      });
      const refused = await forbidden.json();
      expect(refused, refused.error).toMatchObject({
        status: 'failed',
        error: expect.stringMatching(/HASH_COPY.*prohibited/),
      });
      expect(refused.outputs ?? []).toHaveLength(0);
      expect(JSON.stringify(refused)).not.toContain('5f4dcc3b');
      expect(h.storageImage()).toEqual(afterReport);
      const owner = new DatabaseSync(h.file);
      try {
        expect(
          owner
            .prepare(
              'SELECT HASH_COPY FROM ' +
                quote(physicalTable(owner, h.document.id, h.document.attributes.UserTable!)),
            )
            .get()?.HASH_COPY,
        ).toBe('5f4dcc3b5aa765d61d8327deb882cf99');
      } finally {
        owner.close();
      }
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each(
  [false, true].flatMap((imported) =>
    ['generated', 'view'].map((source) => ({ imported, source })),
  ),
)(
  'RV-S12-CP3-1102B-04 trusted profile reads refuse a $source credential copy before identity/session publication (imported=$imported)',
  async ({ imported, source }) => {
    const h = await fixture(imported, false, true);
    try {
      const writer = new DatabaseSync(h.file);
      try {
        const table = quote(physicalTable(writer, h.document.id, h.document.attributes.UserTable!));
        if (source === 'generated')
          writer.exec(
            `ALTER TABLE ${table} DROP COLUMN TXNAME; ALTER TABLE ${table} ADD COLUMN TXNAME TEXT GENERATED ALWAYS AS (TXPASSWORD) VIRTUAL`,
          );
        else {
          const original =
            physicalTable(writer, h.document.id, h.document.attributes.UserTable!) + '_source';
          const columns = writer
            .prepare('PRAGMA table_info(' + table + ')')
            .all()
            .map((column) => String(column.name));
          writer.exec(
            'ALTER TABLE ' +
              table +
              ' RENAME TO ' +
              quote(original) +
              '; CREATE VIEW ' +
              table +
              ' AS SELECT ' +
              columns
                .map((column) => (column === 'TXNAME' ? 'TXPASSWORD AS TXNAME' : quote(column)))
                .join(',') +
              ' FROM ' +
              quote(original),
          );
        }
      } finally {
        writer.close();
      }
      const before = readFileSync(h.file);
      expect(() => h.store.legacyAccount(h.id, 'alice')).toThrow(/所有者/);
      const session = await h.authSession();
      expect(session.status).toBe(401);
      expect(await session.json()).toEqual({
        error: '認証セッションが変更されました。再ログインしてください。',
      });
      const denied = await h.request('/presentation');
      expect(denied.status).toBe(401);
      expect(await denied.text()).not.toContain('5f4dcc3b');
      expect(readFileSync(h.file)).toEqual(before);
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each([false, true])(
  'S12 Evaluator reference reply preserves defined safe fields without publishing surplus physical columns (imported=%s)',
  async (imported) => {
    const h = await fixture(imported, false, true, undefined, (f) => {
      f.document.functions.find((fn) => fn.id === 'EvaluateWork')!.scripts[0]!.text =
        `var ev=instance.createTableEvaluator('${f.table.id}'); if(!ev.next()) throw Error('Missing work'); var row=ev.request('reference',{index:0,values:{'${f.table.id}.OWNER':'alice'}}); instance.returnMap.put('ROW',JSON.stringify(row));`;
    });
    try {
      const writer = new DatabaseSync(h.file);
      try {
        writer.exec(
          'ALTER TABLE ' +
            quote(physicalTable(writer, h.document.id, h.document.attributes.UserTable!)) +
            " ADD COLUMN PRIVATE TEXT DEFAULT 'not in the model'",
        );
      } finally {
        writer.close();
      }
      const started = await h.request('/EvaluateWork/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      const result = await started.json();
      expect(result, result.error).toMatchObject({ status: 'completed' });
      const row = JSON.parse(result.result.ROW);
      expect(row).toMatchObject({ IDUSER: 'alice', TXNAME: 'Alice' });
      for (const id of ['PRIVATE', 'TXPASSWORD', 'UPDCOUNTER']) expect(row).not.toHaveProperty(id);
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each([false, true])(
  'RV-S12-CP3-1102B-01 shared safe rows preserve Evaluator, undeclared rule fields and XF310 show/check/save/reload (imported=%s)',
  async (imported) => {
    const h = await fixture(imported, false, true);
    try {
      const evaluate = await h.request('/EvaluateWork/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      expect(evaluate.status, await evaluate.clone().text()).toBe(200);
      const evaluated = await evaluate.json();
      expect(evaluated, evaluated.error).toMatchObject({
        status: 'completed',
        result: { NAME: 'Alice' },
      });
      const started = await h.request('/' + h.fn.id + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      expect(started.status, await started.clone().text()).toBe(200);
      const run = await started.json();
      const listed = await h.request('/runs/' + run.id + '/query', 'POST', {
        stepId: run.pending.stepId,
        query: {},
      });
      expect(listed.status, await listed.clone().text()).toBe(200);
      expect((await listed.json()).records[0].values).toMatchObject({
        'OwnerInfo.TXNAME': 'Alice',
        'AssignedWork.ECHO': 'alice@example.test',
      });
      expect((await h.request('/runs/' + run.id, 'DELETE', {})).status).toBe(200);
      const loaded = await h.request('/EditWork/aggregate', 'POST', { ID: '1' });
      expect(loaded.status, await loaded.clone().text()).toBe(200);
      const snapshot = await loaded.json();
      expect(snapshot.rows[0].values['OwnerInfo.TXNAME']).toBe('Alice');
      expect(Object.keys(snapshot.rows[0].values)).not.toContain('OwnerInfo.TXPASSWORD');
      const payload = {
        key: { ID: '1' },
        definitionRevision: 1,
        revision: snapshot.revision,
        header: {},
        rows: snapshot.rows.map((row: { key: object; revision: string }) => ({
          operation: 'update',
          key: row.key,
          revision: row.revision,
          values: { NOTE: 'saved safely' },
        })),
      };
      await h.editWork(snapshot, payload);
      const reloaded = await h.request('/EditWork/aggregate', 'POST', { ID: '1' });
      expect(reloaded.status, await reloaded.clone().text()).toBe(200);
      expect((await reloaded.json()).rows[0].values).toMatchObject({
        'OwnerInfo.TXNAME': 'Alice',
        'AssignedWork.NOTE': 'saved safely',
      });
      const db = new DatabaseSync(h.file);
      try {
        expect(
          db
            .prepare(
              'SELECT TXPASSWORD FROM ' +
                quote(physicalTable(db, h.document.id, h.document.attributes.UserTable!)),
            )
            .get()?.TXPASSWORD,
        ).toBe('5f4dcc3b5aa765d61d8327deb882cf99');
      } finally {
        db.close();
      }
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each([false, true])(
  'RV-S12-CP3-1102B-01 safe UserTable primary reads/search/diagnostic SQL and explicit output/SQL denial (imported=%s)',
  async (imported) => {
    const h = await fixture(imported, false, true);
    try {
      const users = h.document.tables.find(
        (table) => table.id === h.document.attributes.UserTable,
      )!;
      const list = newFunction('ReadAccountNames', users, 'XF100');
      list.columns = list.columns.filter((field) => field.source.endsWith('.TXNAME'));
      const evaluate = h.document.functions.find((fn) => fn.id === 'EvaluateWork')!;
      evaluate.scripts[0]!.text = `var ev=instance.createTableEvaluator('${users.id}'); if(!ev.next()) throw Error('Missing account'); var sql=instance.createTableOperator(ev.getSQLToSelect()); if(!sql.next()) throw Error('Missing diagnostic row'); instance.returnMap.put('NAME',sql.getValueOf('TXNAME')); var denied=0; try {ev.getValueOf('${users.id}_TXPASSWORD');} catch(e) {if(String(e).indexOf('prohibited')>=0) denied++;} try {var op=instance.createTableOperator('Select','${users.id}'); op.setSelectFields('TXPASSWORD'); op.execute();} catch(e) {if(String(e).indexOf('prohibited')>=0) denied++;} try {instance.createTableOperator('SELECT TXPASSWORD FROM ${users.id}').execute();} catch(e) {if(String(e).indexOf('prohibited')>=0) denied++;} instance.returnMap.put('DENIED',String(denied));`;
      const report = newFunction('ProtectedAccountReport', users, 'XF290');
      report.attributes.PageSize = 'A4';
      report.phrases = [
        {
          id: 'credential',
          attributes: {
            Block: 'PARAGRAPH',
            Value: '&DataSource(' + users.id + '.TXPASSWORD)',
            FontID: 'BODY',
            FontSize: '12',
          },
        },
      ];
      h.document.editorSystem!.printFonts.push({
        id: 'BODY',
        attributes: { ID: 'BODY', PDFFontName: 'Helvetica', PDFEncoding: 'Cp1252' },
      });
      h.document.functions.push(list, report);
      for (const fn of [list, report]) {
        h.document.menus[0]!.functions.push(fn.id);
        h.document.menus[0]!.options!.push({
          functionId: fn.id,
          index: String(h.document.menus[0]!.options!.length + 1),
        });
      }
      h.store.saveApplication(h.id, 1, h.definition);
      h.store.applyApplication(h.id, 2, h.document.id);
      const before = h.storageImage();
      const evaluated = await h.request('/EvaluateWork/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters: {},
      });
      const evaluation = await evaluated.json();
      expect(evaluation, evaluation.error).toMatchObject({
        status: 'completed',
        result: { NAME: 'Alice', DENIED: '3' },
      });
      const names = await h.request('/' + list.id + '/records?search=Alice');
      expect(names.status, await names.clone().text()).toBe(200);
      const page = await names.json();
      expect(page.records[0].values[users.id + '.TXNAME']).toBe('Alice');
      expect(Object.keys(page.records[0].values)).not.toContain(users.id + '.TXPASSWORD');
      const output = await h.request('/' + report.id + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters: { IDUSER: 'alice' },
      });
      const result = await output.json();
      expect(result, result.error).toMatchObject({
        status: 'failed',
        error: expect.stringMatching(/TXPASSWORD.*prohibited/),
      });
      expect(JSON.stringify(result)).not.toContain('5f4dcc3b');
      expect(result.outputs ?? []).toHaveLength(0);
      expect(h.storageImage()).toEqual(before);
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each([false, true])(
  'RV-S12-CP3-1102B-01 shared safe rows preserve Evaluator, undeclared rule fields and XF310 show/check/save/reload (imported=%s)',
  async (imported) => {
    const h = await fixture(imported, false, true);
    try {
      const evaluate = await h.request('/EvaluateWork/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      expect(evaluate.status, await evaluate.clone().text()).toBe(200);
      const evaluated = await evaluate.json();
      expect(evaluated, evaluated.error).toMatchObject({
        status: 'completed',
        result: { NAME: 'Alice' },
      });
      const started = await h.request('/' + h.fn.id + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      expect(started.status, await started.clone().text()).toBe(200);
      const run = await started.json();
      const listed = await h.request('/runs/' + run.id + '/query', 'POST', {
        stepId: run.pending.stepId,
        query: {},
      });
      expect(listed.status, await listed.clone().text()).toBe(200);
      expect((await listed.json()).records[0].values).toMatchObject({
        'OwnerInfo.TXNAME': 'Alice',
        'AssignedWork.ECHO': 'alice@example.test',
      });
      expect((await h.request('/runs/' + run.id, 'DELETE', {})).status).toBe(200);
      const loaded = await h.request('/EditWork/aggregate', 'POST', { ID: '1' });
      expect(loaded.status, await loaded.clone().text()).toBe(200);
      const snapshot = await loaded.json();
      expect(snapshot.rows[0].values['OwnerInfo.TXNAME']).toBe('Alice');
      expect(Object.keys(snapshot.rows[0].values)).not.toContain('OwnerInfo.TXPASSWORD');
      const payload = {
        key: { ID: '1' },
        definitionRevision: 1,
        revision: snapshot.revision,
        header: {},
        rows: snapshot.rows.map((row: { key: object; revision: string }) => ({
          operation: 'update',
          key: row.key,
          revision: row.revision,
          values: { NOTE: 'saved safely' },
        })),
      };
      await h.editWork(snapshot, payload);
      const reloaded = await h.request('/EditWork/aggregate', 'POST', { ID: '1' });
      expect(reloaded.status, await reloaded.clone().text()).toBe(200);
      expect((await reloaded.json()).rows[0].values).toMatchObject({
        'OwnerInfo.TXNAME': 'Alice',
        'AssignedWork.NOTE': 'saved safely',
      });
      const db = new DatabaseSync(h.file);
      try {
        expect(
          db
            .prepare(
              'SELECT TXPASSWORD FROM ' +
                quote(physicalTable(db, h.document.id, h.document.attributes.UserTable!)),
            )
            .get()?.TXPASSWORD,
        ).toBe('5f4dcc3b5aa765d61d8327deb882cf99');
      } finally {
        db.close();
      }
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each([false, true])(
  'RV-S12-CP3-1102B-01 safe UserTable primary reads/search/diagnostic SQL and explicit output/SQL denial (imported=%s)',
  async (imported) => {
    const h = await fixture(imported, false, true);
    try {
      const users = h.document.tables.find(
        (table) => table.id === h.document.attributes.UserTable,
      )!;
      const list = newFunction('ReadAccountNames', users, 'XF100');
      list.columns = list.columns.filter((field) => field.source.endsWith('.TXNAME'));
      const evaluate = h.document.functions.find((fn) => fn.id === 'EvaluateWork')!;
      evaluate.scripts[0]!.text = `var ev=instance.createTableEvaluator('${users.id}'); if(!ev.next()) throw Error('Missing account'); var sql=instance.createTableOperator(ev.getSQLToSelect()); if(!sql.next()) throw Error('Missing diagnostic row'); instance.returnMap.put('NAME',sql.getValueOf('TXNAME')); var denied=0; try {ev.getValueOf('${users.id}_TXPASSWORD');} catch(e) {if(String(e).indexOf('prohibited')>=0) denied++;} try {var op=instance.createTableOperator('Select','${users.id}'); op.setSelectFields('TXPASSWORD'); op.execute();} catch(e) {if(String(e).indexOf('prohibited')>=0) denied++;} try {instance.createTableOperator('SELECT TXPASSWORD FROM ${users.id}').execute();} catch(e) {if(String(e).indexOf('prohibited')>=0) denied++;} instance.returnMap.put('DENIED',String(denied));`;
      const report = newFunction('ProtectedAccountReport', users, 'XF290');
      report.attributes.PageSize = 'A4';
      report.phrases = [
        {
          id: 'credential',
          attributes: {
            Block: 'PARAGRAPH',
            Value: '&DataSource(' + users.id + '.TXPASSWORD)',
            FontID: 'BODY',
            FontSize: '12',
          },
        },
      ];
      h.document.editorSystem!.printFonts.push({
        id: 'BODY',
        attributes: { ID: 'BODY', PDFFontName: 'Helvetica', PDFEncoding: 'Cp1252' },
      });
      h.document.functions.push(list, report);
      for (const fn of [list, report]) {
        h.document.menus[0]!.functions.push(fn.id);
        h.document.menus[0]!.options!.push({
          functionId: fn.id,
          index: String(h.document.menus[0]!.options!.length + 1),
        });
      }
      h.store.saveApplication(h.id, 1, h.definition);
      h.store.applyApplication(h.id, 2, h.document.id);
      const before = h.storageImage();
      const evaluated = await h.request('/EvaluateWork/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters: {},
      });
      const evaluation = await evaluated.json();
      expect(evaluation, evaluation.error).toMatchObject({
        status: 'completed',
        result: { NAME: 'Alice', DENIED: '3' },
      });
      const names = await h.request('/' + list.id + '/records?search=Alice');
      expect(names.status, await names.clone().text()).toBe(200);
      const page = await names.json();
      expect(page.records[0].values[users.id + '.TXNAME']).toBe('Alice');
      expect(Object.keys(page.records[0].values)).not.toContain(users.id + '.TXPASSWORD');
      const output = await h.request('/' + report.id + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters: { IDUSER: 'alice' },
      });
      const result = await output.json();
      expect(result, result.error).toMatchObject({
        status: 'failed',
        error: expect.stringMatching(/TXPASSWORD.*prohibited/),
      });
      expect(JSON.stringify(result)).not.toContain('5f4dcc3b');
      expect(result.outputs ?? []).toHaveLength(0);
      expect(h.storageImage()).toEqual(before);
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each(
  [false, true].flatMap((imported) =>
    (['sync state read', 'async reply'] as const).flatMap((mode) =>
      (['direct', 'adopt', 'contextual', 'copy', 'business'] as const).map((parent) => ({
        imported,
        mode,
        parent,
        root: parent === 'direct' ? 'ReadWork' : 'OpenWork',
      })),
    ),
  ),
)(
  'RV-FIX-1106C-04 XF100 terminal diagnostic is redacted in $mode via $parent parent (imported=$imported)',
  async ({ imported, mode, root, parent }) => {
    const secret = 'configured-terminal-diagnostic-secret';
    const h = await fixture(imported, false, true, undefined, (f) => {
      f.document.attributes.DiagnosticSecret = secret;
      f.document.functions.find((fn) => fn.id === 'ReadWork')!.scripts[0]!.text =
        `throw Error('terminal read ${secret} failed');`;
      const call = "instance.callFunction('ReadWork');";
      const scripts = {
        direct: call,
        adopt: call,
        contextual:
          call +
          "instance.returnMap.put('RETURN_MESSAGE','Parent: '+instance.returnMap.get('RETURN_MESSAGE'));",
        copy: "var child=session.executeFunction('ReadWork',instance.parmMap);instance.returnMap.put('RETURN_CODE',child.get('RETURN_CODE'));instance.returnMap.put('RETURN_MESSAGE','Copied: '+child.get('RETURN_MESSAGE'));",
        business: call + "instance.returnMap.put('RETURN_MESSAGE','Independent business message');",
      };
      f.document.functions.find((fn) => fn.id === 'OpenWork')!.scripts[0]!.text =
        scripts[parent] +
        "instance.returnMap.put('BUSINESS_MESSAGE','ordinary business');instance.returnMap.put('DATA',{RETURN_MESSAGE:'nested business',error:'ordinary data'});";
    });
    try {
      // Register this tab before taking the byte-for-byte oracle: cold workspace
      // registration itself provisions the durable receipt schema, not a read turn.
      const ready = await h.request('/presentation');
      expect(ready.status, await ready.clone().text()).toBe(200);
      const before = readFileSync(h.file);
      const started = await h.request('/' + root + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      expect(started.status, await started.clone().text()).toBe(200);
      const run = await started.json();
      expect(run.status).toBe('waiting');
      if (mode === 'sync state read') {
        const failed = await h.request('/runs/' + run.id + '/query', 'POST', {
          stepId: run.pending.stepId,
          query: {},
        });
        expect(failed.ok).toBe(false);
        expect(await failed.text()).not.toContain(secret);
      }
      const response =
        mode === 'sync state read'
          ? await h.request('/runs/' + run.id)
          : await h.request('/runs/' + run.id + '/reply', 'POST', {
              stepId: run.pending.stepId,
              cancel: false,
              values: {},
              action: 'selectionQuery',
              query: { search: '', offset: 0, direction: 'asc' },
            });
      expect(response.status, await response.clone().text()).toBe(200);
      const text = await response.text();
      expect(text).not.toContain(secret);
      const done = JSON.parse(text);
      expect(done).toMatchObject({ status: 'completed', result: { RETURN_CODE: '99' } });
      if (parent === 'business')
        expect(done.result.RETURN_MESSAGE).toBe('Independent business message');
      else if (parent === 'contextual') expect(done.result.RETURN_MESSAGE).toBe('Parent: null');
      else if (parent === 'copy') expect(done.result.RETURN_MESSAGE).toBe('Copied: null');
      else expect(done.result).not.toHaveProperty('RETURN_MESSAGE');
      if (parent !== 'direct') {
        expect(done.result.BUSINESS_MESSAGE).toBe('ordinary business');
        expect(done.result.DATA).toEqual({
          RETURN_MESSAGE: 'nested business',
          error: 'ordinary data',
        });
      }
      expect(done.logs.join('\n')).toContain('terminal read [redacted] failed');
      expect(readFileSync(h.file)).toEqual(before);
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each(['evalScript', 'explicit catch', 'hostile-hook name'] as const)(
  'RV12 protected field refusal via %s preserves the owner boundary',
  async (mode) => {
    const h = await fixture(false, false, true);
    try {
      const name =
        mode === 'hostile-hook name'
          ? "{toString(){instance.setProcessLog('unexpected name conversion');throw Error('unexpected conversion');}}"
          : "'protected field'";
      const body = `ev.evalScript(${name},'OwnerInfo_TXPASSWORD.getValue();');`;
      h.document.functions.find((fn) => fn.id === 'EvaluateWork')!.scripts[0]!.text =
        `var ev=instance.createTableEvaluator('AssignedWork');` +
        (mode === 'explicit catch'
          ? `try {${body}} catch(error) {instance.returnMap.put('CAUGHT',String(error).indexOf('prohibited')>=0);}`
          : body);
      h.store.saveApplication(h.id, 1, h.definition);
      h.store.applyApplication(h.id, 2, h.document.id);
      const before = h.storageImage();
      const response = await h.request('/EvaluateWork/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters: {},
      });
      expect(response.status, await response.clone().text()).toBe(200);
      const state = await response.json();
      if (mode !== 'explicit catch')
        expect(state).toMatchObject({
          status: 'failed',
          commits: 0,
          error: expect.stringMatching(/TXPASSWORD.*prohibited/),
        });
      else
        expect(state).toMatchObject({
          status: 'completed',
          commits: 0,
          result: { RETURN_CODE: '00', CAUGHT: true },
        });
      expect(JSON.stringify(state)).not.toMatch(/5f4dcc3b|unexpected name conversion/);
      expect(h.storageImage()).toEqual(before);
    } finally {
      await h.close();
    }
  },
);

test.each([false, true])(
  'RV-S12-CP3-1102B-01 explicit guest credential access denies with safe reference definitions (imported=%s)',
  async (imported) => {
    const h = await fixture(imported, false, true);
    try {
      h.document.functions.find((fn) => fn.id === 'EvaluateWork')!.scripts[0]!.text =
        "var ev=instance.createTableEvaluator('AssignedWork'); if(!ev.next()) throw Error('Missing row'); ev.getValueOf('OwnerInfo_TXPASSWORD');";
      h.fn.scripts[0]!.text =
        "var refused=false;try{instance.getFieldObjectByID('OwnerInfo','TXPASSWORD');}catch(e){refused=String(e).indexOf('prohibited')>=0;} if(!refused) throw Error('Field lookup was not refused'); AssignedWork_ECHO.setValue(OwnerInfo_TXPASSWORD.getValue());";
      h.store.saveApplication(h.id, 1, h.definition);
      h.store.applyApplication(h.id, 2, h.document.id);
      // Initialize the host receipt schema before taking the exact-byte oracle.
      if (h.workspaceEnabled) expect((await h.request('/presentation')).status).toBe(200);
      const before = readFileSync(h.file);
      const evaluated = await h.request('/EvaluateWork/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters: {},
      });
      expect(evaluated.status, await evaluated.clone().text()).toBe(200);
      expect(await evaluated.json()).toMatchObject({
        status: 'failed',
        error: expect.stringMatching(/TXPASSWORD.*prohibited/),
      });
      const started = await h.request('/' + h.fn.id + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters: {},
      });
      expect(started.status, await started.clone().text()).toBe(200);
      const state = await started.json();
      const denied = await h.request('/runs/' + state.id + '/query', 'POST', {
        stepId: state.pending.stepId,
        query: {},
      });
      expect(denied.ok).toBe(false);
      const refusal = await denied.text();
      expect(refusal).toMatch(/TXPASSWORD.*prohibited/);
      expect(refusal).not.toContain('5f4dcc3b');
      expect(readFileSync(h.file)).toEqual(before);
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each([false, true])(
  'RV-S12-CP3-1102B-01 explicit credential definitions deny Evaluator, list and XF310 before returning bytes (imported=%s)',
  async (imported) => {
    const h = await fixture(imported, true, true);
    try {
      const before = h.storageImage();
      const listed = await h.request('/' + h.fn.id + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      const state = listed.ok ? await listed.clone().json() : undefined;
      const listDenied =
        state?.status === 'waiting'
          ? await h.request('/runs/' + state.id + '/query', 'POST', {
              stepId: state.pending.stepId,
              query: {},
            })
          : listed;
      if (state?.status === 'waiting')
        expect((await h.request('/runs/' + state.id, 'DELETE', {})).status).toBe(200);
      const responses = [
        await h.request('/EvaluateWork/start', 'POST', {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        }),
        listDenied,
        await h.request('/EditWork/aggregate', 'POST', { ID: '1' }),
        await h.request('/' + h.fn.id + '/references/' + h.table.references[0]!.id),
      ];
      for (const response of responses) {
        const text = await response.text();
        expect(text).not.toContain('5f4dcc3b');
        expect(text).toMatch(/TXPASSWORD.*prohibited/);
        if (response.ok) expect(JSON.parse(text).status).toBe('failed');
      }
      expect(h.storageImage()).toEqual(before);
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each([false, true])(
  'RV-S12-CP3-1102B-01 real runtime reference reads the account name without credentials (imported=%s)',
  async (imported) => {
    const h = await fixture(imported);
    try {
      const before = h.storageImage();
      const started = await h.request('/' + h.fn.id + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      expect(started.status, await started.clone().text()).toBe(200);
      const state = await started.json();
      expect(state.status).toBe('waiting');
      const queried = await h.request('/runs/' + state.id + '/query', 'POST', {
        stepId: state.pending.stepId,
        query: {},
      });
      expect(queried.status, await queried.clone().text()).toBe(200);
      const text = await queried.text();
      expect(text).not.toContain('5f4dcc3b');
      expect(JSON.parse(text).records[0].values['OwnerInfo.TXNAME']).toBe('Alice');
      expect((await h.request('/runs/' + state.id, 'DELETE', {})).status).toBe(200);
      const choices = await h.request(
        '/' + h.fn.id + '/references/' + h.table.references[0]!.id + '?search=ali',
      );
      expect(choices.status, await choices.clone().text()).toBe(200);
      const projected = await choices.json();
      expect(projected.records[0].values.TXNAME).toBe('Alice');
      expect(projected.table.fields.map((field: { id: string }) => field.id)).not.toContain(
        'TXPASSWORD',
      );
      expect(Object.keys(projected.records[0].values)).not.toContain('TXPASSWORD');
      expect(h.storageImage()).toEqual(before);
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each(
  [false, true].flatMap((imported) => [false, true].map((ownerless) => ({ imported, ownerless }))),
)(
  '7d real runtime LoginScript (imported=$imported ownerless=$ownerless)',
  async ({ imported, ownerless }) => {
    const h = await fixture(
      imported,
      false,
      false,
      undefined,
      (f) => {
        const add = (id: string, text: string, granted: boolean) => {
          const fn = newFunction(id, f.table, 'XF000');
          fn.table = '';
          fn.scripts = [
            { id: 'execute', name: 'execute', event: 'execute', phase: '', attributes: {}, text },
          ];
          f.document.functions.push(fn);
          if (granted) {
            f.document.menus[0]!.functions.push(id);
            f.document.menus[0]!.options!.push({
              functionId: id,
              index: String(f.document.menus[0]!.functions.length),
            });
          }
        };
        add(
          'ReadLoginMarkers',
          `
        const child=session.executeFunction('ReadLoginChild',null);
        for(const key of ['before','after','hasInstance','namedNull','sqlNull','protected','count','replayCount','copiedSqlNull','boxedCopyNull'])
          instance.returnMap.put(key,session.getAttribute(key));
        instance.returnMap.put('child',child.get('CHILD'));
      `,
          true,
        );
        add('ReadLoginChild', "instance.returnMap.put('CHILD','authorized');", true);
        add('OutsideLoginGrant', "throw Error('not granted');", false);
      },
      {
        ownerless,
        text: `
      session.setAttribute('before','A');
      session.setAttribute('hasInstance',String(typeof instance!=='undefined' || Object.hasOwn(globalThis,'instance')));
      const named=session.createTableOperator('Select','NOT_IN_DEFINITION');
      const sql=session.createTableOperator('SELECT ID FROM NOT_IN_DEFINITION');
      session.setAttribute('namedNull',String(named===null));
      session.setAttribute('sqlNull',String(sql===null));
      if(session.getAttribute('before')!=='A') throw Error('lost the Session marker');
      session.setAttribute('after','B');
      const count=session.createTableOperator('Count','AssignedWork');
      count.addKeyValue('ID',1);
      session.setAttribute('count',String(count.execute()));
      const sqlValue=count.getSqlText();
      const replay=session.createTableOperator(sqlValue);
      if (replay.getSqlText()!==sqlValue) throw Error('lost verified SQL identity');
      session.setAttribute('replayCount',String(replay.execute()));
      const copied=String(sqlValue);
      session.setAttribute('copiedSqlNull',String(session.createTableOperator(copied)===null));
      session.setAttribute('boxedCopyNull',String(session.createTableOperator(new String(copied))===null));
      let denied=false;
      try {
        const op=session.createTableOperator('Select','PeopleControl');
        op.setSelectFields('TXPASSWORD'); op.execute();
      } catch(e) { denied=String(e).includes('TXPASSWORD') && String(e).includes('prohibited'); }
      session.setAttribute('protected',String(denied));
    `,
      },
    );
    try {
      expect(
        h.document.scripts.some(
          ({ event, text }) => event === 'LoginScript' && text.includes("'before','A'"),
        ),
      ).toBe(true);
      const before = h.storageImage();
      const auth = await (await h.authSession()).json();
      expect(auth).toMatchObject({
        authenticated: true,
        user: { id: 'alice', role: 'runtime', project: h.id },
      });
      const start = (fn: string) =>
        h.request('/' + fn + '/start', 'POST', {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        });
      // Cold runtime presentation goes through ProjectStore's real Session startup.
      const cold = await h.request('/presentation');
      expect(cold.status, await cold.clone().text()).toBe(200);
      expect((await cold.json()).menus.map(({ id }: { id: string }) => id)).toEqual(['MAIN']);
      const started = await start('ReadLoginMarkers');
      expect(started.status, await started.clone().text()).toBe(200);
      const state = await started.json();
      // The switched S11 runner always executes ACT without an instance.
      const effectiveOwnerless = ownerless || h.workspaceEnabled;
      expect(state).toMatchObject({
        status: 'completed',
        result: {
          before: 'A',
          after: 'B',
          hasInstance: String(!effectiveOwnerless),
          namedNull: String(effectiveOwnerless),
          sqlNull: String(effectiveOwnerless),
          protected: 'true',
          count: '1',
          replayCount: '1',
          copiedSqlNull: String(effectiveOwnerless),
          boxedCopyNull: String(effectiveOwnerless),
          child: 'authorized',
          RETURN_CODE: '00',
        },
      });
      expect((await start('OutsideLoginGrant')).status).toBe(403);
      expect(await (await h.authSession()).json()).toEqual(auth);
      expect(h.storageImage()).toEqual(before);
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each([false, true])(
  'W4 authenticated startup and admitted closing LoginScript (imported=%s)',
  async (imported) => {
    const h = await fixture(imported, false, false, undefined, undefined, {
      ownerless: true,
      independent: true,
      text: `
      if (typeof instance!=='undefined') throw Error('not ownerless');
      const direct=session.createTableOperator('Insert','AssignedWork');
      direct.setValueOf('ID',2); direct.setValueOf('OWNER','alice');
      if(direct.execute()!==1) throw Error('startup insert');
      const read=session.createTableOperator('Count','AssignedWork');
      read.addKeyValue('ID',2);
      if(session.createTableOperator(read.getSqlText()).execute()!==1) throw Error('committed replay');
      let denied=false;
      try {
        const sensitive=session.createTableOperator('Select','PeopleControl');
        sensitive.setSelectFields('TXPASSWORD'); sensitive.execute();
      } catch(e) { denied=String(e).includes('TXPASSWORD'); }
      if (!denied) throw Error('credential read allowed');
    `,
    });
    const db = new DatabaseSync(h.file);
    try {
      const response = await h.request('/presentation');
      expect(response.status, await response.clone().text()).toBe(200);
      expect(h.receipts.map(({ changedRows, auditRows }) => [changedRows, auditRows])).toEqual([
        [1, 1],
      ]);
      const { coordinator, independent: operators } = h.closing();
      const closing = coordinator.beginEnd('close');
      if (closing.kind !== 'owned')
        throw new Error('Workspace not admitted for close', { cause: closing });
      const receipt = coordinator.checkpoint(closing.owner, 'end', { kind: 'explicit-end' });
      expect(receipt.kind).toBe('committed');
      const state = newRuntimeSession(db, h.document, 1);
      state.id = coordinator.session.sessionId;
      state.principalRole = 'runtime';
      bindSession(db, state, h.document);
      evaluateLoginScript(
        db,
        {
          ...h.document,
          scripts: [
            {
              id: 'close',
              name: 'close',
              event: 'LoginScript',
              phase: '',
              attributes: {},
              text: `
        if(typeof instance!=='undefined') throw Error('not ownerless');
        const selected=session.createTableOperator('Select','AssignedWork');
        selected.addKeyValue('ID',2);
        if(!selected.next() || selected.getValueOf('OWNER')!=='alice') throw Error('startup receipt missing');
        const close=session.createTableOperator('Update','AssignedWork');
        close.setSqlText("UPDATE AssignedWork SET OWNER='close' WHERE ID=2");
        if(close.execute()!==1) throw Error('closing update');
      `,
            },
          ],
        },
        true,
        operators(
          () => closing.owner,
          () => {},
        ),
      );
      expect(coordinator.finishEnd(closing.owner).kind).toBe('ended');
      const table = quote(physicalTable(db, h.document.id, h.table.id));
      expect(db.prepare(`SELECT OWNER FROM ${table} WHERE ID=2`).get()?.OWNER).toBe('close');
      expect(h.receipts.map(({ changedRows, auditRows }) => [changedRows, auditRows])).toEqual([
        [1, 1],
        [1, 1],
      ]);
      expect((await (await h.authSession()).json()).user).toMatchObject({
        role: 'runtime',
        id: 'alice',
      });
    } finally {
      db.close();
      await h.close();
    }
  },
  30000,
);

const loginConstructionRefusals = [
  ['named authorization', "'Select','sqlite_master'", /SQLITE_MASTER|sqlite_master/],
  [
    'SQL authorization',
    "'SELECT ID FROM xtea_app_versions'",
    /XTEA_APP_VERSIONS|xtea_app_versions/,
  ],
  [
    'SQL nesting quota',
    "'SELECT '+'('.repeat(300)+'ID'+')'.repeat(300)+' FROM LOGIN_DATA'",
    /リソース制限/,
  ],
  ...(
    [
      ['COUNT DISTINCT', 'SELECT COUNT(DISTINCT NOTE) FROM LOGIN_DATA', /COUNT DISTINCT.*重複比較/],
      ['MIN DISTINCT', 'SELECT MIN(DISTINCT NOTE) FROM LOGIN_DATA', /MIN DISTINCT.*重複比較/],
      [
        'set comparison',
        'SELECT LABEL FROM LOGIN_DATA UNION DISTINCT SELECT LABEL FROM LOGIN_DATA',
        /集合演算.*空白補完/,
      ],
      ['computed binary read', "SELECT X'01'||X'20' FROM LOGIN_DATA", /computed binary/],
      ['binary ordering', "SELECT ID FROM LOGIN_DATA ORDER BY X'01'", /binary.*D16/],
      ['computed binary write', "UPDATE LOGIN_DATA SET NOTE=X'01'||X'20'", /computed binary/],
      ['write predicate comparison', "UPDATE LOGIN_DATA SET NOTE='x' WHERE NOTE='y'", /重複比較/],
    ] as const
  ).map(([name, sql, diagnostic]) => [name, JSON.stringify(sql), diagnostic] as const),
] as const;

for (const imported of [false, true]) {
  test.each(loginConstructionRefusals)(
    '7d cold /presentation refuses %s despite a guest catch (imported=' + imported + ')',
    async (_name, args, diagnostic) => {
      const h = await fixture(
        imported,
        false,
        false,
        undefined,
        (f) => {
          const table = newTable('LOGIN_DATA', 'Construction refusal fixture');
          table.fields = [
            { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false },
            { ...newField('NOTE', 'Note'), type: 'LONG VARCHAR', size: 100 },
            { ...newField('LABEL', 'Label'), size: 40 },
          ];
          table.keys = [{ type: 'PK', fields: ['ID'] }];
          f.document.tables.push(table);
          f.fn.scripts.push({
            id: 'startup-readback',
            name: 'startup-readback',
            event: 'BR',
            phase: '',
            attributes: {},
            text: `
          if (session.getAttribute('clean-retry')!=='yes' || session.getAttribute('unpublished')!==null)
            throw Error('did not get a fresh Session');
        `,
          });
        },
        {
          ownerless: true,
          text: `
        if (typeof instance==='undefined' && session.createTableOperator('Count','LOGIN_DATA').execute()===0) {
          session.setAttribute('unpublished','private-before-refusal');
          try { session.createTableOperator(${args}); } catch(ignored) {}
          // Try to continue after the catch. The terminal refusal must win even
          // when its exception and every subsequent host exception are swallowed.
          try { session.setAttribute('unpublished','private-after-refusal'); } catch(ignored) {}
          try {
            const w=session.createTableOperator('Insert','LOGIN_DATA');
            w.setValueOf('ID',7);w.setValueOf('NOTE','must not persist');w.execute();
          } catch(ignored) {}
        } else {
          if(session.getAttribute('unpublished')!==null) throw Error('leaked startup attributes');
          session.setAttribute('clean-retry','yes');
        }
      `,
        },
      );
      try {
        const before = h.storageImage();
        const cold = await h.request('/presentation');
        const text = await cold.text();
        expect(cold.status, text).toBe(422);
        expect(JSON.parse(text).error).toMatch(diagnostic);
        expect(JSON.parse(text)).not.toHaveProperty('menus');
        expect(text).not.toMatch(/unpublished|private-(?:before|after)-refusal|must not persist/);
        expect(h.storageImage()).toEqual(before);
        // Same login/tab. On ON advance only the script's committed guard
        // input; on OFF remove the private ownerless registration as before.
        if (h.store.sessionWorkspaceRootsEnabled) {
          using db = new DatabaseSync(h.file);
          const table = quote(physicalTable(db, h.document.id, 'LOGIN_DATA'));
          db.exec(`INSERT INTO ${table}(ID) VALUES(1)`);
        } else h.unregisterLogin!();
        const retryBaseline = h.storageImage();
        const retry = await h.request('/' + h.fn.id + '/records');
        expect(retry.status, await retry.clone().text()).toBe(200);
        expect(await retry.json()).toMatchObject({
          records: [{ values: { 'OwnerInfo.TXNAME': 'Alice' } }],
        });
        expect(h.storageImage()).toEqual(retryBaseline);
      } finally {
        await h.close();
      }
    },
    30000,
  );
}

test.each([false, true])(
  'RV-S12-CP3-1102B-02 real legacy runtime lazily attaches verified read-only business and calendar sub-DBs (imported=%s)',
  async (imported) => {
    const h = await fixture(imported);
    try {
      const remote = newTable('RemoteDirectory', 'Managed business read');
      remote.fields = [
        { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false },
        { ...newField('LABEL', 'Label'), type: 'VARCHAR', size: 40, nullable: false },
      ];
      remote.keys = [{ type: 'PK', fields: ['ID'] }];
      remote.attributes = { DB: 'READ', ModuleID: 'directory_rows' };
      const calendar = newTable('RemoteCalendar', 'Managed calendar');
      calendar.fields = [
        { ...newField('KBCALENDAR', 'Calendar'), type: 'VARCHAR', size: 2, nullable: false },
        { ...newField('DTOFF', 'Date'), type: 'DATE', size: 10, nullable: false },
      ];
      calendar.keys = [{ type: 'PK', fields: ['KBCALENDAR', 'DTOFF'] }];
      calendar.attributes = { DB: 'CAL', ModuleID: 'calendar_rows' };
      h.document.tables.push(remote, calendar);
      h.document.attributes.CalendarTable = calendar.id;
      h.document.editorSystem!.subDBs = [
        { id: 'READ', attributes: { ID: 'READ' } },
        { id: 'CAL', attributes: { ID: 'CAL' } },
      ];
      h.document.scripts = [
        {
          id: 'calendar-login',
          name: 'calendar-login',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: "if(!session.isOffDate('2026-12-31','01')) throw new Error('Managed calendar was not loaded');",
        },
      ];
      const probe = newFunction('ReadManagedDirectory', remote, 'XF000');
      probe.table = '';
      probe.scripts = [
        {
          id: 'probe',
          name: 'probe',
          event: 'execute',
          phase: '',
          attributes: {},
          text: `
      var q=session.createTableOperator('SELECT LABEL FROM ${remote.id}');
      if(!q.next()) throw new Error('Missing managed row');
      instance.returnMap.put('LABEL',q.getValueOf('LABEL'));
      instance.returnMap.put('CALENDAR',String(session.isOffDate('2026-12-31','01')));
      var attachDenied=false,writeDenied=false,credentialDenied=false;
      try { session.createTableOperator("ATTACH DATABASE ':memory:' AS guest").execute(); } catch(e) { attachDenied=true; }
      try { var w=session.createTableOperator('Update','${remote.id}'); w.setValueOf('LABEL','forbidden'); w.execute(); } catch(e) { writeDenied=String(e).indexOf('サブDB') >= 0; }
      try { session.createTableOperator('SELECT TXPASSWORD FROM ${h.document.attributes.UserTable}').execute(); } catch(e) { credentialDenied=String(e).indexOf('TXPASSWORD') >= 0 && String(e).indexOf('prohibited') >= 0; }
      instance.returnMap.put('ATTACH_DENIED',String(attachDenied)); instance.returnMap.put('WRITE_DENIED',String(writeDenied)); instance.returnMap.put('CREDENTIAL_DENIED',String(credentialDenied));
    `,
        },
      ];
      h.document.functions.push(probe);
      h.document.menus[0]!.functions.push(probe.id);
      h.document.menus[0]!.options!.push({ functionId: probe.id, index: '2' });
      h.store.saveApplication(h.id, 1, h.definition);
      const sourceFile = join(h.root, 'managed-source.sqlite');
      const source = new DatabaseSync(sourceFile);
      source.exec(
        "CREATE TABLE directory_rows(ID INTEGER PRIMARY KEY,LABEL TEXT NOT NULL); INSERT INTO directory_rows VALUES(1,'managed account business'); CREATE TABLE calendar_rows(KBCALENDAR TEXT NOT NULL,DTOFF TEXT NOT NULL,PRIMARY KEY(KBCALENDAR,DTOFF)); INSERT INTO calendar_rows VALUES('01','2026-12-31')",
      );
      source.close();
      const business = h.store.bindSubDb(h.id, 'READ', sourceFile, h.document.id),
        dates = h.store.bindSubDb(h.id, 'CAL', sourceFile, h.document.id);
      h.store.applyApplication(h.id, 2, h.document.id, { confirmDestructive: true });
      const snapshots = [business, dates].map((binding) => join(h.root, h.id, subDbPath(binding)));
      const before = snapshots.map((file) => readFileSync(file));
      const started = await h.request('/' + probe.id + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters: {},
      });
      expect(started.status, await started.clone().text()).toBe(200);
      const state = await started.json();
      expect(state.status).toBe('completed');
      expect(state.result, JSON.stringify(state.logs)).toMatchObject({
        LABEL: 'managed account business',
        CALENDAR: 'true',
        ATTACH_DENIED: 'true',
        WRITE_DENIED: 'true',
        CREDENTIAL_DENIED: 'true',
      });
      expect(snapshots.map((file) => readFileSync(file))).toEqual(before);
    } finally {
      await h.close();
    }
  },
  30000,
);

test.each([false, true])(
  'RV-S12-CP3-1102B-01 an actual requested credential reference remains denied (imported=%s)',
  async (imported) => {
    const h = await fixture(imported, true);
    try {
      const before = h.storageImage();
      const started = await h.request('/' + h.fn.id + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      let denied = started;
      if (started.ok) {
        const state = await started.clone().json();
        if (state.status === 'waiting')
          denied = await h.request('/runs/' + state.id + '/query', 'POST', {
            stepId: state.pending.stepId,
            query: {},
          });
        else expect(state.status).toBe('failed');
      }
      const text = await denied.text();
      expect(text).toMatch(/TXPASSWORD.*prohibited/);
      expect(text).not.toContain('5f4dcc3b');
      expect(h.storageImage()).toEqual(before);
    } finally {
      await h.close();
    }
  },
  30000,
);
