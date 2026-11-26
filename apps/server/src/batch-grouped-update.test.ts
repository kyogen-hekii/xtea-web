import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { batchButtons, newField } from '@xtea/model';
import {
  batchGroupingFixture,
  withSimultaneousBatchBindings,
} from '../../../tests/fixtures/batch-grouping';
import { openDatabase } from '../../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../../packages/storage/src/application-store';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

for (const prefix of ['HttpGrouped', 'OtherGrouped'])
  for (const followCode of ['off', '00', '99'])
    test(`${prefix}: actual grouped UPDATE, generated links, shared events and follow-up ${followCode}`, async () => {
      const followUp = followCode !== 'off';
      const f = withSimultaneousBatchBindings(batchGroupingFixture(prefix));
      f.header.references[0]!.attributes.Optional = 'T';
      if (prefix === 'OtherGrouped') {
        f.header.keys[0]!.fields.push('TENANT');
        f.table.fields.find((field) => field.id === 'BATCH_ID')!.nullable = false;
        f.table.fields.push({
          ...newField('BATCH_TENANT', 'Generated tenant'),
          type: 'CHAR',
          size: 4,
          nullable: false,
        });
        f.seed.scripts[0]!.text = f.seed.scripts[0]!.text.replace(
          "op.setValueOf('LOCKED','unchanged');",
          "op.setValueOf('LOCKED','unchanged');op.setValueOf('BATCH_ID',0);op.setValueOf('BATCH_TENANT','0000');",
        );
        const reference = f.table.references.find((ref) => ref.target === f.header.id)!;
        reference.fields.push('BATCH_TENANT');
        reference.targetFields.push('TENANT');
      }
      f.follow.scripts[0]!.text = `var d=session.getOptionDialog();d.addOption('続行');d.request('生成 '+instance.parmMap.get('ID'));session.setAttribute('keys',(session.getAttribute('keys')||'')+instance.parmMap.get('ID')+',');instance.returnMap.put('RETURN_CODE','${followCode === '99' ? '99' : '00'}');`;
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-grouped-http-')));
      const id = store.create({ name: prefix }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      const app = createApp(store, ['http://localhost']);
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
      await post('/' + f.seed.id + '/start', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      let state = await post('/' + f.batch.id + '/start', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      const reply = async (input: object) =>
        (state = await post('/runs/' + state.id + '/reply', {
          stepId: state.pending.stepId,
          values: {},
          ...input,
        }));
      await reply({ action: 'batchQuery', query: { offset: 0, refresh: randomUUID() } });
      await reply({
        action: 'batchButton',
        source: (state.pending.dialog.kind === 'selection'
          ? batchButtons(f.document, f.batch, 'main')
          : state.pending.dialog.buttons
        ).find((button: { action: string }) => button.action === 'NEXT').id,
        selections: state.pending.dialog.page.records.map(
          ({ key, revision }: { key: object; revision: string }) => ({ key, revision }),
        ),
      });
      expect(state.pending?.dialog.stage, JSON.stringify(state)).toBe('edit');
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      const table = (name: string) => quoteIdentifier(physicalTable(db, f.document.id, name));
      const rows = () =>
        db.prepare('SELECT ID,BATCH_ID FROM ' + table(f.table.id) + ' ORDER BY ID').all();
      const before = rows();
      const history = Number(db.prepare('SELECT count(*) AS n FROM xtea_app_history').get()!.n);
      await reply({
        action: 'batchCheck',
        batchValues: { [f.header.id + '.COMMENT']: 'checked' },
        batchFollowUp: followUp,
      });
      expect(state.pending.dialog.message).toContain('全行');
      expect(rows()).toEqual(before);
      expect(db.prepare('SELECT * FROM ' + table(f.header.id)).all()).toEqual([]);
      expect(Number(db.prepare('SELECT count(*) AS n FROM xtea_app_history').get()!.n)).toBe(
        history,
      );
      expect(
        String(db.prepare('SELECT NRCURRENT FROM ' + table(f.numbers.id)).get()!.NRCURRENT),
      ).toBe('100');
      await reply({
        action: 'batchButton',
        source: state.pending.dialog.buttons.find(
          (button: { action: string }) => button.action === 'UPDATE',
        ).id,
      });
      if (followUp)
        for (const key of ['100', '101']) {
          expect(state.pending.dialog.kind).toBe('option');
          expect(state.pending.dialog.title).toBe('生成 ' + key);
          const restored = await (
            await app.request(base + '/runs/' + state.id, { headers: { cookie } })
          ).json();
          expect(restored).toEqual(state);
          const input = { stepId: state.pending.stepId, values: {}, choice: 0 };
          state = await post('/runs/' + state.id + '/reply', input);
          expect(await post('/runs/' + state.id + '/reply', input)).toEqual(state);
        }
      expect(state.status, state.error ?? state.result?.RETURN_MESSAGE).toBe('completed');
      expect(state.result.RETURN_CODE).toBe('20');
      // XF000 normal 99 rolls back the shared uncommitted transaction, but is not a thrown child failure:
      // every key above is still called and XF110 completes with its own 20 map.
      expect(rows().map((row) => String(row.BATCH_ID))).toEqual(
        followCode === '99' ? before.map((row) => String(row.BATCH_ID)) : ['100', '100', '101'],
      );
      expect(db.prepare('SELECT * FROM ' + table(f.header.id)).all()).toHaveLength(
        followCode === '99' ? 0 : 2,
      );
      expect(
        Number(
          db
            .prepare(
              "SELECT count(*) AS n FROM xtea_app_history WHERE operation != 'number-reservation'",
            )
            .get()!.n,
        ) - history,
      ).toBe(followCode === '99' ? 0 : 5);
      db.close();
    });

for (const failure of ['BU', 'AU', 'AC', 'child'])
  test(`grouped UPDATE ${failure} failure rolls back detail/batch/audit/versions`, async () => {
    const f = batchGroupingFixture('Atomic' + failure);
    const target = failure === 'child' ? f.follow : failure === 'AC' ? f.header : f.table;
    target.scripts.push({
      id: 'failure',
      name: '',
      event: failure === 'child' ? 'execute' : failure,
      phase: failure === 'BU' ? 'AR()' : '',
      attributes: {},
      text:
        failure === 'BU'
          ? `if(${f.table.id}_ID.value===3) ${f.table.id}_NOTE.setError('late validation');`
          : `throw Error('late ${failure}');`,
    });
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-grouped-failure-')));
    const id = store.create({ name: failure }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const owner = 'owner';
    await store.startExecution(
      id,
      f.seed.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      owner,
    );
    let state = await store.startExecution(
      id,
      f.batch.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      owner,
    );
    const reply = async (input: object) =>
      (state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        owner,
      ));
    await reply({ action: 'batchQuery', query: { offset: 0, refresh: randomUUID() } });
    const main = state.pending!.dialog;
    if (main.kind !== 'batch') throw Error('batch expected');
    await reply({
      action: 'batchButton',
      source: main.buttons.find((b) => b.action === 'NEXT')!.id,
      selections: main.page!.records.map(({ key, revision }) => ({ key, revision })),
    });
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    const snapshot = () => ({
      tables: [f.table, f.header].map((t) =>
        db
          .prepare('SELECT * FROM ' + quoteIdentifier(physicalTable(db, f.document.id, t.id)))
          .all(),
      ),
      history: db
        .prepare(
          "SELECT * FROM xtea_app_history WHERE operation != 'number-reservation' ORDER BY rowid",
        )
        .all(),
      versions: db
        .prepare('SELECT * FROM xtea_app_versions WHERE table_id != ? ORDER BY record_key')
        .all(f.numbers.id),
    });
    const before = snapshot();
    const edit = state.pending!.dialog;
    if (edit.kind !== 'batch') throw Error('batch expected');
    await reply({
      action: 'batchButton',
      source: edit.buttons.find((b) => b.action === 'UPDATE')!.id,
      batchValues: { [f.header.id + '.COMMENT']: 'atomic' },
    });
    if (failure === 'child') {
      // XF000:349–357,579–627 returns99; XF110_SubList:1429–1444 ignores
      // returned Maps and still visits both generated batch keys.
      for (let key = 0; key < 2; key++) {
        expect(state.pending?.dialog.kind, state.error).toBe('option');
        await reply({ choice: 0 });
      }
      expect(state.logs.join('\n')).toContain('late child');
    }
    if (failure === 'BU') {
      expect(state.status).toBe('waiting');
      expect(state.pending!.dialog.message).toContain('late validation');
      await reply({ cancel: true });
    } else {
      expect(state.status, state.error).toBe('completed');
      expect(state.result!.RETURN_CODE).toBe(failure === 'child' ? '20' : '99');
    }
    expect(snapshot()).toEqual(before);
    // Native AUTO_NUMBER reservations are independently journalled, unlike business writes.
    expect(
      db.prepare("SELECT * FROM xtea_app_history WHERE operation='number-reservation'").all(),
    ).toHaveLength(failure === 'BU' ? 0 : failure === 'AU' ? 1 : 2);
    db.close();
  });
