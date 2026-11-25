import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newField, newTable, type AggregateWrite } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore, StorageError } from '@xtea/storage';
import { bindSession, newRuntimeSession } from '../../packages/storage/src/application-session';
import { openDatabase } from '../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import { ApplicationTransactionCoordinator } from '../../packages/storage/src/application-transaction-coordinator';
import { executeTableOperator } from '../../packages/storage/src/application-table-operator';
import { testApplicationWorkspacePort } from './application-workspace-test-port';
import { headerDetailFixture } from './header-detail';

export function syncAggregateFixture(
  imported = false,
  mode?: 'counter' | 'alternate' | 'evidence' | 'removal' | 'removal-data',
  sharedStore?: ProjectStore,
) {
  let definition = headerDetailFixture('DIRECT');
  const source = definition.documents[0]!;
  const [header, detail] = source.tables;
  if (mode === 'alternate') {
    const aggregate = source.functions.find(({ type }) => type === 'XF310')!;
    aggregate.headerKeys = ['TITLE'];
    aggregate.details[0]!.headerFields = ['TENANT', 'CODE'];
  }
  const marks = newTable('ACTION_MARK', 'Action markers');
  marks.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 6, nullable: false }];
  marks.keys = [{ type: 'PK', fields: ['ID'] }];
  source.tables.push(marks);
  if (mode === 'evidence') marks.fields.push(newField('NOTE', 'Note'));
  const insert = (id: number) =>
    `instance.createTableOperator('INSERT INTO ACTION_MARK (ID) VALUES (${id})').execute();`;
  const code = "instance.getReturnMap().put('RETURN_CODE','99');";
  header!.scripts = [
    {
      id: 'before',
      name: 'before',
      event: 'BU',
      phase: 'AS()',
      attributes: {},
      text:
        `
      if(DIRECT_PROJECT_TITLE.value==='before') return;
      ${mode === 'evidence' ? `if(!instance.createTableOperator("SELECT ID FROM ACTION_MARK WHERE ID=2 AND NOTE='pending'").next()) throw Error('missing pending update');` : ''}
      ${mode === 'evidence' ? 'instance.createTableOperator("UPDATE ACTION_MARK SET NOTE=\'checked\' WHERE ID=3").execute();' : insert(3)}
      instance.getReturnMap().put('BEFORE','ran');
      if(DIRECT_PROJECT_TITLE.value==='map-only') { ${code} }
      if(DIRECT_PROJECT_TITLE.value==='replay') DIRECT_PROJECT_TITLE.value='calculated by CHECK';
      if(DIRECT_PROJECT_TITLE.value==='close') instance.cancelWithMessage('');
      if(DIRECT_PROJECT_TITLE.value==='invalid') DIRECT_PROJECT_TITLE.setError('ordinary validation');
    `.replace(
          "if(DIRECT_PROJECT_TITLE.value==='before') return;",
          "if(DIRECT_PROJECT_TITLE.value!=='before') {",
        ) + '}',
    },
    {
      id: 'after',
      name: 'after',
      event: 'AU',
      phase: '',
      attributes: {},
      text: `
      ${insert(4)}
      instance.getReturnMap().put('AFTER','ran');
      if(DIRECT_PROJECT_TITLE.value==='throw') throw Error('after update fault');
      if(DIRECT_PROJECT_TITLE.value==='close') instance.cancelWithMessage('');
    `,
    },
  ];
  const removalData = mode === 'removal-data';
  if (mode === 'removal' || removalData) {
    if (removalData) marks.fields.push(newField('NOTE', 'Note'));
    detail!.scripts.push({
      id: 'remove-before',
      name: 'remove-before',
      event: 'BD',
      phase: 'BR()',
      attributes: {},
      text: `
      var seq = Number(DIRECT_TASK_SEQ.value);
      instance.createTableOperator('INSERT INTO ACTION_MARK (ID) VALUES ('+(10+seq)+')').execute();
      ${removalData ? `if(seq===1) instance.createTableOperator("UPDATE ACTION_MARK SET NOTE='BD update' WHERE ID=1").execute();` : ''}
      instance.getReturnMap().put('BD'+seq, 'ran');
    `,
    });
    header!.scripts = [
      {
        id: 'remove-summary',
        name: 'remove-summary',
        event: 'BD',
        phase: 'AS()',
        attributes: {},
        text: `
        if (Number(DIRECT_TASK_SEQ.value)===2 && DIRECT_PROJECT_TITLE.value==='fatal') throw Error('second removal fault');
      `,
      },
      {
        id: 'check-summary',
        name: 'check-summary',
        event: 'BU',
        phase: 'AS()',
        attributes: {},
        text: `
        if (DIRECT_PROJECT_TITLE.value!=='before') {
          var n = Number(instance.getVariant('checks') || 0)+1;
          instance.setVariant('checks',n);
          instance.createTableOperator('INSERT INTO ACTION_MARK (ID) VALUES ('+(20+n)+')').execute();
          ${removalData ? `if(n===1) instance.createTableOperator('DELETE FROM ACTION_MARK WHERE ID=2').execute();` : ''}
          instance.getReturnMap().put('CHECKS',n);
        }
      `,
      },
    ];
  }
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Direct aggregate',
      files: [
        {
          name: 'direct.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(source)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
    );
  }
  const document = definition.documents[0]!;
  const fn = document.functions.find(({ type }) => type === 'XF310')!;
  const root = sharedStore?.root ?? mkdtempSync(join(tmpdir(), 'xtea-sync-aggregate-'));
  const store = sharedStore ?? new ProjectStore(root);
  const project = store.create({ name: 'Direct owner aggregate' }).id;
  store.saveApplication(project, 0, definition);
  store.applyApplication(project, 1, document.id);
  const key = { TENANT: '2026', CODE: 'A' };
  store.writeApplicationRecord(project, 'DIRECT_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { ...key, TITLE: 'before' },
  });
  store.writeApplicationRecord(project, 'DIRECT_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' },
  });
  if (mode === 'counter' || mode === 'removal' || removalData)
    store.writeApplicationRecord(project, 'DIRECT_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '2', LABEL: 'later' },
    });
  const filename = join(root, project, 'data.sqlite3');
  const db = openDatabase(filename);
  const observer = new DatabaseSync(filename, { readOnly: true });
  const table = (id: string) => quote(physicalTable(db, document.id, id));
  const read = (view: DatabaseSync) => ({
    marks: view
      .prepare(
        `SELECT ${mode === 'evidence' || removalData ? '*' : 'ID'} FROM ${table(marks.id)} ORDER BY ID`,
      )
      .all(),
    header: view.prepare(`SELECT * FROM ${table(header!.id)}`).all(),
    detail: view.prepare(`SELECT * FROM ${table(detail!.id)}`).all(),
    audit: view
      .prepare('SELECT operation, before_json, after_json FROM xtea_app_history ORDER BY rowid')
      .all(),
    versions: view
      .prepare(
        'SELECT table_id, record_key, token FROM xtea_app_versions ORDER BY table_id,record_key',
      )
      .all(),
  });
  db.exec(`INSERT INTO ${table(marks.id)} (ID) VALUES (1)`);
  if (removalData)
    db.exec(`INSERT INTO ${table(marks.id)} (ID,NOTE) VALUES (2,'before');
    UPDATE ${table(marks.id)} SET NOTE='before' WHERE ID=1;`);
  if (mode === 'evidence')
    db.exec(`INSERT INTO ${table(marks.id)} (ID,NOTE) VALUES (2,'before'),(3,'before')`);
  if (mode === 'counter')
    db.exec(`UPDATE ${table(detail!.id)} SET UPDCOUNTER=2147483647 WHERE SEQ=2`);
  const session = newRuntimeSession(db, document, 1);
  bindSession(db, session, document);
  const identity = {
    sessionId: session.id,
    projectId: project,
    definitionId: document.id,
    definitionRevision: 1,
  };
  const workspace = testApplicationWorkspacePort(db, identity);
  let beforeRewind: ReturnType<typeof read> | undefined;
  const coordinator = new ApplicationTransactionCoordinator(
    {
      ...workspace.port,
      rewind: (use) => {
        beforeRewind = read(db);
        return workspace.port.rewind(use);
      },
    },
    identity,
  );
  const operatorUpdate = (view: DatabaseSync, sqlText: string) =>
    executeTableOperator(
      view,
      document,
      {
        operation: 'update',
        sqlConstructor: true,
        sqlText,
        table: '',
        keys: [],
        fields: '',
        order: '',
        distinct: false,
      },
      fn.id,
    );
  if (mode === 'evidence') operatorUpdate(db, "UPDATE ACTION_MARK SET NOTE='pending' WHERE ID=2");
  else if (!removalData) db.prepare(`INSERT INTO ${table(marks.id)} (ID) VALUES (2)`).run();
  const authority = { allowed: true, approval: true };
  let registered:
    | Extract<
        ReturnType<ProjectStore['openApplicationAggregateOnOwner']>,
        { kind: 'read' }
      >['value']
    | undefined;
  const launch = mode === 'alternate' ? { TITLE: 'before' } : key;
  const open = (entered: Record<string, string> = launch) => {
    const result = store.openApplicationAggregateOnOwner(
      project,
      {
        coordinator,
        authorizeApproval: (functionId) => {
          if (!authority.approval || functionId !== fn.id)
            throw new StorageError('approval not authorized', 401);
        },
        authorize: (functionId) => {
          if (!authority.allowed || functionId !== fn.id)
            throw new StorageError('owner authorization revoked', 401);
        },
      },
      fn.id,
      entered,
    );
    if (result.kind !== 'read') throw Error('Expected loaded owner: ' + result.kind);
    registered = result.value;
    return registered;
  };
  return {
    key,
    launch,
    // Model a separate writer on the single-pager fixture only when the
    // current epoch is clean (after checkpoint/rebase).
    expireRow() {
      db.exec('ROLLBACK');
      try {
        using writer = openDatabase(filename);
        writer.exec('BEGIN IMMEDIATE');
        operatorUpdate(writer, "UPDATE DIRECT_TASK SET LABEL='changed independently' WHERE SEQ=1");
        writer.exec('COMMIT');
      } finally {
        db.exec('BEGIN IMMEDIATE');
      }
    },
    releaseForPublic() {
      registered?.dispose();
      if (db.isTransaction) db.exec('ROLLBACK');
    },
    definition,
    document,
    fn,
    project,
    store,
    workspace,
    authority,
    open,
    durable: () => read(observer),
    pending: () => read(db),
    rewound: () => beforeRewind,
    rejectHeaderWrite: () =>
      db.exec(
        `CREATE TEMP TRIGGER reject_generated BEFORE UPDATE ON ${table(header!.id)} BEGIN SELECT RAISE(IGNORE); END;`,
      ),
    draft(owner: ReturnType<typeof open>, title: string): AggregateWrite {
      const { header, revision, definitionRevision, offerRevision, rows } = owner.offer();
      return {
        key: header.key,
        revision,
        definitionRevision,
        offerRevision,
        header: { TITLE: title },
        rows: rows.map(({ key, revision }) => ({
          key,
          revision,
          operation: 'update',
          values: { LABEL: 'edited' },
        })),
      };
    },
    async dispose() {
      try {
        registered?.dispose();
        if (!sharedStore) await store.closeExecutions();
      } finally {
        observer.close();
        db.close();
        if (!sharedStore) rmSync(root, { recursive: true, force: true });
      }
    },
  };
}
