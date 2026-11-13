import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { newFunction, type ExecutionState } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { headerDetailReportFixture } from '../../../tests/fixtures/header-detail-report';
import { legacyHeaderDetailXml } from '../../../tests/fixtures/header-detail-report-legacy';
import { inspectPdf, spacedPdfText } from '../../../tests/fixtures/pdf-inspection';
import { reportRule } from '../../../tests/fixtures/report-pdf';

function setup(
  alternate: boolean,
  count: number,
  change: (f: ReturnType<typeof headerDetailReportFixture>) => void,
) {
  const f = headerDetailReportFixture(alternate ? 'Inspection' : 'Dispatch', alternate, count);
  change(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-r24-')));
  const id = store.create({ name: 'Output lifetime' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = () =>
    store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
  const output = (s: ExecutionState) => store.executionOutput(id, s.id, s.outputs![0]!.id, 'owner');
  return { ...f, store, id, start, output };
}

for (const alternate of [false, true]) {
  test(`R24 paired legacy/modern actual PDF data and formatting are equivalent (${alternate})`, async () => {
    const fixture = headerDetailReportFixture(alternate ? 'Archive' : 'Ledger', alternate, 3);
    fixture.report.details = [fixture.first];
    fixture.first.name = '';
    // The legacy clone explicitly blanks caption formatting.
    fixture.first.attributes.CaptionFontStyle = '';
    const render = async (legacy: boolean) => {
      const { bundle, sources } = importLegacyFiles({
        name: 'Paired',
        files: [
          {
            name: 'paired.xeaf',
            base64: Buffer.from(
              legacy
                ? legacyHeaderDetailXml(fixture.document)
                : exportRuntimeFunctionsXml(fixture.document),
            ).toString('base64'),
          },
        ],
      });
      const definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
      );
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-r24-pair-')));
      const id = store.create({ name: 'Paired' }).id;
      store.saveApplication(id, 0, definition);
      store.applyApplication(id, 1, definition.documents[0]!.id);
      const state = await store.startExecution(
        id,
        fixture.root.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
      expect(state.status, state.error).toBe('completed');
      return inspectPdf(store.executionOutput(id, state.id, state.outputs![0]!.id, 'owner').bytes);
    };
    const modern = await render(false),
      legacy = await render(true);
    expect(legacy.text).toBe(modern.text);
    expect(legacy.operators).toEqual(modern.operators);
    expect(legacy.sizes).toEqual(modern.sizes);
  });
}

test('R24 exact header/detail phases, initialized missing references, independent same-table scopes and retained guest identities across child/dialog waits', async () => {
  const f = setup(false, 3, (f) => {
    f.report.phrases!.at(-1)!.attributes.Value = '&DataSource(party.LABEL)';
    f.lines.references[0]!.alias = 'party';
    f.first.columns[1]!.source = 'party.LABEL';
    f.first.attributes.OrderBy = 'party.LABEL(A);' + f.lines.id + '.SEQ(D)';
    f.report.details = [f.first, { ...structuredClone(f.first), id: 'again', name: 'SECOND COPY' }];
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "line.setValueOf('LOOKUP','P')",
      "line.setValueOf('LOOKUP',i===1?'P':i===2?'missing':'')",
    );
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      'insert.execute();',
      `insert.execute(); var blank=instance.createTableOperator('Insert','${f.lookup.id}');blank.setValueOf('CODE','');blank.setValueOf('LABEL','Blank key found');blank.execute();`,
    );
    const child = newFunction('DialogChild', f.table, 'XF000');
    child.table = '';
    child.scripts = [
      reportRule(
        'child',
        'execute',
        '',
        "var dialog=session.getOptionDialog();dialog.addOption('Continue');dialog.request('Retained block'); instance.returnMap.put('CHILD','ok');",
      ),
    ];
    f.document.functions.push(child);
    f.document.scripts.push(
      reportRule(
        'helpers',
        'ScriptFunctions',
        '',
        `var helperCount=(typeof helperCount==='undefined'?0:helperCount)+1; function mark(value){instance.getVariant('trace').push(value);}`,
      ),
    );
    f.table.scripts = [
      reportRule(
        'H0',
        'BR',
        '',
        `var privateHeader=42; implicit=99; if(instance.returnMap.containsKey('FILE_NAME'))throw Error('file stamped before header'); instance.setVariant('trace',[]); mark('H.BR:'+${f.table.id}_KEY.value); instance.setVariant('headerParty',party_LABEL); if(instance.getFieldObjectByID('party','CODE')!==null)throw Error('lookup materialized undeclared reference field');`,
      ),
      reportRule('H1', 'AR', 'BR()', "mark('H.BR()');"),
      reportRule(
        'H2',
        'AR',
        'BR(party)',
        "mark('H.BR(party)');party_LABEL.value='header prepared';",
      ),
      reportRule('H3', 'AR', 'AR(party)', "mark('H.AR(party):'+party_LABEL.value);"),
      reportRule(
        'H4',
        'AR',
        'AR()',
        "mark('H.AR()'); instance.setVariant('headerPrimary'," + f.table.id + '_KEY);',
      ),
    ];
    f.lines.scripts = [
      reportRule(
        'D0',
        'BR',
        '',
        `
        if(typeof privateHeader!=='undefined')throw Error('header variable leaked');
        if(!/^report-.*\\.pdf$/.test(instance.returnMap.get('FILE_NAME')))throw Error('file not stamped before detail');
        var count=typeof count==='undefined'?0:count; count++;
        implicit=typeof implicit==='undefined'?1:implicit+1;
        if(implicit!==count)throw Error('implicit binding leaked: '+implicit+'/'+count);
        var heldCell=typeof heldCell==='undefined'?${f.lines.id}_TEXT:heldCell;
        var heldParm=typeof heldParm==='undefined'?instance.parmMap:heldParm;
        var heldReturn=typeof heldReturn==='undefined'?instance.returnMap:heldReturn;
        if(heldCell!==${f.lines.id}_TEXT || heldParm!==instance.parmMap || heldReturn!==instance.returnMap)throw Error('identity reset');
        if(instance.getFieldObjectByID('${f.lines.id}','TEXT')!==heldCell || instance.getFieldObjectByID('party','LABEL')!==party_LABEL)throw Error('lookup scope');
        if(party_LABEL===instance.getVariant('headerParty'))throw Error('colliding alias inherited');
        if(instance.getFieldObjectByID('party','CODE')!==null)throw Error('detail lookup materialized field');
        if(!${f.lines.id}_SEQ.isKey() || ${f.lines.id}_TEXT.isKey())throw Error('column key metadata');
        if(${f.lines.id}_TEXT.value!=='' || party_LABEL.value!=='' || ${f.lines.id}_QTY.value!==0 || party_LABEL.getColor()!=='black')throw Error('row not initialized');
        if(!instance.getVariant('headerPrimary').isFieldOnPrimaryTable())throw Error('inherited header metadata changed');
        mark('D'+count+'.BR');
        if(count===1){
          var previous=instance.getVariant('firstBlockCell');
          if(previous===heldCell)throw Error('blocks share columns');
          if(previous && previous.value!=='Row 1 / Reference party')throw Error('buffered output did not update retained columns');
          instance.setVariant('firstBlockCell',heldCell);
          var result=session.executeFunction('DialogChild',instance.parmMap);
          if(result.get('CHILD')!=='ok' || heldCell!==${f.lines.id}_TEXT || heldParm!==instance.parmMap || heldReturn!==instance.returnMap)throw Error('resume identity');
        }
      `,
      ),
      reportRule('D1', 'AR', 'BR()', `mark('D'+count+'.BR():'+${f.lines.id}_SEQ.value);`),
      reportRule(
        'D2',
        'AR',
        'BR(party)',
        "mark('D'+count+'.BR(party)');party_LABEL.value='Prepared missing';party_LABEL.setColor('red');",
      ),
      reportRule('D3', 'AR', 'AR(party)', "mark('D'+count+'.AR(party):'+party_LABEL.value);"),
      reportRule(
        'D4',
        'AR',
        'AR()',
        `mark('D'+count+'.AR()');${f.lines.id}_TEXT.value='Row '+count+' / '+party_LABEL.value; instance.returnMap.put('TRACE',instance.getVariant('trace').join('|'));instance.returnMap.put('HELPERS',helperCount); instance.getVariant('headerParty').value='HEADER changed'; instance.getVariant('headerParty').setColor('red');`,
      ),
      { ...reportRule('held', 'BR', '', "throw Error('held ran');"), attributes: { Hold: 'T' } },
    ];
  });
  let state = await f.start();
  for (let block = 0; block < 2; block++) {
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending!.dialog.title).toBe('Retained block');
    expect(state.outputs).toBeUndefined();
    expect(() =>
      f.store.replyExecution(
        f.id,
        state.id,
        { stepId: state.pending!.stepId, values: {}, cancel: false },
        'foreign',
      ),
    ).toThrow();
    const reply = { stepId: state.pending!.stepId, values: {}, cancel: false, choice: 0 };
    const next = await f.store.replyExecution(f.id, state.id, reply, 'owner');
    expect(await f.store.replyExecution(f.id, state.id, reply, 'owner')).toEqual(next);
    state = next;
  }
  expect(state.status, state.error).toBe('completed');
  const blockTrace =
    'D1.BR|D1.BR():1|D1.BR(party)|D1.AR(party):Reference party|D1.AR()|D2.BR|D2.BR():2|D2.BR(party)|D2.AR()|D3.BR|D3.BR():3|D3.BR(party)|D3.AR(party):Blank key found|D3.AR()';
  expect(state.result?.TRACE).toBe(
    'H.BR:one|H.BR()|H.BR(party)|H.AR(party):Reference party|H.AR()|' +
      blockTrace +
      '|' +
      blockTrace,
  );
  // Shared script text is appended after each actual rule eval (native :1257–77).
  expect(state.result?.HELPERS).toBe(13);
  const pdf = await inspectPdf(f.output(state).bytes);
  for (const text of [
    'Row 1 / Reference party',
    'Row 2 / Prepared missing',
    'Row 3 / Blank key found',
    'SECOND COPY',
  ])
    expect(spacedPdfText(pdf)).toContain(text);
  expect(pdf.text).toContain('HEADER changed');
  expect(pdf.operators.join('\n')).toContain('1 0 0 rg');
  expect(pdf.text.indexOf('Row 3')).toBeLessThan(pdf.text.indexOf('Row 2'));
  expect(pdf.text.indexOf('Row 2')).toBeLessThan(pdf.text.indexOf('Row 1'));
  // A new invocation must not retain block globals, columns or variants.
  let repeated = await f.store.startExecution(
    f.id,
    f.report.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { KEY: 'one' } },
    'owner',
  );
  for (let block = 0; block < 2; block++) {
    expect(repeated.status, repeated.error).toBe('waiting');
    repeated = await f.store.replyExecution(
      f.id,
      repeated.id,
      { stepId: repeated.pending!.stepId, values: {}, cancel: false, choice: 0 },
      'owner',
    );
  }
  expect(repeated.status, repeated.error).toBe('completed');
  expect(repeated.result?.TRACE).toBe(state.result?.TRACE);
  expect((await inspectPdf(f.output(repeated).bytes)).text).toBe(pdf.text);
});

