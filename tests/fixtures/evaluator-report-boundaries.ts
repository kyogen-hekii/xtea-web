import { newField, newTable } from '@xtea/model';
import { reportFixture, reportRule } from './report-pdf';

/** Review regressions exercise the shared Evaluator through a real XF290 owner. */
export function evaluatorBoundaryReportFixture(
  type: 'INTEGER' | 'SMALLINT' | 'BIGINT',
  prefix = 'Boundary',
) {
  const f = reportFixture(prefix);
  const target = newTable(prefix + '_Zero', 'Numeric zero target');
  target.fields = [
    { ...newField('KEY', 'Key'), type: 'INTEGER', nullable: false },
    newField('NAME', 'Name'),
  ];
  target.keys = [{ type: 'PK', fields: ['KEY'] }];
  const detail = newTable(prefix + '_Detail', 'Auto detail');
  detail.attributes = { DetailRowNumberAuto: 'T', UpdateCounter: '*NONE' };
  detail.fields = [
    { ...newField('PARENT', 'Parent'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('ROW', 'Row'), type, size: 8, nullable: false },
    { ...newField('LINK', 'Link'), type: 'INTEGER', nullable: false },
  ];
  detail.keys = [{ type: 'PK', fields: ['PARENT', 'ROW'] }];
  detail.references = [
    {
      id: 'zero',
      alias: 'zero',
      target: target.id,
      fields: ['LINK'],
      targetFields: ['KEY'],
      displayFields: ['NAME'],
      enforce: true,
      attributes: {},
    },
  ];
  for (const event of ['BC', 'AR'])
    detail.scripts.push(
      reportRule(
        event + '_zero',
        event,
        'AR(zero)',
        `
      if(zero_NAME.value!=='Zero found') throw Error('zero reference event value');
      instance.setVariant('ZERO_EVENTS',instance.getVariant('ZERO_EVENTS')+'${event}|');
    `,
      ),
    );
  const d = detail.id;
  f.table.scripts.push(
    reportRule(
      'reviewBoundaries',
      'AR',
      'AR()',
      `
    if(instance.getFunctionID()==='${f.report.id}') {
      var ev=instance.createTableEvaluator('${d}');
      if(ev.getDetailRowNoID()!=='ROW' || !ev.getFieldOf('${d}_ROW').isAutoDetailRowNumber() || ev.getFieldOf('${d}_ROW').getBasicType()!=='INTEGER')
        throw Error('integer-basic detail metadata');
      instance.setVariant('ZERO_EVENTS','');
      for(var parent of ['A','A','B','A']) {
        ev.setValueOf('${d}_PARENT',parent);ev.setValueOf('${d}_LINK',0);
        if(ev.insert(true)!==0 || ev.getFieldOf('${d}_LINK').isError() || ev.getValueOf('zero_NAME')!=='Zero found') throw Error('zero preview');
        if(ev.insert()!==1) throw Error('integer-basic detail insert');
      }
      var sql=ev.getSQLToGetLastDetailRowNumberValue();
      if(!sql.includes('ORDER BY "ROW" DESC')) throw Error('detail diagnostic');
      var read=instance.createTableEvaluator('${d}');read.addKeyValue('PARENT','A');read.setOrderBy('ROW');
      var rows=[];
      while(read.next()) {
        if(read.getValueOf('zero_NAME')!=='Zero found') throw Error('zero read');
        rows.push(read.getValueOf('${d}_ROW'));
      }
      if(JSON.stringify(rows)!=='[1,2,3]' || instance.getVariant('ZERO_EVENTS')!=='BC|'.repeat(8)+'AR|'.repeat(3)) throw Error('phase/sequence evidence');
      instance.returnMap.put('DETAIL_SQL',sql);
      instance.returnMap.put('DETAIL_ROWS',rows.join(','));
      ${f.table.id}_TITLE.setValue('${type} zero/detail confirmed');
      if(instance.parmMap.get('ROLLBACK')) instance.rollback();
    }
  `,
    ),
  );
  f.root.scripts[0]!.text =
    `
    var target=instance.createTableOperator('Select','${target.id}');target.addKeyValue('KEY',0);
    if(!target.next()) {
      target=instance.createTableOperator('Insert','${target.id}');target.setValueOf('KEY',0);target.setValueOf('NAME','Zero found');target.execute();
    }
  ` + f.root.scripts[0]!.text;
  f.document.tables.push(target, detail);
  return { ...f, target, detail };
}

/** SQL NULL must not acquire a referenced PK's write-time NOT NULL constraint. */
export function evaluatorNullReferenceReportFixture(prefix = 'NullBoundary') {
  const f = reportFixture(prefix);
  const target = newTable(prefix + '_Owners', 'Owners');
  target.fields = [
    { ...newField('ID', 'ID'), type: 'CHAR', size: 8, nullable: false },
    newField('NAME', 'Name'),
  ];
  target.keys = [{ type: 'PK', fields: ['ID'] }];
  const nullable = newTable(prefix + '_Nullable', 'Nullable references');
  nullable.attributes.UpdateCounter = '*NONE';
  nullable.fields = [
    { ...newField('ID', 'ID'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('OWNER', 'Owner'), type: 'CHAR', size: 8, nullable: true },
  ];
  nullable.keys = [{ type: 'PK', fields: ['ID'] }];
  nullable.references = [
    {
      id: 'owner',
      alias: 'owner',
      target: target.id,
      fields: ['OWNER'],
      targetFields: ['ID'],
      displayFields: ['NAME'],
      enforce: true,
      attributes: {},
    },
  ];
  const n = nullable.id;
  nullable.scripts.push(
    reportRule('before', 'BR', '', `instance.setVariant('NULL_EVENTS','BR|');`),
  );
  for (const phase of ['BR()', 'BR(owner)', 'AR(owner)', 'AR()'])
    nullable.scripts.push(
      reportRule(
        phase,
        'AR',
        phase,
        `
      instance.setVariant('NULL_EVENTS',instance.getVariant('NULL_EVENTS')+${n}_ID.value+':${phase}|');
      ${phase === 'BR(owner)' ? `if(${n}_ID.value==='C') ${n}_OWNER.value='X';` : ''}
    `,
      ),
    );
  f.table.scripts.push(
    reportRule(
      'nullReads',
      'AR',
      'AR()',
      `
    var ev=instance.createTableEvaluator('${n}');ev.setOrderBy('ID');
    var reads=[];
    while(ev.next()) reads.push([ev.getValueOf('${n}_ID'),ev.getValueOf('${n}_OWNER'),ev.getValueOf('owner_NAME')]);
    instance.returnMap.put('NULL_READS',JSON.stringify(reads));
    instance.returnMap.put('NULL_EVENTS',instance.getVariant('NULL_EVENTS'));
    ${f.table.id}_TITLE.value='NULL references confirmed';
  `,
    ),
  );
  f.root.scripts[0]!.text =
    `
    var target=instance.createTableOperator('Insert','${target.id}');
    target.setValueOf('ID','X');target.setValueOf('NAME','Found');target.execute();
    for(var id of ['A','B','C']) {
      var row=instance.createTableOperator('Insert','${n}');
      row.setValueOf('ID',id);row.setValueOf('OWNER',id==='A'?'X':null);row.execute();
    }
  ` + f.root.scripts[0]!.text;
  f.document.tables.push(target, nullable);
  return { ...f, target, nullable };
}
