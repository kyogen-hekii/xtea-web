import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { recordControlReviewFixture } from '../../../tests/fixtures/r14-control-review';
import { openDatabase } from '../../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../../packages/storage/src/application-store';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

for (const prefix of ['HttpVirtual', 'OtherVirtual'])
  test(`RV-07 ${prefix}: HTTP virtual required/CHAR-size validation retries without changing rows, versions or audit`, async () => {
    const f = recordControlReviewFixture(prefix);
    f.table.scripts = []; // No rule complements or validates the virtual input.
    const helper = f.table.fields.find((field) => field.id === 'VINPUT')!;
    helper.nullable = false;
    helper.size = 4;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-virtual-http-')));
    const id = store.create({ name: prefix }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    for (const [code, label, order] of [
      ['A', '受付', '1'],
      ['B', '完了', '2'],
    ])
      store.writeApplicationRecord(id, f.codeEdit.id, 'create', {
        definitionRevision: 1,
        values: { IDUSERKUBUN: 'STATUS', KBUSERKUBUN: code!, TXUSERKUBUN: label!, SQLIST: order! },
      });
    store.writeApplicationRecord(id, f.seed.id, 'create', {
      definitionRevision: 1,
      values: { ID: 'A', CALC: 'before' },
    });
    const app = createApp(store, ['http://localhost'], 'legacy');
    const base = '/api/projects/' + id + '/execute';
    const cookie = (await app.request(base)).headers.get('set-cookie')!.split(';')[0]!;
    const post = async (path: string, data: unknown) => {
      const response = await app.request(base + path, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify(data),
      });
      expect(response.status, await response.clone().text()).toBe(200);
      return response.json();
    };
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    const physical = quote(physicalTable(db, f.document.id, f.table.id));
    const snapshot = () => ({
      rows: db.prepare('SELECT * FROM ' + physical).all(),
      versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
      audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
    });
    const s = f.table.id + '.';
    try {
      const before = snapshot();
      let state = await post('/' + f.form.id + '/start', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { ID: 'A', INSTANCE_MODE: 'EDIT' },
      });
      const path = '/runs/' + state.id;
      const reply = async (input: object) =>
        (state = await post(path + '/reply', {
          stepId: state.pending.stepId,
          values: {},
          ...input,
        }));
      for (const invalid of [null, '', 'ABCDE'])
        for (const action of ['check', 'save']) {
          await reply({
            action,
            values: { [s + 'VINPUT']: invalid, [s + 'CALC']: 'physical draft' },
          });
          expect(state.status).toBe('waiting');
          expect(state.pending.dialog.messageKind).toBe('error');
          expect(state.pending.dialog.message).toContain('入力補助');
          expect(state.pending.dialog.values[s + 'VINPUT']).toBe(invalid);
          expect(snapshot()).toEqual(before);
          const resumed = await (await app.request(base + path, { headers: { cookie } })).json();
          expect(resumed).toEqual(state);
        }
      await reply({ action: 'check', values: { [s + 'VINPUT']: 'AB' } });
      expect(state.pending.dialog.messageKind).toBe('success');
      expect(state.pending.dialog.values[s + 'VINPUT']).toBe('AB');
      expect(snapshot()).toEqual(before);
      const resumed = await (await app.request(base + path, { headers: { cookie } })).json();
      expect(resumed).toEqual(state);
      await reply({ action: 'save' });
      expect(state.status, state.error).toBe('completed');
      const after = snapshot();
      expect(after.rows[0]).toMatchObject({ CALC: 'physical draft'.padEnd(40) });
      expect(after.versions).not.toEqual(before.versions);
      expect(after.audit).toHaveLength(before.audit.length + 1);
      expect(
        db
          .prepare('PRAGMA table_info(' + physical + ')')
          .all()
          .map((column) => column.name),
      ).not.toContain('VINPUT');
      expect(after.rows[0]).not.toHaveProperty('VINPUT');
      const reloaded = await post('/' + f.form.id + '/start', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { ID: 'A', INSTANCE_MODE: 'EDIT' },
      });
      expect(reloaded.pending.dialog.values[s + 'VINPUT']).toBeNull();
      expect(reloaded.pending.dialog.values[s + 'CALC']).toBe('physical draft');
      await post('/runs/' + reloaded.id + '/reply', {
        stepId: reloaded.pending.stepId,
        cancel: true,
        values: {},
      });
    } finally {
      db.close();
    }
  });
