import { newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import { rowAdditionFixture } from './detail-row-add';

/** Newly available owners, with application definitions rather than runtime special cases. */
export function retainedOwnerLifetimeFixture(prefix = 'OwnerLifetime', alternate = false) {
  const f = rowAdditionFixture(prefix, alternate);
  const script = (event: string, phase: string, text: string): ModelScript => ({
    id: event + phase,
    name: '',
    event,
    phase,
    text,
    attributes: {},
  });
  const log = newTable(prefix + '_LOG', '呼出の記録');
  log.fields = [{ ...newField('ID', '記録番号'), nullable: false }, newField('TEXT', '記録内容')];
  log.keys = [{ type: 'PK', fields: ['ID'] }];
  const grandchild = newFunction(prefix + '_LOG_EDIT', log, 'XF200');
  grandchild.name = '保持する孫';
  const logs = newFunction(prefix + '_LOG_LIST', log, 'XF100');
  const batch = newFunction(prefix + '_BATCH', f.header, 'XF110');
  batch.name = '保持する一括一覧';
  batch.attributes.InitialListing = 'T';
  const controller = newFunction(prefix + '_CONTROL', log, 'XF000');
  controller.scripts = [
    script(
      'execute',
      '',
      `
      var before=instance.createTableOperator('Insert','${log.id}');
      before.addValue('ID','before'); before.execute();
      var held={marker:'retained'}; instance.setVariant('held',held);
      var input=session.getInputDialog(); var inputField=input.addField('保持する回答','KANJI');
      input.request('共通ownerの入力');
      var answer=inputField.getValue();
      instance.parmMap.clear(); instance.callFunction('${grandchild.id}');
      if(held!==instance.getVariant('held')) throw Error('controller VM replaced');
      instance.returnMap.put('RETURN_CODE','00');
      instance.returnMap.put('RETURN_MESSAGE',String(answer)+' / retained');
    `,
    ),
  ];
  // Each owner's read holds a real field object, oldValue, variant and lexical local
  // over both supported script dialogs and a child invocation on the common stack.
  const read = script(
    'AR',
    'BR()',
    `
    if(!instance.getVariant('read')) {
      instance.setVariant('read',true);
      var field=${f.header.id}_TITLE; var old=field.oldValue;
      var held={field:field}; instance.setVariant('held',held);
      instance.parmMap.put('MARKER','parent');
      instance.callFunction('${controller.id}');
      if(field!==${f.header.id}_TITLE || field.oldValue!==old || old!=='before') throw Error('owner field lost');
      if(held!==instance.getVariant('held')) throw Error('owner variant lost');
      field.value='before / resumed';
      instance.returnMap.put('RESUMED','once');
    }
  `,
  );
  batch.scripts = [structuredClone(read)];
  f.edit.scripts = [structuredClone(read)];
  f.document.tables.push(log);
  f.document.functions.push(batch, controller, grandchild, logs);
  f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [batch.id, f.edit.id] }];
  return { ...f, script, log, logs, grandchild, controller, batch };
}

export type AggregateCancellationPath = 'row-input' | 'row-call' | 'reload' | 'check' | 'save';

/** Cancellation follows a real child checkpoint; later DB/session effects remain pending. */
export function configureAggregateCancellation(
  f: ReturnType<typeof retainedOwnerLifetimeFixture>,
  path: AggregateCancellationPath,
  invalidKey = false,
) {
  const root = newFunction(f.edit.id + '_ROOT', f.header, 'XF000');
  root.scripts = [
    f.script(
      'execute',
      '',
      `var held={marker:'root'}; instance.setVariant('held',held); instance.callFunction('${f.edit.id}');
       if(held!==instance.getVariant('held')) throw Error('root replaced');
       instance.returnMap.put('ROOT_RESUMED','once');`,
    ),
  ];
  f.document.functions.push(root);
  f.child.scripts[0]!.text = `
    var input=session.getInputDialog(); input.request('cancel owner after child wait');
    instance.returnMap.put('RETURN_CODE','00');
  `;
  const cancel = `
    var field=${f.header.id}_TITLE; var old=field.oldValue;
    ${path === 'row-call' ? `instance.callFunction('${f.child.id}');` : "var input=session.getInputDialog(); input.request('cancel owner after rule wait');"}
    if(field!==${f.header.id}_TITLE || field.oldValue!==old) throw Error('owner scope replaced');
    session.setAttribute('CancelEffect','discard');
    instance.cancelWithMessage('aggregate parent cancelled');
  `;
  f.edit.scripts = [
    f.script(
      'AR',
      'BR()',
      `
      if(!instance.getVariant('checkpoint')) {
        instance.setVariant('checkpoint',true);
        session.setAttribute('Checkpoint','kept');
        instance.parmMap.clear(); instance.callFunction('${f.grandchild.id}');
        var after=instance.createTableEvaluator('${f.log.id}');
        after.setValueOf('${f.log.id}_ID','after'); after.setValueOf('${f.log.id}_TEXT','uncommitted');
        if(after.insert(false)!==1) throw Error('pending insert missing');
        session.setAttribute('AfterCheckpoint','discard');
      } ${path === 'reload' ? `else { ${cancel} }` : ''}
    `,
    ),
    ...(['check', 'save'].includes(path)
      ? [f.script('BU', 'AR()', `if(${f.header.id}_TITLE.value==='unsaved') { ${cancel} }`)]
      : []),
  ];
  f.edit.details[0]!.scripts = path.startsWith('row-')
    ? [
        f.script(
          'BC',
          'AR()',
          `var rowField=${f.detail.id}_LABEL; var rowOld=rowField.oldValue;
           ${cancel}
           if(rowField!==${f.detail.id}_LABEL || rowField.oldValue!==rowOld) throw Error('row scope replaced');
           ${f.detail.id}_${f.code}.value='${invalidKey ? '' : f.code === 'DAY' ? '2026-10-01' : 'X'}';
           ${f.detail.id}_${f.version}.value='${f.version === 'SLOT' ? 'AM' : '1'}';
           ${invalidKey ? "throw Error('BC failure after cancellation');" : ''}`,
        ),
      ]
    : [];
  return root;
}