test.each(['commit-error', 'rollback-success', 'cancel', 'return99'] as const)(
  'R24 %s: durable checkpoints, close returns and actual publication',
  async (kind) => {
    const f = setup(false, 1, (f) => {
      f.report.details = [f.first];
      f.first.attributes.OrderBy = f.lines.id + '.SEQ';
      const text =
        kind === 'commit-error'
          ? "instance.commit(); throw Error('after checkpoint');"
          : kind === 'rollback-success'
            ? 'instance.rollback();'
            : kind === 'cancel'
              ? "instance.cancelWithMessage('stop');"
              : "instance.returnMap.put('RETURN_CODE','99');";
      f.lines.scripts.push(reportRule('effect', 'BR', '', text));
      if (kind === 'return99')
        f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
          `instance.callFunction('${f.report.id}')`,
          `instance.commit();instance.callFunction('${f.report.id}')`,
        );
    });
    const state = await f.start();
    if (kind === 'commit-error') {
      // XF390:188–201,493–507 returns99 but cannot undo an earlier commit.
      expect(state.status).toBe('completed');
      expect(state.result?.RETURN_CODE).toBe('99');
      expect(state.logs.join('\n')).toContain('after checkpoint');
      expect(state.outputs ?? []).toEqual([]);
      expect(state.commits).toBe(1);
      expect(f.store.applicationList(f.id, 'Dispatch_List', {}, 'owner').total).toBe(1);
    } else {
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.RETURN_CODE).toBe(
        kind === 'cancel' ? '01' : kind === 'return99' ? '99' : '00',
      );
      if (kind === 'cancel' || kind === 'return99') {
        expect(state.outputs).toHaveLength(kind === 'cancel' ? 1 : 0);
        if (kind === 'cancel') {
          const pdf = await inspectPdf(f.output(state).bytes);
          expect(pdf.text).toContain('Item 1');
          expect(pdf.text).toContain('END OF REPORT');
        }
        expect(f.store.applicationList(f.id, 'Dispatch_List', {}, 'owner').total).toBe(1);
        if (kind === 'return99') {
          // Rejected parent output is discarded; a direct normal99 still renders.
          const direct = await f.store.startExecution(
            f.id,
            f.report.id,
            { requestId: randomUUID(), definitionRevision: 1, parameters: { KEY: 'one' } },
            'owner',
          );
          expect(direct.status, direct.error).toBe('completed');
          expect(direct.result?.RETURN_CODE).toBe('99');
          expect(direct.commits).toBe(0);
          expect((await inspectPdf(f.output(direct).bytes)).text).toContain('Item 1');
        }
      } else {
        expect(state.outputs).toHaveLength(1);
        const pdf = await inspectPdf(f.output(state).bytes);
        expect(pdf.text).toContain('Item 1');
        expect(pdf.text).toContain('END OF REPORT');
        expect(f.store.applicationList(f.id, 'Dispatch_List', {}, 'owner').total).toBe(0);
      }
    }
  },
);

