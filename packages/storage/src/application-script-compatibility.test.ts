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

// Matched warm-path workload: admissions, fresh async VMs and two plain guest
// invocations per start. No wall-clock assertion on shared build workers.
test('repeated plain XF000 calls reuse source preparation without sharing guest globals', async () => {
  await withScript(
    true,
    ({ root, child }) => {
      root.scripts[0]!.text = `
        var count = (typeof count === 'undefined' ? 0 : count) + 1;
        instance.returnMap.put('count', count + session.executeFunction('${child.id}').get('child'));`;
      child.scripts[0]!.text = `instance.returnMap.put('child', 2);`;
    },
    async (store, id, { root }) => {
      for (let i = 0; i < 12; i++) {
        const result = await store.startExecution(id, root.id, {
          ...launch,
          requestId: randomUUID(),
        });
        expect(result.status, result.error).toBe('completed');
        expect(result.result?.count).toBe(3);
      }
    },
  );
}, 30000);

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
      const rejected=new (Java.type('java.util.HashMap'))();rejected.put('keep','original');
      let rejection='';try { session.executeFunction('missing',rejected); } catch(error) { rejection=error.message; }
      if (!rejection.includes('呼び出す機能') || rejected.get('keep')!=='original') throw Error('incorrect missing-function behavior');
      const a=session.executeFunction('${child.id}');
      const b=session.executeFunction('${child.id}',null);
      const m=new (Java.type('java.util.HashMap'))();m.put('tag','custom');
      const c=session.executeFunction('${child.id}',m);
      if(m.get('touched')!=='custom' || c.get('echo')!==m) throw Error('child map lost its parameter identity');
      const bytes=c.get('typed'); bytes[1]=-1;
      if (c===parentReturn || instance.returnMap!==parentReturn || instance.returnMap.containsKey('RETURN_TO')) throw Error('incorrect routing');
      instance.returnMap.put('childRoute', c.get('RETURN_TO'));
      instance.returnMap.put('values',[a.get('tag'),b.get('tag'),c.get('tag'),bytes[0],session.encodeByteArrayToBase64String(bytes)]);
    `;
        child.scripts[0]!.text = `
      instance.returnMap.put('tag',instance.parmMap.get('tag')??'none');
      instance.parmMap.put('touched',instance.parmMap.get('tag'));
      instance.returnMap.put('echo',instance.parmMap);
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
      var changes=0;
      var dynamic="var f=function(x) (x*2); changes += f(6); instance.returnMap.put('dynamic',changes);";
      instance.executeScript(dynamic);
      instance.executeScript(dynamic);`;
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
          dynamic: 24,
        });
      },
    );
  },
);

test.each([false, true])(
  'Nashorn statements compose across a retained wait (%s)',
  async (workspace) => {
    await withScript(
      workspace,
      ({ root, child }) => {
        root.scripts[0]!.text = `
      var seen=[], target={}, base={inherited:3};
      var object=Object.create(base); object.own=2;
      function twice(x) (x*2);
      function returned() { if (true) yield 'returned'; }
      function() { throw Error('anonymous body executed'); }
      var runnable = new java.lang.Runnable() { run:function() { seen.push('ran'); } };
      runnable.run();
      outer: for each (var value=1 in (seen.push(value), object)) {
        for each (target.key in [twice(value)]) { seen.push(target.key); continue outer; }
      }
      try {
        var result=session.executeFunction('${child.id}');
        throw result.get('choice');
      } catch (first if ((seen.push(first), first===4))) {
        seen.push('missed');
      } catch (other if other===0) {
        seen.push('yes');
      } catch (fallback) { throw fallback; }
      finally { seen.push(returned()); }
      instance.executeScript("for each (var letter in ['d','e']) seen.push(letter);");
      instance.returnMap.put('seen',seen);`;
        child.scripts[0]!.text = `with (new JavaImporter(javax.swing)) {
      instance.returnMap.put('choice',JOptionPane.showConfirmDialog(null,'Proceed?'));
    }`;
      },
      async (store, id, { root }) => {
        const first = await store.startExecution(id, root.id, {
          ...launch,
          requestId: randomUUID(),
        });
        expect(first.status, first.error).toBe('waiting');
        const result = await store.replyExecution(id, first.id, {
          stepId: first.pending!.stepId,
          cancel: false,
          choice: 0,
          values: {},
        });
        expect(result.status, result.error).toBe('completed');
        expect(result.result?.seen).toEqual(['ran', 1, 4, 6, 0, 'yes', 'returned', 'd', 'e']);
      },
    );
  },
);

test.each([false, true])(
  'the bundled List/String idioms share typed Java errors (%s)',
  async (workspace) => {
    await withScript(
      workspace,
      ({ root }) => {
        root.scripts[0]!.text = `
      var list, seen=[];
      with(new JavaImporter(java.util,java.lang)) {
        list=new ArrayList();
        list.add('001'); list.add('002');
        for each (var item in list) seen.push(item);
        var iterator=list.iterator();
        seen.push(list.size(), list.get(1), iterator.next());
        list.add('003');
        try { iterator.next(); }
        catch (ex if ex instanceof ConcurrentModificationException) { seen.push('modified'); }
        try { list.get(9); }
        catch (ex if ex instanceof IndexOutOfBoundsException) { seen.push(ex instanceof RuntimeException); }
        seen.push('001.txt'.contains(list.get(0)), '001'.equals(list.get(0)), '1'.equals(1));
        try { 'message'.contains(null); }
        catch (ex if ex instanceof NullPointerException) { seen.push('null'); }
      }
      instance.returnMap.put('seen',seen);`;
      },
      async (store, id, { root }) => {
        const result = await store.startExecution(id, root.id, {
          ...launch,
          requestId: randomUUID(),
        });
        expect(result.status, result.error).toBe('completed');
        expect(result.result?.seen).toEqual([
          '001',
          '002',
          2,
          '002',
          '001',
          'modified',
          true,
          true,
          true,
          false,
          'null',
        ]);
      },
    );
  },
);

test.each([false, true])(
  'GregorianCalendar supplies the Driver date formatter (%s)',
  async (workspace) => {
    await withScript(
      workspace,
      ({ root }) => {
        root.scripts[0]!.text = `
      var format=Java.type('xeadDriver.XFUtility').getUserExpressionOfUtilDate;
      var Feb=new java.util.GregorianCalendar(2028,1,29).getTime();
      var normalized=new java.util.GregorianCalendar(2027,1,29).getTime();
      instance.returnMap.put('dates',[format(Feb,'en00',false),format(Feb,'jp51',false),
        format(normalized,'jp10',false),Feb instanceof java.util.Date]);`;
      },
      async (store, id, { root }) => {
        const result = await store.startExecution(id, root.id, {
          ...launch,
          requestId: randomUUID(),
        });
        expect(result.status, result.error).toBe('completed');
        expect(result.result?.dates).toEqual([
          '02/29/28',
          '令和10年02月29日(火)',
          '2027/03/01',
          true,
        ]);
      },
    );
  },
);

test.each([false, true])(
  'BigDecimal preserves scale, rounding and Java error types (%s)',
  async (workspace) => {
    await withScript(
      workspace,
      ({ root }) => {
        root.scripts[0]!.text = `
      var out=[];
      with (new JavaImporter(java.math,java.lang)) {
        var a=new BigDecimal('9007199254740993.1200');
        out.push(a.add(new BigDecimal('.88')).toString(),a.scale(),a.precision());
        var two=new BigDecimal('2');
        out.push(new BigDecimal('1.00').divide(two).toString());
        var exact=new BigDecimal('1E+3').divide(two);
        out.push(exact.toString(),exact.toPlainString(),new BigDecimal('0e-7').toString());
        var half=new BigDecimal('-1.25');
        out.push(half.setScale(1,RoundingMode.HALF_EVEN).toString(),half.setScale(1,BigDecimal.ROUND_FLOOR).toString());
        out.push(new BigDecimal('1.0').equals(new BigDecimal('1')),new BigDecimal('1.0').compareTo(new BigDecimal('1')));
        try{new BigDecimal('1').divide(new BigDecimal('3'));}
        catch(e if e instanceof ArithmeticException){out.push(e instanceof RuntimeException);}
        try{new BigDecimal('not a number');}
        catch(e if e instanceof NumberFormatException){out.push(e instanceof IllegalArgumentException);}
      }
      instance.returnMap.put('out',out);`;
      },
      async (store, id, { root }) => {
        const result = await store.startExecution(id, root.id, {
          ...launch,
          requestId: randomUUID(),
        });
        expect(result.status, result.error).toBe('completed');
        expect(result.result?.out).toEqual([
          '9007199254740994.0000',
          4,
          20,
          '0.50',
          '5E+2',
          '500',
          '0E-7',
          '-1.2',
          '-1.3',
          false,
          0,
          true,
          true,
        ]);
      },
    );
  },
);

test.each([false, true])(
  'Java collections preserve snapshots and catch subtype errors through XF000 (%s)',
  async (workspace) => {
    await withScript(
      workspace,
      ({ root }) => {
        root.scripts[0]!.text = `
        var answer=[];
        with(new JavaImporter(java.util,java.lang)) {
          var list=new ArrayList(); list.add('z'); list.add('z'); list.add('a');
          var set=new HashSet(list), copy=Java.from(set);
          copy.sort(); copy.push('unrelated');
          var keys=instance.parmMap.keySet(), vals=instance.parmMap.values();
          var iterator=keys.iterator(), seen=[];
          for each (var value in Java.from(vals)) seen.push(value);
          answer.push(list instanceof List, set instanceof Set, keys instanceof Set,
            vals instanceof Set, vals instanceof Collection, iterator instanceof Iterator,
            instance.parmMap instanceof Map, set.size(), set.contains('unrelated'), copy.join(','), seen[0]);
          try { keys.add('no'); } catch(e if e instanceof UnsupportedOperationException) { answer.push(e instanceof RuntimeException); }
          instance.parmMap.put('new','item');
          try { iterator.next(); } catch(e if e instanceof ConcurrentModificationException) { answer.push(e instanceof Exception); }
          var cursor=set.iterator(); cursor.next(); cursor.remove();
          try { cursor.remove(); } catch(e if e instanceof IllegalStateException) { answer.push(set.size()); }
        }
        instance.returnMap.put('answer',answer);`;
      },
      async (store, id, { root }) => {
        const result = await store.startExecution(id, root.id, {
          ...launch,
          parameters: { arg: 'first' },
          requestId: randomUUID(),
        });
        expect(result.status, result.error).toBe('completed');
        expect(result.result?.answer).toEqual([
          true,
          true,
          true,
          false,
          true,
          true,
          true,
          2,
          false,
          'a,z,unrelated',
          'first',
          true,
          true,
          1,
        ]);
      },
    );
  },
);

test.each([false, true])(
  'a real guest deadline retires XF000 and rolls back the pending write (%s)',
  async (workspace) => {
    await withScript(
      workspace,
      ({ root, table }) => {
        root.scripts[0]!.text = `
        if (!instance.parmMap.get('retry')) {
          var write=instance.createTableOperator('Insert','${table.id}');
          write.setValueOf('ID',100); write.setValueOf('COUNT',2); write.execute();
          try { for (;;) {} } catch(e) {} finally { instance.commit(); }
        } else instance.returnMap.put('fresh',true);`;
      },
      async (store, id, { root, document }) => {
        const result = await store.startExecution(id, root.id, {
          ...launch,
          requestId: randomUUID(),
        });
        expect(result.status).toBe('failed');
        expect(result.error).toMatch(/interrupted|中断/);
        expect(result.commits).toBe(0);
        expect(
          store.applicationList(id, document.functions.find((fn) => fn.type === 'XF100')!.id, {})
            .total,
        ).toBe(0);
        const retry = await store.startExecution(id, root.id, {
          ...launch,
          parameters: { retry: true },
          requestId: randomUUID(),
        });
        expect(retry.status, retry.error).toBe('completed');
        expect(retry.result?.fresh).toBe(true);
      },
    );
  },
  30000,
);

test.each([
  [false, `function recurse(){return 1+recurse();} recurse();`, 'stack overflow'],
  [true, `var large=new Array(16000000).fill(1);`, 'out of memory'],
])(
  'escaping QuickJS resource errors roll back rather than return Map99 (%s)',
  async (workspace, source, message) => {
    await withScript(
      workspace,
      ({ root, table }) => {
        root.scripts[0]!.text = `
        var write=instance.createTableOperator('Insert','${table.id}');
        write.setValueOf('ID',100); write.setValueOf('COUNT',2); write.execute();
        ${source}`;
      },
      async (store, id, { root, document }) => {
        const result = await store.startExecution(id, root.id, {
          ...launch,
          requestId: randomUUID(),
        });
        expect(result.status).toBe('failed');
        expect(result.error).toContain(message);
        expect(result.commits).toBe(0);
        expect(
          store.applicationList(id, document.functions.find((fn) => fn.type === 'XF100')!.id, {})
            .total,
        ).toBe(0);
      },
    );
  },
);

test('ordinary synchronous table rules use List/String and lowered statements on every row', async () => {
  await withScript(
    false,
    ({ table, root }) => {
      root.scripts[0]!.text = `
      var op=instance.createTableOperator('Insert','${table.id}');
      for(var i=1;i<=100;i++) {
        op.setValueOf('ID',i);op.setValueOf('COUNT',2);op.setValueOf('NOTE','notes-'+i);op.execute();
      }
      instance.commit();`;
      table.scripts.push({
        id: 'after-row',
        name: 'after-row',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `var list;
        with(new JavaImporter(java.util)) {list=new ArrayList();}
        if (${table.id}_NOTE.value.contains('notes-')) list.add('loaded');
        for each (var part in list) ${table.id}_NOTE.value=part;`,
      });
    },
    async (store, id, { root, document, table }) => {
      const result = await store.startExecution(id, root.id, {
        ...launch,
        requestId: randomUUID(),
      });
      expect(result.status, result.error).toBe('completed');
      const list = document.functions.find((fn) => fn.type === 'XF100')!;
      const page = store.applicationList(id, list.id, {});
      expect(page.total).toBe(100);
      expect(page.records.length).toBeGreaterThan(0);
      for (const row of page.records) expect(row.values[table.id + '.NOTE']).toBe('loaded');
    },
  );
});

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
  ["instance.executeScript('yield 1')", 'Web未対応のNashorn構文: yield statement'],
  [
    `instance.executeScript(${JSON.stringify(`eval("function f(x) (x*2);")`)})`,
    'Nashorn構文を含む eval',
  ],
  [
    "instance.executeScript({toString:function(){throw Error('hook ran');}})",
    'requires one primitive string',
  ],
  ["instance.executeScript('', 'extra')", 'requires one primitive string'],
  ["Java.from(['not a Java Collection'])", 'requires a registered Collection'],
  ['new java.util.HashSet().add(1)', 'HashSet supports String, Boolean and null'],
  ['for each (var x in new java.util.HashSet()) {}', 'HashSet property enumeration'],
  ['for each (var x in instance.parmMap.keySet()) {}', 'Map view property enumeration'],
  ['with (new JavaImporter(java.math)) { new BigDecimal(1.1); }', 'BigDecimal constructor'],
  ["with (new JavaImporter(java.math)) { new BigDecimal('1e10000'); }", 'BigDecimal scale limit'],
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
