import { newField } from '@xtea/model';
import { headerDetailReportFixture } from './header-detail-report';
import { reportRule } from './report-pdf';

/** XF390 owns physical FixedWhere + parent keys, NOT interactive Filter/REFLECT.
 * Include matching OR branches outside both the fixed and compound parent constraints. */
export function reportFilterConditionsFixture(prefix = 'ReportConditions', compound = false) {
  const f = headerDetailReportFixture(prefix, compound, 65);
  f.lines.fields.push(
    { ...newField('DAY', 'Day'), type: 'DATE' },
    { ...newField('STAMP', 'Timestamp'), type: 'TIMESTAMP' },
    newField('MARK', 'Marker'),
  );
  const condition =
    "ACTIVE=1 AND (PRICE=-1 OR PRICE=0) AND DAY >= 'SESSION_ATTRIBUTE:From' AND DAY <= 'SESSION_ATTRIBUTE:Thru' AND STAMP >= '2028-02-29 12:30:00' AND TEXT LIKE 'Item %' AND (MARK IS NULL OR MARK='')";
  f.first.attributes.FixedWhere = condition;
  f.second.attributes.FixedWhere = "MEMO LIKE 'Selected%' OR MEMO=''";
  const controls = [
    { SEQ: '901', PRICE: '1' },
    { SEQ: '902', ACTIVE: '0' },
    { SEQ: '903', DAY: '2028-03-01' },
    { SEQ: '904', STAMP: '2028-02-29 12:29:59' },
    { SEQ: '905', TEXT: 'EXCLUDED prefix' },
    { SEQ: '906', MARK: 'not blank' },
    { SEQ: '907', OWNER: 'other' },
    ...(compound ? [{ SEQ: '908', ORG: 'south' }] : []),
  ];
  const insertControls = controls
    .map((overrides) => {
      const values = {
        ...(compound ? { ORG: 'north' } : {}),
        OWNER: 'one',
        TEXT: 'Item EXCLUDED',
        PRICE: '0',
        QTY: '1',
        ACTIVE: '1',
        LOOKUP: 'P',
        DAY: '2028-02-29',
        STAMP: '2028-02-29 12:30:00',
        MARK: '',
        ...overrides,
      };
      return `var excluded=instance.createTableOperator('Insert','${f.lines.id}');${Object.entries(
        values,
      )
        .map(
          ([key, value]) => `excluded.setValueOf(${JSON.stringify(key)},${JSON.stringify(value)});`,
        )
        .join('')}excluded.execute();`;
    })
    .join('\n');
  f.root.scripts[0]!.text =
    "session.setAttribute('From','2028-02-29'); session.setAttribute('Thru','2028-02-29');\n" +
    f.root.scripts[0]!.text.replace(
      "line.setValueOf('PRICE','1.25')",
      "line.setValueOf('PRICE',i%2?-1:0)",
    )
      .replace(
        "line.setValueOf('ACTIVE',1);line.execute();",
        "line.setValueOf('ACTIVE',1);line.setValueOf('DAY','2028-02-29');line.setValueOf('STAMP','2028-02-29 12:30:00');line.setValueOf('MARK',i%2?null:'');line.execute();",
      )
      .replace(
        `instance.callFunction('${f.report.id}')`,
        insertControls +
          `var blank=instance.createTableOperator('Insert','${f.notes.id}');blank.setValueOf('PARENT','other');blank.setValueOf('N',2);blank.setValueOf('MEMO','');blank.execute();\n` +
          `instance.callFunction('${f.report.id}')`,
      );
  f.lines.scripts.push(
    reportRule('condition-br', 'BR', '', "instance.setVariant('STAGES','BR');"),
    reportRule(
      'condition-primary',
      'AR',
      'BR()',
      "instance.setVariant('STAGES',instance.getVariant('STAGES')+'>primary');",
    ),
    reportRule(
      'condition-reference',
      'AR',
      'AR(unit)',
      "instance.setVariant('STAGES',instance.getVariant('STAGES')+'>ref:'+unit_LABEL.getValue());",
    ),
    reportRule(
      'condition-terminal',
      'AR',
      'AR()',
      `instance.returnMap.put('LAST_STAGES',instance.getVariant('STAGES')+'>terminal');
       instance.returnMap.put('READ_IDS',(instance.returnMap.get('READ_IDS')||'')+${f.lines.id}_SEQ.getValue()+',');
       ${f.lines.id}_TEXT.setValue('Printed '+${f.lines.id}_SEQ.getValue());`,
    ),
  );
  f.notes.scripts.push(
    reportRule(
      'note-selection',
      'AR',
      'AR()',
      `instance.returnMap.put('NOTE_IDS',(instance.returnMap.get('NOTE_IDS')||'')+${f.notes.id}_PARENT.getValue()+':'+${f.notes.id}_N.getValue()+',');`,
    ),
  );
  return { ...f, condition };
}
