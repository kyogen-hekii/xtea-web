import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { newFunction, type ModelScript } from '@xtea/model';
import { ProjectStore, StorageError } from '@xtea/storage';
import { bindSession, newRuntimeSession } from '../../packages/storage/src/application-session';
import { ApplicationTransactionCoordinator } from '../../packages/storage/src/application-transaction-coordinator';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { executionFixture } from './execution';
import { testApplicationWorkspacePort } from './application-workspace-test-port';

export function syncRecordFixture(
  store: ProjectStore,
  imported: boolean,
  mode: 'normal' | 'close' | 'explicit' | 'prefix' | 'fault' = 'normal',
) {
  const f = executionFixture('DirectRecord');
  const list = f.document.functions.find(({ type }) => type === 'XF100')!;
  const fn = f.document.functions.find(({ type }) => type === 'XF200')!;
  const marks = { ...structuredClone(f.table), id: 'DirectMarkers' };
  f.document.tables.push(marks);
  const seed = newFunction('MarkSeed', marks, 'XF200');
  f.document.functions.push(seed);
  f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [fn.id, list.id] }];
  f.document.functions = [fn, list, seed];
  const marker = (id: number) =>
    `{ const op=instance.createTableOperator('Insert','DirectMarkers'); op.setValueOf('ID',${id});op.setValueOf('COUNT',0);op.execute(); }`;
  const rule = (event: string, phase: string, text: string): ModelScript => ({
    id: event,
    name: event,
    event,
    phase,
    attributes: {},
    text,
  });
  const after = (event: string) => `
    if (Number(DirectRecord_Rows_ID.value)!==1 || ${event === 'AC' ? "DirectRecord_Rows_NOTE.value !== 'seed'" : 'true'}) {
      session.setAttribute('${event}', String(Number(session.getAttribute('${event}') || 0)+1));
      ${mode === 'explicit' || mode === 'prefix' ? 'instance.commit();' : ''}
      ${mode === 'normal' || mode === 'fault' ? '' : "if(instance.createTableOperator('Select','MissingTable')!==null) throw Error('expected null');"}
      ${mode === 'explicit' ? `${marker(3)} instance.commit();` : ''}
      ${marker(4)}
      ${mode === 'fault' ? "throw Error('after fault');" : ''}
      ${event === 'AU' && mode === 'normal' ? `{ const op=instance.createTableOperator('Update','DirectRecord_Rows'); op.addKeyValue('ID',1); op.setValueOf('NOTE','after rule'); op.execute(); }` : ''}
    }`;
  f.table.scripts = ['C', 'U', 'D'].flatMap((suffix) => [
    rule(
      'B' + suffix,
      'AR()',
      `if (DirectRecord_Rows_NOTE.value !== 'seed' || '${suffix}' !== 'C') {
      session.setAttribute('B${suffix}', String(Number(session.getAttribute('B${suffix}') || 0)+1));
      ${marker(2)}
    }`,
    ),
    rule('A' + suffix, '', after('A' + suffix)),
  ]);
  const definition = imported
    ? (() => {
        const { bundle, sources } = importLegacyFiles({
          name: 'direct.xeaf',
          files: [
            {
              name: 'direct.xeaf',
              base64: Buffer.from(
                exportRuntimeFunctionsXml(f.document).replace(
                  '</System>',
                  `<Menu ID="MAIN" Name="Main"><Option FunctionID="${fn.id}" Index="1"/><Option FunctionID="${list.id}" Index="2"/></Menu></System>`,
                ),
              ).toString('base64'),
            },
          ],
        });
        return applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
        );
      })()
    : f.definition;
  const document = definition.documents[0]!;
  const project = store.create({ name: 'Direct record owner' }).id;
  store.saveApplication(project, 0, definition);
  store.applyApplication(project, 1, document.id);
  const existing = store.writeApplicationRecord(project, fn.id, 'create', {
    definitionRevision: 1,
    values: { ID: '1', COUNT: '1', NOTE: 'seed' },
  })!;
  const filename = join(store.root, project, 'data.sqlite3');
  const db = openDatabase(filename);
  const observer = new DatabaseSync(filename, { readOnly: true });
  const session = newRuntimeSession(db, document, 1);
  bindSession(db, session, document);
  const identity = {
    sessionId: session.id,
    projectId: project,
    definitionId: document.id,
    definitionRevision: 1,
  };
  const records = quoteIdentifier(physicalTable(db, document.id, f.table.id));
  const side = quoteIdentifier(physicalTable(db, document.id, marks.id));
  const snapshot = (view: DatabaseSync) => ({
    rows: view.prepare(`SELECT ID, NOTE FROM ${records} ORDER BY ID`).all(),
    marks: view.prepare(`SELECT ID FROM ${side} ORDER BY ID`).all(),
    audit: view
      .prepare('SELECT operation, before_json, after_json FROM xtea_app_history ORDER BY rowid')
      .all(),
    versions: view
      .prepare(
        'SELECT table_id, record_key, token FROM xtea_app_versions ORDER BY table_id, record_key',
      )
      .all(),
  });
  const workspace = testApplicationWorkspacePort(db, identity);
  let retry = false;
  const owner = store.openApplicationRecordOnOwner(
    project,
    {
      coordinator: new ApplicationTransactionCoordinator(workspace.port, identity),
      authorize: () => {},
      authorizeRetry: () => {
        if (!retry) throw new StorageError('Retry denied.', 409);
      },
    },
    fn.id,
  );
  return {
    project,
    document,
    fn: fn.id,
    list: list.id,
    existing,
    workspace,
    session,
    owner,
    permitRetry: () => {
      retry = true;
    },
    pending: () => snapshot(db),
    durable: () => snapshot(observer),
    close: () => {
      observer.close();
      db.close();
    },
  };
}
