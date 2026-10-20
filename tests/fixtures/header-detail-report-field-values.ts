import { newField, newFunction } from '@xtea/model';
import { headerDetailReportFixture } from './header-detail-report';
import { reportRule } from './report-pdf';

/** S03: one shared fixture for the real retained owner and browser restoration. */
export function headerDetailReportFieldValuesFixture(
  prefix = 'Report390Values',
  alternate = false,
) {
  const f = headerDetailReportFixture(prefix, alternate, 3);
  const h = f.table.id,
    d = f.lines.id;
  f.table.fields.push(
    { ...newField('COUNT', 'Count'), type: 'INTEGER' },
    { ...newField('STAMP', 'Header timestamp'), type: 'TIMESTAMP' },
  );
  f.lines.fields.push(
    { ...newField('STAMP', 'Detail timestamp'), type: 'TIMESTAMP' },
    { ...newField('TRACE', 'Read type'), virtual: true, attributes: { TypeOptions: 'VIRTUAL' } },
  );
  f.lookup.fields.push(
    { ...newField('SCORE', 'Score'), type: 'INTEGER' },
    { ...newField('RATE', 'Rate'), type: 'DECIMAL', size: 10, scale: 2 },
    { ...newField('STAMP', 'Reference timestamp'), type: 'TIMESTAMP' },
    {
      ...newField('V', 'Reference virtual'),
      virtual: true,
      attributes: { TypeOptions: 'VIRTUAL' },
    },
  );
  f.lines.references[0]!.displayFields.push('SCORE', 'RATE', 'STAMP', 'V');
  f.first.columns[0]!.attributes!.Width = '55';
  f.first.columns.push(
    {
      source: 'unit.SCORE',
      caption: 'Score',
      options: '',
      visible: true,
      attributes: { Width: '12' },
    },
    {
      source: d + '.STAMP',
      caption: 'Timestamp',
      options: '',
      visible: true,
      attributes: { Width: '48' },
    },
    {
      source: d + '.TRACE',
      caption: 'Read type',
      options: '',
      visible: true,
      attributes: { Width: '65' },
    },
  );
  f.report.attributes.PageSize = 'A4';
  const copy = structuredClone(f.first);
  copy.id = 'repeat';
  copy.name = 'Separate binding';
  f.report.details = [f.first, copy, f.second];
  f.report.phrases![1]!.attributes.Value = `&Text(HEADER=)&DataSource(${h}.COUNT)&Text( / )&DataSource(${h}.STAMP)`;
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "row.setValueOf('TITLE','Uncommitted record')",
    "row.setValueOf('COUNT',12);row.setValueOf('STAMP','2026-10-20 12:34:56');row.setValueOf('TITLE','Uncommitted record')",
  )
    .replace("i===1?'9007199254740993':'1'", "i===1?null:i===2?'0':'9007199254740993'")
    .replace(
      "line.setValueOf('PRICE','1.25')",
      "line.setValueOf('PRICE',i===1?null:i===2?'0':'999999999.12');line.setValueOf('STAMP','2026-10-20 12:34:56')",
    )
    .replace("line.setValueOf('LOOKUP','P')", "line.setValueOf('LOOKUP',i===2?'missing':'P')")
    .replace(
      "insert.setValueOf('LABEL','Reference party')",
      "insert.setValueOf('STAMP','2026-10-20 01:02:03');insert.setValueOf('LABEL','Reference party')",
    );
  const child = newFunction(prefix + '_Child', f.table, 'XF000');
  child.table = '';
  child.scripts = [
    reportRule(
      'wait',
      'execute',
      '',
      `
    var dialog=session.getOptionDialog();dialog.addOption('Return');dialog.request('S03 child wait');
    instance.returnMap.put('CHILD','ok');
  `,
    ),
  ];
  f.document.functions.push(child);
  f.table.scripts = [
    reportRule(
      'init',
      'BR',
      '',
      `
      if(instance.getVariant('header')) throw Error('invocation leaked');
      instance.setVariant('header',${h}_COUNT);instance.setVariant('blocks',[]);instance.setVariant('hidden',[]);
    `,
    ),
    reportRule(
      'header',
      'AR',
      'AR()',
      `
      var header=${h}_COUNT;
      if(header!==instance.getVariant('header') || header.value!==12 || header.oldValue!==12 || header.valueChanged) throw Error('header physical/current/old');
      header.setOldValue('invalid ignored');header.setValue('1,234.0');
      if(header.value!==1234 || header.oldValue!==1234 || header.valueChanged || ${h}_STAMP.value!=='2026/10/20 12:34:56') throw Error('header component semantics');
      var wait=session.getOptionDialog();wait.addOption('Continue');wait.request('S03 header wait');
      if(header!==${h}_COUNT || header.value!==1234 || header.oldValue!==1234) throw Error('header detached');
    `,
    ),
  ];
  f.lines.scripts = [
    reportRule(
      'init',
      'BR',
      '',
      `
      var held=typeof held==='undefined'?${d}_QTY:held;
      var rowCount=typeof rowCount==='undefined'?0:rowCount;rowCount++;
      if(held!==${d}_QTY || held.value!==0 || held.oldValue!==0 || held.valueChanged || unit_SCORE.value!==0) throw Error('row initialization/lifetime');
      if(${h}_COUNT!==instance.getVariant('header') || ${h}_COUNT.value!==1234) throw Error('inherited header');
      if(rowCount===1) {
        var blocks=instance.getVariant('blocks');if(blocks.indexOf(held)>=0) throw Error('block leaked');blocks.push(held);instance.getVariant('hidden').push(${d}_SEQ);
      }
      ${d}_TRACE.setValue('virtual survives');
    `,
    ),
    reportRule(
      'primary',
      'AR',
      'BR()',
      `
      var seq=${d}_SEQ.value, n=${d}_QTY, price=${d}_PRICE;
      var expected=seq===1?'0':seq===2?0:9007199254740992;
      if(n!==held || n.value!==expected || n.oldValue!==expected || n.valueChanged) throw Error('detail read numeric type: '+typeof n.value+':'+n.value);
      if(price.value!==(seq===1?'0.0':seq===2?0:999999999.12)) throw Error('detail FLOAT NULL/zero');
      if(${d}_STAMP.value!=='2026-10-20 12:34:56') throw Error('detail timestamp changed');
      if(${d}_TRACE.value!=='virtual survives') throw Error('virtual overwritten');
      n.setOldValue('invalid ignored');
      if(n.oldValue!==expected || n.valueChanged) throw Error('detail old setter not noop');
      ${d}_TRACE.value='ROW'+seq+' '+typeof n.value+'/'+typeof price.value;
      ${d}_TEXT.value='Row '+seq;
      if(seq===1 && instance.getVariant('blocks').length===1) {
        var wait=session.getOptionDialog();wait.addOption('Continue');wait.request('S03 detail wait');
        var result=session.executeFunction('${child.id}',instance.parmMap);
        if(result.get('CHILD')!=='ok' || held!==${d}_QTY || held.value!=='0' || held.oldValue!=='0' || held.valueChanged) throw Error('child/wait snapshot');
      }
    `,
    ),
    reportRule(
      'beforeReference',
      'AR',
      'BR(unit)',
      `
      if(unit_RATE.value!==0 || unit_STAMP.value!=='' || unit_V.value!=='') throw Error('reference row initialization leaked');
      unit_V.value='reference virtual';
    `,
    ),
    reportRule(
      'reference',
      'AR',
      'AR(unit)',
      `
      if(unit_SCORE.value!=='0' || unit_SCORE.oldValue!=='0' || unit_SCORE.valueChanged) throw Error('reference NULL type');
      unit_SCORE.setOldValue(88);if(unit_SCORE.value!=='0' || unit_SCORE.oldValue!=='0') throw Error('reference old setter');
      if(unit_RATE.value!=='0.0' || unit_RATE.oldValue!=='0.0' || unit_RATE.valueChanged) throw Error('reference FLOAT NULL type');
      if(unit_STAMP.value!=='2026-10-20 01:02:03' || unit_STAMP.oldValue!==unit_STAMP.value) throw Error('reference timestamp component conversion');
      if(unit_V.value!=='reference virtual' || unit_V.oldValue!==unit_V.value || unit_V.valueChanged) throw Error('reference virtual overwritten');
    `,
    ),
    reportRule(
      'after',
      'AR',
      'AR()',
      `
      if(${d}_SEQ.value===2 && (unit_SCORE.value!==0 || unit_SCORE.oldValue!==0 || unit_RATE.value!==0 || unit_STAMP.value!=='')) throw Error('missing reference must keep initialized numeric object');
      if(unit_V.value!=='reference virtual') throw Error('missing reference cleared BR value');
    `,
    ),
  ];
  f.notes.scripts = [
    reportRule(
      'last',
      'BR',
      '',
      `
    var blocks=instance.getVariant('blocks');
    if(blocks.length!==2 || blocks[0]===blocks[1]) throw Error('independent blocks');
    // Source sorted emission replays visible values through setters. Read NULL string becomes Long zero.
    for(var i=0;i<blocks.length;i++) {
      if(blocks[i].value!==0 || blocks[i].oldValue!==0 || blocks[i].valueChanged) throw Error('sorted replay origin');
      if(instance.getVariant('hidden')[i].value!==3) throw Error('hidden column replayed with visible sorted values');
    }
    if(instance.parmMap.get('FAIL')) throw Error('S03 late rollback');
  `,
    ),
  ];
  for (const table of [f.table, f.lines, f.notes])
    for (const script of table.scripts)
      script.text = `if(instance.getFunctionID()==='${f.report.id}') { ${script.text}\n }`;
  f.document.functions
    .find((fn) => fn.id === prefix + '_LinesList')!
    .columns.push({ source: d + '.STAMP', caption: 'Timestamp', options: '', visible: true });
  return { ...f, child };
}
