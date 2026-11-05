import { expect, test, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import type { ApplicationDefinition } from '@xtea/model';
import { capacityDefinition, capacityRow } from '../../../tools/capacity-workload';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier } from './application-store';
import { openDatabase, transaction } from './sqlite';

function setup(type = 'XF100', imported = false, filtered = false, failAt = 0) {
  let definition: ApplicationDefinition = capacityDefinition(
    true,
    filtered ? 'filtered' : 'scripted',
  );
  const doc = definition.documents[0]!,
    table = doc.tables[0]!;
  const row = table.scripts[0]!;
  row.text += "\nglobalThis.visits=(globalThis.visits||0)+1;session.setAttribute('visits',visits);";
  if (filtered) row.text += '\nITEMS_READ_SCORE.value=ITEMS_ID.value%2===0?ITEMS_ID.value:0;';
  table.scripts.unshift({
    id: 'query',
    name: 'query',
    event: 'BR',
    phase: '',
    attributes: { ReadScope: 'QUERY' },
    text: 'globalThis.visits=0;',
  });
  if (failAt)
    row.text += `\nvar log=instance.createTableOperator('INSERT','LINES');log.addValue('OWNER',ITEMS_ID.value);log.addValue('SEQ',1);log.addValue('LABEL','read');log.execute();if(Number(ITEMS_ID.value)===${failAt})throw new Error('late read');`;
  const target = doc.functions.find((fn) => fn.type === type)!;
  delete target.attributes.InitialReadCount; // omitted means default-all too
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'HTTP pages',
      files: [
        {
          name: 'pages.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(doc)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  }
  const document = definition.documents[0]!,
    fn = document.functions.find((fn) => fn.type === type)!,
    actualTable = document.tables[0]!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-http-list-')));
  const id = store.create({ name: 'HTTP windows' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    transaction(db, () => {
      const insert = db.prepare(
        `INSERT INTO ${quoteIdentifier(physicalTable(db, document.id, actualTable.id))} (ID,TITLE,AMOUNT) VALUES (?,?,?)`,
      );
      for (let i = 0; i < 323; i++) {
        const row = capacityRow(i);
        insert.run(BigInt(row.ID), row.TITLE, row.AMOUNT);
      }
    });
  } finally {
    db.close();
  }
  return {
    store,
    id,
    fn,
    document,
    visits: (client = 'owner') =>
      Number(store.activeApplication(id, client).session.attributes.visits),
  };
}
for (const type of ['XF100', 'XF110'])
  for (const imported of [false, true])
    for (const filtered of [false, true])
      test(`standalone ${type} ${imported ? 'imported' : 'authored'} ${filtered ? 'filtered' : 'scripted'} retains one VM across pages and complete read-all`, async () => {
        const f = setup(type, imported, filtered);
        const query = (q: Parameters<ProjectStore['applicationList']>[2] = {}) =>
          f.store.applicationList(f.id, f.fn.id, { refresh: 'search', ...q }, 'owner');
        try {
          const first = query();
          expect(first).toMatchObject({
            loadedCount: 50,
            readCount: filtered ? 100 : 50,
            pagedRead: true,
            hasMore: true,
          });
          expect(query()).toEqual(first);
          expect(f.visits()).toBe(filtered ? 100 : 50);
          const next = query({ more: true, offset: first.readCount });
          expect(next.loadedCount).toBe(100);
          expect(next.offset).toBe(50);
          expect(query({ more: true, offset: first.readCount })).toEqual(next);
          expect(query({ offset: 0 }).records).toEqual(first.records);
          const all = query({ readAll: true });
          expect(all).toMatchObject({
            loadedCount: filtered ? 161 : 323,
            total: filtered ? 161 : 323,
            readCount: 323,
            hasMore: false,
            offset: 0,
          });
          expect(all.records).toHaveLength(50);
          expect(f.visits()).toBe(323);
          query({ offset: 50 });
          query({ readAll: true });
          expect(f.visits()).toBe(323);
          query({ refresh: 'new search' });
          expect(f.visits()).toBe(filtered ? 100 : 50);
          expect(() => query()).toThrow('保持期間'); // an old nonce cannot resurrect retired effects
        } finally {
          await f.store.closeExecutions();
        }
      });

test('nonce-free HTTP paging is retained; clients/session reset isolate globals and disposal', async () => {
  const f = setup();
  try {
    const first = f.store.applicationList(f.id, f.fn.id, {}, 'one');
    f.store.applicationList(f.id, f.fn.id, { more: true, offset: first.readCount }, 'one');
    expect(f.visits('one')).toBe(100);
    f.store.applicationList(f.id, f.fn.id, {}, 'two');
    expect(f.visits('two')).toBe(50);
    expect(f.visits('one')).toBe(100);
    f.store.endApplicationSession(f.id, 'one');
    expect(() =>
      f.store.applicationList(f.id, f.fn.id, { more: true, offset: 100 }, 'one'),
    ).toThrow('保持期間');
    f.store.applicationList(f.id, f.fn.id, {}, 'one');
    expect(f.visits('one')).toBe(50);
  } finally {
    await f.store.closeExecutions();
  }
});

test('expired standalone windows fail closed rather than replaying earlier side effects', async () => {
  const f = setup();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    f.store.applicationList(f.id, f.fn.id, { refresh: 'old' }, 'owner');
    vi.advanceTimersByTime(300001);
    expect(() => f.store.applicationList(f.id, f.fn.id, { refresh: 'old' }, 'owner')).toThrow(
      '保持期間',
    );
    f.store.applicationList(f.id, f.fn.id, { refresh: 'new' }, 'owner');
    expect(f.visits()).toBe(50);
  } finally {
    await f.store.closeExecutions();
    vi.useRealTimers();
  }
});

test('a failed later window rolls back its writes, preserves the prior window and retires the non-rewindable VM', async () => {
  const f = setup('XF100', false, false, 60);
  try {
    const query = { refresh: 'failure' };
    f.store.applicationList(f.id, f.fn.id, query, 'owner');
    expect(() =>
      f.store.applicationList(f.id, f.fn.id, { ...query, more: true, offset: 50 }, 'owner'),
    ).toThrow('late read');
    expect(f.visits()).toBe(50);
    expect(() => f.store.applicationList(f.id, f.fn.id, query, 'owner')).toThrow('保持期間');
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    try {
      expect(
        Number(
          db
            .prepare(
              'SELECT COUNT(*) AS n FROM ' +
                quoteIdentifier(physicalTable(db, f.document.id, 'LINES')),
            )
            .get()!.n,
        ),
      ).toBe(50);
    } finally {
      db.close();
    }
  } finally {
    await f.store.closeExecutions();
  }
});
