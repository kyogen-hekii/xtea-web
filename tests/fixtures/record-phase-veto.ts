import { newField, newFunction, newTable } from '@xtea/model';
import { recordExecutionFixture } from './record-execution';
import { reportRule } from './report-pdf';

export type RecordVetoOperation = 'create' | 'update' | 'delete';
export const recordVetoPhases = ['BR()', 'BR(zed)', 'AR(zed)', 'BR(alpha)', 'AR(alpha)'];

/** XF200:1331–1389,4436–4456: each phase counts AFTER all of its scripts. */
export function recordPhaseVetoFixture(
  operation: RecordVetoOperation = 'update',
  phase = 'BR()',
  samePhase = false,
  waits = false,
) {
  const f = recordExecutionFixture('PhaseVeto');
  const lookup = newTable('VetoLookup', 'Lookup');
  lookup.fields = [{ ...newField('CODE', 'Code'), nullable: false }, newField('LABEL', 'Label')];
  lookup.keys = [{ type: 'PK', fields: ['CODE'] }];
  const lookupEdit = newFunction('VetoLookupEdit', lookup, 'XF200');
  f.document.tables.push(lookup);
  f.document.functions.push(lookupEdit);
  for (const id of ['LOOKUP', 'NEXT']) {
    f.table.fields.push({ ...newField(id, id), nullable: false });
    f.form.fields.push({ source: f.table.id + '.' + id, caption: id, options: '', visible: true });
  }
  f.table.references = ['zed', 'alpha'].map((alias, i) => ({
    id: alias,
    alias,
    target: lookup.id,
    fields: [f.table.id + (i ? '.NEXT' : '.LOOKUP')],
    targetFields: ['CODE'],
    displayFields: ['LABEL'],
    enforce: false,
    attributes: {},
  }));
  for (const alias of ['zed', 'alpha'])
    f.form.fields.push({ source: alias + '.LABEL', caption: alias, options: '', visible: true });
  const event = operation === 'create' ? 'BC' : operation === 'update' ? 'BU' : 'BD';
  const field = f.table.id + '_TITLE';
  const trace = f.table.id + '_TRACE';
  const condition =
    operation === 'delete'
      ? field + ".value==='reject' && instance.parmMap.get('ALLOW_DELETE')!=='yes'"
      : field + ".value==='reject'";
  const log = (stage: string) => `${trace}.value+='${event}/${stage}|';`;
  f.table.scripts = [];
  f.form.scripts = [];
  for (const stage of [...recordVetoPhases, 'AR()']) {
    let text = (stage === 'BR()' ? `${trace}.value='';` : '') + log(stage);
    text += `if(instance.getFieldObjectByID('${f.table.id}','TITLE')!==${field})throw Error('field binding lost');`;
    if (stage === phase) {
      text += `if(${condition})${field}.setError('phase veto ${event}/${stage}');`;
      if (waits)
        text += `if(${condition}){var d=session.getOptionDialog();d.addOption('Continue');d.request('Veto continuation');${log('resumed')}}`;
      // The attempted write must roll back even if a later phase clears its veto.
      text += `if(${operation === 'delete' ? 'true' : "['reject','corrected'].indexOf(" + field + '.value)>=0'}){var effect=instance.createTableOperator('Insert','${f.log.id}');effect.setValueOf('ID','BEFORE');effect.setValueOf('TEXT','${event}');effect.execute();}`;
    }
    f.table.scripts.push(reportRule('table-' + stage, event, stage, text));
    if (stage === (samePhase ? phase : 'AR()'))
      f.form.scripts.push(
        reportRule(
          'clear',
          event,
          stage,
          `${field}.setError(false);${trace}.value+='clear|';` +
            (operation === 'delete' ? "instance.parmMap.put('ALLOW_DELETE','yes');" : ''),
        ),
      );
  }
  f.table.scripts.push(
    reportRule(
      'after',
      'A' + event.slice(1),
      '',
      `${trace}.value+='AFTER|';instance.setVariant('afterCount',(instance.getVariant('afterCount')||0)+1);instance.returnMap.put('AFTER_COUNT',instance.getVariant('afterCount'));instance.returnMap.put('TRACE',${trace}.value);var effect=instance.createTableOperator('Insert','${f.log.id}');effect.setValueOf('ID','AFTER');effect.setValueOf('TEXT','${event}');effect.execute();`,
    ),
  );
  f.document.menus = [{ id: 'main', name: 'Main', functions: [f.form.id] }];
  const values = {
    ID: operation === 'create' ? 'B' : 'A',
    TITLE: 'reject',
    LOOKUP: 'P',
    NEXT: 'Q',
  };
  const expectedTrace = (waited = false, after = false) =>
    [...recordVetoPhases, 'AR()']
      .map(
        (stage) =>
          event +
          '/' +
          stage +
          '|' +
          (waited && stage === phase ? event + '/resumed|' : '') +
          (stage === (samePhase ? phase : 'AR()') ? 'clear|' : ''),
      )
      .join('') + (after ? 'AFTER|' : '');
  return { ...f, lookup, lookupEdit, operation, event, values, expectedTrace };
}
