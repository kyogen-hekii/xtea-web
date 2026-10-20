import { newField } from '@xtea/model';
import { headerDetailReportFixture } from './header-detail-report';
import { reportRule } from './report-pdf';

export const tinyReportDecimal = '0.' + '0'.repeat(30) + '1';

/** Review counterexamples exercise the actual XF390 read/buffer/output owner. */
export function reportFieldValuesReviewFixture(
  prefix: string,
  mode: 'null' | 'tiny' | 'values',
  sorted = true,
) {
  const f = headerDetailReportFixture(prefix, false, 2);
  const d = f.lines.id;
  if (!sorted) {
    f.first.attributes.OrderBy = d + '.SEQ(D)';
    // This control isolates physical reads from sorted setter replay; no
    // unrelated exponential-text total formatting is requested here.
    f.first.columns.find((column) => column.source === d + '.PRICE')!.options = 'EDIT_CODE(a0)';
  }
  if (mode === 'null') {
    f.lines.scripts = [reportRule('nullDisplay', 'AR', 'AR()', `${d}_TEXT.setValue(null);`)];
  } else {
    Object.assign(
      f.lines.fields.find((field) => field.id === 'PRICE')!,
      { size: 31, scale: 31 },
    );
    if (mode === 'values') {
      f.lines.fields.push({
        ...newField('LOB', 'Virtual CLOB'),
        type: 'CLOB',
        virtual: true,
        attributes: { TypeOptions: 'VIRTUAL' },
      });
      f.first.columns.push({
        source: d + '.LOB',
        caption: 'CLOB',
        options: '',
        visible: true,
        attributes: { Width: '20' },
      });
    }
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "line.setValueOf('PRICE','1.25')",
      `line.setValueOf('PRICE',i===1?'${tinyReportDecimal}':'${tinyReportDecimal.slice(0, -1)}2')`,
    ).replace("excluded.setValueOf('PRICE','1')", "excluded.setValueOf('PRICE',null)");
    f.lines.scripts = [
      reportRule(
        'clobInitial',
        'BR',
        '',
        `
        ${
          mode === 'values'
            ? `var lob=${d}_LOB;
        if(lob.getBasicType()!=='CLOB' || lob.getNullValue()!==null || lob.value!==null || lob.oldValue!==null) throw Error('CLOB initial current/old/basic type');
        var threw=false;try {lob.isValueChanged();} catch(error) {threw=true;}if(!threw) throw Error('CLOB NULL change accepted');
        if(lob.isNull()) throw Error('CLOB is not a literal null sentinel');
        lob.setValue(' x ');lob.setOldValue('ignored');
        if(lob.value!==' x ' || lob.oldValue!==' x ' || lob.valueChanged) throw Error('CLOB setter trimmed');
        var previous=instance.getVariant('lob');if(previous && previous!==lob) throw Error('CLOB object replaced');instance.setVariant('lob',lob);`
            : ''
        }
      `,
      ),
      reportRule(
        'read',
        'AR',
        'AR()',
        `
        ${mode === 'values' ? `if(${d}_LOB.value!==' x ' || ${d}_LOB.oldValue!==' x ') throw Error('virtual CLOB overwritten');` : ''}
        if(${d}_PRICE.value!==(${d}_SEQ.value===1?1e-31:2e-31)) throw Error('physical Double read was rounded early');
        instance.setVariant('price',${d}_PRICE);
        if(${d}_SEQ.value===1) {
          var dialog=session.getOptionDialog();dialog.addOption('Continue');dialog.request('Review buffer wait');
          ${mode === 'values' ? `if(${d}_LOB!==instance.getVariant('lob') || ${d}_LOB.value!==' x ') throw Error('CLOB wait lost');` : ''}
        }
      `,
      ),
    ];
    f.notes.scripts = [
      reportRule(
        'retained',
        'BR',
        '',
        `
        var price=instance.getVariant('price');
        if(price.value!==${sorted ? '0' : '1e-31'} || price.oldValue!==price.value || price.valueChanged) throw Error('retained sorted Double did not round: '+price.value);
        ${mode === 'values' ? `var lob=instance.getVariant('lob');if(lob.value!==' x ' || lob.oldValue!==' x ' || lob.valueChanged) throw Error('retained CLOB buffer trimmed');` : ''}
      `,
      ),
      reportRule(
        'print',
        'AR',
        'AR()',
        `${f.notes.id}_MEMO.value='BUFFER='+instance.getVariant('price').value${mode === 'values' ? "+' CLOB=['+instance.getVariant('lob').value+']'" : ''};`,
      ),
    ];
  }
  for (const table of [f.lines, f.notes])
    for (const script of table.scripts)
      script.text = `if(instance.getFunctionID()==='${f.report.id}') { ${script.text}\n }`;
  return f;
}
