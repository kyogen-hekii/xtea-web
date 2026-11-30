import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';

async function withScript(
  workspace: boolean,
  configure: (fixture: ReturnType<typeof executionFixture>) => void,
  run: (
    store: ProjectStore,
    id: string,
    fixture: ReturnType<typeof executionFixture>,
  ) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-script-compat-'));
  const store = new ProjectStore(root);
  if (workspace) store.enableSessionWorkspaceRoots();
  try {
    const id = store.create({ name: 'Script compatibility' }).id;
    const fixture = executionFixture(workspace ? 'WorkspaceCompat' : 'LegacyCompat');
    configure(fixture);
    store.saveApplication(id, 0, fixture.definition);
    store.applyApplication(id, 1, fixture.document.id);
    await run(store, id, fixture);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}

const launch = { definitionRevision: 1, parameters: {} };

test.each([false, true])(
  'XF000 Session metadata and scalar/binary APIs, workspace=%s',
  async (workspace) => {
    await withScript(
      workspace,
      ({ root, table }) => {
        root.scripts[0]!.text = `
      var bytes=session.decodeBase64StringToByteArray(' _w B/ =junk');
      instance.returnMap.put('bytes', session.encodeByteArrayToBase64String(bytes));
      instance.returnMap.put('signed', bytes[0]);
      instance.returnMap.put('notBytes', session.encodeByteArrayToBase64String([1]));
      instance.returnMap.put('notText', session.decodeBase64StringToByteArray(123)===null);
      instance.returnMap.put('metadata', [session.getTableName('${table.id}'), session.getFieldName('${table.id}','COUNT'), session.getFieldType('${table.id}','COUNT'), session.getFieldSize('${table.id}','COUNT'), session.getFieldDecimal('${table.id}','COUNT'), session.getFieldName('${table.id}','missing')]);
      instance.returnMap.put('digest', session.getDigestedValue('abc','SHA-256',1,''));
      instance.returnMap.put('random', session.getRandomString(4,'あ'));
    `;
      },
      async (store, id, { root }) => {
        const result = await store.startExecution(id, root.id, {
          ...launch,
          requestId: randomUUID(),
        });
        expect(result.status, result.error).toBe('completed');
        expect(result.result).toMatchObject({
          RETURN_CODE: '00',
          bytes: '/wB/',
          signed: -1,
          notBytes: '',
          notText: true,
          metadata: ['記録', '数量', 'INTEGER', '8', '0', ''],
          digest: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
          random: 'ああああ',
        });
      },
    );
  },
);

test.each([false, true])(
  'JavaImporter retains Map identity and state through a nested wait, workspace=%s',
  async (workspace) => {
    await withScript(
      workspace,
      ({ root, child }) => {
        root.scripts[0]!.text = `
      var args, retained=41;
      with (new JavaImporter(java.util)) { args=new HashMap(16); }
      args.put('arg',retained);
      var returned=session.executeFunction('${child.id}',args);
      var HashMap=Java.type('java.util.HashMap');
      var copy=new Packages.java.util.HashMap(returned);
      instance.returnMap.put('answer',copy.get('answer'));
      instance.returnMap.put('choice',copy.get('choice'));
      instance.returnMap.put('parameter',args.get('changed'));
      instance.returnMap.put('isMap',returned instanceof HashMap);
      instance.returnMap.put('state',retained+1);
    `;
        child.scripts[0]!.text = `
      var hold=instance.parmMap.get('arg');
      var choice;
      with(new JavaImporter(javax.swing,java.util)) {
        choice=JOptionPane.showConfirmDialog(null,'Child message','Interop nested wait',JOptionPane.OK_CANCEL_OPTION);
      }
      instance.returnMap.put('choice',choice);
      instance.parmMap.put('changed',hold+1);
      instance.returnMap.put('answer',hold*2);
    `;
      },
      async (store, id, { root }) => {
        const first = await store.startExecution(id, root.id, {
          ...launch,
          requestId: randomUUID(),
        });
        expect(first.status, first.error).toBe('waiting');
        expect(first.pending?.dialog).toMatchObject({
          title: 'Interop nested wait',
          message: 'Child message',
          options: ['OK', 'キャンセル'],
        });
        const done = await store.replyExecution(id, first.id, {
          stepId: first.pending!.stepId,
          cancel: false,
          choice: 1,
          values: {},
        });
        expect(done.status, done.error).toBe('completed');
        expect(done.result).toMatchObject({
          RETURN_CODE: '00',
          answer: 82,
          choice: 2,
          parameter: 42,
          isMap: true,
          state: 42,
        });
      },
    );
  },
);

test.each([false, true])(
  'Session child calls accept explicit/null/default maps and return signed byte carriers (workspace=%s)',
  async (workspace) => {
    await withScript(
      workspace,
      ({ root, child }) => {
        root.scripts[0]!.text = `
      const parentReturn=instance.returnMap;
      const a=session.executeFunction('${child.id}');
      const b=session.executeFunction('${child.id}',null);
      const m=new (Java.type('java.util.HashMap'))();m.put('tag','custom');
      const c=session.executeFunction('${child.id}',m);
      const bytes=c.get('typed'); bytes[1]=-1;
      if (c===parentReturn || instance.returnMap!==parentReturn || instance.returnMap.containsKey('RETURN_TO')) throw Error('incorrect routing');
      instance.returnMap.put('childRoute', c.get('RETURN_TO'));
      instance.returnMap.put('values',[a.get('tag'),b.get('tag'),c.get('tag'),bytes[0],session.encodeByteArrayToBase64String(bytes)]);
    `;
        child.scripts[0]!.text = `
      instance.returnMap.put('tag',instance.parmMap.get('tag')??'none');
      instance.returnMap.put('typed',session.decodeBase64StringToByteArray('/wA='));
      instance.returnMap.put('RETURN_TO','MENU');
    `;
      },
      async (store, id, { root }) => {
        const state = await store.startExecution(id, root.id, {
          ...launch,
          requestId: randomUUID(),
        });
        expect(state.status, state.error).toBe('completed');
        expect(state.result?.values).toEqual(['none', 'none', 'custom', -1, '//8=']);
        expect(state.result?.childRoute).toBe('MENU');
        expect(state.result).not.toHaveProperty('RETURN_TO');
      },
    );
  },
);

test.each([false, true])(
  'Nashorn closures and typed Java exceptions (workspace=%s)',
  async (workspace) => {
    await withScript(
      workspace,
      ({ root }) => {
        root.scripts[0]!.text = `
      function /* () */ format(value) ('n=' + value);
      var make = function(x) function(y) (x + y);
      var Builder = Packages.java.lang.StringBuilder;
      var built = new Builder('value:').append(format(make(1)(2)));
      var types = [];
      with (new JavaImporter(java.lang)) {
        try { Integer.parseInt('2147483648'); }
        catch (e) { types.push(e instanceof NumberFormatException, e instanceof IllegalArgumentException, e instanceof Exception); }
        try { new java.util.HashMap(-1); }
        catch (e) { types.push(e instanceof IllegalArgumentException, e instanceof NumberFormatException); }
      }
      var BigInteger=Java.type('java.math.BigInteger');
      var large=new BigInteger('20000000000001',16);
      var three=BigInteger.valueOf(3);
      instance.returnMap.put('exact',[large.multiply(three).subtract(three).toString(),
        large.negate().divide(three).toString(),large.negate().remainder(three).toString(),large.abs().equals(large)]);
      try { large.divide(BigInteger.valueOf(0)); }
      catch(e) { types.push(e instanceof java.lang.ArithmeticException); }
      instance.returnMap.put('summary', built.toString());
      instance.returnMap.put('types', types);
      instance.executeScript("var f=function(x) (x*2); instance.returnMap.put('dynamic',f(6));");`;
      },
      async (store, id, { root }) => {
        const result = await store.startExecution(id, root.id, {
          ...launch,
          requestId: randomUUID(),
        });
        expect(result.status, result.error).toBe('completed');
        expect(result.result).toMatchObject({
          summary: 'value:n=3',
          types: [true, true, true, true, false, true],
          exact: ['27021597764222976', '-3002399751580331', '0', true],
          dynamic: 12,
        });
      },
    );
  },
);

test('R02 NOW console shares Session APIs, and dynamic script shares startup functions', async () => {
  await withScript(
    true,
    ({ root, table, document }) => {
      root.attributes.TimerOption = 'NOW';
      document.scripts.push({
        id: 'shared',
        name: 'Shared',
        event: 'ScriptFunctions',
        phase: '',
        attributes: {},
        text: '\nfunction title(){return session.getTableName(' + JSON.stringify(table.id) + ');}',
      });
      root.scripts[0]!.text = `instance.executeScript("instance.returnMap.put('VALUE',title());");`;
    },
    async (store, id, { root }) => {
      const first = await store.startExecution(id, root.id, { ...launch, requestId: randomUUID() });
      expect(first.status).toBe('waiting');
      expect(first.console?.executed).toBe(false);
      const tick = await store.replyExecution(id, first.id, {
        stepId: first.pending!.stepId,
        cancel: false,
        choice: 0,
        values: {},
      });
      expect(tick.status, tick.error).toBe('waiting');
      expect(tick.console?.executed).toBe(true);
      const done = await store.replyExecution(id, first.id, {
        stepId: tick.pending!.stepId,
        cancel: false,
        choice: 1,
        values: {},
      });
      expect(done.status, done.error).toBe('completed');
      expect(done.result).toMatchObject({ RETURN_CODE: '00', VALUE: '記録' });
    },
  );
});

test.each([
  ["Java.type('java.io.File')", 'java.io.File'],
  ["load('nashorn:mozilla_compat.js')", 'nashorn:mozilla_compat.js'],
  ["session.executeFunction({toString(){throw Error('hook ran');}})", 'requires a string ID'],
  ["session.executeFunction('child',null,'extra')", 'requires a string ID'],
  ["instance.executeScript('\\nthis')", 'executeScript 2:1: D16(a)'],
  ["instance.executeScript('for each(var item in []) { }')", 'Web未対応のNashorn構文: for each'],
  ["with (new JavaImporter(java.math)) { new BigDecimal('1.1'); }", 'java.math.BigDecimal'],
])('unsupported Java form is terminal even when caught: %s', async (source, detail) => {
  await withScript(
    true,
    ({ root, table }) => {
      root.scripts[0]!.text = `
      var write=instance.createTableOperator('Insert','${table.id}');
      write.setValueOf('ID',100); write.setValueOf('COUNT',2); write.execute();
      try { ${source}; } catch (e) { }
      instance.commit();
    `;
    },
    async (store, id, { root, document }) => {
      const result = await store.startExecution(id, root.id, {
        ...launch,
        requestId: randomUUID(),
      });
      expect(result.status).toBe('failed');
      expect(result.error).toContain(detail);
      expect(result.commits).toBe(0);
      const list = document.functions.find((fn) => fn.type === 'XF100')!;
      expect(store.applicationList(id, list.id, {}).total).toBe(0);
    },
  );
});
