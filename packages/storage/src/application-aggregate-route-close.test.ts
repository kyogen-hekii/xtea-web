import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newFunction,
  type AggregateDialog,
  type ExecutionReply,
  type ExecutionState,
} from '@xtea/model';
import { retainedOwnerLifetimeFixture } from '../../../tests/fixtures/retained-owner-lifetime';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

type Path = 'header-prompt' | 'detail-prompt' | 'addition';
type Code = 'zero' | '99' | 'missing' | 'null';
type Route = 'MENU' | 'ancestor';

function setup(
  path: Path,
  route: Route,
  code: Code,
  nested: boolean,
  checkpoint = false,
  mappingFailure = false,
) {
  const f = retainedOwnerLifetimeFixture('RouteClose');
  const root = newFunction('RouteClose_ROOT', f.header, 'XF000');
  const pendingWrite = (name: string) => `
    var entry=instance.createTableEvaluator('${f.log.id}');
    entry.setValueOf('${f.log.id}_ID','${name}');
    entry.setValueOf('${f.log.id}_TEXT','pending');
    if(entry.insert(false)!==1) throw Error('missing ${name} write');
    session.setAttribute('${name}','pending');
  `;
  const setCode =
    code === 'missing'
      ? "instance.returnMap.remove('RETURN_CODE');"
      : `instance.returnMap.put('RETURN_CODE',${code === 'zero' ? '0' : code === 'null' ? 'null' : "'99'"});`;
  f.edit.scripts = [
    f.script(
      'AR',
      'BR()',
      `${pendingWrite('aggregate-pending')}${setCode}
       instance.returnMap.put('RETURN_MESSAGE','parent return');
       instance.returnMap.put('PARENT_VALUE',0);`,
    ),
  ];
  root.scripts = [
    f.script(
      'execute',
      '',
      `${pendingWrite('parent-pending')}
       var held={marker:'retained'}; instance.setVariant('held',held);
       instance.callFunction('${f.edit.id}');
       if(held!==instance.getVariant('held')) throw Error('parent VM replaced');
       instance.returnMap.put('PARENT_RESUMED','once');
       if(instance.returnMap.get('RETURN_CODE')!=='99') instance.commit();`,
    ),
  ];
  f.document.functions.push(root);
  f.child.scripts = [
    f.script(
      'execute',
      '',
      `${checkpoint ? `${pendingWrite('checkpoint')}instance.commit();` : ''}
       ${pendingWrite('child-pending')}
       var d=session.getOptionDialog();d.addOption('return');d.request('Route child');
       instance.returnMap.put('RETURN_TO','${route === 'MENU' ? 'MENU' : root.id}');
       instance.returnMap.put('RETURN_CODE','00');
       instance.returnMap.put('RETURN_MESSAGE','child return must not be copied');
       instance.returnMap.put('CHILD_ONLY',true);
       ${mappingFailure ? '' : "instance.returnMap.put('ITEM','X');"}
       instance.returnMap.put('VERSION','1');instance.returnMap.put('LABEL','mapped');`,
    ),
  ];
  const prompt = (source: string) =>
    `PROMPT_CALL(${f.child.id}),PROMPT_CALL_TO_GET(LABEL),PROMPT_CALL_TO_GET_TO(${source})`;
  const headerSource = f.header.id + '.TITLE';
  const detailSource = f.detail.id + '.LABEL';
  f.edit.fields.find((field) => field.source === headerSource)!.options = prompt(headerSource);
  f.edit.details[0]!.columns.find((field) => field.source === detailSource)!.options =
    prompt(detailSource);
  f.edit.details[0]!.scripts = [
    f.script(
      'BC',
      'AR()',
      `var d=session.getOptionDialog();d.addOption('finish');d.request('BC after route');`,
    ),
  ];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-aggregate-route-close-')));
  const id = store.create({ name: 'RV-INT-01' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
    definitionRevision: 1,
    values: { ...f.key, TITLE: 'before' },
  });
  store.writeApplicationRecord(id, f.detail.id + '_CRUD', 'create', {
    definitionRevision: 1,
    values: { ...f.key, [f.code]: 'original', [f.version]: '1', LABEL: 'before detail' },
  });
  const snapshot = () => {
    // Observe durable state on an independent connection, not the active transaction.
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        rows: [f.header, f.detail, f.log].map((table) =>
          db
            .prepare(
              'SELECT * FROM ' +
                quote(physicalTable(db, f.document.id, table.id)) +
                ' ORDER BY rowid',
            )
            .all(),
        ),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        attributes: structuredClone(store.activeApplication(id, 'owner').session.attributes),
      };
    } finally {
      db.close();
    }
  };
  const start = () =>
    store.startExecution(
      id,
      nested ? root.id : f.edit.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: f.key },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  const request = (state: ExecutionState): Partial<ExecutionReply> => {
    expect(state.pending?.dialog.kind, state.error).toBe('aggregate');
    const s = (state.pending!.dialog as AggregateDialog).snapshot;
    const draft = {
      header: { TITLE: 'unsaved header' },
      rows: s.rows.map((row) => ({
        operation: 'update' as const,
        key: row.key,
        revision: row.revision,
        values: { LABEL: 'unsaved detail' },
      })),
    };
    if (path === 'addition')
      return {
        action: 'aggregateAddition',
        aggregateAddition: {
          action: 'call',
          key: f.key,
          revision: s.revision,
          button: 0,
          draft,
        },
      };
    return {
      action: 'prompt',
      source: path === 'header-prompt' ? headerSource : detailSource,
      ...(path === 'detail-prompt' ? { aggregatePromptRow: 0 } : {}),
      aggregate: {
        ...draft,
        key: f.key,
        definitionRevision: 1,
        revision: s.revision,
        offerRevision: s.offerRevision,
      },
    };
  };
  return { f, store, id, start, reply, request, snapshot };
}

