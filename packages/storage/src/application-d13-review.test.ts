import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  executeQuerySchema,
  newFunction,
  type AppPage,
  type ApplicationDefinition,
  type ExecutionState,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { capacityDefinition } from '../../../tools/capacity-workload';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

function setup(
  script: string,
  kind = '',
  type = 'XF100',
  imported = false,
  rows = 101,
  commitCaller = false,
) {
  let definition: ApplicationDefinition = capacityDefinition(
    true,
    kind === 'evaluated' ? 'filtered' : 'scripted',
  );
  const doc = definition.documents[0]!,
    table = doc.tables[0]!,
    fn = doc.functions.find((f) => f.type === type)!;
  fn.attributes.InitialListing = 'T';
  if (commitCaller) {
    const root = newFunction('ROOT', table, 'XF000');
    root.table = '';
    root.scripts = [
      {
        id: 'root',
        name: 'root',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.callFunction('${fn.id}');instance.returnMap.put('TRACE',session.getAttribute('TRACE'));instance.commit();`,
      },
    ];
    doc.functions.push(root);
  }
  if (kind === 'where')
    fn.filters = [
      { source: 'ITEMS.TITLE', caption: 'Title', options: 'EQ,VALUE(included)', visible: true },
    ];
  if (kind.startsWith('order')) fn.attributes.OrderBy = 'ITEMS.AMOUNT';
  table.scripts[0]!.text +=
    "\nvar trace=String(session.getAttribute('TRACE')||'')+ITEMS_ID.value+',';session.setAttribute('TRACE',trace);instance.returnMap.put('TRACE',trace);session.setAttribute('VISITS',String(Number(session.getAttribute('VISITS')||0)+1));\n" +
    script;
  if (kind === 'evaluated')
    table.scripts[0]!.text +=
      '\nITEMS_READ_SCORE.value=Number(ITEMS_ID.value)%2===0?ITEMS_ID.value:0;';
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Mutation import',
      files: [
        {
          name: 'list.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(doc)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  }
  const actual = definition.documents[0]!,
    actualFn = actual.functions.find((f) => f.type === type)!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-d13-rv-'))),
    id = store.create({ name: 'Source safety' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, actual.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3')),
    physical = quoteIdentifier(physicalTable(db, actual.id, 'ITEMS'));
  try {
    transaction(db, () => {
      const insert = db.prepare(`INSERT INTO ${physical} (ID,TITLE,AMOUNT) VALUES (?,?,?)`);
      for (let i = 1; i <= rows; i++) insert.run(i, 'included', String(i) + '.00');
    });
  } finally {
    db.close();
  }
  return {
    store,
    id,
    fn: actualFn,
    physical,
    async start() {
      let s = await store.startExecution(
        id,
        commitCaller ? 'ROOT' : actualFn.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
      if (!page(s)) s = await reply(store, id, s, {});
      return s;
    },
  };
}
function page(s: ExecutionState): AppPage | undefined {
  const d = s.pending?.dialog;
  return d?.kind === 'selection' || d?.kind === 'batch' ? d.page : undefined;
}
function reply(
  store: ProjectStore,
  id: string,
  s: ExecutionState,
  q: { more?: boolean; readAll?: boolean; offset?: number },
) {
  return store.replyExecution(
    id,
    s.id,
    {
      stepId: s.pending!.stepId,
      cancel: false,
      values: {},
      action: s.pending!.dialog.kind === 'batch' ? 'batchQuery' : 'selectionQuery',
      query: executeQuerySchema.parse(q),
    },
    'owner',
  );
}
const ids = (n = 101) => Array.from({ length: n }, (_, i) => i + 1);
const trace = (s: unknown) =>
  String(s ?? '')
    .split(',')
    .filter(Boolean)
    .map(Number);
async function drain(
  f: ReturnType<typeof setup>,
  owner: string,
  all: boolean,
  first?: ExecutionState,
) {
  if (owner !== 'http') {
    let s = first ?? (await f.start());
    while (page(s)?.hasMore) {
      s = await reply(
        f.store,
        f.id,
        s,
        all ? { readAll: true } : { more: true, offset: page(s)!.readCount },
      );
      expect(s.status, s.error).toBe('waiting');
    }
    const p = page(s)!;
    const done = await f.store.replyExecution(
      f.id,
      s.id,
      { stepId: s.pending!.stepId, cancel: true, values: {} },
      'owner',
    );
    expect(done.status, done.error).toBe('completed');
    return { page: p, visited: trace(done.result?.TRACE) };
  }
  const q = { refresh: randomUUID() };
  let p = f.store.applicationList(f.id, f.fn.id, q, 'owner');
  while (p.hasMore)
    p = f.store.applicationList(
      f.id,
      f.fn.id,
      { ...q, ...(all ? { readAll: true } : { more: true, offset: p.readCount }) },
      'owner',
    );
  return {
    page: p,
    visited: trace(f.store.activeApplication(f.id, 'owner').session.attributes.TRACE),
  };
}
const mutations = {
  delete:
    "var op=instance.createTableOperator('DELETE','ITEMS');op.addKeyValue('ID',1);op.execute();",
  insert:
    "var op=instance.createTableOperator('INSERT','ITEMS');op.addValue('ID',-1);op.addValue('TITLE','included');op.addValue('AMOUNT','-1.00');op.execute();",
  insertAfter:
    "var op=instance.createTableOperator('INSERT','ITEMS');op.addValue('ID',200);op.addValue('TITLE','included');op.addValue('AMOUNT','200.00');op.execute();",
  where:
    "var op=instance.createTableOperator('UPDATE','ITEMS');op.addValue('TITLE','excluded');op.addKeyValue('ID',90);op.execute();",
  order:
    "var op=instance.createTableOperator('UPDATE','ITEMS');op.addValue('AMOUNT','-1.00');op.addKeyValue('ID',90);op.execute();",
  orderAfter:
    "var op=instance.createTableOperator('UPDATE','ITEMS');op.addValue('AMOUNT','999.00');op.addKeyValue('ID',25);op.execute();",
};
// Preserve all simple persistent-mutation cases from round 2. They now complete
// the frozen read instead of relying on before/after change detection.
for (const owner of ['native', 'http'])
  for (const kind of Object.keys(mutations) as (keyof typeof mutations)[])
    for (const all of [false, true])
      test(`RV-02 ${owner} ${kind} during ${all ? 'read-all' : 'continuation'} visits the original ordered keys exactly once`, async () => {
        const f = setup(
          `if(Number(ITEMS_ID.value)===75){${mutations[kind]}}`,
          kind,
          'XF100',
          kind === 'order',
        );
        try {
          const result = await drain(f, owner, all);
          expect(result.visited).toEqual(ids());
          expect(result.page).toMatchObject({
            readCount: 101,
            loadedCount: 101,
            missingCount: 0,
            hasMore: false,
          });
          const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
          try {
            expect(Number(db.prepare(`SELECT COUNT(*) AS n FROM ${f.physical}`).get()!.n)).toBe(
              kind === 'delete' ? 100 : kind.startsWith('insert') ? 102 : 101,
            );
          } finally {
            db.close();
          }
        } finally {
          await f.store.closeExecutions();
        }
      });
for (const all of [false, true])
  test(`RV-02 deleting an already-read row at ID 50 does not shift ${all ? 'read-all' : 'later windows'}`, async () => {
    const f = setup(`if(Number(ITEMS_ID.value)===50){${mutations.delete}}`);
    try {
      const result = await drain(f, 'http', all);
      expect(result.visited).toEqual(ids());
      expect(result.page.readCount).toBe(101);
    } finally {
      await f.store.closeExecutions();
    }
  });
for (const kind of ['delete', 'insert', 'where', 'order'] as const)
  test(`RV-02 ${kind} between HTTP windows cannot shift the frozen source`, async () => {
    const f = setup('', kind),
      q = { refresh: randomUUID() };
    try {
      f.store.applicationList(f.id, f.fn.id, q, 'owner');
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
      try {
        if (kind === 'delete') db.exec(`DELETE FROM ${f.physical} WHERE ID=70`);
        if (kind === 'insert')
          db.exec(`INSERT INTO ${f.physical} (ID,TITLE,AMOUNT) VALUES (-1,'included','-1.00')`);
        if (kind === 'where') db.exec(`UPDATE ${f.physical} SET TITLE='excluded' WHERE ID=70`);
        if (kind === 'order') db.exec(`UPDATE ${f.physical} SET AMOUNT='-1.00' WHERE ID=70`);
      } finally {
        db.close();
      }
      const p = f.store.applicationList(f.id, f.fn.id, { ...q, readAll: true }, 'owner');
      expect(trace(f.store.activeApplication(f.id, 'owner').session.attributes.TRACE)).toEqual(
        ids().filter((id) => kind !== 'delete' || id !== 70),
      );
      expect(p).toMatchObject({
        readCount: 101,
        loadedCount: kind === 'delete' ? 100 : 101,
        missingCount: kind === 'delete' ? 1 : 0,
        hasMore: false,
      });
    } finally {
      await f.store.closeExecutions();
    }
  });
const swap =
  "if(Number(ITEMS_ID.value)===1){var d=instance.createTableOperator('DELETE','ITEMS');d.addKeyValue('ID',40);d.execute();}if(Number(ITEMS_ID.value)===50){var i=instance.createTableOperator('INSERT','ITEMS');i.addValue('ID',40);i.addValue('TITLE','reinserted');i.addValue('AMOUNT','40.00');i.execute();}";
for (const owner of ['native', 'batch', 'http'])
  for (const all of [false, true])
    for (const evaluated of [false, true])
      test(`RV-02 undone delete/reinsert ${owner} ${all ? 'read-all' : 'continuation'} ${evaluated ? 'evaluated' : 'plain'} reports the missing slot and never repeats ID 51`, async () => {
        const count = evaluated ? 203 : 101,
          f = setup(
            swap,
            evaluated ? 'evaluated' : '',
            owner === 'batch' ? 'XF110' : 'XF100',
            evaluated,
            count,
            owner === 'batch',
          );
        try {
          const result = await drain(f, owner, all);
          expect(result.visited).toEqual(ids(count).filter((id) => id !== 40));
          expect(new Set(result.visited).size).toBe(result.visited.length);
          expect(result.page).toMatchObject({
            readCount: count,
            loadedCount: evaluated ? 100 : 100,
            missingCount: 1,
            hasMore: false,
          });
          expect(result.visited.filter((id) => id === 51)).toHaveLength(1);
          const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
          try {
            expect(Number(db.prepare(`SELECT COUNT(*) AS n FROM ${f.physical}`).get()!.n)).toBe(
              count,
            );
            expect(db.prepare(`SELECT TITLE FROM ${f.physical} WHERE ID=40`).get()!.TITLE).toBe(
              'reinserted',
            );
          } finally {
            db.close();
          }
        } finally {
          await f.store.closeExecutions();
        }
      });
for (const modify of [false, true])
  test(`RV-05 unrelated log writes ${modify ? 'also modify' : 'do not modify'} a checked earlier row`, async () => {
    const code =
      "if(Number(ITEMS_ID.value)===75){var log=instance.createTableOperator('INSERT','LINES');log.addValue('OWNER',75);log.addValue('SEQ',1);log.addValue('LABEL','read');log.execute();" +
      (modify
        ? "var update=instance.createTableOperator('UPDATE','ITEMS');update.addValue('TITLE','changed');update.addKeyValue('ID',1);update.execute();"
        : '') +
      '}';
    const f = setup(code, '', 'XF110');
    try {
      let s = await f.start();
      const first = page(s)!.records[0]!;
      s = await f.store.replyExecution(
        f.id,
        s.id,
        {
          stepId: s.pending!.stepId,
          cancel: false,
          values: {},
          action: 'batchSelect',
          selectionDelta: { select: true, rows: [{ key: first.key, revision: first.revision }] },
        },
        'owner',
      );
      expect(s.pending!.dialog.kind === 'batch' && s.pending!.dialog.selected).toHaveLength(1);
      s = await reply(f.store, f.id, s, { more: true, offset: 50 });
      expect(s.status, s.error).toBe('waiting');
      const d = s.pending!.dialog;
      if (d.kind !== 'batch') throw Error('No batch');
      expect(d.selected).toHaveLength(modify ? 0 : 1);
      if (!modify) expect(d.selected[0]!.key).toEqual(first.key);
      s = await reply(f.store, f.id, s, { offset: 0 });
      if (modify)
        expect(() =>
          f.store.replyExecution(
            f.id,
            s.id,
            {
              stepId: s.pending!.stepId,
              cancel: false,
              values: {},
              action: 'batchSelect',
              selectionDelta: {
                select: true,
                rows: [{ key: first.key, revision: first.revision }],
              },
            },
            'owner',
          ),
        ).toThrow(/表示|変更|再検索/);
    } finally {
      await f.store.closeExecutions();
    }
  });
