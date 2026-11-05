import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { newField, type BatchDialog, type ExecutionState } from '@xtea/model';
import { floatingFilterFixture } from '../../../tests/fixtures/filter-floating';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { normalizeFieldValue } from './application-record-values';
import { bindQueryValue } from './application-sql';

const types = ['FLOAT', 'REAL', 'DOUBLE', 'DOUBLE PRECISION'];
for (const type of types) {
  test(`R25-RV-01 ${type} virtual conversion stays independent of physical persistence adapters`, () => {
    const field = { ...newField('V', 'Virtual'), type, virtual: true };
    for (const value of [
      '1.25',
      '-1.25',
      '0',
      '-0',
      '+.5',
      '1.25E2',
      '1.0000000000000002',
      '1E308',
    ]) {
      expect(normalizeFieldValue(field, value)).toBe(value);
      expect(bindQueryValue(field, value)).toBe(Number(value));
    }
    // XFUtility:179–210 converts the original transfer text, not JS trim().
    // Java Double parsing rejects Unicode whitespace in the uppercase-E branch
    // (native catch => 0), while digit filtering ignores it without uppercase E.
    for (const space of ['\u00a0', '\u1680', '\u2003', '\u2028', '\u2029', '\u202f', '\ufeff']) {
      expect(bindQueryValue(field, space + '1E2' + space)).toBe(0);
      expect(normalizeFieldValue(field, space + '1E2' + space)).toBe(space + '1E2' + space);
      expect(bindQueryValue(field, space + '-1E2' + space)).toBe(0);
      expect(bindQueryValue(field, space + '1.25' + space)).toBe(1.25);
      expect(bindQueryValue(field, space + '1e2' + space)).toBe(12);
      for (const invalid of ['Infinity', '1E309', 'bad']) {
        expect(() => normalizeFieldValue(field, space + invalid + space)).toThrow(/数値/);
        expect(() => bindQueryValue(field, space + invalid + space)).toThrow(/数値/);
      }
    }
    expect(bindQueryValue(field, '\t 1E2\r\n')).toBe(100);
    // Keep the native case-sensitive E gate shared with the guest setter.
    expect(bindQueryValue(field, '1e2')).toBe(12);
    expect(bindQueryValue(field, '1E2')).toBe(100);
    expect(normalizeFieldValue(field, null)).toBeNull();
    for (const value of [
      'bad',
      'NaN',
      'Infinity',
      '-Infinity',
      '1E309',
      '1.2.3',
      '0x10',
      '',
      '1E3junk',
    ]) {
      expect(() => normalizeFieldValue(field, value)).toThrow(/数値/);
      expect(() => bindQueryValue(field, value)).toThrow(/数値/);
    }
    const physical = { ...field, virtual: false };
    if (['REAL', 'DOUBLE'].includes(type)) {
      // E18 adds SQLite REAL persistence for these documented SQL field types;
      // the existing native virtual conversion must remain unchanged.
      expect(normalizeFieldValue(physical, '1.25')).toBe('1.25');
      expect(bindQueryValue(physical, '1.25')).toBe(1.25);
    } else {
      expect(() => normalizeFieldValue(physical, '1.25')).toThrow('未対応のデータ型');
      expect(() => bindQueryValue(physical, '1.25')).toThrow('未対応のデータ型');
    }
  });

  for (const owner of ['XF100', 'XF110']) {
    test(`R25-RV-01 ${type} ${owner} ordinary/retained numeric compare, OR, ordering, REFLECT readiness and virtual isolation`, async () => {
      const prefix = 'Virtual' + type.replaceAll(' ', '') + owner;
      const f = floatingFilterFixture(prefix, type, owner);
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-filter-float-')));
      const id = store.create({ name: prefix }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      const rows = quote(physicalTable(db, f.document.id, f.table.id));
      const parents = quote(physicalTable(db, f.document.id, f.header.id));
      transaction(db, () => {
        for (const parent of ['A', 'B']) {
          db.prepare('INSERT INTO ' + parents + ' (TENANT,CODE,TITLE) VALUES (?,?,?)').run(
            2026,
            parent.padEnd(8),
            parent === 'A' ? 'Alpha Plan' : 'Other Plan',
          );
          const insert = db.prepare(
            'INSERT INTO ' + rows + ' (YEAR,OWNER,SEQ,LABEL,COST,DAY,STAMP) VALUES (?,?,?,?,?,?,?)',
          );
          for (let seq = 0; seq <= 65; seq++)
            insert.run(
              2026,
              parent.padEnd(8),
              seq,
              'row' + seq,
              '-1.25',
              '2028-02-29',
              '2028-02-29 12:30:00',
            );
        }
      });
      const snapshot = () => ({
        rows: db.prepare('SELECT * FROM ' + rows + ' ORDER BY OWNER,SEQ').all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      });
      const query = (filters: Record<string, string> = {}, offset = 0) => {
        const q = { filters: JSON.stringify(filters) };
        store.applicationList(id, f.list.id, { ...q, readAll: true });
        return store.applicationList(id, f.list.id, { ...q, offset });
      };
      const seqs = (page: ReturnType<typeof query>) => page.records.map((row) => row.key.SEQ);
      const reflected = (page: ReturnType<typeof query>, value: string, trace: string) => {
        expect(page.records.every((row) => row.values[f.table.id + '.INPUT'] === value)).toBe(true);
        expect(page.records.every((row) => row.values[f.table.id + '.TRACE'] === trace)).toBe(true);
      };
      const retained = async (
        state: ExecutionState,
        filters: Record<string, string>,
        offset = 0,
      ) => {
        const q = {
          filters: JSON.stringify(filters),
          offset,
          search: '',
          direction: 'asc' as const,
          ...(offset === 0 ? { readAll: true } : {}),
        };
        if (owner === 'XF110') {
          const next = await store.replyExecution(
            id,
            state.id,
            {
              stepId: state.pending!.stepId,
              cancel: false,
              values: {},
              action: 'batchQuery',
              query: q,
            },
            'owner',
          );
          expect(next.status, next.error).toBe('waiting');
          return { state: next, page: (next.pending!.dialog as BatchDialog).page! };
        }
        return {
          state,
          page: store.queryExecution(id, state.id, state.pending!.stepId, q, 'owner'),
        };
      };
      try {
        const before = snapshot();
        const first = query();
        const tail = query({}, 50);
        expect([first.total, tail.total]).toEqual([65, 65]);
        expect([...seqs(first), ...seqs(tail)]).toEqual(
          Array.from({ length: 65 }, (_, index) => String(65 - index)),
        );
        expect(first.records.every((row) => row.key.OWNER === 'A')).toBe(true);
        reflected(first, '1.25', 'primary:0|refer:1.25|terminal:1.25');
        for (const [index, total] of [
          [0, 28],
          [1, 38],
          [5, 1],
          [7, 64],
          [8, 27],
          [9, 37],
        ]) {
          expect(query({ [index!]: '1.25' }).total).toBe(total);
        }
        expect(seqs(query({ 5: '1.25', 6: '-1.25' }))).toEqual(['38', '28']);
        expect(query({ 0: '1' }).total).toBe(29);
        expect(query({ 0: '1.0000000000000002' }).total).toBe(28);
        for (const index of ['0', '3'])
          for (const invalid of ['bad', 'NaN', 'Infinity', '1E309']) {
            expect(() => query({ [index]: invalid })).toThrow(/数値/);
          }
        // A value just above one stays binary64, not binary32 or rounded text.
        const exact = query({ 3: '1.0000000000000002' });
        reflected(
          exact,
          '1.0000000000000002',
          'primary:0|refer:1.0000000000000002|terminal:1.0000000000000002',
        );
        // R25-RV-02: actual rule guest getters, not a host-side setter imitation.
        // Ordinary reads precede the retained execution's exclusive project lease.
        const numericCases = [
          ['\u00a01E2\u00a0', '0', '33'],
          ['\u20031E2\u2003', '0', '33'],
          ['\ufeff-1E2\ufeff', '0', '33'],
          ['\u00a01.25\u00a0', '1.25', '38'],
          ['\t 1E0\r\n', '1', '37'],
        ].map(([input, value, seq]) => {
          const ordinary = query({ 3: input!, 5: input! });
          expect(ordinary.total, JSON.stringify(input)).toBe(1);
          expect(seqs(ordinary)).toEqual([seq]);
          reflected(ordinary, value!, `primary:0|refer:${value}|terminal:${value}`);
          return { input: input!, value: value!, ordinary };
        });
        let state = await store.startExecution(
          id,
          f.list.id,
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'owner',
        );
        expect(state.status, state.error).toBe('waiting');
        const held = await retained(state, { 3: '2.5' });
        state = held.state;
        reflected(held.page, '2.5', 'primary:0|refer:2.5|terminal:2.5');
        const heldTail = await retained(state, { 3: '2.5' }, 50);
        state = heldTail.state;
        expect([...seqs(held.page), ...seqs(heldTail.page)]).toEqual([
          ...seqs(first),
          ...seqs(tail),
        ]);
        const restored = await retained(state, { 3: '2.5' });
        state = restored.state;
        expect(restored.page.records).toEqual(held.page.records);
        const cleared = await retained(state, { 3: '' });
        state = cleared.state;
        expect(cleared.page.total).toBe(65);
        reflected(cleared.page, '99', 'primary:0|refer:0|terminal:0');
        // Comparison and REFLECT must agree in retained execution as well.
        for (const { input, value, ordinary } of numericCases) {
          const trace = `primary:0|refer:${value}|terminal:${value}`;
          const heldNumeric = await retained(state, { 3: input, 5: input });
          state = heldNumeric.state;
          expect(heldNumeric.page.records).toEqual(ordinary.records);
          expect(heldNumeric.page.total).toBe(1);
          reflected(heldNumeric.page, value, trace);
          // Also exercise the full reflected set and cached page restoration;
          // conversion must not change readiness, fixed/refer scope or totals.
          const firstNumeric = await retained(state, { 3: input });
          state = firstNumeric.state;
          const tailNumeric = await retained(state, { 3: input }, 50);
          state = tailNumeric.state;
          expect([firstNumeric.page.total, tailNumeric.page.total]).toEqual([65, 65]);
          expect([...seqs(firstNumeric.page), ...seqs(tailNumeric.page)]).toEqual([
            ...seqs(first),
            ...seqs(tail),
          ]);
          reflected(firstNumeric.page, value, trace);
          reflected(tailNumeric.page, value, trace);
          const restoredNumeric = await retained(state, { 3: input });
          state = restoredNumeric.state;
          expect(restoredNumeric.page.records).toEqual(firstNumeric.page.records);
        }
        const invalidQuery = {
          filters: '{"3":"1E309"}',
          offset: 0,
          search: '',
          direction: 'asc' as const,
        };
        if (owner === 'XF110') {
          await expect(async () =>
            store.replyExecution(
              id,
              state.id,
              {
                stepId: state.pending!.stepId,
                cancel: false,
                values: {},
                action: 'batchQuery',
                query: invalidQuery,
              },
              'owner',
            ),
          ).rejects.toThrow(/数値/);
        } else {
          expect(() =>
            store.queryExecution(id, state.id, state.pending!.stepId, invalidQuery, 'owner'),
          ).toThrow(/数値/);
        }
        expect(store.executionState(id, state.id, 'owner')).toEqual(state);
        await store.cancelExecution(id, state.id, 'owner');
        expect(snapshot()).toEqual(before);
        // E18 enables the documented REAL/DOUBLE physical types; FLOAT and
        // DOUBLE PRECISION still stop at the shared physical-type boundary.
        const definition = store.application(id).definition;
        definition.documents[0]!.tables.find((table) => table.id === f.table.id)!.fields.find(
          (field) => field.id === 'CALC',
        )!.virtual = false;
        store.saveApplication(id, 1, definition);
        if (['REAL', 'DOUBLE'].includes(type)) {
          store.applyApplication(id, 2, f.document.id);
          expect(store.application(id).activeRevision).toBe(2);
          expect(
            db
              .prepare('PRAGMA table_info(' + rows + ')')
              .all()
              .find((column) => column.name === 'CALC')!.type,
          ).toBe('REAL');
          const after = snapshot();
          expect(after.rows.every((row) => row.CALC === null)).toBe(true);
          expect(after.rows.map(({ CALC: _calc, ...row }) => row)).toEqual(before.rows);
          expect(after.history).toEqual(before.history);
        } else {
          expect(() => store.applyApplication(id, 2, f.document.id)).toThrow('未対応のデータ型');
          expect(store.application(id).activeRevision).toBe(1);
        }
      } finally {
        db.close();
      }
    }, 60000);
  }
}