// XF390:179–185 checks isClosing only before PDF creation. :835–870 and
// :939–1017 do not stop rows/blocks/output after cancelWithMessage in a detail.
for (const stage of ['header', 'first detail', 'second detail'] as const)
  for (const phase of ['BR', 'AR()'] as const)
    test(`R24 ${stage} ${phase} native cancel: code01, stage-specific PDF and complete remaining rows/blocks`, async () => {
      const f = setup(false, 2, (f) => {
        f.table.scripts.push(
          reportRule('trace-init', 'BR', '', "instance.setVariant('trace',[]);"),
        );
        for (const [table, key, label] of [
          [f.lines, 'SEQ', 'L'],
          [f.notes, 'N', 'N'],
        ] as const)
          table.scripts.push(
            reportRule(
              'trace-' + label,
              'AR',
              'AR()',
              `instance.getVariant('trace').push('${label}'+${table.id}_${key}.value);instance.returnMap.put('TRACE',instance.getVariant('trace').join('|'));`,
            ),
          );
        const owner = stage === 'header' ? f.report : stage === 'first detail' ? f.lines : f.notes;
        owner.scripts.push(
          reportRule(
            'native-cancel',
            phase === 'BR' ? 'BR' : 'AR',
            phase === 'BR' ? '' : phase,
            "instance.cancelWithMessage('native stage cancellation');",
          ),
        );
      });
      const verify = async (state: ExecutionState) => {
        expect(state.status, state.error).toBe('completed');
        expect(state.result?.RETURN_CODE).toBe('01');
        expect(state.outputs).toHaveLength(stage === 'header' ? 0 : 1);
        if (stage === 'header') {
          expect(state.result?.TRACE).toBeUndefined();
          expect(state.result).not.toHaveProperty('FILE_NAME');
        } else {
          expect(state.result?.TRACE).toBe('L1|L2|N1');
          expect(state.result?.FILE_NAME).toMatch(/\.pdf$/);
          const pdf = await inspectPdf(f.output(state).bytes);
          for (const text of ['Item 1', 'Item 2', 'Selected note', 'END OF REPORT'])
            expect(pdf.text).toContain(text);
          expect(pdf.text.indexOf('Selected note')).toBeLessThan(pdf.text.indexOf('END OF REPORT'));
        }
      };
      const common = await f.start();
      await verify(common);
      expect(common.commits).toBe(1);
      expect(f.store.applicationList(f.id, 'Dispatch_List', {}, 'owner').total).toBe(1);
      const direct = await f.store.startExecution(
        f.id,
        f.report.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: { KEY: 'one' } },
        'owner',
      );
      await verify(direct);
    });

