import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { RuleExecution, RuleScriptError } from './application-rule-execution';
import { bindSession, newRuntimeSession } from './application-session';

test.each([
  [
    'driver-core-1111a-reference.json',
    'e6c5affb5a34db29431ef2cac3ef368ab2ecaba47329f73be746d5e81de50090',
  ],
  [
    'driver-owners-1111a-reference.json',
    '0af386092326e7a2c4978d972dfd706c888b5cff7225c786514fa7c1f8a18cff',
  ],
])('RTF pinned O09 capture values remain unchanged: %s', (file, digest) => {
  // Source: task/o09-1111a revision194db830, docs/inventory/<file>.
  // Formatter whitespace is not a capture-value change; no Git/Java at test time.
  const value = JSON.parse(readFileSync('tests/fixtures/rtf-reference/' + file, 'utf8'));
  expect(createHash('sha256').update(JSON.stringify(value)).digest('hex')).toBe(digest);
});

for (const async of [false, true])
  test(`RTF empty script exception remains an error handle (${async ? 'async' : 'sync'})`, async () => {
    const f = executionFixture('EmptyRuleError');
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-rtf-empty-')));
    const id = store.create({ name: 'Empty error diagnostic' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
    const rules = new RuleExecution(db, f.document, f.root.id);
    const script = {
      id: 'empty',
      name: 'empty',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: "throw Error('');",
    };
    try {
      // XF100.java:1223–1230 catches ScriptException even with empty wording.
      // An empty guest message must not be mistaken for a successful value handle.
      if (async) {
        await rules.enableAsync(async () => null);
        await expect(
          rules.evaluateAsync(
            f.table,
            { ...f.root, scripts: [script] },
            {},
            'AR',
            'AR()',
            undefined,
            {},
            undefined,
            false,
          ),
        ).rejects.toBeInstanceOf(RuleScriptError);
      } else expect(() => rules.run([script], 'empty')).toThrow(RuleScriptError);
    } finally {
      rules.close();
      db.close();
      await store.closeExecutions();
    }
  });

for (const async of [false, true])
  test(`RTF synchronous read checkpoints never escape through host serialization getters (${async ? 'async VM' : 'sync VM'})`, async () => {
    const f = executionFixture('SyncCheckpointGuard');
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-rtf-sync-')));
    const id = store.create({ name: 'Synchronous checkpoint scope' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
    const rules = new RuleExecution(db, f.document, f.root.id);
    let checkpoints = 0;
    if (async)
      await rules.enableAsync(async () => {
        checkpoints++;
        return null;
      });
    rules.enableSyncControl(
      () => {
        checkpoints++;
        return null;
      },
      () => {},
    );
    const script = (text: string) => ({
      id: 'guard',
      name: '',
      event: '',
      phase: '',
      attributes: {},
      text,
    });
    try {
      if (async)
        expect(() => rules.run([script('instance.rollback();')], 'guest')).toThrow(
          '共有取引を確定できません',
        );
      else rules.run([script('instance.rollback();')], 'guest');
      expect(checkpoints).toBe(async ? 0 : 1);
      rules.run(
        [
          script(
            "var held=instance.returnMap;Object.defineProperty(instance,'returnMap',{get:function(){instance.rollback();return held;}});",
          ),
        ],
        'patched getter',
      );
      expect(() => rules.returnMap()).toThrow('共有取引を確定できません');
      expect(checkpoints).toBe(async ? 0 : 1);
    } finally {
      rules.close();
      db.close();
    }
  });

test('RTF shared XF000 script exception returns99 and resumes caller without losing its Map values', async () => {
  const f = executionFixture('SharedErrorMap');
  f.document.scripts = [
    {
      id: 'shared',
      name: 'shared',
      event: 'ScriptFunctions',
      phase: '',
      attributes: {},
      text: `if(instance.getFunctionID()==='${f.child.id}') { instance.returnMap.put('KEPT','child value');throw Error('shared failure'); }`,
    },
  ];
  f.root.scripts[0]!.text = `instance.callFunction('${f.child.id}');instance.returnMap.put('RESUMED',true);`;
  f.child.scripts[0]!.text += "instance.returnMap.put('BODY_TAIL',true);";
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-rtf-shared-')));
  const id = store.create({ name: 'Shared child exception' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  try {
    // XF000.java:742–750 evaluates script + shared functions under execute's
    // ScriptException catch (:349–357), returning its retained Map (:616–627).
    const waiting = await store.startExecution(
      id,
      f.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      'owner',
    );
    expect(waiting.status, waiting.error).toBe('waiting');
    expect(waiting.pending?.dialog).toMatchObject({ kind: 'input', title: '更新内容' });
    const done = await store.replyExecution(
      id,
      waiting.id,
      { stepId: waiting.pending!.stepId, cancel: false, values: { '0': '3', '1': 'answered' } },
      'owner',
    );
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({
      RETURN_CODE: '99',
      UPDATED: 0,
      BODY_TAIL: true,
      KEPT: 'child value',
      RESUMED: true,
    });
    expect(done.logs.join(' ')).toContain('shared failure');
    expect(done.commits).toBe(0);
  } finally {
    await store.closeExecutions();
  }
});
