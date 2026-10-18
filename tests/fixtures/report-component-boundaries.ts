import { newField, newFunction } from '@xtea/model';
import { reportFixture, reportRule } from './report-pdf';

/** SQL/output consume internal strings; persistence must keep the original text. */
export function reportComponentBoundariesFixture(
  prefix: string,
  { primary = false, reference = false, exponent = false } = {},
) {
  const f = reportFixture(prefix);
  const t = f.table.id;
  const key = primary ? '123-4000' : 'one';
  const parameter = primary ? '1234' : 'one';
  const link = reference ? '7654' : 'P';
  const target = reference ? '765-4000' : 'P';
  if (primary) f.table.fields.find((field) => field.id === 'KEY')!.attributes.TypeOptions = 'ZIPNO';
  if (reference)
    f.table.fields.find((field) => field.id === 'LOOKUP')!.attributes.TypeOptions = 'ZIPNO';
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "insert.setValueOf('CODE','P')",
    `insert.setValueOf('CODE','${target}')`,
  )
    .replace("row.setValueOf('KEY','one')", `row.setValueOf('KEY','${key}')`)
    .replace("row.setValueOf('LOOKUP','P')", `row.setValueOf('LOOKUP','${link}')`)
    .replace("instance.parmMap.put('KEY','one')", `instance.parmMap.put('KEY','${parameter}')`);
  f.report.phrases![1]!.attributes.Value = `&Text(KEY=)&DataSource(${t}.KEY)&Text( LINK=)&DataSource(${t}.LOOKUP)&Text( / )&DataSource(party.LABEL)`;
  f.report.scripts.push(
    reportRule(
      'internalKeys',
      'AR',
      'AR()',
      `if(${t}_KEY.getValue()!==${JSON.stringify(key)} || ${t}_LOOKUP.getValue()!==${JSON.stringify(target)} || party_LABEL.getValue()!=='Reference party') throw Error('component SQL key lookup');`,
    ),
  );
  if (exponent) {
    f.table.fields.push(
      { ...newField('ZIP', 'Postal component'), attributes: { TypeOptions: 'ZIPNO' } },
      { ...newField('DIAL', 'Telephone component'), attributes: { TypeOptions: 'DIAL' } },
      ...['ZIP_NUMBER', 'DIAL_NUMBER', 'ZIP_SUFFIX', 'DIAL_SUFFIX'].map((id) => ({
        ...newField(id, id),
        virtual: true,
        attributes: { TypeOptions: 'VIRTUAL,' + (id.startsWith('ZIP') ? 'ZIPNO' : 'DIAL') },
      })),
    );
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      'row.execute();',
      "row.setValueOf('ZIP','1E3');row.setValueOf('DIAL','1E3');row.execute();",
    );
    f.report.scripts.push(
      reportRule(
        'exponentialStrings',
        'AR',
        'AR()',
        `
        const dial=${t}_DIAL,zip=${t}_ZIP;
        function check(expectedDial,expectedZip) {
          for(const [cell,expected] of [[dial,expectedDial],[zip,expectedZip]]) {
            if(typeof cell.getValue()!=='string' || cell.getValue()!==expected || cell.getOldValue()!==expected || cell.isValueChanged()) throw Error('component string: '+cell.getValue()+' expected '+expected);
          }
        }
        check('1000.0','100-0.00');
        for(const [input,d,z] of [
          ['1E3','1000.0','100-0.00'],['-1E3','-1000.0','100-0.00'],
          ['1.25E3','1250.0','125-0.00'],['1E-40','0.0','0.0-0000'],
          ['-1E-40','-0.0','0.0-0000'],['1E-7','0.0000001','0.0-0000'],
          ['1e3','13','130-0000'],['TEL:03-123','0','000-0000'],
          [1e-7,'0.0000001','0.0-0000'],[-1e-7,'-0.0000001','0.0-0000'],
          [Number(1e7),'10000000.0','100-0000'],[Number(1000),'1000.0','100-0.00'],[-0,'-0.0','0.0-0000'],
          ['1e-7','1-7','170-0000'],['1E3D','1000.0','100-0.00'],['1E3f','1000.0','100-0.00'],
          ['0x1Ep2','120.0','120-.000'],['0x1ep2','012','012-0000'],
          [' +1E3D ','1000.0','100-0.00'],['1E3DD','0','000-0000'],
          ['NaN','',''],['Infinity','',''],['-Infinity','-','000-0000'],
          [NaN,'',''],[Infinity,'',''],[-Infinity,'-','000-0000'],['*AUTO','*AUTO','*AUTO'],
          ['1E309','∞','∞00-0000'],['-1E309','-∞','∞00-0000']
        ]) {
          dial.setValue(input);zip.setValue(input);dial.setOldValue('ignored');zip.setOldValue(null);check(d,z);
        }
        dial.setValue('1E3');zip.setValue('1E3');
        ${t}_DIAL_NUMBER.setValue(1e-7);${t}_ZIP_NUMBER.setValue(1e-7);
        ${t}_DIAL_SUFFIX.setValue('1E3D');${t}_ZIP_SUFFIX.setValue('1E3D');
        var option=session.getOptionDialog();option.addOption('Continue');option.request('Component string wait');
        if(dial!==${t}_DIAL || zip!==${t}_ZIP) throw Error('component identity after wait');
        check('1000.0','100-0.00');
        for(const [cell,expected] of [[${t}_DIAL_NUMBER,'0.0000001'],[${t}_ZIP_NUMBER,'0.0-0000'],[${t}_DIAL_SUFFIX,'1000.0'],[${t}_ZIP_SUFFIX,'100-0.00']]) {
          if(cell.getValue()!==expected || cell.getOldValue()!==expected || cell.isValueChanged()) throw Error('retained numeric argument/suffix');
        }
        `,
      ),
    );
    f.report.phrases![1]!.attributes.Value += `&Text( DIAL=)&DataSource(${t}.DIAL)&Text( ZIP=)&DataSource(${t}.ZIP)`;
    f.report.phrases!.push({
      id: 'numericArguments',
      attributes: {
        ...f.report.phrases![1]!.attributes,
        Order: '30',
        Value: `&Text(NUMBER=)&DataSource(${t}.DIAL_NUMBER)&Text( / )&DataSource(${t}.ZIP_NUMBER)&Text( SUFFIX=)&DataSource(${t}.DIAL_SUFFIX)&Text( / )&DataSource(${t}.ZIP_SUFFIX)`,
      },
    });
  }
  f.document.functions.push(newFunction(prefix + '_PartyList', f.lookup, 'XF100'));
  return { ...f, parameters: { KEY: parameter }, key, link, target };
}
