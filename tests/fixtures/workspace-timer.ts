import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { newFunction, type ApplicationDefinition } from '@xtea/model';
import { executionFixture } from './execution';

export function workspaceTimerFixture(imported = false) {
  const f = executionFixture('WorkspaceTimer');
  const edit = f.document.functions.find(({ type }) => type === 'XF200')!;
  const probe = newFunction('WorkspaceTimer_Probe', f.table, 'XF000');
  probe.table = '';
  const put = (id: number, value: string) => `{
    var op=instance.createTableOperator('Update','${f.table.id}');
    op.addKeyValue('ID',${id});op.setValueOf('NOTE','${value}');
    if(op.execute()!==1) throw Error('update count');
  }`;
  const read = `function note(id) {
    var op=instance.createTableOperator('Select','${f.table.id}');op.addKeyValue('ID',id);
    return op.next()?String(op.getValueOf('NOTE')):'missing';
  }`;
  f.root.attributes.TimerOption = '';
  f.root.scripts[0]!.text = `
    const result=session.executeFunction('${f.child.id}',instance.parmMap);
    instance.returnMap.put('CHILD',result.get('RETURN_CODE'));
    instance.returnMap.put('MODAL',note(1));
    instance.returnMap.put('SESSION',session.getSessionID());
    ${read}`;
  f.child.attributes.TimerOption = 'REPEAT(00:00,23:59,2)';
  f.child.scripts[0]!.text = `
    const n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    if(n===1) {
      ${put(1, 'A')}
      if(instance.createTableOperator('Select','MISSING')!==null) throw Error('expected null');
      session.setAttribute('SIGNAL',note(1));
      ${put(1, 'B')}
    } else {
      session.setAttribute('TICKS',String(n));
      session.setAttribute('HIDDEN',note(1));
      session.setAttribute('SEEN_ROOT',session.getAttribute('NEXT'));
      session.setAttribute('TIMER_SESSION',session.getSessionID());
      const mode=instance.parmMap.get('TIMER_MODE');
      if(mode==='independent') {
        const outside=session.createTableOperator('Select','${f.table.id}');outside.addKeyValue('ID',1);
        if(!outside.next()) throw Error('independent row missing');
        session.setAttribute('INDEPENDENT',String(outside.getValueOf('NOTE')));
        const write=session.createTableOperator('Update','${f.table.id}');write.addKeyValue('ID',2);write.setValueOf('NOTE','Independent');
        if(write.execute()!==1) throw Error('independent count');
      }
      if(mode!=='independent') ${put(1, 'Repeat')}
      if(mode==='commit') {instance.commit();session.setAttribute('RECEIPT','yes');}
    }
    ${read}`;
  probe.scripts = [
    {
      ...f.root.scripts[0]!,
      id: 'probe',
      text: `
    const mode=instance.parmMap.get('MODE');
    if(mode==='rewind') instance.rollback();
    if(mode==='peer') { ${put(2, 'Peer')} instance.commit(); }
    if(mode==='conflict') { ${put(1, 'Peer')} instance.commit(); }
    if(mode==='next') session.setAttribute('NEXT','root');
    for(const k of ['TICKS','HIDDEN','SEEN_ROOT','SIGNAL','TIMER_SESSION']) instance.returnMap.put(k,session.getAttribute(k));
    instance.returnMap.put('NOTE',note(1));
    instance.returnMap.put('SESSION',session.getSessionID());
    if(mode==='commit') instance.commit();
    ${read}`,
    },
  ];
  f.document.functions.push(probe);
  f.document.menus[0]!.functions.push(probe.id);
  let definition: ApplicationDefinition = f.definition;
  if (imported) {
    const xml = exportRuntimeFunctionsXml(f.document);
    const { bundle, sources } = importLegacyFiles({
      name: 'timer.xeaf',
      files: [{ name: 'timer.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
    );
  }
  return {
    definition,
    document: definition.documents[0]!,
    root: f.root,
    child: f.child,
    edit,
    probe,
    table: f.table,
  };
}
