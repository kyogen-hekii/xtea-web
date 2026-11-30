import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ProjectStore } from '@xtea/storage';
import { expect, test } from 'vitest';
import { executionFixture } from '../../../tests/fixtures/execution';
import { loginOwner } from '../../../tests/fixtures/owner-auth';
import { physicalTable, quoteIdentifier } from '../../../packages/storage/src/application-store';
import { createApp, createLegacyTestApp } from './app';
import { setupOwner } from './owner-credentials';

const origin = 'http://localhost';

test.each([true, false])(
  'external XF000 authenticates, replays and enforces non-dialog checkpoints, workspace=%s',
  async (workspace) => {
    const directory = mkdtempSync(join(tmpdir(), 'xtea-external-script-'));
    const store = new ProjectStore(directory);
    try {
      await setupOwner(directory, 'owner', 'owner password');
      const fixture = executionFixture(workspace ? 'ExternalWorkspace' : 'ExternalLegacy');
      const { root, child, table, document } = fixture;
      const insert = `function insert(n) { var op=instance.createTableOperator('Insert','${table.id}'); op.setValueOf('ID',n); op.setValueOf('COUNT',n); op.execute(); }`;
      root.scripts[0]!.text = `${insert}\nvar mode=instance.parmMap.get('MODE');
      if (mode==='dirty') { insert(9); }
      else if (mode==='dirtyEvaluator') {
        var ev=instance.createTableEvaluator('${table.id}');
        ev.setValueOf('${table.id}_ID',8); ev.setValueOf('${table.id}_COUNT',8);
        if (ev.insert()!==1) throw new Error('failed to stage test data');
      }
      else if (mode==='interactive') { insert(10); try { var option=session.getOptionDialog(); option.addOption('OK'); option.request('Not for HTTP'); } catch(e) {} instance.commit(); }
      else if (mode==='interactiveChild') { insert(11); try { instance.callFunction('${fixture.document.functions[2]!.id}'); } catch(e) {} instance.commit(); }
      else if (mode==='routed') { insert(12); instance.returnMap.put('RETURN_TO','MENU'); }
      else if (mode==='read') {
        var op=instance.createTableOperator('Select','${table.id}'); op.addKeyValue('ID',1);
        instance.returnMap.put('RESULT',op.next() ? 'found' : 'missing');
      }
      else { insert(1); instance.callFunction('${child.id}'); insert(3); instance.cancelWithMessage('stop after checkpoint'); }
    `;
      child.scripts[0]!.text = `${insert}\ninsert(2); session.commit(); instance.returnMap.put('RESULT','checkpoint');`;
      const project = store.create({ name: 'External script' }).id;
      store.saveApplication(project, 0, fixture.definition);
      store.applyApplication(project, 1, document.id);
      const app = (workspace ? createApp : createLegacyTestApp)(store, [origin]);
      const owner = await loginOwner(app, 'owner', 'owner password');
      const client = 'xtea-runtime=' + randomUUID();
      const endpoint = origin + '/api/projects/' + project + '/execute/external';
      const invoke = (
        FUNCTION: string,
        MODE: string,
        requestId = randomUUID(),
        cookie = owner.cookie,
        extraParameters: Record<string, string> = {},
      ) =>
        app.request(endpoint, {
          method: 'POST',
          headers: {
            origin,
            cookie: cookie ? cookie + '; ' + client : '',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            FUNCTION,
            requestId,
            definitionRevision: 1,
            parameters: { MODE, PASSWORD: 'not part of RESULT', ...extraParameters },
          }),
        });
      const rows = () => {
        const db = new DatabaseSync(join(directory, project, 'data.sqlite3'), { readOnly: true });
        try {
          return db
            .prepare(
              'SELECT ID, COUNT FROM ' +
                quoteIdentifier(physicalTable(db, document.id, table.id)) +
                ' ORDER BY ID',
            )
            .all();
        } finally {
          db.close();
        }
      };
      expect((await invoke(root.id, 'cancel', randomUUID(), '')).status).toBe(401);
      expect((await invoke(document.functions[2]!.id, 'cancel')).status).toBe(422);
      for (const mode of ['interactive', 'interactiveChild', 'dirty', 'dirtyEvaluator']) {
        const response = await invoke(root.id, mode);
        const result = await response.json();
        expect(response.status, JSON.stringify(result)).toBe(422);
        expect(result.error).toContain(mode.startsWith('dirty') ? '未確定' : '対話');
        expect(result.commits).toBe(0);
        expect(rows()).toEqual([]);
      }
      const routed = await invoke(root.id, 'routed');
      expect(routed.status).toBe(422);
      expect(await routed.json()).toMatchObject({
        error: expect.stringContaining('RETURN_TO'),
        commits: 0,
      });
      expect(rows()).toEqual([]);
      const key = randomUUID();
      for (const slot of ['RESULT', 'RETURN_CODE', 'RETURN_TO', 'RETURN_MESSAGE']) {
        expect(
          (await invoke(root.id, 'cancel', key, owner.cookie, { [slot]: 'forged' })).status,
        ).toBe(422);
        expect(rows()).toEqual([]);
      }
      // Validation did not consume the request ID or execute a checkpoint.
      const returned = await invoke(root.id, 'cancel', key);
      const result = await returned.json();
      expect(returned.status, JSON.stringify(result)).toBe(200);
      expect(result).toMatchObject({ RESULT: 'checkpoint', RETURN_CODE: '99', commits: 1 });
      expect(JSON.stringify(result)).not.toContain('not part of RESULT');
      expect(await (await invoke(root.id, 'cancel', key)).json()).toEqual(result);
      expect((await invoke(root.id, 'dirty', key)).status).toBe(409);
      const read = await invoke(root.id, 'read');
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({ RESULT: 'found', RETURN_CODE: '00', commits: 0 });
      expect(rows()).toEqual([
        { ID: 1, COUNT: 1 },
        { ID: 2, COUNT: 2 },
      ]);
    } finally {
      await store.closeExecutions();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
