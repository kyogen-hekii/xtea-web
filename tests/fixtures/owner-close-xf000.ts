import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { newFunction, type ModelScript, type ScriptParameters } from '@xtea/model';
import { BorrowedXf000Execution } from '../../packages/storage/src/application-execution';
import { ProjectStore } from '../../packages/storage/src/index';
import { bindSession, newRuntimeSession } from '../../packages/storage/src/application-session';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { classifyTableOperatorConstruction } from '../../packages/storage/src/application-table-operator';
import { ApplicationTransactionCoordinator } from '../../packages/storage/src/application-transaction-coordinator';
import { RuleExecution } from '../../packages/storage/src/application-rule-execution';
import { OwnerClose } from '../../packages/storage/src/application-owner-close';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { executionFixture } from './execution';
import { testApplicationWorkspacePort } from './application-workspace-test-port';

export const borrowedXf000Routes = ['authored', 'imported'] as const;
const xmlText = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('\n', '#EOL#');
const script = (text: string): ModelScript => ({
  id: 'Execute',
  name: 'Execute',
  event: 'execute',
  phase: '',
  attributes: {},
  text,
});
const prefix = 'BORROWED';
export const borrowedIds = {
  root: prefix + '_Start',
  child: prefix + '_Child',
  table: prefix + '_Rows',
};
export const updateBorrowed = (id: number, note: string) =>
  `{ const op=instance.createTableOperator('Update','${borrowedIds.table}'); op.addKeyValue('ID',${id}); op.setValueOf('NOTE',${JSON.stringify(note)}); if(op.execute()!==1) throw Error('update count'); }`;
export const deleteBorrowed = (id: number) =>
  `{ const op=instance.createTableOperator('Delete','${borrowedIds.table}'); op.addKeyValue('ID',${id}); if(op.execute()!==1) throw Error('delete count'); }`;
export const insertBorrowed = (id: number, note: string) =>
  `{ const op=instance.createTableOperator('Insert','${borrowedIds.table}'); op.setValueOf('ID',${id}); op.setValueOf('COUNT',${id}); op.setValueOf('NOTE',${JSON.stringify(note)}); if(op.execute()!==1) throw Error('insert count'); }`;
export const borrowedRead = `function note(id) {
  const op=instance.createTableOperator('Select','${borrowedIds.table}');op.addKeyValue('ID',id);
  return op.next()?op.getValueOf('NOTE'):'missing';
}`;