test.each(['error', 'external'] as const)(
  'R24 detail native cancel then %s still aborts pending work and publishes no PDF',
  async (ending) => {
    const f = setup(false, 2, (f) => {
      f.lines.scripts.push(
        reportRule(
          'cancel-then-abort',
          'AR',
          'AR()',
          `instance.cancelWithMessage('native detail cancel');
          ${ending === 'error' ? "throw Error('real failure after cancel');" : "session.getOptionDialog().request('External stop after native cancel');"}`,
        ),
      );
    });
    let state = await f.start();
    if (ending === 'external') {
      expect(state.pending?.dialog.title).toBe('External stop after native cancel');
      state = await f.store.cancelExecution(f.id, state.id, 'owner');
      expect(state.status).toBe('cancelled');
    } else {
      expect(state.status).toBe('completed');
      expect(state.result?.RETURN_CODE).toBe('99');
      expect(state.logs.join('\n')).toContain('real failure after cancel');
    }
    expect(state.outputs ?? []).toEqual([]);
    expect(state.commits).toBe(0);
    expect(f.store.applicationList(f.id, 'Dispatch_List', {}, 'owner').total).toBe(0);
  },
);

for (const lookup of ['missing', '']) {
  test(`R24 header missing/nullable reference ${JSON.stringify(lookup)} retains BR assignments; empty blocks fire no row events`, async () => {
    const f = setup(false, 0, (f) => {
      f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
        "row.setValueOf('LOOKUP','P')",
        `row.setValueOf('LOOKUP','${lookup}')`,
      );
      f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
        'insert.execute();',
        `insert.execute();var blank=instance.createTableOperator('Insert','${f.lookup.id}');blank.setValueOf('CODE','');blank.setValueOf('LABEL','must be skipped');blank.execute();`,
      );
      f.table.scripts[2]!.text += "party_LABEL.value='Header prepared';";
      f.lines.scripts.push(reportRule('must-not-run', 'BR', '', "throw Error('empty block BR');"));
      f.report.details = [f.first];
    });
    const state = await f.start();
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.EVENTS).toBe('BR|BR()|BR(party)|AR()');
    expect((await inspectPdf(f.output(state).bytes)).text).toContain('Header prepared');
  });
}

