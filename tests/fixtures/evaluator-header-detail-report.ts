import { newDetail, newField, newFunction, newTable } from '@xtea/model';
import { evaluatorReportFixture } from './evaluator-report';
import { reportRule } from './report-pdf';

/** Actual XF390 header + independent same-table blocks; legacy projection uses block one. */
export function evaluatorHeaderDetailReportFixture(
  prefix = 'BlockEvaluator',
  legacy = false,
  location: 'header' | 'detail' = 'header',
) {
  const f = evaluatorReportFixture(prefix);
  f.report.type = 'XF390';
  const lines = newTable(prefix + '_Lines', 'Report lines');
  lines.fields = [
    { ...newField('OWNER', 'Owner'), nullable: false },
    { ...newField('SEQ', 'Sequence'), type: 'SMALLINT', nullable: false },
    newField('TEXT', 'Text'),
    newField('REF', 'Reference'),
  ];
  lines.keys = [{ type: 'PK', fields: ['OWNER', 'SEQ'] }];
  lines.attributes.DetailRowNumberAuto = 'T';
  lines.references = [
    {
      id: 'party',
      target: f.lookup.id,
      alias: 'party',
      fields: [lines.id + '.REF'],
      targetFields: ['CODE'],
      displayFields: ['LABEL'],
      enforce: false,
      attributes: { Optional: 'T' },
    },
  ];
  const first = newDetail('first', f.table, lines);
  first.headerFields = ['KEY'];
  first.keyFields = ['OWNER', 'SEQ'];
  first.attributes = { FontID: 'BODY', FontSize: '10' };
  first.columns = [
    {
      source: lines.id + '.TEXT',
      caption: 'Evaluated line',
      visible: true,
      options: '',
      attributes: { Width: '70' },
    },
    {
      source: 'party.LABEL',
      caption: 'Party',
      visible: true,
      options: '',
      attributes: { Width: '30' },
    },
  ];
  const second = { ...structuredClone(first), id: 'second', name: 'Independent copy' };
  f.report.details = legacy ? [first] : [first, second];
  // Header CRUD action is moved to detail phases by tests when required.
  // Check that the Evaluator's own script context can use shared functions even
  // though the report keeps declarations in its separate retained Bindings.
  const shared = 'function evaluatorQuantity(value) { return value+1; }';
  f.document.scripts.push(reportRule('shared', 'ScriptFunctions', '', shared));
  // Source-less native export carries System scripts as native root attributes.
  f.document.attributes.ScriptFunctions = shared;
  f.work.scripts[0]!.text =
    `if(evaluatorQuantity(2)!==3) throw Error('event helper');
     var eventPrivate={cell:${f.work.id}_CODE};` + f.work.scripts[0]!.text;
  f.work.scripts[1]!.text =
    `if(eventPrivate.cell!==${f.work.id}_CODE) throw Error('nested event declarations leaked');` +
    f.work.scripts[1]!.text;
  f.table.scripts.find((s) => s.id === 'evaluator')!.text = f.table.scripts
    .find((s) => s.id === 'evaluator')!
    .text.replace(
      "var mode=instance.parmMap.get('MODE') || 'save';",
      `var mode=instance.parmMap.get('MODE') || 'save';
    evaluatorQuantity=function(){return -1;};
    var manual=instance.createTableEvaluator('${f.work.id}');
    manual.evalScript('shared helper', "this.${f.work.id}_QTY.value=evaluatorQuantity(6);if(this.instance!==instance) throw Error('this.instance');this.privateMemo={count:1};function memo(){return privateMemo.count;}if(this.memo!==memo) throw Error('this declaration');");
    if(manual.getValueOf('${f.work.id}_QTY')!==7 || evaluatorQuantity()!==-1) throw Error('shared evaluator helper/caller isolation');
    var sibling=instance.createTableEvaluator('${f.work.id}');
    sibling.evalScript('sibling declarations', 'if(this.privateMemo!==undefined || typeof privateMemo!=="undefined" || typeof memo!=="undefined") throw Error("sibling leaked");this.privateMemo=99;');`,
    )
    .replace(
      "instance.returnMap.put('COUNT',count);",
      `manual.evalScript('retained after wait/failure', 'if(memo()!==1 || this.privateMemo!==privateMemo || this.instance!==instance || this.${f.work.id}_QTY.value!==7) throw Error("Evaluator state lost");privateMemo.count++;');
       sibling.evalScript('sibling after wait/failure', 'if(privateMemo!==99 || typeof memo!=="undefined") throw Error("sibling overwritten");');
       if(evaluatorQuantity()!==-1 || typeof privateMemo!=='undefined' || typeof memo!=='undefined') throw Error('caller declarations overwritten');
       instance.returnMap.put('COUNT',count);`,
    );
  const l = lines.id;
  lines.scripts = [
    reportRule(
      'bindings',
      'AR',
      'AR()',
      `
    if(instance.getFunctionID()==='${f.report.id}' && instance.getFieldObjectByID('${l}','TEXT')===${l}_TEXT) {
      var held=typeof held==='undefined'?${l}_TEXT:held;
      var header=instance.getVariant('reportHeader');
      if(held!==${l}_TEXT || party_LABEL===header) throw Error('block binding identity');
      if(instance.getFieldObjectByID('${l}','TEXT')!==held) throw Error('report field lookup');
      var previous=instance.getVariant('previousBlock');
      if(previous && previous===held) throw Error('blocks share fields');
      var local=instance.createTableEvaluator('${l}');
      local.setValueOf('${l}_TEXT','evaluator');
      local.evalScript('same detail binding', "if(${l}_TEXT.value!=='evaluator') throw Error('detail shadow');");
      if(${l}_TEXT!==held || instance.getFieldObjectByID('${l}','TEXT')!==held) throw Error('detail restore');
      instance.setVariant('previousBlock',held);
      ${l}_TEXT.value='Detail restored';
      instance.returnMap.put('BLOCKS',(instance.returnMap.get('BLOCKS')||0)+1);
    }
  `,
    ),
  ];
  f.table.scripts.push(
    reportRule('headerIdentity', 'AR', 'AR()', "instance.setVariant('reportHeader',party_LABEL);"),
  );
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    `instance.callFunction('${f.report.id}')`,
    `
    var line=instance.createTableOperator('Insert','${l}');
    line.setValueOf('OWNER','one');line.setValueOf('SEQ',1);line.setValueOf('TEXT','Stored line');line.setValueOf('REF','P');line.execute();
    instance.callFunction('${f.report.id}')`,
  );
  if (location === 'detail') {
    const action = f.table.scripts.find((s) => s.id === 'evaluator')!;
    f.table.scripts = f.table.scripts.filter((s) => s !== action);
    // Native legacy root Function scripts also run for the header, so use the
    // physical detail table rule as the owner in both definition formats.
    lines.scripts.unshift({
      ...action,
      text: `if(!instance.getVariant('detailAction')) {
      instance.setVariant('detailAction',true);
      ${action.text.replace('var callerField=' + f.table.id + '_KEY', 'var callerField=' + l + '_TEXT').replaceAll(f.table.id + '_KEY!==callerField', l + '_TEXT!==callerField')}
    }`,
    });
  }
  f.document.tables.push(lines);
  f.document.functions.push(
    newFunction(prefix + '_LinesEdit', lines, 'XF200'),
    newFunction(prefix + '_LinesList', lines, 'XF100'),
  );
  return { ...f, lines, first, second, legacy, location };
}
