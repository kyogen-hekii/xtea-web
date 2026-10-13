import { inputDialogCallerFixture } from './input-dialog-callers';
import { executionFixture } from './execution';

/** Normal 99 is a returned map, not an explicit rollback or a script exception. */
export function inputCancelReviewFixture(owner: 'atomic' | 'preview', prefix: string) {
  const f = inputDialogCallerFixture(owner === 'atomic' ? 'XF000' : 'XF110', prefix);
  f.prompt.scripts[0]!.text = `
    for(var action of ['commit','rollback']) {
      var denied=false;try{instance[action]();}catch(e){denied=String(e).includes('${owner === 'atomic' ? 'TableEvaluator' : '入力確認中'}');}
      if(!denied)throw Error('explicit checkpoint escaped owner');
    }
    var op=instance.createTableOperator('Insert','${f.effects.id}');op.setValueOf('ID',2);
    op.setValueOf('VALUE',99);op.setValueOf('TEXT','child only');op.execute();
    session.setAttribute('CancelledPromptEffect','discard');
    var d=session.getInputDialog();var text=d.addField('Cancel value','ALPHA');text.setSize(40);
    text.setValue(instance.parmMap.get('CODE'));
    if(d.request('Normal cancel child')!==-1)throw Error('expected child cancellation');
    instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('CODE','must not GET');
    if(instance.parmMap.get('CODE')==='menu')instance.returnMap.put('RETURN_TO','MENU');
  `;
  if (owner === 'preview')
    f.caller.scripts[0]!.text = `
    if(${f.batch.table.id}_COUNT.value===12) {
      session.setAttribute('PreviewParent','pending');
      var d=session.getInputDialog();var code=d.addField('Rule code','ALPHA',0,'code');code.setSize(40);code.setValue('Before');
      code.setPrompter('${f.prompt.id}','code','CODE','CODE','code');d.setMessage('Preview parent message');
      var status=d.request('Preview mutation input');
      instance.returnMap.put('REQUEST',status);instance.returnMap.put('CODE',code.getValue());
    }
  `;
  return f;
}

/** Exact Long envelopes are revived as boxes before registration, never JS Numbers. */
export function inputLongReviewFixture(prefix: string) {
  const f = executionFixture(prefix);
  const parameters = {
    FIRST: { $xteaLong: '9007199254740993' },
    SECOND: { $xteaLong: '9007199254740995' },
  };
  f.root.scripts[0]!.text = `
    var first=instance.parmMap.get('FIRST');var second=instance.parmMap.get('SECOND');
    if(typeof first!=='object' || String(first)!=='9007199254740993' || String(second)!=='9007199254740995')
      throw Error('Long registration lost exact values');
    var d=session.getInputDialog();var trigger=d.addField('Long trigger','ALPHA',0,'trigger');
    var list=d.addField('Long choice','LISTBOX',1,'choice');
    list.addItem('First Long',first);list.addItem('Second Long',second);
    var texts=d.addField('Long text choice','LISTBOX',1,'textChoice');
    texts.addItem('First text',String(first));texts.addItem('Second text',String(second));
    var next=d.addField('Next Long','LISTBOX',-1,'next');next.addItem('Next',second);
    trigger.setPrompter('${f.child.id}','choice;next','VALUE;NEXT','VALUE;VALUE','choice;textChoice');
    var held={field:list,first,second};instance.setVariant('held',held);
    d.request('Long parent');
    if(list.getValue()!==second || list.getItem()!=='Second Long' || texts.getValue()!==String(second) || instance.getVariant('held')!==held)
      throw Error('exact Long GET or original candidate/VM identity lost');
    d.request('Long repeat');
    if(list.getValue()!==second || held.field!==list || instance.getVariant('held')!==held)
      throw Error('restored Long candidate identity lost');
    instance.returnMap.put('LONG',list.getValue());instance.returnMap.put('LABEL',list.getItem());
    instance.returnMap.put('TEXT',texts.getValue());
  `;
  f.child.scripts[0]!.text = `
    var value=instance.parmMap.get('VALUE');var next=instance.parmMap.get('NEXT');
    if(typeof value!=='object' || !['9007199254740993','9007199254740995'].includes(String(value)) || typeof next!=='object' || String(next)!=='9007199254740995')
      throw Error('exact Long PUT lost');
    instance.setVariant('heldLong',value);
    var d=session.getInputDialog();var text=d.addField('Long child value','ALPHA');text.setSize(20);text.setValue(String(value));
    var status=d.request('Long child');
    if(instance.parmMap.get('VALUE')!==value || instance.getVariant('heldLong')!==value)
      throw Error('retained child Long identity lost');
    if(status===-1)instance.returnMap.put('RETURN_CODE','99');
    else instance.returnMap.put('VALUE',next);
  `;
  return { ...f, parameters };
}

/** JSON candidates cross the retained prompt boundary, then resolve to original guest items. */
export function inputObjectReviewFixture(prefix: string) {
  const f = executionFixture(prefix);
  f.root.scripts[0]!.text = `
    var d=session.getInputDialog();var trigger=d.addField('Object trigger','ALPHA',0,'trigger');
    var list=d.addField('Object choice','LISTBOX',1,'choice');
    var first={code:7,parts:[false,0,'']};var second={code:8,parts:[false,0,'']};
    list.addItem('First object',first);list.addItem('Second object',second);
    trigger.setPrompter('${f.child.id}','choice','VALUE','VALUE','choice');
    var held={field:list};instance.setVariant('held',held);
    d.request('Object parent');
    if(list.getValue()!==second || list.getItem()!=='Second object' || instance.getVariant('held')!==held)
      throw Error('object candidate identity or VM lost');
    d.request('Object repeat');
    if(list.getValue()!==second)throw Error('restored object candidate identity lost');
    instance.returnMap.put('OBJECT',list.getValue());instance.returnMap.put('LABEL',list.getItem());
  `;
  f.child.scripts[0]!.text = `
    var value=instance.parmMap.get('VALUE');
    if(!value || ![7,8].includes(value.code) || value.parts[0]!==false || value.parts[1]!==0 || value.parts[2]!=='')
      throw Error('object PUT lost');
    var d=session.getInputDialog();d.setMessage('Received '+JSON.stringify(value));
    var text=d.addField('Object child code','ALPHA');text.setValue(String(value.code));
    if(d.request('Object child')===-1)instance.returnMap.put('RETURN_CODE','99');
    else instance.returnMap.put('VALUE',{parts:[false,0,''],code:8});
  `;
  return f;
}
