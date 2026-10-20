import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDetail, newDocument, newField, newFunction, newTable } from '@xtea/model';
import { ProjectStore } from './index';
import { reportRule } from '../../../tests/fixtures/report-pdf';

// Native XFTableEvaluator.java:161–179: each Evaluator has persistent Bindings,
// not the caller's global object, while retaining the same Instance/transaction.
for (const caller of ['XF000', 'XF290', 'XF390'] as const)
  test(`RV-S08-1020-01 ${caller}: shared helper cannot overwrite caller; sibling declarations stay independent through nested calls and waits`, async () => {
    const document = newDocument('runtime', 'Isolated' + caller, 'Evaluator bindings');
    const table = newTable('ArbitraryValues', 'Values');
    table.fields = [{ ...newField('ID', 'Key'), nullable: false }, newField('VALUE', 'Value')];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    const fn = newFunction('InvokeBindings', table, caller);
    if (caller === 'XF000') fn.table = '';
    else {
      fn.attributes = { PageSize: 'A5', Margins: '20;20;20;20' };
      fn.phrases = [
        {
          id: 'body',
          attributes: {
            Block: 'PARAGRAPH',
            Value: '&Text(Bindings retained)',
            FontID: 'BODY',
            FontSize: '10',
          },
        },
      ];
      document.editorSystem = {
        format: 1,
        subDBs: [],
        printFonts: [
          {
            id: 'BODY',
            attributes: { ID: 'BODY', PDFFontName: 'Helvetica', PDFEncoding: 'Cp1252' },
          },
        ],
      };
    }
    if (caller === 'XF390') {
      const line = newTable('IndependentLines', 'Lines');
      line.fields = [newField('OWNER', 'Owner'), newField('N', 'Number')];
      line.keys = [{ type: 'PK', fields: ['OWNER', 'N'] }];
      document.tables.push(line);
      fn.details = [
        {
          ...newDetail('block', table, line),
          name: 'Block',
          table: line.id,
          headerFields: ['ID'],
          keyFields: ['OWNER', 'N'],
          columns: [
            {
              source: line.id + '.N',
              caption: 'Number',
              visible: true,
              options: '',
              attributes: { Width: '100' },
            },
          ],
          scripts: [],
          attributes: { FontID: 'BODY', FontSize: '10' },
        },
      ];
    }
    document.scripts = [
      reportRule('shared', 'ScriptFunctions', '', 'function helper(){return 1;}'),
    ];
    const child = newFunction('WaitForBindings', table, 'XF000');
    child.table = '';
    child.scripts = [
      reportRule(
        'wait',
        'execute',
        '',
        `
      helper=function(){return 3;};
      var childEvaluator=instance.createTableEvaluator('${table.id}');
      childEvaluator.evalScript('child', 'var privateState="child";0;');
      if(helper()!==3 || typeof privateState!=='undefined') throw Error('child caller polluted');
      var dialog=session.getOptionDialog();dialog.addOption('Resume isolated bindings');dialog.request('Evaluator binding wait');
      childEvaluator.evalScript('child retained', 'if(privateState!=="child") throw Error("child lost binding");');
      if(helper()!==3) throw Error('child helper overwritten after wait');
    `,
      ),
    ];
    const nestedScript = `
      privateState.count++;
      var nested=instance.createTableEvaluator('${table.id}');
      nested.evalScript('inner', ${JSON.stringify('if(typeof privateState!=="undefined") throw Error("nested leaked"); var privateState=99;')});
      if(localHelper()!==2 || implicitState!=="first") throw Error("outer overwritten");
      instance.callFunction('${child.id}');
      if(localHelper()!==2) throw Error("wait lost state");
    `;
    const script = `
      helper=function(){return 2;};
      var first=instance.createTableEvaluator('${table.id}');
      first.evalScript('probe','0;');
      if(helper()!==2) throw Error('caller helper overwritten');
      first.evalScript('declare', 'var privateState={count:1}; function localHelper(){return privateState.count;} implicitState="first";');
      var sibling=instance.createTableEvaluator('${table.id}');
      sibling.evalScript('sibling', 'if(typeof privateState!=="undefined" || typeof localHelper!=="undefined" || typeof implicitState!=="undefined") throw Error("sibling leaked"); var privateState={count:40}; implicitState="sibling";');
      first.evalScript('nested', ${JSON.stringify(nestedScript)});
      sibling.evalScript('sibling retained', 'if(privateState.count!==40 || implicitState!=="sibling") throw Error("sibling changed");');
      var caught=false;
      try { first.evalScript('caught', 'privateState.count++;throw Error("expected binding failure");'); }
      catch(error) { caught=error.message.includes('expected binding failure'); }
      if(!caught) throw Error('missing expected failure');
      first.evalScript('after', 'if(localHelper()!==3 || helper()!==1) throw Error("retained helper");');
      if(helper()!==2 || typeof privateState!=='undefined' || typeof implicitState!=='undefined' || typeof localHelper!=='undefined') throw Error('caller declarations polluted');
      instance.returnMap.put('VALUE',helper());
    `;
    fn.scripts = [
      reportRule(
        'bindings',
        caller === 'XF000' ? 'execute' : 'AR',
        caller === 'XF000' ? '' : 'AR()',
        script,
      ),
    ];
    const seed = newFunction('SeedBindingRow', table, 'XF200');
    document.tables.unshift(table);
    document.functions = [fn, child, seed];
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binding-')));
    const id = store.create({ name: caller }).id;
    store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
    store.applyApplication(id, 1, document.id);
    if (caller !== 'XF000')
      store.writeApplicationRecord(id, seed.id, 'create', {
        definitionRevision: 1,
        values: { ID: 'one', VALUE: 'stored' },
      });
    const waiting = await store.startExecution(
      id,
      fn.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { ID: 'one' } },
      'owner',
    );
    expect(waiting.status, waiting.error).toBe('waiting');
    expect(waiting.pending?.dialog.title).toBe('Evaluator binding wait');
    expect(store.executionState(id, waiting.id, 'owner')).toEqual(waiting);
    const done = await store.replyExecution(
      id,
      waiting.id,
      { stepId: waiting.pending!.stepId, cancel: false, values: {}, choice: 0 },
      'owner',
    );
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.VALUE).toBe(2);
    expect(done.outputs?.length ?? 0).toBe(caller === 'XF000' ? 0 : 1);
  });