const paths: Path[] = ['header-prompt', 'detail-prompt', 'addition'];
const codes: Code[] = ['zero', '99', 'missing', 'null'];
const cases = paths.flatMap((path) =>
  (['MENU', 'ancestor'] as const).flatMap((route) =>
    codes.flatMap((code) => [false, true].map((nested) => ({ path, route, code, nested }))),
  ),
);

test.each(cases)(
  'RV-INT-01 $path $route/$code (nested=$nested) preserves the caller Map and terminal validation/rollback/conditional commit',
  async ({ path, route, code, nested }) => {
    const f = setup(path, route, code, nested);
    const before = f.snapshot();
    let state = await f.start();
    state = await f.reply(state, f.request(state));
    expect(state.pending?.dialog.title, state.error).toBe('Route child');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    expect(f.snapshot()).toEqual(before);
    const child = state;
    state = await f.reply(child, { choice: 0 });
    if (path === 'addition') {
      expect(state.pending?.dialog.title, state.error).toBe('BC after route');
      expect(await f.reply(child, { choice: 0 })).toEqual(state);
      expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
      expect(f.snapshot()).toEqual(before);
      const bc = state;
      state = await f.reply(bc, { choice: 0 });
      expect(await f.reply(bc, { choice: 0 })).toEqual(state);
    } else expect(await f.reply(child, { choice: 0 })).toEqual(state);
    expect(state.pending).toBeUndefined();
    if (code === 'missing' || code === 'null') {
      expect(state.status).toBe('failed');
      expect(state.error).toContain('RETURN_CODE');
      expect(state.commits).toBe(0);
      expect(f.snapshot()).toEqual({
        ...before,
        attributes: {
          ...before.attributes,
          ...(nested ? { 'parent-pending': 'pending' } : {}),
          'aggregate-pending': 'pending',
          'child-pending': 'pending',
        },
      });
    } else {
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        RETURN_CODE: code === 'zero' ? 0 : '99',
        RETURN_MESSAGE: 'parent return',
        PARENT_VALUE: 0,
        ...(nested ? { PARENT_RESUMED: 'once' } : {}),
      });
      expect(state.result?.RETURN_TO).toBe(route === 'MENU' ? 'MENU' : undefined);
      expect(state.result).not.toHaveProperty('CHILD_ONLY');
      expect(state.result).not.toHaveProperty('ITEM');
      expect(state.commits).toBe(nested && code === 'zero' ? 1 : 0);
      const after = f.snapshot();
      if (!nested || code === '99')
        expect(after).toEqual({
          ...before,
          attributes: {
            ...before.attributes,
            ...(nested ? { 'parent-pending': 'pending' } : {}),
            'aggregate-pending': 'pending',
            'child-pending': 'pending',
          },
        });
      else {
        expect(after.rows.slice(0, 2)).toEqual(before.rows.slice(0, 2));
        expect(after.rows[2]).toMatchObject([{ ID: 'parent-pending', TEXT: 'pending' }]);
        expect(after.history).toHaveLength(before.history.length + 1);
        expect(after.versions).toHaveLength(before.versions.length + 1);
        expect(after.attributes).toEqual({
          ...before.attributes,
          'parent-pending': 'pending',
          'aggregate-pending': 'pending',
          'child-pending': 'pending',
        });
      }
    }
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    expect(() => f.reply(child, { choice: -1 })).toThrow('異なる');
  },
);

