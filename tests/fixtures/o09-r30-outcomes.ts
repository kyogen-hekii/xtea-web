import { newDocument, newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';

export type R30Outcome = 'normal' | 'failure' | 'cancel' | 'conflict';

/** Dedicated R30 content. Both routes run the same definitions without script substitution. */
export function o09R30Outcomes(imported: boolean) {
  const document = newDocument('runtime', 'R30Audit', 'Argument and return Map audit');
  const records = newTable('R30_RECORDS', 'Records');
  const events = newTable('R30_EVENTS', 'Ordered effects');
  records.fields = [
    { ...newField('ID', 'ID'), size: 8, nullable: false },
    { ...newField('LABEL', 'Label'), size: 32, nullable: false },
  ];
  events.fields = [
    { ...newField('ID', 'Order'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('LABEL', 'Event'), size: 32, nullable: false },
  ];
  records.keys = events.keys = [{ type: 'PK', fields: ['ID'] }];
  const root = newFunction('R30_ROOT', records, 'XF000');
  const echo = newFunction('R30_ECHO', records, 'XF000');
  const fail = newFunction('R30_FAIL', records, 'XF000');
  const form = newFunction('R30_FORM', records, 'XF200');
  root.table = echo.table = fail.table = '';
  const rule = (name: string, event: string, phase: string, text: string): ModelScript => ({
    id: name,
    name,
    event,
    phase,
    text,
    attributes: {},
  });
  const log = (id: number, label: string) => `{
    var entry=instance.createTableOperator('Insert','${events.id}');
    entry.setValueOf('ID',${id});entry.setValueOf('LABEL','${label}');entry.execute();
  }`;
  root.scripts = [
    rule(
      'audit caller',
      'execute',
      '',
      `
    var p=instance.getParmMap(), old=instance.getReturnMap(), kind=p.get('AUDIT_CASE');
    var held={value:1}, nested=new p.constructor({HELD:held}), live=p.keySet(), long=p.get('EXACT_LONG');
    p.put('HELD',held);p.put('NESTED',nested);p.put('INITIAL_MESSAGE','Open the audit record');
    if(kind!=='conflict') {${log(10, 'caller checkpoint')}instance.commit();${log(20, 'caller pending')}}
    if(kind==='failure') {
      instance.callFunction('${fail.id}');
      if(instance.returnMap.get('RETURN_CODE')==='99')throw Error('Child failure crossed the call boundary');
      throw Error('R30 invalid Map should not return normally');
    }
    var echo=session.executeFunction('${echo.id}',p);
    if(instance.returnMap!==old || old.containsKey('ECHO') || echo.get('ECHO')!=='echo' ||
       echo.get('NESTED')!==nested || p.get('SESSION_EDIT')!=='visible' || held.value!==2)throw Error('Session Map transfer');
    var noResult=instance.callFunction('${form.id}'), adopted=instance.getReturnMap();
    if(noResult!==undefined || adopted===old || !live.contains('SESSION_EDIT') || live.contains('INITIAL_MESSAGE') ||
       adopted.get('INITIAL_MESSAGE')!=='Open the audit record' || p.get('NESTED')!==nested ||
       adopted.get('NESTED')!==nested || nested.get('HELD')!==held || held.value!==3 ||
       adopted.get('EXACT_LONG')!==long || adopted.get('ZERO')!==0 || adopted.get('EMPTY')!=='' ||
       !adopted.containsKey('NULL_VALUE') || adopted.get('NULL_VALUE')!==null || adopted.containsKey('REMOVED'))throw Error('Instance Map transfer');
    if(kind!=='conflict') {${log(50, 'caller resumed')}instance.commit();}
    instance.returnMap=new p.constructor({RETURN_CODE:adopted.get('RETURN_CODE'),MODE:adopted.get('INSTANCE_MODE'),
      ZERO:adopted.get('ZERO'),EMPTY:adopted.get('EMPTY'),NULL_VALUE:adopted.get('NULL_VALUE'),
      EXACT_LONG:long,HELD_VALUE:held.value,SESSION_EDIT:p.get('SESSION_EDIT'),CALLER_RESUMED:true});
  `,
    ),
  ];
  echo.scripts = [
    rule(
      'session Map echo',
      'execute',
      '',
      `
    var p=instance.getParmMap(), r=instance.getReturnMap(), sample=new p.constructor();
    sample.put(0,'first');sample.put(0.0,'same number');sample.put('0','string key');
    if(sample.size()!==2 || sample.get(Number(0))!=='same number' || sample.get('0')!=='string key')throw Error('ADR0007 numeric keys');
    if(p.get('NESTED').get('HELD')!==p.get('HELD') || r===p || r.get('HELD')!==p.get('HELD'))throw Error('Map shallow copy');
    p.get('HELD').value=2;p.put('SESSION_EDIT','visible');r.put('ECHO','echo');
  `,
    ),
  ];
  fail.scripts = [
    rule(
      'invalid returned Map',
      'execute',
      '',
      `
    ${log(30, 'invalid child pending')}
    var option=session.getOptionDialog();option.addOption('Continue');option.request('After the child write');
    if(instance.parmMap.get('FAULT')==='throw')throw Error('R30 exception after child write');
    instance.returnMap.put(4,'cannot cross into the caller');
  `,
    ),
  ];
  records.scripts = [
    rule(
      'child read',
      'AR',
      'BR()',
      `
      var p=instance.getParmMap(), r=instance.getReturnMap();
      if(p.containsKey('AUDIT_CASE')) {
        if(p.get('HELD')!==p.get('NESTED').get('HELD') || p.get('HELD').value!==2 || r.get('REMOVED')!=='remove me')throw Error('Child Map input');
        p.get('HELD').value=3;r.remove('REMOVED');r.put('ZERO',0);r.put('EMPTY','');r.put('NULL_VALUE',null);
        if(p.get('AUDIT_CASE')!=='conflict')${log(30, 'child read')}
      }
    `,
    ),
    rule(
      'child update',
      'AU',
      '',
      `if(instance.getParmMap().containsKey('AUDIT_CASE'))${log(40, 'child update')}`,
    ),
  ];
  document.tables = [records, events];
  document.functions = [root, echo, fail, form];
  if (!imported)
    return {
      definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
      document,
      records,
      events,
      root,
      echo,
      fail,
      form,
    };
  const { bundle, sources } = importLegacyFiles({
    name: 'R30 imported audit',
    files: [
      {
        name: 'r30-audit.xeaf',
        base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
      },
    ],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
  );
  return {
    definition,
    document: definition.documents[0]!,
    records,
    events,
    root,
    echo,
    fail,
    form,
  };
}
