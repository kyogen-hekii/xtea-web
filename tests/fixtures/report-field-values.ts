import { newField, newFunction } from '@xtea/model';
import { reportFixture, reportRule } from './report-pdf';

/** Same definitions are exercised by storage and real-browser retained report tests. */
export function reportFieldValuesFixture(prefix = 'Measured', missingReference = false) {
  const f = reportFixture(prefix);
  const t = f.table.id;
  const precision = [7, 8, 9];
  f.table.fields.push(
    ...precision.map((scale) => ({
      ...newField('P' + scale, 'Precision ' + scale),
      type: 'DECIMAL',
      size: 20,
      scale,
    })),
  );
  f.table.fields.push(
    { ...newField('COUNT', 'Count'), type: 'BIGINT', size: 20 },
    { ...newField('EXACT', 'Exact'), type: 'DECIMAL', size: 22, scale: 2 },
    { ...newField('EMPTY', 'Empty'), type: 'VARCHAR' },
    { ...newField('ZIP', 'Postal code'), attributes: { TypeOptions: 'ZIPNO' } },
    { ...newField('DIAL', 'Telephone'), attributes: { TypeOptions: 'DIAL' } },
    { ...newField('FIXED', 'Fixed'), type: 'CHAR', size: 20 },
    { ...newField('DAY', 'Date'), type: 'DATE' },
    { ...newField('CLOCK', 'Time'), type: 'TIME' },
    { ...newField('STAMP', 'Timestamp'), type: 'TIMESTAMP' },
    // Native never reads an unused field; in particular NULL here must not fail PDF.
    { ...newField('UNUSED', 'Unused nullable number'), type: 'INTEGER' },
  );
  f.lookup.fields.push(
    { ...newField('COUNT', 'Reference count'), type: 'INTEGER' },
    { ...newField('UNUSED_REF', 'Unused reference number'), type: 'INTEGER' },
    { ...newField('FLOAT', 'Reference float'), type: 'DECIMAL', size: 10, scale: 2 },
    { ...newField('DAY', 'Reference date'), type: 'DATE' },
    {
      ...newField('VIRTUAL', 'Reference virtual'),
      virtual: true,
      attributes: { TypeOptions: 'VIRTUAL' },
    },
  );
  f.table.references[0]!.displayFields.push('COUNT', 'FLOAT', 'DAY', 'VIRTUAL', 'UNUSED_REF');
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    'insert.execute();',
    "insert.setValueOf('COUNT',7);insert.setValueOf('UNUSED_REF',8);insert.setValueOf('FLOAT','2.50');insert.execute();",
  ).replace(
    'row.execute();',
    `${precision.map((scale) => `row.setValueOf('P${scale}','${(1.25).toFixed(scale)}');`).join('')}row.setValueOf('COUNT','9007199254740993');row.setValueOf('EXACT','999999999999999999.99');row.setValueOf('EMPTY','');row.setValueOf('ZIP','1234');row.setValueOf('DIAL','tel:03-123');row.setValueOf('FIXED','\u00a0fixed\u00a0');row.setValueOf('DAY','2026-10-16');row.setValueOf('CLOCK','12:34:56');row.setValueOf('STAMP','2026-10-16 12:34:56');row.execute();`,
  );
  if (missingReference)
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "row.setValueOf('LOOKUP','P')",
      "row.setValueOf('LOOKUP','absent')",
    );
  const child = newFunction(prefix + '_Child', f.table, 'XF000');
  child.table = '';
  child.scripts = [
    reportRule(
      'child',
      'execute',
      '',
      `var o=session.getOptionDialog();o.addOption('Return to report');o.request('Report child wait');instance.returnMap.put('RETURN_CODE','00');`,
    ),
  ];
  f.document.functions.push(child);
  f.report.scripts.push(
    reportRule(
      'held',
      'BR',
      '',
      `
      // RV-INT-01: looking up an existing key must not collect the nullable UNUSED column.
      var key=instance.getFieldObjectByID('${t}','KEY');
      if(key!==${t}_KEY || key.value!=='one') throw Error('existing report key getter');
      globalThis.reportKey=key;
      globalThis.reportHeld={n:${t}_COUNT,d:${t}_EXACT,text:${t}_TITLE,virtual:${t}_COMPUTED,ref:party_LABEL,refNumber:party_COUNT,refFloat:party_FLOAT,refDate:party_DAY,refVirtual:party_VIRTUAL};
      if(instance.parmMap.containsKey('COUNT') && ${t}_COUNT.value!==1234) throw Error('caller parameters must use setter conversion');
      globalThis.precisionFields=[${precision.map((scale) => `${t}_P${scale}`).join(',')}];
      ${precision
        .map(
          (scale) => `
        ${t}_P${scale}.setValue(1.25);${t}_P${scale}.setOldValue('ignored');
        if(${t}_P${scale}.value!==1.25 || ${t}_P${scale}.oldValue!==1.25 || ${t}_P${scale}.valueChanged) throw Error('scale ${scale} setter/old');
        ${t}_P${scale}.setValue(null);
        if(${t}_P${scale}.value!==0 || ${t}_P${scale}.oldValue!==0 || ${t}_P${scale}.isNull()) throw Error('scale ${scale} NULL component');
      `,
        )
        .join('')}
      ${t}_COUNT.setValue('1,234.0');
      if(${t}_COUNT.value!==1234 || ${t}_COUNT.oldValue!==1234 || ${t}_COUNT.valueChanged) throw Error('report setter before read');
      ${t}_COUNT.setOldValue('invalid ignored');
      ${t}_COMPUTED.setValue('retained virtual');
    `,
    ),
    reportRule(
      'referenceValues',
      'AR',
      'BR(party)',
      `party_LABEL.setValue('must clear');party_COUNT.setValue(42);party_FLOAT.setValue(77.25);party_DAY.setValue('2024-01-01');party_VIRTUAL.setValue('must clear virtual');`,
    ),
    reportRule(
      'values',
      'AR',
      'AR()',
      `
      const h=globalThis.reportHeld;
      if(instance.getFieldObjectByID('${t}','KEY')!==globalThis.reportKey || globalThis.reportKey.value!=='one') throw Error('retained report key getter');
      ${precision
        .map(
          (scale, index) => `
        if(globalThis.precisionFields[${index}]!==${t}_P${scale} || ${t}_P${scale}.value!==1.25 || ${t}_P${scale}.oldValue!==1.25 || ${t}_P${scale}.valueChanged) throw Error('scale ${scale} physical read');
        ${t}_P${scale}.setValue(1.234567890123);
        if(${t}_P${scale}.value!==${scale === 7 ? '1.2345679' : '1.23456789'}) throw Error('scale ${scale} rounding');
        ${t}_P${scale}.setValue(1.25);${t}_P${scale}.setOldValue(null);
      `,
        )
        .join('')}
      if(h.n!==${t}_COUNT || h.ref!==party_LABEL || h.virtual!==${t}_COMPUTED) throw Error('report read replaced field');
      if(h.n.value!==9007199254740992 || typeof h.n.value!=='number' || h.d.value!==1e18 || h.n.oldValue!==h.n.value || h.n.valueChanged) throw Error('typed report read');
      if(${t}_EMPTY.value!=='' || ${t}_FIXED.value!=='\u00a0fixed\u00a0' || ${t}_DAY.value!=='2026-10-16' || ${t}_CLOCK.value!=='12:34:56' || ${t}_STAMP.value!=='2026/10/16 12:34:56') throw Error('literal report read');
      if(${t}_ZIP.value!=='123-4000' || ${t}_DIAL.value!=='03-123') throw Error('component internal read');
      if(h.virtual.value!=='retained virtual' || h.refVirtual.value!=='') throw Error('report virtual read/clear');
      if(h.ref.value!==${JSON.stringify(missingReference ? '' : 'Reference party')}) throw Error('reference value');
      if(h.refFloat.value!==${missingReference ? 0 : 2.5} || h.refFloat.isNull() || h.refDate.value!=='2024-01-01') throw Error('typed reference clearing/DATE NULL no-op');
      ${missingReference ? `if(h.refNumber.value!==0 || h.refNumber.oldValue!==0 || h.refNumber.valueChanged || !h.refNumber.isNull()) throw Error('missing numeric reference component zero');` : `if(h.refNumber.value!==7 || h.refNumber.oldValue!==7 || h.refNumber.valueChanged) throw Error('reference numeric read');`}
      h.text.setValue(null);if(h.text.value!=='' || h.text.oldValue!=='' || h.text.valueChanged) throw Error('report literal NULL');
      h.text.setValue('  explicit text  ');if(h.text.value!=='explicit text') throw Error('component setter ASCII trim');
      for(const v of [null,'','bad']) {
        h.n.setValue(v);
        if(h.n.value!==0 || h.n.oldValue!==0 || h.n.valueChanged || !h.n.isNull()) throw Error('empty component internal zero');
      }
      h.n.setValue('*AUTO');
      for(const method of ['getValue','getOldValue','isValueChanged']) {let threw=false;try{h.n[method]();}catch{threw=true;}if(!threw) throw Error('invalid numeric '+method);}
      h.n.setValue('1,234.0');h.n.setOldValue(999);if(h.n.value!==1234 || h.n.oldValue!==1234 || h.n.valueChanged) throw Error('report old setter');
      try{h.n.setValue('9223372036854775808');throw Error('accepted overflow');}catch(e){if(!String(e).includes('数値範囲')) throw e;}
      if(h.n.value!==1234) throw Error('failed setter mutated value');
      h.d.setValue(1e-7);if(h.d.value!==0) throw Error('report component scale rounding');
      h.d.setValue(null);if(h.d.value!==0 || h.d.oldValue!==0 || h.d.valueChanged || h.d.isNull()) throw Error('FLOAT empty component formats zero (scale-two internal sentinel is not 0.0)');
      h.d.setValue(1.125);if(h.d.value!==1.12) throw Error('report component HALF_EVEN');
      h.d.setValue(1.375);if(h.d.value!==1.38) throw Error('report component HALF_EVEN up');
      h.d.setValue('1e3');if(h.d.value!==13) throw Error('literal lower-case exponent');
      h.d.setValue('1E3');if(h.d.value!==1000) throw Error('literal upper-case exponent');
      ${t}_FIXED.setValue('\u00a0 significant \u00a0');if(${t}_FIXED.value!=='\u00a0 significant \u00a0') throw Error('report setter Unicode whitespace');
      ${t}_DAY.setValue(null);${t}_CLOCK.setValue(null);${t}_STAMP.setValue(null);
      if(${t}_DAY.value!=='2026-10-16' || ${t}_CLOCK.value!=='' || ${t}_STAMP.value!=='') throw Error('report temporal setter NULL');
      h.virtual.setValue('Values ready');
      var option=session.getOptionDialog();option.addOption('Continue report');option.request('Report value wait');
      if(h.n!==${t}_COUNT || h.n.value!==1234 || h.n.oldValue!==1234 || h.text.value!=='explicit text') throw Error('input wait lost report fields');
      instance.callFunction('${child.id}');
      if(h.n!==${t}_COUNT || h.n.value!==1234 || h.n.valueChanged || h.ref!==party_LABEL || h.virtual.value!=='Values ready') throw Error('child replaced report fields');
      ${precision.map((scale, index) => `if(globalThis.precisionFields[${index}]!==${t}_P${scale} || ${t}_P${scale}.value!==1.25 || ${t}_P${scale}.oldValue!==1.25 || ${t}_P${scale}.valueChanged) throw Error('scale ${scale} retained component');`).join('')}
      h.virtual.setValue('Values survived wait and child');
      instance.returnMap.put('VALUES','1234 / current old / unchanged');
    `,
    ),
  );
  f.report.phrases![1]!.attributes.Value = `&DataSource(${t}.COMPUTED)&Text( / )&DataSource(${t}.COUNT)&Text( / )&DataSource(party.LABEL)&Text( / refFloat=)&DataSource(party.FLOAT)&Text( ZIP=)&DataSource(${t}.ZIP)&Text( DIAL=)&DataSource(${t}.DIAL)${precision.map((scale) => `&Text( H${scale}=)&DataSource(${t}.P${scale})`).join('')}`;
  return { ...f, child };
}