export function borrowedXf000Fixture(
  route: (typeof borrowedXf000Routes)[number],
  root: string,
  child = '',
  shared = '',
  childKind: 'XF000' | 'XF100' | 'XF110' = 'XF000',
  timer?: {
    root?: string;
    child?: string;
    clock: NonNullable<ConstructorParameters<typeof BorrowedXf000Execution>[0]['consoleClock']>;
  },
  tableScripts: readonly ModelScript[] = [],
  recordOptions?: {
    afterInsert?: boolean;
    keyPrompt?: boolean;
    list?: boolean;
    continueAdd?: boolean;
    saveDisabled?: boolean;
  },
) {
  const authored = executionFixture(prefix);
  const { table } = borrowedIds;
  authored.root.scripts = [script(root)];
  authored.child.scripts = [script(child)];
  authored.table.scripts = [...tableScripts];
  const edit = authored.document.functions.find((fn) => fn.id === prefix + '_Edit')!;
  if (recordOptions?.afterInsert) edit.attributes.FunctionAfterInsert = borrowedIds.child;
  if (recordOptions?.continueAdd) edit.attributes.ContinueAdd = 'T';
  if (recordOptions?.saveDisabled)
    edit.buttons = [{ action: 'EDIT', caption: 'Save', position: 0, number: '1' }];
  const keyPrompt = `PROMPT_CALL(${borrowedIds.child}),PROMPT_CALL_TO_PUT(${table}.COUNT),PROMPT_CALL_TO_PUT_TO(PUT_COUNT),PROMPT_CALL_TO_GET(PICK),PROMPT_CALL_TO_GET_TO(${table}.ID)`;
  if (recordOptions?.list) {
    authored.table.references.push({
      id: 'lookup',
      alias: 'lookup',
      target: table,
      fields: ['COUNT'],
      targetFields: ['ID'],
      displayFields: ['NOTE'],
      enforce: false,
      attributes: { Optional: 'T' },
    });
    edit.fields.push({
      source: 'lookup.NOTE',
      caption: 'Name',
      options: 'PROMPT_LIST',
      visible: true,
    });
  }
  if (recordOptions?.keyPrompt)
    edit.fields.find(({ source }) => source === table + '.ID')!.options = keyPrompt;
  if (timer?.root) authored.root.attributes.TimerOption = timer.root;
  if (timer?.child) authored.child.attributes.TimerOption = timer.child;
  const timerXml = (option?: string) => (option ? ` TimerOption="${xmlText(option)}"` : '');
  if (childKind !== 'XF000') {
    const fn = newFunction(borrowedIds.child, authored.table, childKind);
    fn.scripts = [{ ...script(child), event: 'BR', phase: 'BR()' }];
    authored.document.functions[authored.document.functions.indexOf(authored.child)] = fn;
  }
  if (shared)
    authored.document.scripts = [
      { ...script(shared), name: 'ScriptFunctions', event: 'ScriptFunctions' },
    ];
  const xml = `<System Name="Borrowed XF000" ID="${prefix}"${shared ? ` ScriptFunctions="${xmlText(shared)}"` : ''}>
    <Table ID="${table}" Name="Rows"><Field ID="ID" Type="INTEGER" Size="8" Nullable="F"/><Field ID="COUNT" Type="INTEGER" Size="8"/><Field ID="NOTE" Type="VARCHAR" Size="100"/><Key Type="PK" Fields="ID"/>${recordOptions?.list ? `<Refer ToTable="${table}" TableAlias="lookup" WithKeyFields="${table}.COUNT" ToKeyFields="ID" Fields="NOTE" Optional="T"/>` : ''}${tableScripts.map((rule) => `<Script Name="${xmlText(rule.name)}" EventP="${xmlText(rule.event)}" EventR="${xmlText(rule.phase)}" Text="${xmlText(rule.text)}"/>`).join('')}</Table>
    <Function ID="${borrowedIds.root}" Name="${borrowedIds.root}" Type="XF000"${timerXml(timer?.root)} Script="${xmlText(root)}"/>
    ${
      childKind === 'XF000'
        ? `<Function ID="${borrowedIds.child}" Name="${borrowedIds.child}" Type="XF000"${timerXml(timer?.child)} Script="${xmlText(child)}"/>`
        : `<Function ID="${borrowedIds.child}" Name="${borrowedIds.child}" Type="${childKind}" PrimaryTable="${table}"><Column DataSource="${table}.ID"/><Script Name="Return" EventP="BR" EventR="BR()" Text="${xmlText(child)}"/></Function>`
    }
    <Function ID="${prefix}_Edit" Name="Edit" Type="XF200" PrimaryTable="${table}"${recordOptions?.afterInsert ? ` FunctionAfterInsert="${borrowedIds.child}"` : ''}${recordOptions?.continueAdd ? ` ContinueAdd="T"` : ''}><Field DataSource="${table}.ID"${recordOptions?.keyPrompt ? ` FieldOptions="${keyPrompt}"` : ''}/><Field DataSource="${table}.COUNT"/><Field DataSource="${table}.NOTE"/>${recordOptions?.list ? '<Field DataSource="lookup.NOTE" FieldOptions="PROMPT_LIST"/>' : ''}${recordOptions?.saveDisabled ? '<Button Action="EDIT" Number="1" Position="0" Caption="Save"/>' : ''}</Function>
  </System>`;
  const definition = (() => {
    if (route === 'authored') return authored.definition;
    const { bundle, sources } = importLegacyFiles({
      name: prefix,
      files: [{ name: 'borrowed.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    return applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
  })();
  const document = definition.documents[0]!;
  const dir = mkdtempSync(join(tmpdir(), 'xtea-xf000-borrowed-'));
  const store = new ProjectStore(dir);
  const id = store.create({ name: 'Borrowed XF000' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  for (const key of [1, 2])
    store.writeApplicationRecord(id, prefix + '_Edit', 'create', {
      definitionRevision: 1,
      values: { ID: String(key), COUNT: String(key), NOTE: 'seed ' + key },
    });
  const path = join(dir, id, 'data.sqlite3');
  const db = openDatabase(path);
  const observer = new DatabaseSync(path, { readOnly: true });
  const session = newRuntimeSession(db, document, 1);
  bindSession(db, session, document);
  const identity = {
    sessionId: session.id,
    projectId: id,
    definitionId: document.id,
    definitionRevision: 1,
  };
  const physical = quoteIdentifier(physicalTable(db, document.id, table));
  const snapshot = (view: DatabaseSync) => ({
    rows: view.prepare(`SELECT ID, NOTE FROM ${physical} ORDER BY ID`).all() as {
      ID: number;
      NOTE: string;
    }[],
    audit: view.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
    versions: view.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
  });
  const committed = () => snapshot(observer);
  // Observation by the fixture only; guest SQL always uses the coordinator's current view.
  const pending = () => snapshot(db);
  const seed = committed();
  const workspace = testApplicationWorkspacePort(db, identity);
  const images: {
    kind: 'commit' | 'rewind' | 'returnBorrow';
    before: ReturnType<typeof snapshot>;
    after: ReturnType<typeof snapshot>;
    durable: ReturnType<typeof snapshot>;
  }[] = [];
  const port = workspace.port;
  const observe = <K extends 'commit' | 'rewind' | 'returnBorrow'>(
    kind: K,
    run: () => ReturnType<(typeof port)[K]>,
  ) => {
    const before = pending();
    const outcome = run();
    images.push({ kind, before, after: pending(), durable: committed() });
    return outcome;
  };
  const tx = new ApplicationTransactionCoordinator(
    {
      ...port,
      commit: (use) => observe('commit', () => port.commit(use)),
      rewind: (use) => observe('rewind', () => port.rewind(use)),
      returnBorrow: (use) => observe('returnBorrow', () => port.returnBorrow(use)),
    },
    identity,
  );
  const run = (
    authorize: ConstructorParameters<typeof BorrowedXf000Execution>[0]['authorize'] = () => {},
    functionId = borrowedIds.root,
    parameters: ScriptParameters = {},
  ) =>
    new BorrowedXf000Execution(
      {
        document,
        coordinator: tx,
        classifyOperator: classifyTableOperatorConstruction,
        authorize,
        consoleClock: timer?.clock,
        childAdapters:
          childKind !== 'XF000'
            ? {
                // Exercise the owner return wire using real guest Map identity.
                // The list reader, action checkpoints and presentation are not ported here.
                [childKind]: (fn, _frame, parameters, transfer) => {
                  const rules = new RuleExecution(
                    db,
                    document,
                    fn.id,
                    parameters,
                    transfer,
                    undefined,
                    {
                      main: new OwnerClose(childKind, () => {
                        throw Error('Unexpected test child close signal');
                      }),
                    },
                  );
                  try {
                    rules.run(fn.scripts, 'test selection return');
                    const result = rules.snapshotMaps();
                    return { ...result, normalErrorReturn: result.returnMap.RETURN_CODE === '99' };
                  } finally {
                    rules.close();
                  }
                },
              }
            : undefined,
      },
      functionId,
      parameters,
    );
  const close = async () => {
    observer.close();
    db.close();
    await store.closeExecutions();
    rmSync(dir, { recursive: true, force: true });
  };
  return {
    run,
    close,
    seed,
    pending,
    committed,
    workspace,
    images,
    db,
    tx,
    session,
    store,
    id,
    document,
  };
}

type BorrowedSnapshot = ReturnType<ReturnType<typeof borrowedXf000Fixture>['pending']>;

export function borrowedVersionTokens(snapshot: BorrowedSnapshot) {
  return Object.fromEntries(
    snapshot.versions.map(({ record_key, token }) => [String(record_key), token]),
  );
}

export function borrowedAuditDelta(before: BorrowedSnapshot, after: BorrowedSnapshot) {
  return after.audit
    .slice(before.audit.length)
    .map(({ function_id, operation, before_json, after_json }) => ({
      function_id,
      operation,
      before: JSON.parse(String(before_json)),
      after: JSON.parse(String(after_json)),
    }));
}

export function borrowedAuditEntry(
  kind: 'insert' | 'update' | 'delete',
  id: number,
  before: string | null,
  after: string | null,
  functionId = borrowedIds.root,
) {
  const image = (note: string | null) => ({
    table: borrowedIds.table,
    rows: note === null ? [] : [{ ID: String(id), COUNT: String(id), NOTE: note, UPDCOUNTER: '0' }],
  });
  return {
    function_id: functionId,
    operation: 'operator-' + kind,
    before: image(before),
    after: image(after),
  };
}