for (const path of paths)
  for (const code of ['zero', 'missing', 'null'] as const)
    test(`RV-INT-01 ${path} MENU/${code} retains an explicit child checkpoint through terminal export`, async () => {
      const f = setup(path, 'MENU', code, true, true);
      const before = f.snapshot();
      let state = await f.start();
      state = await f.reply(state, f.request(state));
      expect(state.pending?.dialog.title, state.error).toBe('Route child');
      const checkpoint = f.snapshot();
      expect(checkpoint.rows.slice(0, 2)).toEqual(before.rows.slice(0, 2));
      expect(checkpoint.rows[2]).toMatchObject([
        { ID: 'parent-pending' },
        { ID: 'aggregate-pending' },
        { ID: 'checkpoint' },
      ]);
      expect(checkpoint.history).toHaveLength(before.history.length + 3);
      expect(checkpoint.versions).toHaveLength(before.versions.length + 3);
      const child = state;
      state = await f.reply(child, { choice: 0 });
      const childReturn = state;
      if (path === 'addition') {
        expect(state.pending?.dialog.title, state.error).toBe('BC after route');
        const bc = state;
        state = await f.reply(bc, { choice: 0 });
        expect(await f.reply(bc, { choice: 0 })).toEqual(state);
      }
      expect(state.pending).toBeUndefined();
      expect(state.status, state.error).toBe(code === 'zero' ? 'completed' : 'failed');
      if (code === 'zero') expect(state.result?.RETURN_CODE).toBe(0);
      else expect(state.error).toContain('RETURN_CODE');
      expect(state.commits).toBe(code === 'zero' ? 2 : 1);
      expect(f.snapshot()).toEqual({
        ...checkpoint,
        attributes: { ...checkpoint.attributes, 'child-pending': 'pending' },
      });
      // Replay returns the original next step, even after BC completes.
      expect(await f.reply(child, { choice: 0 })).toEqual(childReturn);
      expect(f.snapshot()).toEqual({
        ...checkpoint,
        attributes: { ...checkpoint.attributes, 'child-pending': 'pending' },
      });
    });

for (const route of ['MENU', 'ancestor'] as const)
  for (const code of ['zero', 'missing', 'null'] as const)
    test(`RV-INT-01 addition ${route}/${code} mapping recovery cannot repair the code or reopen a routed owner`, async () => {
      const f = setup('addition', route, code, true, false, true);
      const before = f.snapshot();
      let state = await f.start();
      state = await f.reply(state, f.request(state));
      expect(state.pending?.dialog.title, state.error).toBe('Route child');
      const child = state;
      state = await f.reply(child, { choice: 0 });
      expect(state.pending).toBeUndefined();
      expect(state.status, state.error).toBe(code === 'zero' ? 'completed' : 'failed');
      if (code === 'zero') {
        expect(state.result?.RETURN_CODE).toBe(0);
        expect(state.logs.join('\n')).toContain('返信項目');
        expect(state.commits).toBe(1);
        expect(f.snapshot().rows[2]).toMatchObject([{ ID: 'parent-pending' }]);
      } else {
        expect(state.error).toContain('RETURN_CODE');
        expect(state.commits).toBe(0);
        expect(f.snapshot()).toEqual({
          ...before,
          attributes: {
            ...before.attributes,
            'parent-pending': 'pending',
            'aggregate-pending': 'pending',
            'child-pending': 'pending',
          },
        });
      }
      const after = f.snapshot();
      expect(await f.reply(child, { choice: 0 })).toEqual(state);
      expect(f.snapshot()).toEqual(after);
    });
