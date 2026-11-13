import reference from '../../docs/inventory/driver-record-reference.json';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { recordRuleCallFixture } from './record-rule-call';
import { newFunction } from '@xtea/model';
export { reference as ruleCallReference };
export function o09RuleCall(imported: boolean, scenario: string) {
  const native = reference.binary.xf200RuleCalls.find((c) => c.case === scenario);
  if (!native) throw Error('Missing captured rule call ' + scenario);
  const f = recordRuleCallFixture('RetainedCall'),
    caller = newFunction('RetainedCaller', f.table, 'XF000');
  f.child.id = 'CHILD'; // Same input function ID as the captured native caller.
  caller.table = '';
  caller.fields = [];
  caller.columns = [];
  caller.filters = [];
  f.document.functions.push(
    caller,
    newFunction('RetainedRows', f.table, 'XF100'),
    newFunction('RetainedLog', f.log, 'XF100'),
  );
  f.log.fields.find((field) => field.id === 'ID')!.type = 'INTEGER';
  f.log.fields.find((field) => field.id === 'ID')!.size = 8;
  f.table.fields.find((field) => field.id === 'TRACE')!.size = 4000;
  caller.scripts = [
    f.script(
      'execute',
      '',
      `var op=instance.createTableOperator('Insert','${f.log.id}');op.addValue('ID',7);op.execute();instance.parmMap.put('ID','A');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('${f.form.id}');instance.rollback();`,
    ),
  ];
  f.form.scripts = [
    f.script(
      'AR',
      'AR()',
      `var field=${f.table.id}_LABEL;instance.setVariant('held',field);field.setValue('draft');instance.returnMap.put('PARENT_ONLY','old');instance.parmMap.clear();instance.parmMap.put('ID','source');var functionID='${f.child.id}',called={function:functionID,parameters:instance.parmMap.toJSON()};instance.callFunction(functionID);${f.table.id}_TRACE.value=JSON.stringify({call:called,returnMap:instance.returnMap.toJSON(),value:field.getValue(),oldValue:field.getOldValue(),sameField:instance.getVariant('held')===field,resumed:'after child'});`,
    ),
  ];
  f.child.type = 'XF000';
  f.child.table = '';
  f.child.fields = [];
  f.child.columns = [];
  f.child.filters = [];
  f.child.scripts = [
    f.script(
      'execute',
      '',
      `if(instance.parmMap.get('ID')!=='source'||instance.parmMap.size()!==1)throw Error('child input');${scenario === 'commit' ? `var op=instance.createTableOperator('Insert','${f.log.id}');op.addValue('ID',8);op.execute();instance.commit();` : ''}instance.returnMap.clear();instance.returnMap.put('RETURN_CODE','${native.returnMap.RETURN_CODE}');instance.returnMap.put('VALUE','child value');`,
    ),
  ];
  let document = f.document;
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Retained original call input',
      files: [
        {
          name: 'call.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
        },
      ],
    });
    document = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    ).documents[0]!;
  }
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    root: caller.id,
    form: f.form.id,
    child: f.child.id,
    table: f.table.id,
    log: f.log.id,
    source: f.table.id + '.',
    native,
  };
}