test('R24 instance.callFunction replaces the live return Map, preserves held old Maps/parameter aliases and does not resurrect a removed FILE_NAME', async () => {
  const f = setup(false, 2, (f) => {
    const child = newFunction('MapChild', f.table, 'XF000');
    child.table = '';
    child.scripts = [
      reportRule(
        'child',
        'execute',
        '',
        "instance.parmMap.get('shared').n++;instance.returnMap.remove('FILE_NAME');instance.returnMap.put('CHILD','replacement');",
      ),
    ];
    f.document.functions.push(child);
    f.lines.scripts = [
      reportRule(
        'map-lifetime',
        'AR',
        'AR()',
        `
      var count=typeof count==='undefined'?0:count;count++;
      if(count===1){
        var oldReturn=instance.returnMap;var parm=instance.parmMap;var object={n:0};
        parm.put('shared',object);oldReturn.put('OLD','held');
        instance.callFunction('MapChild');
        var replacement=instance.returnMap;
      }
      if(instance.parmMap!==parm || parm.get('shared')!==object || object.n!==1)throw Error('parameter aliases replaced');
      if(instance.returnMap!==replacement || replacement===oldReturn || oldReturn.get('OLD')!=='held' || replacement.get('CHILD')!=='replacement')throw Error('return Map lifetime');
      var original=${f.lines.id}_TEXT;
      ${f.lines.id}_TEXT=party_LABEL;
      if(instance.getFieldObjectByID('${f.lines.id}','TEXT')!==party_LABEL)throw Error('lookup ignored binding replacement');
      ${f.lines.id}_TEXT=original;
      instance.executeScript("var dynamicCount=typeof dynamicCount==='undefined'?1:dynamicCount+1;instance.returnMap.put('DYNAMIC',dynamicCount);");
      instance.executeScript("throw Error('detail Internal Script must use its first successful compiled text');");
      if(dynamicCount!==count*2)throw Error('dynamic script used another binding');
      instance.returnMap.put('ROWS',count);
    `,
      ),
    ];
    f.report.details = [f.first];
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({ CHILD: 'replacement', ROWS: 2, DYNAMIC: 4 });
  expect(state.result).not.toHaveProperty('FILE_NAME');
  expect(state.result).not.toHaveProperty('OLD');
  expect((await inspectPdf(f.output(state).bytes)).text).toContain('Item 1');
});
